/* Recoverable history maintenance around the existing cent-based ledger, without new money rules. */
(function (root) {
  'use strict';
  const C = root.ReserveCore, clone = value => JSON.parse(JSON.stringify(value));
  const fail = message => { throw new Error(message); }, now = () => new Date().toISOString();
  const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
  function archivedShape(e, codes) {
    if (!e || !codes.has(e.code) || !Object.prototype.hasOwnProperty.call(C.TYPES,e.type) || !Number.isSafeInteger(e.amount) || e.amount <= 0 || e.amount > 100000000000 || !C.dateOK(e.date) || !validTime(e.createdAt)) fail('回收站流水字段无效');
    for (const key of ['id', 'token', 'batchId']) if (typeof e[key] !== 'string' || !e[key] || e[key].length > 100) fail('回收站流水标识无效');
    for (const [key, max] of [['originalId',100],['note',500],['reason',200],['channel',120]]) if (typeof e[key] !== 'string' || e[key].length > max) fail('回收站流水资料不完整');
    for (const key of ['before','after']) if (!Number.isSafeInteger(e[key]) || e[key] < 0) fail('回收站原始余额快照无效');
    if (e.type === 'debit' && (!['product','package'].every(k => typeof e[k] === 'string' && e[k].trim() && e[k].length <= 120) || !Number.isSafeInteger(e.quantity) || e.quantity < 1 || e.quantity > 100000)) fail('回收站套餐资料无效');
    if(e.period !== undefined && (typeof e.period !== 'string' || e.period.length>120)) fail('回收站服务周期无效');
    C.validateService(e); C.validateCRM(e);
    if (e.type === 'deposit' && typeof e.initial !== 'boolean') fail('回收站预存类型无效');
    if (e.type === 'withdrawal' && !e.channel.trim()) fail('回收站退款渠道缺失');
    if (['refund','reversal'].includes(e.type) && (!e.originalId || !e.reason.trim())) fail('回收站关联或原因缺失');
    if (e.type === 'reversal' && (!Number.isSafeInteger(e.delta) || Math.abs(e.delta)!==e.amount)) fail('回收站冲正资料无效');
  }
  function validate(db) {
    C.validate(db);
    const codes = new Set(db.customers.map(c => c.code)), ids = new Set(db.entries.map(e => e.id)), binIds = new Set();
    if (db.recycleBin !== undefined && !Array.isArray(db.recycleBin)) fail('回收站格式不正确');
    for (const bin of db.recycleBin || []) {
      if (!bin || typeof bin.id !== 'string' || !bin.id || bin.id.length>100 || binIds.has(bin.id) || !codes.has(bin.code) || !validTime(bin.deletedAt) || !Array.isArray(bin.entries) || !bin.entries.length) fail('回收站记录不完整或重复');
      binIds.add(bin.id);
      for (const e of bin.entries) {
        archivedShape(e, codes); if (e.code !== bin.code || ids.has(e.id)) fail('回收站与有效流水重复或客户不一致'); ids.add(e.id);
      }
    }
    C.validateCRMGroups([...db.entries,...(db.recycleBin||[]).flatMap(bin=>bin.entries)]);
    const allEntries=new Map([...db.entries,...(db.recycleBin||[]).flatMap(bin=>bin.entries)].map(e=>[e.id,e]));
    for (const bin of db.recycleBin || []) for (const e of bin.entries) if (['refund','reversal'].includes(e.type)) {
      const original=allEntries.get(e.originalId);
      if(!original || original.code!==e.code || (e.type==='refund' && original.type!=='debit') || (e.type==='reversal' && original.type==='reversal')) fail('回收站关联原流水缺失或不一致');
    }
    if (db.entryOrder !== undefined && (!Array.isArray(db.entryOrder) || db.entryOrder.some(id => typeof id !== 'string' || !ids.has(id)) || new Set(db.entryOrder).size !== db.entryOrder.length)) fail('历史流水顺序无效');
    if ((db.recycleBin||[]).some(bin=>bin.entries.some(e=>!db.entryOrder?.includes(e.id)))) fail('回收站缺少原流水顺序，无法安全恢复');
    if(db.entryOrder) {
      const activeIds=new Set(db.entries.map(e=>e.id)), knownOrder=new Set(db.entryOrder);
      if(JSON.stringify(db.entries.filter(e=>knownOrder.has(e.id)).map(e=>e.id))!==JSON.stringify(db.entryOrder.filter(id=>activeIds.has(id)))) fail('有效流水与恢复顺序不一致');
    }
    if (db.historyChanges !== undefined) {
      if (!Array.isArray(db.historyChanges)) fail('修改记录格式不正确');
      const changeIds = new Set();
      for (const change of db.historyChanges) {
        if (!change || typeof change.id !== 'string' || !change.id || change.id.length>100 || changeIds.has(change.id) || !codes.has(change.code) || !validTime(change.at) || typeof change.action!=='string' || !change.action || change.action.length>100 || !Array.isArray(change.before)) fail('修改前记录不完整');
        changeIds.add(change.id); change.before.forEach(e => archivedShape(e, codes)); C.validateCRMGroups(change.before);
      }
    }
    return db;
  }
  function order(db) {
    return [...new Set([...(db.entryOrder || []), ...db.entries.map(e => e.id), ...(db.recycleBin || []).flatMap(b => b.entries.map(e => e.id))])];
  }
  function prepare(db) { validate(db); const next = clone(db); next.entryOrder = order(db); next.recycleBin ||= []; next.historyChanges ||= []; return next; }
  function rebuild(db, code) {
    const replay = { ...db, entries: [] };
    for (const e of db.entries) {
      if (!code || e.code === code) {
        if (e.type === 'reversal') {
          const original = replay.entries.find(row => row.id === e.originalId && row.code === e.code);
          if (!original) fail('关联原流水缺失，请先恢复原订单');
          e.amount = original.amount; e.delta = -C.delta(original);
        }
        e.before = C.summary(replay, e.code).balance; e.after = e.before + C.delta(e);
      }
      replay.entries.push(e);
    }
    const customer = db.customers.find(c => c.code === code); if (customer) customer.updatedAt = now();
    return validate(db);
  }
  function log(db, code, action, detail) { db.logs.push({ id:C.uid(), at:now(), action, code, detail:JSON.stringify(detail).slice(0,3000) }); }
  function setCRM(db, id, status, complete = false) {
    const next=prepare(db), entry=next.entries.find(e=>e.id===id);
    if(!entry || entry.type==='reversal') fail('请选择原资金业务操作');
    if(complete ? status!=='completed' || entry.crmStatus!=='pending' : !['pending','not_required'].includes(status)) fail('请先设为待录入，再明确标记已录入 CRM');
    const rows=C.receiptEntries(next,entry.code,id);
    if(rows.every(e=>e.crmStatus===status)) return db;
    const before=clone(rows), at=now();
    for(const e of rows) { e.crmStatus=status; delete e.crmCompletedAt; if(complete) e.crmCompletedAt=at; }
    next.historyChanges.push({id:C.uid(),at,code:entry.code,action:'修改 CRM 状态',before});
    log(next,entry.code,'修改 CRM 状态',{token:entry.token,batchId:entry.batchId,type:entry.type,before:C.crmLabel(before[0]),after:C.crmLabel(rows[0]),at});
    return validate(next);
  }
  function edit(db, id, values) {
    const next = prepare(db), e = next.entries.find(row => row.id === id); if (!e) fail('流水不存在');
    const before = clone(next.entries.filter(row=>row.code===e.code && ((row.batchId===e.batchId && row.token===e.token) || (row.type==='reversal' && row.originalId===e.id))));
    if (e.type === 'reversal' && values.amount !== e.amount) fail('冲正金额由原流水决定，请编辑原流水');
    e.amount = values.amount; e.note = String(values.note || '');
    next.entries.filter(row => row.code === e.code && row.batchId === e.batchId && row.token === e.token).forEach(row => { row.date = values.date; });
    if (e.type === 'debit') { e.product = String(values.product ?? e.product).trim(); e.package = String(values.package ?? e.package).trim(); if(values.billingCycle !== undefined) e.billingCycle=values.billingCycle; if(values.serviceAccount !== undefined) e.serviceAccount=String(values.serviceAccount).trim(); }
    next.historyChanges.push({ id:C.uid(), at:now(), code:e.code, before, action:'编辑流水' });
    log(next,e.code,'编辑流水',{id:e.id}); return rebuild(next,e.code);
  }
  function deletion(db, id) {
    const e = db.entries.find(row => row.id === id); if (!e) fail('流水不存在');
    // Legacy multi-item orders stay one operation, including dependent refunds and reversals.
    const ids = new Set(C.receiptEntries(db,e.code,id).map(row => row.id));
    let changed = true;
    while (changed) { changed=false; for (const row of db.entries) if (ids.has(row.originalId) && !ids.has(row.id)) { ids.add(row.id); changed=true; } }
    return db.entries.filter(row => ids.has(row.id));
  }
  function remove(db, id) {
    const next=prepare(db), rows=deletion(next,id), code=rows[0].code, ids=new Set(rows.map(e=>e.id));
    next.recycleBin.push({ id:C.uid(), code, deletedAt:now(), entries:clone(rows) });
    next.entries=next.entries.filter(e=>!ids.has(e.id)); log(next,code,'移入回收站',{ids:[...ids]});
    return rebuild(next,code);
  }
  function restore(db, binId) {
    const next=prepare(db), bin=next.recycleBin.find(b=>b.id===binId); if(!bin) fail('回收记录不存在或已恢复');
    const map=new Map([...next.entries,...bin.entries].map(e=>[e.id,e]));
    next.entries=next.entryOrder.filter(id=>map.has(id)).map(id=>map.get(id));
    next.recycleBin=next.recycleBin.filter(b=>b.id!==binId); log(next,bin.code,'恢复流水',{binId});
    return rebuild(next,bin.code);
  }
  function purge(db, binId) {
    const next=prepare(db), bin=next.recycleBin.find(b=>b.id===binId); if(!bin) fail('回收记录不存在');
    const ids=new Set(bin.entries.map(e=>e.id));
    if(next.recycleBin.some(b=>b.id!==binId && b.entries.some(e=>ids.has(e.originalId)))) fail('其他回收记录依赖该订单，请先恢复或删除关联回收记录');
    next.recycleBin=next.recycleBin.filter(b=>b.id!==binId); next.entryOrder=next.entryOrder.filter(id=>!ids.has(id));
    next.historyChanges=next.historyChanges.map(change=>({...change,before:change.before.filter(e=>!ids.has(e.id))}));
    log(next,bin.code,'永久删除回收流水',{ids:[...ids]}); return validate(next);
  }
  function mergeOrder(a,b) {
    const all=[...new Set([...a,...b])], edges=new Map(all.map(id=>[id,new Set()])), degree=new Map(all.map(id=>[id,0]));
    for(const rows of [a,b]) for(let i=1;i<rows.length;i++) if(!edges.get(rows[i-1]).has(rows[i])) { edges.get(rows[i-1]).add(rows[i]); degree.set(rows[i],degree.get(rows[i])+1); }
    const result=[], available=all.filter(id=>degree.get(id)===0);
    while(available.length) { const id=available.shift(); result.push(id); for(const other of edges.get(id)) { degree.set(other,degree.get(other)-1); if(degree.get(other)===0) available.push(other); } }
    if(result.length!==all.length) fail('备份历史流水顺序冲突'); return result;
  }
  function merge(db, imported) {
    validate(db); validate(imported);
    const oldTrash=new Set((db.recycleBin||[]).flatMap(b=>b.entries.map(e=>e.id))), newTrash=new Set((imported.recycleBin||[]).flatMap(b=>b.entries.map(e=>e.id)));
    if(imported.entries.some(e=>oldTrash.has(e.id)) || db.entries.some(e=>newTrash.has(e.id))) fail('备份有效流水与回收站状态冲突，请在回收站明确恢复，不自动复活记录');
    const next=C.merge(db,imported);
    if(!['recycleBin','entryOrder','historyChanges'].some(k=>db[k]!==undefined || imported[k]!==undefined)) return next;
    for(const key of ['recycleBin','historyChanges']) {
      next[key]=clone(db[key]||[]);
      for(const row of imported[key]||[]) { const old=next[key].find(x=>x.id===row.id); if(old && JSON.stringify(old)!==JSON.stringify(row)) fail('备份修改记录或回收站冲突'); if(!old) next[key].push(clone(row)); }
    }
    next.entryOrder=mergeOrder(order(db),order(imported)); const rank=new Map(next.entryOrder.map((id,i)=>[id,i]));
    next.entries.sort((a,b)=>rank.get(a.id)-rank.get(b.id)); return validate(next);
  }
  root.ReserveHistory = { validate, setCRM, edit, deletion, remove, restore, purge, merge, rebuild };
  if(typeof module!=='undefined' && module.exports) module.exports=root.ReserveHistory;
})(globalThis);
