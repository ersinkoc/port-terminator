import type { IKillOutcome, IProcessInfo, IPlatformImplementation } from '../types';
import { PermissionError, ProcessKillError } from '../errors';
import { validatePID, validatePort, validateTimeout, normalizeProtocol } from '../utils/validators';
import { createPlatform } from '../platforms';

/** How long to wait for a process to disappear after SIGKILL / taskkill /F. */
const FORCE_KILL_WAIT_MS = 3000;
const POLL_INTERVAL_MS = 50;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Returns why `pid` must never be terminated by this library, or `undefined`
 * if it may be: PID 0/1 (and Windows' System process 4), the current process
 * and its parent.
 */
export function protectedProcessReason(pid: number): string | undefined {
  if (pid === process.pid) return 'refusing to terminate the current process';
  if (pid === process.ppid) return 'refusing to terminate the parent of the current process';
  if (pid <= 1) return 'refusing to terminate a system process';
  if (process.platform === 'win32' && pid === 4) return 'refusing to terminate the System process';
  return undefined;
}

export class ProcessKiller {
  private platform: IPlatformImplementation;

  /**
   * @param platform - Platform implementation; defaults to the one for the
   * current OS. Pass your own to customise lookups or for testing.
   */
  constructor(platform?: IPlatformImplementation) {
    this.platform = platform ?? createPlatform();
  }

  /**
   * Terminates a process: sends SIGTERM (Windows: `taskkill`), waits up to
   * `gracefulTimeout` ms for it to exit, then escalates to SIGKILL
   * (`taskkill /F`) and waits for the process to disappear.
   *
   * @returns `true` once the process is gone.
   * @throws {ProcessKillError} if the PID is protected or the process survives SIGKILL.
   * @throws {PermissionError} if the process belongs to another user.
   */
  async killProcess(pid: number, force = false, gracefulTimeout = 5000): Promise<boolean> {
    validatePID(pid);
    validateTimeout(gracefulTimeout, 'gracefulTimeout');

    const reason = protectedProcessReason(pid);
    if (reason) {
      throw new ProcessKillError(pid, undefined, reason);
    }

    if (!force && gracefulTimeout > 0) {
      try {
        await this.platform.killProcess(pid, false);
        if (await this.waitForProcessToExit(pid, gracefulTimeout)) {
          return true;
        }
      } catch (error) {
        // SIGKILL would be refused just the same.
        if (error instanceof PermissionError) throw error;
        // Otherwise (e.g. Windows console apps that ignore taskkill without /F) escalate.
      }
    }

    await this.platform.killProcess(pid, true);
    if (await this.waitForProcessToExit(pid, FORCE_KILL_WAIT_MS)) {
      return true;
    }
    throw new ProcessKillError(
      pid,
      'SIGKILL',
      `process still running ${FORCE_KILL_WAIT_MS}ms after SIGKILL`
    );
  }

  async killProcesses(
    pids: number[],
    force = false,
    gracefulTimeout = 5000
  ): Promise<Map<number, boolean>> {
    const results = new Map<number, boolean>();

    await Promise.all(
      pids.map(async (pid) => {
        try {
          results.set(pid, await this.killProcess(pid, force, gracefulTimeout));
        } catch {
          results.set(pid, false);
        }
      })
    );

    return results;
  }

  /**
   * Terminates the given processes concurrently (each PID once) and reports
   * which ones were terminated and why the others were not.
   */
  async terminateProcesses(
    processes: IProcessInfo[],
    force = false,
    gracefulTimeout = 5000
  ): Promise<IKillOutcome> {
    const byPid = new Map<number, IProcessInfo[]>();
    for (const info of processes) {
      byPid.set(info.pid, [...(byPid.get(info.pid) ?? []), info]);
    }

    const outcome: IKillOutcome = { killed: [], failed: [] };
    await Promise.all(
      [...byPid.entries()].map(async ([pid, infos]) => {
        try {
          await this.killProcess(pid, force, gracefulTimeout);
          outcome.killed.push(...infos);
        } catch (error) {
          for (const info of infos) {
            outcome.failed.push({ process: info, error: errorMessage(error) });
          }
        }
      })
    );

    return outcome;
  }

  async killProcessesByPort(
    port: number,
    force = false,
    gracefulTimeout = 5000,
    protocol?: string
  ): Promise<IProcessInfo[]> {
    const validPort = validatePort(port);
    const processes = await this.platform.findProcessesByPort(
      validPort,
      normalizeProtocol(protocol)
    );
    return (await this.terminateProcesses(processes, force, gracefulTimeout)).killed;
  }

  async killProcessesByPorts(
    ports: number[],
    force = false,
    gracefulTimeout = 5000,
    protocol?: string
  ): Promise<Map<number, IProcessInfo[]>> {
    const results = new Map<number, IProcessInfo[]>();

    await Promise.all(
      ports.map(async (port) => {
        try {
          results.set(port, await this.killProcessesByPort(port, force, gracefulTimeout, protocol));
        } catch {
          results.set(port, []);
        }
      })
    );

    return results;
  }

  private async waitForProcessToExit(pid: number, timeout: number): Promise<boolean> {
    const deadline = Date.now() + timeout;

    for (;;) {
      if (!(await this.platform.isProcessRunning(pid))) {
        return true;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return false;
      }
      await sleep(Math.min(POLL_INTERVAL_MS, remaining));
    }
  }
}
