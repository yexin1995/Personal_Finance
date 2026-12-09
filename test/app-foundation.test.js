const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createRequestHandler, createServer, listen, HOST } = require('../app/src/server');
const { openDatabase } = require('../app/src/database');

async function withHandler(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-foundation-'));
  fs.mkdirSync(path.join(root, 'app', 'public'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'public', 'index.html'), '<h1>Local app</h1>');
  const db = openDatabase(path.join(root, 'app', 'data', 'finance.sqlite'));
  const handler = createRequestHandler({ publicRoot: path.join(root, 'app', 'public'), db });
  try {
    await run(handler, root, db);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function request(handler, method, url, body) {
  const result = { headers: {}, status: 200, body: '' };
  const response = {
    writeHead(status, headers = {}) { result.status = status; result.headers = headers; },
    end(body = '') { result.body = Buffer.isBuffer(body) ? body.toString('utf8') : String(body); },
  };
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = url;
  await handler(req, response);
  return result;
}

test('request handler serves health and app shell, configured for loopback only', async () => {
  assert.equal(HOST, '127.0.0.1');
  await withHandler(async (handler) => {
    const health = await request(handler, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.body), {
      ok: true, service: 'personal-finance-assistant', database: 'ready', schemaVersion: 7, normalizesImportDirection: true, assetSnapshotDelete: true,
    });
    const page = await request(handler, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.body, /Local app/);
  });
});

test('request handler rejects writes and path traversal', async () => {
  await withHandler(async (handler) => {
    assert.equal((await request(handler, 'POST', '/api/health')).status, 404);
    assert.equal((await request(handler, 'GET', '/..%2f..%2fpackage.json')).status, 403);
  });
});

test('local server binds to loopback and initializes app routes and a daily backup', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-live-server-'));
  const publicRoot = path.join(root, 'app', 'public');
  fs.mkdirSync(publicRoot, { recursive: true });
  fs.writeFileSync(path.join(publicRoot, 'index.html'), '<h1>Local finance app</h1>');
  const server = createServer({ projectRoot: root, publicRoot, dataRoot: path.join(root, 'app', 'data') });
  try {
    const address = await listen(server, HOST, 0);
    assert.equal(address.address, HOST);
    const handler = server.listeners('request')[0];
    async function request(url) {
      const result = { status: 200, headers: {}, body: '' };
      const req = Readable.from([]); req.method = 'GET'; req.url = url; req.headers = {};
      await handler(req, { writeHead(status, headers = {}) { result.status = status; result.headers = headers; }, end(body = '') { result.body = String(body); } });
      return result;
    }
    const health = JSON.parse((await request('/api/health')).body);
    assert.equal(health.ok, true);
    const page = (await request('/')).body;
    assert.match(page, /Local finance app/);
    const backups = JSON.parse((await request('/api/backups')).body);
    assert.equal(backups.length, 1);
    assert.equal(backups[0].type, 'daily');
    assert.equal(backups[0].valid, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('SQLite schema migration is versioned and data survives reopen', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-db-'));
  const dbPath = path.join(root, 'data', 'finance.sqlite');
  try {
    let db = openDatabase(dbPath);
    assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), 7);
    db.prepare('INSERT INTO app_meta(key,value) VALUES(?,?)').run('probe', 'kept');
    db.close();
    db = openDatabase(dbPath);
    assert.equal(db.prepare('SELECT value FROM app_meta WHERE key=?').get('probe').value, 'kept');
    db.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('database refuses to open a schema newer than the application', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-db-version-'));
  const dbPath = path.join(root, 'finance.sqlite');
  try {
    const db = openDatabase(dbPath);
    db.exec('PRAGMA user_version = 99;');
    db.close();
    assert.throws(() => openDatabase(dbPath), /高于当前应用支持版本/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('migration upgrades a populated older database without losing rows', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-db-upgrade-'));
  const dbPath = path.join(root, 'finance.sqlite');
  const migrations = path.join(root, 'migrations');
  fs.mkdirSync(migrations, { recursive: true });
  fs.writeFileSync(path.join(migrations, '003_upgrade.sql'), 'ALTER TABLE sample ADD COLUMN changed_at TEXT NOT NULL DEFAULT \'\'; UPDATE sample SET changed_at=CURRENT_TIMESTAMP;', 'utf8');
  let upgraded;
  try {
    const db = openDatabase(dbPath);
    db.exec('CREATE TABLE sample(id INTEGER PRIMARY KEY,value TEXT NOT NULL); INSERT INTO sample(value) VALUES(\'kept\'); PRAGMA user_version=2;');
    db.close();
    upgraded = openDatabase(dbPath, migrations);
    assert.equal(Number(upgraded.prepare('PRAGMA user_version').get().user_version), 3);
    const row = upgraded.prepare('SELECT value,changed_at FROM sample').get();
    assert.equal(row.value, 'kept');
    assert.ok(row.changed_at);
  } finally { upgraded?.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('local runtime data and historical skill files stay out of git', () => {
  const ignore = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
  assert.match(ignore, /^\/app\/data\/$/m);
  assert.match(ignore, /^\/app\/logs\/$/m);
  assert.match(ignore, /^\/app\/tmp\/$/m);
  assert.match(ignore, /^\/bookkeeping\/\*$/m);
  assert.match(ignore, /^!\/bookkeeping\/package-lock\.json$/m);
});
