const http = require('node:http');
const db = require('./db.cjs');
const config = require('./config.cjs');
const dispatch = require('./dispatch.cjs');
const payments = require('./payments.cjs');
const jobs = require('./jobs.cjs');
const { inbox } = require('./notify.cjs');
const { HttpError } = dispatch;

async function identify(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const user = token && await db.one('SELECT id, role, name FROM users WHERE token = ?', token);
  if (!user) throw new HttpError(401, 'unknown token');
  return user;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const routes = [
  ['GET', /^\/health$/, async () => ({ ok: true, worker: process.env.WORKER_INDEX })],
  ['POST', /^\/bookings$/, async (req, body) => dispatch.request(await identify(req), body)],
  ['GET', /^\/bookings\/(\d+)$/, async (req, body, id) => {
    const user = await identify(req);
    let row = await dispatch.booking(id);
    if (user.id !== row.rider_id && user.id !== row.driver_id) throw new HttpError(403, 'not a participant');
    // Never report a lapsed offer as live, even if no expiry job has run since its deadline.
    if (row.status === 'offered' && row.offer_expires_at <= Date.now()) {
      await dispatch.expireIfLapsed(id);
      row = await dispatch.booking(id);
    }
    return dispatch.view(row);
  }],
  ['POST', /^\/bookings\/(\d+)\/accept$/, async (req, body, id) => dispatch.accept(await identify(req), id)],
  ['POST', /^\/bookings\/(\d+)\/decline$/, async (req, body, id) => dispatch.decline(await identify(req), id)],
  ['POST', /^\/bookings\/(\d+)\/cancel$/, async (req, body, id) => dispatch.cancel(await identify(req), id)],
  ['POST', /^\/bookings\/(\d+)\/start$/, async (req, body, id) => dispatch.start(await identify(req), id)],
  ['POST', /^\/bookings\/(\d+)\/complete$/, async (req, body, id) => dispatch.complete(await identify(req), id, body)],
  ['POST', /^\/bookings\/(\d+)\/pay$/, async (req, body, id) => payments.pay(await identify(req), id, body)],
  ['POST', /^\/drivers\/heartbeat$/, async (req, body) => dispatch.heartbeat(await identify(req), body)],
  ['GET', /^\/me\/notifications$/, async (req) => {
    const user = await identify(req);
    return inbox(user.id, new URL(req.url, 'http://local').searchParams.get('after') || 0);
  }],
  // Support tooling: read-only snapshot of every table.
  ['GET', /^\/support\/snapshot$/, async (req) => {
    if (req.headers['x-support'] !== 'local-exercise') throw new HttpError(403, 'support only');
    const tables = ['drivers', 'bookings', 'payment_intents', 'tips', 'ledger', 'notifications'];
    const out = {};
    for (const table of tables) out[table] = await db.all(`SELECT * FROM ${table} ORDER BY rowid`);
    return out;
  }],
];

async function handle(req, res) {
  const url = new URL(req.url, 'http://local');
  const raw = await readBody(req);
  try {
    if (req.method === 'POST' && url.pathname === '/webhooks/provider') {
      return send(res, 200, await payments.webhook(raw, req.headers['x-signature']));
    }
    for (const [method, pattern, handler] of routes) {
      const match = url.pathname.match(pattern);
      if (match && req.method === method) {
        const body = raw ? JSON.parse(raw) : {};
        return send(res, 200, await handler(req, body, ...match.slice(1)));
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (error) {
    if (!error.status) console.error(`[worker ${process.env.WORKER_INDEX}] ${req.method} ${url.pathname}:`, error.message);
    send(res, error.status || 500, { error: error.status ? error.message : 'internal error' });
  }
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function listen() {
  jobs.schedule();
  http.createServer(handle).listen(config.apiPort, '127.0.0.1');
}

module.exports = { listen };
