/* Pure helpers for the isolated test ledger only. Never accesses browser storage. */
(function (root) {
  'use strict';
  const C = root.ReserveCore, clone = value => JSON.parse(JSON.stringify(value));
  function rebuild(db) {
    const next = clone(db), replay = { ...next, entries: [] };
    for (const e of next.entries) {
      if (e.type === 'reversal') {
        const original = replay.entries.find(row => row.id === e.originalId);
        if (!original) throw new Error('关联测试流水缺失');
        e.amount = original.amount; e.delta = -C.delta(original);
      }
      e.before = C.summary(replay, e.code).balance; e.after = e.before + C.delta(e); replay.entries.push(e);
    }
    next.customers.forEach(c => { c.updatedAt = new Date().toISOString(); });
    return C.validate(next);
  }
  function edit(db, id, values) {
    const next = clone(db), e = next.entries.find(row => row.id === id);
    if (!e) throw new Error('测试流水不存在');
    if (e.type === 'reversal') throw new Error('请编辑原测试流水，系统会重算关联调整');
    if(e.type==='debit') { for(const key of ['product','package','billingCycle','serviceAccount']) if(values[key]!==undefined) e[key]=String(values[key]).trim(); }
    e.amount = values.amount; e.note = String(values.note || '');
    // A multi-item purchase remains one operation with one business date.
    next.entries.filter(row => row.code === e.code && row.batchId === e.batchId && row.token === e.token).forEach(row => { row.date = values.date; });
    next.logs.push({ id: C.uid(), at: new Date().toISOString(), action: '测试流水编辑', code: e.code, detail: JSON.stringify({ before: db.entries.find(row => row.id === id), after: e }) });
    return rebuild(next);
  }
  function remove(db, id) {
    const entry = db.entries.find(e => e.id === id); if (!entry) throw new Error('测试流水不存在');
    const ids = new Set(C.receiptEntries(db, entry.code, id).map(e => e.id));
    let changed = true;
    while (changed) { changed = false; for (const e of db.entries) if (ids.has(e.originalId) && !ids.has(e.id)) { ids.add(e.id); changed = true; } }
    const next = clone(db); next.entries = next.entries.filter(e => !ids.has(e.id));
    next.logs.push({ id: C.uid(), at: new Date().toISOString(), action: '测试流水删除', code: entry.code, detail: JSON.stringify({ removedIds: [...ids] }) });
    return rebuild(next);
  }
  function removeCustomer(db, code) {
    const next = clone(db); next.customers = next.customers.filter(c => c.code !== code);
    next.entries = next.entries.filter(e => e.code !== code); next.logs = next.logs.filter(e => e.code !== code);
    return C.validate(next);
  }
  root.ReserveTestData = { rebuild, edit, remove, removeCustomer };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ReserveTestData;
})(globalThis);
