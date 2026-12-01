import { describe, it, expect } from 'vitest';
import {
  extractPort,
  findTasklistRow,
  parseBsdNetstatOutput,
  parseCsvLine,
  parseLinuxNetstatOutput,
  parseLsofFieldOutput,
  parseSsOutput,
  parseWindowsNetstatOutput,
  selectedProtocols,
} from '../../../src/platforms/parsers';

describe('selectedProtocols', () => {
  it('expands both and passes single protocols through', () => {
    expect(selectedProtocols('both')).toEqual(['tcp', 'udp']);
    expect(selectedProtocols('tcp')).toEqual(['tcp']);
    expect(selectedProtocols('udp')).toEqual(['udp']);
  });
});

describe('extractPort', () => {
  it.each([
    ['0.0.0.0:3000', 3000],
    ['*:3000', 3000],
    ['[::]:3000', 3000],
    ['[::1]:3000', 3000],
    [':::3000', 3000],
    ['127.0.0.53%lo:53', 53],
    ['[fe80::1%eth0]:546', 546],
    ['[::ffff:127.0.0.1]:8080', 8080],
  ])('reads the port of %s', (address, port) => {
    expect(extractPort(address)).toBe(port);
  });

  it('supports BSD netstat dotted notation', () => {
    expect(extractPort('*.3000', '.')).toBe(3000);
    expect(extractPort('127.0.0.1.3000', '.')).toBe(3000);
    expect(extractPort('fe80::1%lo0.3000', '.')).toBe(3000);
  });

  it.each(['*:*', '0.0.0.0', 'host:abc', 'host:0', 'host:70000', 'host:'])(
    'returns null for %s',
    (address) => {
      expect(extractPort(address)).toBeNull();
    }
  );
});

describe('parseLsofFieldOutput', () => {
  it('parses a TCP listener', () => {
    const out = 'p1234\ncnode\nLalice\nf21\nn*:3000\n';
    expect(parseLsofFieldOutput(out, 3000, 'tcp')).toEqual([
      { pid: 1234, name: 'node', user: 'alice', protocol: 'tcp' },
    ]);
  });

  it('parses several processes sharing a listening socket and IPv6 addresses', () => {
    const out = [
      'p100',
      'cnode',
      'Lbob',
      'f3',
      'n[::1]:3000',
      'p101',
      'cnode worker',
      'Lbob',
      'f3',
      'n[::1]:3000',
      '',
    ].join('\n');
    expect(parseLsofFieldOutput(out, 3000, 'tcp')).toEqual([
      { pid: 100, name: 'node', user: 'bob', protocol: 'tcp' },
      { pid: 101, name: 'node worker', user: 'bob', protocol: 'tcp' },
    ]);
  });

  it('ignores sockets whose port only matches on the remote side', () => {
    // A UDP client of a remote DNS server and a TCP client of a local server on :3000.
    const out = [
      'p200',
      'cchrome',
      'Lalice',
      'f40',
      'n192.168.1.5:51234->8.8.8.8:3000',
      'p201',
      'ccurl',
      'Lalice',
      'f5',
      'n127.0.0.1:40000->127.0.0.1:3000',
      '',
    ].join('\n');
    expect(parseLsofFieldOutput(out, 3000, 'udp')).toEqual([]);
  });

  it('keeps a connected socket whose LOCAL port is the requested one', () => {
    const out = 'p300\ncdns\nLroot\nf7\nn127.0.0.1:5353->127.0.0.1:40000\n';
    expect(parseLsofFieldOutput(out, 5353, 'udp')).toEqual([
      { pid: 300, name: 'dns', user: 'root', protocol: 'udp' },
    ]);
  });

  it('does not confuse port 3000 with 30001 and handles CRLF and junk', () => {
    const out = 'p1\r\ncx\r\nn*:30001\r\npabc\r\nn*:3000\r\n';
    expect(parseLsofFieldOutput(out, 3000, 'tcp')).toEqual([]);
  });

  it('returns nothing for empty output (no listeners)', () => {
    expect(parseLsofFieldOutput('', 3000, 'tcp')).toEqual([]);
  });
});

