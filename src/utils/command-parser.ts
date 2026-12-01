import type { ICliOptions } from '../types';
import { validatePort, parsePortRange, normalizeProtocol, validateTimeout } from './validators';

const BOOLEAN_FLAGS = ['help', 'version', 'force', 'silent', 'dry-run', 'json'] as const;
const VALUE_FLAGS = ['timeout', 'graceful-timeout', 'method', 'range'] as const;

const SHORT_FLAGS: Record<string, string> = {
  h: 'help',
  v: 'version',
  f: 'force',
  s: 'silent',
  n: 'dry-run',
  j: 'json',
  t: 'timeout',
  g: 'graceful-timeout',
  m: 'method',
  r: 'range',
};

/** Thrown for invalid command-line usage (unknown option, bad value, bad port). */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

function isBooleanFlag(name: string): boolean {
  return (BOOLEAN_FLAGS as readonly string[]).includes(name);
}

function isValueFlag(name: string): boolean {
  return (VALUE_FLAGS as readonly string[]).includes(name);
}

function parseMilliseconds(name: string, value: string): number {
  const trimmed = value.trim();
  const ms = /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : NaN;
  try {
    return validateTimeout(ms, name);
  } catch {
    throw new UsageError(`Invalid value for --${name}: '${value}' (expected milliseconds >= 0)`);
  }
}

/**
 * Strict parser for the `port-terminator` / `pt` command line. Unknown options,
 * missing option values and invalid ports are errors rather than being
 * silently ignored, so a typo can never change which processes get killed.
 */
export class CommandParser {
  private args: string[];

  constructor(args: string[] = process.argv.slice(2)) {
    this.args = args;
  }

  /** @throws {UsageError} */
  public parse(): ICliOptions {
    const options: ICliOptions = {};
    const ports: number[] = [];
    let onlyPositionals = false;

    const apply = (name: string, value: string | undefined, display: string): void => {
      if (isBooleanFlag(name)) {
        if (value !== undefined) {
          throw new UsageError(`Option ${display} does not take a value`);
        }
        switch (name) {
          case 'help':
            options.help = true;
            break;
          case 'version':
            options.version = true;
            break;
          case 'force':
            options.force = true;
            break;
          case 'silent':
            options.silent = true;
            break;
          case 'dry-run':
            options.dryRun = true;
            break;
          case 'json':
            options.json = true;
            break;
        }
        return;
      }

      if (!isValueFlag(name)) {
        throw new UsageError(`Unknown option: ${display}`);
      }
      if (value === undefined || value === '') {
        throw new UsageError(`Option ${display} requires a value`);
      }

      switch (name) {
        case 'timeout':
          options.timeout = parseMilliseconds(name, value);
          break;
        case 'graceful-timeout':
          options.gracefulTimeout = parseMilliseconds(name, value);
          break;
        case 'method':
          try {
            options.method = normalizeProtocol(value);
          } catch (error) {
            throw new UsageError((error as Error).message);
          }
          break;
        case 'range':
          try {
            ports.push(...parsePortRange(value));
          } catch (error) {
            throw new UsageError((error as Error).message);
          }
          options.range = value;
          break;
      }
    };

    for (let i = 0; i < this.args.length; i++) {
      const arg = this.args[i]!;

      if (onlyPositionals || !arg.startsWith('-') || arg === '-') {
        try {
          ports.push(validatePort(arg));
        } catch {
          throw new UsageError(`Invalid port: '${arg}' (expected an integer between 1 and 65535)`);
        }
        continue;
      }

      if (arg === '--') {
        onlyPositionals = true;
        continue;
      }

      if (arg.startsWith('--')) {
        const body = arg.slice(2);
        const eq = body.indexOf('=');
        const name = eq === -1 ? body : body.slice(0, eq);
        let value = eq === -1 ? undefined : body.slice(eq + 1);
        if (value === undefined && isValueFlag(name)) {
          value = this.args[++i];
        }
        apply(name, value, `--${name}`);
        continue;
      }

      // Short flags, possibly grouped (-fj); a value flag must come last (-fg 1000).
      const letters = arg.slice(1);
      for (let j = 0; j < letters.length; j++) {
        const name = SHORT_FLAGS[letters[j]!];
        if (!name) {
          throw new UsageError(`Unknown option: -${letters[j]}`);
        }
        if (isValueFlag(name)) {
          const rest = letters.slice(j + 1);
          const value = rest !== '' ? rest : this.args[++i];
          apply(name, value, `-${letters[j]}`);
          break;
        }
        apply(name, undefined, `-${letters[j]}`);
      }
    }

    if (ports.length > 0) {
      options.ports = ports;
    }

    return options;
  }

  /** @throws {UsageError} */
  public static parseArgs(args?: string[]): ICliOptions {
    return new CommandParser(args).parse();
  }
}
