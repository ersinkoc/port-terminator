/**
 * README examples, verbatim. Every ```typescript block of README.md is either
 * reproduced below between `README` markers (imports omitted: they are hoisted
 * to the top of this file and checked against the package entry) or is an API
 * listing whose names are checked. The drift guard at the bottom fails when a
 * README block changes without this file being updated.
 *
 * The README examples use fixed ports (3000, 8080, ...). They run against an
 * in-memory platform (`createPlatform` is mocked), so they never look at or
 * signal a real process. The output the README shows for a real listener is
 * checked separately against a child process this file spawns on an ephemeral
 * port; tests/setup.ts blocks signals to every other PID.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { spawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import * as api from '../../src/index';
import {
  PortTerminator,
  killPort,
  killPorts,
  getProcessOnPort,
  getProcessesOnPort,
  PortScanner,
  PermissionError,
} from '../../src/index';
import type {
  IPlatformImplementation,
  IPortLookup,
  IPortTerminatorOptions as RealOptions,
  IProcessInfo as RealProcessInfo,
  ITerminationResult as RealTerminationResult,
} from '../../src/types';
import type * as platformsModule from '../../src/platforms';
import { allowSignals } from '../setup';

const platform = vi.hoisted(() => ({ fake: undefined as IPlatformImplementation | undefined }));

vi.mock('../../src/platforms', async (importOriginal) => {
  const actual = await importOriginal<typeof platformsModule>();
  return { ...actual, createPlatform: () => platform.fake ?? actual.createPlatform() };
});

// vitest runs from the package root
const readmePath = resolve(process.cwd(), 'README.md');
const thisFile = resolve(process.cwd(), 'tests/readme/readme-examples.test.ts');

interface FakeListener extends RealProcessInfo {
  alive?: boolean;
  /** Killing it fails like a process of another user. */
  denied?: boolean;
}

/** In-memory platform: a listener dies on the first signal unless it is `denied`. */
class ReadmePlatform implements IPlatformImplementation {
  readonly signals: Array<{ pid: number; force: boolean }> = [];

  constructor(private readonly listeners: FakeListener[]) {
    for (const listener of listeners) listener.alive = true;
  }

  private on(port: number, protocol = 'both'): RealProcessInfo[] {
    return this.listeners
      .filter((l) => l.alive && l.port === port)
      .filter((l) => protocol === 'both' || l.protocol === protocol)
      .map((l) => {
        const info: RealProcessInfo = { pid: l.pid, name: l.name, port, protocol: l.protocol };
        if (l.command !== undefined) info.command = l.command;
        return info;
      });
  }

  async findProcessesByPort(port: number, protocol?: string): Promise<RealProcessInfo[]> {
    return this.on(port, protocol);
  }

  async lookupPort(port: number, protocol?: string): Promise<IPortLookup> {
    return { processes: this.on(port, protocol), hiddenListeners: 0 };
  }

  async isPortAvailable(port: number, protocol?: string): Promise<boolean> {
    return this.on(port, protocol).length === 0;
  }

  async killProcess(pid: number, force = false): Promise<boolean> {
    const mine = this.listeners.filter((l) => l.pid === pid);
    if (mine.some((l) => l.denied)) {
      throw new PermissionError(`Permission denied when trying to kill process ${pid}`, pid);
    }
    this.signals.push({ pid, force });
    for (const l of mine) l.alive = false;
    return true;
  }

  async isProcessRunning(pid: number): Promise<boolean> {
    return this.listeners.some((l) => l.pid === pid && l.alive);
  }
}

function usePlatform(listeners: FakeListener[]): ReadmePlatform {
  const fake = new ReadmePlatform(listeners);
  platform.fake = fake;
  return fake;
}

