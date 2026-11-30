export interface IPortTerminatorOptions {
  method?: 'tcp' | 'udp' | 'both';
  timeout?: number;
  force?: boolean;
  silent?: boolean;
  gracefulTimeout?: number;
}

export interface IProcessInfo {
  pid: number;
  name: string;
  port: number;
  protocol: string;
  command?: string;
  user?: string;
}

/** Result of a port lookup: killable processes plus sockets with no visible owner. */
export interface IPortLookup {
  processes: IProcessInfo[];
  /**
   * Sockets bound to the port whose owning process could not be identified,
   * typically because it belongs to another user and the caller is not root.
   */
  hiddenListeners: number;
}

export interface IPlatformImplementation {
  findProcessesByPort(port: number, protocol?: string): Promise<IProcessInfo[]>;
  /**
   * Sends the termination signal (SIGTERM, or SIGKILL when `force`) and
   * resolves `true` once it was delivered or the process was already gone.
   * Waiting for the process to exit is up to the caller.
   */
  killProcess(pid: number, force?: boolean): Promise<boolean>;
  isPortAvailable(port: number, protocol?: string): Promise<boolean>;
  isProcessRunning(pid: number): Promise<boolean>;
  /** Optional richer lookup that also reports listeners without a visible owner. */
  lookupPort?(port: number, protocol?: string): Promise<IPortLookup>;
}

export interface ICommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ICliOptions {
  ports?: number[];
  range?: string;
  force?: boolean;
  timeout?: number;
  dryRun?: boolean;
  json?: boolean;
  silent?: boolean;
  help?: boolean;
  version?: boolean;
  method?: 'tcp' | 'udp' | 'both';
  gracefulTimeout?: number;
}

export interface ITerminationResult {
  port: number;
  success: boolean;
  /** Processes that were terminated. */
  processes: IProcessInfo[];
  error?: string;
}

/** Outcome of {@link ProcessKiller.terminateProcesses}. */
export interface IKillOutcome {
  killed: IProcessInfo[];
  failed: Array<{ process: IProcessInfo; error: string }>;
}

export type Platform = 'win32' | 'darwin' | 'linux';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface ILogger {
  error(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  debug(message: string, ...args: unknown[]): void;
  setLevel(level: LogLevel): void;
  setSilent(silent: boolean): void;
}
