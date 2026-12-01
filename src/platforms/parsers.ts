/**
 * Pure parsers for the output of the system tools used to find the processes
 * listening on a port. Kept free of I/O so every format can be unit-tested
 * with captured output on any OS.
 */

export type TransportProtocol = 'tcp' | 'udp';

/** A socket bound to the requested port, optionally with its owning process. */
export interface IListener {
  /** Owning PID, or `undefined` when the tool could not attribute the socket. */
  pid?: number;
  name?: string;
  user?: string;
  protocol: TransportProtocol;
}

/** Returns the protocols selected by a `'tcp' | 'udp' | 'both'` option. */
export function selectedProtocols(protocol: string): TransportProtocol[] {
  if (protocol === 'tcp' || protocol === 'udp') {
    return [protocol];
  }
  return ['tcp', 'udp'];
}

/**
 * Extracts the port from a local address such as `0.0.0.0:3000`, `*:3000`,
 * `[::1]:3000`, `127.0.0.53%lo:53`, `:::3000` or (BSD netstat) `*.3000`.
 */
export function extractPort(address: string, separator: ':' | '.' = ':'): number | null {
  const index = address.lastIndexOf(separator);
  if (index === -1) return null;
  const portText = address.slice(index + 1);
  if (!/^\d{1,5}$/.test(portText)) return null;
  const port = Number(portText);
  return port >= 1 && port <= 65535 ? port : null;
}

/** Local half of an lsof `NAME` field: `127.0.0.1:5000->127.0.0.1:3000` → `127.0.0.1:5000`. */
function localAddressOf(name: string): string {
  const arrow = name.indexOf('->');
  return (arrow === -1 ? name : name.slice(0, arrow)).trim();
}

/**
 * Parses `lsof -nP -i<PROTO>:<port> [-sTCP:LISTEN] -FpcLn` field output.
 * Only sockets whose LOCAL port is `port` are returned, so clients that are
 * merely connected to the port (or connected to a remote service on the same
 * port number) are never reported as owners.
 */
export function parseLsofFieldOutput(
  stdout: string,
  port: number,
  protocol: TransportProtocol
): IListener[] {
  const listeners: IListener[] = [];
  let pid: number | undefined;
  let name: string | undefined;
  let user: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine) continue;
    const field = rawLine[0];
    const value = rawLine.slice(1);

    switch (field) {
      case 'p': {
        const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
        pid = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
        name = undefined;
        user = undefined;
        break;
      }
      case 'c':
        name = value;
        break;
      case 'L':
        user = value;
        break;
      case 'n':
        if (pid !== undefined && extractPort(localAddressOf(value)) === port) {
          listeners.push({ pid, name, user, protocol });
        }
        break;
      default:
        break;
    }
  }

  return listeners;
}

/** Splits an ss/netstat data line into whitespace-separated columns. */
function columns(line: string): string[] {
  return line.trim().split(/\s+/);
}

/**
 * Parses `ss -<t|u>lnp` output. Each socket may be shared by several processes:
 * `users:(("node",pid=10,fd=3),("node",pid=11,fd=3))`. A listening socket with
 * no `users:` section exists but belongs to a process the caller cannot see.
 */
export function parseSsOutput(
  stdout: string,
  port: number,
  protocol: TransportProtocol
): IListener[] {
  const listeners: IListener[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    const cols = columns(line);
    if (cols.length < 4 || cols[0] === 'State' || cols[0] === 'Netid') continue;

    // With several socket types ss prints a leading Netid column (tcp/udp/...).
    const offset = /^(tcp|udp|raw|u_\w+|p_\w+|nl|mptcp|sctp)$/i.test(cols[0]!) ? 1 : 0;
    const localAddress = cols[3 + offset];
    if (!localAddress || extractPort(localAddress) !== port) continue;

    const owners = [...line.matchAll(/\("((?:[^"\\]|\\.)*)",pid=(\d+)/g)];
    if (owners.length === 0) {
      listeners.push({ protocol });
      continue;
    }
    for (const owner of owners) {
      listeners.push({ pid: Number(owner[2]), name: owner[1], protocol });
    }
  }

  return listeners;
}

