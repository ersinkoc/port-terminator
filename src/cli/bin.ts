#!/usr/bin/env node
// The `port-terminator` / `pt` executable (package.json "bin" → dist/cli/index.js).
import { CLI } from './index';
import { Logger } from '../utils/logger';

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