describe('parseSsOutput', () => {
  const header =
    'State  Recv-Q Send-Q   Local Address:Port  Peer Address:PortProcess                      ';

  it('parses IPv4, IPv6 and wildcard listeners', () => {
    const out = [
      header,
      'LISTEN 0      511          127.0.0.1:3000       0.0.0.0:*    users:(("node",pid=11,fd=21))',
      'LISTEN 0      511               [::]:3000          [::]:*    users:(("node",pid=12,fd=22))',
      'LISTEN 0      511                  *:3001             *:*    users:(("other",pid=13,fd=3))',
    ].join('\n');
    expect(parseSsOutput(out, 3000, 'tcp')).toEqual([
      { pid: 11, name: 'node', protocol: 'tcp' },
      { pid: 12, name: 'node', protocol: 'tcp' },
    ]);
  });

  it('returns every process sharing the socket, including names with spaces and parentheses', () => {
    const out = [
      header,
      'LISTEN 0 511 *:3000 *:* users:(("node (vitest",pid=21,fd=22),("Web Content",pid=22,fd=22))',
    ].join('\n');
    expect(parseSsOutput(out, 3000, 'tcp')).toEqual([
      { pid: 21, name: 'node (vitest', protocol: 'tcp' },
      { pid: 22, name: 'Web Content', protocol: 'tcp' },
    ]);
  });

  it('reports a listener without users:(...) as hidden (owner not visible)', () => {
    const out = [header, 'LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:*'].join('\n');
    expect(parseSsOutput(out, 5432, 'tcp')).toEqual([{ protocol: 'tcp' }]);
  });

  it('handles the Netid column and interface-scoped addresses', () => {
    const out = [
      'Netid State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
      'udp   UNCONN 0      0      127.0.0.53%lo:53   0.0.0.0:*         users:(("resolved",pid=31,fd=13))',
    ].join('\n');
    expect(parseSsOutput(out, 53, 'udp')).toEqual([{ pid: 31, name: 'resolved', protocol: 'udp' }]);
  });

  it('returns nothing when no socket uses the port', () => {
    expect(parseSsOutput(header + '\n', 3000, 'tcp')).toEqual([]);
    expect(parseSsOutput('', 3000, 'tcp')).toEqual([]);
  });
});

describe('parseLinuxNetstatOutput', () => {
  const out = [
    'Active Internet connections (only servers)',
    'Proto Recv-Q Send-Q Local Address           Foreign Address         State       PID/Program name',
    'tcp        0      0 0.0.0.0:3000            0.0.0.0:*               LISTEN      1234/node',
    'tcp6       0      0 :::3000                 :::*                    LISTEN      1235/node server',
    'tcp        0      0 127.0.0.1:5432          0.0.0.0:*               LISTEN      -',
    'udp        0      0 0.0.0.0:3000            0.0.0.0:*                           2345/dnsmasq',
    'udp6       0      0 :::5432                 :::*                                -',
  ].join('\n');

  it('parses TCP listeners including IPv6 and program names with spaces', () => {
    expect(parseLinuxNetstatOutput(out, 3000, 'tcp')).toEqual([
      { pid: 1234, name: 'node', protocol: 'tcp' },
      { pid: 1235, name: 'node server', protocol: 'tcp' },
    ]);
  });

  it('parses UDP rows, which have no State column', () => {
    expect(parseLinuxNetstatOutput(out, 3000, 'udp')).toEqual([
      { pid: 2345, name: 'dnsmasq', protocol: 'udp' },
    ]);
  });

  it('reports sockets without a visible PID as hidden', () => {
    expect(parseLinuxNetstatOutput(out, 5432, 'tcp')).toEqual([{ protocol: 'tcp' }]);
    expect(parseLinuxNetstatOutput(out, 5432, 'udp')).toEqual([{ protocol: 'udp' }]);
  });
});

