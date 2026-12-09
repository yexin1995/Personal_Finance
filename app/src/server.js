const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('./database');
const { createCategory, deleteCategory, listCategories, listCategoryRules, matchCategoryRule, saveCategoryRule, updateCategory } = require('./category-service');
const { createTransaction, getTransaction, listTransactions, setTransactionDeleted, updateTransaction } = require('./transaction-service');
const { confirmImportBatch, createImportPreview, discardImportPreview, getImportBatch, updateImportItem } = require('./import-service');
const { getStatistics } = require('./statistics-service');
const { createModelConfigStore } = require('./model-config-service');
const { createAiService } = require('./ai-service');
const { createBackupService } = require('./backup-service');
const assets = require('./asset-service');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const APP_ROOT = path.join(PROJECT_ROOT, 'app');
const PUBLIC_ROOT = path.join(APP_ROOT, 'public');
const DATA_ROOT = path.join(APP_ROOT, 'data');
const PORT = Number(process.env.FINANCE_APP_PORT || 4173);
const HOST = '127.0.0.1';

function createServer(options = {}) {
  const projectRoot = options.projectRoot || PROJECT_ROOT;
  const publicRoot = options.publicRoot || path.join(projectRoot, 'app', 'public');
  const dataRoot = options.dataRoot || path.join(projectRoot, 'app', 'data');
  const port = options.port ?? PORT;
  const host = options.host || HOST;
  const databasePath = path.join(dataRoot, 'finance.sqlite');
  const db = openDatabase(databasePath);
  const modelStore = createModelConfigStore(path.join(dataRoot, 'models.json'));
  const backupService = createBackupService({ databasePath, backupDirectory: path.join(dataRoot, 'backups'), modelConfigPath: path.join(dataRoot, 'models.json') });
  const handler = createRequestHandler({ publicRoot, db, modelStore, backupService });
  const server = http.createServer(handler);
  try { backupService.ensureDaily(handler.getDb()); } catch (error) { console.error(`自动备份失败：${error.message}`); }
  const backupTimer = setInterval(() => { try { backupService.ensureDaily(handler.getDb()); } catch (error) { console.error(`自动备份失败：${error.message}`); } }, 60 * 60 * 1000);
  backupTimer.unref();
  server.on('close', () => { clearInterval(backupTimer); handler.close(); });
  return server;
}

