import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CLI } from '../../../src/cli/index';
import { PortTerminator } from '../../../src/index';
import { ProcessFinder } from '../../../src/core/process-finder';
import { ProcessKiller } from '../../../src/core/process-killer';
import { PortTerminatorError, ErrorCode } from '../../../src/errors';
import { VERSION } from '../../../src/version';
import type { IProcessInfo, ITerminationResult } from '../../../src/types';

interface RunResult {
  code: number | undefined;
  stdout: string;
  stderr: string;
}

async function runCli(args: string[]): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  let code: number | undefined;
  let exited: () => void = () => undefined;
  const exitedPromise = new Promise<void>((resolve) => {
    exited = resolve;
  });

  vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => {
    stdout += parts.join(' ') + '\n';
  });
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    stderr += parts.join(' ') + '\n';
  });
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string, cb?: () => void) => {
    stdout += chunk;
    cb?.();
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process, 'exit').mockImplementation(((exitCode?: number) => {
    code = exitCode;
    exited();
    return undefined as never;
  }) as typeof process.exit);

  await new CLI().run(args);
  // --help / --version return without calling process.exit.
  await Promise.race([exitedPromise, new Promise((resolve) => setTimeout(resolve, 10))]);
  return { code, stdout, stderr };
}

const proc = (pid: number, port: number): IProcessInfo => ({
  pid,
  name: 'node',
  port,
  protocol: 'tcp',
  command: 'node server.js',
});

beforeEach(() => {
  process.env.NO_COLOR = '1';
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.NO_COLOR;
});

