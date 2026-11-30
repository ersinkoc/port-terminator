import { spawn } from 'child_process';
import type { ICommandResult } from '../types';
import { CommandExecutionError } from '../errors';

export interface IExecuteOptions {
  /** Command timeout in milliseconds (default: 30000). */
  timeoutMs?: number;
  /** Exit codes that count as success (default: [0]). */
  okExitCodes?: number[];
}

/** Signature of the function the platform implementations use to run tools. */
export type CommandRunner = (
  command: string,
  args: string[],
  options?: IExecuteOptions
) => Promise<ICommandResult>;

/** Exit code reported when the executable itself could not be found. */
export const COMMAND_NOT_FOUND_EXIT_CODE = 127;

/**
 * Runs an executable with an argument vector (never through a shell), so
 * ports, PIDs and other arguments can never be interpreted as shell syntax.
 *
 * @throws {CommandExecutionError} If the command cannot be started, exits with
 * a code not listed in `okExitCodes`, or times out.
 */
export function executeCommand(
  command: string,
  args: string[],
  options: IExecuteOptions = {}
): Promise<ICommandResult> {
  const { timeoutMs = 30000, okExitCodes = [0] } = options;
  const label = [command, ...args].join(' ');

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (error: CommandExecutionError | null, exitCode = 0): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else {
        resolve({ stdout, stderr, exitCode });
      }
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new CommandExecutionError(label, 1, `Command timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout?.on('data', (data: Buffer) => {
      stdout += data.toString();
    });

    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString();
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      const exitCode = error.code === 'ENOENT' ? COMMAND_NOT_FOUND_EXIT_CODE : 1;
      finish(new CommandExecutionError(label, exitCode, error.message));
    });

    child.on('close', (code: number | null) => {
      const exitCode = code ?? 1;
      if (okExitCodes.includes(exitCode)) {
        finish(null, exitCode);
      } else {
        finish(new CommandExecutionError(label, exitCode, stderr));
      }
    });
  });
}

/** True when `error` says the executable is not installed / not on PATH. */
export function isCommandNotFound(error: unknown): boolean {
  return error instanceof CommandExecutionError && error.exitCode === COMMAND_NOT_FOUND_EXIT_CODE;
}
