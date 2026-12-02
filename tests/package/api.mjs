// ESM + CJS smoke test of the installed library against a real listener.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import * as esm from '@oxog/port-terminator';

const require = createRequire(import.meta.url);
const cjs = require('@oxog/port-terminator');
const pkg = require('@oxog/port-terminator/package.json');

for (const mod of [esm, cjs]) {
  assert.equal(mod.VERSION, pkg.version);
  assert.equal(typeof mod.killPort, 'function');
  assert.equal(typeof mod.PortTerminator, 'function');
  assert.throws(() => mod.validatePort('3000; touch /tmp/pwned'), mod.InvalidPortError);
}

const server = spawn(
  process.execPath,
  [
    '-e',
    "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))",
  ],
  { stdio: ['ignore', 'pipe', 'inherit'] }
);
try {
  const port = await new Promise((resolve) =>
    server.stdout.once('data', (d) => resolve(Number(String(d).trim())))
  );
  const exited = new Promise((resolve) => server.once('exit', resolve));

  assert.deepEqual(
    (await cjs.getProcessesOnPort(port)).map((p) => p.pid),
    [server.pid]
  );
  assert.equal(await esm.isPortAvailable(port), false);
  assert.equal(await esm.killPort(port, { silent: true }), true);
  await exited;
  assert.equal(await cjs.isPortAvailable(port), true);
} finally {
  if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
}

console.log('API smoke test ok');
