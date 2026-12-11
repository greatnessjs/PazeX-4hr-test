const crypto = require("node:crypto");
const db = require("./db.cjs");
const config = require("./config.cjs");
const money = require("./money.cjs");
const { notifyTx } = require("./notify.cjs");
const { HttpError, booking } = require("./dispatch.cjs");

const providerUrl = () => `http://127.0.0.1:${config.providerPort}`;

// Outcome of one provider call, classified by what it proves:
//   succeeded  - a charge record that must still be checked against the intent before settling
//   failed     - definitive: 402 decline, 400 invalid request, or a stored 'failed' charge
//   unknown    - timeout, network error, 5xx or any other shape: money may or may not have moved
async function submit(intent) {
  let response;
  try {
    response = await fetch(`${providerUrl()}/charges`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        reference: intent.reference,
        amount_minor: intent.amount_minor,
        card: intent.card,
        metadata: { bookingId: intent.booking_id },
      }),
      signal: AbortSignal.timeout(config.providerTimeoutMs),
    });
  } catch (error) {
    return { outcome: "unknown", reason: error.name === "TimeoutError" ? "provider timeout" : error.message };
  }
  const body = await response.json().catch(() => null);
  if (response.status === 200 && body?.status === "succeeded") return { outcome: "succeeded", charge: body };
  if (response.status === 200 && body?.status === "failed")
    return { outcome: "failed", reason: body.failure || "declined" };
  if (response.status === 402) return { outcome: "failed", reason: body?.code || "card_declined" };
  if (response.status === 400) return { outcome: "failed", reason: body?.code || "invalid_request" };
  return { outcome: "unknown", reason: `provider responded ${response.status}` };
}

async function record(reference, outcome) {
  await db.run(
    "UPDATE payment_intents SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE reference = ?",
    outcome.reason || null,
    Date.now(),
    reference,
  );
}

async function markFailed(reference, reason) {
  await db.run(
    "UPDATE payment_intents SET state = 'failed', last_error = ?, updated_at = ? WHERE reference = ? AND state = 'pending'",
    reason,
    Date.now(),
    reference,
  );
}

// Submits (or re-submits: the provider treats a repeated reference idempotently) one intent
// and applies what the provider's answer proves. Never creates a new reference.
async function resolve(intent) {
  const result = await submit(intent);
  await record(intent.reference, result);
  if (result.outcome === "succeeded") {
    const settled = await settle(intent.reference, result.charge);
    return { status: settled ? "succeeded" : "unknown", reason: settled ? null : "charge did not match intent" };
  }
  if (result.outcome === "failed") {
    await markFailed(intent.reference, result.reason);
    return { status: "failed", reason: result.reason };
  }
  return { status: "unknown", reason: result.reason };
}

function newIntent(row, body) {
  const tip = Number(body.tip || 0);
  if (!Number.isFinite(tip) || tip < 0) throw new HttpError(400, "invalid tip");
  if (typeof body.card !== "string" || !body.card) throw new HttpError(400, "card required");
  const fareMinor = money.toMinor(row.fare);
  const tipMinor = money.toMinor(tip);
  if (!Number.isInteger(fareMinor) || fareMinor <= 0) throw new HttpError(409, "receipt fare missing");
  return {
    reference: `pay_${row.id}_${crypto.randomUUID()}`,
    booking_id: row.id,
    fare_minor: fareMinor,
    tip_minor: tipMinor,
    amount_minor: fareMinor + tipMinor,
    card: body.card,
  };
}

