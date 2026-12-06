const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../app/src/database');
const { createCategory, saveCategoryRule } = require('../app/src/category-service');
const { createImportPreview, getImportBatch, confirmImportBatch, updateImportItem } = require('../app/src/import-service');
const { createTransaction } = require('../app/src/transaction-service');
const { createAiService, parseRecommendations } = require('../app/src/ai-service');
const { requestChatCompletion } = require('../app/src/llm-client');
const { createRequestHandler } = require('../app/src/server');
const { Readable } = require('node:stream');

function withDb(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-ai-'));
  const db = openDatabase(path.join(root, 'finance.sqlite'));
  try { const result = run(db, root); return result && typeof result.then === 'function' ? result.finally(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); }) : (db.close(), fs.rmSync(root, { recursive: true, force: true }), result); }
  catch (error) { db.close(); fs.rmSync(root, { recursive: true, force: true }); throw error; }
}
function response(content, status = 200) { return { ok: status >= 200 && status < 300, status, async json() { return { choices: [{ message: { content } }] }; } }; }
function credentials() { return { id: 'model-test', name: 'Test model', baseUrl: 'https://model.example/v1', model: 'test-model', apiKey: 'secret' }; }
function wechatFile() {
  const rows = [['交易时间','交易类型','交易对方','商品','收/支','金额(元)','支付方式','当前状态','交易单号','商户单号','备注'],
    ['2025-01-02 10:00:00','消费','Coffee X','Latte','支出','12.50','零钱','支付成功','x-1','',''],
    ['2025-01-03 11:00:00','消费','Pet Shop','Cat food','支出','32.00','零钱','支付成功','x-2','','private note']];
  return Buffer.from(rows.map((row) => row.join(',')).join('\n'), 'utf8');
}

test('chat completion uses active model, bearer credentials, and sanitized failure states', async () => {
  let request;
  const answer = await requestChatCompletion(credentials(), { system: 'system', input: { value: 1 }, fetchImpl: async (url, options) => { request = { url: String(url), options }; return response('Hello'); } });
  assert.equal(answer.content, 'Hello');
  assert.equal(request.url, 'https://model.example/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer secret');
  assert.equal(JSON.parse(request.options.body).model, 'test-model');
  await assert.rejects(() => requestChatCompletion(credentials(), { system: '', input: {}, fetchImpl: async () => response('', 401) }), /检查 API Key/);
  await assert.rejects(() => requestChatCompletion(null, { system: '', input: {} }), /先在设置/);
});

test('AI analysis sends only period aggregates and never sends transaction-level merchant or notes', () => withDb(async (db) => {
  const category = createCategory(db, { name: 'Dining' });
  db.prepare(`INSERT INTO transactions(transaction_id,date,month,source,direction,amount_minor,currency,category_id,category_l1_snapshot,merchant,note)
    VALUES('safe-1','2025-02-03','2025-02','微信','支出',1250,'CNY',?,'Dining','Private Shop','private note')`).run(category.id);
  let sentPayload;
  const service = createAiService({ db, modelStore: { getActiveCredentials: credentials }, fetchImpl: async (_url, options) => { sentPayload = JSON.parse(options.body); return response('本期支出为 12.50 元。'); } });
  const result = await service.analyze({ period: 'custom', dateFrom: '2025-02-01', dateTo: '2025-02-28' });
  assert.match(result.analysis, /12.50/);
  const serializedInput = JSON.stringify(sentPayload.messages[1].content);
  assert.doesNotMatch(serializedInput, /Private Shop|private note/);
  assert.match(serializedInput, /12\.5/);
}));