/**
 * Parses Linux `netstat -<t|u>lnp` output (net-tools and BusyBox), e.g.
 * `tcp6  0  0 :::3000  :::*  LISTEN  1234/node`. UDP rows have no State column.
 */
export function parseLinuxNetstatOutput(
  stdout: string,
  port: number,
  protocol: TransportProtocol
): IListener[] {
  const listeners: IListener[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    const cols = columns(line);
    if (cols.length < 5 || !cols[0]!.toLowerCase().startsWith(protocol)) continue;
    if (extractPort(cols[3]!) !== port) continue;

    const ownerIndex = cols.findIndex((col, index) => index >= 5 && /^(\d+|-)\//.test(col));
    const owner = ownerIndex === -1 ? undefined : cols.slice(ownerIndex).join(' ');
    const match = owner?.match(/^(\d+)\/(.*)$/);
    if (match) {
      listeners.push({ pid: Number(match[1]), name: match[2] || undefined, protocol });
    } else {
      listeners.push({ protocol });
    }
  }

  return listeners;
}

/**
 * Parses macOS/BSD `netstat -an -p <tcp|udp>` output, where the port follows the
 * last dot: `tcp46  0  0  *.3000  *.*  LISTEN`. BSD netstat cannot report PIDs,
 * so the result only says whether something is bound to the port.
 */
export function parseBsdNetstatOutput(
  stdout: string,
  port: number,
  protocol: TransportProtocol
): IListener[] {
  const listeners: IListener[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    const cols = columns(line);
    if (cols.length < 5 || !cols[0]!.toLowerCase().startsWith(protocol)) continue;
    if (protocol === 'tcp' && cols[5] !== 'LISTEN') continue;
    if (extractPort(cols[3]!, '.') !== port) continue;
    listeners.push({ protocol });
  }

  return listeners;
}

/**
 * Parses Windows `netstat -ano` output.
 *
 *   TCP    0.0.0.0:3000     0.0.0.0:0     LISTENING    1234
 *   TCP    [::]:3000        [::]:0        LISTENING    1234
 *   UDP    0.0.0.0:5353     *:*                        2345
 *
 * TCP listeners are recognised by their foreign port 0 rather than the State
 * text, which Windows localises (e.g. "ABHÖREN" on German systems).
 */
export function parseWindowsNetstatOutput(
  stdout: string,
  port: number,
  protocol: string
): IListener[] {
  const wanted = selectedProtocols(protocol);
  const listeners: IListener[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    const cols = columns(line);
    if (cols.length < 4) continue;

    const proto = cols[0]!.toLowerCase();
    if (proto !== 'tcp' && proto !== 'udp') continue;
    if (!wanted.includes(proto)) continue;
    if (extractPort(cols[1]!) !== port) continue;

    if (proto === 'tcp') {
      if (cols.length < 5 || extractPortOrZero(cols[2]!) !== 0) continue;
    }

    const pidText = cols[cols.length - 1]!;
    if (!/^\d+$/.test(pidText)) continue;
    listeners.push({ pid: Number(pidText), protocol: proto });
  }

  return listeners;
}

function extractPortOrZero(address: string): number | null {
  const index = address.lastIndexOf(':');
  if (index === -1) return null;
  const portText = address.slice(index + 1);
  return /^\d+$/.test(portText) ? Number(portText) : null;
}

/** Parses one line of `tasklist /FO CSV` output into its unquoted fields. */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  fields.push(current);

  return fields.map((field) => field.trim());
}

/** Finds the `tasklist /FO CSV /NH` row describing exactly `pid` (column 2). */
export function findTasklistRow(stdout: string, pid: number): string[] | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim().startsWith('"')) continue;
    const fields = parseCsvLine(line.trim());
    if (fields[1] === String(pid)) {
      return fields;
    }
  }
  return undefined;
}
