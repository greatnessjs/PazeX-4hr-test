// Local stand-in for the card payment provider. Not part of the system under
// test: do not change it. Behaviour depends on the card token:
//   tok_ok        succeeds
//   tok_declined  declined by the issuer
//   tok_slow      succeeds, but the response is slow
//   tok_flaky     the first request for a reference fails with 503 and charges nothing
const http = require('node:http');
const crypto = require('node:crypto');
const config = require('./config.cjs');

const charges = new Map();
const attempts = new Map();
const refunds = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function deliver(charge, delayMs) {
  setTimeout(async () => {
    const raw = JSON.stringify({ type: 'charge.succeeded', data: { reference: charge.reference, amount_minor: charge.amount_minor } });
    const signature = crypto.createHmac('sha256', config.webhookSecret).update(raw).digest('hex');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`http://127.0.0.1:${config.apiPort}/webhooks/provider`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': signature }, body: raw,
        });
        if (res.ok) return;
      } catch {}
      await sleep(500);
    }
  }, delayMs);
}

async function createCharge(body) {
  const { reference, amount_minor: amount, card, metadata } = body;
  if (!reference || !card) return [400, { code: 'invalid_request', message: 'reference and card required' }];
  if (charges.has(reference)) return [200, charges.get(reference)];
  if (!Number.isInteger(amount) || amount <= 0) {
    return [400, { code: 'invalid_amount', message: 'amount_minor must be a positive integer' }];
  }
  const tries = (attempts.get(reference) || 0) + 1;
  attempts.set(reference, tries);
  if (card === 'tok_flaky' && tries === 1) return [503, { code: 'unavailable', message: 'try again' }];
  if (card === 'tok_declined') {
    const charge = { reference, amount_minor: amount, status: 'failed', failure: 'card_declined', metadata, at: Date.now() };
    charges.set(reference, charge);
    return [402, { code: 'card_declined', message: 'declined by issuer' }];
  }
  const charge = { reference, amount_minor: amount, status: 'succeeded', metadata, at: Date.now() };
  charges.set(reference, charge);
  if (card === 'tok_slow') {
    deliver(charge, config.slowWebhookMs);
    await sleep(config.providerTimeoutMs + 1500);
  } else {
    deliver(charge, Math.random() * 20);
  }
  return [200, charge];
}

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const url = new URL(req.url, 'http://local');
  let result = [404, { code: 'not_found' }];
  try {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.method === 'GET' && url.pathname === '/health') result = [200, { ok: true }];
    else if (req.method === 'POST' && url.pathname === '/charges') result = await createCharge(body);
    else if (req.method === 'GET' && url.pathname.startsWith('/charges/')) {
      const charge = charges.get(decodeURIComponent(url.pathname.slice(9)));
      result = charge ? [200, charge] : [404, { code: 'not_found' }];
    } else if (req.method === 'GET' && url.pathname === '/charges') {
      const booking = url.searchParams.get('booking');
      result = [200, [...charges.values()].filter((c) => !booking || String(c.metadata?.bookingId) === booking)];
    } else if (req.method === 'POST' && url.pathname === '/refunds') {
      const charge = charges.get(body.reference);
      if (!charge || charge.status !== 'succeeded') result = [409, { code: 'not_refundable' }];
      else { charge.status = 'refunded'; refunds.push({ reference: body.reference, at: Date.now() }); result = [200, charge]; }
    }
  } catch (error) {
    result = [400, { code: 'invalid_request', message: error.message }];
  }
  res.writeHead(result[0], { 'content-type': 'application/json' });
  res.end(JSON.stringify(result[1]));
}).listen(config.providerPort, '127.0.0.1');
