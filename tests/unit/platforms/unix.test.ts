import { describe, it, expect, vi } from 'vitest';
import { LinuxPlatform } from '../../../src/platforms/linux';
import { MacOSPlatform } from '../../../src/platforms/macos';
import {
  CommandExecutionError,
  PermissionError,
  PlatformError,
  ProcessKillError,
} from '../../../src/errors';
import type { CommandRunner } from '../../../src/utils/execute-command';
import type { ICommandResult } from '../../../src/types';

type Handler = (args: string[]) => string | Error;

/** Fake runner: maps a tool name to its output; missing tools behave like ENOENT. */
function fakeRunner(tools: Record<string, Handler>) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const run: CommandRunner = async (command, args): Promise<ICommandResult> => {
    calls.push({ command, args });
    const handler = tools[command];
    if (!handler) {
      throw new CommandExecutionError(command, 127, `spawn ${command} ENOENT`);
    }
    const result = handler(args);
    if (result instanceof Error) throw result;
    return { stdout: result, stderr: '', exitCode: 0 };
  };
  return { run, calls };
}

function errno(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

const SS_TCP = [
  'State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess',
  'LISTEN 0      511        127.0.0.1:3000      0.0.0.0:*    users:(("node",pid=4242,fd=21))',
].join('\n');

describe('LinuxPlatform', () => {
  it('uses ss first, per protocol, and enriches processes with ps', async () => {
    const { run, calls } = fakeRunner({
      ss: (args) => (args[0] === '-tlnp' ? SS_TCP : ''),
      ps: () => 'alice    node server.js --port 3000\n',
    });
    const platform = new LinuxPlatform({ run });

    expect(await platform.findProcessesByPort(3000, 'both')).toEqual([
      {
        pid: 4242,
        name: 'node',
        port: 3000,
        protocol: 'tcp',
        user: 'alice',
        command: 'node server.js --port 3000',
      },
    ]);
    expect(calls.map((c) => [c.command, ...c.args].join(' '))).toEqual([
      'ss -tlnp',
      'ss -ulnp',
      'ps -o user=,args= -p 4242',
    ]);
  });

  it('falls back to lsof (listening sockets only) when ss is not installed', async () => {
    const { run, calls } = fakeRunner({
      lsof: (args) => (args.includes('-iTCP:3000') ? 'p77\ncnode\nLbob\nf3\nn*:3000\n' : ''),
    });
    const platform = new LinuxPlatform({ run });

    const processes = await platform.findProcessesByPort(3000, 'tcp');
    expect(processes).toEqual([
      { pid: 77, name: 'node', port: 3000, protocol: 'tcp', user: 'bob' },
    ]);
    expect(calls[1]).toEqual({
      command: 'lsof',
      args: ['-nP', '-iTCP:3000', '-sTCP:LISTEN', '-FpcLn'],
    });
  });

  it('falls back to netstat when neither ss nor lsof is installed', async () => {
    const { run } = fakeRunner({
      netstat: (args) =>
        args[0] === '-ulnp'
          ? 'udp        0      0 0.0.0.0:3000      0.0.0.0:*        999/dnsmasq\n'
          : '',
    });
    const platform = new LinuxPlatform({ run });
    expect(await platform.findProcessesByPort(3000, 'udp')).toEqual([
      { pid: 999, name: 'dnsmasq', port: 3000, protocol: 'udp' },
    ]);
  });

  it('throws instead of reporting a free port when no lookup tool exists', async () => {
    const platform = new LinuxPlatform({ run: fakeRunner({}).run });
    await expect(platform.findProcessesByPort(3000)).rejects.toThrow(PlatformError);
    await expect(platform.isPortAvailable(3000)).rejects.toThrow(
      /install one of ss, lsof, netstat/
    );
  });

  it('propagates real tool failures instead of silently trying the next tool', async () => {
    const failure = new CommandExecutionError('ss -tlnp', 2, 'Cannot open netlink socket');
    const { run, calls } = fakeRunner({ ss: () => failure, lsof: () => '' });
    await expect(new LinuxPlatform({ run }).findProcessesByPort(3000)).rejects.toBe(failure);
    expect(calls.some((c) => c.command === 'lsof')).toBe(false);
  });

  it('reports a port held by an invisible process as unavailable', async () => {
    const { run } = fakeRunner({
      ss: (args) =>
        args[0] === '-tlnp'
          ? 'State Recv-Q Send-Q Local Address:Port Peer Address:Port Process\nLISTEN 0 4096 127.0.0.1:5432 0.0.0.0:*\n'
          : '',
    });
    const platform = new LinuxPlatform({ run });
    expect(await platform.lookupPort(5432)).toEqual({ processes: [], hiddenListeners: 1 });
    expect(await platform.findProcessesByPort(5432)).toEqual([]);
    expect(await platform.isPortAvailable(5432)).toBe(false);
    expect(await platform.isPortAvailable(5433)).toBe(true);
  });

  it('deduplicates a process listening on IPv4 and IPv6', async () => {
    const out = [
      'LISTEN 0 511 0.0.0.0:3000 0.0.0.0:* users:(("node",pid=5,fd=3))',
      'LISTEN 0 511 [::]:3000 [::]:* users:(("node",pid=5,fd=4))',
    ].join('\n');
    const { run } = fakeRunner({ ss: (args) => (args[0] === '-tlnp' ? out : '') });
    expect(await new LinuxPlatform({ run }).findProcessesByPort(3000)).toHaveLength(1);
  });

  it('keeps lookup results when ps is unavailable', async () => {
    const { run } = fakeRunner({ ss: (args) => (args[0] === '-tlnp' ? SS_TCP : '') });
    const [info] = await new LinuxPlatform({ run }).findProcessesByPort(3000);
    expect(info!.pid).toBe(4242);
    expect(info!.command).toBeUndefined();
  });

  describe('signals', () => {
    it('sends SIGTERM, or SIGKILL when forced, via process.kill semantics', async () => {
      const kill = vi.fn();
      const platform = new LinuxPlatform({ run: fakeRunner({}).run, kill });
      await expect(platform.killProcess(123)).resolves.toBe(true);
      await expect(platform.killProcess(123, true)).resolves.toBe(true);
      expect(kill.mock.calls).toEqual([
        [123, 'SIGTERM'],
        [123, 'SIGKILL'],
      ]);
    });

    it('treats an already-exited process as killed', async () => {
      const kill = vi.fn(() => {
        throw errno('ESRCH');
      });
      await expect(new LinuxPlatform({ kill }).killProcess(1234)).resolves.toBe(true);
    });

    it('maps EPERM to PermissionError and other failures to ProcessKillError', async () => {
      const eperm = new LinuxPlatform({
        kill: () => {
          throw errno('EPERM');
        },
      });
      await expect(eperm.killProcess(1234)).rejects.toThrow(PermissionError);

      const other = new LinuxPlatform({
        kill: () => {
          throw errno('EINVAL');
        },
      });
      await expect(other.killProcess(1234, true)).rejects.toThrow(ProcessKillError);
    });

    it('detects running, foreign and exited processes', async () => {
      const running = new LinuxPlatform({
        kill: () => undefined,
        readProcStat: async () => '5 (node) S 1',
      });
      expect(await running.isProcessRunning(5)).toBe(true);

      const foreign = new LinuxPlatform({
        kill: () => {
          throw errno('EPERM');
        },
      });
      expect(await foreign.isProcessRunning(5)).toBe(true);

      const gone = new LinuxPlatform({
        kill: () => {
          throw errno('ESRCH');
        },
      });
      expect(await gone.isProcessRunning(5)).toBe(false);
    });

    it('treats zombies (exited, not yet reaped) as not running', async () => {
      const zombie = new LinuxPlatform({
        kill: () => undefined,
        readProcStat: async () => '5 (my (odd) name) Z 1 5 5',
      });
      expect(await zombie.isProcessRunning(5)).toBe(false);

      const noProc = new LinuxPlatform({
        kill: () => undefined,
        readProcStat: async () => {
          throw errno('ENOENT');
        },
      });
      expect(await noProc.isProcessRunning(5)).toBe(true);
    });

    it('checks the real process table by default', async () => {
      const platform = new LinuxPlatform();
      expect(await platform.isProcessRunning(process.pid)).toBe(true);
      expect(await platform.isProcessRunning(2 ** 22 + 12345)).toBe(false);
    });
  });
});

describe('MacOSPlatform', () => {
  it('uses lsof and only asks for TCP sockets in LISTEN state', async () => {
    const { run, calls } = fakeRunner({
      lsof: (args) => (args.includes('-iTCP:8080') ? 'p10\ncnginx\nLroot\nf6\nn*:8080\n' : ''),
      ps: () => 'root     nginx: master process\n',
    });
    const platform = new MacOSPlatform({ run });
    expect(await platform.findProcessesByPort(8080)).toEqual([
      {
        pid: 10,
        name: 'nginx',
        port: 8080,
        protocol: 'tcp',
        user: 'root',
        command: 'nginx: master process',
      },
    ]);
    expect(calls[0]!.args).toEqual(['-nP', '-iTCP:8080', '-sTCP:LISTEN', '-FpcLn']);
    expect(calls[1]!.args).toEqual(['-nP', '-iUDP:8080', '-FpcLn']);
  });

  it('detects listeners lsof cannot attribute through netstat', async () => {
    const { run } = fakeRunner({
      lsof: () => '',
      netstat: (args) => (args.includes('tcp') ? 'tcp4  0  0  127.0.0.1.5432  *.*  LISTEN\n' : ''),
    });
    const platform = new MacOSPlatform({ run });
    expect(await platform.lookupPort(5432)).toEqual({ processes: [], hiddenListeners: 1 });
    expect(await platform.isPortAvailable(5432)).toBe(false);
    expect(await platform.isPortAvailable(5433)).toBe(true);
  });

  it('falls back to netstat when lsof is missing (port busy, owner unknown)', async () => {
    const { run } = fakeRunner({
      netstat: (args) => (args.includes('udp') ? 'udp4  0  0  *.5353  *.*\n' : ''),
    });
    const platform = new MacOSPlatform({ run });
    expect(await platform.findProcessesByPort(5353)).toEqual([]);
    expect(await platform.lookupPort(5353, 'udp')).toEqual({ processes: [], hiddenListeners: 1 });
  });

  it('keeps the lsof result when netstat is unavailable, and propagates netstat failures', async () => {
    const onlyLsof = new MacOSPlatform({ run: fakeRunner({ lsof: () => '' }).run });
    expect(await onlyLsof.lookupPort(3000)).toEqual({ processes: [], hiddenListeners: 0 });

    const failure = new CommandExecutionError('netstat', 1, 'boom');
    const broken = new MacOSPlatform({
      run: fakeRunner({ lsof: () => '', netstat: () => failure }).run,
    });
    await expect(broken.lookupPort(3000)).rejects.toBe(failure);
  });

  it('does not run netstat when lsof found the owner', async () => {
    const { run, calls } = fakeRunner({ lsof: () => 'p1\ncnode\nn*:3000\n' });
    await new MacOSPlatform({ run }).lookupPort(3000, 'tcp');
    expect(calls.some((c) => c.command === 'netstat')).toBe(false);
  });

  it('throws when neither lsof nor netstat exists', async () => {
    await expect(
      new MacOSPlatform({ run: fakeRunner({}).run }).findProcessesByPort(1)
    ).rejects.toThrow(PlatformError);
  });
});
