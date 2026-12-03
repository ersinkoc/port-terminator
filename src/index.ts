import type { IPortTerminatorOptions, IProcessInfo, ITerminationResult } from './types';
import { ProcessFinder } from './core/process-finder';
import { ProcessKiller } from './core/process-killer';
import {
  validatePort,
  validatePorts,
  validateTimeout,
  normalizeProtocol,
} from './utils/validators';
import { TimeoutError } from './errors';
import { Logger } from './utils/logger';

/** Largest delay setTimeout accepts (2^31-1 ms, about 24.8 days). */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * Main class for terminating processes running on specified ports.
 *
 * Provides cross-platform functionality to find and terminate processes
 * on Windows, macOS, and Linux systems with zero runtime dependencies.
 *
 * @example
 * ```typescript
 * const terminator = new PortTerminator({ force: false });
 * await terminator.terminate(3000);
 * ```
 */
export class PortTerminator {
  private processFinder: ProcessFinder;
  private processKiller: ProcessKiller;
  private options: Required<IPortTerminatorOptions>;
  private logger: Logger;

  /**
   * Creates a new PortTerminator instance.
   *
   * @param options - Configuration options for process termination
   * @param options.method - Protocol to target: 'tcp', 'udp', or 'both' (default: 'both')
   * @param options.timeout - Overall time limit in milliseconds for one terminate call, and the
   *   default for `waitForPort` (default: 30000; 0 disables the limit for terminate calls)
   * @param options.force - Send SIGKILL (`taskkill /F`) immediately instead of SIGTERM first (default: false)
   * @param options.silent - Suppress all output (default: false)
   * @param options.gracefulTimeout - How long to wait after SIGTERM before escalating to SIGKILL, in ms (default: 5000)
   * @throws {Error} If an option has an invalid value
   */
  constructor(options: IPortTerminatorOptions = {}) {
    this.options = {
      method: normalizeProtocol(options.method),
      timeout: options.timeout !== undefined ? validateTimeout(options.timeout) : 30000,
      force: options.force || false,
      silent: options.silent || false,
      gracefulTimeout:
        options.gracefulTimeout !== undefined
          ? validateTimeout(options.gracefulTimeout, 'gracefulTimeout')
          : 5000,
    };

    this.processFinder = new ProcessFinder();
    this.processKiller = new ProcessKiller();
    this.logger = new Logger('info', this.options.silent);
  }

  /**
   * Terminates processes listening on the specified port(s).
   *
   * @param port - Port number or array of port numbers to terminate
   * @returns Promise resolving to true if every port is free of listeners afterwards
   *
   * @example
   * ```typescript
   * await terminator.terminate(3000);
   * await terminator.terminate([3000, 3001, 8080]);
   * ```
   */
  async terminate(port: number | number[]): Promise<boolean> {
    const ports = Array.isArray(port) ? port : [port];
    const validatedPorts = validatePorts(ports);

    this.logger.info(
      `Terminating processes on port${ports.length > 1 ? 's' : ''}: ${validatedPorts.join(', ')}`
    );

    const results = await this.terminateMultiple(validatedPorts);

    return Array.from(results.values()).every((success) => success);
  }

  /**
   * Terminates processes on multiple ports and returns individual results.
   *
   * @param ports - Array of port numbers to terminate
   * @returns Promise resolving to Map of port numbers to success status
   */
  async terminateMultiple(ports: number[]): Promise<Map<number, boolean>> {
    const details = await this.terminateWithDetails(ports);
    const results = new Map<number, boolean>();

    for (const result of details) {
      results.set(result.port, result.success);
      if (result.error) {
        this.logger.error(`Port ${result.port}: ${result.error}`);
      } else if (result.processes.length > 0) {
        this.logger.info(
          `Successfully terminated ${result.processes.length} process(es) on port ${result.port}`
        );
      } else {
        this.logger.warn(`No processes found on port ${result.port}`);
      }
    }

    return results;
  }

