import { InvalidPortError } from '../errors';

/**
 * Validates a port and returns it as a number.
 *
 * Numbers must be integers in 1-65535. Strings must consist of decimal digits
 * only (surrounding whitespace is ignored): `'80abc'`, `'1e3'`, `'+80'` or
 * `'3000; touch /tmp/x'` are rejected instead of being coerced to a port.
 *
 * @throws {InvalidPortError}
 */
export function validatePort(port: number | string): number {
  let portNum: number;

  if (typeof port === 'number') {
    portNum = port;
  } else if (typeof port === 'string' && /^\d{1,5}$/.test(port.trim())) {
    portNum = Number(port.trim());
  } else {
    throw new InvalidPortError(String(port));
  }

  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new InvalidPortError(port);
  }

  return portNum;
}

export function validatePorts(ports: (number | string)[]): number[] {
  if (!Array.isArray(ports)) {
    throw new TypeError('Expected an array of ports');
  }
  return ports.map((port) => validatePort(port));
}

/**
 * Validates a timeout in milliseconds: a finite, non-negative number.
 */
export function validateTimeout(timeout: number, name = 'timeout'): number {
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 0) {
    throw new Error(`Invalid ${name}: ${timeout}. Timeout must be a non-negative number`);
  }
  return timeout;
}

export function parsePortRange(range: string, maxRangeSize = 1000): number[] {
  if (maxRangeSize <= 0 || !Number.isInteger(maxRangeSize) || !isFinite(maxRangeSize)) {
    throw new Error(`Invalid maxRangeSize: ${maxRangeSize}. Must be a positive integer`);
  }

  const rangeParts = String(range).split('-');
  if (rangeParts.length !== 2) {
    throw new Error(`Invalid port range: ${range}. Expected format: start-end`);
  }

  const start = validatePort(rangeParts[0]!);
  const end = validatePort(rangeParts[1]!);

  if (start > end) {
    throw new Error(
      `Invalid port range: ${range}. Start port must be less than or equal to end port`
    );
  }

  const rangeSize = end - start + 1;
  if (rangeSize > maxRangeSize) {
    throw new Error(`Port range too large: ${rangeSize} ports. Maximum allowed: ${maxRangeSize}`);
  }

  const ports: number[] = [];
  for (let port = start; port <= end; port++) {
    ports.push(port);
  }

  return ports;
}

export function isValidProtocol(protocol: string): boolean {
  return typeof protocol === 'string' && ['tcp', 'udp', 'both'].includes(protocol.toLowerCase());
}

export function normalizeProtocol(protocol?: string): 'tcp' | 'udp' | 'both' {
  if (protocol === undefined || protocol === null) {
    return 'both';
  }

  if (!isValidProtocol(protocol)) {
    throw new Error(`Invalid protocol: ${protocol}. Must be 'tcp', 'udp', or 'both'`);
  }

  return protocol.toLowerCase() as 'tcp' | 'udp' | 'both';
}

export function validatePID(pid: number): void {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error(`Invalid PID: ${pid}. Must be a positive integer.`);
  }
}
