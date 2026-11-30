import type { IPlatformImplementation, IPortLookup, IProcessInfo } from '../../src/types';

export interface FakeProcess {
  pid: number;
  ports: number[];
  protocol?: 'tcp' | 'udp';
  /** Signals the process ignores. */
  ignores?: Array<'SIGTERM' | 'SIGKILL'>;
  alive?: boolean;
}

/**
 * In-memory platform: processes die when they receive a signal they do not
 * ignore. Records every signal sent so tests can assert the escalation.
 */
export class FakePlatform implements IPlatformImplementation {
  readonly signals: Array<{ pid: number; signal: 'SIGTERM' | 'SIGKILL'; at: number }> = [];
  readonly processes = new Map<number, FakeProcess>();
  hidden = new Map<number, number>();
  killError?: (pid: number, force: boolean) => Error | undefined;
  lookupCalls = 0;

  constructor(processes: FakeProcess[] = []) {
    for (const p of processes) this.processes.set(p.pid, { alive: true, ...p });
  }

  private list(port: number, protocol = 'both'): IProcessInfo[] {
    return [...this.processes.values()]
      .filter((p) => p.alive && p.ports.includes(port))
      .filter((p) => protocol === 'both' || (p.protocol ?? 'tcp') === protocol)
      .map((p) => ({ pid: p.pid, name: `proc-${p.pid}`, port, protocol: p.protocol ?? 'tcp' }));
  }

  async findProcessesByPort(port: number, protocol?: string): Promise<IProcessInfo[]> {
    this.lookupCalls++;
    return this.list(port, protocol);
  }

  async lookupPort(port: number, protocol?: string): Promise<IPortLookup> {
    this.lookupCalls++;
    return { processes: this.list(port, protocol), hiddenListeners: this.hidden.get(port) ?? 0 };
  }

  async isPortAvailable(port: number, protocol?: string): Promise<boolean> {
    return this.list(port, protocol).length === 0 && !this.hidden.get(port);
  }

  async killProcess(pid: number, force = false): Promise<boolean> {
    const signal = force ? 'SIGKILL' : 'SIGTERM';
    const error = this.killError?.(pid, force);
    if (error) throw error;
    this.signals.push({ pid, signal, at: Date.now() });
    const proc = this.processes.get(pid);
    if (proc && !(proc.ignores ?? []).includes(signal)) proc.alive = false;
    return true;
  }

  async isProcessRunning(pid: number): Promise<boolean> {
    return this.processes.get(pid)?.alive ?? false;
  }
}