  /**
   * Gets information about the processes listening on a specific port.
   *
   * @param port - Port number to check
   * @returns Promise resolving to array of process information objects
   */
  async getProcesses(port: number): Promise<IProcessInfo[]> {
    const validatedPort = validatePort(port);
    this.logger.debug(`Getting processes on port ${validatedPort}`);
    return this.processFinder.findByPort(validatedPort, this.options.method);
  }

  /**
   * Checks if a port is available (nothing is listening on it).
   *
   * @param port - Port number to check
   * @returns Promise resolving to true if port is available, false otherwise
   */
  async isPortAvailable(port: number): Promise<boolean> {
    return this.processFinder.isPortAvailable(validatePort(port), this.options.method);
  }

  /**
   * Waits for a port to become available.
   *
   * @param port - Port number to wait for
   * @param timeout - Optional timeout in milliseconds (defaults to the instance `timeout`)
   * @returns Promise resolving to true when port becomes available
   * @throws {TimeoutError} If port doesn't become available within timeout
   */
  async waitForPort(port: number, timeout?: number): Promise<boolean> {
    const validatedPort = validatePort(port);
    const timeoutMs = timeout !== undefined ? validateTimeout(timeout) : this.options.timeout;

    this.logger.debug(
      `Waiting for port ${validatedPort} to become available (timeout: ${timeoutMs}ms)`
    );

    const success = await this.processFinder.waitForPortToBeAvailable(
      validatedPort,
      timeoutMs,
      this.options.method
    );

    if (!success) {
      throw new TimeoutError(`waitForPort(${validatedPort})`, timeoutMs);
    }

    return success;
  }

  /**
   * Terminates processes on multiple ports (concurrently) and returns detailed
   * results in the order of `ports`. A port counts as successful when no
   * process is left listening on it. The whole call is bounded by the
   * `timeout` option.
   *
   * @param ports - Array of port numbers to terminate
   * @returns Promise resolving to array of termination result objects
   */
  async terminateWithDetails(ports: number[]): Promise<ITerminationResult[]> {
    const validatedPorts = [...new Set(validatePorts(ports))];
    const deadline = this.options.timeout > 0 ? Date.now() + this.options.timeout : Infinity;

    return Promise.all(
      validatedPorts.map(async (port): Promise<ITerminationResult> => {
        try {
          return await this.withDeadline(this.terminatePort(port), deadline, port);
        } catch (error) {
          return {
            port,
            success: false,
            processes: [],
            error: error instanceof Error ? error.message : String(error),
          };
        }
      })
    );
  }

  private async terminatePort(port: number): Promise<ITerminationResult> {
    this.logger.debug(`Finding processes on port ${port}`);
    const { processes, hiddenListeners } = await this.processFinder.lookupPort(
      port,
      this.options.method
    );

    const hiddenError = `Port ${port} is in use by a process that is not visible to the current user (try again with elevated privileges)`;
    if (processes.length === 0) {
      if (hiddenListeners > 0) {
        return { port, success: false, processes: [], error: hiddenError };
      }
      return { port, success: true, processes: [] };
    }

    this.logger.debug(`Found ${processes.length} process(es) on port ${port}`);
    const { killed, failed } = await this.processKiller.terminateProcesses(
      processes,
      this.options.force,
      this.options.gracefulTimeout
    );

    // Killing the visible processes cannot free a port that a hidden one still holds.
    const errors = failed.map(
      ({ process: info, error }) => `PID ${info.pid} (${info.name}): ${error}`
    );
    if (hiddenListeners > 0) errors.push(hiddenError);
    const result: ITerminationResult = { port, success: errors.length === 0, processes: killed };
    if (errors.length > 0) {
      result.error = errors.join('; ');
    }
    return result;
  }

