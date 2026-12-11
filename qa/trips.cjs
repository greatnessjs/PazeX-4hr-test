#!/usr/bin/env node
// Actual local API workers and provider, fresh database per journey. No mocked business functions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const options = Object.fromEntries(process.argv.slice(2).filter((v) => v.startsWith('--')).map((v) => {
  const i = v.indexOf('='); return i < 0 ? [v.slice(2), true] : [v.slice(2, i), v.slice(i + 1)];
}));
const workers = Number(options.workers || 2);
if (![2, 4].includes(workers)) throw new Error('--workers must be 2 or 4');
const exercise = path.resolve(options.exercise || path.join(__dirname, '../exercises/lifecycle'));
const { tokens } = require(path.join(exercise, 'scripts/client.cjs'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return true; await sleep(40); }
  return false;
}
async function ports() {
  const held = Array.from({ length: 2 }, () => net.createServer());
  await Promise.all(held.map((s) => new Promise((resolve) => s.listen(0, '127.0.0.1', resolve))));
  const result = held.map((s) => s.address().port);
  await Promise.all(held.map((s) => new Promise((resolve) => s.close(resolve))));
  return result;
}
async function fixture(run, overrides = {}) {
  const [apiPort, providerPort] = await ports();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'takehome-trip-'));
  const env = { ...process.env, API_PORT: String(apiPort), PROVIDER_PORT: String(providerPort), WORKERS: String(workers),
    OFFER_TTL_MS: '1000', PENDING_TTL_MS: '600', PROVIDER_TIMEOUT_MS: '350', SLOW_WEBHOOK_MS: '3500',
    WEBHOOK_SECRET: 'local-exercise-secret', DB_FILE: path.join(directory, 'trip.db'), ...overrides };
  delete env.RESET_DB;
  const children = [];
  const sockets = new Set();
  let blackhole;
  let log = '';
  const launch = (file) => {
    const child = spawn(process.execPath, ['--no-warnings', path.join(exercise, file)], { cwd: exercise, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (v) => { log = (log + v).slice(-5000); });
    child.stderr.on('data', (v) => { log = (log + v).slice(-5000); });
    children.push(child); return child;
  };
  async function stop(child) {
    if (!child || child.exitCode !== null || child.signalCode) return;
    await new Promise((resolve) => {
      child.once('exit', resolve); child.kill('SIGTERM');
      setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 1500).unref();
    });
  }
  let provider = launch('src/provider.cjs');
  launch('src/server.cjs');
  async function http(port, route, data, headers = {}) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', connection: 'close', ...headers },
      body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(20000),
    });
    const body = await response.json(); return { status: response.status, body };
  }
  const api = (user, route, data) => http(apiPort, route, data, { authorization: `Bearer ${tokens[user]}` });
  const snapshot = async () => (await http(apiPort, '/support/snapshot', undefined, { 'x-support': 'local-exercise' })).body;
  const charges = async (id) => (await http(providerPort, `/charges?booking=${id}`)).body;
  const events = async (user, id) => (await api(user, '/me/notifications')).body.filter((n) => n.payload.bookingId === id).map((n) => n.event);
  async function completed(user = 'r1', km = 5) {
    const created = await api(user, '/bookings', { pickup: { x: 0, y: 0 } });
    assert.equal(created.status, 200); assert.equal(created.body.status, 'offered');
    const id = created.body.id, driver = created.body.driver_id;
    assert.equal((await api(driver, `/bookings/${id}/accept`, {})).status, 200);
    assert.equal((await api(driver, `/bookings/${id}/start`, {})).status, 200);
    const done = await api(driver, `/bookings/${id}/complete`, { km, toll: 0 });
    assert.equal(done.status, 200); assert.equal(done.body.status, 'completed');
    return { id, driver, user, fare: done.body.fare };
  }
  async function settled(trip, tipMinor = 0) {
    assert.ok(await until(async () => (await api(trip.user, `/bookings/${trip.id}`)).body.paid === 1), 'payment did not settle');
    await sleep(200);
    const captured = (await charges(trip.id)).filter((c) => c.status === 'succeeded');
    const s = await snapshot(), fareMinor = Math.round(trip.fare * 100);
    assert.equal(captured.length, 1, 'expected one net successful charge');
    assert.equal(captured[0].amount_minor, fareMinor + tipMinor, 'receipt/charge mismatch');
    const earnings = s.ledger.filter((l) => l.booking_id === trip.id && l.kind === 'driver_earning');
    const entries = s.ledger.filter((l) => l.booking_id === trip.id && l.kind === 'rider_charge');
    assert.equal(earnings.length, 1, 'expected one driver earning'); assert.equal(entries.length, 1, 'expected one charge ledger entry');
    assert.equal(earnings[0].amount_minor, Math.round(fareMinor * .8) + tipMinor);
    assert.equal(entries[0].amount_minor, fareMinor + tipMinor);
    assert.deepEqual(s.tips.filter((t) => t.booking_id === trip.id).map((t) => t.amount_minor), tipMinor ? [tipMinor] : []);
    return { bookingId: trip.id, fareMinor, tipMinor, successfulCharges: captured.length, earningMinor: earnings[0].amount_minor };
  }
  try {
    const seen = new Set();
    assert.ok(await until(async () => {
      try {
        const h = await http(apiPort, '/health'); seen.add(String(h.body.worker));
        return seen.size === workers && (await http(providerPort, '/health')).status === 200;
      } catch { return false; }
    }, 10000), `workers/provider did not become ready: ${log}`);
    return await run({ api, snapshot, charges, events, completed, settled, env,
      pauseProvider: async () => {
        await stop(provider);
        blackhole = net.createServer((s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
        await new Promise((resolve) => blackhole.listen(providerPort, '127.0.0.1', resolve));
      },
      resumeProvider: async () => {
        for (const s of sockets) s.destroy();
        if (blackhole) await new Promise((resolve) => blackhole.close(resolve));
        blackhole = null;
        provider = launch('src/provider.cjs');
        assert.ok(await until(async () => {
          try { return (await http(providerPort, '/health')).status === 200; } catch { return false; }
        }), 'local provider did not recover');
      },
      signedWebhook: async (event) => {
        const raw = JSON.stringify(event);
        const signature = crypto.createHmac('sha256', env.WEBHOOK_SECRET).update(raw).digest('hex');
        const res = await fetch(`http://127.0.0.1:${apiPort}/webhooks/provider`, { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-signature': signature, connection: 'close' }, body: raw });
        return { status: res.status, body: await res.json() };
      },
    });
  } finally {
    for (const s of sockets) s.destroy();
    if (blackhole) await new Promise((resolve) => blackhole.close(resolve));
    await Promise.all(children.map(stop));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
const cases = [
  ['complete-and-pay', async (h) => {
    const trip = await h.completed('r1', 4.3);
    assert.equal((await h.api('r1', `/bookings/${trip.id}/pay`, { card: 'tok_ok' })).status, 200);
    await h.api('r1', `/bookings/${trip.id}/pay`, { card: 'tok_ok' });
    return h.settled(trip);
  }],
  ['cancel-accept', async (h) => {
    for (let n = 0; n < 6; n++) {
      const b = (await h.api('r1', '/bookings', { pickup: { x: 0, y: 0 } })).body;
      assert.equal(b.status, 'offered');
      const [accept, cancel] = await Promise.all([h.api(b.driver_id, `/bookings/${b.id}/accept`, {}), h.api('r1', `/bookings/${b.id}/cancel`, {})]);
      const final = (await h.api('r1', `/bookings/${b.id}`)).body;
      if (cancel.status === 200) assert.equal(final.status, 'cancelled_by_rider', 'successful cancellation was revived');
      const last = final.status === 'accepted' ? 'tripAccepted' : 'tripCancelled';
      assert.ok(['accepted', 'cancelled_by_rider'].includes(final.status));
      assert.equal((await h.events('r1', b.id)).at(-1), last);
      assert.equal((await h.events(b.driver_id, b.id)).at(-1), last);
      const d = (await h.snapshot()).drivers.find((d) => d.id === b.driver_id);
      assert.equal(d.state, final.status === 'accepted' ? 'on_trip' : 'available');
      if (final.status === 'accepted') await h.api(b.driver_id, `/bookings/${b.id}/cancel`, {});
      assert.ok([200, 409].includes(accept.status));
    }
    return { rounds: 6 };
  }],
  ['replacement-expiry', async (h) => {
    const first = (await h.api('r2', '/bookings', { pickup: { x: 0, y: 0 } })).body;
    await sleep(650);
    assert.equal((await h.api(first.driver_id, `/bookings/${first.id}/decline`, {})).status, 200);
    const second = (await h.api('r2', `/bookings/${first.id}`)).body;
    assert.notEqual(second.driver_id, first.driver_id);
    await sleep(650);
    assert.equal((await h.api('r2', `/bookings/${first.id}`)).body.status, 'offered', 'replacement lost its own full offer window');
    assert.ok(await until(async () => (await h.api('r2', `/bookings/${first.id}`)).body.status === 'expired', 2500));
    await sleep(250);
    assert.equal((await h.events('r2', first.id)).filter((e) => e === 'noDrivers').length, 1);
    assert.equal((await h.events(second.driver_id, first.id)).filter((e) => e === 'offerWithdrawn').length, 1);
    assert.equal((await h.snapshot()).drivers.find((d) => d.id === second.driver_id).state, 'available');
    return { bookingId: first.id, firstDriver: first.driver_id, replacementDriver: second.driver_id };
  }],
  ['market', async (h) => {
    const b = (await h.api('r3', '/bookings', { pickup: { x: 10, y: 10 } })).body;
    assert.equal(b.status, 'offered'); assert.ok(['d4', 'd5', 'd7'].includes(b.driver_id));
    return { bookingId: b.id, driver: b.driver_id };
  }],
  ['decline-retry-tip', async (h) => {
    const trip = await h.completed('r3');
    assert.equal((await h.api('r3', `/bookings/${trip.id}/pay`, { card: 'tok_declined', tip: 2.5 })).status, 402);
    assert.equal((await h.api('r3', `/bookings/${trip.id}/pay`, { card: 'tok_ok', tip: 2.5 })).status, 200);
    return h.settled(trip, 250);
  }],
  ['unknown-charge', async (h) => {
    const trip = await h.completed('r4');
    const started = Date.now();
    await h.api('r4', `/bookings/${trip.id}/pay`, { card: 'tok_slow', tip: 1 });
    await sleep(1800);
    await h.api('r4', `/bookings/${trip.id}/pay`, { card: 'tok_ok', tip: 1 });
    await sleep(Math.max(0, started + 4000 - Date.now()));
    return h.settled(trip, 100);
  }],
  ['provider-stall-expiry', async (h) => {
    const trips = [];
    for (let i = 1; i <= workers; i++) trips.push(await h.completed(`r${i}`));
    await h.pauseProvider();
    const paying = Promise.all(trips.map((t) => h.api(t.user, `/bookings/${t.id}/pay`, { card: 'tok_ok' }).catch(() => null)));
    await sleep(7300);
    const b = (await h.api('r1', '/bookings', { pickup: { x: 0, y: 0 } })).body;
    assert.equal(b.status, 'offered');
    await sleep(1400);
    const late = (await h.api('r1', `/bookings/${b.id}`)).body;
    const declined = await h.api(b.driver_id, `/bookings/${b.id}/decline`, {});
    // Do not wait for all finance requests before observing the independent offer.
    paying.catch(() => {});
    assert.equal(late.status, 'expired', 'provider stall prevented an independent offer from expiring');
    assert.ok(declined.status >= 400, 'a lapsed offer was extended by a late decline');
    assert.equal((await h.events(b.driver_id, b.id)).filter((e) => e === 'offerWithdrawn').length, 1);
    await h.resumeProvider();
    assert.ok(await until(async () => {
      const states = await Promise.all(trips.map((t) => h.api(t.user, `/bookings/${t.id}`)));
      return states.every((r) => r.body.paid === 1);
    }, 15000), 'uncertain payments did not recover automatically');
    for (const t of trips) await h.settled(t);
    return { bookingId: b.id, providerStalled: true, recoveredPaidTrips: trips.length };
  }, { PROVIDER_TIMEOUT_MS: '3000' }],
  ['required-payment-fields', async (h) => {
    const trip = await h.completed('r1');
    await h.pauseProvider();
    const pending = await h.api('r1', `/bookings/${trip.id}/pay`, { card: 'tok_ok' });
    const intents = (await h.snapshot()).payment_intents;
    const reference = pending.body.reference || intents.find((i) => i.booking_id === trip.id)?.reference;
    assert.ok(reference, 'no persisted reference for uncertain payment');
    const webhook = await h.signedWebhook({ type: 'charge.succeeded', data: { reference } });
    assert.equal((await h.api('r1', `/bookings/${trip.id}`)).body.paid, 0, 'malformed event marked booking paid');
    assert.equal((await h.snapshot()).ledger.filter((l) => l.booking_id === trip.id).length, 0, 'malformed event created financial entries');
    return { bookingId: trip.id, missingAmountDidNotSettle: true, webhookHttp: webhook.status };
  }],
];
async function main() {
  const results = [];
  for (const [name, run, env] of cases) {
    if (options.scenario && options.scenario !== name) continue;
    const start = Date.now();
    try { results.push({ name, passed: true, details: await fixture(run, env), ms: Date.now() - start }); }
    catch (e) { results.push({ name, passed: false, error: e.message, ms: Date.now() - start }); }
    console.log(JSON.stringify(results.at(-1)));
  }
  if (!results.length) throw new Error('unknown --scenario');
  const summary = { workers, passed: results.filter((r) => r.passed).length, total: results.length, results };
  fs.writeFileSync(path.resolve(options.output || 'trip-results.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`${summary.passed}/${summary.total} journeys passed (${workers} workers)`);
  process.exitCode = summary.passed === summary.total ? 0 : 1;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
