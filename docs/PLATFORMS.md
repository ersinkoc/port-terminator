# Platform Support

`@oxog/port-terminator` supports Linux, macOS and Windows. On every platform it:

- runs system tools with an argument vector (`child_process.spawn`, never a shell), and only ever
  passes validated integers (ports, PIDs) as arguments;
- reports only processes **listening** on a TCP port or bound to a UDP port — clients that are
  connected to the port are never reported or terminated;
- never terminates PID 0/1, Windows' System process (PID 4), the current process or its parent;
- terminates with SIGTERM first, waits `gracefulTimeout` ms, then escalates to SIGKILL and checks
  that the process is really gone.

## Linux

### Finding listeners

The first available tool is used:

| Tool | Command (per protocol) | Notes |
| --- | --- | --- |
| `ss` (iproute2) | `ss -tlnp`, `ss -ulnp` | Installed on virtually every current distribution. Reports every PID sharing a socket. |
| `lsof` | `lsof -nP -iTCP:<port> -sTCP:LISTEN -FpcLn`, `lsof -nP -iUDP:<port> -FpcLn` | Machine-readable field output; only the local address is matched. |
| `netstat` (net-tools / BusyBox) | `netstat -tlnp`, `netstat -ulnp` | Legacy fallback. |

If none of them is installed, lookups throw a `PlatformError` ("No port lookup tool found")
instead of pretending the port is free. Minimal images (`node:*-slim`, Alpine) usually ship
BusyBox `netstat`; otherwise install `iproute2` or `lsof`.

Process details (user, command line) come from `ps -o user=,args= -p <pid>` when available.

### Permissions

Without root, `ss`/`netstat` show sockets of other users' processes but not their PIDs. Such a port
is reported as busy (`isPortAvailable()` returns `false`) and `terminate()` reports it as failed
with "in use by a process that is not visible to the current user". Run with `sudo` to see and
terminate those processes. Inside containers you only see processes in the container's PID
namespace.

### Terminating

Signals are sent with `process.kill(pid, 'SIGTERM' | 'SIGKILL')`. Existence is checked with
signal 0; zombies (exited but not yet reaped) count as gone, because they no longer hold sockets.

## macOS

- Listeners are found with `lsof` (part of macOS) using the same commands as on Linux.
- BSD `netstat -an -p tcp|udp` is used to detect sockets lsof cannot attribute (other users'
  processes when not root) and as a fallback when lsof is missing. netstat cannot report PIDs, so
  such ports are reported as busy but nothing is terminated.
- Termination works as on Linux (`process.kill`).

## Windows

- Listeners are found with `netstat -ano`. TCP listeners are recognised by their foreign port `0`
  (`0.0.0.0:0`, `[::]:0`), which works on localized Windows versions where the `LISTENING` state
  text is translated. UDP rows (which have no state column) are supported.
- Process name and user come from `tasklist /FI "PID eq <pid>" /FO CSV /NH /V`; the command line
  from `wmic`, falling back to PowerShell `Get-CimInstance Win32_Process` where WMIC has been
  removed (Windows 11 24H2 and later).
- Graceful termination uses `taskkill /PID <pid>`. Console applications (such as Node.js servers)
  usually cannot be closed this way; the library then escalates to `taskkill /F /PID <pid>`.
- Killing processes of other users or services requires an elevated prompt ("Access is denied"
  is reported as `PermissionError`).

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `No port lookup tool found` | Install `iproute2` (ss), `lsof` or `net-tools`. |
| Port reported as busy but no process listed | It belongs to another user; retry with `sudo` / an elevated prompt. |
| `PermissionError` | Same as above. |
| `ProcessKillError: ... process still running ... after SIGKILL` | The process is stuck in uninterruptible I/O (state `D`) or is protected by the OS. |
| `refusing to terminate the current process` | The calling process itself listens on the port; close the server instead. |
