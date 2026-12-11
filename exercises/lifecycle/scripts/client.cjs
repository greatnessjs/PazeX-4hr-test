// Minimal client used by the reproduction script and tests.
const config = require('../src/config.cjs');

const tokens = {
  r1: 'rider-amara', r2: 'rider-bayo', r3: 'rider-chidi', r4: 'rider-dami',
  d1: 'driver-efe', d2: 'driver-funmi', d3: 'driver-gbenga', d4: 'driver-halima',
  d5: 'driver-ike', d6: 'driver-jide', d7: 'driver-kemi', d8: 'driver-lola',
};

async function call(user, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${config.apiPort}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(user ? { authorization: `Bearer ${tokens[user]}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const api = {
  request: (rider, pickup, category) => call(rider, 'POST', '/bookings', { pickup, category }),
  get: (user, id) => call(user, 'GET', `/bookings/${id}`),
  accept: (driver, id) => call(driver, 'POST', `/bookings/${id}/accept`),
  decline: (driver, id) => call(driver, 'POST', `/bookings/${id}/decline`),
  cancel: (user, id) => call(user, 'POST', `/bookings/${id}/cancel`),
  start: (driver, id) => call(driver, 'POST', `/bookings/${id}/start`),
  complete: (driver, id, km, toll = 0) => call(driver, 'POST', `/bookings/${id}/complete`, { km, toll }),
  pay: (rider, id, card, tip) => call(rider, 'POST', `/bookings/${id}/pay`, { card, tip }),
  inbox: (user, after = 0) => call(user, 'GET', `/me/notifications?after=${after}`),
  snapshot: async () => (await fetch(`http://127.0.0.1:${config.apiPort}/support/snapshot`, { headers: { 'x-support': 'local-exercise' } })).json(),
  providerCharges: async (bookingId) => (await fetch(`http://127.0.0.1:${config.providerPort}/charges?booking=${bookingId}`)).json(),
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
module.exports = { api, call, sleep, tokens };
