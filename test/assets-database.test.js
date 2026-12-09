const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {openDatabase,migrate}=require('../app/src/database');
test('V2 migration seeds once, enforces domains/sign/day uniqueness and preserves existing data',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'asset-db-'));const file=path.join(dir,'db.sqlite');
 let db=openDatabase(file);
 try {
 assert.equal(db.prepare('select count(*) n from asset_types').get().n,10);
 db.exec("insert into app_meta(key,value) values('asset-probe','kept');update asset_types set name='现金改名',is_active=0 where id=1;");
 db.close();db=openDatabase(file);
 assert.equal(db.prepare('select count(*) n from asset_types').get().n,10);
 assert.equal(db.prepare('select name from asset_types where id=1').get().name,'现金改名');
 assert.equal(db.prepare("select value from app_meta where key='asset-probe'").get().value,'kept');
 assert.throws(()=>db.exec("insert into asset_items(domain,type_id,name,amount_minor) values('liabilities',1,'bad',0)"));
 assert.throws(()=>db.exec("insert into asset_items(domain,type_id,name,amount_minor) values('assets',1,'bad',-1)"));
 db.exec("insert into asset_snapshots(snapshot_date,confirmed_at) values('2026-12-08','now')");
 assert.throws(()=>db.exec("insert into asset_snapshots(snapshot_date,confirmed_at) values('2026-12-08','now')"));
 assert.equal(db.prepare('pragma integrity_check').get().integrity_check,'ok');
 const mig=path.join(dir,'migrations');fs.mkdirSync(mig);fs.writeFileSync(path.join(mig,'009_failure.sql'),'CREATE TABLE rollback_probe(id); INVALID SQL;');
 assert.throws(()=>migrate(db,mig));assert.equal(db.prepare("select count(*) n from sqlite_master where name='rollback_probe'").get().n,0);
 }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
});