async function pay(user, id, body) {
  const row = await booking(id);
  if (row.rider_id !== user.id) throw new HttpError(403, "not your booking");
  if (row.status !== "completed") throw new HttpError(409, "trip not completed");
  if (row.paid) return { paid: true, status: "succeeded" };

  // Reuse an unresolved attempt instead of creating a second chargeable reference. A new
  // reference is only allowed once every earlier one is definitively failed.
  let candidate;
  let invalid;
  try {
    candidate = newIntent(row, body);
  } catch (error) {
    invalid = error;
  }
  const intent = await db.transaction((tx) => {
    const current = tx.one("SELECT paid FROM bookings WHERE id = ?", row.id);
    if (current.paid) return null;
    const pending = tx.one(
      "SELECT * FROM payment_intents WHERE booking_id = ? AND state = 'pending'",
      row.id,
    );
    if (pending) return pending;
    if (invalid) return { invalid };
    const now = Date.now();
    tx.run(
      `INSERT INTO payment_intents (reference, booking_id, amount_minor, fare_minor, tip_minor, card, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      candidate.reference,
      row.id,
      candidate.amount_minor,
      candidate.fare_minor,
      candidate.tip_minor,
      candidate.card,
      now,
      now,
    );
    return tx.one("SELECT * FROM payment_intents WHERE reference = ?", candidate.reference);
  });
  if (!intent) return { paid: true, status: "succeeded" };
  if (intent.invalid) throw intent.invalid;

  const outcome = await resolve(intent);
  if (outcome.status === "succeeded") return { reference: intent.reference, status: "succeeded" };
  if (outcome.status === "failed") {
    if (outcome.reason === "card_declined" || outcome.reason === "declined")
      throw new HttpError(402, "card declined");
    throw new HttpError(400, `payment rejected: ${outcome.reason}`);
  }
  // Unknown: the reference stays pending and is resolved by retries or the recovery job.
  // Repeating the request is safe; it re-submits this same reference.
  return {
    reference: intent.reference,
    status: "pending",
    message: "payment outcome not yet known; it will be confirmed automatically",
  };
}

// Grants value for one reference: only when the provider's success record matches the bound
// intent exactly. Booking, intent, ledger, tip and notifications commit together, once.
async function settle(reference, charge) {
  return db.transaction((tx) => {
    const intent = tx.one("SELECT * FROM payment_intents WHERE reference = ?", reference);
    if (!intent) return false;
    const proof =
      charge &&
      charge.reference === intent.reference &&
      Number.isInteger(charge.amount_minor) &&
      charge.amount_minor === intent.amount_minor &&
      (charge.status === undefined || charge.status === "succeeded");
    if (!proof) {
      tx.run(
        "UPDATE payment_intents SET last_error = ?, updated_at = ? WHERE reference = ?",
        "success data missing or inconsistent with intent",
        Date.now(),
        reference,
      );
      return false;
    }
    if (intent.state === "succeeded") return true; // duplicate or late delivery: nothing to add
    if (intent.state !== "pending" && intent.state !== "failed") return false;
    const row = tx.one("SELECT * FROM bookings WHERE id = ?", intent.booking_id);
    const now = Date.now();
    if (!row || row.paid || row.fare === null || money.toMinor(row.fare) !== intent.fare_minor) {
      // Money moved on a reference we cannot apply (e.g. booking already paid by another
      // reference): mark it for automatic refund instead of granting value twice.
      tx.run(
        "UPDATE payment_intents SET state = 'refund_due', last_error = ?, updated_at = ? WHERE reference = ?",
        row?.paid ? "booking already paid by another reference" : "receipt fare mismatch",
        now,
        reference,
      );
      return false;
    }
    tx.run(
      "UPDATE payment_intents SET state = 'succeeded', last_error = NULL, updated_at = ? WHERE reference = ?",
      now,
      reference,
    );
    tx.run("UPDATE bookings SET paid = 1, updated_at = ? WHERE id = ? AND paid = 0", now, row.id);
    const insert =
      "INSERT INTO ledger (booking_id, kind, amount_minor, reference, created_at) VALUES (?, ?, ?, ?, ?)";
    tx.run(insert, row.id, "rider_charge", intent.amount_minor, reference, now);
    tx.run(
      insert,
      row.id,
      "driver_earning",
      money.driverShare(intent.fare_minor) + intent.tip_minor,
      reference,
      now,
    );
    if (intent.tip_minor > 0)
      tx.run(
        "INSERT INTO tips (booking_id, amount_minor, reference, created_at) VALUES (?, ?, ?, ?)",
        row.id,
        intent.tip_minor,
        reference,
        now,
      );
    const payload = { bookingId: row.id, reference };
    notifyTx(tx, row.rider_id, "paymentReceived", payload);
    notifyTx(tx, row.driver_id, "paymentReceived", payload);
    return true;
  });
}

function verify(raw, signature) {
  const expected = crypto.createHmac("sha256", config.webhookSecret).update(raw).digest("hex");
  const given = Buffer.from(String(signature || ""), "utf8");
  const wanted = Buffer.from(expected, "utf8");
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

async function webhook(raw, signature) {
  if (!verify(raw, signature)) throw new HttpError(401, "bad signature");
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "invalid event");
  }
  if (event?.type !== "charge.succeeded") return { ignored: true };
  const data = event.data || {};
  // Required financial fields are mandatory: a signed event without them is not proof of payment.
  if (typeof data.reference !== "string" || !Number.isInteger(data.amount_minor))
    throw new HttpError(400, "reference and integer amount_minor required");
  const intent = await db.one("SELECT * FROM payment_intents WHERE reference = ?", data.reference);
  if (!intent) return { ignored: true };
  const settled = await settle(intent.reference, { reference: data.reference, amount_minor: data.amount_minor });
  return { settled };
}

// Recovery, run by every worker. Duplicate execution is safe: re-submitting the same reference
// is idempotent at the provider and settle() is conditional. Unknown outcomes therefore reach a
// definite state once the provider answers, without depending on webhook delivery.
const inFlight = new Set();
async function recoverPending() {
  const cutoff = Date.now() - config.pendingTtlMs;
  const pending = await db.all(
    "SELECT * FROM payment_intents WHERE state = 'pending' AND updated_at < ?",
    cutoff,
  );
  await Promise.all(
    pending
      .filter((intent) => !inFlight.has(intent.reference))
      .map(async (intent) => {
        inFlight.add(intent.reference);
        try {
          await resolve(intent);
        } catch (error) {
          console.error(`[payments] recover ${intent.reference}: ${error.message}`);
        } finally {
          inFlight.delete(intent.reference);
        }
      }),
  );
}

// A success on a reference that could not be applied is refunded automatically. If the refund
// cannot be confirmed the intent stays 'refund_due' (flagged for finance) and is retried.
async function refundExtra() {
  const due = await db.all("SELECT * FROM payment_intents WHERE state = 'refund_due'");
  for (const intent of due) {
    if (inFlight.has(intent.reference)) continue;
    inFlight.add(intent.reference);
    try {
      const response = await fetch(`${providerUrl()}/refunds`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reference: intent.reference }),
        signal: AbortSignal.timeout(config.providerTimeoutMs),
      });
      const check = await fetch(`${providerUrl()}/charges/${encodeURIComponent(intent.reference)}`, {
        signal: AbortSignal.timeout(config.providerTimeoutMs),
      });
      const charge = check.ok ? await check.json() : null;
      if (charge?.status === "refunded") {
        await db.transaction((tx) => {
          const changed = tx.run(
            "UPDATE payment_intents SET state = 'refunded', updated_at = ? WHERE reference = ? AND state = 'refund_due'",
            Date.now(),
            intent.reference,
          );
          if (changed.changes)
            tx.run(
              "INSERT INTO ledger (booking_id, kind, amount_minor, reference, created_at) VALUES (?, 'refund', ?, ?, ?)",
              intent.booking_id,
              -intent.amount_minor,
              intent.reference,
              Date.now(),
            );
        });
      } else {
        await record(intent.reference, { reason: `refund unconfirmed (HTTP ${response.status})` });
      }
    } catch (error) {
      await record(intent.reference, { reason: `refund unconfirmed: ${error.message}` });
    } finally {
      inFlight.delete(intent.reference);
    }
  }
}

module.exports = { pay, webhook, recoverPending, refundExtra };
