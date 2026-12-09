const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ui = require('../app/public/ui-shell.js');

test('all V1 pages resolve and render, unknown routes fall back to overview', () => {
  for (const route of ['overview', 'transactions', 'import', 'categories', 'settings']) {
    assert.equal(ui.resolveRoute(`#/${route}`), route);
    assert.match(ui.renderPage(route), /page-heading/);
  }
  assert.equal(ui.resolveRoute('#/assets'), 'assets');
  assert.equal(ui.routeTitle('assets'), '资产概览');
  assert.equal(ui.resolveRoute('#/unknown'), 'overview');
});

test('navigation hierarchy and settings location match the confirmed design', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'index.html'), 'utf8');
  assert.match(html, /日常记账/);
  for (const route of ['overview', 'transactions', 'categories']) assert.match(html, new RegExp(`data-route="${route}"`));
  assert.match(html, /id="settings-button"/);
  assert.match(html, /资产管理/);
  assert.match(html, /data-route="asset-types"/);
  assert.doesNotMatch(html, /data-route="asset-history"/);
  assert.doesNotMatch(html, /设置按钮|左下角设置/);
});

test('pages omit local connection messaging and retain toast/navigation feedback', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  assert.doesNotMatch(html, /id="connection-state"|sidebar-foot/);
  assert.doesNotMatch(html, /\u672c\u5730\u8d26\u672c\u5df2\u8fde\u63a5|\u6570\u636e\u4fdd\u5b58\u5728\u8fd9\u53f0\u7535\u8111/);
  assert.match(html, /id="toast"[^>]*aria-live="polite"/);
  assert.match(js, /aria-current/);
  assert.match(js, /hashchange/);
});

test('transaction page uses the shared month range, single-level category selectors and combined pagination', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  for (const count of ['10', '20', '30', '50', '100']) assert.ok(new RegExp('<option[^>]*>' + count + '</option>').test(js), 'missing page size ' + count);
  for (const control of ['id="tx-month-range"', 'id="transaction-category-l1"', 'id="transaction-category-l2"', 'id="transaction-prev"', 'id="transaction-next"', 'id="transaction-page-size"']) assert.ok(js.includes(control), `missing transaction control ${control}`);
  const txPage = js.slice(js.indexOf('function renderTransactionsPage()'), js.indexOf('async function loadTransactions'));
  for (const filter of ['dateFrom', 'dateTo', 'direction', 'categoryL1', 'categoryL2', 'noteQuery']) assert.ok(txPage.includes('name="' + filter + '"'), `missing filter ${filter}`);
  for (const removed of ['name="includeDeleted"', 'name="currency"', 'name="source"', 'name="merchant"', 'transaction-category-filter', '<th>商户</th>']) assert.ok(!txPage.includes(removed), `removed transaction filter/column still present: ${removed}`);
  for (const field of ['date', 'time', 'direction', 'amount', 'currency', 'source', 'account', 'categoryId', 'merchant', 'transaction_type', 'is_refund', 'is_transfer', 'note']) assert.match(js, new RegExp(`name="${field}"`));
  assert.match(js, /id="transaction-page-size"/);
  assert.match(js, /transaction-pagination/);
  assert.match(js, /name=\"time\" type=\"hidden\" value=\"\$\{value\('time', '00:00:00'\)\}\"/);
  assert.match(js, /name=\"is_refund\" type=\"hidden\"/);
  assert.match(js, /name=\"is_transfer\" type=\"hidden\"/);
  assert.doesNotMatch(js, /<label>时间|<label>账户|<label>商户|<label>交易类型|<label>退款标记|<label>转账标记/);
  assert.match(js, /\/delete/);
  assert.match(js, /\/restore/);
});

test('bill import queues multiple files and parses only after explicit confirmation in the same dialog', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  for (const control of ['id="import-file" type="file" accept=".csv,.xlsx" multiple', 'id="import-drop-zone"', 'id="parse-import-files"', 'id="import-reviews"', 'data-import-select=', 'data-import-category=', 'data-edit-import=']) assert.ok(js.includes(control), `missing import control: ${control}`);
  assert.ok(js.includes('/api/imports/preview'));
  assert.match(js, /encodeURIComponent\(batch\.id\) \+ '\/confirm'/);
  assert.match(js, /encodeURIComponent\(batch\.id\) \+ '\/items\/'/);
  assert.match(js, /parse\.onclick\s*=\s*async/);
  assert.match(js, /解析失败/);
  assert.match(js, /开始解析/);
  assert.match(js, /data-import-category=/);
  for (const col of ['交易 ID', '来源', '商户', '交易类型', '账户', '备注']) assert.ok(js.includes('<th>' + col + '</th>'), `import preview missing ${col}`);
});

test('overview has combined month range, current-year default, separate donut charts and category drill-down', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  for (const control of ['id="overview-import"', 'dialog.className', 'id="stats-period"', 'value="week"', 'value="month"', 'value="quarter"', 'value="year"', 'id="stats-month-from"', 'id="stats-month-to"', 'data-year-prev', 'data-year-next', 'data-month-grid', 'month-picker-grid', 'id="stats-category-l1"', 'id="stats-category-l2"', 'id="stats-loading"', 'loading-spinner']) assert.ok(js.includes(control), 'missing overview control: ' + control);
  assert.match(js, /initMonthRangePicker\(range,from,to,label,today\.slice\(0,4\)\+'-01',current\)/);
  assert.match(js, /draftStart/);
  assert.match(js, /再选择结束月份/);
  assert.match(js, /monthrangechange/);
  assert.match(js, /data-month=/);
  assert.match(js, /type="hidden"><input id="stats-month-to" type="hidden"/);
  assert.doesNotMatch(js, /<input id="stats-month-from" type="month"/);
  assert.match(js, /收入分类汇总/);
  assert.match(js, /支出分类汇总/);
  assert.match(js, /donut-chart/);
  assert.match(js, /data-donut-category/);
  assert.match(js, /category-tree/);
  assert.doesNotMatch(js.slice(js.indexOf('function renderOverviewPage'), js.indexOf('function openImportDialog')), /eyebrow|查看收入|所选周期/);
  assert.match(js, /finance:transactionFilter/);
  assert.ok(js.includes('/api/stats?'));
  assert.match(js, /dateFrom:stats\.range\.dateFrom/);
});
test('category management parents expand and collapse their second-level categories', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  assert.match(js, /data-category-collapse=/);
  assert.match(js, /data-category-children=/);
  assert.match(js, /role=\"button\" tabindex=\"0\" aria-expanded=\"true\"/);
  assert.match(js, /children.hidden=!children.hidden/);
  assert.match(js, /event.key==='Enter'\|\|event.key===' '/);
});

