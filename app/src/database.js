const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { mergeTransactionNote } = require('./transaction-notes');

const DEFAULT_MIGRATIONS = path.resolve(__dirname, '..', 'migrations');

function openDatabase(databasePath, migrationsDirectory = DEFAULT_MIGRATIONS) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA journal_mode = WAL;');
    migrate(db, migrationsDirectory);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function migrate(db, migrationsDirectory = DEFAULT_MIGRATIONS) {
  const version = Number(db.prepare('PRAGMA user_version').get().user_version);
  const migrations = fs.readdirSync(migrationsDirectory)
    .filter((name) => /^\d{3}_[a-z0-9_-]+\.sql$/i.test(name))
    .sort();
  const latestVersion = migrations.length ? Number(migrations.at(-1).slice(0, 3)) : 0;
  if (version > latestVersion) {
    throw new Error(`数据库版本 ${version} 高于当前应用支持版本 ${latestVersion}。请使用更新版本的应用打开。`);
  }
  for (const migration of migrations) {
    const migrationVersion = Number(migration.slice(0, 3));
    if (migrationVersion <= version) continue;
    const sql = fs.readFileSync(path.join(migrationsDirectory, migration), 'utf8');
    db.exec('BEGIN IMMEDIATE;');
    try {
      if (migration === '005_merge_transaction_notes.sql') db.function('merge_transaction_note', { deterministic: true }, mergeTransactionNote);
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${migrationVersion};`);
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw new Error(`数据库迁移 ${migration} 失败：${error.message}`, { cause: error });
    }
  }
}

module.exports = { openDatabase, migrate };
