const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createModelConfigStore, normalizeBaseUrl } = require('../app/src/model-config-service');
const { createRequestHandler } = require('../app/src/server');
const { openDatabase } = require('../app/src/database');

function withStore(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-models-'));
  const file = path.join(root, 'data', 'models.json');
  const values = new Map();
  const protector = { protect(value) { const encrypted = `cipher:${Buffer.from(value).toString('hex')}`; values.set(encrypted, value); return encrypted; }, reveal(value) { return values.get(value) || ''; } };
  const store = createModelConfigStore(file, protector);
  try { const result = run({ file, root, store }); return result && typeof result.then === 'function' ? result.finally(() => fs.rmSync(root, { recursive: true, force: true })) : (fs.rmSync(root, { recursive: true, force: true }), result); }
  catch (error) { fs.rmSync(root, { recursive: true, force: true }); throw error; }
}

test('model configs encrypt keys at rest, omit secrets from public responses, and preserve keys on edit', () => withStore(({ file, store }) => {
  const model = store.save({ name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1/', model: 'deepseek-chat', apiKey: 'private-key-1234' });
  assert.equal(model.hasApiKey, true);
  assert.equal(model.keyLastFour, '1234');
  assert.equal('apiKey' in model, false);
  assert.equal('encryptedApiKey' in model, false);
  assert.equal(fs.readFileSync(file, 'utf8').includes('private-key-1234'), false);
  assert.equal(store.getActiveCredentials().apiKey, 'private-key-1234');
  store.save({ id: model.id, name: 'DeepSeek renamed', baseUrl: model.baseUrl, model: 'deepseek-reasoner', apiKey: '' });
  assert.equal(store.getActiveCredentials().apiKey, 'private-key-1234');
  assert.equal(store.getActiveCredentials().model, 'deepseek-reasoner');
}));

test('multiple models can switch active config and deleting active config selects a remaining one', () => withStore(({ store }) => {
  const first = store.save({ name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'key-1' });
  const second = store.save({ name: 'OpenAI compatible', baseUrl: 'https://example.com/v1', model: 'model-x', apiKey: 'key-2' });
  assert.equal(store.list().activeId, first.id);
  store.activate(second.id);
  assert.equal(store.getActiveCredentials().apiKey, 'key-2');
  store.remove(second.id);
  assert.equal(store.list().activeId, first.id);
  assert.equal(store.list().models.length, 1);
}));

test('model endpoint validation requires HTTPS except for local development endpoints', () => {
  assert.equal(normalizeBaseUrl('https://example.com/v1/'), 'https://example.com/v1');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:9000/v1'), 'http://127.0.0.1:9000/v1');
  assert.throws(() => normalizeBaseUrl('http://api.example.com/v1'), /HTTPS/);
  assert.throws(() => normalizeBaseUrl('https://user:pass@example.com/v1'), /不能包含账号/);
});

test('model HTTP API never returns API keys and supports create, activate, edit and delete', async () => {
  await withStore(async ({ root, store }) => {
    const db = openDatabase(path.join(root, 'db.sqlite'));
    const handler = createRequestHandler({ publicRoot: path.join(__dirname, '..', 'app', 'public'), db, modelStore: store });
    async function request(method, url, body) {
      const result = { status: 200, body: '' };
      const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); req.method = method; req.url = url;
      await handler(req, { writeHead(status) { result.status = status; }, end(value = '') { result.body = String(value); } });
      return { status: result.status, payload: JSON.parse(result.body || '{}') };
    }
    try {
      const created = await request('POST', '/api/models', { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'do-not-return-this' });
      assert.equal(created.status, 201);
      assert.equal(JSON.stringify(created.payload).includes('do-not-return-this'), false);
      const id = created.payload.id;
      assert.equal((await request('POST', `/api/models/${id}/activate`)).status, 200);
      assert.equal((await request('PATCH', `/api/models/${id}`, { name: 'DeepSeek V2', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner', apiKey: '' })).status, 200);
      assert.equal((await request('GET', '/api/models')).payload.models[0].name, 'DeepSeek V2');
      assert.equal((await request('DELETE', `/api/models/${id}`)).payload.models.length, 0);
    } finally { db.close(); }
  });
});
