const db = require('./db.cjs');
const config = require('./config.cjs');
const { notify } = require('./notify.cjs');

async function expireOffers() {
  const cutoff = Date.now() - config.offerTtlMs;
  const stale = await db.all("SELECT * FROM bookings WHERE status = 'offered' AND created_at < ?", cutoff);
  for (const row of stale) {
    await db.run("UPDATE bookings SET status = 'expired', updated_at = ? WHERE id = ?", Date.now(), row.id);
    if (row.driver_id) await db.run("UPDATE drivers SET state = 'available' WHERE id = ?", row.driver_id);
    await notify(row.rider_id, 'noDrivers', { bookingId: row.id });
  }
}

async function expireIntents() {
  const cutoff = Date.now() - config.pendingTtlMs;
  await db.run("UPDATE payment_intents SET state = 'expired', updated_at = ? WHERE state = 'pending' AND created_at < ?",
    Date.now(), cutoff);
}

function schedule() {
  const tick = async () => {
    try {
      await expireOffers();
      await expireIntents();
    } catch (error) {
      console.error('[jobs]', error.message);
    }
  };
  return setInterval(tick, 1000);
}

module.exports = { schedule, expireOffers, expireIntents };
