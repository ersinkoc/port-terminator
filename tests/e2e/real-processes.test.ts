import { describe, it, expect, afterEach } from 'vitest';
/**
 * End-to-end tests against real processes listening on ephemeral ports.
 * Only processes spawned by these tests are ever terminated: tests/setup.ts
 * blocks signals to every PID not registered with allowSignals().
 */
import { spawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import * as net from 'net';
import {
  PortTerminator,
  killPort,
  getProcessesOnPort,
  isPortAvailable,
  waitForPort,
} from '../../src/index';
import { allowSignals } from '../setup';

const isWindows = process.platform === 'win32';
const children: ChildProcess[] = [];

interface Started {
  child: ChildProcess;
  port: number;
  extra: number[];
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/** Spawns `node -e code`; the code must print "<port> [extra pids...]" once ready. */
function start(code: string): Promise<Started> {
  const child = spawn(process.execPath, ['-e', code], {
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  children.push(child);
  allowSignals(child.pid);
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once('exit', (exitCode, signal) => resolve({ code: exitCode, signal }))
  );
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout?.once('data', (data: Buffer) => {
      const [port, ...extra] = String(data).trim().split(/\s+/).map(Number);
      extra.forEach(allowSignals); // PIDs the child spawned itself
      resolve({ child, port: port!, extra, exited });
    });
  });
}

const TCP_SERVER = `
  const s = require('net').createServer((c) => c.on('error', () => {}));
  s.listen(0, '127.0.0.1', () => console.log(s.address().port));`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Exited processes may linger briefly as zombies until their (new) parent reaps them. */
async function eventuallyDead(pid: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null && child.pid && alive(child.pid)) {
      child.kill('SIGKILL');
    }
  }
});

