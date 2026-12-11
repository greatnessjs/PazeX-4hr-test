// API entry point. Runs WORKERS processes behind one port, as in production.
const cluster = require('node:cluster');
const config = require('./config.cjs');

if (cluster.isPrimary) {
  if (process.env.RESET_DB !== '0') require('./db.cjs').reset();
  for (let i = 0; i < config.workers; i++) cluster.fork({ WORKER_INDEX: String(i) });
  cluster.on('exit', (worker, code) => {
    console.error(`[api] worker ${worker.process.pid} exited with ${code}`);
    process.exit(1);
  });
} else {
  require('./app.cjs').listen();
}
