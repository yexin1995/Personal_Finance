const VALID_RULE_STATUSES = new Set(['生效', '停用']);

function listCategories(db, { includeInactive = true } = {}) {
  const filter = includeInactive ? '' : 'AND categories.is_active = 1 AND (parent.is_active = 1 OR categories.parent_id IS NULL)';
  return db.prepare(`
    SELECT categories.id,categories.parent_id,categories.name,categories.is_active,categories.sort_order,
           parent.name AS parent_name,parent.is_active AS parent_active,
           CASE WHEN categories.parent_id IS NULL THEN 1 ELSE 0 END AS is_parent
    FROM categories
    LEFT JOIN categories parent ON parent.id=categories.parent_id
    ${filter}
    WHERE categories.domain = 'cashflow' ${filter}
    ORDER BY COALESCE(parent.sort_order,categories.sort_order),categories.parent_id IS NOT NULL,categories.sort_order,categories.id
  `).all();
}

function createCategory(db, { name, parentId = null }) {
  const label = String(name ?? '').trim();
  if (!label || label.length > 50) throw new Error('分类名称需填写，且不超过 50 个字符。');
  let parent = null;
  if (parentId !== null && parentId !== '') {
    parent = db.prepare("SELECT id,parent_id,domain,is_active FROM categories WHERE id=? AND domain='cashflow'").get(Number(parentId));
    if (!parent || parent.parent_id !== null || !parent.is_active) throw new Error('请选择有效且已启用的一级分类。');
  }
  const existing = db.prepare(`SELECT id FROM categories WHERE domain='cashflow' AND COALESCE(parent_id,0)=COALESCE(?,0) AND name=?`).get(parent ? parent.id : null, label);
  if (existing) throw new Error('同一层级下已存在这个分类。');
  const sortOrder = Number(db.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS next FROM categories WHERE domain=\'cashflow\' AND COALESCE(parent_id,0)=COALESCE(?,0)').get(parent ? parent.id : null).next);
  const result = db.prepare("INSERT INTO categories(domain,parent_id,name,is_active,sort_order) VALUES('cashflow',?,?,1,?)").run(parent ? parent.id : null, label, sortOrder);
  return db.prepare('SELECT id,parent_id,name,is_active,sort_order FROM categories WHERE id=?').get(Number(result.lastInsertRowid));
}