test('AI category suggestions retain merchant rules and never create categories', () => withDb(async (db) => {
  const food = createCategory(db, { name: 'Food' });
  const cafe = createCategory(db, { name: 'Cafe', parentId: food.id });
  const pets = createCategory(db, { name: 'Pets' });
  saveCategoryRule(db, { merchant: 'Known Cafe', categoryId: cafe.id, status: '生效' });
  const file = wechatFile().toString('utf8').replace('Coffee X', 'Known Cafe');
  const batch = createImportPreview(db, { buffer: Buffer.from(file), filename: 'ai.csv' });
  let sentPayload;
  const service = createAiService({ db, modelStore: { getActiveCredentials: credentials }, fetchImpl: async (_url, options) => {
    sentPayload = JSON.parse(options.body);
    const userInput = JSON.parse(sentPayload.messages[1].content);
    assert.deepEqual(userInput.transactions.map((row) => row.rowNumber), [3]);
    return response(JSON.stringify({ items: [{ rowNumber: 3, categoryId: pets.id, reason: '这是宠物用品商店' }] }));
  } });
  const result = await service.classifyImport(batch.id);
  assert.equal(result.suggestedCount, 1);
  assert.equal(JSON.parse(sentPayload.messages[1].content).transactions[0].note.includes('private note'), true);
  const preview = getImportBatch(db, batch.id);
  assert.equal(preview.items[0].transaction.categoryId, cafe.id);
  assert.equal(preview.items[1].transaction.category_l1, 'Pets');
  assert.equal(preview.items[1].transaction.category_l2, '');
  assert.deepEqual(preview.items[1].transaction.aiCategorySuggestion, { categoryId: pets.id, categoryLabel: 'Pets', reason: '这是宠物用品商店' });
  const invalidBatch = createImportPreview(db, { buffer: Buffer.from(file), filename: 'unknown-category.csv' });
  const invalid = createAiService({ db, modelStore: { getActiveCredentials: credentials }, fetchImpl: async () =>
    response(JSON.stringify({ items: [{ rowNumber: 3, categoryId: 99999, categoryL1: 'Invented' }] })) });
  assert.equal((await invalid.classifyImport(invalidBatch.id)).suggestedCount, 0);
  assert.equal(getImportBatch(db, invalidBatch.id).items[1].transaction.aiCategorySuggestion.categoryId, null);
  assert.equal(db.prepare("SELECT count(*) AS total FROM categories WHERE name='Invented'").get().total, 0);
}));

test('AI category responses reject malformed JSON rather than writing incomplete suggestions', () => {
  assert.throws(() => parseRecommendations('not json'), /格式无效/);
  assert.throws(() => parseRecommendations('{"items":[]}'), /格式无效/);
});

test('import classification learns committed corrections and sends only earlier relevant examples', () => withDb(async (db) => {
  const suggested = createCategory(db, { name: 'Enrichment supplies' });
  const corrected = createCategory(db, { name: 'Pet food' });
  const modelStore = { getActiveCredentials: credentials };
  const source = wechatFile().toString('utf8');
  const old = createImportPreview(db, { buffer: Buffer.from(source.replace('private note', '13800001234')), filename: 'history.csv' });
  updateImportItem(db, old.id, 2, { isSelected: false });
  updateImportItem(db, old.id, 3, { transaction: { categoryId: corrected.id } });
  const future = createTransaction(db, { date: '2025-03-01', amount: '8.00', categoryId: suggested.id, merchant: 'Pet Shop', note: 'Cat food future' });
  const priorAi = createTransaction(db, { date: '2025-01-01', amount: '8.00', categoryId: suggested.id, merchant: 'Pet Shop', note: 'Cat food' },
    { classificationOrigin: 'ai' });
  const newer = createImportPreview(db, { buffer: Buffer.from(source.replace('2025-01-03', '2025-02-01').replace('x-2', 'x-3')
    .replace('private note', '')), filename: 'newer.csv' });
  const sentExamples = [];
  const service = createAiService({ db, modelStore, fetchImpl: async (_url, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content);
    sentExamples.push(input.transactions.find(row => row.rowNumber === 3).historyExamples);
    return response(JSON.stringify({ items: [{ rowNumber: 2, categoryId: null }] }));
  } });
  await service.classifyImport(newer.id);
  assert.deepEqual(sentExamples[0], [{ description: 'Cat food', categoryId: suggested.id, source: '系统预填后入账' }]);
  confirmImportBatch(db, old.id);
  await service.classifyImport(newer.id);
  assert.deepEqual(sentExamples[1], [
    { description: 'Cat food', categoryId: corrected.id, source: '用户手动分类' },
    { description: 'Cat food', categoryId: suggested.id, source: '系统预填后入账' },
  ]);
  assert.equal(future.classification_origin, 'manual');
  assert.equal(priorAi.classification_origin, 'ai');
  assert.equal(db.prepare('SELECT classification_origin FROM transactions WHERE external_transaction_id=?').get('x-2').classification_origin, 'manual');
}));

test('AI HTTP endpoints run only on explicit POST and surface service errors clearly', async () => withDb(async (db, root) => {
  const modelStore = { getActiveCredentials: credentials };
  const handler = createRequestHandler({ publicRoot: path.join(__dirname, '..', 'app', 'public'), db, modelStore,
    fetchImpl: async () => response('本月暂未记录收支。') });
  async function request(method, url, body) {
    const result = { status: 200, body: '' };
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); req.method = method; req.url = url;
    await handler(req, { writeHead(status) { result.status = status; }, end(value = '') { result.body = String(value); } });
    return { status: result.status, payload: JSON.parse(result.body || '{}') };
  }
  assert.equal((await request('GET', '/api/ai/analyze')).status, 404);
  const analysis = await request('POST', '/api/ai/analyze', { period: 'month', anchorDate: '2025-01-10' });
  assert.equal(analysis.status, 200);
  assert.ok(analysis.payload.analysis);
}));

