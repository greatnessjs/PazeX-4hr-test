// Shared SQLite file. Every call is asynchronous and takes a few milliseconds,
// standing in for a networked database used by several API workers.
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const config = require("./config.cjs");

let db;
function handle() {
  if (!db) {
    fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
    db = new DatabaseSync(config.dbFile);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  }
  return db;
}
const pause = () =>
  new Promise((resolve) => setTimeout(resolve, 2 + Math.random() * 12));

// One connection per worker process; statements from concurrent requests take turns on it.
let queue = Promise.resolve();
function exclusive(work) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

async function all(sql, ...params) {
  await pause();
  return exclusive(() =>
    handle()
      .prepare(sql)
      .all(...params),
  );
}
async function one(sql, ...params) {
  await pause();
  return exclusive(() =>
    handle()
      .prepare(sql)
      .get(...params),
  );
}
async function run(sql, ...params) {
  await pause();
  return exclusive(() =>
    handle()
      .prepare(sql)
      .run(...params),
  );
}

// Runs work(tx) inside BEGIN IMMEDIATE ... COMMIT. Inside the callback use the tx
// handle, not the module functions: the connection is held until the callback settles.
async function transaction(work) {
  await pause();
  return exclusive(async () => {
    const h = handle();
    const tx = {
      all: (sql, ...params) => h.prepare(sql).all(...params),
      one: (sql, ...params) => h.prepare(sql).get(...params),
      run: (sql, ...params) => h.prepare(sql).run(...params),
    };
    h.exec("BEGIN IMMEDIATE");
    try {
      const result = await work(tx);
      h.exec("COMMIT");
      return result;
    } catch (error) {
      h.exec("ROLLBACK");
      throw error;
    }
  });
}

const schema = `
CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT NOT NULL, name TEXT NOT NULL, token TEXT UNIQUE NOT NULL);
CREATE TABLE drivers (id TEXT PRIMARY KEY, x REAL NOT NULL, y REAL NOT NULL, online INTEGER NOT NULL,
  state TEXT NOT NULL, last_seen INTEGER NOT NULL);
CREATE TABLE vehicles (id TEXT PRIMARY KEY, driver_id TEXT NOT NULL, plate TEXT NOT NULL, category TEXT NOT NULL);
CREATE TABLE bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, rider_id TEXT NOT NULL, driver_id TEXT,
  category TEXT NOT NULL, status TEXT NOT NULL, pickup_x REAL NOT NULL, pickup_y REAL NOT NULL,
  declined TEXT NOT NULL DEFAULT '[]', fare REAL, paid INTEGER NOT NULL DEFAULT 0,
  offer_expires_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
-- One row per provider reference. state: pending (outcome unknown / in flight), succeeded, failed (definitive),
-- refund_due (a second success for an already-paid booking), refunded.
CREATE TABLE payment_intents (reference TEXT PRIMARY KEY, booking_id INTEGER NOT NULL,
  amount_minor INTEGER NOT NULL, fare_minor INTEGER NOT NULL, tip_minor INTEGER NOT NULL,
  card TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK (amount_minor = fare_minor + tip_minor AND fare_minor > 0 AND tip_minor >= 0));
CREATE UNIQUE INDEX one_pending_intent ON payment_intents (booking_id) WHERE state = 'pending';
CREATE UNIQUE INDEX one_successful_intent ON payment_intents (booking_id) WHERE state = 'succeeded';
CREATE TABLE tips (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL UNIQUE,
  amount_minor INTEGER NOT NULL, reference TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL, kind TEXT NOT NULL,
  amount_minor INTEGER NOT NULL, reference TEXT, created_at INTEGER NOT NULL);
-- One rider charge and one driver earning per booking, whichever worker or webhook settles it.
CREATE UNIQUE INDEX one_settlement_entry_per_booking ON ledger (booking_id, kind)
  WHERE kind IN ('rider_charge', 'driver_earning');
CREATE TABLE notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, event TEXT NOT NULL,
  payload TEXT NOT NULL, created_at INTEGER NOT NULL);
`;

function reset() {
  for (const suffix of ["", "-wal", "-shm"])
    fs.rmSync(config.dbFile + suffix, { force: true });
  db = undefined;
  const h = handle();
  h.exec(schema);
  const now = Date.now();
  const users = [
    ["r1", "rider", "Amara", "rider-amara"],
    ["r2", "rider", "Bayo", "rider-bayo"],
    ["r3", "rider", "Chidi", "rider-chidi"],
    ["r4", "rider", "Dami", "rider-dami"],
    ["d1", "driver", "Efe", "driver-efe"],
    ["d2", "driver", "Funmi", "driver-funmi"],
    ["d3", "driver", "Gbenga", "driver-gbenga"],
    ["d4", "driver", "Halima", "driver-halima"],
    ["d5", "driver", "Ike", "driver-ike"],
    ["d6", "driver", "Jide", "driver-jide"],
    ["d7", "driver", "Kemi", "driver-kemi"],
    ["d8", "driver", "Lola", "driver-lola"],
  ];
  const insertUser = h.prepare("INSERT INTO users VALUES (?, ?, ?, ?)");
  for (const u of users) insertUser.run(...u);
  // Zone A is around (0, 0); the market in zone B is around (10, 10).
  const drivers = [
    ["d1", 0.4, 0.2],
    ["d2", 0.9, -0.3],
    ["d3", 10.05, 10.02],
    ["d4", 10.4, 9.8],
    ["d5", 9.7, 10.5],
    ["d6", 10.9, 10.6],
    ["d7", 9.2, 9.6],
    ["d8", -0.8, 0.6],
  ];
  const insertDriver = h.prepare(
    "INSERT INTO drivers VALUES (?, ?, ?, 1, 'available', ?)",
  );
  for (const [id, x, y] of drivers) insertDriver.run(id, x, y, now);
  const vehicles = [
    ["v1", "d1", "KJA-101", "standard"],
    ["v2", "d2", "KJA-102", "standard"],
    ["v4", "d4", "LND-204", "standard"],
    ["v5", "d5", "LND-205", "standard"],
    ["v6", "d6", "LND-206", "comfort"],
    ["v7", "d7", "EPE-307", "standard"],
    ["v8", "d8", "EPE-308", "standard"],
  ];
  const insertVehicle = h.prepare("INSERT INTO vehicles VALUES (?, ?, ?, ?)");
  for (const v of vehicles) insertVehicle.run(...v);
}

module.exports = { all, one, run, transaction, reset };
