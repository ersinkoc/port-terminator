import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  executeCommand,
  isCommandNotFound,
  COMMAND_NOT_FOUND_EXIT_CODE,
} from '../../../src/utils/execute-command';
import { CommandExecutionError } from '../../../src/errors';
import {
  PortTerminator,
  ProcessFinder,
  ProcessKiller,
  PortScanner,
  killPort,
  getProcessesOnPort,
  isPortAvailable,
  validatePort,
} from '../../../src/index';
import { LinuxPlatform } from '../../../src/platforms/linux';
import { MacOSPlatform } from '../../../src/platforms/macos';
import { WindowsPlatform } from '../../../src/platforms/windows';
import type { CommandRunner } from '../../../src/utils/execute-command';

let dir: string;
let marker: string;
let payloads: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pt-injection-'));
  marker = join(dir, 'pwned');
  payloads = [
    `3000; touch ${marker}`,
    `3000 && touch ${marker}`,
    `3000 | touch ${marker}`,
    `$(touch ${marker})`,
    `\`touch ${marker}\``,
    `3000\ntouch ${marker}`,
    `3000 & type nul > ${marker}`,
  ];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('command injection', () => {
  it('every public entry point rejects shell payloads as invalid ports', async () => {
    for (const payload of payloads) {
      const port = payload as unknown as number;
      expect(() => validatePort(payload)).toThrow(/Invalid port/);
      await expect(killPort(port, { silent: true })).rejects.toThrow(/Invalid port/);
      await expect(getProcessesOnPort(port)).rejects.toThrow(/Invalid port/);
      await expect(isPortAvailable(port)).rejects.toThrow(/Invalid port/);
      await expect(
        new PortTerminator({ silent: true }).terminateWithDetails([port])
      ).rejects.toThrow(/Invalid port/);
      await expect(new ProcessFinder().findByPort(port)).rejects.toThrow(/Invalid port/);
      await expect(new ProcessKiller().killProcessesByPort(port)).rejects.toThrow(/Invalid port/);
      await expect(new PortScanner().scanPort(port)).rejects.toThrow(/Invalid port/);
      await expect(new ProcessKiller().killProcess(payload as unknown as number)).rejects.toThrow(
        /Invalid PID/
      );
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('executeCommand passes shell metacharacters to the program literally', async () => {
    const script = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
    const result = await executeCommand(process.execPath, ['-e', script, ...payloads]);
    expect(JSON.parse(result.stdout)).toEqual(payloads);
    expect(existsSync(marker)).toBe(false);
  });

  it('platforms only ever build argv from validated integers', async () => {
    const calls: string[][] = [];
    const run: CommandRunner = async (command, args) => {
      calls.push([command, ...args]);
      return { stdout: '', stderr: '', exitCode: 0 };
    };
    await new LinuxPlatform({ run }).findProcessesByPort(3000);
    await new MacOSPlatform({ run }).findProcessesByPort(3000);
    await new WindowsPlatform({ run }).findProcessesByPort(3000);
    await new WindowsPlatform({ run }).killProcess(1234, true);
    await new WindowsPlatform({ run }).isProcessRunning(1234);

    for (const argv of calls) {
      for (const arg of argv) {
        expect(arg).toMatch(/^[\w./:=-]+$|^PID eq \d+$/);
      }
    }
  });
});

describe('executeCommand', () => {
  it('resolves stdout/stderr/exit code', async () => {
    const result = await executeCommand(process.execPath, [
      '-e',
      'process.stdout.write("out"); process.stderr.write("err")',
    ]);
    expect(result).toEqual({ stdout: 'out', stderr: 'err', exitCode: 0 });
  });

  it('rejects non-zero exits unless allowed', async () => {
    const args = ['-e', 'process.stderr.write("bad"); process.exit(3)'];
    await expect(executeCommand(process.execPath, args)).rejects.toMatchObject({
      exitCode: 3,
      stderr: 'bad',
    });
    await expect(
      executeCommand(process.execPath, args, { okExitCodes: [0, 3] })
    ).resolves.toMatchObject({
      exitCode: 3,
    });
  });

  it('reports a missing executable distinctly', async () => {
    const error = await executeCommand('definitely-not-a-real-tool-xyz', []).catch((e) => e);
    expect(error).toBeInstanceOf(CommandExecutionError);
    expect(error.exitCode).toBe(COMMAND_NOT_FOUND_EXIT_CODE);
    expect(isCommandNotFound(error)).toBe(true);
    expect(isCommandNotFound(new CommandExecutionError('x', 1, ''))).toBe(false);
    expect(isCommandNotFound(new Error('x'))).toBe(false);
  });

  it('kills and rejects a command that exceeds its timeout', async () => {
    const started = Date.now();
    await expect(
      executeCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 200 })
    ).rejects.toThrow(CommandExecutionError);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
