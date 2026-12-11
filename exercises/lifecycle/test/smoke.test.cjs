// Small smoke suite. Starts its own service on separate ports. Not an acceptance suite.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

process.env.API_PORT = '4620';
process.env.PROVIDER_PORT = '4621';
process.env.DB_FILE = path.join(__dirname, '..', 'results', 'smoke.db');
const { api, sleep } = require('../scripts/client.cjs');

let service;
test.before(async () => {
  service = spawn(process.execPath, ['--no-warnings', path.join(__dirname, '..', 'scripts', 'dev.cjs')], { stdio: 'ignore', env: process.env });
  for (let i = 0; i < 100; i++) {
    const ok = await fetch('http://127.0.0.1:4620/health').then((r) => r.ok).catch(() => false);
    if (ok) return;
    await sleep(100);
  }
  throw new Error('service did not start');
});
test.after(() => service.kill('SIGTERM'));

test('a rider is matched, carried and charged once', async () => {
  const created = await api.request('r1', { x: 0, y: 0 });
  assert.equal(created.status, 200);
  assert.equal(created.body.status, 'offered');
  const { id, driver_id: driver } = created.body;
  assert.equal((await api.accept(driver, id)).body.status, 'accepted');
  assert.equal((await api.start(driver, id)).body.status, 'started');
  const done = await api.complete(driver, id, 5);
  assert.equal(done.body.fare, 1117);
  const paid = await api.pay('r1', id, 'tok_ok');
  assert.equal(paid.status, 200);
  assert.equal(paid.body.status, 'succeeded');
  const charges = await api.providerCharges(id);
  assert.equal(charges.filter((c) => c.status === 'succeeded').length, 1);
});

test('a stranger cannot read a booking', async () => {
  const created = await api.request('r2', { x: 0, y: 0 });
  assert.equal((await api.get('r3', created.body.id)).status, 403);
});
