// Smoke test for the installed `port-terminator` / `pt` bins (runs inside the
// scratch project created by scripts/check-package.mjs).
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const pkg = require('@oxog/port-terminator/package.json');
const pkgDir = join(require.resolve('@oxog/port-terminator/package.json'), '..');

function bin(name) {
  if (process.platform === 'win32') {
    return { command: process.execPath, prefix: [join(pkgDir, pkg.bin[name])] };
  }
  const shim = join(process.cwd(), 'node_modules', '.bin', name);
  assert.ok(existsSync(shim), `${name} bin was not installed`);
  return { command: shim, prefix: [] };
}

function run(name, args) {
  const { command, prefix } = bin(name);
  return spawnSync(command, [...prefix, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
}

(async () => {
  const version = run('port-terminator', ['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), `@oxog/port-terminator v${pkg.version}`);

  const help = run('pt', ['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /USAGE:/);
  assert.match(help.stdout, /--graceful-timeout/);

  // Invalid input is rejected with exit code 1 and never reaches a shell.
  const dir = mkdtempSync(join(tmpdir(), 'pt-smoke-'));
  const marker = join(dir, 'pwned');
  for (const args of [[`3000; touch ${marker}`], ['$(touch ' + marker + ')'], ['70000'], ['3000', '--forse']]) {
    const result = run('pt', args);
    assert.equal(result.status, 1, `pt ${args.join(' ')} should fail`);
    assert.match(result.stderr, /Invalid port|Unknown option/);
  }
  assert.equal(existsSync(marker), false, 'shell payload was executed');
  rmSync(dir, { recursive: true, force: true });

  // End to end: a real listener on an ephemeral port is found and terminated.
  const server = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM',()=>{});const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))"],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  try {
    const port = await new Promise((resolve) => server.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
    const exited = new Promise((resolve) => server.once('exit', resolve));

    const dry = run('pt', [String(port), '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.deepEqual(JSON.parse(dry.stdout).data.ports[0].processes.map((p) => p.pid), [server.pid]);

    const kill = run('port-terminator', [String(port), '--json', '--graceful-timeout', '300']);
    assert.equal(kill.status, 0, kill.stderr);
    const report = JSON.parse(kill.stdout);
    assert.equal(report.success, true);
    assert.deepEqual(report.data.results[0].processes.map((p) => p.pid), [server.pid]);
    await exited;

    // The port is free now. --dry-run: another process may grab a freed ephemeral
    // port at any time, and this test must never terminate a process it did not start.
    const again = run('pt', [String(port), '--dry-run', '--json']);
    assert.equal(again.status, 0, again.stderr);
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
  }

  console.log('CLI smoke test ok');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
