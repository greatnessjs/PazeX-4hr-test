const db = require('./db.cjs');
const { notify } = require('./notify.cjs');
const money = require('./money.cjs');

const SEARCH_RADIUS_KM = 5;
const MAX_CANDIDATES = 5;
const CLOSED = ['completed', 'cancelled_by_rider', 'cancelled_by_driver', 'expired', 'no_drivers'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function booking(id) {
  const row = await db.one('SELECT * FROM bookings WHERE id = ?', Number(id));
  if (!row) throw new HttpError(404, 'unknown booking');
  return { ...row, declined: JSON.parse(row.declined) };
}

function view(row) {
  const { declined, ...rest } = row;
  return rest;
}

async function candidates(row) {
  const drivers = await db.all("SELECT * FROM drivers WHERE online = 1 AND state = 'available'");
  return drivers
    .filter((d) => !row.declined.includes(d.id))
    .map((d) => ({ ...d, distance: Math.hypot(d.x - row.pickup_x, d.y - row.pickup_y) }))
    .filter((d) => d.distance <= SEARCH_RADIUS_KM)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, MAX_CANDIDATES);
}

async function offer(row) {
  for (const driver of await candidates(row)) {
    const vehicle = await db.one('SELECT * FROM vehicles WHERE driver_id = ?', driver.id);
    if (vehicle.category !== row.category) continue;
    await db.run("UPDATE drivers SET state = 'offered' WHERE id = ?", driver.id);
    await db.run("UPDATE bookings SET driver_id = ?, status = 'offered', updated_at = ? WHERE id = ?",
      driver.id, Date.now(), row.id);
    await notify(driver.id, 'tripOffer', { bookingId: row.id, pickup: { x: row.pickup_x, y: row.pickup_y } });
    return driver.id;
  }
  return null;
}

async function request(user, body) {
  if (user.role !== 'rider') throw new HttpError(403, 'riders only');
  const category = body.category || 'standard';
  if (!(category in { standard: 1, comfort: 1 })) throw new HttpError(400, 'unknown category');
  const { x, y } = body.pickup || {};
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new HttpError(400, 'pickup {x, y} required');
  const now = Date.now();
  const result = await db.run(
    "INSERT INTO bookings (rider_id, category, status, pickup_x, pickup_y, created_at, updated_at) VALUES (?, ?, 'requested', ?, ?, ?, ?)",
    user.id, category, x, y, now, now);
  const row = await booking(result.lastInsertRowid);
  try {
    const driverId = await offer(row);
    if (!driverId) await noDrivers(row);
  } catch (error) {
    console.error(`[dispatch] booking ${row.id}: ${error.message}`);
    await noDrivers(row);
  }
  return view(await booking(row.id));
}

async function noDrivers(row) {
  await db.run("UPDATE bookings SET status = 'no_drivers', updated_at = ? WHERE id = ?", Date.now(), row.id);
  await notify(row.rider_id, 'noDrivers', { bookingId: row.id });
}

async function accept(user, id) {
  const row = await booking(id);
  if (row.status !== 'offered' || row.driver_id !== user.id) throw new HttpError(409, 'offer no longer available');
  const vehicle = await db.one('SELECT * FROM vehicles WHERE driver_id = ?', user.id);
  await db.run("UPDATE bookings SET status = 'accepted', updated_at = ? WHERE id = ?", Date.now(), row.id);
  await db.run("UPDATE drivers SET state = 'on_trip' WHERE id = ?", user.id);
  const payload = { bookingId: row.id, driverId: user.id, plate: vehicle.plate };
  await notify(row.rider_id, 'tripAccepted', payload);
  await notify(user.id, 'tripAccepted', payload);
  return view(await booking(row.id));
}

async function decline(user, id) {
  const row = await booking(id);
  if (row.status !== 'offered' || row.driver_id !== user.id) throw new HttpError(409, 'offer no longer available');
  row.declined.push(user.id);
  await db.run("UPDATE bookings SET declined = ?, driver_id = NULL, status = 'requested', updated_at = ? WHERE id = ?",
    JSON.stringify(row.declined), Date.now(), row.id);
  await db.run("UPDATE drivers SET state = 'available' WHERE id = ?", user.id);
  try {
    if (!(await offer(row))) await noDrivers(row);
  } catch (error) {
    console.error(`[dispatch] booking ${row.id}: ${error.message}`);
    await noDrivers(row);
  }
  return { declined: true };
}

async function cancel(user, id) {
  const row = await booking(id);
  if (user.id !== row.rider_id && user.id !== row.driver_id) throw new HttpError(403, 'not a participant');
  if (CLOSED.includes(row.status)) throw new HttpError(409, `booking is ${row.status}`);
  if (row.status === 'started' && user.role === 'rider') throw new HttpError(409, 'trip already started');
  const status = user.role === 'rider' ? 'cancelled_by_rider' : 'cancelled_by_driver';
  await db.run('UPDATE bookings SET status = ?, updated_at = ? WHERE id = ?', status, Date.now(), row.id);
  if (row.driver_id) await db.run("UPDATE drivers SET state = 'available' WHERE id = ?", row.driver_id);
  const payload = { bookingId: row.id, status };
  await notify(row.rider_id, 'tripCancelled', payload);
  await notify(row.driver_id, 'tripCancelled', payload);
  return view(await booking(row.id));
}

async function start(user, id) {
  const row = await booking(id);
  if (row.driver_id !== user.id) throw new HttpError(403, 'not the assigned driver');
  if (row.status !== 'accepted') throw new HttpError(409, `booking is ${row.status}`);
  await db.run("UPDATE bookings SET status = 'started', updated_at = ? WHERE id = ?", Date.now(), row.id);
  await notify(row.rider_id, 'tripStarted', { bookingId: row.id });
  await notify(user.id, 'tripStarted', { bookingId: row.id });
  return view(await booking(row.id));
}

async function complete(user, id, body) {
  const row = await booking(id);
  if (row.driver_id !== user.id) throw new HttpError(403, 'not the assigned driver');
  if (row.status !== 'started') throw new HttpError(409, `booking is ${row.status}`);
  const km = Number(body.km);
  const toll = Number(body.toll || 0);
  if (!(km > 0) || !(toll >= 0)) throw new HttpError(400, 'km and toll required');
  const fare = money.fare(row.category, km, toll);
  await db.run("UPDATE bookings SET status = 'completed', fare = ?, updated_at = ? WHERE id = ?", fare, Date.now(), row.id);
  await db.run("UPDATE drivers SET state = 'available' WHERE id = ?", user.id);
  await notify(row.rider_id, 'tripCompleted', { bookingId: row.id, fare });
  await notify(user.id, 'tripCompleted', { bookingId: row.id, fare });
  return view(await booking(row.id));
}

async function heartbeat(user, body) {
  if (user.role !== 'driver') throw new HttpError(403, 'drivers only');
  const fields = [Date.now()];
  let sql = 'UPDATE drivers SET last_seen = ?';
  if (Number.isFinite(body.x) && Number.isFinite(body.y)) { sql += ', x = ?, y = ?'; fields.push(body.x, body.y); }
  if (typeof body.online === 'boolean') { sql += ', online = ?'; fields.push(body.online ? 1 : 0); }
  await db.run(`${sql} WHERE id = ?`, ...fields, user.id);
  return db.one('SELECT * FROM drivers WHERE id = ?', user.id);
}

module.exports = { HttpError, booking, view, request, accept, decline, cancel, start, complete, heartbeat };
