const db = require("./db.cjs");
const { expireInTx } = require("./dispatch.cjs");
const payments = require("./payments.cjs");

// Every worker runs these jobs. Each one is safe to run concurrently and repeatedly:
// offer expiry is a conditional transition and payment recovery re-submits idempotent references.

async function expireOffers() {
  const now = Date.now();
  const lapsed = await db.all(
    "SELECT id FROM bookings WHERE status = 'offered' AND offer_expires_at <= ?",
    now,
  );
  for (const { id } of lapsed) {
    await db.transaction((tx) => {
      const row = tx.one("SELECT * FROM bookings WHERE id = ?", id);
      if (row) expireInTx(tx, { ...row, declined: JSON.parse(row.declined) }, Date.now());
    });
  }
}

// Runs a job on its own timer and never overlaps itself, so a slow job (for example payment
// recovery waiting on a stalled provider) cannot delay another job such as offer expiry.
function every(ms, name, job) {
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await job();
    } catch (error) {
      console.error(`[jobs] ${name}: ${error.message}`);
    } finally {
      running = false;
    }
  }, ms);
}

function schedule() {
  return [
    every(200, "expire offers", expireOffers),
    every(300, "recover payments", payments.recoverPending),
    every(1000, "refund extra charges", payments.refundExtra),
  ];
}

module.exports = { schedule, expireOffers };