describe('CLI', () => {
  it('prints help and version', async () => {
    const help = await runCli(['--help']);
    expect(help.stdout).toContain(`@oxog/port-terminator v${VERSION}`);
    expect(help.stdout).toContain('--graceful-timeout');
    expect(help.code).toBeUndefined();

    const version = await runCli(['-v']);
    expect(version.stdout.trim()).toBe(`@oxog/port-terminator v${VERSION}`);
  });

  it('exits 1 with a usage hint on invalid arguments, without killing anything', async () => {
    const terminate = vi.spyOn(PortTerminator.prototype, 'terminateWithDetails');
    for (const args of [['80abc'], ['3000', '--forse'], ['3000', '-t', 'x'], ['70000']]) {
      const result = await runCli(args);
      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(/Use --help for usage information/);
    }
    expect(terminate).not.toHaveBeenCalled();
  });

  it('exits 1 when no port is given', async () => {
    const result = await runCli(['--force']);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/No ports specified/);
  });

  it('terminates ports and reports the result', async () => {
    const terminate = vi
      .spyOn(PortTerminator.prototype, 'terminateWithDetails')
      .mockResolvedValue([{ port: 3000, success: true, processes: [proc(42, 3000)] }]);
    const result = await runCli(['3000', '-g', '100', '-m', 'tcp']);
    expect(terminate).toHaveBeenCalledWith([3000]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/Successfully terminated 1 process\(es\) on 1\/1 port\(s\)/);
    expect(result.stdout).toMatch(/PID 42: node \(tcp\)/);
  });

  it('exits 1 and lists failed ports with their reason', async () => {
    const results: ITerminationResult[] = [
      { port: 3000, success: true, processes: [] },
      { port: 3001, success: false, processes: [], error: 'PID 7 (x): Permission denied' },
      { port: 3002, success: false, processes: [] },
    ];
    vi.spyOn(PortTerminator.prototype, 'terminateWithDetails').mockResolvedValue(results);
    const result = await runCli(['3000', '3001', '3002']);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/Port 3001: PID 7 \(x\): Permission denied/);
    expect(result.stderr).toMatch(/Port 3002: Unknown error/);
  });

  it('keeps --json output free of log lines when processes are terminated', async () => {
    vi
      .spyOn(ProcessFinder.prototype, 'lookupPort')
      .mockResolvedValue({ processes: [proc(42, 3000)], hiddenListeners: 0 });
    vi
      .spyOn(ProcessKiller.prototype, 'terminateProcesses')
      .mockImplementation(async (processes) => ({ killed: processes, failed: [] }));
    const result = await runCli(['3000', '--json']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).data.summary.totalProcessesKilled).toBe(1);
  });

  it('prints machine-readable JSON', async () => {
    vi
      .spyOn(PortTerminator.prototype, 'terminateWithDetails')
      .mockResolvedValue([{ port: 3000, success: true, processes: [proc(42, 3000)] }]);
    const result = await runCli(['3000', '--json']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      success: true,
      data: {
        results: [{ port: 3000, success: true, processes: [proc(42, 3000)] }],
        summary: { totalPorts: 1, successfulPorts: 1, totalProcessesKilled: 1 },
      },
    });
  });

  it('dry run lists processes without terminating them', async () => {
    const terminate = vi.spyOn(PortTerminator.prototype, 'terminateWithDetails');
    vi
      .spyOn(ProcessFinder.prototype, 'lookupPort')
      .mockImplementation(async (port) => ({
        processes: port === 3000 ? [proc(42, 3000)] : [],
        hiddenListeners: 0,
      }));

    const text = await runCli(['3000', '3001', '--dry-run']);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/Would terminate 1 process\(es\) on 2 port\(s\)/);
    expect(text.stdout).toMatch(/PID 42: node \(tcp\)/);
    expect(text.stdout).toMatch(/Command: node server.js/);

    const json = await runCli(['3000', '-nj']);
    expect(JSON.parse(json.stdout).data).toEqual({
      dryRun: true,
      ports: [{ port: 3000, processes: [proc(42, 3000)], hiddenListeners: 0 }],
      totalProcesses: 1,
    });
    expect(terminate).not.toHaveBeenCalled();
  });

  it('dry run reports a port held by a process the user cannot see', async () => {
    vi
      .spyOn(ProcessFinder.prototype, 'lookupPort')
      .mockResolvedValue({ processes: [], hiddenListeners: 1 });

    const text = await runCli(['5353', '--dry-run']);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/Would terminate 0 process\(es\) on 1 port\(s\)/);
    expect(text.stdout).toMatch(
      /Port 5353:\n {2}- busy, held by a process this user cannot see \(terminating it needs elevated privileges\)/
    );

    const json = await runCli(['5353', '-nj']);
    expect(JSON.parse(json.stdout).data.ports).toEqual([
      { port: 5353, processes: [], hiddenListeners: 1 },
    ]);
  });

  it('exits only after stdout and stderr are flushed', async () => {
    vi
      .spyOn(ProcessFinder.prototype, 'lookupPort')
      .mockResolvedValue({ processes: [], hiddenListeners: 0 });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const pending: Array<() => void> = [];
    const hold = ((_chunk: string, cb?: () => void) => {
      if (cb) pending.push(cb);
      return true;
    }) as typeof process.stdout.write;
    vi.spyOn(process.stdout, 'write').mockImplementation(hold);
    vi.spyOn(process.stderr, 'write').mockImplementation(hold);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as typeof process.exit);

    const run = new CLI().run(['3000', '--dry-run']);
    // Gate: wait until both flush markers were written, then check exit has not happened yet.
    while (pending.length < 2) await new Promise((resolve) => setImmediate(resolve));
    expect(exit).not.toHaveBeenCalled();
    pending.splice(0).forEach((cb) => cb());
    await run;
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('dry run fails loudly when the lookup fails', async () => {
    vi
      .spyOn(ProcessFinder.prototype, 'lookupPort')
      .mockRejectedValue(new Error('no lookup tool'));
    const result = await runCli(['3000', '--dry-run']);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/no lookup tool/);
  });

  it('reports unexpected errors from the terminator', async () => {
    vi
      .spyOn(PortTerminator.prototype, 'terminateWithDetails')
      .mockRejectedValueOnce(new PortTerminatorError('nope', ErrorCode.PERMISSION_DENIED))
      .mockRejectedValueOnce('weird');
    const typed = await runCli(['3000']);
    expect(typed.code).toBe(1);
    expect(typed.stderr).toMatch(/PortTerminatorError: nope/);
    const untyped = await runCli(['3000']);
    expect(untyped.stderr).toMatch(/Error: weird/);
  });

  it('--silent suppresses success output', async () => {
    vi
      .spyOn(PortTerminator.prototype, 'terminateWithDetails')
      .mockResolvedValue([{ port: 3000, success: true, processes: [proc(1, 3000)] }]);
    const result = await runCli(['3000', '-s']);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });
});
