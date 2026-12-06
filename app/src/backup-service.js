const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase } = require('./database');

const MAX_DAILY_BACKUPS = 30;

function createBackupService({ databasePath, backupDirectory, modelConfigPath }) {
  const dbPath = path.resolve(databasePath);
  const backupDir = path.resolve(backupDirectory);
  const configPath = path.resolve(modelConfigPath);

  function create({ db, type = 'manual', date = new Date().toISOString().slice(0, 10) }) {
    if (!['manual', 'daily'].includes(type)) throw new Error('备份类型无效。');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const suffix = type === 'daily' ? date : `${stamp}-${crypto.randomUUID().slice(0, 8)}`;
    const fileName = `${type}-${suffix}.sqlite`;
    const filePath = path.join(backupDir, fileName);
    if (type === 'daily' && fs.existsSync(filePath)) return list().find((item) => item.fileName === fileName) || { fileName, type, createdAt: date };
    const modelFilePath = `${filePath}.models.json`;
    const manifestPath = `${filePath}.json`;
    db.exec(`VACUUM INTO '${escapeSqlString(filePath)}'`);
    if (fs.existsSync(configPath)) fs.copyFileSync(configPath, modelFilePath);
    else fs.writeFileSync(modelFilePath, JSON.stringify({ activeId: null, models: [] }, null, 2), 'utf8');
    const rowCount = Number(db.prepare('SELECT COUNT(*) AS count FROM transactions').get().count);
    const manifest = { fileName, type, createdAt: new Date().toISOString(), transactionCount: rowCount,
      databaseSha256: sha256(filePath), modelsSha256: sha256(modelFilePath) };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    if (type === 'daily') pruneDaily();
    return { ...manifest, hasModelConfig: modelConfigExists(modelFilePath) };
  }

  function ensureDaily(db, date = new Date().toISOString().slice(0, 10)) {
    fs.mkdirSync(backupDir, { recursive: true });
    const name = `daily-${date}.sqlite`;
    return fs.existsSync(path.join(backupDir, name)) ? list().find((item) => item.fileName === name) : create({ db, type: 'daily', date });
  }

  function list() {
    if (!fs.existsSync(backupDir)) return [];
    return fs.readdirSync(backupDir).filter((name) => /^((daily|manual)-[\w-]+)\.sqlite\.json$/.test(name)).map((name) => {
      try {
        const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, name), 'utf8'));
        const filePath = path.join(backupDir, manifest.fileName);
        const modelsPath = `${filePath}.models.json`;
        const valid = fs.existsSync(filePath) && fs.existsSync(modelsPath) && sha256(filePath) === manifest.databaseSha256 && sha256(modelsPath) === manifest.modelsSha256;
        return { ...manifest, valid, hasModelConfig: valid && modelConfigExists(modelsPath) };
      } catch { return { fileName: name.replace(/\.json$/, ''), valid: false, hasModelConfig: false }; }
    }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function restore({ currentDb, fileName }) {
    const safeName = path.basename(String(fileName || ''));
    if (safeName !== fileName || !/^((daily|manual)-[\w-]+)\.sqlite$/.test(safeName)) throw new Error('备份文件名称无效。');
    const sourcePath = path.join(backupDir, safeName);
    const modelSourcePath = `${sourcePath}.models.json`;
    const manifestPath = `${sourcePath}.json`;
    if (!fs.existsSync(sourcePath) || !fs.existsSync(modelSourcePath) || !fs.existsSync(manifestPath)) throw new Error('找不到完整的备份文件。');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (sha256(sourcePath) !== manifest.databaseSha256 || sha256(modelSourcePath) !== manifest.modelsSha256) throw new Error('备份校验失败，文件可能已损坏。');
    const previewDb = new DatabaseSync(sourcePath, { readOnly: true });
    try {
      const integrity = previewDb.prepare('PRAGMA integrity_check').get();
      if (integrity.integrity_check !== 'ok') throw new Error('备份数据库完整性检查失败。');
      if (Number(previewDb.prepare('PRAGMA user_version').get().user_version) > currentSchemaVersion()) throw new Error('备份数据库版本高于当前应用，不能恢复。');
    } finally { previewDb.close(); }
    const modelData = JSON.parse(fs.readFileSync(modelSourcePath, 'utf8'));
    if (!modelData || !Array.isArray(modelData.models)) throw new Error('备份中的模型配置格式无效。');
    const safety = create({ db: currentDb, type: 'manual' });
    currentDb.close();
    cleanupSidecars(dbPath);
    const tempDbPath = `${dbPath}.${crypto.randomUUID()}.restore`;
    const tempConfigPath = `${configPath}.${crypto.randomUUID()}.restore`;
    const fallbackDbPath = `${dbPath}.${crypto.randomUUID()}.fallback`;
    const fallbackConfigPath = `${configPath}.${crypto.randomUUID()}.fallback`;
    try {
      fs.copyFileSync(sourcePath, tempDbPath);
      fs.copyFileSync(modelSourcePath, tempConfigPath);
      replaceWithFallback(tempDbPath, dbPath, fallbackDbPath);
      replaceWithFallback(tempConfigPath, configPath, fallbackConfigPath);
      const restoredDb = openDatabase(dbPath);
      const integrity = restoredDb.prepare('PRAGMA integrity_check').get();
      if (integrity.integrity_check !== 'ok') { restoredDb.close(); throw new Error('恢复后的数据库完整性检查失败。'); }
      cleanupFallbacks(fallbackDbPath, fallbackConfigPath);
      return { db: restoredDb, safetyBackup: safety.fileName, restoredFrom: safeName,
        transactionCount: Number(restoredDb.prepare('SELECT COUNT(*) AS count FROM transactions').get().count) };
    } catch (error) {
      cleanupSidecars(dbPath);
      if (fs.existsSync(fallbackDbPath)) fs.copyFileSync(fallbackDbPath, dbPath);
      if (fs.existsSync(fallbackConfigPath)) fs.copyFileSync(fallbackConfigPath, configPath);
      const recoveredDb = openDatabase(dbPath);
      cleanupFallbacks(fallbackDbPath, fallbackConfigPath);
      throw Object.assign(new Error(`恢复失败，已保留恢复前的数据：${error.message}`), { recoveredDb, safetyBackup: safety.fileName });
    } finally {
      for (const file of [tempDbPath, tempConfigPath]) if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }

  function pruneDaily() {
    const daily = list().filter((item) => item.type === 'daily').sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    for (const item of daily.slice(MAX_DAILY_BACKUPS)) removeBundle(path.join(backupDir, item.fileName));
  }
  function removeBundle(filePath) { for (const file of [filePath, `${filePath}.models.json`, `${filePath}.json`]) if (fs.existsSync(file)) fs.unlinkSync(file); }
  return { create, ensureDaily, list, restore };
}

function replaceWithFallback(source, target, fallback) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) fs.copyFileSync(target, fallback);
  if (fs.existsSync(target)) fs.unlinkSync(target);
  fs.renameSync(source, target);
}
function cleanupFallbacks(...paths) { for (const file of paths) if (fs.existsSync(file)) fs.unlinkSync(file); }
function cleanupSidecars(filePath) { for (const suffix of ['-wal', '-shm']) { const file = `${filePath}${suffix}`; if (fs.existsSync(file)) fs.unlinkSync(file); } }
function modelConfigExists(filePath) {
  try { const config = JSON.parse(fs.readFileSync(filePath, 'utf8')); return config.models.some((model) => Boolean(model.encryptedApiKey)); } catch { return false; }
}
function sha256(filePath) { return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'); }
function escapeSqlString(value) { return String(value).replaceAll("'", "''"); }
function currentSchemaVersion() {
  const migrations = fs.readdirSync(path.resolve(__dirname, '..', 'migrations')).filter((name) => /^\d{3}_[a-z0-9_-]+\.sql$/i.test(name)).sort();
  return Number(migrations.at(-1)?.slice(0, 3) || 0);
}

module.exports = { MAX_DAILY_BACKUPS, createBackupService };
