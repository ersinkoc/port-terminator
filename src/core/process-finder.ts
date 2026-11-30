import type { IPortLookup, IProcessInfo, IPlatformImplementation } from '../types';
import { createPlatform } from '../platforms';
import { normalizeProtocol, validatePort, validateTimeout } from '../utils/validators';

const CHECK_INTERVAL_MS = 250;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ProcessFinder {
  private platform: IPlatformImplementation;

  /**
   * @param platform - Platform implementation; defaults to the one for the
   * current OS. Pass your own to customise lookups or for testing.
   */
  constructor(platform?: IPlatformImplementation) {
    this.platform = platform ?? createPlatform();
  }

  /**
   * Returns the processes LISTENING on `port` (TCP) or bound to it (UDP).
   * Clients that are merely connected to the port are not included.
   */
  async findByPort(port: number, protocol?: string): Promise<IProcessInfo[]> {
    return this.platform.findProcessesByPort(validatePort(port), normalizeProtocol(protocol));
  }

  /**
   * Like {@link findByPort}, but also counts listeners whose owning process is
   * not visible to the current user (so the port is busy but cannot be freed).
   */
  async lookupPort(port: number, protocol?: string): Promise<IPortLookup> {
    const validPort = validatePort(port);
    const proto = normalizeProtocol(protocol);
    if (this.platform.lookupPort) {
      return this.platform.lookupPort(validPort, proto);
    }
    return {
      processes: await this.platform.findProcessesByPort(validPort, proto),
      hiddenListeners: 0,
    };
  }

  async findByPorts(ports: number[], protocol?: string): Promise<Map<number, IProcessInfo[]>> {
    const results = new Map<number, IProcessInfo[]>();

    await Promise.all(
      ports.map(async (port) => {
        try {
          results.set(port, await this.findByPort(port, protocol));
        } catch {
          results.set(port, []);
        }
      })
    );

    return results;
  }

  async isPortAvailable(port: number, protocol?: string): Promise<boolean> {
    return this.platform.isPortAvailable(validatePort(port), normalizeProtocol(protocol));
  }

  async waitForPortToBeAvailable(
    port: number,
    timeout = 30000,
    protocol?: string
  ): Promise<boolean> {
    return this.waitFor(port, timeout, protocol, true);
  }

  async waitForPortToBeBusy(port: number, timeout = 30000, protocol?: string): Promise<boolean> {
    return this.waitFor(port, timeout, protocol, false);
  }

  private async waitFor(
    port: number,
    timeout: number,
    protocol: string | undefined,
    wantAvailable: boolean
  ): Promise<boolean> {
    validatePort(port);
    validateTimeout(timeout);
    const deadline = Date.now() + timeout;

    for (;;) {
      if ((await this.isPortAvailable(port, protocol)) === wantAvailable) {
        return true;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return false;
      }
      await sleep(Math.min(CHECK_INTERVAL_MS, remaining));
    }
  }
}
