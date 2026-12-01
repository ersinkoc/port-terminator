# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Common Development Commands

### Build Commands
- `npm run build` - Build with tsup (dist/index.js ESM, dist/index.cjs CJS, .d.ts/.d.cts, dist/cli/index.js ESM bin)
- `npm run typecheck` - Type check src and tests without emitting
- `npm run test:package` - Pack, install and smoke-test the tarball (after `npm run build`)

### Testing Commands
- `npm test` - Run all tests once
- `npm run test:coverage` - Run tests with enforced coverage thresholds
- `npm run check` - lint + typecheck + test:coverage
- Run a single test file: `npx vitest run tests/unit/core/process-killer.test.ts`
- Run tests matching pattern: `npx vitest run -t "should find processes"`

### Code Quality Commands
- `npm run lint` - Run ESLint on src and tests (no warnings allowed)
- `npm run lint:fix` - Run ESLint with auto-fix
- `npm run format` - Format code with Prettier
- `npm run format:check` - Check code formatting

### Benchmarking
- `npm run benchmark` - Run performance benchmarks

## High-Level Architecture

### Core Architecture Pattern
The codebase follows a modular, platform-agnostic architecture with platform-specific implementations:

1. **Main Entry Point** (`src/index.ts`): Exports the `PortTerminator` class and convenience functions. The class orchestrates process finding and killing operations using core modules.

2. **Platform Abstraction**: Platform-specific logic is isolated in `src/platforms/` with separate implementations for Windows, macOS, and Linux. Each platform module exports standardized functions that are consumed by core modules.

3. **Core Modules** (`src/core/`):
   - `ProcessFinder`: Delegates to platform-specific implementations to find processes by port
   - `ProcessKiller`: Handles graceful and force termination with platform-specific commands
   - `PortScanner`: Provides port availability checking and scanning utilities

4. **CLI Layer** (`src/cli/index.ts`): Standalone CLI implementation that uses the main library API, handling argument parsing, dry-run mode, and formatted output.

### Key Design Decisions

1. **Zero Runtime Dependencies**: The project explicitly avoids runtime dependencies, using only Node.js built-in modules (`child_process`, `net`, etc.).

2. **TypeScript-First**: Strict TypeScript configuration with comprehensive type definitions in `src/types/index.ts`.

3. **Dual Module Support**: Builds both CommonJS and ESM outputs, with proper exports configuration in package.json.

4. **Error Handling**: Custom error classes in `src/errors/` for specific error scenarios (TimeoutError, PermissionError, etc.).

5. **Process Communication**: All platform commands are executed via `child_process.spawn` with an argument vector (no shell). Output parsing lives in `src/platforms/parsers.ts` as pure functions. Unix signals are sent with `process.kill`.

6. **Safety**: Only listening sockets are matched (by local port). `ProcessKiller` refuses PID 0/1, Windows PID 4, the current process and its parent, and escalates SIGTERM → SIGKILL after `gracefulTimeout`.

### Testing Strategy
- Unit tests use injected fakes (`tests/helpers/fake-platform.ts`, fake command runners) rather than mocking `child_process`
- `tests/e2e/` starts real listeners on ephemeral ports and terminates them (only processes the tests spawned)
- `tests/package/` smoke tests run against the installed tarball (ESM, CJS, bins)
- Coverage thresholds are enforced in `vitest.config.ts`