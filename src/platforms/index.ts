import type { IPlatformImplementation } from '../types';
import { getPlatform } from '../utils/platform';
import { PlatformError } from '../errors';
import { WindowsPlatform } from './windows';
import { MacOSPlatform } from './macos';
import { LinuxPlatform } from './linux';

/** Creates the platform implementation for the current operating system. */
export function createPlatform(): IPlatformImplementation {
  const platformName = getPlatform();

  switch (platformName) {
    case 'win32':
      return new WindowsPlatform();
    case 'darwin':
      return new MacOSPlatform();
    case 'linux':
      return new LinuxPlatform();
    /* istanbul ignore next -- getPlatform() already rejects other platforms */
    default:
      throw new PlatformError(platformName);
  }
}