describe('parseBsdNetstatOutput', () => {
  const tcp = [
    'Active Internet connections (including servers)',
    'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)',
    'tcp46      0      0  *.3000                 *.*                    LISTEN',
    'tcp4       0      0  127.0.0.1.3000         127.0.0.1.50000        ESTABLISHED',
    'tcp4       0      0  127.0.0.1.50000        127.0.0.1.3000         ESTABLISHED',
  ].join('\n');

  it('counts only LISTEN sockets on the local port for TCP', () => {
    expect(parseBsdNetstatOutput(tcp, 3000, 'tcp')).toEqual([{ protocol: 'tcp' }]);
    expect(parseBsdNetstatOutput(tcp, 50000, 'tcp')).toEqual([]);
  });

  it('counts bound UDP sockets', () => {
    const udp = 'Proto Recv-Q Send-Q  Local Address  Foreign Address\nudp4  0 0  *.5353  *.*\n';
    expect(parseBsdNetstatOutput(udp, 5353, 'udp')).toEqual([{ protocol: 'udp' }]);
    expect(parseBsdNetstatOutput(udp, 5353, 'tcp')).toEqual([]);
  });
});

describe('parseWindowsNetstatOutput', () => {
  const out = [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       1234',
    '  TCP    [::]:3000              [::]:0                 LISTENING       1234',
    '  TCP    127.0.0.1:3000         127.0.0.1:50000        ESTABLISHED     1234',
    '  TCP    127.0.0.1:50000        127.0.0.1:3000         ESTABLISHED     5678',
    '  TCP    0.0.0.0:8080           0.0.0.0:0              ABHÖREN         4321',
    '  TCP    127.0.0.1:9000         127.0.0.1:9001         TIME_WAIT       0',
    '  UDP    0.0.0.0:3000           *:*                                    2222',
    '  UDP    [::1]:3000             *:*                                    2223',
  ].join('\r\n');

  it('returns TCP listeners (IPv4 + IPv6) but not connected clients', () => {
    expect(parseWindowsNetstatOutput(out, 3000, 'tcp')).toEqual([
      { pid: 1234, protocol: 'tcp' },
      { pid: 1234, protocol: 'tcp' },
    ]);
  });

  it('recognises listeners on localized Windows (state text is not English)', () => {
    expect(parseWindowsNetstatOutput(out, 8080, 'tcp')).toEqual([{ pid: 4321, protocol: 'tcp' }]);
  });

  it('parses UDP rows, which have no State column', () => {
    expect(parseWindowsNetstatOutput(out, 3000, 'udp')).toEqual([
      { pid: 2222, protocol: 'udp' },
      { pid: 2223, protocol: 'udp' },
    ]);
  });

  it('combines both protocols', () => {
    expect(parseWindowsNetstatOutput(out, 3000, 'both')).toHaveLength(4);
  });

  it('ignores TIME_WAIT rows and unrelated ports', () => {
    expect(parseWindowsNetstatOutput(out, 9000, 'both')).toEqual([]);
    expect(parseWindowsNetstatOutput(out, 50000, 'both')).toEqual([]);
  });
});

describe('CSV / tasklist helpers', () => {
  it('parses quoted CSV fields with commas and escaped quotes', () => {
    expect(parseCsvLine('"node.exe","1234","Console","1","45,123 K"')).toEqual([
      'node.exe',
      '1234',
      'Console',
      '1',
      '45,123 K',
    ]);
    expect(parseCsvLine('"a ""quoted"" name","2"')).toEqual(['a "quoted" name', '2']);
  });

  it('finds the row for exactly the requested PID', () => {
    const out =
      '"node.exe","12345","Console","1","10 K"\r\n"node.exe","123","Console","1","10 K"\r\n';
    expect(findTasklistRow(out, 123)?.[1]).toBe('123');
    expect(findTasklistRow(out, 12)).toBeUndefined();
    expect(
      findTasklistRow('INFO: No tasks are running which match the specified criteria.', 1)
    ).toBe(undefined);
  });
});
