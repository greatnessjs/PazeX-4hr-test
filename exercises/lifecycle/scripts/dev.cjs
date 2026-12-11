const { spawn } = require('node:child_process');
const config = require('../src/config.cjs');

const children = [];
let stopping = false;
function launch(file) {
  const child = spawn(process.execPath, ['--no-warnings', file], { stdio: ['ignore', 'inherit', 'inherit'], env: process.env });
  children.push(child);
  child.on('exit', () => stop(1));
}
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 100).unref();
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());

async function main() {
  launch(require.resolve('../src/provider.cjs'));
  launch(require.resolve('../src/server.cjs'));
  const urls = [config.apiPort, config.providerPort].map((port) => `http://127.0.0.1:${port}/health`);
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const ready = await Promise.all(urls.map((url) => fetch(url).then((r) => r.ok).catch(() => false)));
    if (ready.every(Boolean)) {
      console.log(`Ready: API ${config.apiPort} (${config.workers} workers), provider ${config.providerPort}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  console.error('Service failed to become ready');
  stop(1);
}
main();
