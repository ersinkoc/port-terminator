import { describe, it, expect } from 'vitest';
import { ProcessKiller, protectedProcessReason } from '../../../src/core/process-killer';
import { PermissionError, ProcessKillError } from '../../../src/errors';
import { FakePlatform } from '../../helpers/fake-platform';

describe('protectedProcessReason', () => {
  it('protects PID 0/1, the current process and its parent', () => {
    expect(protectedProcessReason(0)).toMatch(/system process/);
    expect(protectedProcessReason(1)).toMatch(/system process/);
    expect(protectedProcessReason(process.pid)).toMatch(/current process/);
    expect(protectedProcessReason(process.ppid)).toMatch(/parent/);
    expect(protectedProcessReason(999999)).toBeUndefined();
  });

  it('protects the Windows System process (PID 4) on Windows only', () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      expect(protectedProcessReason(4)).toMatch(/System process/);
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(protectedProcessReason(4)).toBeUndefined();
    } finally {
      Object.defineProperty(process, 'platform', original);
    }
  });
});

describe('ProcessKiller', () => {
  describe('killProcess', () => {
    it('stops after SIGTERM when the process exits gracefully', async () => {
      const platform = new FakePlatform([{ pid: 500, ports: [3000] }]);
      await expect(new ProcessKiller(platform).killProcess(500)).resolves.toBe(true);
      expect(platform.signals.map((s) => s.signal)).toEqual(['SIGTERM']);
    });

    it('escalates to SIGKILL after gracefulTimeout (not a hard-coded 5s)', async () => {
      const platform = new FakePlatform([{ pid: 500, ports: [3000], ignores: ['SIGTERM'] }]);
      const started = Date.now();
      await expect(new ProcessKiller(platform).killProcess(500, false, 200)).resolves.toBe(true);
      const elapsed = Date.now() - started;

      expect(platform.signals.map((s) => s.signal)).toEqual(['SIGTERM', 'SIGKILL']);
      const gap = platform.signals[1]!.at - platform.signals[0]!.at;
      expect(gap).toBeGreaterThanOrEqual(190);
      expect(elapsed).toBeLessThan(1500);
    });

    it('sends SIGKILL immediately when forced or gracefulTimeout is 0', async () => {
      const forced = new FakePlatform([{ pid: 500, ports: [1] }]);
      await new ProcessKiller(forced).killProcess(500, true);
      expect(forced.signals.map((s) => s.signal)).toEqual(['SIGKILL']);

      const noGrace = new FakePlatform([{ pid: 500, ports: [1] }]);
      await new ProcessKiller(noGrace).killProcess(500, false, 0);
      expect(noGrace.signals.map((s) => s.signal)).toEqual(['SIGKILL']);
    });

    it('throws instead of reporting success when the process survives SIGKILL', async () => {
      const platform = new FakePlatform([
        { pid: 500, ports: [1], ignores: ['SIGTERM', 'SIGKILL'] },
      ]);
      await expect(new ProcessKiller(platform).killProcess(500, false, 50)).rejects.toThrow(
        /still running/
      );
    }, 10000);

    it('escalates when the graceful request itself fails (e.g. taskkill without /F)', async () => {
      const platform = new FakePlatform([{ pid: 500, ports: [1] }]);
      platform.killError = (_pid, force) => (force ? undefined : new ProcessKillError(500));
      await expect(new ProcessKiller(platform).killProcess(500)).resolves.toBe(true);
      expect(platform.signals.map((s) => s.signal)).toEqual(['SIGKILL']);
    });

    it('does not escalate on permission errors', async () => {
      const platform = new FakePlatform([{ pid: 500, ports: [1] }]);
      platform.killError = () => new PermissionError('denied', 500);
      await expect(new ProcessKiller(platform).killProcess(500)).rejects.toThrow(PermissionError);
      await expect(new ProcessKiller(platform).killProcess(500, true)).rejects.toThrow(
        PermissionError
      );
    });

    it.each([0, -1, 1.5, NaN, Number.MAX_VALUE])('rejects invalid PID %p', async (pid) => {
      const platform = new FakePlatform();
      await expect(new ProcessKiller(platform).killProcess(pid)).rejects.toThrow(/Invalid PID/);
      expect(platform.signals).toHaveLength(0);
    });

    it('refuses to kill PID 1, itself or its parent', async () => {
      const platform = new FakePlatform();
      const killer = new ProcessKiller(platform);
      for (const pid of [1, process.pid, process.ppid]) {
        await expect(killer.killProcess(pid, true)).rejects.toThrow(/refusing/);
      }
      expect(platform.signals).toHaveLength(0);
    });

    it('rejects an invalid gracefulTimeout', async () => {
      await expect(
        new ProcessKiller(new FakePlatform()).killProcess(500, false, -1)
      ).rejects.toThrow(/gracefulTimeout/);
    });
  });

  describe('terminateProcesses', () => {
    it('kills each PID once and reports failures with reasons', async () => {
      const platform = new FakePlatform([
        { pid: 10, ports: [3000] },
        { pid: 11, ports: [3000] },
      ]);
      platform.killError = (pid) => (pid === 11 ? new PermissionError('denied', 11) : undefined);
      const outcome = await new ProcessKiller(platform).terminateProcesses([
        { pid: 10, name: 'a', port: 3000, protocol: 'tcp' },
        { pid: 10, name: 'a', port: 3000, protocol: 'udp' },
        { pid: 11, name: 'b', port: 3000, protocol: 'tcp' },
        { pid: process.pid, name: 'me', port: 3000, protocol: 'tcp' },
      ]);

      expect(outcome.killed.map((p) => `${p.pid}/${p.protocol}`)).toEqual(['10/tcp', '10/udp']);
      const failed = outcome.failed.map((f) => [f.process.pid, f.error]);
      expect(failed.sort((a, b) => (a[0] === 11 ? -1 : b[0] === 11 ? 1 : 0))).toEqual([
        [11, 'denied'],
        [process.pid, expect.stringMatching(/refusing to terminate the current process/)],
      ]);
      expect(platform.signals.filter((s) => s.pid === 10)).toHaveLength(1);
    });

    it('kills processes concurrently so several stubborn ones do not add up', async () => {
      const platform = new FakePlatform(
        [1001, 1002, 1003, 1004].map((pid) => ({
          pid,
          ports: [3000],
          ignores: ['SIGTERM' as const],
        }))
      );
      const started = Date.now();
      const outcome = await new ProcessKiller(platform).terminateProcesses(
        [1001, 1002, 1003, 1004].map((pid) => ({ pid, name: 'n', port: 3000, protocol: 'tcp' })),
        false,
        300
      );
      expect(outcome.killed).toHaveLength(4);
      expect(Date.now() - started).toBeLessThan(1000);
    });
  });

  describe('port helpers', () => {
    it('killProcessesByPort validates the port before running anything', async () => {
      const platform = new FakePlatform();
      const killer = new ProcessKiller(platform);
      await expect(
        killer.killProcessesByPort('3000; touch /tmp/pwned' as unknown as number)
      ).rejects.toThrow(/Invalid port/);
      await expect(killer.killProcessesByPort(3000, false, 5000, 'http')).rejects.toThrow(
        /Invalid protocol/
      );
      expect(platform.lookupCalls).toBe(0);
    });

    it('killProcessesByPort only kills listeners of the requested protocol', async () => {
      const platform = new FakePlatform([
        { pid: 20, ports: [53], protocol: 'udp' },
        { pid: 21, ports: [53], protocol: 'tcp' },
      ]);
      const killed = await new ProcessKiller(platform).killProcessesByPort(53, true, 0, 'udp');
      expect(killed.map((p) => p.pid)).toEqual([20]);
      expect(platform.processes.get(21)?.alive).toBe(true);
    });

    it('killProcessesByPorts and killProcesses report per-item results', async () => {
      const platform = new FakePlatform([
        { pid: 30, ports: [4000] },
        { pid: 31, ports: [4001] },
      ]);
      const killer = new ProcessKiller(platform);
      const byPort = await killer.killProcessesByPorts([4000, 4001, 0], true);
      expect(byPort.get(4000)?.map((p) => p.pid)).toEqual([30]);
      expect(byPort.get(4001)?.map((p) => p.pid)).toEqual([31]);
      expect(byPort.get(0)).toEqual([]);

      const byPid = await killer.killProcesses([30, 1], true);
      expect(byPid.get(30)).toBe(true);
      expect(byPid.get(1)).toBe(false);
    });
  });

  it('uses the current OS platform by default', () => {
    expect(() => new ProcessKiller()).not.toThrow();
  });
});
