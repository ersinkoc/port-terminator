import type { IPlatformImplementation, IPortLookup, IProcessInfo } from '../types';
import { PermissionError, PlatformError, ProcessKillError } from '../errors';
import { executeCommand, isCommandNotFound } from '../utils/execute-command';
import type { CommandRunner } from '../utils/execute-command';
import { deduplicateProcesses } from '../utils/process-utils';
import { parseLsofFieldOutput, selectedProtocols } from './parsers';
import type { IListener, TransportProtocol } from './parsers';

/** Sends a signal to a process; same contract as `process.kill`. */
export type SignalSender = (pid: number, signal: NodeJS.Signals | 0) => void;

export interface IUnixPlatformDeps {
  run?: CommandRunner;
  kill?: SignalSender;
}

/** One way of listing the sockets bound to a port (ss, lsof, netstat, ...). */
export interface IListenerSource {
  tool: string;
  list(port: number, protocol: TransportProtocol): Promise<IListener[]>;
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * Shared Linux/macOS implementation. Processes are signalled with
 * `process.kill` (no `kill` binary, no shell) and looked up with the first
 * available tool from {@link UnixPlatform.listenerSources}.
 */
export abstract class UnixPlatform implements IPlatformImplementation {
  protected readonly run: CommandRunner;
  protected readonly kill: SignalSender;

  constructor(deps: IUnixPlatformDeps = {}) {
    this.run = deps.run ?? executeCommand;
    this.kill = deps.kill ?? ((pid, signal) => process.kill(pid, signal));
  }

  /** Lookup tools in order of preference. */
  protected abstract listenerSources(): IListenerSource[];

  async findProcessesByPort(port: number, protocol = 'both'): Promise<IProcessInfo[]> {
    return (await this.lookupPort(port, protocol)).processes;
  }

  async isPortAvailable(port: number, protocol = 'both'): Promise<boolean> {
    const { processes, hiddenListeners } = await this.lookupPort(port, protocol);
    return processes.length === 0 && hiddenListeners === 0;
  }

  async lookupPort(port: number, protocol = 'both'): Promise<IPortLookup> {
    const listeners = await this.listListeners(port, protocol);
    const processes: IProcessInfo[] = [];
    let hiddenListeners = 0;

    for (const listener of listeners) {
      if (listener.pid === undefined) {
        hiddenListeners++;
        continue;
      }
      processes.push({
        pid: listener.pid,
        name: listener.name || 'Unknown',
        port,
        protocol: listener.protocol,
        user: listener.user,
      });
    }

    const unique = deduplicateProcesses(processes);
    await Promise.all(unique.map((info) => this.describeProcess(info)));
    return { processes: unique, hiddenListeners };
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- interface method; async turns kill errors into rejections
  async killProcess(pid: number, force = false): Promise<boolean> {
    const signal: NodeJS.Signals = force ? 'SIGKILL' : 'SIGTERM';
    try {
      this.kill(pid, signal);
      return true;
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'ESRCH') {
        return true; // already gone
      }
      if (code === 'EPERM') {
        throw new PermissionError(`Permission denied when trying to kill process ${pid}`, pid);
      }
      throw new ProcessKillError(pid, signal);
    }
  }

  async isProcessRunning(pid: number): Promise<boolean> {
    try {
      this.kill(pid, 0);
    } catch (error) {
      // EPERM: the process exists but belongs to another user.
      return errnoCode(error) === 'EPERM';
    }
    return !(await this.isZombie(pid));
  }

  /** A zombie has exited (and released its sockets) but still answers signal 0. */
  // eslint-disable-next-line @typescript-eslint/require-await -- overridden by platforms that must await a lookup
  protected async isZombie(_pid: number): Promise<boolean> {
    return false;
  }

  private async listListeners(port: number, protocol: string): Promise<IListener[]> {
    const sources = this.listenerSources();
    const missing: string[] = [];

    for (const source of sources) {
      try {
        const listeners: IListener[] = [];
        for (const proto of selectedProtocols(protocol)) {
          listeners.push(...(await source.list(port, proto)));
        }
        return listeners;
      } catch (error) {
        if (isCommandNotFound(error)) {
          missing.push(source.tool);
          continue;
        }
        throw error;
      }
    }

    throw new PlatformError(
      process.platform,
      `No port lookup tool found: install one of ${missing.join(', ')} to find processes by port`
    );
  }

  /** Lists sockets with lsof; exit code 1 just means "nothing matched". */
  protected lsofSource(): IListenerSource {
    return {
      tool: 'lsof',
      list: async (port, proto) => {
        const selector = proto === 'tcp' ? ['-iTCP:' + port, '-sTCP:LISTEN'] : ['-iUDP:' + port];
        const result = await this.run('lsof', ['-nP', ...selector, '-FpcLn'], {
          okExitCodes: [0, 1],
        });
        return parseLsofFieldOutput(result.stdout, port, proto);
      },
    };
  }

  private async describeProcess(info: IProcessInfo): Promise<void> {
    try {
      const result = await this.run('ps', ['-o', 'user=,args=', '-p', String(info.pid)]);
      const line = result.stdout.trim();
      const space = line.search(/\s/);
      if (line) {
        info.user = info.user || (space === -1 ? line : line.slice(0, space));
        const command = space === -1 ? '' : line.slice(space).trim();
        if (command) info.command = command;
      }
    } catch {
      // ps missing or the process exited meanwhile: keep what the lookup found.
    }
  }
}