  private async withDeadline<T>(operation: Promise<T>, deadline: number, port: number): Promise<T> {
    if (deadline === Infinity) {
      return operation;
    }
    // The operation keeps running after a timeout; make sure it cannot surface
    // as an unhandled rejection.
    operation.catch(() => undefined);

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      // setTimeout fires after ~1 ms for delays above 2^31-1 ms, so long limits are
      // waited out in chunks.
      const arm = (): void => {
        const remaining = Math.max(0, deadline - Date.now());
        timer =
          remaining > MAX_TIMER_DELAY_MS
            ? setTimeout(arm, MAX_TIMER_DELAY_MS)
            : setTimeout(
                () => reject(new TimeoutError(`terminate(${port})`, this.options.timeout)),
                remaining
              );
      };
      arm();
    });

    try {
      return await Promise.race([operation, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

// Convenience functions

/**
 * Convenience function to kill a process on a specific port.
 *
 * @param port - Port number to terminate
 * @param options - Optional configuration options
 * @returns Promise resolving to true if process was successfully terminated
 *
 * @example
 * ```typescript
 * await killPort(3000, { force: true });
 * ```
 */
export async function killPort(
  port: number,
  options: IPortTerminatorOptions = {}
): Promise<boolean> {
  const terminator = new PortTerminator(options);
  return terminator.terminate(port);
}

/**
 * Convenience function to kill processes on multiple ports.
 *
 * @param ports - Array of port numbers to terminate
 * @param options - Optional configuration options
 * @returns Promise resolving to Map of port numbers to success status
 *
 * @example
 * ```typescript
 * const results = await killPorts([3000, 3001, 8080]);
 * ```
 */
export async function killPorts(
  ports: number[],
  options: IPortTerminatorOptions = {}
): Promise<Map<number, boolean>> {
  const terminator = new PortTerminator(options);
  return terminator.terminateMultiple(ports);
}

/**
 * Convenience function to get the first process running on a port.
 *
 * @param port - Port number to check
 * @param options - Optional configuration options
 * @returns Promise resolving to process info or null if no process found
 *
 * @example
 * ```typescript
 * const process = await getProcessOnPort(3000);
 * if (process) console.log(`PID: ${process.pid}`);
 * ```
 */
export async function getProcessOnPort(
  port: number,
  options: IPortTerminatorOptions = {}
): Promise<IProcessInfo | null> {
  const terminator = new PortTerminator(options);
  const processes = await terminator.getProcesses(port);
  return processes.length > 0 ? processes[0]! : null;
}

/**
 * Convenience function to get all processes running on a port.
 *
 * @param port - Port number to check
 * @param options - Optional configuration options
 * @returns Promise resolving to array of process information objects
 *
 * @example
 * ```typescript
 * const processes = await getProcessesOnPort(3000);
 * processes.forEach(proc => console.log(proc.name));
 * ```
 */
export async function getProcessesOnPort(
  port: number,
  options: IPortTerminatorOptions = {}
): Promise<IProcessInfo[]> {
  const terminator = new PortTerminator(options);
  return terminator.getProcesses(port);
}

/**
 * Convenience function to check if a port is available.
 *
 * @param port - Port number to check
 * @param options - Optional configuration options
 * @returns Promise resolving to true if port is available, false otherwise
 *
 * @example
 * ```typescript
 * const available = await isPortAvailable(3000);
 * ```
 */
export async function isPortAvailable(
  port: number,
  options: IPortTerminatorOptions = {}
): Promise<boolean> {
  const terminator = new PortTerminator(options);
  return terminator.isPortAvailable(port);
}

/**
 * Convenience function to wait for a port to become available.
 *
 * @param port - Port number to wait for
 * @param timeout - Optional timeout in milliseconds
 * @param options - Optional configuration options
 * @returns Promise resolving to true when port becomes available
 * @throws {TimeoutError} If port doesn't become available within timeout
 *
 * @example
 * ```typescript
 * await waitForPort(3000, 5000);
 * console.log('Port 3000 is now free');
 * ```
 */
export async function waitForPort(
  port: number,
  timeout?: number,
  options: IPortTerminatorOptions = {}
): Promise<boolean> {
  const terminator = new PortTerminator(options);
  return terminator.waitForPort(port, timeout);
}

// Re-export types and errors
export * from './types';
export * from './errors';
export { ProcessFinder } from './core/process-finder';
export { ProcessKiller } from './core/process-killer';
export { PortScanner } from './core/port-scanner';
export { Logger } from './utils/logger';
export { validatePort, validatePorts, parsePortRange } from './utils/validators';
export { VERSION } from './version';
export { getPlatform, isWindows, isMacOS, isLinux } from './utils/platform';
