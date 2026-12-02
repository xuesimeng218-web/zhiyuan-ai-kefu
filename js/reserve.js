(function () {
  'use strict';
  const C = globalThis.ReserveCore, R = globalThis.ReserveReceipt, T = globalThis.ReserveTestData, H = globalThis.ReserveHistory;
  const KEY = 'zy_kb_customer_reserve_v1', TEST_KEY = 'zy_kb_customer_reserve_test_v1', BACKUP = 'zy-kb-customer-reserve-backup', TEST_BACKUP = 'zy-kb-customer-reserve-test-backup';
  let selected = '', query = '', sort = 'recent', filters = {}, receiptKind = 'operation', receiptEntryId = '', busy = false;
  let searchVisible = true, searchSubmitted = false, testMode = false, receiptOpen = false, receiptWorkspace = false, receiptOrderId = '', guideOpen = true;
  const $ = (s, root = document) => root.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s]));
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const notify = m => globalThis.toast ? globalThis.toast(m) : alert(m);
  function readKey(key) { const raw = localStorage.getItem(key); return raw === null ? C.empty() : H.validate(JSON.parse(raw)); }
  function readFormal() { return readKey(KEY); }
  function activeKey() { return testMode ? TEST_KEY : KEY; }
  function read() { return readKey(activeKey()); }
  async function commit(change, expected, afterWrite) {
    if (testMode) throw new Error('请先返回正式模式，再修改或恢复正式账本');
    return commitKey(KEY, change, expected, afterWrite);
  }
  function commitActive(change, expected) { return commitKey(activeKey(), change, expected); }
  async function commitKey(storageKey, change, expected, afterWrite) {
    if (busy) throw new Error('操作正在保存，请勿重复提交');
    if (!navigator.locks?.request) throw new Error('资金写入需要支持 Web Locks 的浏览器及安全环境，请通过 localhost 或 HTTPS 使用最新版 Chrome / Edge');
    busy = true;
    try {
      return await navigator.locks.request(storageKey, () => {
        const raw = localStorage.getItem(storageKey);
        if (expected !== undefined && raw !== expected) throw new Error('账本已在其他窗口更新，请重新打开操作窗口并核对余额');
        const db = raw === null ? C.empty() : H.validate(JSON.parse(raw));
        const next = H.validate(change(db));
        // A single atomic setItem persists the complete document; balances are always derived.
        localStorage.setItem(storageKey, JSON.stringify(next));
        try { afterWrite?.(); } catch (error) {
          if (raw === null) localStorage.removeItem(storageKey); else localStorage.setItem(storageKey, raw);
          throw error;
        }
        return next;
      });
    } finally { busy = false; }
  }
  function registered() {
    if (testMode) return [];
    try {
      const doc = JSON.parse(localStorage.getItem('zy_kb_customer_codes_v1') || '{"records":[]}');
      return (doc.records || []).filter(c => /^C\d{6}$/.test(c.code));
    } catch (_) { return []; }
  }
  function matches(db) {
    const all = new Map(registered().map(c => [c.code, { code: c.code, name: '', updatedAt: c.createdAt || '', registered: true }]));
    db.customers.forEach(c => all.set(c.code, c));
    let rows = [...all.values()].filter(c => c.code.includes(query.trim().toUpperCase()));
    if (sort === 'balance') rows.sort((a, b) => C.summary(db, b.code).balance - C.summary(db, a.code).balance || a.code.localeCompare(b.code));
    else rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.code.localeCompare(b.code));
    return rows;
  }
  const button = (action, label, value = '', primary = false, disabled = false) => `<button type="button" class="btn${primary ? ' primary' : ''}" data-reserve-action="${action}" data-value="${esc(value)}"${disabled ? ' disabled' : ''}>${label}</button>`;
  const field = (name, label, type = 'text', value = '', required = true, extra = '') => `<label>${label}<input name="${name}" type="${type === 'date' ? 'text' : type}" ${type === 'date' ? 'data-reserve-date readonly placeholder="YYYY-MM-DD"' : ''} value="${esc(value)}" ${required ? 'required' : ''} ${extra}></label>`;
  const moneyField = (name, label, value = '') => field(name, label, 'number', value, true, 'min="0.01" max="1000000000" step="0.01"');
  const noteField = (value = '') => `<label class="reserve-span-full">内部备注（选填）<textarea name="note" rows="1" maxlength="500">${esc(value)}</textarea></label>`;
  const fundingField = (value='') => `<label>资金说明<select name="fundingNote" required><option value="">请选择资金说明</option>${C.FUNDING_NOTES.map(v=>`<option${v===value?' selected':''}>${esc(v)}</option>`).join('')}</select></label>`;
  const crmField = () => `<label>是否需要录入 CRM<select name="crmStatus" required autocomplete="off"><option value="">请选择是否需要录入 CRM</option><option value="pending">需要</option><option value="not_required">不需要</option></select></label>`;
  function crmDialog(id) {
    const db=read(), e=db.entries.find(e=>e.id===id && e.code===selected);
    if(!e || e.type==='reversal') throw new Error('请选择原资金业务操作');
    dialog('编辑 CRM 状态',`<p>当前：${esc(C.crmLabel(e))}。仅记录人工处理状态，不连接 CRM。</p><label>改为<select name="crmStatus" required><option value="">请选择</option><option value="pending">待录入</option><option value="not_required">无需录入</option></select></label>`, '保存状态', {type:'crm-edit',originalId:id,expected:localStorage.getItem(activeKey()),space:activeKey()});
  }
  async function completeCRM(id) {
    const expected=localStorage.getItem(activeKey()), e=read().entries.find(e=>e.id===id && e.code===selected);
    if(!e) throw new Error('当前客户流水不存在');
    if(!confirm('请确认本次业务已在 CRM 中人工录入。标记只更新本地状态，不会向 CRM 写入数据。')) return;
    await commitActive(db=>H.setCRM(db,id,'completed',true),expected); render(); notify('已标记录入 CRM');
  }
  function crmHistory(id) {
    const db=read(), e=db.entries.find(e=>e.id===id && e.code===selected); if(!e) throw new Error('当前客户流水不存在');
    const logs=db.logs.filter(log=>{
      if(log.action!=='修改 CRM 状态' || log.code!==selected) return false;
      const d=JSON.parse(log.detail); return d.token===e.token && d.batchId===e.batchId && d.type===e.type;
    });
    dialog('CRM 状态变更记录',`<p>当前：${esc(C.crmLabel(e))} · 操作人员：未记录</p>${logs.length?logs.map(log=>{const d=JSON.parse(log.detail);return `<p>${esc(displayTime(log.at))} · ${esc(d.before)} → ${esc(d.after)}</p>`;}).join(''):'<p>暂无状态变更记录</p>'}`);
  }
  function crmActions(e) {
    return `<div class="reserve-crm-actions">${e.type==='reversal'?`<span class="reserve-crm-status">CRM：${esc(C.crmLabel(e))}</span>`:button('crm-edit',`CRM：${esc(C.crmLabel(e))} ▾`,e.id)+(e.crmStatus==='pending'?button('crm-complete','标记已录入 CRM',e.id):'')}</div>`;
  }
  function status(db, e) {
    if (db.entries.some(r => r.type === 'reversal' && r.originalId === e.id)) return '已冲正';
    if (e.type !== 'debit') return '—';
    const amount = C.refunded(db, e.id); return amount === 0 ? '未退款' : amount === e.amount ? '全额退款' : '部分退款';
  }
  function filtered(db) {
    return db.entries.filter(e => e.code === selected && (!filters.serviceAccount || (e.serviceAccount || '').toLowerCase().includes(filters.serviceAccount.toLowerCase())) && (!filters.from || e.date >= filters.from) && (!filters.to || e.date <= filters.to) && (!filters.type || e.type === filters.type || (filters.type === 'initial-deposit' && e.type === 'deposit' && e.initial) || (filters.type === 'additional-deposit' && e.type === 'deposit' && !e.initial)) && (!filters.product || (e.product || db.entries.find(o => o.id === e.originalId)?.product || '').toLowerCase().includes(filters.product.toLowerCase())) && (!filters.package || (e.package || db.entries.find(o => o.id === e.originalId)?.package || '').toLowerCase().includes(filters.package.toLowerCase()))).map((e, i) => ({ e, i })).sort((a, b) => b.e.date.localeCompare(a.e.date) || b.i - a.i).map(x => x.e);
  }
  // Display-only account state; never writes a status or balance back to storage.
  function accountState(db, code) {
    if (!db.customers.some(c => c.code === code)) return { key: 'unopened', label: '未建立账户' };
    const settled = C.summary(db, code).balance === 0 && (db.entries.some(e => e.code === code) || (db.recycleBin||[]).some(bin=>bin.code===code && bin.entries.length));
    return settled ? { key: 'settled', label: '已结清' } : { key: 'normal', label: '正常账户' };
  }
  function stateBadge(db, code) {
    const state = accountState(db, code), c = db.customers.find(c => c.code === code);
    return `<span class="reserve-state reserve-state-${state.key}">${state.label}</span>${c?.status === 'paused' ? '<span class="reserve-state reserve-state-paused">已暂停</span>' : ''}`;
  }
  function selectCustomer(code) {
    close(); selected = code; searchVisible = false; searchSubmitted = false;
    query = ''; filters = {}; receiptKind = 'operation'; receiptEntryId = ''; receiptOpen = false; receiptWorkspace = false; receiptOrderId = ''; guideOpen = false; rememberCustomer(code); render();
  }
  function recentKey() { return testMode ? 'zy_kb_customer_reserve_test_recent_v1' : 'zy_kb_customer_reserve_recent_v1'; }
  function loadRecent() {
    const raw=localStorage.getItem(recentKey()); if(raw===null) return [];
    const rows=JSON.parse(raw);
    if(!Array.isArray(rows) || rows.some(code=>typeof code!=='string' || !/^C\d{6}$/.test(code))) throw new Error('最近搜索格式无效');
    return [...new Set(rows)].slice(0,8);
  }
  function rememberCustomer(code) {
    try { localStorage.setItem(recentKey(),JSON.stringify([code,...loadRecent().filter(item=>item!==code)].slice(0,8))); }
    catch(_) { notify('最近搜索保存失败，不影响客户账户与流水'); }
  }
  function removeRecent(code) { try { localStorage.setItem(recentKey(),JSON.stringify(loadRecent().filter(item=>item!==code))); } catch(_) { notify('最近搜索暂时无法修改'); } }
  function recentCustomers() {
    let rows; try { rows=loadRecent(); } catch(_) { rows=[]; }
    return `<nav class="reserve-recents" aria-label="最近搜索客户编码">${rows.length ? rows.map(code=>`<span class="reserve-recent-tag${code===selected?' is-current':''}"><button type="button" data-reserve-action="recent-select" data-value="${esc(code)}"${code===selected?' aria-current="true"':''}>${esc(code)}</button><button type="button" class="reserve-recent-remove" data-reserve-action="remove-recent" data-value="${esc(code)}" aria-label="移除 ${esc(code)} 的搜索历史">×</button></span>`).join('') : '<span class="reserve-muted">最近查询的客户编码将显示在这里</span>'}</nav>`;
  }
  function beginnerGuide() {
    const scenarios = [
      ['新客户首次预存','新增客户 → 选择初始预存 → 填写金额及日期 → 保存 → 复制回执'],
      ['老客户剩余费用录入','新增或查询客户 → 选择历史余额转入 → 填写剩余金额 → 保存'],
      ['客户追加预存','查询客户 → 资金转入 → 选择追加预存 → 填写金额 → 复制回执'],
      ['客户购买套餐','查询客户 → 套餐扣款 → 选择产品、套餐及周期 → 填写对应账号 → 核对金额 → 保存并复制回执'],
      ['客户售后退款','查询客户 → 售后退款 → 选择原消费订单 → 登记退款金额 → 复制回执'],
      ['客户要求退回余额','查询客户 → 余额退回 → 填写实际退回金额 → 核对并保存'],
      ['查询及发送客户回执','查询客户 → 客户回执 → 选择对应资金记录 → 一键复制'],
      ['资金流水录入错误','查询客户 → 找到对应流水 → 编辑或删除 → 核对账户余额']
    ];
    return `<details class="reserve-card reserve-guide"${guideOpen?' open':''}><summary>${selected ? '查看操作指南' : '新手操作指南'}</summary><ol>${scenarios.map(([title,path])=>`<li><b>${title}</b><span>${path}</span></li>`).join('')}</ol><p>操作前核对客户、资金来源和金额；历史费用转入后请在原 CRM 标记。本地数据不跨设备同步，请定期备份。</p></details>`;
  }
  const cycleField = (value='月付', legacy=false) => `<label>套餐周期<select name="billingCycle" data-reserve-cycle>${legacy?'<option value="">未登记（历史记录）</option>':''}${C.CYCLES.map(c=>`<option${c===value?' selected':''}>${c}</option>`).join('')}</select></label>`;
  const accountField = (value='') => field('serviceAccount','对应账号','text',value,false,'maxlength="200" placeholder="建议填写邮箱或账号标识"');
  function singleDebitFields(db) {
    const products=[...new Set(['ChatGPT','Claude','Gemini','Grok','Cursor','Perplexity','POE','KYC 验证费用','其他',...db.catalog.map(c=>c.product)])];
    return `<label>产品名称<input name="product" data-reserve-product list="reserveProductOptions" placeholder="选择或填写产品" maxlength="120" required><datalist id="reserveProductOptions">${products.map(product=>`<option value="${esc(product)}">`).join('')}</datalist></label><label>套餐档位<input name="package" data-reserve-package list="reservePackageOptions" maxlength="120" placeholder="选择或填写一个套餐" required></label><datalist id="reservePackageOptions"></datalist><p class="reserve-muted reserve-span-full" data-reserve-price-hint></p>`;
  }
  function syncSingleProduct() {
    const dlg=$('#reserveDialog'), product=$('[name="product"]',dlg)?.value, list=$('#reservePackageOptions',dlg);
    if(!list) return;
    list.innerHTML=read().catalog.filter(c=>c.product===product).map(c=>`<option value="${esc(c.package)}">¥${C.format(c.price)}</option>`).join('');
    syncSinglePrice(); syncPreview();
  }
  function syncSinglePrice() {
    const dlg=$('#reserveDialog'); if(!dlg || dlg.reserveContext.type!=='debit') return;
    const product=$('[name="product"]',dlg)?.value, plan=$('[name="package"]',dlg)?.value, cycle=$('[name="billingCycle"]',dlg)?.value;
    const price=C.referencePrice(read(),product,plan,cycle), amount=$('[name="amount"]',dlg), ctx=dlg.reserveContext;
    const hint=$('[data-reserve-price-hint]',dlg); if(hint) hint.textContent=price===undefined?'该周期未配置唯一参考价格，请手动填写实际扣款金额。':`参考价 ¥${C.format(price)}，可修改实际扣款金额。`;
    const next=price===undefined?'':(price/100).toFixed(2);
    if(amount.value && amount.value!==ctx.referenceAmount && amount.value!==next && !confirm('产品、套餐或周期已切换。是否覆盖手动金额？取消将保留原金额，请核对后保存。')) return;
    amount.value=next; ctx.referenceAmount=next;
  }

  function requireFormalMode() { if(testMode) throw new Error('请返回正式模式操作正式回收站'); }
  function editHistory(id) {
    requireFormalMode(); const db=read(), e=db.entries.find(row=>row.id===id && row.code===selected);
    if(!e) throw new Error('当前客户流水不存在');
    dialog('编辑正式流水',`<p class="reserve-span-full">客户：${esc(e.code)} · ${esc(C.label(e))} · 原金额 ¥${C.format(e.amount)}</p>${e.type==='debit'?field('product','产品名称','text',e.product,true,'maxlength="120"')+field('package','套餐档位','text',e.package,true,'maxlength="120"')+cycleField(C.cycleOf(e),true)+accountField(e.serviceAccount):''}${field('amount','实际金额（元）','number',(e.amount/100).toFixed(2),true,`min="0.01" step="0.01"${e.type==='reversal'?' readonly':''}`)}${field('date','业务日期','date',e.date)}${noteField(e.note)}<div class="reserve-confirm reserve-span-full" data-reserve-confirm></div>`, '核对并保存', {type:'history-edit',code:e.code,originalId:id,expected:localStorage.getItem(KEY),space:KEY});
    syncPreview();
  }
  async function deleteHistory(id) {
    requireFormalMode(); const db=read(), e=db.entries.find(row=>row.id===id && row.code===selected); if(!e) throw new Error('当前客户流水不存在');
    const expected=localStorage.getItem(KEY), rows=H.deletion(db,id), preview=H.remove(db,id);
    if(!confirm(`移入回收站前请核对：\n客户编码：${e.code}\n业务日期：${e.date}\n资金项目：${C.label(e)}\n原始金额：¥${C.format(e.amount)}\n包含本操作及关联退款／冲正共 ${rows.length} 条：\n${rows.slice(0,10).map(row=>`${row.date} ${C.label(row)} ¥${C.format(row.amount)}`).join('\n')}${rows.length>10?'\n其余关联记录也将一并进入回收站':''}\n删除后预计余额：¥${C.format(C.summary(preview,e.code).balance)}\n可从回收站恢复，确认删除？`)) return;
    await commitActive(current=>H.remove(current,id),expected); close(); receiptEntryId=''; receiptOpen=false; render(); notify('已移入回收站，关联余额已重算');
  }
  function recycleBin() {
    requireFormalMode(); const db=read(), bins=(db.recycleBin||[]).slice().reverse();
    dialog('正式流水回收站',`<p>回收记录不参与余额。恢复将重新校验关联订单与余额；永久删除无法通过此页面撤销。</p>${bins.length?bins.map(bin=>`<article class="reserve-trash-item"><strong>${esc(bin.code)} · ${bin.entries.length} 条记录</strong><p>${bin.entries.map(e=>`${esc(e.date)} ${esc(C.label(e))} ¥${C.format(e.amount)}`).join('<br>')}</p><p class="reserve-muted">删除于 ${esc(displayTime(bin.deletedAt))}</p><div class="reserve-actions">${button('restore-history','恢复',bin.id)}${button('purge-history','永久删除',bin.id)}</div></article>`).join(''):'<p>回收站为空</p>'}`);
  }
  async function restoreHistory(id) {
    requireFormalMode(); const db=read(), expected=localStorage.getItem(KEY), bin=(db.recycleBin||[]).find(b=>b.id===id);
    if(!bin) throw new Error('回收记录不存在');
    const preview=H.restore(db,id);
    if(!confirm(`恢复客户 ${bin.code} 的 ${bin.entries.length} 条流水？恢复后余额 ¥${C.format(C.summary(preview,bin.code).balance)}。`)) return;
    await commitActive(current=>H.restore(current,id),expected); render(); recycleBin(); notify('流水已恢复，余额已重算');
  }
  async function purgeHistory(id) {
    requireFormalMode(); const db=read(), expected=localStorage.getItem(KEY), bin=(db.recycleBin||[]).find(b=>b.id===id); if(!bin) throw new Error('回收记录不存在');
    H.purge(db,id);
    if(!confirm(`永久删除客户 ${bin.code} 的 ${bin.entries.length} 条回收流水？此操作无法从回收站撤销。`)) return;
    if(!confirm('最后确认：永久删除这些回收记录及对应修改前副本？已有外部备份不会被删除。')) return;
    await commitActive(current=>H.purge(current,id),expected); render(); recycleBin(); notify('回收记录已永久删除');
  }
  function searchPanel(db) {
    const rows = searchSubmitted ? matches(db) : [];
    return `<section class="reserve-search-strip" aria-label="客户查询"><form data-reserve-form="search" class="reserve-search"><input name="query" aria-label="客户编码" type="search" placeholder="输入完整或部分编码，例如 C000001" value="${esc(query || (!searchVisible ? selected : ''))}" autocomplete="off"><button class="btn primary">查询</button>${button('clear-search', '清空')}${selected ? button('switch', '切换客户') : ''}${button('customer', '新增客户')}</form>
      ${searchSubmitted ? `<div class="reserve-results-head"><span role="status">${rows.length ? `找到 ${rows.length} 位客户` : '未找到该客户'}</span><label>排列方式<select data-reserve-sort><option value="recent"${sort === 'recent' ? ' selected' : ''}>最近操作</option><option value="balance"${sort === 'balance' ? ' selected' : ''}>余额从高到低</option></select></label></div><div class="reserve-results" aria-label="客户搜索结果">${rows.length ? rows.map(row => `<button type="button" class="reserve-result" data-reserve-action="select" data-value="${esc(row.code)}"><strong>${esc(row.code)}</strong><span>¥${C.format(C.summary(db, row.code).balance)}</span><span>${stateBadge(db, row.code)}</span></button>`).join('') : `<p>请核对客户编码，或${button('customer', '新增客户')}。</p>`}</div>` : ''}</section>`;
  }
  function unopenedAccount(db, c) {
    return `<section class="reserve-card reserve-account"><div class="reserve-account-compact-title"><strong>${esc(c.code)}</strong>${stateBadge(db, c.code)}${button('establish', '建立备用金账户', c.code, true)}</div><p class="reserve-muted">该客户编码已存在，建立账户并登记初始资金，即可查看流水。</p></section>`;
  }
  function maintenance() {
    return `<button type="button" class="btn reserve-maintenance-launcher" data-reserve-action="maintenance">数据维护</button>`;
  }
  function maintenanceDialog() {
    const ready=read().customers.some(c=>c.code===selected);
    dialog('数据维护' + (testMode ? ' · 测试空间' : ''), `<div class="reserve-maintenance-groups"><section><h3>数据导出</h3><div class="reserve-actions"><span title="${ready ? '' : '请先查询已建立账户的客户'}">${button('excel-customer','本客户流水 Excel','',false,!ready)}</span>${button('excel-balances','全部客户余额 Excel')}${button('excel-all','全部资金流水 Excel')}</div>${ready?'':'<p class="reserve-muted">本客户流水导出需先查询已建立账户的客户。</p>'}</section><section><h3>备份与恢复</h3><div class="reserve-actions">${button('backup','JSON 数据备份')}${button('restore','导入备份')}</div><input type="file" data-reserve-import accept=".json,application/json" hidden></section><section><h3>系统管理</h3><div class="reserve-actions">${button('catalog','产品套餐维护')}${!testMode?button('recycle-bin','回收站'):''}${button('manage-tests',testMode?'返回正式模式':'测试数据管理')}${testMode?button('clear-tests','清空全部测试数据')+(selected?button('delete-test-customer','删除当前测试客户'):''):''}</div></section></div>`, '', {type:'maintenance',space:activeKey()});
  }
  function render() {
    const host = $('#main'); if (!host || !document.querySelector('.app.reserve-mode')) return;
    let db;
    try { db = read(); } catch (error) { host.innerHTML = `<section class="reserve-page"><h1>客户备用金</h1><p role="alert">数据读取或校验失败，已停止写入以保护原数据：${esc(error.message)}</p></section>`; return; }
    const c = db.customers.find(c => c.code === selected), crm = registered().find(c => c.code === selected);
    host.innerHTML = `<section class="reserve-page">${testMode ? '<div class="reserve-test-banner" role="status">测试模式 · 虚拟客户与正式账本完全隔离，导出文件仅包含测试数据。</div>' : ''}${searchPanel(db)}${recentCustomers()}${c ? account(db, c) : crm ? unopenedAccount(db, crm) : ''}
      ${beginnerGuide()}${maintenance()}</section>`;
    sizeReceipt();
  }
  function sizeReceipt() {
    const input = $('[data-reserve-receipt]');
    if (input?.style) { input.style.height='auto'; input.style.height=(input.scrollHeight+2)+'px'; }
  }
  function account(db, c) {
    const s = C.summary(db, selected), list = filtered(db);
    return `<section class="reserve-card reserve-account"><div class="reserve-account-compact-title"><div class="reserve-customer-identity"><strong>${esc(c.code)}</strong><small>资金说明：${esc(c.fundingNote || '未设置')}</small>${c.name?`<small class="reserve-customer-note">名称或备注：${esc(c.name)}</small>`:''}</div>${stateBadge(db, c.code)}${button('edit','编辑客户资料')}</div>
      <div class="reserve-account-funds"><div class="reserve-balance"><span>当前账户余额</span><strong>¥${C.format(s.balance)}</strong></div><div class="reserve-summary">${[['deposit', '累计实际预存'], ['transfer', '累计历史转入'], ['debit', '累计扣款'], ['refund', '累计售后退款'], ['net', '实际净消费']].map(([k, label]) => `<article><span>${label}</span><strong>¥${C.format(s[k])}</strong></article>`).join('')}</div></div>${accountState(db,c.code).key === 'settled' ? '<span class="reserve-muted">历史记录完整保留，可继续追加预存。</span>' : ''}${c.status === 'paused' ? '<p class="reserve-muted">账户已暂停，请点击账户信息区的编辑客户资料后恢复。</p>' : ''}</section>
      <section class="reserve-operations" aria-label="资金操作">${button('deposit', '<span class="reserve-operation-icon" aria-hidden="true">＋</span>资金转入', '', true)}${button('debit', '<span class="reserve-operation-icon" aria-hidden="true">−</span>套餐扣款')}${button('refund', '<span class="reserve-operation-icon" aria-hidden="true">＋</span>售后退款')}${button('withdrawal', '<span class="reserve-operation-icon" aria-hidden="true">−</span>余额退回')}${button('open-receipts', '<span class="reserve-operation-icon" aria-hidden="true">▤</span>客户回执')}</section>
      <section class="reserve-card reserve-history"><header><div><h2>历史资金流水</h2><p class="reserve-muted">共 ${list.length} 条 · 按业务日期倒序 · 点击记录展开详情</p></div></header><details class="reserve-filter-panel"${Object.values(filters).some(Boolean) ? ' open' : ''}><summary>筛选资金流水</summary><form data-reserve-form="filter" class="reserve-filter">${field('from', '开始日期', 'date', filters.from, false)}${field('to', '结束日期', 'date', filters.to, false)}${field('product', '产品名称', 'text', filters.product, false)}${field('package', '套餐名称', 'text', filters.package, false)}${field('serviceAccount','对应账号','text',filters.serviceAccount,false)}<label>资金类型<select name="type"><option value="">全部类型</option>${[...Object.entries(C.TYPES), ['initial-deposit', '初始预存'], ['additional-deposit', '追加预存']].map(([k, v]) => `<option value="${k}"${filters.type === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label><div class="reserve-filter-actions"><button class="btn primary">筛选</button>${button('clear-filter', '清除')}</div></form></details>
      <div class="reserve-history-list"><div class="reserve-entry-columns" aria-hidden="true"><span>日期</span><span>资金变动项目</span><span>产品及套餐</span><span>资金变动金额</span><span>变动后余额</span><span class="reserve-row-operations-heading">操作</span></div>${list.length ? list.map(e => entryRow(db, e)).join('') : '<p class="reserve-empty-records">暂无匹配流水，可调整筛选条件。</p>'}</div><p class="reserve-muted">编辑与删除前请核对客户和金额；正式删除可在回收站恢复，余额会重新校验。</p></section>
      `;
  }
  function displayTime(value) { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '未记录'; }
  function originalOrder(db, entry) {
    let row = entry; const visited = new Set();
    while (row && row.code === entry.code && !visited.has(row.id)) {
      if (row.type === 'debit') return row;
      visited.add(row.id); row = db.entries.find(e => e.id === row.originalId && e.code === entry.code);
    }
    return null;
  }
  function entryDetails(db, e) {
    const order = originalOrder(db, e), original = db.entries.find(o => o.id === e.originalId && o.code === e.code);
    const rows = [
      ['流水编号', e.id], ['关联订单编号', order?.id || e.originalId || '无'],
      ['套餐周期',C.cycleOf(e)||'未登记'], ['对应账号',e.serviceAccount||'未登记'],
      ['产品及套餐', [e.product || order?.product, e.package || order?.package].filter(Boolean).join(' / ') || '—'],
      ['服务周期', e.period || order?.period || '—'], ['购买数量', e.quantity || order?.quantity || '—'],
      ['原始扣款金额', order ? C.format(order.amount) + ' 元' : '—'],
      ['历史退款金额（当前有效累计）', order ? C.format(C.refunded(db, order.id)) + ' 元' : '—'],
      ['本次操作人员', e.operator || '未记录（现有本地数据未采集操作人员）'], ['操作时间', displayTime(e.createdAt)],
      ['业务发生日期', e.date], ['资金变动', (C.delta(e) >= 0 ? '+' : '-') + C.format(e.amount) + ' 元'],
      ['变动前余额', C.format(e.before) + ' 元'], ['变动后余额', C.format(e.after) + ' 元'],
      ['退款状态', status(db, e.type === 'refund' && order ? order : e)],
      ['售后 / 冲正原因', e.reason || '—'], ['备注', e.note || '—'], ['收付款渠道', e.channel || '—'],
      ['CRM 状态', C.crmLabel(e)], ['CRM 完成时间', displayTime(e.crmCompletedAt)], ['直接关联流水', original?.id || '无'], ['操作批次', e.batchId],
    ];
    return `<dl class="reserve-entry-facts">${rows.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl><div class="reserve-actions">${button('crm-history', 'CRM 状态变更记录', e.id)}${button('entry-receipt', '生成客户回执', e.id)}${testMode ? (e.type !== 'reversal' ? button('edit-test-entry', '编辑测试流水', e.id) : '') + button('delete-test-entry', '删除测试流水', e.id) : ''}${order && order.id !== e.id ? button('detail', '查看原始消费订单', order.id) : ''}${e.type !== 'reversal' && status(db, e) !== '已冲正' ? button('reversal', '错账冲正', e.id) : ''}</div>`;
  }
  function entryRow(db, e) {
    const order = originalOrder(db, e), original = db.entries.find(o => o.id === e.originalId && o.code === e.code);
    const product = e.product || order?.product || original?.product, plan = e.package || order?.package || original?.package;
    return `<div class="reserve-history-row"><details class="reserve-entry" data-reserve-entry="${esc(e.id)}"><summary class="reserve-entry-columns"><span data-label="日期">${esc(e.date)}</span><span data-label="资金变动项目">${C.label(e)}</span><span data-label="产品及套餐">${esc(product ? C.itemLabel({...e,product,package:plan||''}) : '—')}${e.serviceAccount?`<small class="reserve-service-account" title="${esc(e.serviceAccount)}">${esc(e.serviceAccount)}</small>`:''}</span><strong data-label="资金变动金额" class="${C.delta(e) >= 0 ? 'reserve-positive' : 'reserve-negative'}">${C.delta(e) >= 0 ? '+' : '-'}${C.format(e.amount)}</strong><span data-label="变动后余额">${C.format(e.after)}</span></summary><div class="reserve-entry-detail">${entryDetails(db, e)}</div></details><div class="reserve-row-actions">${crmActions(e)}${button('entry-receipt', '查看回执', e.id)}${button(testMode ? 'edit-test-entry' : 'edit-history', '编辑', e.id, false, testMode && e.type === 'reversal')}${button(testMode ? 'delete-test-entry' : 'delete-history', '删除', e.id)}</div></div>`;
  }
  function receiptText(db) {
    if (!receiptEntryId) return `请选择一笔资金操作生成客户回执。`;
    try { return R.create(db, selected, receiptEntryId, receiptKind === 'balance'); }
    catch (_) { return `所选操作已不可用，请重新选择。`; }
  }
  function receiptDialog(entryId = '', balanceOnly = false) {
    const db=read(); if(!db.customers.some(c=>c.code===selected)) throw new Error('请先查询客户');
    const effective=C.effective(db,selected), validIds=new Set(effective.map(e=>e.id));
    const candidates=db.entries.map((e,i)=>({e,i})).filter(({e})=>e.code===selected && validIds.has(e.id)).sort((a,b)=>b.e.date.localeCompare(a.e.date)||b.i-a.i).map(row=>row.e);
    // Only this explicit receipt query may default to the most recent effective operation.
    const id=entryId || (db.entries.some(e=>e.id===receiptEntryId && e.code===selected) ? receiptEntryId : candidates[0]?.id);
    if(id) chooseReceipt(db,id); else receiptEntryId='';
    receiptKind=balanceOnly?'balance':'operation';
    const seen=new Set(), rows=candidates.map(e=>C.receiptEntries(db,selected,e.id)[0]).filter(e=>{const key=e.batchId+'|'+e.token+'|'+e.type;if(seen.has(key))return false;seen.add(key);return true;});
    const explicit=db.entries.find(e=>e.id===receiptEntryId && e.code===selected);
    if(explicit && !rows.some(e=>e.id===explicit.id))rows.unshift(explicit);
    const ready=Boolean(receiptEntryId);
    dialog('客户回执', `<label>选择资金记录<select data-reserve-receipt-entry><option value=""${!ready?' selected':''} disabled>请选择资金记录</option>${rows.map(e=>`<option value="${esc(e.id)}"${receiptKind==='operation' && e.id===receiptEntryId?' selected':''}>${esc(e.date+' · '+(e.product?e.product+' '+e.package:C.label(e))+' · '+(C.delta(e)>=0?'+':'−')+'¥'+C.format(C.receiptEntries(db,selected,e.id).reduce((n,row)=>n+row.amount,0)))}</option>`).join('')}<option value="balance"${receiptKind==='balance'?' selected':''}${ready?'':' disabled'}>当前账户余额查询</option></select></label><textarea data-reserve-receipt aria-label="客户回执预览" rows="1"${ready?'':' readonly'}>${esc(receiptText(db))}</textarea><div class="reserve-actions">${button('copy','一键复制回执','',true,!ready)}</div><p data-reserve-copy-status role="status"></p>`, '', {type:'receipt',space:activeKey()});
    sizeReceipt();
  }
  function chooseReceipt(db, entryId) {
    receiptEntryId = entryId ? C.receiptEntries(db, selected, entryId)[0].id : '';
    receiptKind = 'operation'; receiptOpen = Boolean(entryId);
  }
  async function saveOperation(op, expected) {
    const db = await commitActive(current => C.post(current, op), expected);
    // Resolve exact records from the saved result by submission token, never by list position.
    const entries = db.entries.filter(e => e.code === op.code && e.token === op.token && e.type === op.type);
    return { db, entries };
  }
  function checkReceipt() {
    const result = R.check(read(), selected, receiptEntryId, $('[data-reserve-receipt]')?.value || '', receiptKind === 'balance');
    const status = $('[data-reserve-copy-status]');
    if (status) { status.textContent = result.ok ? '回执检查通过' : '已阻止复制：' + result.issues.join('；'); status.className = result.ok ? 'reserve-positive' : 'reserve-error'; }
    return result.ok;
  }
  function switchMode(next) {
    if (busy) throw new Error('正在保存，请等待完成后切换模式');
    close(); testMode = Boolean(next); selected = ''; query = ''; filters = {};
    searchVisible = true; searchSubmitted = false; guideOpen=true; receiptEntryId = ''; receiptKind = 'operation'; receiptOpen = false; receiptWorkspace = false; receiptOrderId = ''; render();
  }
  function requireTestMode() { if (!testMode) throw new Error('仅测试模式允许编辑或删除测试数据'); }
  async function clearTests() {
    requireTestMode(); if (!confirm('仅清空测试空间中的全部客户、流水和配置，正式数据不受影响。确认清空？')) return;
    await commitActive(() => C.empty());
    try { localStorage.removeItem(recentKey()); } catch(_) { /* Optional test shortcuts never affect funds. */ }
    switchMode(true); notify('测试数据已清空，正式数据未改动');
  }
  function editTestEntry(id) {
    requireTestMode(); const e = read().entries.find(row => row.id === id && row.code === selected);
    if (!e) throw new Error('当前测试客户的流水不存在');
    dialog('编辑测试流水', `<p>仅修改测试空间；金额变化后会校验并重算相关测试余额，失败则整笔不保存。</p>${e.type==='debit'?field('product','产品名称','text',e.product)+field('package','套餐档位','text',e.package)+cycleField(C.cycleOf(e),true)+accountField(e.serviceAccount):''}${moneyField('amount', '测试金额（元）', (e.amount / 100).toFixed(2))}${field('date', '业务日期', 'date', e.date)}${noteField(e.note)}`, '保存测试修改', { type: 'test-edit', originalId: id, expected: localStorage.getItem(TEST_KEY), space: TEST_KEY });
  }
  async function deleteTestEntry(id) {
    requireTestMode(); if (!read().entries.some(e => e.id === id && e.code === selected)) throw new Error('当前测试客户的流水不存在');
    if (!confirm('仅删除该测试操作及关联的测试退款、调整记录。若余额校验失败，将保留原数据。确认删除？')) return;
    await commitActive(db => T.remove(db, id)); receiptEntryId = ''; receiptOpen = false; close(); render();
  }
  async function deleteTestCustomer() {
    requireTestMode(); const code = selected;
    if (!code || !confirm('仅删除当前测试客户及全部关联测试流水，正式数据不受影响。确认删除？')) return;
    await commitActive(db => T.removeCustomer(db, code)); selected = ''; receiptEntryId = ''; receiptOpen = false; render();
  }
  function close() { globalThis.ReserveCalendar?.close(); $('#reserveDialog')?.remove(); }
  function dialog(title, body, submit = '', context = {}) {
    close();
    const el = document.createElement('dialog'); el.id = 'reserveDialog'; el.className = 'reserve-dialog' + (['opening','debit','refund','deposit','transfer','withdrawal','reversal','history-edit','test-edit','customer'].includes(context.type) ? ' reserve-compact-dialog' : '');
    el.innerHTML = `<header><h2>${esc(title)}</h2>${button('close', '关闭')}</header><form data-reserve-form="operation"><div class="reserve-form-body">${body}</div><p class="reserve-error" role="alert"></p><footer>${button('close', '取消')}${submit ? `<button class="btn primary" type="submit">${esc(submit)}</button>` : ''}</footer></form>`;
    el.reserveContext = context; document.body.appendChild(el); el.showModal();
  }
  function customerDialog(code = '', edit = false) {
    const c = read().customers.find(c => c.code === code);
    if (!edit) {
      dialog('新增客户及初始资金', `${fundSource(true)}${fundingField()}${crmField()}${field('code','客户编码（C＋6位数字）','text',code || query,true,`pattern="C[0-9]{6}" maxlength="7" ${code?'readonly':''}`)}${moneyField('amount','初始资金金额（元）')}${field('date','业务日期','date',today())}${field('name','名称或备注（选填）','text','',false,'maxlength="120"')}<p class="reserve-span-full reserve-source-notice" data-reserve-source-notice></p><div class="reserve-confirm reserve-span-full" data-reserve-confirm></div><p class="reserve-span-full" data-reserve-existing hidden>${button('existing-customer','进入已有账户')}</p>`, '核对并保存', {type:'opening',token:C.uid(),expected:localStorage.getItem(activeKey()),space:activeKey()});
      syncPreview(); return;
    }
    dialog(edit ? '编辑客户资料' : '新增备用金客户', `${field('code', '客户编码（C＋6位数字）', 'text', code || query, true, `pattern="C[0-9]{6}" maxlength="7" ${edit || code ? 'readonly' : ''}`)}${field('name', '名称或备注', 'text', c?.name || '', false, 'maxlength="120"')}${fundingField(c?.fundingNote)}${field('initialDate', '初始预存日期（可留空，由首笔预存自动填写）', 'date', c?.initialDate || '', false)}<label>账户状态<select name="status"><option value="active">正常</option><option value="paused"${c?.status === 'paused' ? ' selected' : ''}>暂停</option></select></label>`, '保存客户', { type: 'customer', edit, expected:localStorage.getItem(activeKey()), space: activeKey() });
  }
  function fundSource(initial = false) {
    return `<label class="reserve-span-full">资金来源<select name="source" data-reserve-source><option value="deposit">${initial?'初始预存':'追加预存'}</option><option value="transfer">历史余额转入</option></select></label>`;
  }
  function openingValues(data,ctx) {
    return {fundingNote:data.fundingNote,crmStatus:data.crmStatus,code:data.code,name:data.name,source:data.source,amount:C.cents(data.amount),date:data.date,token:ctx.token};
  }
  function confirmTransfer(db,op) {
    return !C.transferDuplicates(db,op).length || confirm('该客户已有相同日期、金额及来源的历史余额转入。请核对原 CRM，确认不是重复登记，仍要继续转入？');
  }
  function debitItem(db) {
    return `<fieldset data-reserve-item><legend>消费项目（实际扣款金额为本项目总额）</legend><label>参考套餐<select data-reserve-plan><option value="">自定义 / 选择已维护套餐</option>${db.catalog.map(c => `<option value="${esc(c.id)}">${esc(c.product + ' / ' + c.package + ' / ' + c.period)} · ${C.format(c.price)} 元/份</option>`).join('')}</select></label><div class="reserve-grid">${field('product', '产品名称', 'text', '', true, 'list="reserveProducts" maxlength="120"')}${field('package', '套餐名称', 'text', '', true, 'maxlength="120"')}${field('period', '服务周期', 'text', '', true, 'maxlength="120" placeholder="例如 30 天 / 2026-11-25 至 2026-12-24"')}${field('quantity', '购买数量', 'number', '1', true, 'min="1" max="100000" step="1"')}${moneyField('amount', '实际扣款金额（元，本项目合计）')}</div>${button('remove-item', '移除此项目')}</fieldset>`;
  }
  function operation(type, id = '') {
    const db = read(), c = db.customers.find(c => c.code === selected); if (!c) throw new Error('请先选择备用金客户');
    const context = { type, code: selected, token: C.uid(), expected: localStorage.getItem(activeKey()), space: activeKey(), originalId: id };
    let body = `<p class="reserve-span-full">客户编码：<strong>${esc(selected)}</strong> · 当前余额：${C.format(C.summary(db, selected).balance)} 元</p>`;
    if (type === 'deposit') body += fundSource();
    if (type === 'debit') body = singleDebitFields(db).replace(/<p class="reserve-muted reserve-span-full" data-reserve-price-hint><\/p>/,'') + cycleField() + moneyField('amount','实际扣款金额（元）') + accountField();
    else if (type === 'refund') {
      const orders = C.effective(db, selected).filter(e => e.type === 'debit' && C.refunded(db, e.id) < e.amount);
      if (!orders.length) throw new Error('该客户没有可售后退款的消费订单');
      body += `<label class="reserve-span-full">关联原扣款订单<select name="originalId" data-reserve-order required>${orders.map(e => `<option value="${esc(e.id)}">${esc(e.date + ' · ' + C.itemLabel(e) + (e.serviceAccount?' · '+e.serviceAccount:''))} · ${C.format(e.amount)} 元 · ${esc(e.id)}</option>`).join('')}</select></label><div class="reserve-span-full reserve-order-info" data-reserve-order-info></div><details class="reserve-span-full reserve-refund-tools"><summary>退款辅助计算</summary><label>退款计算方式<select name="calculation" data-reserve-calculation><option value="manual">手动填写（请先核对实际质保政策）</option><option value="half">原订单金额除以 2</option><option value="remaining">剩余服务金额再除以 2</option></select></label><div class="reserve-grid">${field('totalDays', '总服务天数', 'number', '', false, 'min="1" max="36500" step="1"')}${field('usedDays', '已使用天数', 'number', '', false, 'min="0" step="1"')}</div>${button('calculate', '按所选方式计算')}<p class="reserve-muted">按实际质保政策选择计算方式；结果四舍五入至分，累计退款受原订单金额限制。</p></details>${moneyField('amount', '本次退款金额（元，可调整）')}`;
    } else if (type === 'reversal') {
      const e = db.entries.find(e => e.id === id && e.code === selected); if (!e) throw new Error('流水不存在');
      body += `<p>冲正：${esc(C.label(e))} · ${C.format(e.amount)} 元<br>原流水：${esc(e.id)}</p>${field('reason', '冲正原因', 'text', '', true, 'maxlength="200"')}`;
    } else {
      body += moneyField('amount', type === 'deposit' ? '转入金额（元）' : '余额退回金额（元）');
    }
    body += (type==='debit'?field('date','业务日期','date',today()):field('date', '业务发生日期', 'date', today())) + (type === 'refund' ? `<label>退款原因<input name="reason" list="reserveReasons" required maxlength="200"></label><datalist id="reserveReasons">${['账号触发风控', 'On hold', '账号封禁', '充值失败', '套餐异常', 'KYC 验证失败', '其他自定义原因'].map(r => `<option value="${r}">`).join('')}</datalist>` : '') + (type!=='reversal'?crmField():'') + noteField() + (type==='debit'?'<p class="reserve-muted reserve-span-full" data-reserve-price-hint></p>':'') + (type === 'deposit' ? '<p class="reserve-span-full reserve-source-notice" data-reserve-source-notice></p>' : '') + `<div class="reserve-confirm reserve-span-full" data-reserve-confirm></div>`;
    dialog(type === 'debit' ? '套餐扣款' : type === 'deposit' ? '资金转入' : C.TYPES[type] || '新增预存', body, '核对并保存', context); syncPreview();
  }
  function collect(form) {
    const ctx = $('#reserveDialog').reserveContext, f = new FormData(form);
    const op = { ...ctx, ...(ctx.type!=='reversal'?{crmStatus:C.crmChoice(f.get('crmStatus'))}:{}), date: f.get('date'), note: f.get('note') || '', reason: f.get('reason') || '', channel: f.get('channel') || (ctx.type === 'withdrawal' ? '未记录' : '') };
    if (ctx.type === 'deposit' && f.get('source') && !['deposit','transfer'].includes(f.get('source'))) throw new Error('请选择有效资金来源');
    if (ctx.type === 'deposit' && f.get('source') === 'transfer') { op.type='transfer'; op.channel='原 CRM 历史余额'; }
    if (ctx.type === 'debit') {
      const product=String(f.get('product')||'').trim(), plan=String(f.get('package')||'').trim();
      op.items=[{product,package:plan,period:'未记录',billingCycle:String(f.get('billingCycle')||''),serviceAccount:String(f.get('serviceAccount')||'').trim(),quantity:1,amount:C.cents(f.get('amount'))}];
    }
    else if (ctx.type === 'refund') { op.originalId = f.get('originalId'); op.amount = C.cents(f.get('amount')); }
    else if (ctx.type !== 'reversal') op.amount = C.cents(f.get('amount'));
    return op;
  }
  function syncPreview() {
    const dlg = $('#reserveDialog'); if (!dlg || !['opening','history-edit','debit', 'refund', 'transfer', 'deposit', 'withdrawal', 'reversal'].includes(dlg.reserveContext.type)) return;
    const db = read(), ctx = dlg.reserveContext, form = $('form', dlg), info = $('[data-reserve-order-info]', dlg);
    if (info) {
      const e = db.entries.find(e => e.id === form.elements.originalId.value);
      info.innerHTML = `<span>原扣款：¥${C.format(e.amount)} · 已退款：¥${C.format(C.refunded(db, e.id))}</span><strong>剩余可退款：¥${C.format(e.amount - C.refunded(db, e.id))}</strong>`;
    }
    const notice=$('[data-reserve-source-notice]',dlg);
    if(notice) notice.textContent = form.elements.source?.value==='transfer' ? '请在原 CRM 备注：该笔历史余额已转入本账本管理，避免两个系统重复扣款。' : '';
    const existing=$('[data-reserve-existing]',dlg); if(existing) existing.hidden=!db.customers.some(c=>c.code===String(form.elements.code?.value||'').trim().toUpperCase());
    const target = $('[data-reserve-confirm]', dlg), submit = $('button[type="submit"]', dlg);
    try {
      const data = Object.fromEntries(new FormData(form));
      const next = ctx.type === 'opening' ? C.openAccount(db,openingValues(data,ctx)) : ctx.type === 'history-edit' ? H.edit(db,ctx.originalId,{...data,amount:C.cents(data.amount)}) : C.post(db,collect(form)), before = C.summary(db, ctx.code).balance, after = C.summary(next, ctx.type==='opening'?String(data.code).trim().toUpperCase():ctx.code).balance;
      target.textContent = ctx.type==='debit' ? `扣款前余额：¥${C.format(before)}　本次扣款：¥${C.format(before-after)}　扣款后预计余额：¥${C.format(after)}` : ctx.type === 'opening' ? `预计初始账户余额：¥${C.format(after)}` : ctx.type === 'history-edit' ? `原金额：${C.format(db.entries.find(e=>e.id===ctx.originalId).amount)} 元　修改后金额：${C.format(C.cents(data.amount))} 元　预计账户余额：${C.format(after)} 元` : `操作前余额：${C.format(before)} 元　本次${after >= before ? '增加' : '减少'}：${C.format(Math.abs(after - before))} 元　操作后余额：${C.format(after)} 元`;
      submit.disabled = false;
    } catch (error) { target.textContent = error.message; submit.disabled = true; }
  }
  function download(filename, content) {
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function workbook(scope) {
    const db = read(); if (scope === 'customer' && !db.customers.some(c => c.code === selected)) throw new Error('请先选择已建立备用金账户的客户');
    const wb = XLSX.utils.book_new();
    const balances = db.customers.filter(c => scope !== 'customer' || c.code === selected).map(c => { const s = C.summary(db, c.code); return { 客户编码: c.code, 客户名称备注: c.name, 资金说明:c.fundingNote || '未设置', 账户状态: c.status === 'active' ? '正常' : '暂停', 累计预存: s.deposit / 100, 累计历史转入: s.transfer / 100, 累计套餐扣款: s.debit / 100, 累计售后退款: s.refund / 100, 实际净消费: s.net / 100, 累计余额退回: s.withdrawal / 100, 当前余额: s.balance / 100, 初始预存日期: c.initialDate, 创建时间: c.createdAt, 最近操作时间: c.updatedAt }; });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(balances), '账户汇总');
    if (scope !== 'balances') {
      const entries = db.entries.filter(e => scope !== 'customer' || e.code === selected).map(e => { const original = db.entries.find(o => o.id === e.originalId); return { 客户编码: e.code, 资金说明:db.customers.find(c=>c.code===e.code)?.fundingNote || '未设置', CRM状态:C.crmLabel(e), CRM完成时间:e.crmCompletedAt || '', 业务日期: e.date, 流水编号: e.id, 类型: C.label(e), 产品: e.product || original?.product || '', 套餐: e.package || original?.package || '', 套餐周期:C.cycleOf(e), 对应账号:e.serviceAccount || '', 服务周期: e.period || original?.period || '', 数量: e.quantity || '', 资金变动: C.delta(e) / 100, 变动前余额: e.before / 100, 变动后余额: e.after / 100, 退款状态: status(db, e), 关联原订单: e.originalId, 备注: e.note, 原因: e.reason, 渠道: e.channel, 创建时间: e.createdAt, 批次编号: e.batchId }; });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(entries), '资金流水');
    }
    XLSX.writeFile(wb, `${testMode ? "测试数据-" : ""}客户备用金-${scope === 'customer' ? selected : scope}-${today()}.xlsx`);
  }
  function catalogDialog() {
    const db = read();
    dialog('维护产品与套餐', '<p>每行一个套餐：产品名称 | 套餐档位 | 套餐周期（月付、季付、半年付、年付） | 参考价（元）。每个周期独立一行；旧版不明周期配置可原样保留，不会自动匹配。不预设业务价格；配置修改不影响历史扣款。</p><textarea name="catalog" rows="12" aria-label="套餐配置">' + esc(db.catalog.map(c => [c.product, c.package, C.cycleOf(c)||c.period, (c.price / 100).toFixed(2)].join(' | ')).join('\n')) + '</textarea>', '保存配置', { type: 'catalog', expected: localStorage.getItem(activeKey()), space: activeKey() });
  }
  async function action(name, value, el) {
    if (name === 'crm-edit') return crmDialog(value);
    if (name === 'crm-complete') return completeCRM(value);
    if (name === 'crm-history') return crmHistory(value);
    if (name === 'close') return close();
    if (name === 'open-receipts') { receiptEntryId=''; receiptDialog(); return; }
    if (name === 'maintenance') return maintenanceDialog();
    if (name === 'manage-tests') { switchMode(!testMode); maintenanceDialog(); return; }
    if (name === 'existing-customer') { const code=$('[name="code"]',$('#reserveDialog')).value.trim().toUpperCase(); if(!read().customers.some(c=>c.code===code))throw new Error('该客户尚未建立账户'); selectCustomer(code); return; }
    if (name === 'return-account') { close(); return; }
    if (name === 'remove-recent') { removeRecent(value); render(); return; }
    if (name === 'recent-select') { if (!matches(read()).some(c=>c.code===value) && !read().customers.some(c=>c.code===value) && !registered().some(c=>c.code===value)) throw new Error('该快捷编码已不存在，请移除标签后重新查询'); selectCustomer(value); return; }
    if (name === 'edit-history') return editHistory(value);
    if (name === 'delete-history') return deleteHistory(value);
    if (name === 'recycle-bin') return recycleBin();
    if (name === 'restore-history') return restoreHistory(value);
    if (name === 'purge-history') return purgeHistory(value);
    if (name === 'toggle-test') return switchMode(!testMode);
    if (name === 'clear-tests') return clearTests();
    if (name === 'edit-test-entry') return editTestEntry(value);
    if (name === 'delete-test-entry') return deleteTestEntry(value);
    if (name === 'delete-test-customer') return deleteTestCustomer();
    if (name === 'all' || name === 'clear-search') { selected = ''; query = ''; filters = {}; receiptKind = 'operation'; receiptEntryId = ''; receiptOpen = false; receiptWorkspace = false; receiptOrderId = ''; searchVisible = true; searchSubmitted = false; guideOpen=true; render(); }
    else if (name === 'switch') { close(); searchVisible = true; searchSubmitted = false; query = ''; render(); $('[data-reserve-form="search"] [name="query"]')?.focus?.(); }
    else if (name === 'cancel-switch') { searchVisible = false; searchSubmitted = false; query = ''; render(); }
    else if (name === 'select') {
      if (!read().customers.some(c => c.code === value) && !registered().some(c => c.code === value)) throw new Error('未找到该客户，请重新查询');
      selectCustomer(value);
    } else if (name === 'establish') {
      if (value !== selected || !registered().some(c => c.code === value)) throw new Error('请先查询并选择已有客户');
      customerDialog(value);
    } else if (name === 'customer') customerDialog();
    else if (name === 'edit') customerDialog(selected, true);
    else if (['deposit', 'debit', 'refund', 'withdrawal', 'reversal'].includes(name)) operation(name, value);
    else if (name === 'clear-filter') { filters = {}; render(); }
    else if (name === 'add-item') { $('[data-reserve-items]').insertAdjacentHTML('beforeend', debitItem(read())); syncPreview(); }
    else if (name === 'remove-item') { if (document.querySelectorAll('[data-reserve-item]').length > 1) el.closest('fieldset').remove(); syncPreview(); }
    else if (name === 'calculate') {
      const f = $('form', $('#reserveDialog')), db = read(), order = db.entries.find(e => e.id === f.elements.originalId.value), mode = f.elements.calculation.value;
      if (mode === 'manual') return notify('请手动填写本次退款金额');
      if (mode === 'remaining' && (!f.elements.totalDays.value || !f.elements.usedDays.value)) throw new Error('请填写总服务天数和已使用天数');
      f.elements.amount.value = (C.refundAmount(order.amount, mode, Number(f.elements.totalDays.value), Number(f.elements.usedDays.value)) / 100).toFixed(2); syncPreview();
    } else if (name === 'detail') {
      const db = read(), e = db.entries.find(e => e.id === value && e.code === selected);
      if (!e) throw new Error('该客户的流水不存在，请重新查询');
      dialog('资金流水详情 · ' + C.label(e), entryDetails(db, e));
    } else if (name === 'entry-receipt') {
      receiptDialog(value);
    } else if (name === 'receipt') {
      if(value!=='balance') throw new Error('请按流水编号选择本次操作回执');
      receiptDialog(receiptEntryId,true);
    }
    else if (name === 'check-receipt') { checkReceipt(); }
    else if (name === 'copy') {
      const db = read();
      C.receiptEntries(db, selected, receiptEntryId);
      if (!checkReceipt()) return;
      const area = $('[data-reserve-receipt]');
      try { await navigator.clipboard.writeText(area.value); } catch (_) { area.focus(); area.select(); if (!document.execCommand('copy')) throw new Error('复制失败，请选中预览文字后手动复制'); }
      $('[data-reserve-copy-status]').textContent = '回执检查通过，已复制纯文本。';
    } else if (name === 'backup') download(`${testMode ? "测试数据-" : ""}客户备用金备份-${today()}.json`, JSON.stringify({ backupType: testMode ? TEST_BACKUP : BACKUP, exportedAt: new Date().toISOString(), reserve: read() }, null, 2));
    else if (name === 'restore') $('[data-reserve-import]').click();
    else if (name.startsWith('excel-')) workbook(name.slice(6));
    else if (name === 'catalog') catalogDialog();
  }
  document.addEventListener('toggle', event => { if(event.target.matches('.reserve-guide')) guideOpen=event.target.open; }, true);
  document.addEventListener('click', event => {
    const btn = event.target.closest('[data-reserve-action]'); if (!btn) return;
    Promise.resolve().then(() => action(btn.dataset.reserveAction, btn.dataset.value, btn)).catch(error => { const target = $('#reserveDialog .reserve-error'); if (target) target.textContent = error.message; else alert(error.message); });
  });
  document.addEventListener('submit', async event => {
    const form = event.target.closest('[data-reserve-form]'); if (!form) return; event.preventDefault();
    try {
      const data = Object.fromEntries(new FormData(form));
      if (form.dataset.reserveForm === 'search') {
        query = data.query.trim().toUpperCase(); searchVisible = true; searchSubmitted = Boolean(query);
        const db = read();
        if (query && matches(db).some(c => c.code === query)) { selectCustomer(query); return; }
        render(); return;
      }
      if (form.dataset.reserveForm === 'filter') { filters = data; render(); return; }
      const ctx = $('#reserveDialog').reserveContext, submit = $('button[type="submit"]', form);
      if (ctx.space && ctx.space !== activeKey()) throw new Error('数据空间已切换，请重新打开操作窗口');
      if (submit.disabled || busy) return; submit.disabled = true;
      let savedReceipt='';
      if(ctx.type === 'crm-edit') {
        await commitActive(db=>H.setCRM(db,ctx.originalId,data.crmStatus),ctx.expected);
      } else if (ctx.type === 'opening') {
        const values=openingValues(data,ctx);
        const saved=await commitActive(db=>C.openAccount(db,values),ctx.expected);
        selectCustomer(String(data.code).trim().toUpperCase());
        savedReceipt=saved.entries.find(e=>e.token===ctx.token && e.code===selected).id;
      } else if (ctx.type === 'history-edit') {
        requireFormalMode(); const values={amount:C.cents(data.amount),date:data.date,note:data.note,product:data.product,package:data.package,billingCycle:data.billingCycle,serviceAccount:data.serviceAccount};
        const preview=H.edit(read(),ctx.originalId,values);
        if(!confirm(`确认修改 ${ctx.code} 的这笔流水？修改后余额 ¥${C.format(C.summary(preview,ctx.code).balance)}；原始信息会保留在修改记录中。`)) { submit.disabled=false; return; }
        await commitActive(db=>H.edit(db,ctx.originalId,values),ctx.expected); receiptEntryId=''; receiptOpen=false;
      }
      else if (ctx.type === 'test-edit') { requireTestMode(); await commitActive(db => T.edit(db, ctx.originalId, { ...data, amount: C.cents(data.amount) }), ctx.expected); receiptEntryId = ''; receiptOpen = false; }
      else if (ctx.type === 'customer') { await commitActive(db => C.customer(db, { ...data, edit: ctx.edit }),ctx.expected); selected = data.code; query = ''; receiptKind = 'operation'; receiptEntryId = ''; receiptOrderId = ''; receiptWorkspace = false; receiptOpen = false; filters = {}; searchVisible = false; searchSubmitted = false; rememberCustomer(data.code); }
      else if (ctx.type === 'catalog') {
        const current=read().catalog;
        const rows = data.catalog.split('\n').filter(x => x.trim()).map((line, index) => {
          const parts=line.split('|').map(x=>x.trim()); if(parts.length!==4) throw new Error(`第 ${index+1} 行格式错误`);
          const [product,plan,cycle]=parts, price=C.cents(parts[3]);
          const old=current.find(c=>c.product===product && c.package===plan && (C.cycleOf(c)||c.period)===cycle);
          if(!C.CYCLES.includes(cycle) && !old) throw new Error(`第 ${index+1} 行请选择月付、季付、半年付或年付；旧周期仅可原样保留`);
          if(old && old.price===price) return old;
          return {...(old||{}),product,package:plan,period:old?.period||cycle,...(C.CYCLES.includes(cycle)?{billingCycle:cycle}:{}),price};
        });
        const dimensions=rows.filter(c=>C.cycleOf(c)).map(c=>JSON.stringify([c.product,c.package,C.cycleOf(c)]));
        if(new Set(dimensions).size!==dimensions.length) throw new Error('同一产品、套餐和周期只能配置一个参考价');
        await commitActive(db => C.catalog(db, rows), ctx.expected);
      } else {
        const op = collect(form); if(!confirmTransfer(read(),op)) { submit.disabled=false; return; }
        const saved = await saveOperation(op, ctx.expected);
        selected = ctx.code; receiptOrderId = ''; chooseReceipt(saved.db, saved.entries[0].id); savedReceipt=saved.entries[0].id;
      }
      close(); render(); if(savedReceipt) receiptDialog(savedReceipt); notify(['crm-edit','opening','customer', 'catalog', 'test-edit', 'history-edit'].includes(ctx.type) ? '已保存' : '已保存，可点击客户回执查看本次记录');
    } catch (error) { const target = $('#reserveDialog .reserve-error'); if (target) { target.textContent = error.message; const submit = $('#reserveDialog button[type="submit"]'); if (submit) submit.disabled = false; } else alert(error.message); }
  });
  document.addEventListener('input', event => {
    if (event.target.matches('[data-reserve-product]')) syncSingleProduct();
    if (event.target.matches('[data-reserve-package], [data-reserve-cycle]')) syncSinglePrice();
    if (event.target.matches('[data-reserve-receipt]')) { sizeReceipt(); const status = $('[data-reserve-copy-status]'); if (status) status.textContent = '内容已修改，复制前将重新检查。'; }
    if (event.target.closest('#reserveDialog') && $('#reserveDialog').reserveContext?.type !== 'catalog') {
      if (event.target.name === 'quantity') {
        const item = event.target.closest('[data-reserve-item]'), plan = item && read().catalog.find(c => c.id === $('[data-reserve-plan]', item).value);
        if (plan) $('[name="amount"]', item).value = (plan.price * Number(event.target.value) / 100).toFixed(2);
      }
      syncPreview();
    }
  });
  document.addEventListener('change', async event => {
    try {
      if (event.target.matches('[data-reserve-source]')) syncPreview();
      // Product and package inputs update on input only; blur must preserve a manually entered price.
      if (event.target.matches('[data-reserve-receipt-entry]')) { receiptDialog(event.target.value==='balance'?receiptEntryId:event.target.value,event.target.value==='balance'); }
      if (event.target.matches('[data-reserve-sort]')) { sort = event.target.value; render(); }
      if (event.target.matches('[data-reserve-plan]')) {
        const c = read().catalog.find(c => c.id === event.target.value), item = event.target.closest('fieldset');
        if (c) { for (const k of ['product', 'package', 'period']) $(`[name="${k}"]`, item).value = c[k]; $('[name="amount"]', item).value = (c.price * Number($('[name="quantity"]', item).value) / 100).toFixed(2); } syncPreview();
      }
      if (event.target.matches('[data-reserve-order]')) { $('[name="amount"]', $('#reserveDialog')).value = ''; syncPreview(); }
      if (event.target.matches('[data-reserve-import]')) {
        const file = event.target.files[0]; if (!file) return;
        if (file.size > 20 * 1024 * 1024) throw new Error('备份文件不能超过 20MB');
        const backup = JSON.parse(await file.text());
        if (testMode ? backup.backupType !== TEST_BACKUP : ![BACKUP, 'zy-kb-with-reserve-backup'].includes(backup.backupType)) throw new Error('备份数据空间不匹配，正式与测试备份不能混用');
        const db = read(), merged = H.merge(db, backup.reserve), added = merged.entries.length - db.entries.length;
        if (!confirm(`校验通过：新增客户 ${merged.customers.length - db.customers.length} 个，新增流水 ${added} 条。确认安全追加？`)) return;
        await commitActive(current => H.merge(current, backup.reserve)); close(); render(); notify('备用金备份导入完成，重复记录已跳过');
      }
    } catch (error) { alert(error.message); } finally { if (event.target.matches('[data-reserve-import]')) event.target.value = ''; }
  });
  window.addEventListener('storage', event => { if (event.key === activeKey()) { close(); render(); notify('备用金已在其他窗口更新，请重新核对'); } });
  function open() { globalThis.setMode?.('reserve'); globalThis.renderNav?.(); globalThis.renderList?.([], '客户备用金'); render(); if (!selected) $('[data-reserve-form="search"] [name="query"]')?.focus(); globalThis.persistUiState?.(); }
  globalThis.CustomerReserve = { open, close, read: readFormal, commit, merge: H.merge, KEY, BACKUP };
  globalThis.openCustomerReserve = open;
})();
