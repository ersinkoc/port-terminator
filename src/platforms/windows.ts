import type { IPlatformImplementation, IPortLookup, IProcessInfo } from '../types';
import { CommandExecutionError, PermissionError, ProcessKillError } from '../errors';
import { executeCommand } from '../utils/execute-command';
import type { CommandRunner } from '../utils/execute-command';
import { deduplicateProcesses } from '../utils/process-utils';
import { findTasklistRow, parseWindowsNetstatOutput } from './parsers';

export interface IWindowsPlatformDeps {
  run?: CommandRunner;
}

/**
 * Windows: `netstat -ano` lists sockets with their owning PID, `tasklist`
 * describes processes and `taskkill` terminates them. Every argument is passed
 * as an argv element; PIDs are always integers parsed from netstat output.
 */
export class WindowsPlatform implements IPlatformImplementation {
  private readonly run: CommandRunner;

  constructor(deps: IWindowsPlatformDeps = {}) {
    this.run = deps.run ?? executeCommand;
  }

  async findProcessesByPort(port: number, protocol = 'both'): Promise<IProcessInfo[]> {
    return (await this.lookupPort(port, protocol)).processes;
  }

  async lookupPort(port: number, protocol = 'both'): Promise<IPortLookup> {
    const result = await this.run('netstat', ['-ano']);
    const listeners = parseWindowsNetstatOutput(result.stdout, port, protocol);

    const processes = deduplicateProcesses(
      listeners
        // PID 0 is the System Idle Process placeholder for sockets in teardown.
        .filter((listener) => listener.pid !== undefined && listener.pid > 0)
        .map((listener) => ({
          pid: listener.pid as number,
          name: 'Unknown',
          port,
          protocol: listener.protocol,
        }))
    );

    await Promise.all(processes.map((info) => this.describeProcess(info)));
    return { processes, hiddenListeners: listeners.length - processes.length };
  }

  async isPortAvailable(port: number, protocol = 'both'): Promise<boolean> {
    const { processes, hiddenListeners } = await this.lookupPort(port, protocol);
    return processes.length === 0 && hiddenListeners === 0;
  }

  async killProcess(pid: number, force = false): Promise<boolean> {
    const args = force ? ['/F', '/PID', String(pid)] : ['/PID', String(pid)];
    try {
      await this.run('taskkill', args);
      return true;
    } catch (error) {
      const stderr = error instanceof CommandExecutionError ? error.stderr : '';
      if (/access is denied/i.test(stderr)) {
        throw new PermissionError(`Access denied when trying to kill process ${pid}`, pid);
      }
      // taskkill messages are localised; ask tasklist whether the process is gone.
      if (!(await this.isProcessRunning(pid))) {
        return true;
      }
      throw new ProcessKillError(pid, force ? 'SIGKILL' : 'SIGTERM');
    }
  }

  async isProcessRunning(pid: number): Promise<boolean> {
    try {
      const result = await this.tasklist(pid);
      return findTasklistRow(result.stdout, pid) !== undefined;
    } catch {
      return false;
    }
  }

  private tasklist(pid: number, verbose = false) {
    const args = ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'];
    return this.run('tasklist', verbose ? [...args, '/V'] : args);
  }

  private async describeProcess(info: IProcessInfo): Promise<void> {
    try {
      // Verbose CSV: Image Name, PID, Session Name, Session#, Mem Usage, Status, User Name, ...
      const row = findTasklistRow((await this.tasklist(info.pid, true)).stdout, info.pid);
      if (row) {
        info.name = row[0] || info.name;
        if (row[6] && row[6] !== 'N/A') info.user = row[6];
      }
    } catch {
      // Keep defaults when tasklist is unavailable.
    }
    info.command = await this.getCommandLine(info.pid);
  }

  /** Command line via WMIC, falling back to PowerShell CIM (WMIC is removed in Windows 11 24H2). */
  private async getCommandLine(pid: number): Promise<string | undefined> {
    try {
      const result = await this.run('wmic', [
        'process',
        'where',
        `ProcessId=${pid}`,
        'get',
        'CommandLine',
        '/format:value',
      ]);
      for (const line of result.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed.startsWith('CommandLine=')) {
          return trimmed.slice('CommandLine='.length) || undefined;
        }
      }
    } catch {
      // fall through to PowerShell
    }

    try {
      const result = await this.run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
      ]);
      return result.stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  }
}
