(function startApplication() {
  const ui = window.FinanceUi;
  const root = document.querySelector('#page-root');
  const breadcrumb = document.querySelector('#breadcrumb');
  let serviceAvailable = false;
  const transactionState = { page: 1, pageSize: 20 };
  let statisticsRequest = 0;
  let overviewAmountsVisible = false;

  function renderRoute() {
    root.querySelector('.trend-panel')?.onpointerleave?.();
    const route = ui.resolveRoute(window.location.hash);
    root.classList.toggle('asset-page', ['assets','asset-types','asset-history','asset-detail'].includes(route));
    if (['assets','asset-types','asset-history','asset-detail'].includes(route)) {
      document.querySelectorAll('.nav-item').forEach(link => link.classList.toggle('selected', link.dataset.route === route));
      breadcrumb.textContent = '资产管理 / ' + ui.routeTitle(route);
      window.AssetUi.mount(root, route);
      return;
    }
    root.innerHTML = ui.renderPage(route);
    if (route === 'overview') { overviewAmountsVisible = false; root.innerHTML = renderOverviewPage(); }
    if (route === 'transactions') root.innerHTML = renderTransactionsPage();
    if (route === 'categories') { root.querySelector('.page-heading .eyebrow')?.remove(); root.querySelector('.page-heading .muted')?.remove(); }
    if (route === 'import') root.innerHTML = renderImportPage();
    if (route === 'settings') root.innerHTML = renderSettingsPage();
    breadcrumb.innerHTML = `日常记账 <span>/</span> ${ui.routeTitle(route)}`;
    document.querySelectorAll('.nav-item').forEach((link) => {
      const active = link.dataset.route === route;
      link.classList.toggle('selected', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    document.querySelectorAll('.primary-button').forEach((button) => { button.disabled = !serviceAvailable; });
    document.querySelector('#settings-button').setAttribute('aria-current', route === 'settings' ? 'page' : 'false');
    root.querySelectorAll('[data-settings-tab]').forEach((button) => button.addEventListener('click', () => {
      const section = button.dataset.settingsTab === 'models' ? '模型 API 配置' : '本地备份与恢复';
      document.querySelector('#settings-content').textContent = `${section}将在对应开发阶段接入。`;
    }));
    if (route === 'categories') loadCategoryManagement();
    if (route === 'transactions') loadTransactions();
    if (route === 'overview') { root.querySelector('#overview-visibility').onclick = () => { overviewAmountsVisible = !overviewAmountsVisible; const control = root.querySelector('#overview-visibility'); control.setAttribute('aria-pressed', String(overviewAmountsVisible)); control.setAttribute('aria-label', overviewAmountsVisible ? '隐藏金额' : '显示金额'); control.title = overviewAmountsVisible ? '隐藏金额' : '显示金额'; root.querySelector('#stats-content').hidden = true; loadStatistics(); }; loadStatistics(); }
    if (route === 'settings') loadModelManagement();
    if (route === 'import') { bindImportUpload(); }
    root.querySelectorAll('#add-transaction').forEach((button) => { button.addEventListener('click', () => openTransactionDialog()); });
    root.querySelectorAll('#overview-import').forEach((button) => { button.addEventListener('click', openImportDialog); });
  }

  function moneyText(minor, currency) {
    if (ui.resolveRoute(window.location.hash) === 'overview' && !overviewAmountsVisible) return '****';
    const value = (Number(minor || 0) / 100).toFixed(2);
    return currency === 'CNY' ? `¥${value}` : `${currency} ${value}`;
  }

  function notify(message) {
    const target = document.querySelector('#toast');
    target.textContent = message;
    window.setTimeout(() => { if (target.textContent === message) target.textContent = ''; }, 2500);
  }


  function initMonthRangePicker(container, fromInput, toInput, label, defaultFrom, defaultTo) {
    if (!fromInput.value) fromInput.value = defaultFrom;
    if (!toInput.value) toInput.value = defaultTo;
    const trigger = container.querySelector('.month-range-trigger');
    const panel = container.querySelector('.month-range-popover');
    const yearText = container.querySelector('[data-picker-year]');
    const grid = container.querySelector('[data-month-grid]');
    const hint = container.querySelector('[data-range-hint]');
    let visibleYear = Number((fromInput.value || toInput.value).slice(0, 4));
    let draftStart = '';
    const format = value => { const [year, month] = value.split('-'); return year + '年' + Number(month) + '月'; };
    const paintLabel = () => { label.textContent = fromInput.value && toInput.value ? format(fromInput.value) + ' 至 ' + format(toInput.value) : '选择连续月份'; };
    const monthKey = month => visibleYear + '-' + String(month).padStart(2, '0');
    const render = () => {
      yearText.textContent = visibleYear + '年';
      grid.innerHTML = Array.from({length:12},(_,i)=>i+1).map(month=>{
        const key=monthKey(month),start=draftStart||fromInput.value,end=draftStart?'':toInput.value;
        const low=start&&end?(start<end?start:end):start,high=start&&end?(start>end?start:end):start;
        const classes=['month-picker-item'];if(key===low)classes.push('range-start');if(key===high&&high!==low)classes.push('range-end');if(low&&high&&key>low&&key<high)classes.push('in-range');
        return '<button type="button" class="'+classes.join(' ')+'" data-month="'+key+'">'+month+'月</button>';
      }).join('');
      grid.querySelectorAll('[data-month]').forEach(button=>button.onclick=()=>{
        const picked=button.dataset.month;
        if(!draftStart){draftStart=picked;hint.textContent='再选择结束月份，自动包含中间月份';}
        else{const start=draftStart< picked?draftStart:picked,end=draftStart<picked?picked:draftStart;fromInput.value=start;toInput.value=end;draftStart='';paintLabel();panel.hidden=true;trigger.setAttribute('aria-expanded','false');hint.textContent='先选择开始月份，再选择结束月份';container.onmonthrangechange?.({from:start,to:end});}
        render();
      });
    };
    paintLabel();render();
    trigger.onclick=()=>{panel.hidden=!panel.hidden;trigger.setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden){draftStart='';hint.textContent='先选择开始月份，再选择结束月份';render();}};
    container.querySelector('[data-year-prev]').onclick=()=>{visibleYear--;render();};container.querySelector('[data-year-next]').onclick=()=>{visibleYear++;render();};
  }

  function renderImportPage() {
    return `<section class="panel import-panel" id="import-upload-panel"><h2>选择账单文件</h2><input id="import-file" type="file" accept=".csv,.xlsx" multiple hidden><div id="import-drop-zone" class="upload-placeholder" role="button" tabindex="0"><div><strong>拖动账单文件到这里</strong><br><span>或者点击选择文件</span></div></div><p class="muted">支持微信 CSV、XLSX 和支付宝 CSV；单个文件不超过 15 MB。</p><div id="import-file-queue"></div><div class="import-parse-actions"><button id="parse-import-files" class="primary-button" type="button" disabled>开始解析</button></div></section><section class="panel import-processing" id="import-processing" hidden tabindex="-1"><span class="loading-spinner" aria-hidden="true"></span><p id="import-status" role="status"></p></section><div id="import-reviews" hidden></div>`;
  }

  function renderOverviewPage() {
    return `<div class="page-heading"><div><h1>收支概览</h1></div><div class="overview-actions"><button class="secondary-button amount-visibility-button" id="overview-visibility" type="button" aria-label="显示金额" aria-pressed="false" title="显示金额"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="3"/><path class="visibility-slash" d="M3 21 21 3"/></svg></button><button class="secondary-button" id="overview-import" type="button">导入</button><button class="secondary-button" id="stats-ai-analyze" type="button">AI 分析</button><button class="primary-button" id="add-transaction" type="button" disabled>+ 记一笔</button></div></div>
      <section class="panel stats-controls"><label>统计维度<select id="stats-period"><option value="week">周</option><option value="month" selected>月</option><option value="quarter">季</option><option value="year">年</option></select></label><div class="month-range" id="stats-month-range"><button type="button" class="month-range-trigger" aria-expanded="false"><span id="stats-month-label"></span><span aria-hidden="true">▾</span></button><div class="month-range-popover month-picker-popover" hidden><div class="month-picker-header"><button class="icon-button" type="button" data-year-prev aria-label="上一年">‹</button><strong data-picker-year></strong><button class="icon-button" type="button" data-year-next aria-label="下一年">›</button></div><div class="month-picker-grid" data-month-grid></div><p class="month-picker-hint" data-range-hint>先选择开始月份，再选择结束月份</p></div><input id="stats-month-from" type="hidden"><input id="stats-month-to" type="hidden"></div><label>一级分类<select id="stats-category-l1"><option value="">全部</option></select></label><label>二级分类<select id="stats-category-l2" disabled><option value="">全部</option></select></label><button class="primary-button" id="stats-refresh" type="button">筛选</button><button class="secondary-button" id="stats-clear" type="button">清除筛选</button></section>
      <div id="stats-loading" class="stats-loading" role="status" aria-live="polite" hidden><span class="loading-spinner" aria-hidden="true"></span><span>正在加载统计</span></div><div id="stats-error" class="stats-error" role="alert" hidden></div><div id="stats-content" hidden></div>`;
  }

  function confirmStopImport() {
    const confirmation = document.createElement('dialog');
    confirmation.className = 'import-stop-dialog';
    confirmation.setAttribute('aria-labelledby', 'import-stop-title');
    confirmation.innerHTML = '<form method="dialog"><h2 id="import-stop-title">确认是否停止导入？</h2><div class="dialog-actions"><button class="secondary-button" type="submit" value="cancel" autofocus>取消</button><button class="primary-button" type="submit" value="confirm">确认</button></div></form>';
    document.body.append(confirmation);
    return new Promise(resolve => {
      confirmation.addEventListener('close', () => {
        const confirmed = confirmation.returnValue === 'confirm';
        confirmation.remove();
        resolve(confirmed);
      }, { once: true });
      confirmation.showModal();
    });
  }

  function openImportDialog() {
    const dialog = document.createElement('dialog');
    dialog.className = 'import-dialog';
    dialog.innerHTML = `<div class="dialog-heading import-dialog-header"><div><h2>\u5bfc\u5165\u8d26\u5355</h2><p class="muted">\u4e0a\u4f20\u540e\u5148\u9884\u89c8\u548c\u786e\u8ba4\uff0c\u786e\u8ba4\u524d\u4e0d\u4f1a\u5199\u5165\u6b63\u5f0f\u8d26\u672c\u3002</p></div><button class="icon-button" type="button" aria-label="\u5173\u95ed" data-close-import>×</button></div><div class="import-dialog-body">${renderImportPage()}</div>`;
    dialog.querySelector('.page-heading')?.remove();
    document.body.append(dialog);
    const session = { batchIds: new Set(), closing: false, hasStartedParsing: false, parsing: null, confirmations: new Set(), classification: new Map() };
    const closeButton = dialog.querySelector('[data-close-import]');
    const close = () => {
      if (session.closing) return;
      session.closing = true;
      dialog.close();
      void discardClosedImport(session);
    };
    let confirmingStop = false;
    closeButton.onclick = async () => {
      if (session.closing || confirmingStop) return;
      if (!session.parsing && session.batchIds.size === 0) return close();
      confirmingStop = true;
      try {
        if (await confirmStopImport()) close();
      } finally {
        confirmingStop = false;
      }
    };
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      if (!session.hasStartedParsing) void close();
    });
    dialog.addEventListener('click', event => {
      if (event.target === dialog && !session.hasStartedParsing) void close();
    });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
    bindImportUpload(dialog, session);
  }

  async function discardClosedImport(session) {
    // Wait for requests that may still create a preview or confirm it.
    await Promise.allSettled([session.parsing, ...session.confirmations]);
    await Promise.all([...session.batchIds].map(async id => {
      const url = '/api/imports/' + encodeURIComponent(id);
      for (const delay of [0, 400, 1200]) {
        if (delay) await new Promise(resolve => window.setTimeout(resolve, delay));
        try {
          await apiRequest(url, { method: 'DELETE', keepalive: true });
          session.batchIds.delete(id);
          return;
        } catch {
          // Retry transient failures without interrupting the next operation.
        }
      }
      console.warn('未能在后台清理已关闭的导入预览。');
    }));
  }

  function renderSettingsPage() {
    return `<div class="page-heading"><div><a class="secondary-button settings-back" href="#/overview">← 返回收支概览</a><h1>设置</h1><p class="muted">管理本机使用的大模型 API 配置。</p></div></div><section class="panel model-settings-panel"><div class="section-toolbar"><div><h2>模型 API 配置</h2><p class="muted">API Key 加密保存在本机，不会显示在配置列表或页面源码中。</p></div><button id="preset-deepseek" class="secondary-button" type="button">填写 DeepSeek 示例</button></div><form id="model-form" class="model-form"><input name="id" type="hidden"><label>配置名称<input name="name" maxlength="60" required placeholder="例如：DeepSeek"></label><label>API 地址<input name="baseUrl" type="url" required placeholder="https://api.deepseek.com/v1"></label><label>模型名称<input name="model" maxlength="120" required placeholder="deepseek-chat"></label><label>API Key<input name="apiKey" type="password" autocomplete="new-password" placeholder="新增时必填；编辑时留空保留原 Key"></label><div class="model-form-actions"><button class="primary-button" type="submit">保存配置</button><button id="cancel-model-edit" class="text-button" type="button" hidden>取消编辑</button></div></form><div id="model-list" class="table-state" role="status">正在读取模型配置…</div></section><section class="panel backup-settings-panel"><div class="section-toolbar"><div><h2>本地数据备份</h2><p class="muted">每日自动备份并保留最近 30 份；也可以手动备份或恢复。</p></div><button id="create-backup" class="secondary-button" type="button">立即备份</button></div><div id="backup-status" role="status"></div><div id="backup-list" class="table-state">正在读取备份列表…</div></section>`;
  }

  async function loadModelManagement() {
    const list = document.querySelector('#model-list');
    const form = document.querySelector('#model-form');
    if (!list || !form) return;
    try {
      const config = await apiRequest('/api/models');
      list.innerHTML = config.models.length ? `<table class="data-table"><thead><tr><th>名称</th><th>API 地址</th><th>模型</th><th>API Key</th><th>状态</th><th>操作</th></tr></thead><tbody>${config.models.map((model) => `<tr><td>${escapeHtml(model.name)}</td><td>${escapeHtml(model.baseUrl)}</td><td>${escapeHtml(model.model)}</td><td>${model.hasApiKey ? `已保存（•••• ${escapeHtml(model.keyLastFour)}）` : '未设置'}</td><td>${model.id === config.activeId ? '<span class="status-pill active">当前使用</span>' : '未启用'}</td><td>${model.id === config.activeId ? '' : `<button class="table-action" data-activate-model="${model.id}">设为当前</button>`}<button class="table-action" data-edit-model="${model.id}">编辑</button><button class="table-action danger-action" data-delete-model="${model.id}">删除</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty-state">还没有模型配置。可以先填写 DeepSeek API 地址、模型名称和 API Key。</div>';
      document.querySelector('#preset-deepseek').onclick = () => {
        form.elements.name.value = 'DeepSeek'; form.elements.baseUrl.value = 'https://api.deepseek.com/v1'; form.elements.model.value = 'deepseek-chat'; form.elements.apiKey.value = '';
      };
      document.querySelector('#cancel-model-edit').onclick = () => { form.reset(); form.elements.id.value = ''; form.elements.apiKey.required = true; document.querySelector('#cancel-model-edit').hidden = true; form.querySelector('[type="submit"]').textContent = '保存配置'; };
      form.onsubmit = async (event) => {
        event.preventDefault();
        const payload = Object.fromEntries(new FormData(form).entries());
        const id = payload.id; delete payload.id;
        try {
          await apiRequest(id ? `/api/models/${encodeURIComponent(id)}` : '/api/models', { method: id ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
          form.reset(); form.elements.id.value = ''; form.elements.apiKey.required = true; document.querySelector('#cancel-model-edit').hidden = true; form.querySelector('[type="submit"]').textContent = '保存配置';
          notify('模型配置已保存'); await loadModelManagement();
        } catch (error) { window.alert(error.message); }
      };
      list.querySelectorAll('[data-activate-model]').forEach((button) => { button.onclick = async () => {
        try { await apiRequest(`/api/models/${button.dataset.activateModel}/activate`, { method: 'POST' }); await loadModelManagement(); }
        catch (error) { window.alert(error.message); }
      }; });
      list.querySelectorAll('[data-edit-model]').forEach((button) => { button.onclick = () => {
        const model = config.models.find((item) => item.id === button.dataset.editModel);
        form.elements.id.value = model.id; form.elements.name.value = model.name; form.elements.baseUrl.value = model.baseUrl; form.elements.model.value = model.model; form.elements.apiKey.value = '';
        form.elements.apiKey.required = false; document.querySelector('#cancel-model-edit').hidden = false; form.querySelector('[type="submit"]').textContent = '更新配置'; form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }; });
      list.querySelectorAll('[data-delete-model]').forEach((button) => { button.onclick = async () => {
        if (!window.confirm('删除这个模型配置？')) return;
        try { await apiRequest(`/api/models/${button.dataset.deleteModel}`, { method: 'DELETE' }); await loadModelManagement(); }
        catch (error) { window.alert(error.message); }
      }; });
      await loadBackups();
    } catch (error) { list.textContent = `无法读取模型配置：${error.message}`; }
  }

  async function loadBackups() {
    const list = document.querySelector('#backup-list');
    if (!list) return;
    const status = document.querySelector('#backup-status');
    try {
      const backups = await apiRequest('/api/backups');
      list.innerHTML = backups.length ? `<table class="data-table"><thead><tr><th>备份时间</th><th>类型</th><th>交易数</th><th>状态</th><th>操作</th></tr></thead><tbody>${backups.map((backup) => `<tr><td>${escapeHtml(backup.createdAt)}</td><td>${backup.type === 'daily' ? '自动每日' : '手动'}</td><td>${backup.transactionCount}</td><td><span class="status-pill ${backup.valid ? 'active' : 'inactive'}">${backup.valid ? '校验通过' : '文件异常'}</span></td><td>${backup.valid ? `<button class="table-action" data-restore-backup="${escapeHtml(backup.fileName)}">恢复此备份</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty-state">还没有可用的备份。</div>';
      document.querySelector('#create-backup').onclick = async () => {
        status.textContent = '正在创建备份…';
        try { await apiRequest('/api/backups/manual', { method: 'POST' }); status.textContent = '手动备份已完成。'; await loadBackups(); }
        catch (error) { status.textContent = `备份失败：${error.message}`; }
      };
      list.querySelectorAll('[data-restore-backup]').forEach((button) => { button.onclick = async () => {
        if (!window.confirm(`恢复 ${button.dataset.restoreBackup}？当前账本和模型配置将替换为备份内容；恢复前会自动创建当前状态备份。`)) return;
        status.textContent = '正在校验并恢复备份…'; button.disabled = true;
        try {
          const result = await apiRequest(`/api/backups/${encodeURIComponent(button.dataset.restoreBackup)}/restore`, { method: 'POST' });
          status.textContent = `恢复完成：已恢复 ${result.transactionCount} 条交易。恢复前备份为 ${result.safetyBackup}`;
          await loadModelManagement();
        } catch (error) { status.textContent = `恢复失败：${error.message}`; button.disabled = false; }
      }; });
    } catch (error) { list.textContent = `无法读取备份列表：${error.message}`; }
  }

  function renderTrendChart(rows, maxAmount) {
    const heading = '<div class="trend-heading"><h2>收入与支出趋势</h2><div class="chart-legend"><span><i class="legend-income" aria-hidden="true"></i>收入</span><span><i class="legend-expense" aria-hidden="true"></i>支出</span></div></div>';
    if (!rows.length) return '<section class="panel trend-panel">' + heading + '<div class="empty-state">所选周期暂无收支记录</div></section>';
    const series = [['income', '收入'], ['expense', '支出']];
    const columns = rows.map(row => {
      const period = escapeHtml(row.period);
      const bars = series.map(([type, label]) => {
        const amount = row[type + 'Minor'];
        const details = period + ' · ' + label + ' ' + escapeHtml(moneyText(amount, 'CNY'));
        const height = Math.max(2, amount / maxAmount * 100);
        return '<i class="' + type + '-bar" role="img" tabindex="0" aria-label="' + details + '" data-trend-amount="' + details + '" style="height:' + height + '%"></i>';
      }).join('');
      return '<div class="trend-column"><div class="trend-bars">' + bars + '</div><small>' + period + '</small></div>';
    }).join('');
    return '<section class="panel trend-panel">' + heading + '<div class="trend-chart">' + columns + '</div></section>';
  }

  function bindTrendTooltip(panel) {
    const chart = panel.querySelector('.trend-chart');
    if (!chart) return;
    let tooltip;
    const hide = () => { tooltip?.remove(); tooltip = null; };
    const show = event => {
      const bar = event.target.closest('[data-trend-amount]');
      if (!bar) return hide();
      if (!tooltip) {
        tooltip = document.createElement('div');
        tooltip.className = 'trend-tooltip';
        tooltip.setAttribute('aria-hidden', 'true');
        document.body.append(tooltip);
      }
      tooltip.textContent = bar.dataset.trendAmount;
      const bounds = bar.getBoundingClientRect();
      const x = event.type === 'focusin' ? (bounds.left + bounds.right) / 2 : event.clientX;
      const y = event.type === 'focusin' ? bounds.top : event.clientY;
      const { width, height } = tooltip.getBoundingClientRect();
      tooltip.style.left = Math.max(8, Math.min(x - width / 2, document.documentElement.clientWidth - width - 8)) + 'px';
      tooltip.style.top = (y - height - 12 >= 8 ? y - height - 12 : y + 14) + 'px';
    };
    chart.onpointermove = chart.onfocusin = show;
    chart.onpointerleave = chart.onfocusout = chart.onscroll = hide;
    panel.onpointerleave = hide;
  }

  async function loadStatistics() {
    const loading=document.querySelector('#stats-loading'),content=document.querySelector('#stats-content'); if(!loading||!content)return;
    const requestId = ++statisticsRequest;
    const period=document.querySelector('#stats-period'),error=document.querySelector('#stats-error'),l1=document.querySelector('#stats-category-l1'),l2=document.querySelector('#stats-category-l2'),from=document.querySelector('#stats-month-from'),to=document.querySelector('#stats-month-to');
    const today=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10),current=today.slice(0,7);
    const range=document.querySelector('#stats-month-range'),label=document.querySelector('#stats-month-label');
    initMonthRangePicker(range,from,to,label,today.slice(0,4)+'-01',current);
    document.querySelector('#stats-clear').onclick = () => {
      period.value = 'month';
      from.value = '';
      to.value = '';
      l1.value = '';
      l1.onchange();
      l2.value = '';
      range.querySelector('.month-range-popover').hidden = true;
      range.querySelector('.month-range-trigger').setAttribute('aria-expanded', 'false');
      void loadStatistics();
    };
    document.querySelector('#stats-refresh').onclick=()=>loadStatistics();l1.onchange=()=>{const children=(window.__statsCategories||[]).filter(x=>String(x.parent_id)===l1.value);l2.innerHTML='<option value="">全部</option>'+children.map(x=>'<option value="'+x.id+'">'+escapeHtml(x.name)+'</option>').join('');l2.disabled=!l1.value||!children.length;};
    loading.hidden=false;error.hidden=true;content.hidden=!content.innerHTML;
    try {
      if(!/^\d{4}-\d{2}$/.test(from.value)||!/^\d{4}-\d{2}$/.test(to.value)||from.value>to.value)throw Error('请选择有效的连续月份范围');
      const end=to.value.split('-').map(Number),dateFrom=from.value+'-01',dateTo=to.value+'-'+String(new Date(Date.UTC(end[0],end[1],0)).getUTCDate()).padStart(2,'0'),selected=l2.value||l1.value;
      const params=new URLSearchParams({period:period.value,anchorDate:today,dateFrom,dateTo});if(selected)params.set('categoryIds',selected);
      const stats = await apiRequest('/api/stats?' + params);
      if (requestId !== statisticsRequest || !content.isConnected) return;
      const categories=stats.categoryOptions||[],old1=l1.value,old2=l2.value;window.__statsCategories=categories;
      l1.innerHTML='<option value="">全部</option>'+categories.filter(x=>x.parent_id===null).map(x=>'<option value="'+x.id+'">'+escapeHtml(x.name)+'</option>').join('');l1.value=old1;l1.onchange();l2.value=old2;
      const maxTrend=Math.max(1,...stats.trend.flatMap(x=>[x.incomeMinor,x.expenseMinor]));
      const donut=(rows,key,totalOverride=null,role='category')=>{const total=totalOverride??rows.reduce((n,x)=>n+Number(x[key]||0),0);if(!total)return '<div class="empty-state">暂无分类数据</div>';let offset=0;const palette=['#d6a15c','#758aa4','#88a69b','#b88769','#8795b2','#b07d71','#a6a18c','#cf9d79','#789b9a'];const parts=rows.map((x,i)=>{const n=Number(x[key]||0),pct=total?n/total*100:0,start=offset;offset+=pct;const angle=(-90+(start+pct/2)*3.6)*Math.PI/180;return {x,pct,start,color:palette[i%palette.length],id:x.categoryId??'',angle,side:Math.cos(angle)>=0?'right':'left'};});const callouts = [...parts].sort((a, b) => Number(b.x[key]) - Number(a.x[key])).slice(0, 3);
        const viewH = 160, cy = 80, cx = 115, r = 58.5, stroke = 18, circ = 2 * Math.PI * r;
        const outerRadius = r + stroke / 2;
        for (const callout of callouts) {
          callout.anchorX = Math.cos(callout.angle) * outerRadius;
          callout.anchorY = cy + Math.sin(callout.angle) * outerRadius;
        }
        const minLabelY = 12, maxLabelY = viewH - 13, labelGap = 16;
        for (const side of ['left', 'right']) {
          const labels = callouts.filter(callout => callout.side === side).sort((a, b) => a.anchorY - b.anchorY);
          labels.forEach((callout, index) => {
            const nearestY = Math.min(maxLabelY, Math.max(minLabelY, callout.anchorY));
            callout.labelY = index ? Math.max(nearestY, labels[index - 1].labelY + labelGap) : nearestY;
          });
          for (let index = labels.length - 1; index >= 0; index--) {
            const ceiling = labels[index + 1] ? labels[index + 1].labelY - labelGap : maxLabelY;
            labels[index].labelY = Math.min(labels[index].labelY, ceiling);
          }
        }
        const lineFor = ({ x, color, side, anchorX, anchorY, labelY }) => {
          const direction = side === 'right' ? 1 : -1;
          // Keep both lines of text clear of the ring at their actual height.
          const distanceFromCenter = Math.max(0, Math.abs(labelY - cy) - 10);
          const ringEdge = Math.sqrt(Math.max(0, outerRadius ** 2 - distanceFromCenter ** 2));
          const labelX = cx + direction * Math.max(Math.abs(anchorX) + 9, ringEdge + 5);
          const lineEndX = labelX - direction * 3;
          const lineBendX = lineEndX - direction * 4;
          const startX = cx + anchorX;
          const label = x.label || x.categoryL2 || x.categoryL1 || '未分类';
          const shortLabel = [...label].length > 6 ? [...label].slice(0, 5).join('') + '…' : label;
          const textAnchor = side === 'right' ? 'start' : 'end';
          return `<g class="donut-callout-label">
            <path class="donut-leader" d="M ${startX} ${anchorY} L ${lineBendX} ${labelY} H ${lineEndX}" stroke="${color}"/>
            <circle cx="${startX}" cy="${anchorY}" r="1.5" fill="${color}"/>
            <text class="donut-callout-name" x="${labelX}" y="${labelY - 3}" text-anchor="${textAnchor}">${escapeHtml(shortLabel)}</text>
            <text class="donut-callout-value" x="${labelX}" y="${labelY + 5}" text-anchor="${textAnchor}">${escapeHtml(moneyText(x[key], 'CNY'))}</text>
          </g>`;
        };
        return '<div class="donut-visual"><svg class="donut-chart" viewBox="0 0 230 '+viewH+'" role="img" aria-label="分类金额环形图">'+parts.map(p=>'<circle class="donut-slice" cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="none" stroke="'+p.color+'" stroke-width="'+stroke+'" stroke-dasharray="'+(p.pct*circ/100)+' '+((100-p.pct)*circ/100)+'" stroke-dashoffset="'+(-p.start*circ/100)+'" transform="rotate(-90 '+cx+' '+cy+')" data-donut-category="'+p.id+'" data-donut-role="'+role+'" data-selected="'+(role==='parent'&&p.x.label===selectedExpenseParent?'true':'false')+'" data-donut-l1="'+escapeHtml(p.x.categoryL1||'')+'" data-donut-l2="'+escapeHtml(p.x.categoryL2||'')+'" data-donut-label="'+escapeHtml(p.x.label||p.x.categoryL2||p.x.categoryL1||'未分类')+'" tabindex="0" role="button"><title>'+escapeHtml((p.x.label||p.x.categoryL2||p.x.categoryL1||'未分类')+' · '+moneyText(p.x[key],'CNY')+' · '+p.pct.toFixed(1)+'%')+'</title></circle>').join('')+'<circle cx="'+cx+'" cy="'+cy+'" r="37.5" fill="rgba(255,255,255,.8)" stroke="rgba(255,255,255,.9)" stroke-width=".8"></circle><text x="'+cx+'" y="'+(cy-1.5)+'" text-anchor="middle" class="donut-total">'+escapeHtml(moneyText(total,'CNY'))+'</text><text x="'+cx+'" y="'+(cy+7)+'" text-anchor="middle" class="donut-caption">合计</text>'+callouts.map(lineFor).join('')+'</svg></div>';};
      const expenseGroups=new Map();for(const row of stats.categories){const amount=Number(row.expenseMinor||0);if(!amount)continue;const name=row.categoryL1||'未分类';if(!expenseGroups.has(name))expenseGroups.set(name,{name,value:0,rows:[]});const group=expenseGroups.get(name);group.value+=amount;group.rows.push(row);}
      const expenseParents=[...expenseGroups.values()].sort((a,b)=>b.value-a.value);for(const group of expenseParents){group.categoryId=categories.find(x=>x.parent_id===null&&x.name===group.name)?.id||'';}
      let selectedExpenseParent=expenseParents[0]?.name||'';
      const expenseDonuts=()=>{const active=expenseParents.find(x=>x.name===selectedExpenseParent)||expenseParents[0];if(!active)return '<div class="expense-dual-donuts"><div class="empty-state">暂无支出分类数据</div></div>';selectedExpenseParent=active.name;const children=new Map();for(const row of active.rows){const name=row.categoryL2||'未细分';const prior=children.get(name)||{label:name,categoryL1:active.name,categoryL2:row.categoryL2||'',categoryId:row.categoryId||'',expenseMinor:0};prior.expenseMinor+=Number(row.expenseMinor||0);children.set(name,prior);}const childRows=[...children.values()].sort((a,b)=>b.expenseMinor-a.expenseMinor);return '<div class="expense-dual-donuts"><div class="expense-ring-block"><span class="ring-caption">一级分类</span>'+donut(expenseParents.map(x=>({label:x.name,categoryL1:x.name,categoryId:x.categoryId,expenseMinor:x.value})),'expenseMinor',expenseParents.reduce((n,x)=>n+x.value,0),'parent')+'</div><div class="expense-ring-block child-ring-block"><span class="ring-caption">'+escapeHtml(active.name)+' · 二级分类</span>'+donut(childRows,'expenseMinor',active.value,'category')+'</div></div>';};
      const income=stats.categories.filter(x=>Number(x.incomeMinor)>0),expense=stats.categories.filter(x=>Number(x.expenseMinor)>0);
      content.querySelector('.trend-panel')?.onpointerleave?.();
      content.innerHTML='<div class="summary-grid"><article class="summary-card summary-card--income"><i class="summary-card-art" aria-hidden="true"></i><span>收入</span><strong>'+escapeHtml(moneyText(stats.incomeMinor,'CNY'))+'</strong></article><article class="summary-card summary-card--expense"><i class="summary-card-art" aria-hidden="true"></i><span>支出</span><strong>'+escapeHtml(moneyText(stats.expenseMinor,'CNY'))+'</strong></article><article class="summary-card summary-card--balance"><i class="summary-card-art" aria-hidden="true"></i><span>结余</span><strong>'+escapeHtml(moneyText(stats.netMinor,'CNY'))+'</strong></article></div>'+renderTrendChart(stats.trend, maxTrend)+'<div class="stats-chart-grid"><section class="panel donut-panel"><h2>收入分类汇总</h2>'+'<div class="income-donut-layout">'+donut(income,'incomeMinor')+'</div>'+'</section><section class="panel donut-panel"><h2>支出分类汇总</h2>'+'<div id="expense-category-chart">'+expenseDonuts()+'</div>'+'</section></div>'+(stats.nonCny.length?'<section class="panel non-cny-panel"><h2>非人民币记录（单独展示，不折算）</h2>'+stats.nonCny.map(x=>'<div>'+escapeHtml(x.currency)+' 收入 '+escapeHtml(moneyText(x.incomeMinor,x.currency))+' 支出 '+escapeHtml(moneyText(x.expenseMinor,x.currency))+'</div>').join('')+'</section>':'');
      bindTrendTooltip(content.querySelector('.trend-panel'));
      content.hidden=false;loading.hidden=true;error.hidden=true;document.querySelector('#stats-ai-analyze').onclick=async e=>{const btn=e.currentTarget;const dialog=document.createElement('dialog');dialog.className='analysis-dialog';dialog.innerHTML='<div class="dialog-heading"><div><h2>AI 收支分析</h2><p class="muted">基于当前筛选范围生成</p></div><button class="icon-button" type="button" aria-label="关闭" data-close>×</button></div><div class="analysis-body" role="status" aria-live="polite">正在分析当前收支数据…</div>';document.body.append(dialog);dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();btn.disabled=true;try{const body={period:period.value,anchorDate:today,dateFrom,dateTo};if(selected)body.categoryIds=[selected];const result=await apiRequest('/api/ai/analyze',{method:'POST',body:JSON.stringify(body)});dialog.querySelector('.analysis-body').textContent=result.analysis;}catch(err){dialog.querySelector('.analysis-body').textContent='分析失败：'+err.message;dialog.querySelector('.analysis-body').classList.add('error');}finally{btn.disabled=false;}};
      const bindDonutActions=()=>{content.querySelectorAll('[data-donut-category]').forEach(el=>{if(el.dataset.donutRole==='parent'){const choose=()=>{selectedExpenseParent=el.dataset.donutL1;const target=content.querySelector('#expense-category-chart');if(target)target.innerHTML=expenseDonuts();bindDonutActions();};el.onclick=choose;el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}};return;}const go=()=>{const id=el.dataset.donutCategory;localStorage.setItem('finance:transactionFilter',JSON.stringify({dateFrom:stats.range.dateFrom,dateTo:stats.range.dateTo,categoryIds:id?[id]:[],categoryL1Snapshot:id?'':el.dataset.donutL1,categoryL2Snapshot:id?'':el.dataset.donutL2}));window.location.hash='#/transactions';};el.onclick=go;el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();go();}};});};bindDonutActions();
    } catch(err){
      if (requestId !== statisticsRequest || !content.isConnected) return;
      loading.hidden=true;error.textContent='统计加载失败：'+err.message;error.hidden=false;
    }
  }

  async function classifyImportPreview(batchId, session) {
    try {
      const result = await apiRequest('/api/ai/classify-import', { method: 'POST', body: JSON.stringify({ batchId }) });
      session.classification.set(batchId, {
        message: result.message || (result.suggestedCount ? 'AI 已为 ' + result.suggestedCount + ' 条记录生成分类建议。' : 'AI 未能确定分类，请查看解析建议或手动选择分类。'),
      });
    } catch (error) {
      session.classification.set(batchId, {
        failed: true,
        message: 'AI 自动分类未完成：' + error.message + ' 可以在预览中手动分类。',
      });
    }
  }

  function bindImportUpload(scope = root, session = { batchIds: new Set(), closing: false, hasStartedParsing: false, parsing: null, confirmations: new Set(), classification: new Map() }) {
    const zone = scope.querySelector('#import-drop-zone');
    const input = scope.querySelector('#import-file');
    const parse = scope.querySelector('#parse-import-files');
    const queue = scope.querySelector('#import-file-queue');
    const upload = scope.querySelector('#import-upload-panel');
    const processing = scope.querySelector('#import-processing');
    const status = scope.querySelector('#import-status');
    const reviews = scope.querySelector('#import-reviews');
    if (!zone || !input || !parse || !queue || !upload || !processing || !status || !reviews) return;
    const files = [];
    const refresh = () => {
      queue.innerHTML = files.length ? '<ul class="import-file-list">' + files.map((file, index) => '<li><span class="import-file-name">' + escapeHtml(file.name) + '</span> <small>' + (file.size / 1024 / 1024).toFixed(2) + ' MB</small><button class="table-action danger-action" type="button" data-remove-file="' + index + '">移除</button></li>').join('') + '</ul>' : '';
      parse.disabled = !files.length || !!session.parsing || session.closing;
      queue.querySelectorAll('[data-remove-file]').forEach(button => {
        button.onclick = () => { files.splice(Number(button.dataset.removeFile), 1); refresh(); };
      });
    };
    const add = picked => {
      if (session.closing || session.parsing) return;
      for (const file of picked || []) {
        if (!files.some(candidate => candidate.name === file.name && candidate.size === file.size && candidate.lastModified === file.lastModified)) files.push(file);
      }
      refresh();
    };
    zone.onclick = () => { if (!session.closing && !session.parsing) input.click(); };
    zone.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); zone.onclick(); } };
    zone.ondragover = event => { event.preventDefault(); zone.classList.add('drag-over'); };
    zone.ondragleave = () => zone.classList.remove('drag-over');
    zone.ondrop = event => { event.preventDefault(); zone.classList.remove('drag-over'); add(event.dataTransfer.files); };
    input.onchange = () => { add(input.files); input.value = ''; };
    parse.onclick = async () => {
      if (!files.length || session.parsing || session.closing) return;
      session.hasStartedParsing = true;
      const selected = files.splice(0);
      parse.disabled = true;
      upload.hidden = true;
      reviews.hidden = true;
      status.textContent = '正在解析账单…';
      processing.hidden = false;
      processing.focus({ preventScroll: true });
      session.parsing = (async () => {
        for (const file of selected) {
          if (session.closing) break;
          const id = crypto.randomUUID();
          let previewId = id;
          session.batchIds.add(id);
          const card = document.createElement('section');
          card.className = 'panel import-review-card';
          card.id = 'import-review-' + id;
          card.innerHTML = '<h3>' + escapeHtml(file.name) + '</h3><div class="table-state">正在解析文件…</div>';
          reviews.append(card);
          status.textContent = '正在解析 ' + file.name + '…';
          try {
            const response = await fetch('/api/imports/preview', {
              method: 'POST',
              headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name), 'x-import-batch-id': id },
              body: file,
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || '解析失败');
            previewId = payload.id;
            session.batchIds.add(previewId);
            card.id = 'import-review-' + payload.id;
            if (session.closing) continue;
            const needsClassification = payload.items.some(item => item.transaction && !item.transaction.categoryId && !['invalid', 'imported'].includes(item.status));
            if (needsClassification) {
              status.textContent = file.name + ' 正在自动分类…';
              await classifyImportPreview(payload.id, session);
            }
            if (!session.closing) await loadImportBatch(payload.id, session, { initial: true });
          } catch (error) {
            if (session.closing) break;
            const message = error instanceof TypeError && /failed to fetch|network/i.test(error.message)
              ? '无法连接本地记账服务，请确认应用正在运行后重试。' : error.message;
            const failureLabel = previewId ? '预览加载失败：' : '解析失败：';
            card.innerHTML = '<h3>' + escapeHtml(file.name) + '</h3><p class="stats-error" role="alert">' + failureLabel + escapeHtml(message) + '</p><div class="import-parse-actions"><button class="secondary-button" type="button" data-retry-import>重试</button></div>';
            card.querySelector('[data-retry-import]').onclick = () => {
              if (session.closing) return;
              card.remove();
              add([file]);
              upload.hidden = false;
              reviews.hidden = !reviews.childElementCount;
              scope.querySelector('.import-dialog-body')?.scrollTo(0, 0);
              parse.focus();
              void apiRequest('/api/imports/' + encodeURIComponent(previewId), { method: 'DELETE' })
                .then(() => session.batchIds.delete(previewId))
                .catch(() => { /* Keep the ID for background cleanup when the dialog closes. */ });
            };
          }
        }
      })();
      try { await session.parsing; } finally {
        session.parsing = null;
        if (!session.closing) {
          processing.hidden = true;
          status.textContent = '';
          reviews.hidden = false;
          refresh();
        }
      }
    };
    refresh();
  }

  function describeImportSuggestion(transaction) {
    const suggestion = transaction?.aiCategorySuggestion || transaction?.importCategoryMatch;
    if (!suggestion) return transaction && !transaction.categoryId ? '待确认' : '—';
    const label = suggestion.categoryLabel || '待确认';
    const prefix = suggestion.basis ? suggestion.basis + ' · ' : '';
    return prefix + label + (suggestion.reason ? '：' + suggestion.reason : '');
  }

  function openImportCategoryDialog(parent = null) {
    const dialog = document.createElement('dialog');
    dialog.className = 'import-stop-dialog import-category-dialog';
    dialog.setAttribute('aria-labelledby', 'import-category-title');
    dialog.innerHTML = `<form><h2 id="import-category-title">新增分类</h2>
      <label>分类名称<input name="name" maxlength="50" required autofocus></label>
      <p class="muted">${parent ? '所属一级分类：' + escapeHtml(parent.name) : '新增一级分类'}</p>
      <p class="stats-error" role="alert" hidden></p>
      <div class="dialog-actions"><button class="secondary-button" type="button">取消</button>
      <button class="primary-button" type="submit">新增并选用</button></div></form>`;
    document.body.append(dialog);
    const form = dialog.querySelector('form');
    const cancel = form.querySelector('[type="button"]');
    const submit = form.querySelector('[type="submit"]');
    const error = form.querySelector('[role="alert"]');
    let created = null;
    return new Promise(resolve => {
      cancel.onclick = () => dialog.close();
      dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault(); });
      dialog.addEventListener('close', () => { dialog.remove(); resolve(created); }, { once: true });
      form.onsubmit = async event => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = cancel.disabled = true;
        error.hidden = true;
        const { name } = Object.fromEntries(new FormData(form));
        try {
          created = await apiRequest('/api/categories', { method: 'POST', body: JSON.stringify({ name, parentId: parent?.id ?? null }) });
          dialog.close();
        } catch (failure) {
          error.textContent = failure.message;
          error.hidden = false;
          submit.disabled = cancel.disabled = false;
        }
      };
      dialog.showModal();
    });
  }

  function groupImportPreviewRows(table, rows, items, categoriesById) {
    const groups = new Map();
    for (const row of rows) {
      const item = items.get(Number(row.querySelector('[data-import-select]').dataset.importSelect));
      const tx = item.transaction;
      const category = categoriesById.get(String(tx?.categoryId));
      const parent = category?.parent_id == null ? category : categoriesById.get(String(category.parent_id));
      const rank = item.status === 'invalid' ? 2 : tx?.categoryId ? 0 : 1;
      const primary = rank === 2 ? '无法解析' : rank === 1 ? '待确认' : parent?.name || tx.category_l1 || '待确认';
      const secondary = rank === 0 ? (category?.parent_id != null ? category.name : tx.category_l2 || '') : '';
      const key = JSON.stringify([rank, primary, secondary]);
      if (!groups.has(key)) groups.set(key, { rank, primary, secondary, rows: [] });
      groups.get(key).rows.push(row);
    }
    const byName = new Intl.Collator('zh-CN');
    const ordered = [...groups.values()].sort((a, b) => a.rank - b.rank
      || byName.compare(a.primary, b.primary) || byName.compare(a.secondary, b.secondary));
    const bodies = ordered.map(group => {
      const body = document.createElement('tbody');
      body.className = 'import-category-group';
      const heading = document.createElement('tr');
      heading.className = 'import-category-group-heading';
      const label = document.createElement('th');
      label.scope = 'rowgroup';
      label.colSpan = table.tHead.rows[0].cells.length;
      const caption = document.createElement('span');
      caption.textContent = [group.primary, group.secondary].filter(Boolean).join(' / ');
      const count = document.createElement('small');
      caption.append(count);
      label.append(caption);
      heading.append(label);
      body.append(heading, ...group.rows);
      return { body, count, rows: group.rows };
    });
    for (const body of [...table.tBodies]) body.remove();
    table.append(...bodies.map(group => group.body));
    return bodies;
  }

  async function loadImportBatch(batchId, session, { initial = false, groupItems } = {}) {
    if (session?.closing) return;
    let review = document.querySelector('#import-review-' + CSS.escape(batchId));
    if (!review) { review = document.querySelector('#import-review'); }
    if (!review) return;
    try {
      const batch = await apiRequest(`/api/imports/${encodeURIComponent(batchId)}`);
      review.hidden = false;
      const ready = batch.items.filter((item) => item.status === 'ready').length;
      const duplicates = batch.items.filter((item) => item.status.startsWith('duplicate_')).length;
      const invalid = batch.items.filter((item) => item.status === 'invalid').length;
      const categories = await apiRequest('/api/categories');
      if (session?.closing || !review.isConnected) return;
      review.innerHTML = `<div class="section-toolbar"><div><h2>${escapeHtml(batch.fileName)}</h2><p class="muted">${escapeHtml(batch.source)} · ${batch.rowsTotal} 行；可导入 ${ready} 行；疑似/確定重复 ${duplicates} 行；异常 ${invalid} 行</p></div>${batch.status === 'preview' ? '<button id="confirm-import" class="primary-button" type="button">确认导入</button>' : '<span class="status-pill active">导入已完成</span>'}</div>
        <div class="table-state"><table class="data-table import-table"><thead><tr><th>导入</th><th>日期</th><th>来源</th><th>收支</th><th>金额 / 币种</th><th>账户</th><th>分类</th><th>解析建议</th><th>商户</th><th>交易类型</th><th>交易 ID</th><th>标记</th><th>备注</th><th>状态</th><th>操作</th></tr></thead><tbody>${batch.items.map((item) => {
          const tx = item.transaction;
          const disabled = batch.status !== 'preview' || item.status === 'invalid';
          return `<tr><td><input type="checkbox" data-import-select="${item.rowNumber}" ${item.isSelected ? 'checked' : ''} ${disabled ? 'disabled' : ''} aria-label="选择第 ${item.rowNumber} 行"></td><td>${escapeHtml(tx?.date || '—')}${tx?.time ? `<br><small>${escapeHtml(tx.time)}</small>` : ''}</td><td>${escapeHtml(batch.source || '')}</td><td>${escapeHtml(tx?.direction || '—')}</td><td>${tx ? escapeHtml(`${tx.currency} ${(Number(tx.amount) || 0).toFixed(2)}`) : '—'}</td><td>${escapeHtml(tx?.account || '—')}</td><td>${tx && batch.status === 'preview' ? `<div class="import-row-category" data-import-category="${item.rowNumber}"><select data-import-category-l1 aria-label="第 ${item.rowNumber} 行一级分类"></select><select data-import-category-l2 aria-label="第 ${item.rowNumber} 行二级分类" disabled></select></div>` : escapeHtml(tx?.category_l1 ? `${tx.category_l1}${tx.category_l2 ? ` / ${tx.category_l2}` : ''}` : '未分类')}</td><td class="import-suggestion-cell">${escapeHtml(describeImportSuggestion(tx))}</td><td>${escapeHtml(tx?.merchant || '—')}</td><td>${escapeHtml(tx?.transaction_type || '—')}</td><td>${escapeHtml(tx?.external_transaction_id || '—')}</td><td>${(tx?.is_refund === '是' ? '退款 ' : '') + (tx?.is_transfer === '是' ? '转账' : '')}</td><td class="transaction-note-cell">${tx && !disabled ? `<textarea data-import-note="${item.rowNumber}" rows="2" aria-label="第 ${item.rowNumber} 行备注">${escapeHtml(tx.note || '')}</textarea>` : escapeHtml(tx?.note || '—')}</td><td><span class="status-pill ${item.status === 'ready' || item.status === 'imported' ? 'active' : 'inactive'}">${item.status === 'ready' ? '待导入' : item.status === 'duplicate_exact' ? '交易号重复' : item.status === 'duplicate_suspected' ? '疑似重复' : item.status === 'invalid' ? '无法解析' : item.status === 'imported' ? '已导入' : '已跳过'}</span><br><small>${escapeHtml(item.validationError || item.duplicateReason || '')}</small></td><td>${tx && batch.status === 'preview' ? `<button class="table-action" data-edit-import="${item.rowNumber}">编辑</button>` : ''}</td></tr>`;
        }).join('')}</tbody></table></div>`;
      const items = new Map(batch.items.map(item => [item.rowNumber, item]));
      const table = review.querySelector('.table-state');
      const importTable = table.querySelector('.import-table');
      const categoriesById = new Map(categories.map(category => [String(category.id), category]));
      const pickingChild = new Set();
      let refreshCategoryFilter = () => {};
      if (batch.status === 'preview') {
        const filter = document.createElement('label');
        filter.className = 'import-category-filter';
        filter.innerHTML = '<span>分类状态</span><select data-import-category-filter><option value="all">全部</option><option value="pending">待确认</option></select>';
        table.before(filter);
        const select = filter.querySelector('select');
        select.value = review.dataset.categoryFilter || 'all';
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = '没有待确认分类的交易。';
        empty.setAttribute('role', 'status');
        table.after(empty);
        const rows = [...table.querySelectorAll('[data-import-select]')];
        const transactionRows = rows.map(checkbox => checkbox.closest('tr'));
        groupItems ??= new Map(batch.items.map(({ rowNumber, status, transaction }) => [
          rowNumber, { status, transaction: transaction && { ...transaction } },
        ]));
        const groups = groupImportPreviewRows(importTable, transactionRows, groupItems, categoriesById);
        refreshCategoryFilter = () => {
          review.dataset.categoryFilter = select.value;
          const pendingOnly = select.value === 'pending';
          let visible = 0;
          for (const checkbox of rows) {
            const item = items.get(Number(checkbox.dataset.importSelect));
            const pending = item.transaction && item.status !== 'invalid' && !item.transaction.categoryId;
            const show = !pendingOnly || pending || pickingChild.has(item.rowNumber);
            checkbox.closest('tr').hidden = !show;
            if (show) visible += 1;
          }
          for (const group of groups) {
            const count = group.rows.filter(row => !row.hidden).length;
            group.body.hidden = count === 0;
            group.count.textContent = `${count} 笔`;
          }
          table.hidden = pendingOnly && visible === 0;
          empty.hidden = !table.hidden;
        };
        select.onchange = () => {
          pickingChild.clear();
          refreshCategoryFilter();
        };
        refreshCategoryFilter();
      }
      const pendingChanges = new Set();
      const saveRow = (rowNumber, changes) => {
        const request = apiRequest('/api/imports/' + encodeURIComponent(batch.id) + '/items/' + rowNumber, { method: 'PATCH', body: JSON.stringify(changes) });
        pendingChanges.add(request);
        const release = () => pendingChanges.delete(request);
        request.then(release, release);
        return request;
      };
      review.querySelectorAll('[data-import-select]').forEach(checkbox => { checkbox.onchange = async () => {
        const item = items.get(Number(checkbox.dataset.importSelect));
        checkbox.disabled = true;
        try {
          const saved = await saveRow(item.rowNumber, { isSelected: checkbox.checked });
          item.isSelected = saved.isSelected;
          item.status = saved.status;
          checkbox.checked = item.isSelected;
          if (item.status === 'ready') {
            const badge = checkbox.closest('tr').querySelector('.status-pill');
            badge.className = 'status-pill active';
            badge.textContent = '待导入';
          }
        } catch (error) {
          checkbox.checked = item.isSelected;
          if (!session?.closing) window.alert(error.message);
        } finally { checkbox.disabled = false; }
      }; });
      const renderCategoryEditors = [...table.querySelectorAll('[data-import-category]')].map(editor => {
        const item = items.get(Number(editor.dataset.importCategory));
        const parentSelect = editor.querySelector('[data-import-category-l1]');
        const childSelect = editor.querySelector('[data-import-category-l2]');
        let saving = false;

        const render = () => {
          const selected = categoriesById.get(String(item.transaction.categoryId));
          const parentId = String(selected?.parent_id ?? selected?.id ?? '');
          const parent = categoriesById.get(parentId);
          const parents = [...categoriesById.values()].filter(category => category.parent_id === null && (category.is_active || String(category.id) === parentId));
          const children = parent ? [...categoriesById.values()].filter(category => category.parent_id === parent.id && (category.is_active || category.id === selected?.id)) : [];
          parentSelect.replaceChildren(new Option('未分类', ''), ...parents.map(category => new Option(category.name, category.id)), new Option('＋ 新增一级…', '__new__'));
          parentSelect.value = parentId;
          childSelect.replaceChildren(new Option(parent ? '仅一级' : '二级分类', ''), ...children.map(category => new Option(category.name, category.id)));
          if (parent?.is_active) childSelect.add(new Option('＋ 新增二级…', '__new__'));
          childSelect.value = selected?.parent_id != null ? String(selected.id) : '';
          parentSelect.disabled = saving;
          childSelect.disabled = saving || !parent?.is_active;
        };

        const changeCategory = async (level) => {
          const fromPending = !item.transaction.categoryId;
          const pickedParent = parentSelect.value;
          const control = level === 1 ? parentSelect : childSelect;
          let categoryId = control.value || pickedParent;
          saving = parentSelect.disabled = childSelect.disabled = true;
          try {
            if (categoryId === '__new__') {
              const parent = level === 2 ? categoriesById.get(pickedParent) : null;
              const category = await openImportCategoryDialog(parent);
              if (!category) return;
              categoryId = String(category.id);
              const scope = review.closest('.import-dialog') || root;
              scope.querySelectorAll('.import-table').forEach(importTable => {
                importTable.dispatchEvent(new CustomEvent('import-category-added', { bubbles: true, detail: category }));
              });
            }
            if (session?.closing || !editor.isConnected) return;
            const { transaction } = await saveRow(item.rowNumber, { transaction: { categoryId } });
            Object.assign(item.transaction, { categoryId: transaction.categoryId, category_l1: transaction.category_l1, category_l2: transaction.category_l2 });
            // Keep a newly classified row visible under the pending filter until the child is chosen.
            if (level === 1 && categoryId && fromPending) pickingChild.add(item.rowNumber);
            if (level === 2 || !categoryId) pickingChild.delete(item.rowNumber);
            refreshCategoryFilter();
          } catch (error) {
            if (!session?.closing) window.alert(error.message);
          } finally {
            saving = false;
            render();
          }
        };
        parentSelect.onchange = () => changeCategory(1);
        childSelect.onchange = () => changeCategory(2);
        render();
        return () => { if (!saving) render(); };
      });
      table.addEventListener('import-category-added', ({ detail: category }) => {
        categoriesById.set(String(category.id), category);
        renderCategoryEditors.forEach(render => render());
      });
      const noteRequests = new Map();
      const saveNote = textarea => {
        if (noteRequests.has(textarea)) return noteRequests.get(textarea);
        const item = items.get(Number(textarea.dataset.importNote));
        if (textarea.value === (item.transaction.note || '')) return Promise.resolve();
        const request = saveRow(item.rowNumber, { transaction: { note: textarea.value } }).then(saved => {
          item.transaction.note = saved.transaction.note;
        });
        noteRequests.set(textarea, request);
        const release = () => noteRequests.delete(textarea);
        request.then(release, release);
        return request;
      };
      const noteInputs = [...review.querySelectorAll('[data-import-note]')];
      noteInputs.forEach(textarea => {
        textarea.onchange = () => { void saveNote(textarea).catch(error => { if (!session?.closing) window.alert(error.message); }); };
      });
      review.querySelectorAll('[data-edit-import]').forEach((button) => { button.onclick = () => {
        const rowNumber = Number(button.dataset.editImport);
        const item = batch.items.find((row) => row.rowNumber === rowNumber);
        const tx = item.transaction;
        openTransactionDialog({ ...tx, amount_minor: Math.round(Number(tx.amount) * 100), category_id: tx.categoryId, is_deleted: 0 }, { onSave: async (payload) => {
          await apiRequest(`/api/imports/${batch.id}/items/${rowNumber}`, { method: 'PATCH', body: JSON.stringify({ transaction: payload }) });
          const scrollLeft = table.scrollLeft;
          await loadImportBatch(batch.id, session, { groupItems });
          const reloadedTable = review.querySelector('.table-state');
          if (reloadedTable) reloadedTable.scrollLeft = scrollLeft;
        } });
      }; });
      const confirm = review.querySelector('#confirm-import');
      const classification = session?.classification.get(batchId);
      if (batch.status === 'preview' && classification) {
        const notice = document.createElement('div');
        notice.className = classification.failed ? 'stats-error import-ai-status' : 'muted import-ai-status';
        const message = document.createElement('span');
        message.setAttribute('role', 'status');
        message.textContent = classification.message;
        notice.append(message);
        review.querySelector('.section-toolbar').after(notice);
        if (classification.failed) {
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'secondary-button';
          retry.dataset.retryImportAi = '';
          retry.textContent = '重试 AI 分类';
          notice.append(retry);
          retry.onclick = async () => {
            if (session.closing || retry.disabled || confirm.disabled) return;
            retry.disabled = confirm.disabled = table.inert = true;
            message.textContent = '正在重新分类…';
            notice.classList.replace('stats-error', 'muted');
            try {
              await Promise.all(pendingChanges);
              await Promise.all(noteInputs.map(saveNote));
              if (session.closing) return;
              await classifyImportPreview(batchId, session);
              if (session.closing || !review.isConnected) return;
              const scrollLeft = table.scrollLeft;
              await loadImportBatch(batchId, session, { initial: true, groupItems });
              const reloadedTable = review.querySelector('.table-state');
              if (reloadedTable) reloadedTable.scrollLeft = scrollLeft;
            } catch (error) {
              notice.classList.replace('muted', 'stats-error');
              message.textContent = '未能完成重试：' + error.message;
            } finally {
              retry.disabled = confirm.disabled = table.inert = false;
            }
          };
        }
      }
      if (confirm) confirm.onclick = async () => {
        if (session?.closing) return;
        confirm.disabled = true;
        try { await Promise.all([...noteInputs.map(saveNote), ...pendingChanges]); }
        catch (error) {
          confirm.disabled = false;
          if (!session?.closing) window.alert(error.message);
          return;
        }
        if (session?.closing) return;
        const selectedCount = batch.items.filter((item) => item.isSelected && item.status !== 'invalid').length;
        if (!selectedCount) { confirm.disabled = false; window.alert('请至少选择一条有效账单记录。'); return; }
        confirm.disabled = true; confirm.textContent = '正在导入…';
        const request = apiRequest('/api/imports/' + encodeURIComponent(batch.id) + '/confirm', { method: 'POST' });
        session?.confirmations.add(request);
        try {
          const result = await request;
          session?.batchIds.delete(batch.id);
          notify('导入完成：写入 ' + result.rowsCreated + ' 条');
          if (!session?.closing) await loadImportBatch(batch.id, session);
        } catch (error) { confirm.disabled = false; confirm.textContent = '确认导入'; if (!session?.closing) window.alert(error.message); }
        finally { session?.confirmations.delete(request); }
      };
    } catch (error) {
      if (initial) throw error;
      if (session?.closing) return;
      const notice = review.querySelector('.import-review-error') || document.createElement('p');
      notice.className = 'stats-error import-review-error';
      notice.setAttribute('role', 'alert');
      notice.textContent = '读取预览失败：' + error.message;
      review.prepend(notice);
    }
  }

  function renderTransactionsPage() {
    return `<div class="page-heading"><div><h1>交易记录</h1></div><button class="primary-button" id="add-transaction" type="button" disabled>+ 记一笔</button></div>
    <section class="panel transaction-panel"><form id="transaction-filter"><div class="filter-grid"><div class="month-range" id="tx-month-range"><button type="button" class="month-range-trigger" aria-expanded="false"><span id="tx-month-label"></span><span aria-hidden="true">▾</span></button><div class="month-range-popover month-picker-popover" hidden><div class="month-picker-header"><button class="icon-button" type="button" data-year-prev aria-label="上一年">‹</button><strong data-picker-year></strong><button class="icon-button" type="button" data-year-next aria-label="下一年">›</button></div><div class="month-picker-grid" data-month-grid></div><p class="month-picker-hint" data-range-hint>先选择开始月份，再选择结束月份</p></div><input id="tx-month-from" type="hidden"><input id="tx-month-to" type="hidden"><input type="hidden" name="dateFrom"><input type="hidden" name="dateTo"></div><label>收支方向<select name="direction"><option value="">全部</option><option>收入</option><option>支出</option><option>不计收支</option></select></label><label>一级分类<select name="categoryL1" id="transaction-category-l1"><option value="">全部</option></select></label><label>二级分类<select name="categoryL2" id="transaction-category-l2" disabled><option value="">全部</option></select></label><label>备注搜索<input name="noteQuery" type="search" placeholder="输入部分备注"></label></div><div class="filter-actions"><button class="primary-button" type="submit">筛选</button><button class="secondary-button" id="clear-transaction-filters" type="button">清除筛选</button></div></form><div id="transaction-list" class="table-state">正在加载…</div><div class="pagination transaction-pagination"><span id="transaction-count"></span><label>每页<select id="transaction-page-size"><option>10</option><option selected>20</option><option>30</option><option>50</option><option>100</option></select>条</label><button id="transaction-prev" class="secondary-button" type="button">上一页</button><span id="transaction-page-label">第 1 页</span><button id="transaction-next" class="secondary-button" type="button">下一页</button></div></section>`;
  }

  async function loadTransactions() {
    const table=document.querySelector('#transaction-list');if(!table)return;table.textContent='正在加载交易…';
    try {
      const form=document.querySelector('#transaction-filter'),l1=document.querySelector('#transaction-category-l1'),l2=document.querySelector('#transaction-category-l2'),from=document.querySelector('#tx-month-from'),to=document.querySelector('#tx-month-to');
      const today=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10),month=today.slice(0,7);
      const range=document.querySelector('#tx-month-range'),label=document.querySelector('#tx-month-label');
      initMonthRangePicker(range,from,to,label,today.slice(0,4)+'-01',month);
      range.onmonthrangechange=selected=>{form.elements.dateFrom.value=selected.from+'-01';const p=selected.to.split('-').map(Number);form.elements.dateTo.value=selected.to+'-'+String(new Date(Date.UTC(p[0],p[1],0)).getUTCDate()).padStart(2,'0');};
      let selectedL1=l1.value,selectedL2=l2.value;const pending=localStorage.getItem('finance:transactionFilter');if(pending){try{const x=JSON.parse(pending);if(x.dateFrom){from.value=x.dateFrom.slice(0,7);form.elements.dateFrom.value=x.dateFrom;}if(x.dateTo){to.value=x.dateTo.slice(0,7);form.elements.dateTo.value=x.dateTo;}if(x.categoryIds?.length)selectedL2=x.categoryIds[0];if(x.categoryL1Snapshot)form.dataset.categoryL1Snapshot=x.categoryL1Snapshot;if(x.categoryL2Snapshot)form.dataset.categoryL2Snapshot=x.categoryL2Snapshot;initMonthRangePicker(range,from,to,label,today.slice(0,4)+'-01',month);}catch{}localStorage.removeItem('finance:transactionFilter');}
      const startParts=from.value.split('-'),endParts=to.value.split('-');if(from.value>to.value)throw Error('开始月份不能晚于结束月份');form.elements.dateFrom.value||=from.value+'-01';form.elements.dateTo.value||=to.value+'-'+String(new Date(Date.UTC(Number(endParts[0]),Number(endParts[1]),0)).getUTCDate()).padStart(2,'0');
      const categories=(await apiRequest('/api/categories')).filter(category=>category.is_active&&category.parent_active!==0);window.__txCategories=categories;if(selectedL2&&!selectedL1){const picked=categories.find(x=>String(x.id)===String(selectedL2));if(picked?.parent_id)selectedL1=String(picked.parent_id);else if(picked){selectedL1=String(picked.id);selectedL2='';}}const parents=categories.filter(x=>x.parent_id===null);l1.innerHTML='<option value="">全部</option>'+parents.map(x=>'<option value="'+x.id+'">'+escapeHtml(x.name)+'</option>').join('');l1.value=selectedL1;
      const children=categories.filter(x=>String(x.parent_id)===l1.value);l2.innerHTML='<option value="">全部</option>'+children.map(x=>'<option value="'+x.id+'">'+escapeHtml(x.name)+'</option>').join('');l2.disabled=!l1.value||!children.length;l2.value=selectedL2;
      const query=new URLSearchParams({page:String(transactionState.page),pageSize:String(transactionState.pageSize),includeDeleted:'false'});for(const key of ['dateFrom','dateTo','direction','noteQuery']){const value=String(form.elements[key]?.value||'').trim();if(value)query.set(key,value);}
      let categoryIds=[];if(l2.value)categoryIds=[l2.value];else if(l1.value)categoryIds=categories.filter(x=>String(x.id)===l1.value||String(x.parent_id)===l1.value).map(x=>String(x.id));if(categoryIds.length)query.set('categoryIds',categoryIds.join(','));if(form.dataset.categoryL1Snapshot)query.set('categoryL1Snapshot',form.dataset.categoryL1Snapshot);if(form.dataset.categoryL2Snapshot)query.set('categoryL2Snapshot',form.dataset.categoryL2Snapshot);
      const result=await apiRequest('/api/transactions?'+query);if(result.page>Math.max(1,result.totalPages)){transactionState.page=Math.max(1,result.totalPages);return loadTransactions();}
      document.querySelector('#transaction-page-size').value=String(result.pageSize);document.querySelector('#transaction-count').textContent='共 '+result.total+' 条';document.querySelector('#transaction-page-label').textContent='第 '+result.page+' / '+Math.max(1,result.totalPages)+' 页';document.querySelector('#transaction-prev').disabled=result.page<=1;document.querySelector('#transaction-next').disabled=result.page>=result.totalPages;
      if(!result.items.length)table.innerHTML='<div class="empty-state">没有符合筛选条件的交易记录</div>';else{
        table.innerHTML='<table class="data-table transaction-table"><thead><tr><th>日期</th><th>收支</th><th>金额</th><th>分类</th><th>来源 / 账户</th><th>交易类型</th><th>标记</th><th>备注</th><th>操作</th></tr></thead><tbody>'+result.items.map(tx=>'<tr><td>'+escapeHtml(tx.date)+(tx.time?'<br><small>'+escapeHtml(tx.time)+'</small>':'')+'</td><td>'+escapeHtml(tx.direction)+'</td><td class="amount-cell">'+escapeHtml(moneyText(tx.amount_minor,tx.currency))+'</td><td>'+escapeHtml(tx.category_l1)+(tx.category_l2?'<br><small>'+escapeHtml(tx.category_l2)+'</small>':'')+'</td><td>'+escapeHtml(tx.source)+(tx.account?'<br><small>'+escapeHtml(tx.account)+'</small>':'')+'</td><td>'+escapeHtml(tx.transaction_type)+'</td><td>'+(tx.is_refund==='是'?'退款 ':'')+(tx.is_transfer==='是'?'转账':'')+'</td><td class="transaction-note-cell">'+escapeHtml(tx.note)+'</td><td>'+ (tx.is_deleted?'<button class="table-action" data-restore-tx="'+encodeURIComponent(tx.transaction_id)+'">恢复</button>':'<button class="table-action" data-edit-tx="'+encodeURIComponent(tx.transaction_id)+'">编辑</button> <button class="table-action danger-action" data-delete-tx="'+encodeURIComponent(tx.transaction_id)+'">删除</button>')+'</td></tr>').join('')+'</tbody></table>';
        table.querySelectorAll('[data-edit-tx]').forEach(btn=>btn.onclick=async()=>{const id=decodeURIComponent(btn.dataset.editTx);await openTransactionDialog(await apiRequest('/api/transactions/'+encodeURIComponent(id)));});
        table.querySelectorAll('[data-delete-tx]').forEach(btn=>btn.onclick=async()=>{if(!confirm('删除这笔交易？记录会移入已删除状态，可恢复。'))return;try{await apiRequest('/api/transactions/'+btn.dataset.deleteTx+'/delete',{method:'POST'});notify('交易已移入已删除记录');await loadTransactions();}catch(e){alert(e.message);}});
        table.querySelectorAll('[data-restore-tx]').forEach(btn=>btn.onclick=async()=>{try{await apiRequest('/api/transactions/'+btn.dataset.restoreTx+'/restore',{method:'POST'});notify('交易已恢复');await loadTransactions();}catch(e){alert(e.message);}});
      }
      bindTransactionControls();
    }catch(error){table.textContent='交易列表加载失败：'+error.message;}
  }

  function bindTransactionControls() {
    const form=document.querySelector('#transaction-filter');form.onsubmit=e=>{e.preventDefault();transactionState.page=1;loadTransactions();};
    document.querySelector('#transaction-page-size').onchange=e=>{transactionState.pageSize=Number(e.target.value);transactionState.page=1;loadTransactions();};
    document.querySelector('#transaction-prev').onclick=()=>{transactionState.page=Math.max(1,transactionState.page-1);loadTransactions();};document.querySelector('#transaction-next').onclick=()=>{transactionState.page+=1;loadTransactions();};
    document.querySelector('#clear-transaction-filters').onclick=()=>{form.reset();delete form.dataset.categoryL1Snapshot;delete form.dataset.categoryL2Snapshot;document.querySelector('#tx-month-from').value='';document.querySelector('#tx-month-to').value='';document.querySelector('#transaction-category-l1').value='';document.querySelector('#transaction-category-l2').innerHTML='<option value="">全部</option>';transactionState.page=1;loadTransactions();};
    document.querySelector('#transaction-category-l1').onchange=()=>{const parent=document.querySelector('#transaction-category-l1').value;document.querySelector('#transaction-category-l2').innerHTML='<option value="">全部</option>'+((window.__txCategories||[]).filter(x=>String(x.parent_id)===parent).map(x=>'<option value="'+x.id+'">'+escapeHtml(x.name)+'</option>').join(''));document.querySelector('#transaction-category-l2').disabled=!parent;};
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  async function apiRequest(url, options = {}) {
    const response = await fetch(url, { ...options, headers: { 'content-type': 'application/json', ...(options.headers || {}) } });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `请求失败 (${response.status})`);
    return payload;
  }

  async function openTransactionDialog(transaction = null, options = {}) {
    try {
      const categories = await apiRequest('/api/categories');
      let dialog = document.querySelector('#transaction-dialog');
      if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'transaction-dialog';
        dialog.className = 'transaction-dialog';
        document.body.append(dialog);
      }
      const selectedCategory = categories.find(item => String(item.id) === String(transaction?.category_id));
      const selectedParentId = selectedCategory?.parent_id ?? selectedCategory?.id;
      const isActive = item => item.is_active && item.parent_active !== 0;
      const optionForCategory = item => {
        const option = new Option(item.name + (isActive(item) ? '' : '（已停用）'), item.id);
        option.disabled = !isActive(item);
        return option;
      };
      const value = (key, fallback = '') => escapeHtml(transaction?.[key] ?? fallback);
      const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      dialog.innerHTML = `<form id="transaction-form"><div class="dialog-heading"><div><h2>${transaction ? '编辑交易' : '手动记一笔'}</h2></div><button class="icon-button" type="button" id="close-transaction" aria-label="关闭">×</button></div><div class="transaction-form-grid"><label>日期<input name="date" type="date" required value="${value('date', today)}"></label><input name="time" type="hidden" value="${value('time', '00:00:00')}"><label>收支方向<select name="direction"><option ${transaction?.direction === '支出' || !transaction ? 'selected' : ''}>支出</option><option ${transaction?.direction === '收入' ? 'selected' : ''}>收入</option><option ${transaction?.direction === '不计入收支' ? 'selected' : ''}>不计入收支</option></select></label><label>金额<input name="amount" type="number" min="0" step="0.01" required value="${transaction ? (transaction.amount_minor / 100).toFixed(2) : ''}"></label><label>币种<input name="currency" maxlength="3" required value="${value('currency', 'CNY')}"></label><label>来源<input name="source" maxlength="80" value="${value('source', '手动记账')}"></label><input name="account" type="hidden" value="${value('account')}"><label>一级分类<select id="transaction-category-parent"></select></label><label>二级分类<select name="categoryId" id="transaction-category-child"></select></label><input name="merchant" type="hidden" value="${value('merchant')}"><input name="transaction_type" type="hidden" value="${value('transaction_type')}"><input name="is_refund" type="hidden" value="${value('is_refund', '否')}"><input name="is_transfer" type="hidden" value="${value('is_transfer', '否')}"><label class="wide-field">备注<textarea name="note" rows="3">${value('note')}</textarea></label></div><div class="dialog-actions"><button class="text-button" type="button" id="cancel-transaction">取消</button><button class="primary-button" type="submit">保存</button></div></form>`;
      dialog.querySelector('#close-transaction').onclick = () => dialog.close();
      dialog.querySelector('#cancel-transaction').onclick = () => dialog.close();
      const form = dialog.querySelector('#transaction-form');
      const date = form.elements.date;
      date.addEventListener('click', () => {
        try { date.showPicker?.(); } catch { /* The native date input still handles the click. */ }
      });
      const parent = form.querySelector('#transaction-category-parent');
      const child = form.querySelector('#transaction-category-child');
      const parents = categories.filter(item => item.parent_id === null && (isActive(item) || item.id === selectedParentId));
      parent.replaceChildren(new Option('未分类', ''), ...parents.map(optionForCategory));
      parent.value = selectedParentId == null ? '' : String(selectedParentId);
      const updateChildren = (selectedId = '') => {
        const children = categories.filter(item => String(item.parent_id) === parent.value
          && (isActive(item) || String(item.id) === selectedId));
        const parentOnly = new Option(parent.value ? '仅一级' : '请先选择一级分类', '');
        parentOnly.disabled = Boolean(parent.selectedOptions[0]?.disabled && selectedId);
        child.replaceChildren(parentOnly, ...children.map(optionForCategory));
        child.value = selectedId;
        child.disabled = children.length === 0;
      };
      parent.onchange = () => updateChildren();
      updateChildren(selectedCategory?.parent_id != null ? String(selectedCategory.id) : '');

      const submit = form.querySelector('button[type="submit"]');
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (submit.disabled) return;
        const payload = Object.fromEntries(new FormData(form).entries());
        payload.categoryId = child.value || parent.value;
        submit.disabled = true;
        try {
          if (options.onSave) await options.onSave(payload);
          else {
            const url = transaction ? `/api/transactions/${encodeURIComponent(transaction.transaction_id)}` : '/api/transactions';
            await apiRequest(url, { method: transaction ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
          }
        } catch (error) {
          window.alert(error.message);
          return;
        } finally {
          submit.disabled = false;
        }
        dialog.close();
        notify(transaction ? '交易已更新' : '已新增交易');
        if (options.onSave) return;
        const route = ui.resolveRoute(window.location.hash);
        if (route === 'transactions') { transactionState.page = 1; await loadTransactions(); }
        if (route === 'overview') await loadStatistics();
      };
      dialog.showModal();
    } catch (error) { window.alert(error.message); }
  }

  async function loadCategoryManagement() {
    const categoryList = document.querySelector('#category-list');
    if (!categoryList) return;
    try {
      const categories = await apiRequest('/api/categories');
      const parents = new Map();
      const items = [];
      for (const row of categories.filter((item) => item.parent_id === null)) {
        const parent = { id: row.id, name: row.name, active: row.is_active, children: [] };
        parents.set(row.id, parent);
      }
      for (const row of categories) {
        if (row.parent_id === null) continue;
        const parent = parents.get(row.parent_id);
        if (parent) parent.children.push({ id: row.id, name: row.name, active: row.is_active, parentName: parent.name });
      }
      for (const parent of parents.values()) {
        items.push({ ...parent, isParent: true });
        for (const child of parent.children) items.push({ ...child, isParent: false });
      }
      categoryList.innerHTML = '<div class="category-tree">' + [...parents.values()].map(parent => '<section class="category-tree-parent"><div class="category-tree-row" data-category-collapse="' + parent.id + '" role="button" tabindex="0" aria-expanded="true"><strong>' + escapeHtml(parent.name) + '</strong><span class="status-pill ' + (parent.active?'active':'inactive') + '">' + (parent.active?'启用':'停用') + '</span><button class="table-action" data-edit-category="' + parent.id + '" data-name="' + escapeHtml(parent.name) + '">编辑</button><button class="table-action danger-action" type="button" data-delete-category="' + parent.id + '">删除</button></div><div class="category-tree-children" data-category-children="' + parent.id + '">' + parent.children.map(child => '<div class="category-tree-row"><span>' + escapeHtml(child.name) + '</span><span class="status-pill ' + (child.active?'active':'inactive') + '">' + (child.active?'启用':'停用') + '</span><button class="table-action" data-edit-category="' + child.id + '" data-name="' + escapeHtml(child.name) + '">编辑</button><button class="table-action danger-action" type="button" data-delete-category="' + child.id + '">删除</button></div>').join('') + '</div></section>').join('') + '</div>';
      categoryList.querySelectorAll('[data-category-collapse]').forEach(row => {
        const toggle = () => { const children=categoryList.querySelector('[data-category-children="'+row.dataset.categoryCollapse+'"]'); if(!children)return; children.hidden=!children.hidden; row.setAttribute('aria-expanded',String(!children.hidden)); };
        row.onclick = event => { if(event.target.closest('.table-action'))return; toggle(); };
        row.onkeydown = event => { if((event.key==='Enter'||event.key===' ')&&!event.target.closest('.table-action')){event.preventDefault();toggle();} };
      });
      const activeParents = [...parents.values()].filter((item) => item.active);
      document.querySelector('#category-parent').innerHTML = `<option value="">作为一级分类</option>${activeParents.map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('')}`;
      bindCategoryActions();
    } catch (error) {
      categoryList.textContent = `分类加载失败：${error.message}`;
    }
  }

  function bindCategoryActions() {
    const form = document.querySelector('#category-form');
    document.querySelector('#new-category').onclick = () => { form.hidden = false; document.querySelector('#category-name').focus(); };
    document.querySelector('#cancel-category').onclick = () => { form.reset(); form.hidden = true; };
    form.onsubmit = async (event) => {
      event.preventDefault();
      try {
        await apiRequest('/api/categories', { method: 'POST', body: JSON.stringify({ name: document.querySelector('#category-name').value, parentId: document.querySelector('#category-parent').value || null }) });
        form.reset(); form.hidden = true; await loadCategoryManagement();
      } catch (error) { window.alert(error.message); }
    };
    document.querySelectorAll('[data-edit-category]').forEach((button) => { button.onclick = async () => {
      const name = window.prompt('修改分类名称', button.dataset.name);
      if (name === null) return;
      try { await apiRequest(`/api/categories/${button.dataset.editCategory}`, { method: 'PATCH', body: JSON.stringify({ name }) }); await loadCategoryManagement(); }
      catch (error) { window.alert(error.message); }
    }; });
    document.querySelectorAll('[data-delete-category]').forEach(button => {
      button.onclick = async () => {
        const row = button.closest('.category-tree-row');
        const name = row.querySelector('[data-edit-category]').dataset.name;
        if (!window.confirm('确定删除分类「' + name + '」？')) return;
        try {
          await apiRequest('/api/categories/' + button.dataset.deleteCategory, { method: 'DELETE' });
          await loadCategoryManagement();
        } catch (error) { window.alert(error.message); }
      };
    });
  }

  async function checkLocalService() {
    try {
      const response = await fetch('/api/health', { cache: 'no-store' });
      if (!response.ok) throw new Error('service unavailable');
      const result = await response.json();
      if (!result.ok || result.database !== 'ready') throw new Error('database unavailable');
      serviceAvailable = true;
    } catch { serviceAvailable = false; }
    document.querySelectorAll('.primary-button').forEach((button) => { button.disabled = !serviceAvailable; });
  }

  document.querySelectorAll('.nav-group').forEach(group => group.addEventListener('click', (event) => {
    const nav = group.nextElementSibling;
    const expanded = event.currentTarget.getAttribute('aria-expanded') === 'true';
    event.currentTarget.setAttribute('aria-expanded', String(!expanded));
    nav.hidden = expanded;
  }));
  document.querySelector('#settings-button').addEventListener('click', () => { window.location.hash = '#/settings'; });
  window.addEventListener('hashchange', renderRoute);
  renderRoute();
  checkLocalService();
})();
