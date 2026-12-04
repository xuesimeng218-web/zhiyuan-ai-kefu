(function () {
  'use strict';
  const C=globalThis.AlipayReceiptCore;
  const KEYS={formal:'zy_kb_alipay_receipts_v1',test:'zy_kb_alipay_receipts_test_v1'};
  let space='formal',day=C.localDate(),db=C.empty(),raw=null,error='',busy=false,dirty=false,history=false,legacy=false,modalCtx=null;
  let filters={from:day,to:day,kind:'',channelId:'',keyword:'',status:'active'};
  const expanded=new Set();
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const uuid=()=>crypto.randomUUID();
  const stamp=()=>new Date().toISOString();
  const key=()=>KEYS[space];
  const $=s=>document.querySelector(s);
  const button=(action,label,attrs='',primary=false)=>`<button type="button" class="btn${primary?' primary':''}" data-ar="${action}" ${attrs}>${label}</button>`;
  const field=(name,label,value='',type='text',attrs='')=>`<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
  const select=(name,label,options,value)=>`<label>${label}<select data-ar-filter="${name}">${options.map(([v,t])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
  function load() {
    error='';legacy=false;
    try {raw=localStorage.getItem(key());const value=raw===null?null:JSON.parse(raw);legacy=value?.version===1;db=value===null?C.empty():C.read(value);}
    catch(e){error=e.message;db=null;}
  }
  function notice(message) {
    const target=$('#arDialog [data-ar-dialog-status]') || $('[data-ar-status]');
    if(target)target.textContent=message;else alert(message);
  }
  function abandon(){return !dirty || confirm('有未保存的输入，确认放弃后继续吗？');}
  function closeDialog(force=false) {
    if(!force && (busy || !abandon()))return false;
    const dialog=$('#arDialog');dialog?.close();dialog?.remove();modalCtx=null;dirty=false;return true;
  }
  function dialog(title,content,ctx) {
    if(!closeDialog())return false;
    const node=document.createElement('dialog');node.id='arDialog';node.className='ar-dialog';
    node.innerHTML=`<header class="ar-card-head"><h2>${esc(title)}</h2>${button('close','关闭','aria-label="关闭弹框"')}</header>${content}<div role="status" class="ar-status" data-ar-dialog-status></div>`;
    document.body.appendChild(node);modalCtx={...ctx,space:key(),expected:raw};
    node.addEventListener('cancel',event=>{event.preventDefault();closeDialog();});
    node.showModal();node.querySelector('input:not([type="hidden"]), button')?.focus();return true;
  }
  async function write(mutate,ctx=modalCtx) {
    if(busy)return false;
    busy=true;const submit=$('#arDialog [type="submit"]');if(submit)submit.disabled=true;
    try {
      if(error)throw new Error(error);
      if(ctx && ctx.space!==key())throw new Error('数据空间已改变，请重新打开');
      const result=await C.commit(localStorage,navigator.locks,key(),ctx?ctx.expected:raw,mutate);
      db=result.db;raw=result.raw;legacy=false;dirty=false;return true;
    }catch(e){notice('保存失败：'+e.message);return false;}
    finally{busy=false;if(submit)submit.disabled=false;}
  }
  function combo(prefix,label,collection,selectedId='') {
    const name=selectedId?C.objectName(db,collection,selectedId):'';
    return `<div class="ar-combo" data-ar-combo="${prefix}" data-collection="${collection}"><label>${label}<input role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="ar-options-${prefix}" autocomplete="off" name="${prefix}Name" value="${esc(name)}" data-ar-combo-input maxlength="160" required></label><input type="hidden" name="${prefix}Id" value="${esc(selectedId)}"><input type="hidden" name="${prefix}Create" value=""><div class="ar-options" id="ar-options-${prefix}" role="listbox" hidden></div><small class="ar-combo-hint">${selectedId?'已选择历史对象':'输入或选择历史；新名称需点击“确认新建”'}</small></div>`;
  }
  function choices(input) {
    const box=input.closest('[data-ar-combo]'),name=input.value.trim(),normalized=C.normalizedName(name);
    const rows=db[box.dataset.collection].filter(item=>!normalized || C.normalizedName(item.name).includes(normalized));
    const duplicate=db[box.dataset.collection].some(item=>C.normalizedName(item.name)===normalized);
    const list=box.querySelector('.ar-options');
    list.innerHTML=rows.map((item,i)=>`<button type="button" role="option" tabindex="-1" id="ar-option-${box.dataset.arCombo}-${i}" aria-selected="false" data-ar="choose" data-id="${esc(item.id)}">${esc(item.name)}<small>复用历史对象</small></button>`).join('')+(name&&!duplicate?`<button type="button" role="option" tabindex="-1" id="ar-option-${box.dataset.arCombo}-${rows.length}" aria-selected="false" data-ar="choose" data-create="yes">＋ 确认新建：${esc(name)}</button>`:'')+(duplicate?'<p>已有明显重复名称，请选择上方历史对象复用。</p>':'');
    if(!list.innerHTML)list.innerHTML='<p>暂无历史，请输入新名称。</p>';
    list.hidden=false;input.dataset.activeIndex='-1';input.setAttribute('aria-expanded','true');input.removeAttribute('aria-activedescendant');
  }
  function hideChoices() {document.querySelectorAll('.ar-options').forEach(node=>{node.hidden=true;const input=node.closest('[data-ar-combo]').querySelector('[data-ar-combo-input]');input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');});}
  function choose(option) {
    const box=option.closest('[data-ar-combo]'),input=box.querySelector('[data-ar-combo-input]'),prefix=box.dataset.arCombo;
    const existing=option.dataset.id?db[box.dataset.collection].find(item=>item.id===option.dataset.id):null;
    box.querySelector(`[name="${prefix}Id"]`).value=existing?.id||'';
    box.querySelector(`[name="${prefix}Create"]`).value=existing?'':'yes';
    if(existing)input.value=existing.name;
    box.querySelector('.ar-combo-hint').textContent=existing?'已明确选择历史对象':'已确认新对象，将与交易一起保存';
    dirty=true;hideChoices();input.focus();
    // focus may reopen the list; selected state stays explicit.
    box.querySelector('.ar-options').hidden=true;input.setAttribute('aria-expanded','false');
  }
  function openEntry(kind,entry) {
    const e=entry||{};
    const channel=kind==='reimbursement'?'<div class="ar-fixed-channel"><span>付款渠道</span><strong>企业支付宝 · 固定</strong><input type="hidden" name="channelId" value="'+C.ALIPAY+'"></div>':combo('channel','付款渠道（必选）','channels',e.channelId);
    const identity=kind==='settlement'?combo('supplier','供应商名字（必填）','suppliers',e.supplierId):kind==='refund'?field('code','客户编码',e.code||'','text','maxlength="80"')+field('name','微信名',e.name||'','text','maxlength="120"'):combo('employee','报销人员（必填）','employees',e.employeeId)+combo('category','费用类别（必填）','categories',e.categoryId);
    const purposeLabel=kind==='reimbursement'?'具体报销项目（必填）':kind==='settlement'?'结算项目／用途（选填）':'退款项目／说明（选填）';
    dialog((e.id?'编辑':'')+C.LABELS[kind],`<form class="ar-form" data-ar-form="${kind}" data-id="${esc(e.id||'')}">${field('date',kind==='reimbursement'?'报销付款日期':'业务日期',e.date||day,'date','required')}${identity}${channel}${field('purpose',purposeLabel,e.purpose||'','text',`maxlength="240" ${kind==='reimbursement'?'required':''}`)}${field('amount',kind==='reimbursement'?'报销金额（元）':kind==='settlement'?'结算金额（元）':'退款金额（元）',e.amountCents===undefined?'':C.decimal(e.amountCents),'text','inputmode="decimal" required')}${field('note','内部备注（不进入回执）',e.note||'','text','maxlength="500"')}${kind==='refund'?'<p class="ar-wide ar-muted">客户编码、微信名至少填写一项，不改变客户备用金。</p>':''}${kind==='reimbursement'?'<p class="ar-wide ar-muted">只登记公司已实际支付的报销。员工垫付后报销，不自动再记一笔供应商结算，避免重复支出。</p>':''}<footer class="ar-actions ar-wide"><button type="submit" class="btn primary">${e.id?'保存修改':'保存'+C.LABELS[kind]}</button>${button('close','取消')}</footer></form>`,{type:'entry',kind,id:e.id||''});
  }
  function openBalance() {
    const balance=db.balances[day];
    dialog('填写企业支付宝实际余额',`<p class="ar-muted">${day} · 填写当天核对后的实际余额，允许 0。结算、退款及报销均不自动扣减这里的余额。</p><form class="ar-form" data-ar-form="balance">${field('balance','企业支付宝实际余额（元）',balance?C.decimal(balance.amountCents):'','text','inputmode="decimal" required')}<footer class="ar-actions ar-wide"><button type="submit" class="btn primary">保存余额</button>${button('close','取消')}</footer></form>`,{type:'balance',day});
  }
  function checkedText(id) {
    if(error)throw new Error(error);
    if(localStorage.getItem(key())!==raw)throw new Error('数据已变更，请刷新后核对');
    if(dirty)throw new Error('请先保存或取消未保存的输入');
    return id?C.singleReceipt(db,id):C.receipt(db,day);
  }
  function viewReceipt(id) {
    try {const content=checkedText(id);dialog(id?'单笔付款回执':'当日全部渠道总回执',`<pre class="ar-receipt-text">${esc(content)}</pre><footer class="ar-actions">${button(id?'copy-entry':'copy',id?'复制本笔回执':'复制总回执',id?`data-id="${esc(id)}"`:'',true)}</footer>`,{type:'receipt',id});}
    catch(e){notice('无法查看：'+e.message);}
  }
  async function copyReceipt(id) {
    try {const content=checkedText(id);await navigator.clipboard.writeText(content);notice(id?'本笔回执已复制':'总回执已复制');}
    catch(e){notice('无法复制：'+e.message);}
  }
  function filterHTML() {
    return `<div class="ar-filters"><label>开始日期<input type="date" data-ar-filter="from" value="${filters.from}"></label><label>结束日期<input type="date" data-ar-filter="to" value="${filters.to}"></label>${select('kind','业务类型',[['','全部业务'],...Object.entries(C.LABELS)],filters.kind)}${select('channelId','付款渠道',[['','全部渠道'],...db.channels.map(c=>[c.id,c.name])],filters.channelId)}<label>对象关键词<input data-ar-filter="keyword" value="${esc(filters.keyword)}" placeholder="供应商、客户或报销人员"></label>${select('status','记录状态',[['active','有效记录'],['revoked','已撤销'],['all','全部记录']],filters.status)}</div>`;
  }
  function rowsHTML() {
    if(filters.from && filters.to && filters.from>filters.to)return '<tr><td colspan="7" class="ar-empty">开始日期不能晚于结束日期</td></tr>';
    const rows=C.filterEntries(db,filters);
    return rows.length?rows.map(e=>{
      const object=C.label(db,e),channel=C.objectName(db,'channels',e.channelId),category=e.kind==='reimbursement'?C.objectName(db,'categories',e.categoryId):'';
      const changes=db.history.filter(h=>h.id===e.id).map(h=>`<p>${esc(h.at)} · ${{create:'新增',edit:'修改',revoke:'撤销'}[h.action]||h.action}${h.before?` · 原记录：${esc(C.label(db,h.before))} / ${h.before.date} / ${esc(C.objectName(db,'channels',h.before.channelId))} / ${C.money(h.before.amountCents)}${h.before.kind==='reimbursement'?` / ${esc(C.objectName(db,'categories',h.before.categoryId))}`:''} / ${esc(h.before.purpose||'无用途')} / ${esc(h.before.note||'无备注')}`:''}</p>`).join('');
      return `<tr data-ar-row="${esc(e.id)}" tabindex="0" aria-expanded="${expanded.has(e.id)}" class="${e.revoked?'ar-revoked':''}"><td data-label="日期">${e.date}<small class="ar-expand-cue">${expanded.has(e.id)?'收起':'展开'}详情</small></td><td data-label="业务类型">${C.LABELS[e.kind]}${e.revoked?'<small>已撤销</small>':''}</td><td data-label="对应对象">${esc(object)}</td><td data-label="项目／用途">${category?`<small>${esc(category)}</small>`:''}${esc(e.purpose||'—')}</td><td data-label="付款渠道"><span class="ar-channel-tag">${esc(channel)}</span></td><td data-label="支出金额" class="ar-amount">${C.money(e.amountCents)}</td><td data-label="操作"><div class="ar-row-actions">${button('view-entry','查看回执',`data-id="${esc(e.id)}" ${e.revoked?'disabled':''}`)}${button('copy-entry','复制',`data-id="${esc(e.id)}" ${e.revoked?'disabled':''}`)}${button('edit','编辑',`data-id="${esc(e.id)}" ${e.revoked?'disabled':''}`)}${button('revoke','撤销',`data-id="${esc(e.id)}" ${e.revoked?'disabled':''}`)}</div></td></tr><tr class="ar-detail" ${expanded.has(e.id)?'':'hidden'} data-ar-detail="${esc(e.id)}"><td colspan="7"><div><strong>内部备注</strong><p>${esc(e.note||'无内部备注')}</p><p class="ar-muted">创建：${esc(e.createdAt)} · 更新：${esc(e.updatedAt)}</p><details><summary>修改历史</summary>${changes||'<p>暂无修改记录</p>'}</details></div></td></tr>`;
    }).join(''):'<tr><td colspan="7" class="ar-empty">没有符合筛选条件的记录</td></tr>';
  }
  function tableUpdate(){const target=$('[data-ar-rows]');if(target)target.innerHTML=rowsHTML();}
  function html() {
    const header=`<div class="ar-page"><header class="ar-heading"><div><span class="ar-kicker">COMPANY PAYMENTS</span><h1>企业付款与余额回执</h1><p>按渠道记录实际付款，核对每日余额与交接回执。</p></div>${button('space',space==='formal'?'进入隔离测试空间':'返回正式空间')}</header>${space==='test'?'<div class="ar-test-banner">测试空间 · 虚拟数据，与正式付款回执和客户备用金隔离。</div>':''}`;
    if(error)return header+`<section class="ar-card ar-warning" role="alert">${esc(error)}。已停止写入以保护数据。</section></div>`;
    const s=C.summary(db,day),balance=db.balances[day],days=[...new Set([...Object.keys(db.balances),...db.entries.map(e=>e.date)])].sort().reverse();
    return header+`<section class="ar-card ar-summary-card"><div class="ar-toolbar">${button('prev','← 前一天')}<label>业务日期<input data-ar-day type="date" value="${day}"></label>${button('next','后一天 →')}${button('history','历史日期')}<div class="ar-summary-actions">${button('view-total','查看总回执')}${button('copy','复制总回执','',true)}</div></div><p class="ar-scope">统计与总回执范围：${day} 全部渠道、全部业务的有效记录。下方明细筛选不影响本区或总回执。</p><div class="ar-stats">${s.channels.map(c=>`<article><span>${esc(c.name)}支出</span><strong>${C.money(c.total)}</strong></article>`).join('')}<article class="ar-grand-total"><span>今日支出总计</span><strong>${C.money(s.total)}</strong></article><article class="ar-balance"><span>企业支付宝实际余额</span><strong>${balance?C.money(balance.amountCents):'尚未填写'}</strong><small>${balance?'按日独立核对，不随支出扣减':'查看／复制总回执前，请先保存余额'}</small></article></div>${history?`<div class="ar-history">${days.length?days.map(d=>button('day',d,`data-day="${d}"`)).join(''):'暂无历史记录'}</div>`:''}</section>${legacy?'<p class="ar-muted">已兼容旧 V9 数据，原付款归属企业支付宝，原明细和修改记录保留。</p>':''}<div class="ar-action-bar">${button('new','＋ 供应商结算','data-kind="settlement"',true)}${button('new','＋ 客户售后退款','data-kind="refund"')}${button('new','＋ 员工报销','data-kind="reimbursement"')}${button('balance','填写支付宝余额')}</div><div role="status" data-ar-status class="ar-status"></div><section class="ar-card ar-details-card"><header class="ar-card-head"><div><h2>付款明细</h2><p class="ar-muted">筛选仅影响本表；点击行内空白区域展开内部备注和历史。单笔回执不含每日余额。</p></div>${button('reset-filters','重置为当天')}</header>${filterHTML()}<div class="ar-table-wrap"><table class="ar-table"><thead><tr><th>日期</th><th>业务类型</th><th>对应对象</th><th>项目／用途</th><th>付款渠道</th><th>支出金额</th><th>操作</th></tr></thead><tbody data-ar-rows>${rowsHTML()}</tbody></table></div></section><section class="ar-card ar-data-tools"><div><strong>本地备份与恢复</strong><p class="ar-muted">本模块不追加原记账流水，不改变客户备用金。备份包含全部渠道、人员、类别、明细、余额及修改历史。</p></div><div class="ar-actions">${button('backup','JSON 付款回执备份')}${button('restore','恢复付款回执备份')}<input data-ar-file type="file" accept=".json,application/json" hidden></div></section></div>`;
  }
  function refresh(){const host=$('#main');if(host?.querySelector('.ar-page'))host.innerHTML=html();}
  function render(){closeDialog(true);load();return html();}
  function switchDay(value) {day=value;filters.from=day;filters.to=day;expanded.clear();refresh();}
  async function click(event) {
    const b=event.target.closest('[data-ar]');
    if(!b) {
      if(event.target.matches('[data-ar-combo-input]')){choices(event.target);return;}
      if(!event.target.closest('[data-ar-combo]'))hideChoices();
      const row=event.target.closest('[data-ar-row]');
      if(row && !event.target.closest('button,input,select,textarea,a,label,summary')){const id=row.dataset.arRow;expanded.has(id)?expanded.delete(id):expanded.add(id);tableUpdate();}
      return;
    }
    const a=b.dataset.ar;
    if(a==='choose'){choose(b);return;}
    if(busy)return;
    if(a==='close'){closeDialog();return;}
    if(a==='copy' || a==='copy-entry'){await copyReceipt(a==='copy-entry'?b.dataset.id:'');return;}
    if(a==='view-total' || a==='view-entry'){viewReceipt(a==='view-entry'?b.dataset.id:'');return;}
    if(a==='new'){openEntry(b.dataset.kind);return;}
    if(a==='edit'){const e=db.entries.find(x=>x.id===b.dataset.id);if(e&&!e.revoked)openEntry(e.kind,e);return;}
    if(a==='balance'){openBalance();return;}
    if(a==='backup') {
      try {
        if(error)throw new Error(error);
        if(localStorage.getItem(key())!==raw)throw new Error('数据已变更，请刷新后备份');
        const value=C.backup(db,space,stamp()),url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
        const link=document.createElement('a');link.href=url;link.download=`${space==='test'?'测试-':''}企业付款回执-${day}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      }catch(e){notice('备份失败：'+e.message);}return;
    }
    if(a==='restore'){$('[data-ar-file]').click();return;}
    if(a==='revoke') {
      if(!confirm('确认撤销这笔实际付款？将保留原明细及历史，排除有效统计和回执。'))return;
      if(await write(next=>C.revoke(next,b.dataset.id,stamp()),null)){refresh();notice('已撤销，可通过记录状态筛选查看');}return;
    }
    if(!abandon())return;
    if(a==='prev'||a==='next'){const d=new Date(day+'T12:00:00');d.setDate(d.getDate()+(a==='prev'?-1:1));switchDay(C.localDate(d));return;}
    if(a==='day'){switchDay(b.dataset.day);return;}
    if(a==='history')history=!history;
    if(a==='space'){closeDialog(true);space=space==='formal'?'test':'formal';load();filters={from:day,to:day,kind:'',channelId:'',keyword:'',status:'active'};expanded.clear();}
    if(a==='reset-filters')filters={from:day,to:day,kind:'',channelId:'',keyword:'',status:'active'};
    refresh();
  }
  async function submit(event) {
    const f=event.target.closest('[data-ar-form]');if(!f)return;event.preventDefault();if(busy || !modalCtx)return;
    const values=Object.fromEntries(new FormData(f)),ctx=modalCtx;
    const ok=await write(next=>ctx.type==='balance'?C.saveBalance(next,ctx.day,values.balance,stamp()):C.saveEntry(next,{...values,kind:ctx.kind},ctx.id,stamp(),uuid(),{supplier:uuid(),channel:uuid(),employee:uuid(),category:uuid()}),ctx);
    if(ok){closeDialog(true);refresh();notice('已保存');}
  }
  function input(event) {
    const target=event.target;
    if(target.closest('[data-ar-form]'))dirty=true;
    if(target.matches('[data-ar-combo-input]')) {
      const box=target.closest('[data-ar-combo]'),prefix=box.dataset.arCombo;
      box.querySelector(`[name="${prefix}Id"]`).value='';box.querySelector(`[name="${prefix}Create"]`).value='';box.querySelector('.ar-combo-hint').textContent='请明确选择历史对象或确认新建';choices(target);
    }
    if(target.matches('[data-ar-filter="keyword"]')){filters.keyword=target.value;tableUpdate();}
  }
  async function change(event) {
    const target=event.target;
    if(target.matches('[data-ar-day]')){if(!C.dateOK(target.value)||!abandon()){target.value=day;return;}switchDay(target.value);}
    if(target.matches('[data-ar-filter]')){const name=target.dataset.arFilter;if(filters[name]===target.value)return;if(['from','to'].includes(name)&&target.value&&!C.dateOK(target.value))return;filters[name]=target.value;tableUpdate();}
    if(target.matches('[data-ar-file]')) {
      const file=target.files?.[0];target.value='';if(!file)return;
      const expected=raw,storageKey=key();
      try {
        const next=C.restore(JSON.parse(await file.text()),space);
        if(raw!==expected || key()!==storageKey)throw new Error('读取文件期间数据或空间已变化，请重试');
        if(!abandon() || !confirm(`确认用备份替换当前${space==='test'?'测试':'正式'}付款回执？现有 ${db.entries.length} 笔将替换为 ${next.entries.length} 笔，请先导出当前备份。其他账本不变。`))return;
        if(await write(()=>next,{space:storageKey,expected})){closeDialog(true);refresh();notice('付款回执备份已恢复');}
      }catch(e){notice('恢复失败：'+e.message);}
    }
  }
  document.addEventListener('click',event=>{click(event).catch(e=>notice(e.message));});
  document.addEventListener('submit',event=>{submit(event).catch(e=>notice('保存失败：'+e.message));});
  document.addEventListener('input',input);
  document.addEventListener('change',event=>{change(event).catch(e=>notice(e.message));});
  document.addEventListener('focusin',event=>{if(event.target.matches('[data-ar-combo-input]'))choices(event.target);});
  document.addEventListener('mousedown',event=>{if(event.target.closest('.ar-options [role="option"]'))event.preventDefault();});
  document.addEventListener('keydown',event=>{
    const target=event.target;
    if(target.matches('[data-ar-combo-input]')) {
      const box=target.closest('[data-ar-combo]'),list=box.querySelector('.ar-options');
      if(event.key==='Escape' && !list.hidden){event.preventDefault();event.stopPropagation();hideChoices();return;}
      if(['ArrowDown','ArrowUp'].includes(event.key)) {
        event.preventDefault();if(list.hidden)choices(target);
        const options=[...list.querySelectorAll('[role="option"]')];if(!options.length)return;
        const current=Number(target.dataset.activeIndex??-1),down=event.key==='ArrowDown';
        const index=current<0?(down?0:options.length-1):(current+(down?1:-1)+options.length)%options.length;
        target.dataset.activeIndex=String(index);options.forEach((node,i)=>node.setAttribute('aria-selected',String(i===index)));target.setAttribute('aria-activedescendant',options[index].id);options[index].scrollIntoView({block:'nearest'});
      }
      if(event.key==='Enter' && !list.hidden){event.preventDefault();const options=[...list.querySelectorAll('[role="option"]')],option=options[Number(target.dataset.activeIndex)];if(option)choose(option);else notice('请用方向键或点击明确选择历史对象／新建对象');}
    }else if(target.matches('[data-ar-row]') && ['Enter',' '].includes(event.key)){event.preventDefault();target.click();}
  });
  document.addEventListener('click',event=>{
    if($('.ar-page') && event.target.closest('.sidebar button')) {
      if(busy || !abandon()){event.preventDefault();event.stopImmediatePropagation();return;}
      closeDialog(true);
    }
  },true);
  addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
  globalThis.AlipayReceipts={render,dataTools:()=>`<section class="ledger-card"><h2>企业付款与余额回执备份</h2><p>回执有独立的正式／测试 JSON 备份恢复入口。旧记账台备份不含回执，导入时保留所有回执数据。</p><button type="button" class="btn" onclick="openLedgerWorkbench('alipay')">打开付款回执与备份恢复</button></section>`};
})();
