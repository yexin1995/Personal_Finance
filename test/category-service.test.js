const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { openDatabase } = require('../app/src/database');
const { createCategory, listCategories, listCategoryRules, matchCategoryRule, saveCategoryRule, updateCategory } = require('../app/src/category-service');
const { createRequestHandler } = require('../app/src/server');

function withDb(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-categories-'));
  const db = openDatabase(path.join(root, 'finance.sqlite'));
  try { run(db, root); }
  finally { db.close(); fs.rmSync(root, { recursive: true, force: true }); }
}

function addTree(db) {
  const food = createCategory(db, { name: '餐饮' });
  const dinner = createCategory(db, { name: '正餐', parentId: food.id });
  const other = createCategory(db, { name: '其他' });
  const otherSubcategory = createCategory(db, { name: '日用', parentId: other.id });
  return { food, dinner, other, otherSubcategory };
}

test('category hierarchy supports add, rename, activation and inactive filtering', () => {
  withDb((db) => {
    const { food, dinner } = addTree(db);
    const transaction = db.prepare(`INSERT INTO transactions(transaction_id,date,direction,amount_minor,category_id,category_l1_snapshot,category_l2_snapshot) VALUES('t1','2025-01-01','支出',100,?,'餐饮','正餐')`).run(dinner.id);
    assert.ok(transaction);
    assert.throws(() => createCategory(db, { name: '正餐', parentId: food.id }), /已存在/);
    assert.throws(() => createCategory(db, { name: '三级', parentId: dinner.id }), /有效.*一级分类/);
    updateCategory(db, food.id, { name: '饮食' });
    updateCategory(db, dinner.id, { is_active: false });
    assert.equal(listCategories(db).find((row) => row.id === dinner.id).name, '正餐');
    assert.equal(listCategories(db, { includeInactive: false }).some((row) => row.id === dinner.id), false);
    assert.equal(db.prepare('SELECT category_l1_snapshot,category_l2_snapshot FROM transactions WHERE transaction_id=\'t1\'').get().category_l1_snapshot, '餐饮');
  });
});

test('category rules preserve multiple merchant mappings and prefer active highest-count rules', () => {
  withDb((db) => {
    const { food, dinner, other, otherSubcategory } = addTree(db);
    const foodRule = saveCategoryRule(db, { merchant: '同一商户', categoryId: dinner.id });
    const otherRule = saveCategoryRule(db, { merchant: '同一商户', categoryId: otherSubcategory.id });
    db.prepare('UPDATE category_rules SET count=10 WHERE id=?').run(foodRule.id);
    db.prepare('UPDATE category_rules SET count=30 WHERE id=?').run(otherRule.id);
    assert.equal(listCategoryRules(db, '同一商户').length, 2);
    assert.equal(matchCategoryRule(db, '同一商户').category_id, otherSubcategory.id);
    saveCategoryRule(db, { id: otherRule.id, merchant: '同一商户', categoryId: otherSubcategory.id, status: '停用' });
    assert.equal(matchCategoryRule(db, '同一商户').category_id, dinner.id);
    assert.throws(() => saveCategoryRule(db, { merchant: '商户', categoryId: food.id }), /二级分类/);
    assert.throws(() => saveCategoryRule(db, { merchant: '商户', categoryId: dinner.id, status: '未知' }), /状态无效/);
  });
});

test('category HTTP API validates JSON and returns actual category data', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-category-api-'));
  fs.mkdirSync(path.join(root, 'public'), { recursive: true });
  const db = openDatabase(path.join(root, 'finance.sqlite'));
  const handler = createRequestHandler({ publicRoot: path.join(root, 'public'), db });
  async function request(method, url, body) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.url = url;
    const result = { status: 200, body: '' };
    await handler(req, { writeHead(status) { result.status = status; }, end(value = '') { result.body = String(value); } });
    return result;
  }
  try {
    const created = await request('POST', '/api/categories', { name: '日常' });
    assert.equal(created.status, 201);
    const category = JSON.parse(created.body);
    const child = await request('POST', '/api/categories', { name: '餐食', parentId: category.id });
    assert.equal(child.status, 201);
    const list = await request('GET', '/api/categories');
    assert.equal(JSON.parse(list.body).length, 2);
    const invalid = await request('POST', '/api/categories', { name: '  ' });
    assert.equal(invalid.status, 400);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
