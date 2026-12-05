(function () {
  'use strict';
  const C=globalThis.AlipayReceiptCore;
  const KEYS={formal:'zy_kb_alipay_receipts_v1',test:'zy_kb_alipay_receipts_test_v1'};
  let space='formal',day=C.localDate(),db=C.empty(),raw=null,error='',busy=false,dirty=false,history=false,advanced=false,legacy=false,modalCtx=null;
  let filters={from:day,to:day,kind:'',channelId:'',keyword:'',status:'active'};
  const expanded=new Set();
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const uuid=()=>crypto.randomUUID();
  const stamp=()=>new Date().toISOString();
  const key=()=>KEYS[space];
  const $=s=>document.querySelector(s);
  const button=(action,label,attrs='',primary=false)=>`<button type="button" class="btn${primary?' primary':''}" data-ar="${action}" ${attrs}>${label}</button>`;
  const canonicalTime=v=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v||'')?v+':00':v;
  const field=(name,label,value='',type='text',attrs='')=>`<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
  const select=(name,label,options,value)=>`<label>${label}<select data-ar-filter="${name}">${options.map(([v,t])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
  function load() {
    error='';legacy=false;
    try {raw=localStorage.getItem(key());const value=raw===null?null:JSON.parse(raw);legacy=value!==null&&value.version<C.VERSION;db=value===null?C.empty():C.read(value);}
    catch(e){error=e.message;db=null;}
  }
  function notice(message) {
    const target=$('#arDialog [data-ar-dialog-status]') || $('[data-ar-status]');
    if(target){target.textContent=message;target.setAttribute?.('aria-live','assertive');target.scrollIntoView?.({block:'nearest'});}else alert(message);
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
    }catch(e){const more=$('#arDialog .ar-more');if(more)more.open=true;notice('保存失败：'+e.message);return false;}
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
  function syncBoundary(){
    const f=$('#arDialog [data-ar-form]');if(!f)return;
    const boundary=f.querySelector('[data-ar-boundary]');if(!boundary)return;
    const date=f.querySelector('[name="date"]')?.value;
    const resolved=modalCtx?.date===date&&(modalCtx.precise||['included','after'].includes(modalCtx.treatment));
    const source=modalCtx?.source||'balance';
    const needed=!!db.opening&&date===C.openingDay(db.opening)&&source==='balance'&&!resolved;
    boundary.hidden=!needed;boundary.querySelector('select').disabled=!needed;boundary.querySelector('select').required=needed;
  }
  function openEntry(kind,entry) {
    const e=entry||{},flow=kind==='inflow'||kind==='otherExpense';
    // Historical non-Alipay records are available only in the read-only history.
    if(entry&&entry.channelId!==C.ALIPAY)return;
    const identity=kind==='settlement'?combo('supplier','供应商','suppliers',e.supplierId):kind==='refund'?field('code','客户编码',e.code||'','text','maxlength="80"')+field('name','微信名（与编码至少填一项）',e.name||'','text','maxlength="120"'):flow?combo('flowCategory',kind==='inflow'?'入账类别':'类别',kind==='inflow'?'inflowCategories':'expenseCategories',e.flowCategoryId)+field('party',kind==='inflow'?'来源／用途':'对象或用途',e.party||'','text',`maxlength="160" ${kind==='inflow'?'required':''}`):combo('employee','报销人','employees',e.employeeId)+combo('category','费用类别','categories',e.categoryId);
    const date=e.date||day;
    const old=`<div class="ar-wide ar-warning" data-ar-boundary hidden><label>这笔收支是否已经包含在开始记账余额里？<select name="openingTreatment" disabled><option value="">请选择归属</option><option value="included" ${e.openingTreatment==='included'?'selected':''}>已包含，不再计算</option><option value="after" ${e.openingTreatment==='after'?'selected':''}>未包含，需要计算</option></select></label><small>仅开始记账当天需要确认，以免重复计算。</small></div>`;
    const funding=`<p class="ar-wide ar-muted" data-ar-source-label>${kind==='inflow'?'本笔实际增加企业支付宝余额。':e.fundingSource==='external'?'历史扣款方式：银行卡等支付，不扣支付宝余额。':e.fundingSource==='unknown'?'历史扣款方式待确认；编辑不会自动转换为余额支出。':'本笔从企业支付宝余额扣款。'}</p>`;
    const purpose=field('purpose',kind==='reimbursement'?'具体项目':kind==='inflow'?'项目／用途（必填）':'用途／套餐',e.purpose||'','text',`maxlength="240" ${['reimbursement','inflow'].includes(kind)?'required':''}`);
    const lowPurpose=['settlement','refund','otherExpense'].includes(kind);
    const more=`<details class="ar-wide ar-more"><summary>更多${e.note||lowPurpose&&e.purpose?' · 已有内容':''}</summary><div class="ar-form">${lowPurpose?purpose:''}${field('note','内部备注',e.note||'','text','maxlength="500"')}<p class="ar-wide ar-muted">一笔真实变动只记一次；编辑、补录或撤销可能使历史核对需重核。</p></div></details>`;
    dialog((e.id?'编辑':'')+C.LABELS[kind],`<form class="ar-form" data-ar-form="${kind}" data-id="${esc(e.id||'')}">${field('date','业务日期',date,'date','required')}${identity}${!lowPurpose?purpose:''}${field('amount',kind==='inflow'?'入账金额（元）':'支出金额（元）',e.amountCents===undefined?'':C.decimal(e.amountCents),'text','inputmode="decimal" required')}${funding}${old}${more}<footer class="ar-actions ar-wide"><button type="submit" class="btn primary">${e.id?'保存修改':'保存'+C.LABELS[kind]}</button>${button('close','取消')}</footer></form>`,{type:'entry',kind,id:e.id||'',legacy:!!e.legacy,date:e.date,precise:!!e.occurredAt,treatment:e.openingTreatment,source:e.fundingSource||'balance'});syncBoundary();

  }
  function historyChoices(){
    const choices={...(modalCtx?.choices||{})};
    document.querySelectorAll('[data-ar-history-choice]').forEach(el=>{choices[el.dataset.id]={...choices[el.dataset.id],[el.dataset.arHistoryChoice]:el.value};});
    if(modalCtx)modalCtx.choices=choices;
    return choices;
  }
  function historyChoicesHTML(records,choices){
    return records.length?`<section class="ar-history-confirm"><h3>以下收支是否已经包含在你填写的余额里？</h3>${records.map(({e,needsScope,needsSource})=>{
      const c=choices[e.id]||{},scope=c.treatment||'';
      return `<article data-ar-confirm-row="${esc(e.id)}"><p><strong>${esc(e.date)} · ${esc(C.label(db,e))}</strong><br>${e.kind==='inflow'?'收入':'支出'} ${C.money(e.amountCents)}</p>${needsScope?`<label>是否已包含<select data-ar-history-choice="treatment" data-id="${esc(e.id)}"><option value="">请选择</option><option value="included" ${scope==='included'?'selected':''}>已包含，不再计算</option><option value="after" ${scope==='after'?'selected':''}>未包含，需要计算</option></select></label>`:''}${needsSource&&(!needsScope||scope==='after')?`<label>这笔历史收支是否实际使用支付宝余额？<select data-ar-history-choice="source" data-id="${esc(e.id)}"><option value="">请选择历史扣款方式</option><option value="balance" ${c.source==='balance'?'selected':''}>是，计入支付宝余额收支</option><option value="external" ${c.source==='external'?'selected':''}>否，银行卡等支付，不影响余额</option></select></label>`:''}</article>`;
    }).join('')}</section>`:'';
  }
  function openOpening(){
    const o=db.opening;
    if(dialog(o?'修改开始记账配置':'设置开始记账余额',`<p>填写开始记账时已核对的支付宝余额。已包含在这个余额里的收支，不再重复计算。</p><form class="ar-form" data-ar-form="opening">${field('amount','开始记账时的支付宝余额',o?C.decimal(o.amountCents):'','text','inputmode="decimal" required')}${field('date','开始日期',o?C.openingDay(o):day,'date','required')}<details class="ar-wide ar-more"><summary>可选备注${o?.note?' · 已有内容':''}</summary>${field('note','备注',o?.note||'','text','maxlength="500"')}</details><div class="ar-wide" data-ar-opening-preview></div><p class="ar-wide ar-warning" data-ar-opening-hint role="status" hidden></p><footer class="ar-wide ar-actions"><button type="submit" class="btn primary">${o?'保存开始记账配置':'确认开始记账'}</button>${button('close','取消')}</footer></form>`,{type:'opening',choices:{}}))openingPreview();
  }
  function openingPreview(){
    const f=$('#arDialog [data-ar-form="opening"]');if(!f)return;
    const out=$('[data-ar-opening-preview]'),hint=$('[data-ar-opening-hint]');
    try{
      const values=Object.fromEntries(new FormData(f));
      if(modalCtx.choiceDate&&modalCtx.choiceDate!==values.date){modalCtx.choices={};document.querySelectorAll('[data-ar-history-choice]').forEach(el=>{el.value='';});}
      modalCtx.choiceDate=values.date;
      const choices=historyChoices();
      const plan=C.accountOpeningPlan(db,{...values,amount:values.amount||'0',viewDate:day},choices);
      out.innerHTML=historyChoicesHTML(plan.records,choices)+(db.entries.length||db.opening?`<div class="ar-opening-result"><p>已包含收支：${plan.includedCount} 笔。</p><p>另外计入的收入：${C.money(plan.income)} · 支出：${C.money(plan.expense)}</p><p>设置后账面余额：<strong>${!values.amount?.trim()?'填写余额后计算':plan.result.status==='ready'?C.money(plan.result.bookCents):'待确认后计算'}</strong></p>${db.opening?`<p>当前所选日账面余额：${C.daily(db,day).end.status==='ready'?C.money(C.daily(db,day).end.bookCents):'待确认'}。保存修改可能影响后续余额及历史核对。</p>`:''}</div>`:'');
      hint.hidden=!plan.pending.length;
      hint.textContent=plan.pending.length?`还有 ${plan.pending.length} 笔历史收支待确认，请完成上方选择。`:'';
      if(modalCtx?.openingBlocked){const status=$('#arDialog [data-ar-dialog-status]');if(status)status.textContent=plan.pending.length?`尚有 ${plan.pending.length} 笔待确认，暂未保存。`:'';}
    }catch(e){out.textContent='请填写有效的余额和开始日期。';hint.hidden=false;hint.textContent=e.message;}
  }
  function openHistoryConfirmation(id){
    const row=C.confirmationRows(db).find(r=>r.e.id===id);
    if(!row){notice('这笔历史收支当前不需要确认');return;}
    dialog('确认历史收支的余额影响',`<p>只确认这笔历史收支，不改写其他记录。</p><form data-ar-form="history" class="ar-form"><div class="ar-wide" data-ar-history-content>${historyChoicesHTML([row],{})}</div><footer class="ar-wide ar-actions"><button type="submit" class="btn primary">保存历史确认</button>${button('close','取消')}</footer></form>`,{type:'history',id,choices:{}});
  }
  function historyPreview(){
    if(modalCtx?.type!=='history')return;
    const choices=historyChoices(),row=C.confirmationRows(db).find(r=>r.e.id===modalCtx.id),out=$('[data-ar-history-content]');
    if(row&&out)out.innerHTML=historyChoicesHTML([row],choices);
  }
  function openBalance(){dialog('核对实际余额',`<p class="ar-muted">默认核对今天截至当前已录流水；历史日期填写该日末已核实的实际值。仅日期交易不代表已知精确发生时刻，核对不调整余额。</p><form class="ar-form" data-ar-form="reconciliation">${field('date','核对业务日期',day,'date','required')}${field('actual','实际余额（允许 0）','','text','inputmode="decimal" required')}<div class="ar-wide" data-ar-check-preview></div>${field('note','核对备注','','text','maxlength="500"')}<details class="ar-wide"><summary>核对时点说明</summary><p>后台保存精确记录时间及已录流水顺序。历史日按日末范围核对，不声称知道每笔交易的时分秒。同日新增日期流水会提示重新核对。</p></details><footer class="ar-wide ar-actions"><button type="submit" class="btn primary">保存核对记录</button>${button('close','取消')}</footer></form>`,{type:'reconciliation'});checkPreview();}
  function checkPreview(){const f=$('#arDialog [data-ar-form="reconciliation"]');if(!f)return;const out=$('[data-ar-check-preview]');try{const date=f.querySelector('[name="date"]').value,at=date===C.localDate()?C.localTime():date+'T23:59:59';const r=C.bookAt(db,at,db.nextSeq-1);if(r.status!=='ready'){out.textContent='账面未启用或存在待确认记录，请先处理。';return;}const raw=f.querySelector('[name="actual"]').value;out.textContent=`该日已录范围账面余额：${C.money(r.bookCents)}；差额：${raw.trim()?C.money(C.cents(raw,true)-r.bookCents):'请填写实际余额'}`;}catch(e){out.textContent=e.message;}}
  function checkedText() {
    if(error)throw new Error(error);
    if(localStorage.getItem(key())!==raw)throw new Error('数据已变更，请刷新后核对');
    if(dirty)throw new Error('请先保存或取消未保存的输入');
    return C.receipt(db,day);
  }
  function receiptState(){const d=C.daily(db,day);return {d,risk:!!d.check&&(!d.checkState.valid||!d.checkState.covers||d.check.differenceCents!==0)||d.end.bookCents<0};}
  function receiptStatus(){const {d,risk}=receiptState();return `<p class="${risk?'ar-warning':'ar-muted'}" data-ar-receipt-state>${esc(d.checkState.label)}${d.check?' · 核对差额 '+C.money(d.check.differenceCents):''}${d.end.bookCents<0?' · 账面余额为负':''}。${d.current?'当日余额截至当前已录流水。':''}</p>`;}
  function receiptDialog(content){
    const opened=dialog('每日总回执',`${receiptStatus()}<pre class="ar-receipt-text" tabindex="0"></pre><footer class="ar-actions">${button('copy','复制总回执','',true)}</footer>`,{type:'receipt'});
    if(opened)$('#arDialog .ar-receipt-text').textContent=content;
    return opened;
  }
  function receiptFailure(prefix,e){
    const reason=e?.message||String(e),pending=db?C.daily(db,day).end.pending:[];
    const unresolved=pending[0]?.e;
    const content=`<p role="alert" class="ar-warning">${esc(prefix+'：'+reason)}</p><p>未生成或复制回执，不会改动账本。请处理原因后重试。</p><footer class="ar-actions">${!db?.opening?button('opening','设置开始记账余额','',true):unresolved?button('resolve-receipt','处理待确认记录',`data-id="${esc(unresolved.id)}"`,true):button('reload-receipt','重新读取已保存数据','',true)}${button('close','关闭')}</footer>`;
    if(!dirty)dialog('总回执未完成',content,{type:'receipt-error'});
    notice(prefix+'：'+reason);
  }
  function viewReceipt() {try{const content=checkedText();if(!receiptDialog(content))notice('请先保存或取消当前输入后查看回执');}catch(e){receiptFailure('无法查看',e);}}
  async function copyReceipt() {
    let content;try{content=checkedText();}catch(e){receiptFailure('无法复制',e);return;}
    const {risk}=receiptState();
    if(risk){if(modalCtx?.type!=='receipt')receiptDialog(content);if(!confirm('实际核对有差额、已失效或未覆盖当前流水，或账面为负。请核查；确认仍复制当前账面总回执吗？'))return;}
    try{if(!navigator.clipboard?.writeText)throw Error('当前环境不支持剪贴板');await navigator.clipboard.writeText(content);if(modalCtx?.type!=='receipt')receiptDialog(content);notice('总回执已复制');}
    catch(e){if(modalCtx?.type!=='receipt')receiptDialog(content);notice('无法复制：'+(e?.message||String(e))+'。回执文本已保留，可选中后手动复制。');}
  }
  function filterHTML() {
    return `<details data-ar-advanced ${advanced?'open':''}><summary>高级筛选</summary><div class="ar-filters"><label>开始日期<input type="date" data-ar-filter="from" value="${filters.from}"></label><label>结束日期<input type="date" data-ar-filter="to" value="${filters.to}"></label>${select('kind','业务类型',[['','全部业务'],...Object.entries(C.LABELS)],filters.kind)}<label>对象关键词<input data-ar-filter="keyword" value="${esc(filters.keyword)}" placeholder="供应商、客户或报销人员"></label>${select('status','记录状态',[['active','有效记录'],['revoked','已撤销'],['all','全部记录']],filters.status)}</div></details>`;
  }
  function rowsHTML() {
    if(filters.from && filters.to && filters.from>filters.to)return '<tr><td colspan="8" class="ar-empty">开始日期不能晚于结束日期</td></tr>';
    const rows=C.filterEntries(db,{...filters,channelId:C.ALIPAY});
    return rows.length?rows.map(e=>{
      const object=C.label(db,e),category=e.kind==='reimbursement'?C.objectName(db,'categories',e.categoryId):'';
      const changes=db.history.filter(h=>h.id===e.id).map(h=>`<p>${esc(h.at)} · ${{create:'新增',edit:'修改',revoke:'撤销'}[h.action]||h.action}${h.before?` · 原记录：${esc(C.label(db,h.before))} / ${h.before.date} / ${esc(C.objectName(db,'channels',h.before.channelId))} / ${C.money(h.before.amountCents)}${h.before.kind==='reimbursement'?` / ${esc(C.objectName(db,'categories',h.before.categoryId))}`:''} / ${esc(h.before.purpose||'无用途')} / ${esc(h.before.note||'无备注')}`:''}</p>`).join('');
      return `<tr data-ar-row="${esc(e.id)}" tabindex="0" aria-expanded="${expanded.has(e.id)}" class="${e.revoked?'ar-revoked':''}"><td data-label="业务日期">${esc(e.date)}<small class="ar-expand-cue">${expanded.has(e.id)?'收起':'展开'}详情</small></td><td data-label="方向" class="${e.kind==='inflow'?'ar-positive':'ar-negative'}">${C.direction(e)}</td><td data-label="业务类型">${C.LABELS[e.kind]}${e.revoked?'<small>已撤销</small>':''}</td><td data-label="对应对象">${esc(object)}</td><td data-label="项目／用途">${category?`<small>${esc(category)}</small>`:''}${esc(e.purpose||'—')}</td><td data-label="资金来源／余额影响">${esc(C.sourceLabel(e))}<small>${esc(C.impact(db,e))}</small></td><td data-label="金额" class="ar-amount ${e.kind==='inflow'?'ar-positive':'ar-negative'}">${e.kind==='inflow'?'+':'−'}${C.money(e.amountCents)}</td><td data-label="操作"><div class="ar-row-actions">${button('edit','编辑',`data-id="${esc(e.id)}" ${e.revoked?'disabled':''}`)}${button('revoke','撤销',`data-id="${esc(e.id)}" ${e.revoked?'disabled':''}`)}</div></td></tr><tr class="ar-detail" ${expanded.has(e.id)?'':'hidden'} data-ar-detail="${esc(e.id)}"><td colspan="8"><div><strong>内部备注</strong><p>${esc(e.note||'无内部备注')}</p><p class="ar-muted">实际发生时刻：${esc(e.occurredAt||'仅业务日期，时分秒未知')} · 稳定顺序 ${e.seq} · 录入：${esc(e.createdAt)} · 更新：${esc(e.updatedAt)}</p><details><summary>修改历史</summary>${changes||'<p>暂无修改记录</p>'}</details></div></td></tr>`;
    }).join(''):'<tr><td colspan="8" class="ar-empty">没有符合筛选条件的记录</td></tr>';
  }
  function tableUpdate(){const target=$('[data-ar-rows]');if(target)target.innerHTML=rowsHTML();}
  function legacyHTML(){
    const rows=C.filterEntries(db,{status:'all'}).filter(e=>e.channelId!==C.ALIPAY);
    return `<details data-ar-legacy><summary>旧渠道历史（只读） · ${rows.length} 笔</summary><p class="ar-muted">不计入支付宝明细、统计及总回执；完整 JSON 备份仍保留原渠道、引用和审计。</p>${rows.length?`<div class="ar-table-wrap"><table class="ar-table"><thead><tr><th>日期</th><th>渠道</th><th>类型／对象</th><th>金额</th><th>详情与审计</th></tr></thead><tbody>${rows.map(e=>`<tr><td>${esc(e.date)}</td><td>${esc(C.objectName(db,'channels',e.channelId))}</td><td>${esc(C.LABELS[e.kind])} · ${esc(C.label(db,e))}${e.revoked?'（已撤销）':''}</td><td class="ar-amount">${C.money(e.amountCents)}</td><td><details><summary>查看详情</summary><p>${esc(e.purpose)} ${esc(e.note)}</p>${db.history.filter(h=>h.id===e.id).map(h=>`<p>${esc(h.at)} · ${esc(h.action)}${h.before?' · '+esc(C.label(db,h.before))+' / '+C.money(h.before.amountCents)+' / '+esc(h.before.purpose)+' / '+esc(h.before.note):''}</p>`).join('')}</details></td></tr>`).join('')}</tbody></table></div>`:'<p>暂无旧渠道记录</p>'}</details>`;
  }
  function html() {
    const header=`<div class="ar-page"><header class="ar-heading"><div><h1>企业付款与余额回执</h1><p>记录企业支付宝实际收支，核对账面余额。</p></div>${button('space',space==='formal'?'进入隔离测试空间':'返回正式空间')}</header>${space==='test'?'<div class="ar-test-banner">测试空间 · 虚拟数据，与正式账本隔离。</div>':''}`;
    if(error)return header+`<section class="ar-card ar-warning" role="alert">${esc(error)}。已停止写入以保护数据。</section></div>`;
    const s=C.summary(db,day),d=C.daily(db,day),days=[...new Set([...Object.keys(db.balances),...db.entries.map(e=>e.date)])].sort().reverse();
    const balance=d.end.status==='ready'?C.money(d.end.bookCents):d.end.status==='not-enabled'?'未设置起始余额':d.end.status==='before-start'?'早于起算边界':'余额待确认';
    const actions=`<div class="ar-action-bar">${button('new','＋ 供应商结算','data-kind="settlement"',true)}${button('new','＋ 客户售后退款','data-kind="refund"')}${button('new','＋ 员工报销','data-kind="reimbursement"')}${button('new','＋ 其他支出','data-kind="otherExpense"')}${button('new','＋ 支付宝入账','data-kind="inflow"')}</div>`;
    return header+`<section class="ar-card ar-summary-card"><div class="ar-toolbar">${button('prev','← 前一天')}<label>业务日期<input data-ar-day type="date" value="${day}"></label>${button('next','后一天 →')}${button('history','历史日期')}<div class="ar-summary-actions">${button('view-total','查看总回执')}${button('copy','复制总回执','',true)}</div></div>${history?`<div class="ar-history">${days.length?days.map(d=>button('day',d,`data-day="${d}"`)).join(''):'暂无历史记录'}</div>`:''}${actions}<h2 class="ar-date-title">${day} 收支</h2><div class="ar-stats ar-main-stats"><article><span>今日支出合计</span><strong data-ar-total>${C.money(s.total)}</strong></article><article><span>企业支付宝余额 <small>· 账面余额</small></span><strong data-ar-book>${balance}</strong><small>${d.current?'截至当前已录流水计算的当日日末值':'所选业务日期的日末账面值'}</small></article></div><div class="ar-check-summary"><div class="ar-actions">${button('balance','核对实际余额')}<strong class="${d.check&&(!d.checkState.valid||!d.checkState.covers||d.check.differenceCents!==0)?'ar-warning':''}">${esc(d.checkState.label)}${d.check?' · 差额 '+C.money(d.check.differenceCents):''}</strong></div></div>${d.end.status!=='ready'?`<div class="ar-warning" role="alert">${esc(balance)}。${!db.opening?button('opening','设置开始记账余额','',true):'请处理起算边界或待确认记录。'}</div>`:''}${d.end.pending.length?`<div class="ar-warning" role="alert">${d.end.pending.length} 笔余额影响待确认：${d.end.pending.map(v=>esc(C.label(db,v.e))+'（'+esc(v.reason)+'）'+button('resolve-receipt','处理',`data-id="${esc(v.e.id)}"`)).join('；')}</div>`:''}${d.end.bookCents<0?'<p class="ar-warning" role="alert">账面余额为负，请检查漏记或重复记录。</p>':''}<p class="ar-scope">统计和总回执包含所选日期全部有效支付宝支出；下方明细筛选仅影响明细。</p><details><summary>余额计算说明与起始配置</summary><p>账面＝起始余额＋起算后有效入账－余额支出；跨天承接，未连接支付宝。银行卡付款计入支出但不扣余额。</p><p>日初：${d.startCents===null?'起算前／待确认':C.money(d.startCents)} · 当日余额入账：${C.money(d.income)} · 当日支付宝余额扣减：${C.money(d.expense)}</p>${db.opening?`<p>起算日期：${esc(C.openingDay(db.opening))} · 起始 ${C.money(db.opening.amountCents)} ${button('opening','修改开始记账配置')}</p>`:button('opening','设置开始记账余额')}<p class="ar-muted">当天尚未结束时，余额为截至当前已录流水计算的日末值。历史日的补录、修改及撤销会重算后续余额。</p></details></section><div role="status" data-ar-status class="ar-status"></div><section class="ar-card ar-details-card"><header class="ar-card-head"><div><h2>支付宝明细</h2><p class="ar-muted">点击行内空白区域展开详情与修改审计。</p></div>${button('reset-filters','重置为所选日期')}</header>${filterHTML()}<div class="ar-table-wrap"><table class="ar-table ar-main-table"><thead><tr><th>业务日期</th><th>方向</th><th>业务类型</th><th>对应对象</th><th>项目／用途</th><th>资金来源／余额影响</th><th>金额</th><th>操作</th></tr></thead><tbody data-ar-rows>${rowsHTML()}</tbody></table></div></section><section class="ar-card ar-folded-info">${legacyHTML()}<details><summary>历史人工余额记录</summary>${Object.entries(db.balances).map(([date,b])=>`<p>${date} · 历史人工余额 ${C.money(b.amountCents)}</p>`).join('')||'<p>无历史人工余额</p>'}<p>历史人工值不自动成为起始配置或核对结果。</p></details><details><summary>历史核对记录与快照</summary>${db.reconciliations.map(q=>`<p>${esc(q.businessDate||q.at.slice(0,10))} · 实际 ${C.money(q.actualCents)} · 原账面快照 ${C.money(q.bookCents)} · 原差额 ${C.money(q.differenceCents)} · ${esc(C.checkStatus(db,q,C.localTime()).label)}</p>`).join('')||'<p>尚无核对记录</p>'}</details><details><summary>起始配置修改审计</summary>${db.history.filter(h=>h.action==='opening').map(h=>`<p>${esc(h.at)} · ${h.before?'原起始 '+C.money(h.before.amountCents)+' / '+esc(h.before.at):'首次启用'}</p>`).join('')||'<p>尚未启用</p>'}</details></section><section class="ar-card ar-data-tools"><div><strong>本地备份与恢复</strong><p class="ar-muted">完整保留旧渠道、历史余额、核对快照及修改审计。</p></div><div class="ar-actions">${button('backup','JSON 付款回执备份')}${button('restore','恢复付款回执备份')}<input data-ar-file type="file" accept=".json,application/json" hidden></div></section></div>`;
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
    if(a==='resolve-receipt'){if(closeDialog())openHistoryConfirmation(b.dataset.id);return;}
    if(a==='reload-receipt'){closeDialog(true);load();refresh();notice('已重新读取；请重新查看总回执');return;}
    if(a==='choose'){choose(b);syncBoundary();return;}
    if(busy){if(['view-total','copy'].includes(a))notice('正在保存，请完成后再查看或复制回执');return;}
    if(a==='close'){closeDialog();return;}
    if(a==='copy'){await copyReceipt();return;}
    if(a==='view-total'){viewReceipt();return;}
    if(a==='new'){openEntry(b.dataset.kind);return;}
    if(a==='edit'){const e=db.entries.find(x=>x.id===b.dataset.id);if(e&&!e.revoked&&e.channelId===C.ALIPAY)openEntry(e.kind,e);return;}
    if(a==='balance'){openBalance();return;}
    if(a==='opening'){openOpening();return;}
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
      if(!db.entries.some(e=>e.id===b.dataset.id&&e.channelId===C.ALIPAY))return;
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
    if(values.at)values.at=canonicalTime(values.at);if(values.occurredAt)values.occurredAt=canonicalTime(values.occurredAt);
    let choices={};
    if(ctx.type==='opening'){
      choices=historyChoices();
      try{
        const plan=C.accountOpeningPlan(db,{...values,viewDate:day},choices);
        if(plan.pending.length){
          modalCtx.openingBlocked=true;openingPreview();notice(`还有 ${plan.pending.length} 笔历史收支待确认，请完成选择后再开始记账`);
          const region=$('[data-ar-opening-preview]');region?.scrollIntoView?.({block:'nearest'});
          [...(region?.querySelectorAll?.('[data-ar-history-choice]')||[])].find(el=>el.dataset.id===plan.pending[0].e.id&&!el.value)?.focus();return;
        }
        if(db.opening&&!confirm(`修改开始记账配置：开始余额 ${C.money(db.opening.amountCents)} → ${C.money(plan.next.opening.amountCents)}；开始日期 ${C.openingDay(db.opening)} → ${values.date}；设置后账面余额 ${plan.result.status==='ready'?C.money(plan.result.bookCents):'待确认'}。将重算后续余额，相关核对可能失效。确认保存？`))return;
      }catch(e){notice(e.message);return;}
    }
    if(ctx.type==='history')choices=historyChoices();
    const ok=await write(next=>ctx.type==='reconciliation'?C.reconcile(next,values,stamp(),uuid()):ctx.type==='opening'?C.setupAccountOpening(next,{...values,viewDate:day,reconfirmed:db.opening?'yes':''},choices,stamp(),uuid()):ctx.type==='history'?C.resolveAccountHistory(next,ctx.id,choices[ctx.id],stamp()):C.saveAccountEntry(next,{...values,kind:ctx.kind},ctx.id,stamp(),uuid(),{supplier:uuid(),employee:uuid(),category:uuid(),flowCategory:uuid()}),ctx);
    if(ok){closeDialog(true);refresh();notice('已保存；补录、编辑或撤销后已重算，受影响的核对需重新核对');}
  }
  function input(event) {
    const target=event.target;
    if(target.closest('[data-ar-form]'))dirty=true;
    checkPreview();syncBoundary();openingPreview();
    if(target.matches('[data-ar-combo-input]')) {
      const box=target.closest('[data-ar-combo]'),prefix=box.dataset.arCombo;
      box.querySelector(`[name="${prefix}Id"]`).value='';box.querySelector(`[name="${prefix}Create"]`).value='';box.querySelector('.ar-combo-hint').textContent='请明确选择历史对象或确认新建';choices(target);syncBoundary();
    }
    if(target.matches('[data-ar-filter="keyword"]')){filters.keyword=target.value;tableUpdate();}
  }
  async function change(event) {
    const target=event.target;
    syncBoundary();checkPreview();openingPreview();
    if(target.matches('[data-ar-history-choice]')){dirty=true;historyPreview();}
    if(target.matches('[data-ar-day]')){if(!C.dateOK(target.value)||!abandon()){target.value=day;return;}switchDay(target.value);}
    if(target.matches('[data-ar-filter]')){const name=target.dataset.arFilter;if(filters[name]===target.value)return;if(['from','to'].includes(name)&&target.value&&!C.dateOK(target.value))return;filters[name]=target.value;tableUpdate();}
    if(target.matches('[data-ar-file]')) {
      const file=target.files?.[0];target.value='';if(!file)return;
      const expected=raw,storageKey=key();
      try {
        const next=C.restore(JSON.parse(await file.text()),space,db);
        if(raw!==expected || key()!==storageKey)throw new Error('读取文件期间数据或空间已变化，请重试');
        if(!abandon() || !confirm(`确认用备份替换当前${space==='test'?'测试':'正式'}付款回执？现有 ${db.entries.length} 笔将替换为 ${next.entries.length} 笔，请先导出当前备份。旧版余额只保留为历史人工值，不自动启用或核对。其他账本不变。`))return;
        if(await write(()=>next,{space:storageKey,expected})){closeDialog(true);refresh();notice('付款回执备份已恢复');}
      }catch(e){notice('恢复失败：'+e.message);}
    }
  }
  document.addEventListener('click',event=>{click(event).catch(e=>notice(e.message));});
  document.addEventListener('submit',event=>{submit(event).catch(e=>notice('保存失败：'+e.message));});
  document.addEventListener('invalid',event=>{if(!event.target.closest('#arDialog [data-ar-form]'))return;const d=event.target.closest('details');if(d)d.open=true;event.target.focus();},true);
  document.addEventListener('toggle',event=>{if(event.target.matches('[data-ar-advanced]'))advanced=event.target.open;},true);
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
