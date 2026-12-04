# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.2] - 2026-12-04

### Fixed
- A `timeout` above 2147483647 ms (about 24.8 days; e.g. `--timeout 99999999999` or a large
  number meant as "no limit") made every terminate call fail with `TimeoutError` after about
  1 ms, because `setTimeout` cannot wait that long and fires almost at once. The overall limit
  is now waited out in chunks, so any finite timeout is honoured (`0` still disables it).

## [1.3.1] - 2026-12-02

### Documentation
- README examples are run by the test suite (`tests/readme/readme-examples.test.ts`) against an
  in-memory platform, and the shown process info is checked against a real listener the test
  starts on an ephemeral port; the test fails when a README example changes without it. The
  `terminateWithDetails` example now shows the real error text for a port held by another
  user's process (`PID 4321 (node): Permission denied when trying to kill process 4321`).

## [1.3.0] - 2026-12-02

### Fixed
- `--dry-run` reported "Would terminate 0 process(es)" for a port held by a process the
  current user cannot see, without saying the port is busy. It now lists such ports as
  "busy, held by a process this user cannot see (terminating it needs elevated
  privileges)", and the `--dry-run --json` output has a `hiddenListeners` count for every
  port. The dry run still exits with 0.
- The CLI could lose the end of its output when stdout or stderr is an asynchronous pipe
  (for example when another Node.js process runs it and reads the output): it called
  `process.exit()` right after writing. It now exits only after stdout and stderr are
  flushed.

## [1.2.1] - 2026-12-02

### Fixed
- `terminate()`, `killPort()`, `killPorts()`, `terminateWithDetails()` and the CLI
  reported success (exit code 0) after killing the visible processes on a port even
  when a process not visible to the current user (for example another user's UDP
  socket on the same port) still held it. Such ports now fail with the "not visible to
  the current user" error, and the processes that were terminated are still listed.

## [1.2.0] - 2026-12-02

### Changed
- The package is now `"type": "module"`. The ESM build moved from `dist/index.mjs` to
  `dist/index.js` (types `dist/index.d.ts`) and the CommonJS build from `dist/index.js`
  to `dist/index.cjs` (types `dist/index.d.cts`); `main`, `module` and `types` point to
  the new files. `import` and `require` of `@oxog/port-terminator` resolve through
  `exports` as before and expose the same exports. Tools that ignore `exports` and
  load `dist/index.js` directly now get the ESM build.
- The `port-terminator` / `pt` executables keep their path (`dist/cli/index.js`) and
  are now an ESM file.
- Node.js 18 or newer is required (`engines` was `>=14.0.0`; Node 14 and 16 are
  end-of-life and were not tested).
- `"sideEffects": false` is declared. Class names are kept in the bundles
  (`keepNames`); `PortTerminatorError.name` etc. are unchanged.

### Internal
- Tests run on vitest 4 instead of jest (every test kept, coverage thresholds
  unchanged). A test-wide guard makes `process.kill` refuse real signals to any PID the
  tests did not spawn, and the CLI smoke test checks a freed port with `--dry-run`,
  so no test can terminate a process it did not start.
- Lint is ESLint 10 with typescript-eslint recommended-type-checked; sources are
  type-checked with `noUncheckedIndexedAccess` (type-only changes). Tooling follows
  the shared @oxog standard (managed CI, Trusted Publishing release workflow,
  packed-archive checks with publint and Are The Types Wrong).
- The CommonJS examples and the benchmark were renamed to `.cjs`.
- Tooling: adopted oxog-standard.

## [1.1.0] - 2026-11-30

First release since 1.0.0. It also contains the fixes from the unreleased audit rounds on
`main` (2025-10 to 2026-11) that were never published.

### Fixed
- **Wrong processes were killed.** Lookups used `lsof -i tcp:<port>` without a state filter and a
  substring match, so every process with a *connection* to the port was terminated too: browsers,
  HTTP/database clients, the calling process itself (`killPort()` could kill its own caller), and
  on ports like 443 any client of a remote service on that port. Only sockets that are LISTENING
  (TCP) or bound (UDP) on the local port are now matched.