function updateCategory(db, categoryId, changes) {
  const current = db.prepare("SELECT id,parent_id,name,is_active,sort_order FROM categories WHERE id=? AND domain='cashflow'").get(Number(categoryId));
  if (!current) throw new Error('找不到这个分类。');
  const name = changes.name === undefined ? current.name : String(changes.name).trim();
  const isActive = changes.is_active === undefined ? current.is_active : Number(Boolean(changes.is_active));
  if (!name || name.length > 50) throw new Error('分类名称需填写，且不超过 50 个字符。');
  if (current.parent_id !== null && isActive === 1) {
    const parent = db.prepare('SELECT is_active FROM categories WHERE id=?').get(current.parent_id);
    if (!parent || !parent.is_active) throw new Error('请先启用该分类所属的一级分类。');
  }
  const duplicate = db.prepare(`SELECT id FROM categories WHERE domain='cashflow' AND COALESCE(parent_id,0)=COALESCE(?,0) AND name=? AND id<>?`).get(current.parent_id, name, current.id);
  if (duplicate) throw new Error('同一层级下已存在这个分类。');
  db.prepare('UPDATE categories SET name=?,is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(name, isActive, current.id);
  return db.prepare('SELECT id,parent_id,name,is_active,sort_order FROM categories WHERE id=?').get(current.id);
}

function listCategoryRules(db, search = '') {
  const query = String(search).trim();
  return db.prepare(`
    SELECT r.id,r.merchant,r.category_id,r.count,r.total_amount_minor,r.status,
           parent.name AS category_l1,child.name AS category_l2,
           parent.is_active AS parent_active,child.is_active AS category_active
    FROM category_rules r
    JOIN categories child ON child.id=r.category_id
    JOIN categories parent ON parent.id=child.parent_id
    WHERE (?='' OR r.merchant LIKE '%'||?||'%')
    ORDER BY r.merchant COLLATE NOCASE,r.count DESC,r.id DESC
  `).all(query, query);
}

function saveCategoryRule(db, { id, merchant, categoryId, status = '生效' }) {
  const merchantName = String(merchant ?? '').trim();
  if (!merchantName || merchantName.length > 200) throw new Error('商户名称需填写，且不超过 200 个字符。');
  if (!VALID_RULE_STATUSES.has(status)) throw new Error('分类规则状态无效。');
  const category = db.prepare(`SELECT id,parent_id FROM categories WHERE id=? AND domain='cashflow' AND parent_id IS NOT NULL`).get(Number(categoryId));
  if (!category) throw new Error('商户规则必须关联一个有效的二级分类。');
  if (id) {
    const result = db.prepare('UPDATE category_rules SET merchant=?,category_id=?,status=? WHERE id=?').run(merchantName, category.id, status, Number(id));
    if (result.changes === 0) throw new Error('找不到这条分类规则。');
    return db.prepare('SELECT * FROM category_rules WHERE id=?').get(Number(id));
  }
  const existing = db.prepare('SELECT id FROM category_rules WHERE merchant=? AND category_id=? ORDER BY id DESC LIMIT 1').get(merchantName, category.id);
  if (existing) {
    db.prepare('UPDATE category_rules SET status=? WHERE id=?').run(status, existing.id);
    return db.prepare('SELECT * FROM category_rules WHERE id=?').get(existing.id);
  }
  const result = db.prepare('INSERT INTO category_rules(merchant,category_id,count,total_amount_minor,status) VALUES(?,?,0,0,?)').run(merchantName, category.id, status);
  return db.prepare('SELECT * FROM category_rules WHERE id=?').get(Number(result.lastInsertRowid));
}

function matchCategoryRule(db, merchant) {
  const value = String(merchant ?? '').trim();
  if (!value) return null;
  return db.prepare(`
    SELECT r.id,r.merchant,r.category_id,r.count,
           parent.name AS category_l1,child.name AS category_l2
    FROM category_rules r
    JOIN categories child ON child.id=r.category_id
    JOIN categories parent ON parent.id=child.parent_id
    WHERE r.merchant=? AND r.status='生效' AND child.is_active=1 AND parent.is_active=1
    ORDER BY r.count DESC,r.id DESC LIMIT 1
  `).get(value) || null;
}

function deleteCategory(db, categoryId) {
  const id = Number(categoryId);
  db.exec('BEGIN IMMEDIATE');
  try {
    const category = db.prepare("SELECT c.id,c.name,p.name AS parent_name FROM categories c LEFT JOIN categories p ON p.id=c.parent_id WHERE c.id=? AND c.domain='cashflow'").get(id);
    if (!category) throw new Error('找不到该分类。');
    const parentName = category.parent_name ?? category.name;
    const childName = category.parent_name === null ? '' : category.name;
    if (db.prepare('SELECT 1 FROM categories WHERE parent_id=? LIMIT 1').get(id)) throw new Error('请先处理下属分类，再删除该分类。');
    if (db.prepare("SELECT 1 FROM transactions WHERE category_id=? OR (category_id IS NULL AND category_l1_snapshot=? AND COALESCE(category_l2_snapshot,'')=?) LIMIT 1").get(id,parentName,childName)) {
      throw new Error('该分类仍有交易记录，请先调整这些记录的分类。');
    }
    const pending = db.prepare("SELECT i.transaction_json FROM import_batch_items i JOIN import_batches b ON b.id=i.batch_id WHERE b.status='preview'").all();
    if (pending.some(row => {
      const tx = JSON.parse(row.transaction_json);
      return tx && (Number(tx.categoryId ?? tx.category_id) === id || (tx.category_l1 === parentName && (tx.category_l2 || '') === childName));
    })) throw new Error('该分类仍被待导入账单使用，请先调整导入分类。');
    if (db.prepare("SELECT 1 FROM category_rules WHERE category_id=? AND status<>'停用' LIMIT 1").get(id)) {
      throw new Error('该分类仍有生效的分类规则，请先迁移或停用规则。');
    }
    const removedRules = db.prepare("DELETE FROM category_rules WHERE category_id=? AND status='停用'").run(id).changes;
    db.prepare('DELETE FROM categories WHERE id=?').run(id);
    db.exec('COMMIT');
    return { deleted: true, removedRules };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = { createCategory, deleteCategory, listCategories, listCategoryRules, matchCategoryRule, saveCategoryRule, updateCategory };
