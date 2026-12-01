import { readFile } from 'fs';
import { parseLinuxNetstatOutput, parseSsOutput } from './parsers';
import { UnixPlatform } from './unix';
import type { IListenerSource, IUnixPlatformDeps } from './unix';

export interface ILinuxPlatformDeps extends IUnixPlatformDeps {
  /** Reads `/proc/<pid>/stat`; injectable for tests. */
  readProcStat?: (pid: number) => Promise<string>;
}

function defaultReadProcStat(pid: number): Promise<string> {
  return new Promise((resolve, reject) => {
    readFile(`/proc/${pid}/stat`, 'utf8', (error, data) => (error ? reject(error) : resolve(data)));
  });
}

/**
 * Linux: looks listeners up with `ss` (iproute2, present on virtually every
 * current distribution), then `lsof`, then `netstat` (net-tools / BusyBox).
 */
export class LinuxPlatform extends UnixPlatform {
  private readonly readProcStat: (pid: number) => Promise<string>;

  constructor(deps: ILinuxPlatformDeps = {}) {
    super(deps);
    this.readProcStat = deps.readProcStat ?? defaultReadProcStat;
  }

  protected listenerSources(): IListenerSource[] {
    return [
      {
        tool: 'ss',
        list: async (port, proto) => {
          const result = await this.run('ss', [proto === 'tcp' ? '-tlnp' : '-ulnp']);
          return parseSsOutput(result.stdout, port, proto);
        },
      },
      this.lsofSource(),
      {
        tool: 'netstat',
        list: async (port, proto) => {
          const result = await this.run('netstat', [proto === 'tcp' ? '-tlnp' : '-ulnp']);
          return parseLinuxNetstatOutput(result.stdout, port, proto);
        },
      },
    ];
  }

  protected override async isZombie(pid: number): Promise<boolean> {
    try {
      const stat = await this.readProcStat(pid);
      // Format: "pid (comm) S ..."; comm may contain spaces and parentheses.
      const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
      return state === 'Z' || state === 'X';
    } catch {
      return false;
    }
  }
}
