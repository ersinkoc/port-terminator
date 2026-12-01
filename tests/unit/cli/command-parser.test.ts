import { describe, it, expect } from 'vitest';
import { CommandParser, UsageError } from '../../../src/utils/command-parser';

const parse = (...args: string[]) => CommandParser.parseArgs(args);

describe('CommandParser', () => {
  it('parses ports, flags and values', () => {
    expect(parse('3000', '8080', '--force', '--json', '--method', 'TCP', '-t', '5000')).toEqual({
      ports: [3000, 8080],
      force: true,
      json: true,
      method: 'tcp',
      timeout: 5000,
    });
  });

  it('supports --name=value, grouped short flags and attached short values', () => {
    expect(parse('--graceful-timeout=250', '-fjn', '-g100', '-mudp', '1')).toEqual({
      gracefulTimeout: 100,
      force: true,
      json: true,
      dryRun: true,
      method: 'udp',
      ports: [1],
    });
    expect(parse('-fg', '0', '3000')).toEqual({ force: true, gracefulTimeout: 0, ports: [3000] });
  });

  it('expands --range into ports and keeps the raw range', () => {
    expect(parse('-r', '3000-3002', '4000')).toEqual({
      range: '3000-3002',
      ports: [3000, 3001, 3002, 4000],
    });
  });

  it('parses help, version, silent and the -- separator', () => {
    expect(parse('-h')).toEqual({ help: true });
    expect(parse('--version')).toEqual({ version: true });
    expect(parse('-s', '--', '3000')).toEqual({ silent: true, ports: [3000] });
    expect(parse()).toEqual({});
  });

  it('uses process.argv by default', () => {
    const original = process.argv;
    process.argv = ['node', 'pt', '3000'];
    try {
      expect(new CommandParser().parse()).toEqual({ ports: [3000] });
    } finally {
      process.argv = original;
    }
  });

  describe('rejects input that used to be silently ignored or coerced', () => {
    it.each([
      [['1e3'], /Invalid port: '1e3'/],
      [['80abc'], /Invalid port: '80abc'/],
      [['3000; touch /tmp/pwned'], /Invalid port/],
      [['70000'], /Invalid port/],
      [['0'], /Invalid port/],
      [['3000', 'abc'], /Invalid port: 'abc'/],
      [['-'], /Invalid port/],
      [['--', '--force'], /Invalid port: '--force'/],
      [['3000', '--forse'], /Unknown option: --forse/],
      [['3000', '-x'], /Unknown option: -x/],
      [['3000', '-t', 'abc'], /Invalid value for --timeout: 'abc'/],
      [['3000', '-g', '-1'], /Invalid value for --graceful-timeout: '-1'/],
      [['3000', '--timeout'], /--timeout requires a value/],
      [['3000', '--method='], /--method requires a value/],
      [['3000', '-m'], /-m requires a value/],
      [['3000', '--method', 'http'], /Invalid protocol: http/],
      [['--range', '3005-3000'], /Start port must be less than or equal/],
      [['--range', '1-5000'], /Port range too large/],
      [['--range', '3000'], /Expected format/],
      [['3000', '--force=false'], /--force does not take a value/],
    ])('%p', (args, message) => {
      expect(() => parse(...args)).toThrow(UsageError);
      expect(() => parse(...args)).toThrow(message);
    });
  });
});
