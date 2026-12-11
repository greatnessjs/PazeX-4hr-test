const db = require('./db.cjs');

const INSERT = 'INSERT INTO notifications (user_id, event, payload, created_at) VALUES (?, ?, ?, ?)';

async function notify(userId, event, payload) {
  if (!userId) return;
  await db.run(INSERT, String(userId), event, JSON.stringify(payload), Date.now());
}

// Inside a db.transaction: the notification commits (or rolls back) with the state change,
// so a participant's last notification always agrees with the committed booking state.
function notifyTx(tx, userId, event, payload) {
  if (!userId) return;
  tx.run(INSERT, String(userId), event, JSON.stringify(payload), Date.now());
}

async function inbox(userId, after = 0) {
  const rows = await db.all('SELECT * FROM notifications WHERE user_id = ? AND id > ? ORDER BY id', String(userId), Number(after));
  return rows.map((row) => ({ id: row.id, event: row.event, payload: JSON.parse(row.payload), at: row.created_at }));
}

module.exports = { notify, notifyTx, inbox };
