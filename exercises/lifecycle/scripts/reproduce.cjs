// Prints observations for the reported tickets. It does not assert anything.
// Restart the service (npm start) before each scenario.
//   npm run reproduce -- cancel-accept | rematch | market | pay
const { api, sleep } = require('./client.cjs');

const scenarios = {
  async 'cancel-accept'() {
    for (let i = 1; i <= 6; i++) {
      const created = await api.request('r1', { x: 0, y: 0 });
      const id = created.body.id;
      const driver = created.body.driver_id;
      if (!driver) { console.log(`#${i} booking ${id}: ${created.body.status}, stopping`); break; }
      const [accept, cancel] = await Promise.all([api.accept(driver, id), api.cancel('r1', id)]);
      await sleep(100);
      const final = (await api.get('r1', id)).body;
      const events = (await api.inbox('r1')).body.filter((n) => n.payload.bookingId === id).map((n) => n.event);
      const state = (await api.snapshot()).drivers.find((d) => d.id === driver).state;
      console.log(`#${i} booking ${id} -> ${driver}: accept ${accept.status}, cancel ${cancel.status}; ` +
        `final ${final.status}; rider saw [${events.join(', ')}]; driver state ${state}`);
      if (final.status === 'accepted') await api.cancel(driver, id);
    }
  },

  async rematch() {
    const created = await api.request('r2', { x: 0, y: 0 });
    const id = created.body.id;
    console.log(`booking ${id} offered to ${created.body.driver_id}`);
    await sleep(6000);
    await api.decline(created.body.driver_id, id);
    const second = (await api.get('r2', id)).body.driver_id;
    const offeredAt = Date.now();
    console.log(`declined; now offered to ${second}`);
    for (let waited = 0; waited < 15000; waited += 250) {
      const row = (await api.get('r2', id)).body;
      if (row.status !== 'offered') {
        console.log(`status ${row.status} after the second offer was ${((Date.now() - offeredAt) / 1000).toFixed(1)}s old`);
        break;
      }
      await sleep(250);
    }
    await sleep(1500);
    for (const user of ['r2', second]) {
      const events = (await api.inbox(user)).body.filter((n) => n.payload.bookingId === id).map((n) => n.event);
      console.log(`${user} notifications: [${events.join(', ')}]`);
    }
  },

  async market() {
    const created = await api.request('r3', { x: 10, y: 10 });
    const snapshot = await api.snapshot();
    const nearby = snapshot.drivers.filter((d) => d.online && Math.hypot(d.x - 10, d.y - 10) <= 5);
    console.log(`booking ${created.body.id}: ${created.body.status}`);
    console.log(`online drivers within 5 km: ${nearby.map((d) => `${d.id}(${d.state})`).join(', ')}`);
  },

  async pay() {
    const created = await api.request('r4', { x: 0, y: 0 });
    const id = created.body.id;
    const driver = created.body.driver_id;
    await api.accept(driver, id);
    await api.start(driver, id);
    const done = await api.complete(driver, id, 4.3);
    console.log(`booking ${id} completed, fare ${done.body.fare}`);
    console.log('pay:', JSON.stringify(await api.pay('r4', id, 'tok_ok')));
    console.log('retry:', JSON.stringify(await api.pay('r4', id, 'tok_ok')));
    console.log('provider charges:', JSON.stringify(await api.providerCharges(id)));
  },
};

const name = process.argv[2];
if (!scenarios[name]) {
  console.log(`usage: npm run reproduce -- <${Object.keys(scenarios).join(' | ')}>`);
  process.exit(1);
}
scenarios[name]().catch((error) => { console.error(error); process.exit(1); });
