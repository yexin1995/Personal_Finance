CREATE TABLE asset_types (
 id INTEGER PRIMARY KEY, domain TEXT NOT NULL CHECK(domain IN ('assets','liabilities')),
 name TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN(0,1)),
 sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(domain,name), UNIQUE(id,domain)
);
CREATE TABLE asset_items (
 id INTEGER PRIMARY KEY, domain TEXT NOT NULL, type_id INTEGER NOT NULL,
 name TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'CNY', amount_minor INTEGER NOT NULL DEFAULT 0,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN(0,1)), note TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(type_id,domain) REFERENCES asset_types(id,domain), UNIQUE(type_id,name),
 CHECK(typeof(amount_minor)='integer' AND abs(amount_minor)<=9007199254740991),
 CHECK((domain='assets' AND amount_minor>=0) OR (domain='liabilities' AND amount_minor<=0))
);
CREATE TABLE asset_snapshots (
 id INTEGER PRIMARY KEY, snapshot_date TEXT NOT NULL UNIQUE, confirmed_at TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE asset_snapshot_items (
 snapshot_id INTEGER NOT NULL REFERENCES asset_snapshots(id) ON DELETE CASCADE,
 asset_item_id INTEGER NOT NULL REFERENCES asset_items(id), domain TEXT NOT NULL,
 type_id INTEGER NOT NULL, type_name_snapshot TEXT NOT NULL, item_name_snapshot TEXT NOT NULL,
 currency TEXT NOT NULL, amount_minor INTEGER NOT NULL,
 PRIMARY KEY(snapshot_id,asset_item_id), FOREIGN KEY(type_id,domain) REFERENCES asset_types(id,domain),
 CHECK((domain='assets' AND amount_minor>=0) OR (domain='liabilities' AND amount_minor<=0))
);
CREATE INDEX asset_items_type ON asset_items(type_id,is_active);
CREATE INDEX asset_snapshot_lookup ON asset_snapshot_items(currency,type_id,asset_item_id,snapshot_id);
INSERT INTO asset_types(domain,name,sort_order) VALUES
 ('assets','现金',0),('assets','银行存款',1),('assets','投资',2),('assets','贵金属',3),
 ('assets','微信',4),('assets','支付宝',5),('assets','应收资产',6),('assets','公积金',7),
 ('liabilities','信用卡',0),('liabilities','支付宝花呗',1);
