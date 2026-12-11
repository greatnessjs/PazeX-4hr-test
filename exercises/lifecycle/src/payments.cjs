const crypto = require('node:crypto');
const db = require('./db.cjs');
const config = require('./config.cjs');
const money = require('./money.cjs');
const { notify } = require('./notify.cjs');
const { HttpError, booking } = require('./dispatch.cjs');

const providerUrl = () => `http://127.0.0.1:${config.providerPort}`;

async function charge(reference, amountMinor, card, bookingId) {
  const response = await fetch(`${providerUrl()}/charges`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reference, amount_minor: amountMinor, card, metadata: { bookingId } }),
    signal: AbortSignal.timeout(config.providerTimeoutMs),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.message || `provider responded ${response.status}`);
    error.status = response.status;
    error.code = body.code;
    throw error;
  }
  return body;
}

async function pay(user, id, body) {
  const row = await booking(id);
  if (row.rider_id !== user.id) throw new HttpError(403, 'not your booking');
  if (row.status !== 'completed') throw new HttpError(409, 'trip not completed');
  if (row.paid) return { paid: true };
  const pending = await db.one("SELECT * FROM payment_intents WHERE booking_id = ? AND state = 'pending'", row.id);
  if (pending) throw new HttpError(409, 'payment already in progress');

  const tipMinor = Math.max(0, Math.round(Number(body.tip || 0) * 100));
  const amountMinor = money.toMinor(row.fare) + tipMinor;
  const reference = `pay_${row.id}_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  await db.run("INSERT INTO payment_intents VALUES (?, ?, ?, ?, 'pending', ?, ?)", reference, row.id, amountMinor, body.card, now, now);
  if (tipMinor) {
    await db.run('INSERT INTO tips (booking_id, amount_minor, created_at) VALUES (?, ?, ?)', row.id, tipMinor, now);
  }

  try {
    const result = await charge(reference, amountMinor, body.card, row.id);
    if (result.status === 'succeeded') await settle(reference);
    return { reference, status: result.status };
  } catch (error) {
    console.error(`[payments] ${reference}: ${error.message}`);
    throw new HttpError(502, 'payment could not be completed, please try again');
  }
}

async function settle(reference) {
  const intent = await db.one('SELECT * FROM payment_intents WHERE reference = ?', reference);
  const row = await booking(intent.booking_id);
  await db.run("UPDATE payment_intents SET state = 'succeeded', updated_at = ? WHERE reference = ?", Date.now(), reference);
  await db.run('UPDATE bookings SET paid = 1, updated_at = ? WHERE id = ?', Date.now(), row.id);
  const tips = await db.all('SELECT * FROM tips WHERE booking_id = ?', row.id);
  const tipTotal = tips.reduce((sum, tip) => sum + tip.amount_minor, 0);
  const fareMinor = Math.round(intent.amount_minor) - tipTotal;
  await db.run("INSERT INTO ledger (booking_id, kind, amount_minor, reference, created_at) VALUES (?, 'driver_earning', ?, ?, ?)",
    row.id, money.driverShare(fareMinor) + tipTotal, reference, Date.now());
  await notify(row.rider_id, 'paymentReceived', { bookingId: row.id, reference });
  await notify(row.driver_id, 'paymentReceived', { bookingId: row.id, reference });
}

function verify(raw, signature) {
  const expected = crypto.createHmac('sha256', config.webhookSecret).update(raw).digest('hex');
  const given = Buffer.from(String(signature || ''), 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

async function webhook(raw, signature) {
  if (!verify(raw, signature)) throw new HttpError(401, 'bad signature');
  const event = JSON.parse(raw);
  if (event.type !== 'charge.succeeded') return { ignored: true };
  const intent = await db.one('SELECT * FROM payment_intents WHERE reference = ?', event.data.reference);
  if (!intent || intent.state !== 'pending') return { ignored: true };
  await settle(intent.reference);
  return { settled: true };
}

module.exports = { pay, webhook };
