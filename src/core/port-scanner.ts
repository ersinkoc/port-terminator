import { ProcessFinder } from './process-finder';
import type { IProcessInfo } from '../types';
import { validatePort } from '../utils/validators';

const SCAN_CONCURRENCY = 8;

function validateCount(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}: ${value}. Must be a positive integer`);
  }
  return value;
}

export class PortScanner {
  private processFinder: ProcessFinder;

  /**
   * @param processFinder - Finder to use; defaults to one for the current OS.
   */
  constructor(processFinder?: ProcessFinder) {
    this.processFinder = processFinder ?? new ProcessFinder();
  }

  async scanPort(
    port: number,
    protocol?: string
  ): Promise<{
    port: number;
    available: boolean;
    processes: IProcessInfo[];
  }> {
    const { processes, hiddenListeners } = await this.processFinder.lookupPort(port, protocol);

    return {
      port: validatePort(port),
      available: processes.length === 0 && hiddenListeners === 0,
      processes,
    };
  }

  async scanPorts(
    ports: number[],
    protocol?: string
  ): Promise<
    Map<
      number,
      {
        port: number;
        available: boolean;
        processes: IProcessInfo[];
      }
    >
  > {
    const results = new Map();
    ports.forEach((port) => validatePort(port));

    // Each lookup spawns system tools; bound the concurrency so scanning a
    // large range does not exhaust process or file-descriptor limits.
    const queue = [...ports];
    const worker = async (): Promise<void> => {
      for (let port = queue.shift(); port !== undefined; port = queue.shift()) {
        results.set(port, await this.scanPort(port, protocol));
      }
    };
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, queue.length) }, worker));

    return new Map(ports.map((port) => [port, results.get(port)]));
  }

  async scanPortRange(
    start: number,
    end: number,
    protocol?: string
  ): Promise<{
    range: string;
    availablePorts: number[];
    busyPorts: Map<number, IProcessInfo[]>;
  }> {
    validatePort(start);
    validatePort(end);
    if (start > end) {
      throw new Error(`Invalid port range: ${start}-${end}. Start port must be <= end port`);
    }
    const ports: number[] = [];

    for (let port = start; port <= end; port++) {
      ports.push(port);
    }

    const scanResults = await this.scanPorts(ports, protocol);
    const availablePorts: number[] = [];
    const busyPorts = new Map<number, IProcessInfo[]>();

    for (const [port, result] of scanResults) {
      if (result.available) {
        availablePorts.push(port);
      } else {
        busyPorts.set(port, result.processes);
      }
    }

    return {
      range: `${start}-${end}`,
      availablePorts,
      busyPorts,
    };
  }

  async findAvailablePort(
    startPort = 3000,
    maxAttempts = 100,
    protocol?: string
  ): Promise<number | null> {
    validatePort(startPort);
    validateCount(maxAttempts, 'maxAttempts');
    for (let i = 0; i < maxAttempts; i++) {
      const port = startPort + i;

      // Stop if we exceed the maximum valid port number
      if (port > 65535) {
        break;
      }

      const isAvailable = await this.processFinder.isPortAvailable(port, protocol);

      if (isAvailable) {
        return port;
      }
    }

    return null;
  }

  async findAvailablePorts(
    count: number,
    startPort = 3000,
    maxAttempts = 1000,
    protocol?: string
  ): Promise<number[]> {
    validateCount(count, 'count');
    validatePort(startPort);
    validateCount(maxAttempts, 'maxAttempts');
    const availablePorts: number[] = [];
    let attempts = 0;
    let currentPort = startPort;

    while (availablePorts.length < count && attempts < maxAttempts) {
      // Stop if we exceed the maximum valid port number
      if (currentPort > 65535) {
        break;
      }

      const isAvailable = await this.processFinder.isPortAvailable(currentPort, protocol);

      if (isAvailable) {
        availablePorts.push(currentPort);
      }

      currentPort++;
      attempts++;
    }

    return availablePorts;
  }
}
