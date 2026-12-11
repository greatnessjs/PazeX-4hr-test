// Regressions for failure modes the supplied trip runner does not exercise. Each test starts the
// real provider and API workers (no mocks) on free loopback ports with a fresh temporary database.
// WORKERS=2 or WORKERS=4 selects the worker count (default 4).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { tokens } = require('../scripts/client.cjs');

const root = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SECRET = 'local-exercise-secret';

async function freePorts(n) {
  const servers = Array.from({ length: n }, () => net.createServer());
  await Promise.all(servers.map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
  const ports = servers.map((s) => s.address().port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

async function service(overrides = {}) {
  const [apiPort, providerPort] = await freePorts(2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-regression-'));
  const env = {
    ...process.env, API_PORT: String(apiPort), PROVIDER_PORT: String(providerPort),
    WORKERS: process.env.WORKERS || '4', OFFER_TTL_MS: '1000', PENDING_TTL_MS: '600', PROVIDER_TIMEOUT_MS: '350',
    SLOW_WEBHOOK_MS: '3500', WEBHOOK_SECRET: SECRET, DB_FILE: path.join(dir, 'trip.db'), ...overrides,
  };
  delete env.RESET_DB;
  const children = ['src/provider.cjs', 'src/server.cjs'].map((file) =>
    spawn(process.execPath, ['--no-warnings', path.join(root, file)], { cwd: root, env, stdio: 'ignore' }));
  const call = async (port, route, data, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', connection: 'close', ...headers },
      body: data === undefined ? undefined : (typeof data === 'string' ? data : JSON.stringify(data)),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const h = {
    api: (user, route, data) => call(apiPort, route, data, { authorization: `Bearer ${tokens[user]}` }),
    snapshot: async () => (await call(apiPort, '/support/snapshot', undefined, { 'x-support': 'local-exercise' })).body,
    charges: async (id) => (await call(providerPort, `/charges?booking=${id}`)).body,
    events: async (user, id) => (await h.api(user, '/me/notifications')).body
      .filter((n) => n.payload.bookingId === id).map((n) => n.event),
    webhook: async (event) => {
      const raw = JSON.stringify(event);
      const signature = crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
      return call(apiPort, '/webhooks/provider', raw, { 'x-signature': signature });
    },
    unsignedWebhook: (event) =>
      call(apiPort, '/webhooks/provider', JSON.stringify(event), { 'x-signature': '0'.repeat(64) }),
    async completed(user = 'r1') {
      const b = (await h.api(user, '/bookings', { pickup: { x: 0, y: 0 } })).body;
      assert.equal(b.status, 'offered');
      assert.equal((await h.api(b.driver_id, `/bookings/${b.id}/accept`, {})).status, 200);
      assert.equal((await h.api(b.driver_id, `/bookings/${b.id}/start`, {})).status, 200);
      const done = await h.api(b.driver_id, `/bookings/${b.id}/complete`, { km: 5, toll: 0 });
      assert.equal(done.body.status, 'completed');
      return { id: b.id, driver: b.driver_id, user, fareMinor: Math.round(done.body.fare * 100) };
    },
    async until(check, ms = 8000) {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await check()) return true; await sleep(50); }
      return false;
    },
    async stop() {
      await Promise.all(children.map((c) => new Promise((r) => { c.once('exit', r); c.kill('SIGTERM'); })));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  const seen = new Set();
  const ready = await h.until(async () => {
    try {
      seen.add((await call(apiPort, '/health')).body.worker);
      return seen.size === Number(env.WORKERS) && (await call(providerPort, '/health')).status === 200;
    } catch { return false; }
  }, 10000);
  assert.ok(ready, 'service did not start');
  return h;
}

test('a driver never holds two offers when riders request at the same moment', async () => {
  const h = await service({ OFFER_TTL_MS: '5000' });
  try {
    const created = await Promise.all(['r1', 'r2', 'r3', 'r4'].map((r) => h.api(r, '/bookings', { pickup: { x: 0, y: 0 } })));
    const offered = created.map((c) => c.body).filter((b) => b.status === 'offered');
    const drivers = offered.map((b) => b.driver_id);
    assert.equal(new Set(drivers).size, drivers.length, `a driver got two offers: ${drivers}`);
    // Depot zone has three standard drivers (d1, d2, d8): the fourth rider gets exactly one noDrivers.
    assert.equal(offered.length, 3);
    const rest = created.map((c) => c.body).find((b) => b.status !== 'offered');
    assert.equal(rest.status, 'no_drivers');
    const s = await h.snapshot();
    for (const d of drivers) assert.equal(s.drivers.find((x) => x.id === d).state, 'offered');
  } finally { await h.stop(); }
});

test('a late accept cannot revive an expired offer', async () => {
  const h = await service();
  try {
    const b = (await h.api('r1', '/bookings', { pickup: { x: 0, y: 0 } })).body;
    await sleep(1100);
    const accept = await h.api(b.driver_id, `/bookings/${b.id}/accept`, {});
    assert.equal(accept.status, 409);
    assert.equal((await h.api('r1', `/bookings/${b.id}`)).body.status, 'expired');
    assert.deepEqual((await h.events('r1', b.id)).filter((e) => e !== 'tripOffer'), ['noDrivers']);
    assert.deepEqual(await h.events(b.driver_id, b.id), ['tripOffer', 'offerWithdrawn']);
    assert.equal((await h.snapshot()).drivers.find((d) => d.id === b.driver_id).state, 'available');
  } finally { await h.stop(); }
});

test('concurrent pay requests create one reference and one charge', async () => {
  const h = await service();
  try {
    const trip = await h.completed('r1');
    const results = await Promise.all(Array.from({ length: 4 }, () =>
      h.api('r1', `/bookings/${trip.id}/pay`, { card: 'tok_ok', tip: 1 })));
    for (const r of results) assert.equal(r.status, 200);
    assert.ok(await h.until(async () => (await h.api('r1', `/bookings/${trip.id}`)).body.paid === 1));
    await sleep(300);
    const charges = (await h.charges(trip.id)).filter((c) => c.status === 'succeeded');
    assert.equal(charges.length, 1);
    assert.equal(charges[0].amount_minor, trip.fareMinor + 100);
    const s = await h.snapshot();
    assert.equal(s.payment_intents.filter((i) => i.booking_id === trip.id).length, 1);
    assert.equal(s.ledger.filter((l) => l.booking_id === trip.id && l.kind === 'driver_earning').length, 1);
  } finally { await h.stop(); }
});

test('replayed and tampered webhooks add no money', async () => {
  const h = await service();
  try {
    const trip = await h.completed('r2');
    const paid = await h.api('r2', `/bookings/${trip.id}/pay`, { card: 'tok_ok', tip: 2 });
    assert.equal(paid.body.status, 'succeeded');
    const amount = trip.fareMinor + 200;
    const reference = paid.body.reference;
    // Replays of the genuine event, concurrently, after settlement.
    await Promise.all(Array.from({ length: 3 }, () =>
      h.webhook({ type: 'charge.succeeded', data: { reference, amount_minor: amount } })));
    // Wrong amount and unknown reference.
    await h.webhook({ type: 'charge.succeeded', data: { reference, amount_minor: amount + 1 } });
    await h.webhook({ type: 'charge.succeeded', data: { reference: 'pay_forged', amount_minor: amount } });
    // Bad signature is rejected outright.
    assert.equal((await h.unsignedWebhook({ type: 'charge.succeeded', data: { reference, amount_minor: amount } })).status, 401);
    const s = await h.snapshot();
    const entries = s.ledger.filter((l) => l.booking_id === trip.id);
    assert.deepEqual(entries.map((l) => l.kind).sort(), ['driver_earning', 'rider_charge']);
    assert.deepEqual(s.tips.filter((t) => t.booking_id === trip.id).map((t) => t.amount_minor), [200]);
    assert.equal((await h.events('r2', trip.id)).filter((e) => e === 'paymentReceived').length, 1);
  } finally { await h.stop(); }
});

test('a provider 503 leaves the payment unknown, then recovery settles it once', async () => {
  const h = await service();
  try {
    const trip = await h.completed('r3');
    const first = await h.api('r3', `/bookings/${trip.id}/pay`, { card: 'tok_flaky' });
    assert.equal(first.status, 200);
    assert.equal(first.body.status, 'pending');
    // A retry with a different card must not create a second chargeable reference.
    await h.api('r3', `/bookings/${trip.id}/pay`, { card: 'tok_ok' });
    assert.ok(await h.until(async () => (await h.api('r3', `/bookings/${trip.id}`)).body.paid === 1), 'not recovered');
    await sleep(300);
    const s = await h.snapshot();
    assert.equal(s.payment_intents.filter((i) => i.booking_id === trip.id).length, 1);
    assert.equal((await h.charges(trip.id)).filter((c) => c.status === 'succeeded').length, 1);
  } finally { await h.stop(); }
});
