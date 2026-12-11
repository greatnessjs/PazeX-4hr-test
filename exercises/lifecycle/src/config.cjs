const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const file = path.join(root, '.env');
const values = {};
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (match) values[match[1]] = match[2];
  }
}
const read = (key, fallback) => process.env[key] ?? values[key] ?? fallback;
module.exports = {
  root,
  dbFile: read('DB_FILE', path.join(root, 'results', 'lifecycle.db')),
  apiPort: Number(read('API_PORT', 4610)),
  providerPort: Number(read('PROVIDER_PORT', 4611)),
  workers: Number(read('WORKERS', 2)),
  offerTtlMs: Number(read('OFFER_TTL_MS', 8000)),
  pendingTtlMs: Number(read('PENDING_TTL_MS', 10000)),
  providerTimeoutMs: Number(read('PROVIDER_TIMEOUT_MS', 2000)),
  slowWebhookMs: Number(read('SLOW_WEBHOOK_MS', 12000)),
  webhookSecret: read('WEBHOOK_SECRET', 'local-exercise-secret'),
};
