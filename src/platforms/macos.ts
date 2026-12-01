import { isCommandNotFound } from '../utils/execute-command';
import { parseBsdNetstatOutput, selectedProtocols } from './parsers';
import { UnixPlatform } from './unix';
import type { IPortLookup } from '../types';
import type { IListenerSource } from './unix';

/**
 * macOS: `lsof` ships with the OS. BSD `netstat` can tell whether a port is
 * bound but not by which process, so it is used as a fallback and to detect
 * sockets owned by processes lsof cannot see (other users' processes when not
 * running as root). Those are reported as hidden listeners: the port is busy
 * but there is nothing this user can kill.
 */
export class MacOSPlatform extends UnixPlatform {
  protected listenerSources(): IListenerSource[] {
    return [this.lsofSource(), this.netstatSource()];
  }

  override async lookupPort(port: number, protocol = 'both'): Promise<IPortLookup> {
    const lookup = await super.lookupPort(port, protocol);
    if (lookup.processes.length > 0 || lookup.hiddenListeners > 0) {
      return lookup;
    }
    try {
      let hiddenListeners = 0;
      for (const proto of selectedProtocols(protocol)) {
        hiddenListeners += (await this.netstatSource().list(port, proto)).length;
      }
      return { processes: [], hiddenListeners };
    } catch (error) {
      if (isCommandNotFound(error)) return lookup;
      throw error;
    }
  }

  private netstatSource(): IListenerSource {
    return {
      tool: 'netstat',
      list: async (port, proto) => {
        const result = await this.run('netstat', ['-an', '-p', proto]);
        return parseBsdNetstatOutput(result.stdout, port, proto);
      },
    };
  }
}
