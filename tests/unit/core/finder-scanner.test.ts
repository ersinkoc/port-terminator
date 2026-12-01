import { describe, it, expect } from 'vitest';
import { ProcessFinder } from '../../../src/core/process-finder';
import { PortScanner } from '../../../src/core/port-scanner';
import type { IPlatformImplementation } from '../../../src/types';
import { FakePlatform } from '../../helpers/fake-platform';

const MALICIOUS = '3000; touch /tmp/pwned' as unknown as number;

describe('ProcessFinder', () => {
  it('validates ports and protocols before calling the platform', async () => {
    const platform = new FakePlatform();
    const finder = new ProcessFinder(platform);
    for (const bad of [MALICIOUS, 0, -1, 65536, 1.5, NaN]) {
      await expect(finder.findByPort(bad)).rejects.toThrow(/Invalid port/);
      await expect(finder.isPortAvailable(bad)).rejects.toThrow(/Invalid port/);
      await expect(finder.lookupPort(bad)).rejects.toThrow(/Invalid port/);
    }
    await expect(finder.findByPort(3000, 'icmp')).rejects.toThrow(/Invalid protocol/);
    expect(platform.lookupCalls).toBe(0);
  });

  it('finds processes and reports availability', async () => {
    const platform = new FakePlatform([{ pid: 40, ports: [3000] }]);
    platform.hidden.set(5432, 1);
    const finder = new ProcessFinder(platform);
    expect((await finder.findByPort(3000)).map((p) => p.pid)).toEqual([40]);
    expect(await finder.isPortAvailable(3000)).toBe(false);
    expect(await finder.isPortAvailable(3001)).toBe(true);
    expect(await finder.lookupPort(5432)).toEqual({ processes: [], hiddenListeners: 1 });
  });

  it('lookupPort falls back to findProcessesByPort for platforms without lookupPort', async () => {
    const minimal: IPlatformImplementation = {
      findProcessesByPort: async (port) => [{ pid: 9, name: 'x', port, protocol: 'tcp' }],
      killProcess: async () => true,
      isPortAvailable: async () => false,
      isProcessRunning: async () => false,
    };
    expect(await new ProcessFinder(minimal).lookupPort(80)).toEqual({
      processes: [{ pid: 9, name: 'x', port: 80, protocol: 'tcp' }],
      hiddenListeners: 0,
    });
  });

  it('findByPorts maps failures to empty lists', async () => {
    const finder = new ProcessFinder(new FakePlatform([{ pid: 41, ports: [3000] }]));
    const result = await finder.findByPorts([3000, 0]);
    expect(result.get(3000)?.map((p) => p.pid)).toEqual([41]);
    expect(result.get(0)).toEqual([]);
  });

  it('waits for a port to become available or busy, honouring the timeout', async () => {
    const platform = new FakePlatform([{ pid: 42, ports: [3000] }]);
    const finder = new ProcessFinder(platform);

    expect(await finder.waitForPortToBeAvailable(3000, 0)).toBe(false);
    expect(await finder.waitForPortToBeBusy(3000, 0)).toBe(true);
    expect(await finder.waitForPortToBeAvailable(3001, 0)).toBe(true);

    setTimeout(() => {
      (platform.processes.get(42) as { alive: boolean }).alive = false;
    }, 100);
    const started = Date.now();
    expect(await finder.waitForPortToBeAvailable(3000, 5000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);

    const busyStart = Date.now();
    expect(await finder.waitForPortToBeBusy(3000, 300)).toBe(false);
    expect(Date.now() - busyStart).toBeGreaterThanOrEqual(290);

    await expect(finder.waitForPortToBeAvailable(3000, -1)).rejects.toThrow(/Invalid timeout/);
  });

  it('uses the current OS platform by default', () => {
    expect(() => new ProcessFinder()).not.toThrow();
  });
});

describe('PortScanner', () => {
  const platform = new FakePlatform([
    { pid: 50, ports: [3000] },
    { pid: 51, ports: [3002] },
  ]);
  platform.hidden.set(3003, 1);
  const scanner = new PortScanner(new ProcessFinder(platform));

  it('scans single ports, lists and ranges', async () => {
    expect(await scanner.scanPort(3000)).toEqual({
      port: 3000,
      available: false,
      processes: [{ pid: 50, name: 'proc-50', port: 3000, protocol: 'tcp' }],
    });
    expect((await scanner.scanPort(3003)).available).toBe(false);

    const many = await scanner.scanPorts([3002, 3001]);
    expect([...many.keys()]).toEqual([3002, 3001]);
    expect(many.get(3001)?.available).toBe(true);

    const range = await scanner.scanPortRange(3000, 3004);
    expect(range.range).toBe('3000-3004');
    expect(range.availablePorts.sort()).toEqual([3001, 3004]);
    expect([...range.busyPorts.keys()].sort()).toEqual([3000, 3002, 3003]);
  });

  it('bounds the number of concurrent lookups', async () => {
    let active = 0;
    let peak = 0;
    const slow: IPlatformImplementation = {
      findProcessesByPort: async () => [],
      lookupPort: async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
        return { processes: [], hiddenListeners: 0 };
      },
      killProcess: async () => true,
      isPortAvailable: async () => true,
      isProcessRunning: async () => false,
    };
    const result = await new PortScanner(new ProcessFinder(slow)).scanPortRange(1000, 1099);
    expect(result.availablePorts).toHaveLength(100);
    expect(peak).toBeLessThanOrEqual(8);
  });

  it('finds available ports', async () => {
    expect(await scanner.findAvailablePort(3000)).toBe(3001);
    expect(await scanner.findAvailablePort(3000, 1)).toBeNull();
    expect(await scanner.findAvailablePort(65535, 5)).toBe(65535);
    expect(await scanner.findAvailablePorts(2, 3000)).toEqual([3001, 3004]);
    expect(await scanner.findAvailablePorts(3, 65534, 10)).toEqual([65534, 65535]);
  });

  it('validates its inputs', async () => {
    await expect(scanner.scanPort(MALICIOUS)).rejects.toThrow(/Invalid port/);
    await expect(scanner.scanPorts([3000, 70000])).rejects.toThrow(/Invalid port/);
    await expect(scanner.scanPortRange(10, 5)).rejects.toThrow(/Invalid port range/);
    await expect(scanner.scanPortRange(0, 5)).rejects.toThrow(/Invalid port/);
    await expect(scanner.findAvailablePort(0)).rejects.toThrow(/Invalid port/);
    await expect(scanner.findAvailablePort(3000, 0)).rejects.toThrow(/maxAttempts/);
    await expect(scanner.findAvailablePorts(0)).rejects.toThrow(/count/);
    await expect(scanner.findAvailablePorts(1, 3000, 1.5)).rejects.toThrow(/maxAttempts/);
  });

  it('uses the current OS platform by default', () => {
    expect(() => new PortScanner()).not.toThrow();
  });
});
