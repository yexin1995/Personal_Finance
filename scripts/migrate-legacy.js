const path = require('node:path');
const { migrateLegacy } = require('../app/src/legacy-migration');

const root = path.resolve(__dirname, '..');
try {
  const result = migrateLegacy({
    databasePath: path.join(root, 'app', 'data', 'finance.sqlite'),
    ledgerPath: path.join(root, 'bookkeeping', 'personal_ledger.csv'),
    rulesPath: path.join(root, 'bookkeeping', 'rules', 'category_rules.csv'),
    snapshotDirectory: path.join(root, 'app', 'data', 'migration-originals'),
    reportPath: path.join(root, 'app', 'data', 'migration-report.json'),
  });
  console.log(result.alreadyMigrated ? '历史数据已迁移，当前源文件与已迁移版本一致。' : '历史数据迁移完成。');
  console.log(JSON.stringify(result.summary, null, 2));
} catch (error) {
  console.error(`历史数据迁移失败：${error.message}`);
  process.exitCode = 1;
}