- **Protected processes.** PID 0/1, Windows' System process (PID 4), the current process and its
  parent are never terminated; such PIDs are reported as failures.
- **`gracefulTimeout` was ignored.** 1.0.0 never escalated to SIGKILL and reported success while a
  SIGTERM-ignoring process kept running; later unreleased code waited a hard-coded 5 s before
  `gracefulTimeout` even started. SIGTERM → `gracefulTimeout` → SIGKILL now follows the option, and
  a process that survives SIGKILL is reported as a failure instead of success.
- **Ports reported as free when they were not.** If `lsof` was missing (common in containers and
  minimal Linux installs) every port was reported available and `killPort()` returned `true`.
  Linux now uses `ss`, then `lsof`, then `netstat`, and throws if none is installed. Ports held by
  another user's process (invisible without root) are reported as busy, and `terminate` reports
  them as failed instead of succeeding.
- **ESM import was broken.** `import '@oxog/port-terminator'` failed with `ERR_MODULE_NOT_FOUND`
  because `dist/index.mjs` imported files that were not shipped.
- **Lenient port parsing.** `validatePort('80abc')` returned 80, `'1e3'` returned 1 and
  `'3000; touch /tmp/x'` returned 3000; `pt 1e3` therefore targeted port 1. Strings must now be
  plain decimal digits.
- **Unvalidated low-level API.** `ProcessFinder`, `ProcessKiller` and `PortScanner` accepted
  invalid ports (`-1`, `NaN`, `70000`, strings) and reported them as available; they now throw
  `InvalidPortError` before running any command.
- **CLI silently ignored bad input.** Unknown options (`--forse`), invalid ports (`70000`, `abc`),
  missing or non-numeric option values (`-t abc`, `-g -1`) were dropped and the command still ran.
  They are now errors (exit code 1).
- **The `timeout` option / `--timeout` flag was ignored** by terminate calls. It now bounds each
  `terminate*` call (0 disables the limit).
- UDP listeners were never found by the Linux `netstat` and Windows `netstat -ano` parsers (UDP
  rows have no state column); Windows TCP listeners were not recognised on localized Windows
  versions; Windows `isProcessRunning` matched PID substrings (PID 12 matched 1234).
- Windows command lines are read via PowerShell when WMIC is unavailable (Windows 11 24H2+).
- Failure reasons are reported per port (e.g. `PID 1234 (nginx): Permission denied ...`) instead
  of `Unknown error`; dry runs fail loudly when the lookup fails instead of showing 0 processes.
- `--json` output no longer gets log lines mixed into stdout.
- Log output contains ANSI colors only on terminals (respects `NO_COLOR` / `FORCE_COLOR`).
- `PortScanner.scanPorts()` / `scanPortRange()` limit concurrent lookups to 8 instead of spawning
  one process per port at once.

### Added
- `ProcessFinder.lookupPort()` and `IPortLookup` (`hiddenListeners` count), `ProcessKiller.terminateProcesses()`
  and `IKillOutcome`, `VERSION` export.
- `ProcessFinder` / `ProcessKiller` accept an optional `IPlatformImplementation`, and `PortScanner`
  an optional `ProcessFinder` (for custom lookups and testing).
- Linux support for `ss` (iproute2) and BusyBox `netstat`.

### Changed
- `PortTerminator` validates `timeout` / `gracefulTimeout` (non-negative finite numbers) and
  `method` in the constructor and throws on invalid values.
- Ports are terminated concurrently in `terminateWithDetails()`; processes on one port are
  terminated concurrently.
- Unix signals are sent with `process.kill` instead of spawning `kill`.
- `IPlatformImplementation.killProcess()` now only sends the signal; waiting and escalation are
  done by `ProcessKiller`.
- Packaging: built with tsup; `exports` has per-condition types (`index.d.ts` for `require`,
  `index.d.mts` for `import`) and `./package.json`. The internal `dist/*/` files are no longer
  shipped (they were not reachable through `exports`).
- Removed the internal, unused `getShell()` / `getShellFlag()` helpers (never exported from the
  package entry).

## [1.0.0] - 2025-07-28