/** console.log calls of the example; the Logger's timestamped lines are dropped. */
function captureLogs(): unknown[][] {
  const logs: unknown[][] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    if (typeof args[0] === 'string' && /^\[\d{4}-\d\d-\d\dT/.test(args[0])) return;
    logs.push(args);
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  return logs;
}

beforeEach(() => {
  platform.fake = undefined;
});

afterEach(() => {
  platform.fake = undefined;
  vi.restoreAllMocks();
});

describe('README examples (in-memory platform)', () => {
  it('Basic Usage', async () => {
    const fake = usePlatform([
      { pid: 1234, name: 'node', port: 3000, protocol: 'tcp' },
      { pid: 1300, name: 'node', port: 8080, protocol: 'tcp' },
      { pid: 1301, name: 'python', port: 9000, protocol: 'udp' },
      { pid: 1234, name: 'node', port: 3000, protocol: 'tcp' },
    ]);
    const second = new ReadmePlatform([{ pid: 1234, name: 'node', port: 3000, protocol: 'tcp' }]);
    const logs = captureLogs();
    const run = async () => {
      // README:begin
      // Simple one-liner to kill a port
      await killPort(3000);

      // Kill multiple ports
      await killPorts([3000, 8080, 9000]);

      // Get process information
      platform.fake = second; // (test) a new listener took port 3000
      const process = await getProcessOnPort(3000);
      console.log(process); // { pid: 1234, name: 'node', port: 3000, protocol: 'tcp', ... }
      // README:end
    };
    await run();
    expect(fake.signals).toEqual([
      { pid: 1234, force: false },
      { pid: 1300, force: false },
      { pid: 1301, force: false },
    ]);
    expect(logs).toEqual([[{ pid: 1234, name: 'node', port: 3000, protocol: 'tcp' }]]);
    expect(PortTerminator).toBeTypeOf('function'); // imported by the README block too
  });

  it('Advanced Usage', async () => {
    usePlatform([
      { pid: 1234, name: 'node', port: 3000, protocol: 'tcp' },
      { pid: 4321, name: 'node', port: 8080, protocol: 'tcp', denied: true },
    ]);
    const logs = captureLogs();
    // README:begin
    const terminator = new PortTerminator({
      method: 'tcp',           // Only target TCP processes
      force: false,            // Send SIGTERM first...
      gracefulTimeout: 5000,   // ...and SIGKILL if still running after 5s
      timeout: 30000,          // Time limit for one terminate call (0 = none)
      silent: false            // Enable logging
    });

    // Terminate with detailed results
    const results = await terminator.terminateWithDetails([3000, 8080]);
    console.log(results);
    /*
    [
      {
        port: 3000,
        success: true,
        processes: [{ pid: 1234, name: 'node', ... }]
      },
      {
        port: 8080,
        success: false,
        processes: [],
        error: 'PID 4321 (node): Permission denied when trying to kill process 4321'
      }
    ]
    */

    // Check if port is available
    const isAvailable = await terminator.isPortAvailable(3000);

    // Wait for port to become available
    await terminator.waitForPort(3000, 10000); // Wait up to 10 seconds

    // Get all processes on a port
    const processes = await terminator.getProcesses(3000);
    // README:end
    expect(logs).toEqual([
      [
        [
          {
            port: 3000,
            success: true,
            processes: [{ pid: 1234, name: 'node', port: 3000, protocol: 'tcp' }],
          },
          {
            port: 8080,
            success: false,
            processes: [],
            error: 'PID 4321 (node): Permission denied when trying to kill process 4321',
          },
        ],
      ],
    ]);
    expect(isAvailable).toBe(true);
    expect(processes).toEqual([]);
  });

  it('Port Scanning & Management', async () => {
    usePlatform([
      { pid: 10, name: 'node', port: 3000, protocol: 'tcp' },
      { pid: 11, name: 'node', port: 3001, protocol: 'tcp' },
      { pid: 12, name: 'node', port: 3003, protocol: 'tcp' },
      { pid: 13, name: 'node', port: 3005, protocol: 'tcp' },
      { pid: 14, name: 'node', port: 3006, protocol: 'tcp' },
      { pid: 15, name: 'node', port: 8080, protocol: 'tcp' },
    ]);
    const logs = captureLogs();
    // README:begin
    const scanner = new PortScanner();

    // Scan a single port
    const result = await scanner.scanPort(3000);
    console.log(result); // { port: 3000, available: false, processes: [...] }

    // Scan multiple ports
    const results = await scanner.scanPorts([3000, 8080, 9000]);

    // Scan a port range
    const rangeResult = await scanner.scanPortRange(3000, 3010);
    console.log(rangeResult.availablePorts); // [3002, 3004, 3007, ...]

    // Find next available port
    const availablePort = await scanner.findAvailablePort(3000); // Returns 3001 if 3000 is busy

    // Find multiple available ports
    const availablePorts = await scanner.findAvailablePorts(5, 3000); // Find 5 available ports starting from 3000
    // README:end
    expect(logs).toEqual([
      [
        {
          port: 3000,
          available: false,
          processes: [{ pid: 10, name: 'node', port: 3000, protocol: 'tcp' }],
        },
      ],
      [[3002, 3004, 3007, 3008, 3009, 3010]],
    ]);
    expect([...results.entries()].map(([port, r]) => [port, r.available])).toEqual([
      [3000, false],
      [8080, false],
      [9000, true],
    ]);
    expect(availablePort).toBe(3002); // 3000 and 3001 are busy here
    usePlatform([{ pid: 10, name: 'node', port: 3000, protocol: 'tcp' }]);
    await expect(new PortScanner().findAvailablePort(3000)).resolves.toBe(3001);
    expect(availablePorts).toEqual([3002, 3004, 3007, 3008, 3009]);
  });

  it('Express.js Development', async () => {
    const fake = usePlatform([{ pid: 77, name: 'node', port: 3000, protocol: 'tcp' }]);
    const logs = captureLogs();
    const listening: number[] = [];
    // stands in for the express package (not a dependency of this repo)
    const express = () => ({
      listen(port: number, callback: () => void) {
        listening.push(port);
        callback();
      },
    });
    // README:begin
    async function startServer() {
      // Kill any existing process on port 3000
      await killPort(3000);

      const app = express();
      app.listen(3000, () => {
        console.log('Server running on port 3000');
      });
    }
    // README:end
    await startServer();
    expect(fake.signals).toEqual([{ pid: 77, force: false }]);
    expect(listening).toEqual([3000]);
    expect(logs).toEqual([['Server running on port 3000']]);
  });

  it('Development Script', async () => {
    const fake = usePlatform([
      { pid: 21, name: 'node', port: 3000, protocol: 'tcp' },
      { pid: 22, name: 'node', port: 8080, protocol: 'tcp' },
      { pid: 23, name: 'node', port: 9000, protocol: 'tcp', denied: true },
    ]);
    const logs = captureLogs();
    // README:begin
    async function cleanupPorts() {
      const terminator = new PortTerminator({
        force: true,
        silent: true
      });

      // Clean up common development ports
      const devPorts = [3000, 3001, 8080, 8081, 9000];
      const results = await terminator.terminateMultiple(devPorts);

      const cleaned = Array.from(results.entries())
        .filter(([_, success]) => success)
        .map(([port, _]) => port);

      console.log(`Cleaned ports: ${cleaned.join(', ')}`);
    }
    // README:end
    await cleanupPorts();
    expect(fake.signals).toEqual([
      { pid: 21, force: true },
      { pid: 22, force: true },
    ]);
    // a port that had no listener counts as clean; 9000 is held by another user's process
    expect(logs).toEqual([['Cleaned ports: 3000, 3001, 8080, 8081']]);
  });

  it('Docker Container Management', async () => {
    const fake = usePlatform([
      { pid: 31, name: 'docker-proxy', port: 5432, protocol: 'tcp', command: 'docker-proxy -proto tcp' },
      { pid: 32, name: 'node', port: 3000, protocol: 'tcp', command: 'node server.js' },
    ]);
    const logs = captureLogs();
    // README:begin
    async function manageDockerPort(port: number) {
      const processes = await getProcessesOnPort(port);

      const dockerProcesses = processes.filter(p =>
        p.command?.includes('docker') || p.name?.includes('docker')
      );

      if (dockerProcesses.length > 0) {
        console.log(`Found Docker processes on port ${port}`);
        await killPort(port, { force: true });
      }
    }
    // README:end
    await manageDockerPort(3000);
    await manageDockerPort(5432);
    expect(fake.signals).toEqual([{ pid: 31, force: true }]);
    expect(logs).toEqual([['Found Docker processes on port 5432']]);
  });
});

// README:begin
interface IPortTerminatorOptions {
  method?: 'tcp' | 'udp' | 'both';  // Default: 'both'
  timeout?: number;                  // Default: 30000
  force?: boolean;                   // Default: false
  silent?: boolean;                  // Default: false
  gracefulTimeout?: number;          // Default: 5000
}

interface IProcessInfo {
  pid: number;
  name: string;
  port: number;
  protocol: string;
  command?: string;
  user?: string;
}

interface ITerminationResult {
  port: number;
  success: boolean;
  processes: IProcessInfo[];
  error?: string;
}
// README:end

/** Compiles only when A and B are mutually assignable. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const typesMatch: [
  Same<IPortTerminatorOptions, RealOptions>,
  Same<IProcessInfo, RealProcessInfo>,
  Same<ITerminationResult, RealTerminationResult>,
  Same<Required<IPortTerminatorOptions>, Required<RealOptions>>,
  Same<Required<IProcessInfo>, Required<RealProcessInfo>>,
  Same<Required<ITerminationResult>, Required<RealTerminationResult>>,
] = [true, true, true, true, true, true];

describe('README Types', () => {
  it('the README interfaces match the exported types (checked by tsc)', () => {
    expect(typesMatch).toEqual([true, true, true, true, true, true]);
  });

  it('the documented option defaults are the real ones', () => {
    const options = (new PortTerminator() as unknown as { options: Required<RealOptions> })
      .options;
    expect(options).toEqual({
      method: 'both',
      timeout: 30000,
      force: false,
      silent: false,
      gracefulTimeout: 5000,
    });
  });
});

function readmeBlocks(): string[] {
  const readme = readFileSync(readmePath, 'utf8');
  return [...readme.matchAll(/```(?:ts|typescript|js|javascript)\n([\s\S]*?)```/g)].map(
    (m) => m[1] as string
  );
}

describe('README API listings', () => {
  const blocks = readmeBlocks();
  const listing = (start: string) => {
    const block = blocks.find((b) => b.startsWith(start));
    expect(block, start).toBeDefined();
    return block ?? '';
  };

  it('PortTerminator Class lists methods that exist', () => {
    const names = [...listing('class PortTerminator').matchAll(/^ {2}(\w+)\(/gm)].map(
      (m) => m[1] as string
    );
    expect(names).toEqual([
      'constructor',
      'terminate',
      'terminateMultiple',
      'terminateWithDetails',
      'getProcesses',
      'isPortAvailable',
      'waitForPort',
    ]);
    for (const name of names) {
      expect(typeof PortTerminator.prototype[name as keyof PortTerminator], name).toBe('function');
    }
  });

  it('Convenience Functions are exported', () => {
    const block = listing('// Simple termination functions');
    const names = [...block.matchAll(/^(\w+)\(.*\): Promise/gm)];
    expect(names.map((m) => m[1])).toEqual([
      'killPort',
      'killPorts',
      'getProcessOnPort',
      'getProcessesOnPort',
      'isPortAvailable',
      'waitForPort',
    ]);
    for (const m of names) {
      expect(typeof (api as Record<string, unknown>)[m[1] as string], m[1]).toBe('function');
    }
  });
});

describe('README imports', () => {
  it('every name a README block imports is exported by the package', () => {
    let checked = 0;
    for (const block of readmeBlocks()) {
      for (const m of block.matchAll(/^import \{([^}]*)\} from '@oxog\/port-terminator';$/gm)) {
        for (const name of (m[1] as string).split(',').map((n) => n.trim())) {
          expect((api as Record<string, unknown>)[name], name).toBeDefined();
          checked++;
        }
      }
    }
    expect(checked).toBe(10);
  });

  it('a block with imports imports every package export it uses', () => {
    for (const block of readmeBlocks()) {
      if (!block.startsWith('import ')) continue;
      const imported = new Set(
        [...block.matchAll(/^import \{([^}]*)\} from '[^']+';$/gm)].flatMap((m) =>
          (m[1] as string).split(',').map((n) => n.trim())
        )
      );
      for (const m of block.matchAll(/(?<![.\w])(\w+)\(/g)) {
        const name = m[1] as string;
        if (name in api) expect(imported.has(name), `${name} is not imported:\n${block}`).toBe(true);
      }
    }
  });
});

describe('README output for a real listener', () => {
  let child: ChildProcess | undefined;

  afterEach(() => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    child = undefined;
  });

  it(
    'getProcessOnPort and killPort on a node process this test started (ephemeral port)',
    { skip: process.platform === 'win32' },
    async () => {
      child = spawn(
        process.execPath,
        [
          '-e',
          `const s = require('net').createServer(); s.listen(0, '127.0.0.1', () => console.log(s.address().port));`,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] }
      );
      allowSignals(child.pid);
      const exited = new Promise((done) => child?.once('exit', done));
      const port = await new Promise<number>((done, fail) => {
        child?.once('error', fail);
        child?.stdout?.once('data', (data: Buffer) => done(Number(String(data).trim())));
      });

      const info = await getProcessOnPort(port);
      expect(info).toMatchObject({ pid: child.pid, port, protocol: 'tcp' });
      // `name` is the name the OS reports (ps, ss, lsof). On Linux that is the kernel's comm,
      // which Node 24 sets to "MainThread"; older Node versions and other systems show node.
      const expectedName =
        process.platform === 'linux'
          ? readFileSync(`/proc/${child.pid}/comm`, 'utf8').trim()
          : expect.stringMatching(/node/i);
      expect(info?.name).toEqual(expectedName);

      await expect(killPort(port, { silent: true })).resolves.toBe(true);
      await exited;
      await expect(api.isPortAvailable(port)).resolves.toBe(true);
    }
  );
});

describe('README drift guard', () => {
  it('every README example is reproduced verbatim in this file', () => {
    const source = readFileSync(thisFile, 'utf8');
    const normalize = (code: string) => code.replace(/\s+/g, ' ').trim();
    // lines marked "(test)" are setup inside an example, not part of it
    const reproduced = [...source.matchAll(/\/\/ README:begin\n([\s\S]*?)\/\/ README:end/g)].map(
      (m) => normalize((m[1] as string).replace(/^.*\/\/ \(test\).*\n/gm, ''))
    );
    const blocks = readmeBlocks();
    let checked = 0;
    for (const block of blocks) {
      if (block.startsWith('class PortTerminator') || block.startsWith('// Simple termination')) {
        continue; // API listings, checked above
      }
      const code = normalize(block.replace(/^import .*\n/gm, ''));
      expect(reproduced, code.slice(0, 60)).toContain(code);
      checked++;
    }
    expect(blocks).toHaveLength(9);
    expect(checked).toBe(7);
    expect(reproduced).toHaveLength(7);
  });
});
