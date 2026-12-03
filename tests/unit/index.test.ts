import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  PortTerminator,
  killPort,
  killPorts,
  getProcessOnPort,
  getProcessesOnPort,
  isPortAvailable,
  waitForPort,
  TimeoutError,
  VERSION,
} from '../../src/index';
import { ProcessFinder } from '../../src/core/process-finder';
import { ProcessKiller } from '../../src/core/process-killer';
import type { IKillOutcome, IPortLookup, IProcessInfo } from '../../src/types';
import pkg from '../../package.json';

const proc = (pid: number, port: number): IProcessInfo => ({
  pid,
  name: `p${pid}`,
  port,
  protocol: 'tcp',
});

function mockLookup(table: Record<number, IPortLookup | Error | (() => Promise<IPortLookup>)>) {
  return vi.spyOn(ProcessFinder.prototype, 'lookupPort').mockImplementation(async (port) => {
    const entry = table[port];
    if (entry instanceof Error) throw entry;
    if (typeof entry === 'function') return entry();
    return entry ?? { processes: [], hiddenListeners: 0 };
  });
}

function mockKill(impl?: (processes: IProcessInfo[]) => Promise<IKillOutcome>) {
  return vi
    .spyOn(ProcessKiller.prototype, 'terminateProcesses')
    .mockImplementation(impl ?? (async (processes) => ({ killed: processes, failed: [] })));
}

afterEach(() => vi.restoreAllMocks());

describe('VERSION', () => {
  it('matches package.json', () => {
    expect(VERSION).toBe(pkg.version);
  });
});

describe('PortTerminator options', () => {
  it('applies defaults and normalises the protocol', async () => {
    const lookup = mockLookup({});
    await new PortTerminator({ method: 'TCP' as 'tcp', silent: true }).terminate(3000);
    expect(lookup).toHaveBeenCalledWith(3000, 'tcp');
  });

  it.each([
    [{ timeout: -1 }, /Invalid timeout/],
    [{ timeout: NaN }, /Invalid timeout/],
    [{ gracefulTimeout: -5 }, /Invalid gracefulTimeout/],
    [{ gracefulTimeout: Infinity }, /Invalid gracefulTimeout/],
    [{ method: 'http' as 'tcp' }, /Invalid protocol/],
  ])('rejects invalid options %p', (options, message) => {
    expect(() => new PortTerminator(options)).toThrow(message);
  });

  it('passes force and gracefulTimeout to the killer', async () => {
    mockLookup({ 3000: { processes: [proc(10, 3000)], hiddenListeners: 0 } });
    const kill = mockKill();
    await new PortTerminator({ force: true, gracefulTimeout: 1234, silent: true }).terminate(3000);
    expect(kill).toHaveBeenCalledWith([proc(10, 3000)], true, 1234);
  });
});

