// Offline DOM acceptance harness for environments where browser loopback is blocked.
// Uses production UI and real service-generated fixtures; API tests cover transport/write validation.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { openDatabase } = require('../app/src/database');
const a = require('../app/src/asset-service');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-ui-fixtures-'));
const db = openDatabase(path.join(dir, 'fixture.sqlite'));
a.saveItem(db, { type_id: 1, name: '现金测试' });
a.saveItem(db, { type_id: 9, name: '信用卡测试' });
let c = a.context(db);
a.saveSnapshot(db, { ...c, items: c.items.map((i,n) => ({ id:i.id, amount:n?'6000':'92000' })) });
const fixture = { types:a.types(db), items:a.items(db), context:a.context(db), overview:a.overview(db), history:a.history(db), trend:a.trend(db) };
fixture.detail = a.detail(db, fixture.history.items[0].id);
c = a.context(db);
a.saveSnapshot(db, { ...c, overwrite:true, items:c.items.map(i => ({id:i.id,amount:'0'})) });
fixture.zero = { overview:a.overview(db), context:a.context(db), trend:a.trend(db) };
db.close();
fs.rmSync(dir, { recursive:true, force:true });
const ui = fs.readFileSync(path.join(__dirname, '../app/public/assets.js'), 'utf8');
const shell = fs.readFileSync(path.join(__dirname, '../app/public/ui-shell.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../app/public/styles.css'), 'utf8');
const run = async function () {
  const out = document.querySelector('#results');
  const results=[];
  function check(value, text) { if(!value) throw new Error(text); results.push(text); out.textContent=results.map(x=>'PASS '+x).join('\n'); }
  const root=document.querySelector('#page-root');
  let writes=0, failNext=false, confirmed=false, zero=false, captured, emptyContext=false, toggled, lastTrendUrl='',lastHistoryUrl='',deletes=0,oldBackend=false;
  window.confirm=()=>confirmed;
  window.fetch=async(url,options)=>{
    if(url==='/api/health')return {ok:true,json:async()=>({assetSnapshotDelete:!oldBackend})};
    if(url.startsWith('/api/assets/trend?'))lastTrendUrl=url;
    if(url.startsWith('/api/assets/history?'))lastHistoryUrl=url;
    let key=url.split('/api/assets/')[1].split('?')[0];
    if(key==='context'&&emptyContext)return {ok:true,json:async()=>({...fixture.context,items:[]})};
    if(options?.method==='POST'&&key==='snapshots') {
      writes++;captured=JSON.parse(options.body);
      if(failNext){failNext=false;return {ok:false,json:async()=>({error:'模拟写入失败'})};}
      zero=true;return {ok:true,json:async()=>({id:1})};
    }
    if(options?.method==='PATCH'&&/^(types|items)\/\d+$/.test(key)){
      toggled={key,body:JSON.parse(options.body)};
      return {ok:true,json:async()=>({})};
    }
    if(options?.method==='DELETE'&&key.startsWith('snapshots/')){deletes++;return {ok:true,json:async()=>({id:1})};}
    if(key.startsWith('snapshots/'))key='detail';
    return {ok:true,json:async()=>zero&&fixture.zero[key]?fixture.zero[key]:fixture[key]};
  };
  const wait=()=>new Promise(r=>setTimeout(r,80));
  try {
    await AssetUi.mount(root,'assets');
    check(root.textContent.includes('86,000.00'),'总览净资产正确');
    check(!root.textContent.includes('暂无快照，请更新资产')&&!root.textContent.includes('资产项目 1'),'截图红框中的提示与项目数量已移除');
    check(root.querySelectorAll('#asset-cards .summary-card').length===3,'资产汇总复用收支概览三卡片');
    check(!root.querySelector('#asset-currency'),'资产概览不显示币种筛选');
    check(root.querySelectorAll('.asset-ring').length===2,'类型与项目两个圆环');
    check(parseFloat(getComputedStyle(root.querySelector('.asset-summary-grid')).marginBottom)>=20,'总览模块上下留白');
    check(parseFloat(getComputedStyle(root.querySelector('.asset-structure')).columnGap)>=16,'两个结构图之间留白');
    check(root.querySelectorAll('.asset-structure .donut-panel').length===2,'圆环使用收支概览图表卡片');
    const trendForm=root.querySelector('#asset-trend-filter');
    trendForm.querySelector('.month-range-trigger').click();
    check(!trendForm.querySelector('.month-picker-popover').hidden&&trendForm.querySelectorAll('[data-month]').length===12,'趋势筛选使用连续月份面板');
    trendForm.querySelector('[data-month="2026-01"]').click();trendForm.querySelector('[data-month="2026-03"]').click();
    check(trendForm.elements.from.value==='2026-01'&&trendForm.elements.to.value==='2026-03'&&trendForm.querySelector('.month-picker-popover').hidden,'月份范围两次选择包含中间月份');
    trendForm.requestSubmit();await wait();
    check(lastTrendUrl.includes('from=2026-01')&&lastTrendUrl.includes('to=2026-03'),'月份范围实际传入趋势查询');
    root.querySelector('#asset-clear-trend').click();await wait();
    check(!trendForm.elements.from.value&&!trendForm.elements.to.value,'清除筛选同步清空月份范围');
    root.querySelector('[data-domain=liabilities]').click();
    check(root.querySelector('#asset-structure-title').textContent==='负债结构','点击负债卡片切换圆环');
    emptyContext=true;root.querySelector('#asset-update').click();await wait();
    check(document.querySelector('dialog [type=submit]').disabled,'无项目时禁止保存空快照');
    document.querySelector('dialog [data-close]').click();emptyContext=false;
    root.querySelector('#asset-update').click();await wait();
    let dialog=document.querySelector('dialog');
    check(parseFloat(getComputedStyle(dialog.querySelector('.filter-actions')).columnGap)>=12,'弹窗操作按钮之间留白');
    check(parseFloat(getComputedStyle(dialog.querySelector('#asset-dialog-new')).marginBottom)>=16,'弹窗新增按钮与项目列表留白');
    check(dialog.querySelector('[data-amount="2"]').value==='6000.00','负债输入框回填正数');
    dialog.querySelector('[data-amount="1"]').value='0';
    dialog.querySelector('form').requestSubmit();await wait();
    check(writes===0&&dialog.open,'取消覆盖不提交并保留编辑');
    confirmed=true;failNext=true;
    dialog.querySelector('form').requestSubmit();await wait();
    check(dialog.open&&dialog.textContent.includes('模拟写入失败'),'失败提示且保留面板');
    check(dialog.querySelector('[data-amount="1"]').value==='0','失败保留未提交金额');
    dialog.querySelectorAll('[data-amount]').forEach(e=>e.value='0');
    dialog.querySelector('form').requestSubmit();await wait();
    check(!document.querySelector('dialog'),'成功保存关闭面板');
    check(captured.items.every(i=>i.amount==='0')&&captured.overwrite,'全零金额和覆盖确认完整提交');
    check(root.querySelector('#asset-cards .summary-card--balance strong').textContent==='¥0.00','成功后刷新总览');
    await AssetUi.mount(root,'asset-history');
    check(root.textContent.includes('查看详情'),'历史列表详情入口可见');
    check(root.querySelector('.page-heading .settings-back')?.nextElementSibling?.tagName==='H1','返回资产概览按钮位于标题上方');
    const deleteButton=root.querySelector('[data-delete-snapshot]');oldBackend=true;deleteButton.click();await wait();check(root.querySelector('#asset-delete-status').textContent.includes('旧版本')&&deletes===0,'旧后台显示重启提示且不提交删除');oldBackend=false;confirmed=false;deleteButton.click();await wait();check(deletes===0,'取消删除保留快照');confirmed=true;deleteButton.click();await wait();check(deletes===1,'确认后调用快照删除接口');
    check(root.querySelector('#asset-history-filter .month-picker-grid')&&root.querySelector('.transaction-pagination'),'历史快照复用月份筛选和交易列表分页样式');
    const historyFilter=root.querySelector('#asset-history-filter');historyFilter.querySelector('.month-range-trigger').click();historyFilter.querySelector('[data-month="2026-01"]').click();historyFilter.querySelector('[data-month="2026-02"]').click();historyFilter.requestSubmit();await wait();
    check(lastHistoryUrl.includes('from=2026-01')&&lastHistoryUrl.includes('to=2026-02'),'历史快照连续月份实际传入查询');
    location.hash='#/asset-detail/1';await AssetUi.mount(root,'asset-detail');
    check(root.textContent.includes('信用卡测试')&&root.textContent.includes('-¥6,000.00'),'历史详情保留原始负债金额');
    check(!root.querySelector('#asset-history-filter .month-picker-grid')&&!root.querySelector('#asset-history-filter [name=currency]')&&root.querySelector('#asset-detail-table.table-state'),'详情去除月份和币种筛选并保留表格样式');
    check(root.querySelector('.page-heading .settings-back')?.nextElementSibling?.tagName==='H1','返回快照列表按钮位于标题上方');
    const detailFilter=root.querySelector('#asset-history-filter');detailFilter.elements.domain.value='liabilities';detailFilter.elements.domain.dispatchEvent(new Event('change'));
    check(detailFilter.elements.type_id.options.length===2&&detailFilter.elements.item_id.options.length===2,'详情按资产负债联动类型与项目');
    root.querySelector('#asset-clear-history').click();
    check(!detailFilter.elements.domain.value&&detailFilter.elements.type_id.options.length===3,'详情清除筛选恢复全部类型');
    await AssetUi.mount(root,'asset-types');
    check(root.querySelectorAll('.category-tree-parent').length===10,'类型树展示全部预设类型');
    check(!root.querySelector('.asset-manage-panel').textContent.includes('¥')&&!root.querySelector('.asset-manage-panel').textContent.includes('确认金额'),'类型和项目不展示金额');
    check(root.querySelector('.asset-manage-panel .category-tree-row .status-pill.active')!==null,'类型使用分类管理的树形卡片与状态标签');
    check(parseFloat(getComputedStyle(root.querySelector('.section-toolbar .asset-row-actions')).columnGap)>=12,'类型管理新增按钮之间留白');
    check(parseFloat(getComputedStyle(root.querySelector('.category-tree-children .asset-row-actions')).columnGap)>=12,'项目编辑与停用按钮之间留白');
    const typeRow=root.querySelector('[data-asset-collapse="1"]');
    typeRow.click();
    check(root.querySelector('[data-asset-children="1"]').hidden&&typeRow.getAttribute('aria-expanded')==='false','点击类型行可收起项目');
    typeRow.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    check(!root.querySelector('[data-asset-children="1"]').hidden&&typeRow.getAttribute('aria-expanded')==='true','键盘可展开类型项目');
    root.querySelector('[data-item-edit="1"]').click();await wait();
    check(document.querySelector('dialog')?.textContent.includes('编辑项目'),'树形项目编辑入口可用');
    document.querySelector('dialog [data-close]').click();
    root.querySelector('[data-type-toggle="1"]').click();await wait();
    check(toggled?.key==='types/1'&&toggled.body.is_active===false,'类型停用操作仍能提交');
    await AssetUi.mount(root,'assets');
    out.textContent+='\nALL '+results.length+' BROWSER CHECKS PASSED';
    document.title='PASS asset browser checks';
  } catch(e) {out.textContent+='\nFAIL '+e.stack;document.title='FAIL asset browser checks';}
};
const output=path.resolve(__dirname,'../app/tmp/assets-browser-acceptance.html');
fs.mkdirSync(path.dirname(output),{recursive:true});
fs.writeFileSync(output,`<!doctype html><meta charset="utf-8"><title>资产浏览器测试</title><style>${css}</style><h1>资产 UI 验收（隔离数据）</h1><pre id="results" role="status"></pre><div id="toast"></div><div id="page-root"></div><script>const fixture=${JSON.stringify(fixture)};${shell}\n${ui}\n(${run.toString()})();</script>`);
console.log(output);
