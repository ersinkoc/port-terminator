#!/usr/bin/env node

import { PortTerminator, getProcessesOnPort } from '../index';
import { CommandParser, UsageError } from '../utils/command-parser';
import { Logger } from '../utils/logger';
import type { ICliOptions, IProcessInfo } from '../types';
import { PortTerminatorError } from '../errors';
import { VERSION } from '../version';

interface ICliResult {
  success: boolean;
  message?: string;
  data?: unknown;
}

class CLI {
  private logger: Logger;

  constructor() {
    this.logger = new Logger('info', false);
  }

  async run(args: string[] = process.argv.slice(2)): Promise<void> {
    try {
      const options = CommandParser.parseArgs(args);

      if (options.help) {
        this.showHelp();
        return;
      }

      if (options.version) {
        this.showVersion();
        return;
      }

      if (options.silent) {
        this.logger.setSilent(true);
      }

      const result = await this.executeCommand(options);

      if (options.json) {
        // Use process.stdout.write with callback to ensure buffer is flushed before exit
        const json = JSON.stringify(result, null, 2) + '\n';
        process.stdout.write(json, () => {
          process.exit(result.success ? 0 : 1);
        });
        return;
      }

      if (result.message) {
        if (result.success) {
          this.logger.info(result.message);
        } else {
          this.logger.error(result.message);
        }

        // Ensure output buffer is flushed before exit (BUG-2025-005 fix)
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      process.exit(result.success ? 0 : 1);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error occurred';
      this.logger.error(
        error instanceof UsageError ? `${message}. Use --help for usage information.` : message
      );

      // Ensure error output is flushed before exit (BUG-2025-005 fix)
      await new Promise<void>((resolve) => setImmediate(resolve));
      process.exit(1);
    }
  }

  private async executeCommand(options: ICliOptions): Promise<ICliResult> {
    const ports = this.resolvePorts(options);

    if (ports.length === 0) {
      return {
        success: false,
        message: 'No ports specified. Use --help for usage information.',
      };
    }

    if (options.dryRun) {
      return this.executeDryRun(ports, options);
    }

    return this.executeTermination(ports, options);
  }

  private resolvePorts(options: ICliOptions): number[] {
    // The parser has already expanded --range into options.ports.
    return [...new Set(options.ports ?? [])].sort((a, b) => a - b);
  }

  private async executeDryRun(ports: number[], options: ICliOptions): Promise<ICliResult> {
    const results: Array<{
      port: number;
      processes: IProcessInfo[];
    }> = [];

    for (const port of ports) {
      const processes = await getProcessesOnPort(port, {
        method: options.method,
        silent: true,
      });
      results.push({ port, processes });
    }

    const totalProcesses = results.reduce((sum, result) => sum + result.processes.length, 0);

    if (options.json) {
      return {
        success: true,
        data: {
          dryRun: true,
          ports: results,
          totalProcesses,
        },
      };
    }

    let message = `Dry run: Would terminate ${totalProcesses} process(es) on ${ports.length} port(s)\n`;

    for (const result of results) {
      if (result.processes.length > 0) {
        message += `\nPort ${result.port}:\n`;
        for (const process of result.processes) {
          message += `  - PID ${process.pid}: ${process.name} (${process.protocol})\n`;
          if (process.command) {
            message += `    Command: ${process.command}\n`;
          }
        }
      }
    }

    return {
      success: true,
      message: message.trim(),
    };
  }

  private async executeTermination(ports: number[], options: ICliOptions): Promise<ICliResult> {
    const terminator = new PortTerminator({
      method: options.method,
      timeout: options.timeout,
      force: options.force,
      // JSON output must stay machine-readable: no log lines on stdout.
      silent: options.silent || options.json,
      gracefulTimeout: options.gracefulTimeout,
    });

    try {
      const results = await terminator.terminateWithDetails(ports);
      const successCount = results.filter((r) => r.success).length;
      const totalProcesses = results.reduce((sum, result) => sum + result.processes.length, 0);

      if (options.json) {
        return {
          success: successCount === results.length,
          data: {
            results,
            summary: {
              totalPorts: ports.length,
              successfulPorts: successCount,
              totalProcessesKilled: totalProcesses,
            },
          },
        };
      }

      let message = `Successfully terminated ${totalProcesses} process(es) on ${successCount}/${results.length} port(s)`;

      const failedResults = results.filter((r) => !r.success);
      if (failedResults.length > 0) {
        message += `\n\nFailed ports:`;
        for (const result of failedResults) {
          message += `\n  - Port ${result.port}: ${result.error || 'Unknown error'}`;
        }
      }

      if (!options.silent && totalProcesses > 0) {
        message += `\n\nTerminated processes:`;
        for (const result of results.filter((r) => r.processes.length > 0)) {
          message += `\n\nPort ${result.port}:`;
          for (const process of result.processes) {
            message += `\n  - PID ${process.pid}: ${process.name} (${process.protocol})`;
          }
        }
      }

      return {
        success: successCount === results.length,
        message: message.trim(),
      };
    } catch (error) {
      const message =
        error instanceof PortTerminatorError
          ? `${error.name}: ${error.message}`
          : `Error: ${error instanceof Error ? error.message : String(error)}`;

      return {
        success: false,
        message,
      };
    }
  }

  private showHelp(): void {
    const help = `
@oxog/port-terminator v${VERSION}

Cross-platform utility to terminate processes running on specified ports

USAGE:
  port-terminator <port> [options]
  port-terminator <port1> <port2> ... [options]
  pt <port> [options]

OPTIONS:
  -r, --range <start-end>     Kill processes in port range (e.g., 3000-3005)
  -f, --force                 Send SIGKILL immediately (Windows: taskkill /F)
  -t, --timeout <ms>          Overall time limit (default: 30000, 0 = none)
  -g, --graceful-timeout <ms> Wait after SIGTERM before SIGKILL (default: 5000)
  -m, --method <protocol>     Protocol to target: tcp, udp, or both (default: both)
  -n, --dry-run               Show what would be killed without actually killing
  -j, --json                  Output results in JSON format
  -s, --silent                Suppress all output except errors
  -h, --help                  Show this help message
  -v, --version               Show version number

EXAMPLES:
  port-terminator 3000                    # Kill process on port 3000
  port-terminator 3000 3001 3002         # Kill processes on multiple ports
  port-terminator --range 3000-3005      # Kill processes on port range
  port-terminator 3000 --force           # Force kill without grace period
  port-terminator 3000 --dry-run         # Preview what would be killed
  port-terminator 3000 --method tcp      # Only kill TCP processes
  port-terminator 3000 --json            # Output in JSON format
  pt 3000                                 # Short alias

Only processes LISTENING on a port (TCP) or bound to it (UDP) are
terminated; clients connected to the port, this process and its parent are
never killed.

EXIT CODES:
  0    Success (also when nothing was listening on the ports)
  1    Error, invalid usage, or a process could not be terminated

For more information, visit: https://github.com/ersinkoc/port-terminator
`.trim();

    console.log(help);
  }

  private showVersion(): void {
    console.log(`@oxog/port-terminator v${VERSION}`);
  }
}

// Run CLI if this file is executed directly
if (require.main === module) {
  // Handle unhandled promise rejections
  process.on('unhandledRejection', (reason: unknown) => {
    const logger = new Logger();
    logger.error(
      'Unhandled promise rejection:',
      reason instanceof Error ? reason.message : String(reason)
    );
    process.exit(1);
  });

  // Handle uncaught exceptions
  process.on('uncaughtException', (error: Error) => {
    const logger = new Logger();
    logger.error('Uncaught exception:', error.message);
    process.exit(1);
  });

  const cli = new CLI();
  cli.run().catch((error) => {
    const logger = new Logger();
    logger.error('CLI error:', error instanceof Error ? error.message : 'Unknown error');
    process.exit(1);
  });
}

export { CLI };