describe('PortTerminator.terminate*', () => {
  it('treats a port with no listener as success', async () => {
    mockLookup({});
    const kill = mockKill();
    const terminator = new PortTerminator({ silent: true });
    expect(await terminator.terminate(3000)).toBe(true);
    expect(await terminator.terminateWithDetails([3000])).toEqual([
      { port: 3000, success: true, processes: [] },
    ]);
    expect(kill).not.toHaveBeenCalled();
  });

  it('kills the processes found by the single lookup (no second lookup)', async () => {
    const lookup = mockLookup({
      3000: { processes: [proc(10, 3000), proc(11, 3000)], hiddenListeners: 0 },
    });
    mockKill();
    const results = await new PortTerminator({ silent: true }).terminateWithDetails([3000]);
    expect(results).toEqual([
      { port: 3000, success: true, processes: [proc(10, 3000), proc(11, 3000)] },
    ]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('reports which processes could not be killed and why', async () => {
    mockLookup({ 3000: { processes: [proc(10, 3000), proc(11, 3000)], hiddenListeners: 0 } });
    mockKill(async (processes) => ({
      killed: [processes[0]!],
      failed: [{ process: processes[1]!, error: 'Permission denied' }],
    }));
    const terminator = new PortTerminator({ silent: true });
    const [result] = await terminator.terminateWithDetails([3000]);
    expect(result).toEqual({
      port: 3000,
      success: false,
      processes: [proc(10, 3000)],
      error: 'PID 11 (p11): Permission denied',
    });
    expect(await terminator.terminate(3000)).toBe(false);
  });

  it('fails (instead of claiming success) when the port is held by an invisible process', async () => {
    mockLookup({ 5432: { processes: [], hiddenListeners: 1 } });
    const [result] = await new PortTerminator({ silent: true }).terminateWithDetails([5432]);
    expect(result!.success).toBe(false);
    expect(result!.error).toMatch(/not visible to the current user/);
  });

  it('fails when an invisible process still holds the port after the visible ones were killed', async () => {
    mockLookup({ 5353: { processes: [proc(11, 5353)], hiddenListeners: 1 } });
    mockKill();
    const terminator = new PortTerminator({ silent: true });
    const [result] = await terminator.terminateWithDetails([5353]);
    expect(result).toEqual({
      port: 5353,
      success: false,
      processes: [proc(11, 5353)],
      error:
        'Port 5353 is in use by a process that is not visible to the current user (try again with elevated privileges)',
    });
    expect(await terminator.terminate(5353)).toBe(false);
  });

  it('turns lookup errors into per-port failures', async () => {
    mockLookup({ 3001: new Error('No port lookup tool found') });
    const results = await new PortTerminator({ silent: true }).terminateMultiple([3000, 3001]);
    expect(results).toEqual(
      new Map([
        [3000, true],
        [3001, false],
      ])
    );
  });

  it('enforces the overall timeout option', async () => {
    mockLookup({ 3000: () => new Promise<IPortLookup>(() => undefined) });
    const started = Date.now();
    const [result] = await new PortTerminator({ timeout: 200, silent: true }).terminateWithDetails([
      3000,
    ]);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result).toMatchObject({ port: 3000, success: false });
    expect(result!.error).toMatch(/timed out after 200ms/);
  });

  it('timeout 0 disables the overall limit', async () => {
    mockLookup({
      3000: () =>
        new Promise<IPortLookup>((resolve) =>
          setTimeout(() => resolve({ processes: [], hiddenListeners: 0 }), 50)
        ),
    });
    expect(await new PortTerminator({ timeout: 0, silent: true }).terminate(3000)).toBe(true);
  });

  it('honours a timeout longer than the 32-bit setTimeout limit', async () => {
    vi.useFakeTimers();
    try {
      const MAX = 2 ** 31 - 1;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      mockLookup({
        3000: async () => {
          await gate;
          return { processes: [], hiddenListeners: 0 };
        },
      });
      const terminator = new PortTerminator({ timeout: MAX + 5000, silent: true });

      const slow = terminator.terminateWithDetails([3000]);
      await vi.advanceTimersByTimeAsync(MAX);
      release();
      expect((await slow)[0]).toMatchObject({ port: 3000, success: true });

      mockLookup({ 3000: () => new Promise<IPortLookup>(() => undefined) });
      const stuck = terminator.terminateWithDetails([3000]);
      await vi.advanceTimersByTimeAsync(MAX + 5000);
      expect((await stuck)[0]!.error).toMatch(/timed out after 2147488647ms/);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a late failure after the timeout does not become an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      mockLookup({
        3000: () =>
          new Promise<IPortLookup>((_, reject) => setTimeout(() => reject(new Error('late')), 100)),
      });
      await new PortTerminator({ timeout: 20, silent: true }).terminateWithDetails([3000]);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('deduplicates ports and validates every port before doing anything', async () => {
    const lookup = mockLookup({});
    const terminator = new PortTerminator({ silent: true });
    expect(await terminator.terminateWithDetails([3000, 3000])).toHaveLength(1);
    lookup.mockClear();
    await expect(terminator.terminate([3000, '80abc' as unknown as number])).rejects.toThrow(
      /Invalid port/
    );
    await expect(terminator.terminateMultiple([0])).rejects.toThrow(/Invalid port/);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('logs progress unless silent', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockLookup({
      3000: { processes: [proc(10, 3000)], hiddenListeners: 0 },
      3001: new Error('boom'),
    });
    mockKill();
    await new PortTerminator().terminate([3000, 3001, 3002]);
    const output = [...log.mock.calls, ...error.mock.calls].map((c) => String(c[0])).join('\n');
    expect(output).toMatch(/Successfully terminated 1 process\(es\) on port 3000/);
    expect(output).toMatch(/Port 3001: boom/);
    expect(output).toMatch(/No processes found on port 3002/);
  });
});

describe('PortTerminator queries', () => {
  it('getProcesses / isPortAvailable validate and forward the protocol', async () => {
    const find = vi.spyOn(ProcessFinder.prototype, 'findByPort').mockResolvedValue([proc(1, 80)]);
    const avail = vi.spyOn(ProcessFinder.prototype, 'isPortAvailable').mockResolvedValue(false);
    const terminator = new PortTerminator({ method: 'udp' });
    expect(await terminator.getProcesses(80)).toEqual([proc(1, 80)]);
    expect(await terminator.isPortAvailable(80)).toBe(false);
    expect(find).toHaveBeenCalledWith(80, 'udp');
    expect(avail).toHaveBeenCalledWith(80, 'udp');
    await expect(terminator.getProcesses(-1)).rejects.toThrow(/Invalid port/);
    await expect(terminator.isPortAvailable(65536)).rejects.toThrow(/Invalid port/);
  });

  it('waitForPort uses the given or the default timeout and throws TimeoutError', async () => {
    const wait = vi
      .spyOn(ProcessFinder.prototype, 'waitForPortToBeAvailable')
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const terminator = new PortTerminator({ timeout: 777 });
    expect(await terminator.waitForPort(3000, 0)).toBe(true);
    expect(await terminator.waitForPort(3000)).toBe(true);
    await expect(terminator.waitForPort(3000, 10)).rejects.toThrow(TimeoutError);
    expect(wait.mock.calls.map((c) => c[1])).toEqual([0, 777, 10]);
    await expect(terminator.waitForPort(3000, -1)).rejects.toThrow(/Invalid timeout/);
  });
});

describe('convenience functions', () => {
  it('wrap PortTerminator', async () => {
    mockLookup({ 3000: { processes: [proc(10, 3000)], hiddenListeners: 0 } });
    mockKill();
    vi.spyOn(ProcessFinder.prototype, 'findByPort').mockImplementation(async (port) =>
      port === 3000 ? [proc(10, 3000), proc(11, 3000)] : []
    );
    vi.spyOn(ProcessFinder.prototype, 'isPortAvailable').mockResolvedValue(true);
    vi.spyOn(ProcessFinder.prototype, 'waitForPortToBeAvailable').mockResolvedValue(true);

    expect(await killPort(3000, { silent: true })).toBe(true);
    expect(await killPorts([3000, 3001], { silent: true })).toEqual(
      new Map([
        [3000, true],
        [3001, true],
      ])
    );
    expect(await getProcessOnPort(3000)).toEqual(proc(10, 3000));
    expect(await getProcessOnPort(3001)).toBeNull();
    expect(await getProcessesOnPort(3000)).toHaveLength(2);
    expect(await isPortAvailable(3000)).toBe(true);
    expect(await waitForPort(3000, 100)).toBe(true);
  });
});
