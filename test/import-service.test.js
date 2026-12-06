const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { Readable } = require('node:stream');
const { openDatabase } = require('../app/src/database');
const { createCategory, saveCategoryRule } = require('../app/src/category-service');
const { confirmImportBatch, createImportPreview, getImportBatch, updateImportItem } = require('../app/src/import-service');
const { parseImportFile } = require('../app/src/import-parser');
const { createRequestHandler } = require('../app/src/server');

const xlsxRequire = createRequire(path.resolve(__dirname, '../bookkeeping/package.json'));
const XLSX = xlsxRequire('xlsx');
const wechatHeaders = ['交易时间','交易类型','交易对方','商品','收/支','金额(元)','支付方式','当前状态','交易单号','商户单号','备注'];
function withDb(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-import-'));
  const db = openDatabase(path.join(root, 'finance.sqlite'));
  const cleanup = () => { db.close(); fs.rmSync(root, { recursive: true, force: true }); };
  try {
    const result = run(db);
    return result && typeof result.then === 'function' ? result.finally(cleanup) : (cleanup(), result);
  } catch (error) { cleanup(); throw error; }
}
function csv(rows) { return Buffer.from(rows.map((row) => row.map((value) => `"${String(value).replaceAll('"','""')}"`).join(',')).join('\r\n'), 'utf8'); }
function wechatRow({ date='2025-02-03 12:13:14', direction='支出', amount='12.30', merchant='Coffee Shop', id='wx-1', description='Latte', status='支付成功' }={}) {
  return ['2025-02-03 12:13:14','商户消费',merchant,description,direction,amount,'零钱',status,id,'merchant-order-1',''];
}
function categoryRule(db, merchant='Coffee Shop') {
  const root = createCategory(db, { name: 'Food' });
  const child = createCategory(db, { name: 'Cafe', parentId: root.id });
  saveCategoryRule(db, { merchant, categoryId: child.id, status: '生效' });
  return child;
}

test('WeChat CSV locates metadata header, parses exact amount, and applies merchant category rule', () => withDb((db) => {
  const child = categoryRule(db);
  const file = csv([['微信支付账单'], ['交易时间','交易类型','交易对方','商品','收/支','金额(元)','支付方式','当前状态','交易单号','商户单号','备注'], wechatRow()]);
  const parsed = parseImportFile({ buffer: file, filename: 'wx.csv', db });
  assert.equal(parsed.source, '微信');
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].transaction.amount, '12.30');
  assert.equal(parsed.rows[0].transaction.external_transaction_id, 'wx-1');
  assert.equal(parsed.rows[0].transaction.categoryId, child.id);
  assert.equal(parsed.rows[0].transaction.merchant, 'Coffee Shop');
}));

test('WeChat XLSX header detection skips preamble rows and parses Excel date values', () => withDb((db) => {
  const sheet = XLSX.utils.aoa_to_sheet([['WeChat export'], [], wechatHeaders, [new Date('2025-02-03T12:13:14Z'),'消费','Coffee Shop','Latte','支出',12.3,'零钱','支付成功','wx-xlsx-1','','']]);
  const buffer = XLSX.write({ SheetNames: ['账单'], Sheets: { 账单: sheet } }, { type: 'buffer', bookType: 'xlsx' });
  const parsed = parseImportFile({ buffer, filename: 'wx.xlsx', db });
  assert.equal(parsed.rows[0].transaction.date, '2025-02-03');
  assert.equal(parsed.rows[0].transaction.amount, '12.30');
}));

test('Alipay CSV accepts direction aliases, non-CNY and refund rows', () => withDb((db) => {
  const file = csv([['交易号','商家名称','商品说明','记录时间','金额','收支类型','交易状态','收/付款方式'],
    ['ali-1','Market','Groceries','2025-02-04 09:10:00','USD 3.50','支出','交易成功','余额'],
    ['ali-2','Store','Refund','2025-02-05 09:10:00','8.00','收入','交易成功','余额'],
    ['ali-3','Wallet','Balance move','2025-02-06 09:10:00','10.00','不计收支','交易成功','余额'],
    ['ali-4','Wallet','Balance move','2025-02-07 09:10:00','12.00','不计入收支','交易成功','余额']]);
  const parsed = parseImportFile({ buffer: file, filename: 'ali.csv', db });
  assert.equal(parsed.source, '支付宝');
  assert.equal(parsed.rows[0].transaction.currency, 'USD');
  assert.equal(parsed.rows[0].transaction.amount, '3.50');
  assert.equal(parsed.rows[1].transaction.is_refund, '是');
  const preview = createImportPreview(db, { buffer: file, filename: 'ali.csv' });
  for (const item of preview.items.slice(2)) {
    assert.equal(item.transaction.direction, '不计入收支');
    assert.equal(item.transaction.is_transfer, '是');
  }
  // Simulate a preview saved by the previous parser before confirming it.
  db.prepare("UPDATE import_batch_items SET transaction_json=json_set(transaction_json,'$.direction',?) WHERE batch_id=? AND row_number=?")
    .run('不计收支', preview.id, preview.items[2].rowNumber);
  assert.equal(getImportBatch(db, preview.id).items[2].transaction.direction, '不计入收支');
  assert.equal(confirmImportBatch(db, preview.id).rowsCreated, 4);
  assert.deepEqual(db.prepare("SELECT direction,is_transfer FROM transactions WHERE external_transaction_id IN ('ali-3','ali-4') ORDER BY external_transaction_id")
    .all().map(row => [row.direction, row.is_transfer]), [['不计入收支', '是'], ['不计入收支', '是']]);
}));

