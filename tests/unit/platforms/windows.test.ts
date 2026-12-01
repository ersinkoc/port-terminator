import { describe, it, expect } from 'vitest';
import { WindowsPlatform } from '../../../src/platforms/windows';
import { CommandExecutionError, PermissionError, ProcessKillError } from '../../../src/errors';
import type { CommandRunner } from '../../../src/utils/execute-command';

type Handler = (args: string[]) => string | Error;

function fakeRunner(tools: Record<string, Handler>) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const run: CommandRunner = async (command, args) => {
    calls.push({ command, args });
    const handler = tools[command];
    if (!handler) throw new CommandExecutionError(command, 127, `spawn ${command} ENOENT`);
    const result = handler(args);
    if (result instanceof Error) throw result;
    return { stdout: result, stderr: '', exitCode: 0 };
  };
  return { run, calls };
}

const NETSTAT = [
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       1234',
  '  TCP    [::]:3000              [::]:0                 LISTENING       1234',
  '  TCP    127.0.0.1:50000        127.0.0.1:3000         ESTABLISHED     5678',
  '  UDP    0.0.0.0:3000           *:*                                    2222',
  '  TCP    0.0.0.0:7000           0.0.0.0:0              LISTENING       0',
].join('\r\n');

const tasklistRow = (name: string, pid: number, user = 'DESKTOP\\alice') =>
  `"${name}","${pid}","Console","1","12,345 K","Running","${user}","0:00:01","N/A"\r\n`;

describe('WindowsPlatform', () => {
  it('finds listeners with netstat -ano and describes them', async () => {
    const { run, calls } = fakeRunner({
      netstat: () => NETSTAT,
      tasklist: (args) => (args.includes('PID eq 1234') ? tasklistRow('node.exe', 1234) : ''),
      wmic: () => '\r\n\r\nCommandLine="C:\\node.exe" server.js\r\n\r\n',
    });
    const platform = new WindowsPlatform({ run });

    expect(await platform.findProcessesByPort(3000, 'tcp')).toEqual([
      {
        pid: 1234,
        name: 'node.exe',
        port: 3000,
        protocol: 'tcp',
        user: 'DESKTOP\\alice',
        command: '"C:\\node.exe" server.js',
      },
    ]);
    expect(calls[0]).toEqual({ command: 'netstat', args: ['-ano'] });
  });

  it('includes UDP owners for protocol both and never reports connected clients', async () => {
    const { run } = fakeRunner({ netstat: () => NETSTAT, tasklist: () => '' });
    const pids = (await new WindowsPlatform({ run }).findProcessesByPort(3000)).map((p) => p.pid);
    expect(pids.sort()).toEqual([1234, 2222]);
  });

  it('falls back to PowerShell when WMIC is gone (Windows 11 24H2)', async () => {
    const { run, calls } = fakeRunner({
      netstat: () => NETSTAT,
      tasklist: () => tasklistRow('node.exe', 1234, 'N/A'),
      'powershell.exe': () => 'node.exe server.js\r\n',
    });
    const [info] = await new WindowsPlatform({ run }).findProcessesByPort(3000, 'tcp');
    expect(info!.command).toBe('node.exe server.js');
    expect(info!.user).toBeUndefined();
    const ps = calls.find((c) => c.command === 'powershell.exe');
    expect(ps?.args).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "(Get-CimInstance Win32_Process -Filter 'ProcessId=1234').CommandLine",
    ]);
  });

  it('leaves the command undefined when neither WMIC nor PowerShell answer', async () => {
    const { run } = fakeRunner({ netstat: () => NETSTAT, wmic: () => 'nothing useful' });
    const [info] = await new WindowsPlatform({ run }).findProcessesByPort(3000, 'tcp');
    expect(info).toEqual({
      pid: 1234,
      name: 'Unknown',
      port: 3000,
      protocol: 'tcp',
      command: undefined,
    });
  });

  it('treats a PID 0 socket as busy but not killable', async () => {
    const { run } = fakeRunner({ netstat: () => NETSTAT });
    const platform = new WindowsPlatform({ run });
    expect(await platform.lookupPort(7000)).toEqual({ processes: [], hiddenListeners: 1 });
    expect(await platform.isPortAvailable(7000)).toBe(false);
    expect(await platform.isPortAvailable(7001)).toBe(true);
  });

  it('propagates netstat failures', async () => {
    const failure = new CommandExecutionError('netstat -ano', 1, 'boom');
    await expect(
      new WindowsPlatform({ run: fakeRunner({ netstat: () => failure }).run }).findProcessesByPort(
        1
      )
    ).rejects.toBe(failure);
  });

  describe('killProcess', () => {
    it('uses taskkill without /F first and with /F when forced', async () => {
      const { run, calls } = fakeRunner({ taskkill: () => 'SUCCESS' });
      const platform = new WindowsPlatform({ run });
      await platform.killProcess(1234);
      await platform.killProcess(1234, true);
      expect(calls.map((c) => c.args)).toEqual([
        ['/PID', '1234'],
        ['/F', '/PID', '1234'],
      ]);
    });

    it('maps "Access is denied" to PermissionError', async () => {
      const { run } = fakeRunner({
        taskkill: () => new CommandExecutionError('taskkill', 1, 'ERROR: Access is denied.'),
      });
      await expect(new WindowsPlatform({ run }).killProcess(1234, true)).rejects.toThrow(
        PermissionError
      );
    });

    it('succeeds when the process is already gone (any locale)', async () => {
      const { run } = fakeRunner({
        taskkill: () =>
          new CommandExecutionError('taskkill', 128, 'FEHLER: Prozess nicht gefunden.'),
        tasklist: () => 'INFO: No tasks are running which match the specified criteria.\r\n',
      });
      await expect(new WindowsPlatform({ run }).killProcess(1234)).resolves.toBe(true);
    });

    it('fails when the process refuses a graceful close and is still running', async () => {
      const { run } = fakeRunner({
        taskkill: () =>
          new CommandExecutionError(
            'taskkill',
            1,
            'ERROR: The process with PID 1234 could not be terminated. This process can only be terminated forcefully (with /F option).'
          ),
        tasklist: () => tasklistRow('node.exe', 1234),
      });
      await expect(new WindowsPlatform({ run }).killProcess(1234)).rejects.toThrow(
        ProcessKillError
      );
    });
  });

  describe('isProcessRunning', () => {
    it('matches the PID column exactly', async () => {
      const { run } = fakeRunner({ tasklist: () => tasklistRow('node.exe', 12345) });
      const platform = new WindowsPlatform({ run });
      expect(await platform.isProcessRunning(12345)).toBe(true);
      expect(await platform.isProcessRunning(1234)).toBe(false);
    });

    it('returns false when tasklist fails', async () => {
      expect(await new WindowsPlatform({ run: fakeRunner({}).run }).isProcessRunning(1)).toBe(
        false
      );
    });
  });
});
