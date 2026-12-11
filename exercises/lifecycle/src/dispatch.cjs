const db = require("./db.cjs");
const config = require("./config.cjs");
const { notifyTx } = require("./notify.cjs");
const money = require("./money.cjs");

const SEARCH_RADIUS_KM = 5;
const CLOSED = [
  "completed",
  "cancelled_by_rider",
  "cancelled_by_driver",
  "expired",
  "no_drivers",
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parse(row) {
  return { ...row, declined: JSON.parse(row.declined) };
}

async function booking(id) {
  const row = await db.one("SELECT * FROM bookings WHERE id = ?", Number(id));
  if (!row) throw new HttpError(404, "unknown booking");
  return parse(row);
}

function view(row) {
  const { declined, ...rest } = row;
  return rest;
}

// Every state transition below runs inside one BEGIN IMMEDIATE transaction: it re-reads the
// booking, checks the transition is still valid, writes booking + driver state and inserts the
// participants' notifications. Workers therefore serialize on the database write lock, and a
// command that lost a race sees the winner's committed state instead of overwriting it.
async function transition(id, work) {
  const outcome = await db.transaction((tx) => {
    const row = tx.one("SELECT * FROM bookings WHERE id = ?", Number(id));
    if (!row) return { error: new HttpError(404, "unknown booking") };
    return work(tx, parse(row), Date.now());
  });
  if (outcome.error) throw outcome.error;
  return outcome.result;
}

function reload(tx, id) {
  return view(parse(tx.one("SELECT * FROM bookings WHERE id = ?", id)));
}

// An offer whose deadline has passed is ended here, in the caller's transaction. Used by the
// expiry job and by any command that arrives after the deadline, so a late accept/decline can
// never revive or extend a lapsed offer even if the job has not run yet.
function expireInTx(tx, row, now) {
  if (row.status !== "offered" || !(row.offer_expires_at <= now)) return false;
  tx.run(
    "UPDATE bookings SET status = 'expired', offer_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'offered'",
    now,
    row.id,
  );
  if (row.driver_id) {
    tx.run(
      "UPDATE drivers SET state = 'available' WHERE id = ? AND state = 'offered'",
      row.driver_id,
    );
    notifyTx(tx, row.driver_id, "offerWithdrawn", { bookingId: row.id });
  }
  notifyTx(tx, row.rider_id, "noDrivers", { bookingId: row.id });
  return true;
}

async function expireIfLapsed(id) {
  return db.transaction((tx) => {
    const row = tx.one("SELECT * FROM bookings WHERE id = ?", Number(id));
    return row ? expireInTx(tx, parse(row), Date.now()) : false;
  });
}

async function candidates(row) {
  const drivers = await db.all(
    "SELECT * FROM drivers WHERE online = 1 AND state = 'available'",
  );
  return drivers
    .filter((d) => !row.declined.includes(d.id))
    .filter((d) => Number.isFinite(d.x) && Number.isFinite(d.y))
    .map((d) => ({
      ...d,
      distance: Math.hypot(d.x - row.pickup_x, d.y - row.pickup_y),
    }))
    .filter((d) => d.distance <= SEARCH_RADIUS_KM)
    .sort((a, b) => a.distance - b.distance);
}

// Claims one driver for a booking that is still 'requested'. Returns 'offered', 'skip'
// (this driver is not usable) or 'stop' (the booking left 'requested', e.g. rider cancelled).
function claim(id, driverId) {
  return db.transaction((tx) => {
    const row = tx.one("SELECT * FROM bookings WHERE id = ?", id);
    if (!row || row.status !== "requested") return "stop";
    const driver = tx.one("SELECT * FROM drivers WHERE id = ?", driverId);
    if (!driver || driver.online !== 1 || driver.state !== "available") return "skip";
    // Drivers without usable vehicle data are skipped (not offered), not treated as an error:
    // the trip can still go to the next eligible driver, and the driver's state is untouched.
    const vehicle = tx.one("SELECT * FROM vehicles WHERE driver_id = ?", driverId);
    if (!vehicle || !vehicle.plate || vehicle.category !== row.category) return "skip";
    const now = Date.now();
    tx.run("UPDATE drivers SET state = 'offered' WHERE id = ? AND state = 'available'", driverId);
    tx.run(
      "UPDATE bookings SET driver_id = ?, status = 'offered', offer_expires_at = ?, updated_at = ? WHERE id = ? AND status = 'requested'",
      driverId,
      now + config.offerTtlMs,
      now,
      id,
    );
    notifyTx(tx, driverId, "tripOffer", {
      bookingId: id,
      pickup: { x: row.pickup_x, y: row.pickup_y },
    });
    return "offered";
  });
}

// Ends a booking that is still searching. Conditional, so it can run at most once.
function noDrivers(id) {
  return db.transaction((tx) => {
    const row = tx.one("SELECT * FROM bookings WHERE id = ?", id);
    if (!row || row.status !== "requested") return false;
    tx.run(
      "UPDATE bookings SET status = 'no_drivers', driver_id = NULL, offer_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'requested'",
      Date.now(),
      id,
    );
    notifyTx(tx, row.rider_id, "noDrivers", { bookingId: id });
    return true;
  });
}

async function match(id) {
  try {
    const row = await booking(id);
    if (row.status !== "requested") return;
    for (const driver of await candidates(row)) {
      try {
        const result = await claim(row.id, driver.id);
        if (result === "offered" || result === "stop") return;
      } catch (error) {
        // One driver's bad data must not abort matching for the others.
        console.error(`[dispatch] booking ${row.id}, driver ${driver.id}: ${error.message}`);
      }
    }
  } catch (error) {
    console.error(`[dispatch] booking ${id}: ${error.message}`);
  }
  await noDrivers(Number(id));
}

async function request(user, body) {
  if (user.role !== "rider") throw new HttpError(403, "riders only");
  const category = body.category || "standard";
  if (!(category in { standard: 1, comfort: 1 }))
    throw new HttpError(400, "unknown category");
  const { x, y } = body.pickup || {};
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new HttpError(400, "pickup {x, y} required");
  const now = Date.now();
  const result = await db.run(
    "INSERT INTO bookings (rider_id, category, status, pickup_x, pickup_y, created_at, updated_at) VALUES (?, ?, 'requested', ?, ?, ?, ?)",
    user.id,
    category,
    x,
    y,
    now,
    now,
  );
  const id = Number(result.lastInsertRowid);
  await match(id);
  return view(await booking(id));
}

async function accept(user, id) {
  return transition(id, (tx, row, now) => {
    if (row.status !== "offered" || row.driver_id !== user.id)
      return { error: new HttpError(409, "offer no longer available") };
    if (expireInTx(tx, row, now))
      return { result: null, error: new HttpError(409, "offer expired") };
    const vehicle = tx.one("SELECT * FROM vehicles WHERE driver_id = ?", user.id);
    tx.run(
      "UPDATE bookings SET status = 'accepted', offer_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'offered'",
      now,
      row.id,
    );
    tx.run("UPDATE drivers SET state = 'on_trip' WHERE id = ?", user.id);
    const payload = { bookingId: row.id, driverId: user.id, plate: vehicle?.plate ?? null };
    notifyTx(tx, row.rider_id, "tripAccepted", payload);
    notifyTx(tx, user.id, "tripAccepted", payload);
    return { result: reload(tx, row.id) };
  });
}

async function decline(user, id) {
  const bookingId = await transition(id, (tx, row, now) => {
    if (row.status !== "offered" || row.driver_id !== user.id)
      return { error: new HttpError(409, "offer no longer available") };
    if (expireInTx(tx, row, now))
      return { error: new HttpError(409, "offer expired") };
    row.declined.push(user.id);
    tx.run(
      "UPDATE bookings SET declined = ?, driver_id = NULL, status = 'requested', offer_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'offered'",
      JSON.stringify(row.declined),
      now,
      row.id,
    );
    tx.run("UPDATE drivers SET state = 'available' WHERE id = ? AND state = 'offered'", user.id);
    return { result: row.id };
  });
  // The next driver gets a fresh offer with its own full OFFER_TTL_MS window.
  await match(bookingId);
  return { declined: true };
}

async function cancel(user, id) {
  return transition(id, (tx, row, now) => {
    if (user.id !== row.rider_id && user.id !== row.driver_id)
      return { error: new HttpError(403, "not a participant") };
    if (expireInTx(tx, row, now))
      return { error: new HttpError(409, "booking is expired") };
    if (CLOSED.includes(row.status))
      return { error: new HttpError(409, `booking is ${row.status}`) };
    if (row.status === "started" && user.role === "rider")
      return { error: new HttpError(409, "trip already started") };
    const status = user.role === "rider" ? "cancelled_by_rider" : "cancelled_by_driver";
    tx.run(
      "UPDATE bookings SET status = ?, offer_expires_at = NULL, updated_at = ? WHERE id = ? AND status = ?",
      status,
      now,
      row.id,
      row.status,
    );
    if (row.driver_id)
      tx.run(
        "UPDATE drivers SET state = 'available' WHERE id = ? AND state IN ('offered', 'on_trip')",
        row.driver_id,
      );
    const payload = { bookingId: row.id, status };
    notifyTx(tx, row.rider_id, "tripCancelled", payload);
    notifyTx(tx, row.driver_id, "tripCancelled", payload);
    return { result: reload(tx, row.id) };
  });
}

async function start(user, id) {
  return transition(id, (tx, row, now) => {
    if (row.driver_id !== user.id)
      return { error: new HttpError(403, "not the assigned driver") };
    if (row.status !== "accepted")
      return { error: new HttpError(409, `booking is ${row.status}`) };
    tx.run(
      "UPDATE bookings SET status = 'started', updated_at = ? WHERE id = ? AND status = 'accepted'",
      now,
      row.id,
    );
    notifyTx(tx, row.rider_id, "tripStarted", { bookingId: row.id });
    notifyTx(tx, user.id, "tripStarted", { bookingId: row.id });
    return { result: reload(tx, row.id) };
  });
}

async function complete(user, id, body) {
  const km = Number(body.km);
  const toll = Number(body.toll || 0);
  if (!(km > 0) || !Number.isFinite(km) || !(toll >= 0) || !Number.isFinite(toll))
    throw new HttpError(400, "km and toll required");
  return transition(id, (tx, row, now) => {
    if (row.driver_id !== user.id)
      return { error: new HttpError(403, "not the assigned driver") };
    if (row.status !== "started")
      return { error: new HttpError(409, `booking is ${row.status}`) };
    const fare = money.fare(row.category, km, toll);
    tx.run(
      "UPDATE bookings SET status = 'completed', fare = ?, updated_at = ? WHERE id = ? AND status = 'started'",
      fare,
      now,
      row.id,
    );
    tx.run("UPDATE drivers SET state = 'available' WHERE id = ? AND state = 'on_trip'", user.id);
    notifyTx(tx, row.rider_id, "tripCompleted", { bookingId: row.id, fare });
    notifyTx(tx, user.id, "tripCompleted", { bookingId: row.id, fare });
    return { result: reload(tx, row.id) };
  });
}

async function heartbeat(user, body) {
  if (user.role !== "driver") throw new HttpError(403, "drivers only");
  const fields = [Date.now()];
  let sql = "UPDATE drivers SET last_seen = ?";
  if (Number.isFinite(body.x) && Number.isFinite(body.y)) {
    sql += ", x = ?, y = ?";
    fields.push(body.x, body.y);
  }
  if (typeof body.online === "boolean") {
    sql += ", online = ?";
    fields.push(body.online ? 1 : 0);
  }
  await db.run(`${sql} WHERE id = ?`, ...fields, user.id);
  return db.one("SELECT * FROM drivers WHERE id = ?", user.id);
}

module.exports = {
  HttpError,
  booking,
  view,
  request,
  accept,
  decline,
  cancel,
  start,
  complete,
  heartbeat,
  expireInTx,
  expireIfLapsed,
};