function createRequestHandler({ publicRoot, db, modelStore = null, fetchImpl = fetch, backupService = null }) {
  const resolvedPublicRoot = path.resolve(publicRoot);
  let activeDb = db;
  const handler = async (req, res) => {
    if (req.method === 'GET' && req.url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      const { user_version: schemaVersion } = activeDb.prepare('PRAGMA user_version').get();
      res.end(JSON.stringify({ ok: true, service: 'personal-finance-assistant', database: 'ready',
        schemaVersion, normalizesImportDirection: true, assetSnapshotDelete: true }));
      return;
    }

    let pathname;
    let searchParams;
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      pathname = decodeURIComponent(url.pathname);
      searchParams = url.searchParams;
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }

    const db = activeDb;

    if (pathname.startsWith('/api/')) {
      if (!db) return sendJson(res, 503, { error: 'database_unavailable' });
      try {
        if (pathname.startsWith('/api/assets/')) {
          const part = pathname.slice('/api/assets/'.length);
          const query = Object.fromEntries(searchParams);
          if (req.method === 'GET') {
            const readers = { types: assets.types, items: assets.items, context: assets.context, overview: assets.overview, history: assets.history, trend: assets.trend };
            if (Object.hasOwn(readers,part)) return sendJson(res, 200, ['history','trend'].includes(part) ? readers[part](db,query) : readers[part](db));
            const detail = part.match(/^snapshots\/(\d+)$/);
            if (detail) return sendJson(res,200,assets.detail(db,detail[1],query));
          }
          if (req.method === 'POST' && part === 'snapshots') return sendJson(res,201,assets.saveSnapshot(db,await readJson(req)));
          const removeSnapshot = part.match(/^snapshots\/(\d+)$/);
          if (req.method === 'DELETE' && removeSnapshot) return sendJson(res,200,assets.deleteSnapshot(db,removeSnapshot[1]));
          const edit = part.match(/^(types|items)(?:\/(\d+))?$/);
          if (edit && ((req.method === 'POST' && !edit[2]) || (req.method === 'PATCH' && edit[2]))) return sendJson(res,200,(edit[1] === 'types' ? assets.saveType : assets.saveItem)(db,await readJson(req),edit[2]));
        }
        if (pathname === '/api/categories' && req.method === 'GET') return sendJson(res, 200, listCategories(db));
        if (pathname === '/api/categories' && req.method === 'POST') return sendJson(res, 201, createCategory(db, await readJson(req)));
        const categoryMatch = pathname.match(/^\/api\/categories\/(\d+)$/);
        if (categoryMatch && req.method === 'DELETE') return sendJson(res, 200, deleteCategory(db, categoryMatch[1]));
        if (categoryMatch && req.method === 'PATCH') return sendJson(res, 200, updateCategory(db, categoryMatch[1], await readJson(req)));
        if (pathname === '/api/category-rules' && req.method === 'GET') return sendJson(res, 200, listCategoryRules(db, searchParams.get('search') || ''));
        if (pathname === '/api/category-rules' && req.method === 'POST') return sendJson(res, 201, saveCategoryRule(db, await readJson(req)));
        if (pathname === '/api/category-match' && req.method === 'GET') return sendJson(res, 200, matchCategoryRule(db, searchParams.get('merchant') || ''));
        if (pathname === '/api/stats' && req.method === 'GET') return sendJson(res, 200, getStatistics(db, {
          period: searchParams.get('period') || 'month', dateFrom: searchParams.get('dateFrom'), dateTo: searchParams.get('dateTo'),
          anchorDate: searchParams.get('anchorDate') || undefined, categoryIds: searchParams.get('categoryIds') ? searchParams.get('categoryIds').split(',') : [],
        }));
        if (pathname === '/api/models' && req.method === 'GET') return modelStore ? sendJson(res, 200, modelStore.list()) : sendJson(res, 503, { error: '模型配置服务不可用。' });
        if (pathname === '/api/models' && req.method === 'POST') return modelStore ? sendJson(res, 201, modelStore.save(await readJson(req))) : sendJson(res, 503, { error: '模型配置服务不可用。' });
        const modelAction = pathname.match(/^\/api\/models\/([^/]+)(?:\/(activate))?$/);
        if (modelAction && req.method === 'PATCH' && !modelAction[2]) return modelStore ? sendJson(res, 200, modelStore.save({ ...await readJson(req), id: modelAction[1] })) : sendJson(res, 503, { error: '模型配置服务不可用。' });
        if (modelAction && req.method === 'POST' && modelAction[2]) return modelStore ? sendJson(res, 200, modelStore.activate(modelAction[1])) : sendJson(res, 503, { error: '模型配置服务不可用。' });
        if (modelAction && req.method === 'DELETE' && !modelAction[2]) return modelStore ? sendJson(res, 200, modelStore.remove(modelAction[1])) : sendJson(res, 503, { error: '模型配置服务不可用。' });
        if (pathname === '/api/ai/analyze' && req.method === 'POST') {
          if (!modelStore) return sendJson(res, 503, { error: '模型配置服务不可用。' });
          const options = await readJson(req);
          return sendJson(res, 200, await createAiService({ db, modelStore, fetchImpl }).analyze(options));
        }
        if (pathname === '/api/ai/classify-import' && req.method === 'POST') {
          if (!modelStore) return sendJson(res, 503, { error: '模型配置服务不可用。' });
          const { batchId } = await readJson(req);
          return sendJson(res, 200, await createAiService({ db, modelStore, fetchImpl }).classifyImport(batchId));
        }
        if (pathname === '/api/backups' && req.method === 'GET') return backupService ? sendJson(res, 200, backupService.list()) : sendJson(res, 503, { error: '本地备份服务不可用。' });
        if (pathname === '/api/backups/manual' && req.method === 'POST') return backupService ? sendJson(res, 201, backupService.create({ db, type: 'manual' })) : sendJson(res, 503, { error: '本地备份服务不可用。' });
        const backupRestore = pathname.match(/^\/api\/backups\/([^/]+\.sqlite)\/restore$/);
        if (backupRestore && req.method === 'POST') {
          if (!backupService) return sendJson(res, 503, { error: '本地备份服务不可用。' });
          try {
            const result = backupService.restore({ currentDb: db, fileName: backupRestore[1] });
            activeDb = result.db;
            return sendJson(res, 200, result);
          } catch (error) {
            if (error.recoveredDb) activeDb = error.recoveredDb;
            throw error;
          }
        }
        if (pathname === '/api/imports/preview' && req.method === 'POST') {
          const buffer = await readBuffer(req, 15 * 1024 * 1024);
          const filename = decodeURIComponent(req.headers['x-file-name'] || '账单文件.csv');
          return sendJson(res, 201, createImportPreview(db, { buffer, filename, batchId: req.headers['x-import-batch-id'] }));
        }
        const importConfirm = pathname.match(/^\/api\/imports\/([^/]+)\/confirm$/);
        if (importConfirm && req.method === 'POST') return sendJson(res, 200, confirmImportBatch(db, importConfirm[1]));
        const importItem = pathname.match(/^\/api\/imports\/([^/]+)\/items\/(\d+)$/);
        if (importItem && req.method === 'PATCH') return sendJson(res, 200, updateImportItem(db, importItem[1], importItem[2], await readJson(req)));
        const importBatch = pathname.match(/^\/api\/imports\/([^/]+)$/);
        if (importBatch && req.method === 'DELETE') return sendJson(res, 200, discardImportPreview(db, importBatch[1]));
        if (importBatch && req.method === 'GET') {
          const batch = getImportBatch(db, importBatch[1]);
          return batch ? sendJson(res, 200, batch) : sendJson(res, 404, { error: '找不到导入批次。' });
        }
        const transactionMatch = pathname.match(/^\/api\/transactions\/([^/]+)(?:\/(delete|restore))?$/);
        if (transactionMatch && req.method === 'GET' && !transactionMatch[2]) {
          const transaction = getTransaction(db, transactionMatch[1]);
          return transaction ? sendJson(res, 200, transaction) : sendJson(res, 404, { error: '找不到这条交易记录。' });
        }
        if (pathname === '/api/transactions' && req.method === 'GET') return sendJson(res, 200, listTransactions(db, {
          page: searchParams.get('page'), pageSize: searchParams.get('pageSize'), includeDeleted: searchParams.get('includeDeleted') === 'true',
          dateFrom: searchParams.get('dateFrom'), dateTo: searchParams.get('dateTo'), direction: searchParams.get('direction'),
          currency: searchParams.get('currency'), source: searchParams.get('source'), merchant: searchParams.get('merchant'),
          query: searchParams.get('query'), noteQuery: searchParams.get('noteQuery'), categoryIds: searchParams.get('categoryIds') ? searchParams.get('categoryIds').split(',') : [],
          categoryL1Snapshot: searchParams.get('categoryL1Snapshot'), categoryL2Snapshot: searchParams.get('categoryL2Snapshot'),
        }));
        if (pathname === '/api/transactions' && req.method === 'POST') return sendJson(res, 201, createTransaction(db, await readJson(req)));
        if (transactionMatch && req.method === 'PATCH' && !transactionMatch[2]) return sendJson(res, 200, updateTransaction(db, transactionMatch[1], await readJson(req)));
        if (transactionMatch && req.method === 'POST' && transactionMatch[2]) return sendJson(res, 200, setTransactionDeleted(db, transactionMatch[1], transactionMatch[2] === 'delete'));
        return sendJson(res, 404, { error: 'not_found' });
      } catch (error) {
        const status = error.status || (/SQLITE|constraint failed|no such table|database is locked|FOREIGN KEY|UNIQUE constraint|CHECK constraint/i.test(error.message) ? 500 : 400);
        return sendJson(res, status, { error: error.message });
      }
    }

    if (req.method !== 'GET') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'GET' });
      res.end(JSON.stringify({ error: 'method_not_allowed' }));
      return;
    }

    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    const filePath = path.resolve(resolvedPublicRoot, relative);
    if (!filePath.startsWith(resolvedPublicRoot + path.sep) && filePath !== path.join(resolvedPublicRoot, 'index.html')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'content-type': types[path.extname(filePath)] || 'application/octet-stream', 'x-content-type-options': 'nosniff' });
    res.end(fs.readFileSync(filePath));
  };
  handler.getDb = () => activeDb;
  handler.close = () => { if (activeDb) { activeDb.close(); activeDb = null; } };
  return handler;
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('请求内容超过 1 MB 限制。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new Error('请求内容不是有效的 JSON。'); }
}

async function readBuffer(req, maximumBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maximumBytes) throw new Error('账单文件不能超过 15 MB。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve(server.address());
    });
  });
}

if (require.main === module) {
  let server;
  try {
    server = createServer();
  } catch (error) {
    console.error(`个人财务助手启动失败：${error.message}`);
    process.exitCode = 1;
  }
  if (server) {
    listen(server, HOST, PORT).then((address) => {
      console.log(`个人财务助手已启动：http://${HOST}:${address.port}`);
      console.log(`本地数据目录：${DATA_ROOT}`);
    }).catch((error) => {
      console.error(`无法启动本地服务：${error.message}`);
      server.close();
      process.exitCode = 1;
    });
    const shutdown = () => server.close(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }
}

module.exports = { createServer, createRequestHandler, listen, readBuffer, HOST, PORT };