test('unsupported file types and unknown headers return useful errors', () => withDb((db) => {
  assert.throws(() => parseImportFile({ buffer: Buffer.from('x'), filename: 'file.pdf', db }), /不支持/);
  assert.throws(() => parseImportFile({ buffer: Buffer.from('a,b\n1,2'), filename: 'file.csv', db }), /未识别/);
}));

test('import preview flags exact and suspected duplicates, supports override, and confirms idempotently', () => withDb((db) => {
  categoryRule(db);
  const file = csv([wechatHeaders, wechatRow(), wechatRow({ id: 'wx-2' }), wechatRow({ id: 'wx-1' })]);
  const preview = createImportPreview(db, { buffer: file, filename: 'bank.csv' });
  assert.equal(preview.items[0].status, 'ready');
  assert.equal(preview.items[1].status, 'duplicate_suspected');
  assert.equal(preview.items[2].status, 'duplicate_exact');
  assert.equal(preview.items[1].isSelected, false);
  updateImportItem(db, preview.id, 3, { isSelected: true });
  const confirmed = confirmImportBatch(db, preview.id);
  assert.equal(confirmed.rowsCreated, 2);
  assert.equal(confirmed.rowsSkipped, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM transactions').get().count, 2);
  assert.equal(confirmImportBatch(db, preview.id).rowsCreated, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM transactions').get().count, 2);
  assert.equal(getImportBatch(db, preview.id).status, 'completed');
}));

test('import row edits persist across batch reload and confirmation saves changed category', () => withDb((db) => {
  const child = categoryRule(db);
  const preview = createImportPreview(db, { buffer: csv([wechatHeaders, wechatRow()]), filename: 'edit.csv' });
  updateImportItem(db, preview.id, 2, { transaction: { merchant: 'Adjusted Merchant', categoryId: String(child.id), category_l1: 'Food', category_l2: 'Cafe' } });
  assert.equal(getImportBatch(db, preview.id).items[0].transaction.merchant, 'Adjusted Merchant');
  const confirmed = confirmImportBatch(db, preview.id);
  assert.equal(confirmed.items[0].status, 'imported');
  const row = db.prepare('SELECT merchant,category_id FROM transactions').get();
  assert.equal(row.merchant, 'Adjusted Merchant');
  assert.equal(row.category_id, child.id);
}));

test('HTTP import endpoints create, reload, edit and confirm a persisted batch', async () => withDb(async (db) => {
  categoryRule(db);
  const handler = createRequestHandler({ publicRoot: path.join(__dirname, '..', 'app', 'public'), db });
  async function request(method, url, body, headers = {}) {
    const response = { status: 200, body: '' };
    const res = { writeHead(status) { response.status = status; }, end(value = '') { response.body = String(value); } };
    const req = Readable.from(body === undefined ? [] : [body]);
    req.method = method; req.url = url; req.headers = headers;
    await handler(req, res);
    return { status: response.status, payload: JSON.parse(response.body || '{}') };
  }
  const preview = await request('POST', '/api/imports/preview', csv([wechatHeaders, wechatRow()]), { 'x-file-name': 'api.csv' });
  assert.equal(preview.status, 201);
  const batchId = preview.payload.id;
  assert.equal((await request('GET', `/api/imports/${batchId}`)).status, 200);
  assert.equal((await request('PATCH', `/api/imports/${batchId}/items/2`, Buffer.from(JSON.stringify({ transaction: { merchant: 'API changed' } })), { 'content-type': 'application/json' })).status, 200);
  const confirmed = await request('POST', `/api/imports/${batchId}/confirm`, Buffer.alloc(0));
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.payload.rowsCreated, 1);
  assert.equal(db.prepare('SELECT merchant FROM transactions').get().merchant, 'API changed');
}));

