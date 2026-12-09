(function exposeFinanceUi(scope) {
  const pages = {
    assets: { title: '资产概览', description: '维护资产和负债，查看每日确认快照。' },
    'asset-types': { title: '类型管理', description: '维护资产与负债类型及项目。' },
    'asset-history': { title: '历史快照', description: '查看每日确认的资产状态。' },
    'asset-detail': { title: '快照详情', description: '查看历史项目金额。' },
    overview: { title: '收支概览', description: '按周期查看收入、支出和分类分布。' },
    transactions: { title: '交易记录', description: '查看、筛选和维护账本中的交易。' },
    import: { title: '导入账单', description: '导入微信或支付宝账单，并在确认后记入账本。' },
    categories: { title: '分类管理', description: '维护收支分类' },
    settings: { title: '设置', description: '管理模型 API 配置和本地数据备份。' },
  };

  function resolveRoute(hash) {
    const key = String(hash || '').replace(/^#\/?/, '').split('/')[0];
    return Object.hasOwn(pages, key) ? key : 'overview';
  }

  function renderPage(route) {
    const current = pages[pages[route] ? route : 'overview'];
    const body = {
      overview: '<div class="page-placeholder-grid"><section class="panel"><h2>收入与支出</h2><div class="empty-state">统计内容将在收支统计阶段接入。</div></section><section class="panel"><h2>分类汇总</h2><div class="empty-state">分类汇总将在收支统计阶段接入。</div></section></div>',
      transactions: '<section class="panel transaction-panel"><form id="transaction-filter"><div class="filter-grid"><label>开始日期<input type="date" name="dateFrom"></label><label>结束日期<input type="date" name="dateTo"></label><label>收支方向<select name="direction"><option value="">全部</option><option>收入</option><option>支出</option><option>不计入收支</option></select></label><label>币种<input name="currency" maxlength="3" placeholder="全部"></label><label>来源<input name="source" placeholder="微信、支付宝等"></label><label>商户<input name="merchant" placeholder="搜索商户"></label><label>备注搜索<input name="noteQuery" type="search" placeholder="输入部分备注"></label><label>分类（可多选）<select name="categoryIds" id="transaction-category-filter" multiple size="3"></select></label><label class="checkbox-label"><input type="checkbox" name="includeDeleted">查看已删除记录</label></div><div class="filter-actions"><button class="primary-button" type="submit">筛选</button><button class="secondary-button" id="clear-transaction-filters" type="button">清除筛选</button></div></form><div class="table-toolbar"><span id="transaction-count">正在加载交易…</span><label>每页<select id="transaction-page-size"><option>10</option><option selected>20</option><option>30</option><option>50</option><option>100</option></select>条</label></div><div id="transaction-list" class="table-state">正在加载…</div><div class="pagination"><button id="transaction-prev" class="secondary-button" type="button">上一页</button><span id="transaction-page-label">第 1 页</span><button id="transaction-next" class="secondary-button" type="button">下一页</button></div></section>',
      import: '<section class="panel page-placeholder"><h2>账单文件</h2><div class="upload-placeholder">拖动账单文件到这里，或选择文件上传</div><p class="muted">支持微信 CSV/XLSX、支付宝 CSV</p></section>',
      categories: '<section class="panel category-panel"><div class="section-toolbar"><h2>收支分类</h2><button class="primary-button" id="new-category" type="button">＋ 新增分类</button></div><form id="category-form" class="inline-form" hidden><label>分类名称<input id="category-name" maxlength="50" required></label><label>上级分类<select id="category-parent"><option value="">作为一级分类</option></select></label><button class="primary-button" type="submit">保存分类</button><button class="text-button" id="cancel-category" type="button">取消</button></form><div id="category-list" class="table-state">正在加载分类…</div></section>',
      settings: '<section class="panel page-placeholder"><h2>大模型与本地数据</h2><div class="settings-links"><button class="secondary-button" type="button" data-settings-tab="models">模型 API 配置</button><button class="secondary-button" type="button" data-settings-tab="backup">本地备份与恢复</button></div><div class="empty-state" id="settings-content">选择一项设置。</div></section>',
    }[pages[route] ? route : 'overview'];
    return `<div class="page-heading"><div><p class="eyebrow">个人账本</p><h1>${current.title}</h1><p class="muted">${current.description}</p></div>${route === 'transactions' || route === 'overview' ? '<button class="primary-button" id="add-transaction" type="button" disabled>＋ 记一笔</button>' : ''}</div>${body}`;
  }

  function routeTitle(route) { return pages[route]?.title || pages.overview.title; }
  const api = { pages, resolveRoute, renderPage, routeTitle };
  scope.FinanceUi = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
