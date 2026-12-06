const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { openDatabase } = require('../app/src/database');
const { createBackupService, MAX_DAILY_BACKUPS } = require('../app/src/backup-service');
const { createTransaction, listTransactions } = require('../app/src/transaction-service');
const { createRequestHandler } = require('../app/src/server');

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-backups-'));
  const databasePath = path.join(root, 'data', 'finance.sqlite');
  const modelConfigPath = path.join(root, 'data', 'models.json');
  const db = openDatabase(databasePath);
  const service = createBackupService({ databasePath, backupDirectory: path.join(root, 'data', 'backups'), modelConfigPath });
  return { root, databasePath, modelConfigPath, db, service };
}
function add(db, date, merchant) {
  return createTransaction(db, { date, direction: '支出', amount: '10.00', currency: 'CNY', source: '微信', merchant, description: '', categoryId: '' });
}

test('manual backup is consistent, lists checksums and restores the database and encrypted model config', () => {
  const f = setup();
  try {
    add(f.db, '2025-01-01', 'Before backup');
    fs.writeFileSync(f.modelConfigPath, JSON.stringify({ activeId: 'model-1', models: [{ id: 'model-1', encryptedApiKey: 'dpapi-ciphertext' }] }));
    const backup = f.service.create({ db: f.db, type: 'manual' });
    assert.equal(backup.transactionCount, 1);
    assert.equal(f.service.list()[0].valid, true);
    add(f.db, '2025-01-02', 'After backup');
    fs.writeFileSync(f.modelConfigPath, JSON.stringify({ activeId: null, models: [] }));
    const restored = f.service.restore({ currentDb: f.db, fileName: backup.fileName });
    assert.equal(restored.transactionCount, 1);
    assert.equal(restored.db.prepare('SELECT merchant FROM transactions').get().merchant, 'Before backup');
    assert.equal(JSON.parse(fs.readFileSync(f.modelConfigPath, 'utf8')).activeId, 'model-1');
    assert.ok(restored.safetyBackup);
    restored.db.close();
  } finally { try { f.db.close(); } catch {} fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('daily automatic backup keeps exactly the latest 30 daily copies', () => {
  const f = setup();
  try {
    for (let day = 1; day <= MAX_DAILY_BACKUPS + 1; day += 1) f.service.create({ db: f.db, type: 'daily', date: `2025-01-${String(day).padStart(2, '0')}` });
    const daily = f.service.list().filter((backup) => backup.type === 'daily');
    assert.equal(daily.length, MAX_DAILY_BACKUPS);
    assert.ok(daily.every((backup) => backup.valid));
    assert.equal(daily.some((backup) => backup.fileName === 'daily-2025-01-01.sqlite'), false);
  } finally { f.db.close(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('corrupted backup is rejected before closing or changing the current database', () => {
  const f = setup();
  try {
    add(f.db, '2025-01-01', 'Keep current');
    const backup = f.service.create({ db: f.db, type: 'manual' });
    fs.appendFileSync(path.join(path.dirname(f.databasePath), 'backups', backup.fileName), 'corrupt');
    assert.throws(() => f.service.restore({ currentDb: f.db, fileName: backup.fileName }), /校验失败/);
    assert.equal(f.db.prepare('SELECT merchant FROM transactions').get().merchant, 'Keep current');
  } finally { f.db.close(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('backup HTTP API creates, lists and restores a selected backup through the live handler', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.root, 'public'), { recursive: true });
  let handler;
  try {
    add(f.db, '2025-01-01', 'Initial');
    handler = createRequestHandler({ publicRoot: path.join(f.root, 'public'), db: f.db, backupService: f.service });
    async function request(method, url) {
      const result = { status: 200, body: '' };
      const req = Readable.from([]); req.method = method; req.url = url;
      await handler(req, { writeHead(status) { result.status = status; }, end(value = '') { result.body = String(value); } });
      return { status: result.status, payload: JSON.parse(result.body || '{}') };
    }
    const created = await request('POST', '/api/backups/manual');
    assert.equal(created.status, 201);
    add(handler.getDb(), '2025-01-02', 'Later');
    const restored = await request('POST', `/api/backups/${encodeURIComponent(created.payload.fileName)}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(listTransactions(handler.getDb()).total, 1);
    assert.equal((await request('GET', '/api/backups')).payload.length, 2);
  } finally { try { if (handler) handler.close(); else f.db.close(); } catch {} fs.rmSync(f.root, { recursive: true, force: true }); }
});