describe('real listeners', () => {
  it('finds the process listening on an ephemeral TCP port', async () => {
    const server = await start(TCP_SERVER);
    const processes = await getProcessesOnPort(server.port);
    expect(processes.map((p) => p.pid)).toEqual([server.child.pid]);
    expect(processes[0]).toMatchObject({ port: server.port, protocol: 'tcp' });
    expect(await isPortAvailable(server.port)).toBe(false);
  });

  it('terminates the listener gracefully and frees the port', async () => {
    const server = await start(TCP_SERVER);
    expect(await killPort(server.port, { silent: true })).toBe(true);
    const exit = await server.exited;
    expect(isWindows ? 'SIGTERM' : exit.signal).toBe('SIGTERM'); // Windows reports exit codes, not signals
    expect(await isPortAvailable(server.port)).toBe(true);
    expect(await waitForPort(server.port, 1000)).toBe(true);
  });

  it('never kills clients connected to the port, nor the caller', async () => {
    const server = await start(TCP_SERVER);
    const client = await start(`
      const c = require('net').connect(${server.port}, '127.0.0.1', () => console.log(0));
      c.on('error', () => {}); setInterval(() => {}, 1000);`);
    // The test process itself also holds a connection to the port.
    const own = net.connect(server.port, '127.0.0.1');
    own.on('error', () => undefined);
    await new Promise((resolve) => own.once('connect', resolve));

    try {
      const found = await getProcessesOnPort(server.port);
      expect(found.map((p) => p.pid)).toEqual([server.child.pid]);

      const [result] = await new PortTerminator({ silent: true }).terminateWithDetails([
        server.port,
      ]);
      expect(result!.success).toBe(true);
      await server.exited;
      expect(alive(client.child.pid as number)).toBe(true);
    } finally {
      own.destroy();
    }
  });

  it('escalates to SIGKILL after gracefulTimeout when SIGTERM is ignored', async () => {
    const server = await start(`process.on('SIGTERM', () => {});${TCP_SERVER}`);
    const started = Date.now();
    const [result] = await new PortTerminator({
      silent: true,
      gracefulTimeout: 300,
    }).terminateWithDetails([server.port]);
    const elapsed = Date.now() - started;

    expect(result).toMatchObject({ success: true });
    expect(result!.processes.map((p) => p.pid)).toEqual([server.child.pid]);
    const exit = await server.exited;
    expect(isWindows ? 'SIGKILL' : exit.signal).toBe('SIGKILL'); // Windows reports exit codes, not signals
    expect(elapsed).toBeLessThan(3000);
  });

  it('kills immediately with force', async () => {
    const server = await start(`process.on('SIGTERM', () => {});${TCP_SERVER}`);
    expect(await killPort(server.port, { force: true, silent: true })).toBe(true);
    const exit = await server.exited;
    expect(isWindows ? 'SIGKILL' : exit.signal).toBe('SIGKILL'); // Windows reports exit codes, not signals
  });

  it('finds and kills every process sharing one listening socket', async () => {
    const server = await start(`
      const { spawn } = require('child_process');
      const s = require('net').createServer((c) => c.on('error', () => {}));
      s.listen(0, '127.0.0.1', () => {
        const worker = spawn(process.execPath, ['-e', "process.on('message', (m, h) => { h.on('connection', () => {}); process.send('ready'); })"], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
        worker.send('server', s);
        worker.on('message', () => console.log(s.address().port, worker.pid));
      });`);
    const workerPid = server.extra[0]!;
    try {
      const pids = (await getProcessesOnPort(server.port)).map((p) => p.pid).sort((a, b) => a - b);
      expect(pids).toEqual([server.child.pid as number, workerPid].sort((a, b) => a - b));

      expect(await killPort(server.port, { silent: true, gracefulTimeout: 1000 })).toBe(true);
      await server.exited;
      expect(await eventuallyDead(workerPid)).toBe(true);
    } finally {
      if (alive(workerPid)) process.kill(workerPid, 'SIGKILL');
    }
  });

  it('handles UDP sockets and the method option', async () => {
    const server = await start(`
      const s = require('dgram').createSocket('udp4');
      s.bind(0, '127.0.0.1', () => console.log(s.address().port));`);
    expect(await getProcessesOnPort(server.port, { method: 'tcp' })).toEqual([]);
    const udp = await getProcessesOnPort(server.port, { method: 'udp' });
    expect(udp.map((p) => [p.pid, p.protocol])).toEqual([[server.child.pid, 'udp']]);
    expect(await killPort(server.port, { method: 'udp', silent: true })).toBe(true);
    await server.exited;
  });

  it('handles IPv6 listeners', async () => {
    const probe = net.createServer();
    const ipv6 = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(0, '::1', () => probe.close(() => resolve(true)));
    });
    if (!ipv6) return; // IPv6 loopback not available on this machine

    const server = await start(`
      const s = require('net').createServer();
      s.listen(0, '::1', () => console.log(s.address().port));`);
    expect((await getProcessesOnPort(server.port)).map((p) => p.pid)).toEqual([server.child.pid]);
    expect(await killPort(server.port, { silent: true })).toBe(true);
    await server.exited;
  });

  it('refuses to terminate the calling process when it owns the port', async () => {
    const own = net.createServer();
    await new Promise<void>((resolve) => own.listen(0, '127.0.0.1', resolve));
    const port = (own.address() as net.AddressInfo).port;
    try {
      const [result] = await new PortTerminator({ silent: true, force: true }).terminateWithDetails(
        [port]
      );
      expect(result!.success).toBe(false);
      expect(result!.error).toMatch(/refusing to terminate the current process/);
      expect(await isPortAvailable(port)).toBe(false);
    } finally {
      await new Promise((resolve) => own.close(resolve));
    }
  });

  it('reports success without killing anything when the port is free', async () => {
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as net.AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));

    expect(await new PortTerminator({ silent: true }).terminateWithDetails([port])).toEqual([
      { port, success: true, processes: [] },
    ]);
  });
});