### Added
- Initial release of @oxog/port-terminator
- Cross-platform port termination support (Windows, macOS, Linux)
- Zero runtime dependencies implementation
- CLI interface with `port-terminator` and `pt` commands
- Programmatic API with PortTerminator class
- Support for TCP, UDP, and both protocols
- Graceful and force termination modes
- Process discovery and information gathering
- Port availability checking
- Custom timeout configurations
- JSON output support for CLI
- Dry run mode for safe preview
- Comprehensive error handling with custom error classes
- Full TypeScript support with type definitions
- 100% test coverage
- Extensive documentation (README, API, CLI, Platform guides)
- Performance benchmarks
- Usage examples for various scenarios

### Features
- **CLI Commands**: `port-terminator` and `pt` (short alias)
- **Core API**: `PortTerminator` class with full configuration options
- **Convenience Functions**: `killPort()`, `killPorts()`, `getProcessOnPort()`, etc.
- **Process Discovery**: Find processes by port across all platforms
- **Cross-Platform**: Native implementations for Windows, macOS, and Linux
- **Protocol Support**: Target TCP, UDP, or both protocols
- **Termination Modes**: Graceful shutdown with fallback to force termination
- **Port Management**: Check availability, wait for ports, scan ranges
- **Error Handling**: Comprehensive error types with detailed messages
- **Logging**: Configurable colored console output
- **Validation**: Input validation for ports, ranges, and options

### CLI Options
- `-r, --range <start-end>`: Kill processes in port range
- `-f, --force`: Force kill without graceful timeout
- `-t, --timeout <ms>`: Overall operation timeout
- `-g, --graceful-timeout <ms>`: Graceful shutdown timeout
- `-m, --method <protocol>`: Protocol to target (tcp/udp/both)
- `-n, --dry-run`: Preview mode without actual termination
- `-j, --json`: JSON output format
- `-s, --silent`: Suppress all output except errors
- `-h, --help`: Show help message
- `-v, --version`: Show version number

### Programmatic API
- `PortTerminator` class for advanced usage
- `killPort(port, options)` for simple port termination
- `killPorts(ports, options)` for multiple port termination
- `getProcessOnPort(port, options)` for process information
- `isPortAvailable(port, options)` for availability checking
- `waitForPort(port, timeout, options)` for waiting operations

### Platform Support
- **Windows**: Uses `netstat -ano` and `taskkill`
- **macOS**: Uses `lsof` and `kill` signals with fallback to `netstat`
- **Linux**: Uses `lsof` with `netstat` fallback, supports various distributions

### Error Types
- `PortTerminatorError`: Base error class
- `ProcessNotFoundError`: No process found on port
- `PermissionError`: Insufficient permissions
- `PlatformError`: Unsupported platform
- `TimeoutError`: Operation timeout
- `InvalidPortError`: Invalid port number
- `CommandExecutionError`: System command failure
- `ProcessKillError`: Process termination failure

### Documentation
- Comprehensive README with usage examples
- Complete API reference documentation
- Detailed CLI usage guide
- Platform-specific implementation notes
- Contributing guidelines
- Performance benchmarks

### Examples
- Basic usage examples (CommonJS and ESM)
- Advanced development workflow automation
- Docker container port management
- CLI scripting examples
- Error handling patterns

### Development
- TypeScript implementation with strict type checking
- ESLint and Prettier configuration
- Jest testing with 100% coverage
- GitHub Actions CI/CD pipeline
- Cross-platform testing (Windows, macOS, Linux)
- Node.js 14+ compatibility

### Performance
- Optimized platform-specific implementations
- Concurrent operation support
- Minimal memory footprint
- Efficient command execution
- Connection pooling where applicable

### Security
- Input validation and sanitization
- Safe command execution (no shell injection)
- Permission error handling
- Secure process identification

## [Unreleased]

### Planned Features
- Plugin system for custom process matchers
- Event emitter for termination progress
- Network namespace awareness on Linux
- Enhanced Docker container detection
- Configuration file support
- Shell completion scripts
- Integration with popular development tools

---

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) for details on our code of conduct and the process for submitting pull requests.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.