test('merchant category rules are not shown in category management', () => {
  const page = ui.renderPage('categories');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  assert.doesNotMatch(page, /rule-form|rule-list|category-rules/);
  const loader = js.slice(js.indexOf('async function loadCategoryManagement'), js.indexOf('function bindCategoryActions'));
  assert.doesNotMatch(loader, /category-rules|ruleList|rule-form/);
});

test('settings provide editable model configuration without returning or pre-filling the API key', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  for (const field of ['name="name"', 'name="baseUrl"', 'name="model"', 'name="apiKey" type="password"', 'https://api.deepseek.com/v1', 'deepseek-chat']) assert.ok(js.includes(field), `missing model setting: ${field}`);
  for (const endpoint of ['/api/models', '/activate', 'method: \'DELETE\'']) assert.ok(js.includes(endpoint), `missing model action: ${endpoint}`);
  assert.match(js, /apiKey\.value = ''/);
  assert.match(js, /不会显示在配置列表/);
});

test('AI analysis is manual and import classification runs automatically with review controls', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  assert.match(js, /id="stats-ai-analyze"/);
  assert.match(js, /正在分析/);
  assert.match(js, /分析失败/);
  assert.ok(js.includes("'/api/ai/analyze'"));
  assert.ok(js.includes("'/api/ai/classify-import'"));
  assert.match(js, /正在自动分类/);
  assert.match(js, /解析建议/);
  assert.match(js, /data-import-category-filter/);
  assert.match(js, /value="pending">待确认/);
  assert.match(js, /<div class="import-row-category" data-import-category=.*data-import-category-l1.*data-import-category-l2/);
});

test('settings expose daily backups, manual backup, integrity status and confirmed restore controls', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'app.js'), 'utf8');
  assert.match(js, /每日自动备份并保留最近 30 份/);
  assert.match(js, /id="create-backup"/);
  assert.match(js, /data-restore-backup=/);
  assert.match(js, /恢復前會自動創建當前狀態備份|恢复前会自动创建当前状态备份/);
  assert.ok(js.includes("'/api/backups/manual'"));
  assert.ok(js.includes("'/api/backups'"));
  assert.match(js, /校验通过/);
});

