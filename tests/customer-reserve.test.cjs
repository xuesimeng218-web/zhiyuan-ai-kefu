// Synthetic data only. No live browser profiles, customer records or network access.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const crypto = require('node:crypto').webcrypto;
globalThis.crypto ??= crypto;
const C = require('../js/reserve-core.js');
const R = require('../js/reserve-receipt.js');
const T = require('../js/reserve-test-data.js');
const H = require('../js/reserve-history.js');
const stamp = '2026-11-25';
const clone = v => JSON.parse(JSON.stringify(v));
const accountStorage = values => Object.fromEntries([...values].filter(([key]) => !['zy_kb_customer_reserve_recent_v1','zy_kb_customer_reserve_test_recent_v1'].includes(key)));
function customer(code = 'C000001', db = C.empty()) { return C.customer(db, { code, name: '虚拟验收客户', fundingNote:'已有套餐内扣除' }); }
function op(db, type, props = {}, code = 'C000001') { return C.post(db, { type, code, crmStatus:'not_required', date: stamp, token: crypto.randomUUID(), ...(type === 'withdrawal' ? { channel: '虚拟退款渠道' } : {}), ...props }); }
function debit(amount = 50000, product = 'Claude') { return { amount, product, package: '虚拟套餐', period: '30 天', quantity: 1 }; }
function example() {
  let db = customer(); db = op(db, 'deposit', { amount: 1800000 });
  db = op(db, 'debit', { items: [debit()] });
  const order = db.entries.at(-1);
  db = op(db, 'refund', { originalId: order.id, amount: 25000, reason: '账号触发风控' });
  return { db, order };
}
test('four requested acceptance balances and exact effective statistics', () => {
  let { db } = example();
  assert.equal(db.entries[1].after, 1750000);
  assert.equal(C.summary(db, 'C000001').balance, 1775000);
  assert.equal(C.summary(db, 'C000001').net, 25000);
  db = op(db, 'debit', { items: [debit(24900)] });
  assert.equal(C.summary(db, 'C000001').balance, 1750100);
  db = op(db, 'deposit', { amount: 100000 });
  assert.equal(db.entries.at(-1).initial, false);
  assert.equal(C.summary(db, 'C000001').balance, 1850100);
  db = op(db, 'withdrawal', { amount: 50000, channel: '微信' });
  assert.equal(C.summary(db, 'C000001').balance, 1800100);
  assert.equal(db.logs.length, 7);
});
test('precision, non-positive/unsafe amounts, duplicate customers, dates and status validation', () => {
  assert.equal(C.cents('0.29'), 29); assert.equal(C.cents('249'), 24900);
  for (const input of ['0', '-1', '1.001', '1e3', 'abc', '1,000', '1000000001', 'Infinity']) assert.throws(() => C.cents(input));
  const db = customer(); assert.throws(() => customer('C000001', db), /已存在/);
  assert.throws(() => customer('invalid'), /档案/);
  assert.throws(() => op(db, 'deposit', { amount: 1, date: '2026-02-30' }));
  const paused = C.customer(db, { code: 'C000001', edit: true, status: 'paused' });
  assert.throws(() => op(paused, 'deposit', { amount: 1 }), /暂停/);
});
test('multi-item deduction is atomic; insufficient balance leaves original document unchanged', () => {
  const db = op(customer(), 'deposit', { amount: 100000 }), original = JSON.stringify(db);
  const next = op(db, 'debit', { items: [debit(20000), debit(24900, 'ChatGPT')] });
  assert.equal(C.summary(next, 'C000001').balance, 55100);
  assert.equal(next.entries[1].batchId, next.entries[2].batchId);
  assert.equal(next.entries[1].token, next.entries[2].token);
  assert.equal(next.entries[1].after, next.entries[2].before);
  assert.throws(() => op(db, 'debit', { items: [debit(50000), debit(50001)] }), /余额/);
  assert.equal(JSON.stringify(db), original);
  assert.throws(() => op(db, 'withdrawal', { amount: 100001 }), /余额/);
  assert.throws(() => op(db, 'withdrawal', { amount: 1, channel: '' }), /渠道/);
});
test('multiple partial refunds, full refund and over-refund / foreign-order / duplicate-operation rejection', () => {
  let { db, order } = example();
  db = op(db, 'refund', { originalId: order.id, amount: 10000, reason: '套餐异常' });
  assert.equal(C.refunded(db, order.id), 35000);
  assert.throws(() => op(db, 'refund', { originalId: order.id, amount: 15001, reason: '套餐异常' }), /超过/);
  db = op(db, 'refund', { originalId: order.id, amount: 15000, reason: '套餐异常' });
  assert.equal(C.refunded(db, order.id), order.amount);
  db = customer('C000002', db);
  assert.throws(() => op(db, 'refund', { originalId: order.id, amount: 1, reason: '套餐异常' }, 'C000002'), /本客户/);
  assert.equal(C.summary(db, 'C000002').balance, 0);
  assert.throws(() => op(db, 'refund', { originalId: db.entries[0].id, amount: 1, reason: '套餐异常' }), /关联/);
  const deposit = { crmStatus:'not_required',type: 'deposit', code: 'C000001', amount: 1, date: stamp, token: 'synthetic-same-operation' };
  db = C.post(db, deposit); assert.throws(() => C.post(db, deposit), /重复/);
});
test('reversals retain audit trail, reject double reversal, require refund reversal before debit reversal', () => {
  let { db, order } = example(); const before = clone(db.entries);
  assert.throws(() => op(db, 'reversal', { originalId: order.id, reason: '录错' }), /先冲正/);
  const refund = db.entries.at(-1);
  db = op(db, 'reversal', { originalId: refund.id, reason: '录错' });
  assert.equal(C.refunded(db, order.id), 0); assert.equal(C.summary(db, 'C000001').balance, 1750000);
  assert.deepEqual(db.entries.slice(0, before.length), before);
  assert.throws(() => op(db, 'reversal', { originalId: refund.id, reason: '重复' }), /重复/);
  db = op(db, 'reversal', { originalId: order.id, reason: '录错' });
  assert.equal(C.summary(db, 'C000001').balance, 1800000); assert.equal(C.summary(db, 'C000001').debit, 0);
  assert.throws(() => op(db, 'refund', { originalId: order.id, amount: 1, reason: '无效订单' }), /有效/);
  assert.throws(() => op(db, 'reversal', { originalId: db.entries.at(-1).id, reason: '反冲正' }), /冲正/);
  db = op(db, 'withdrawal', { amount: 1800000 });
  assert.throws(() => op(db, 'reversal', { originalId: db.entries[0].id, reason: '原预存录错' }), /余额/);
});
test('refund calculators use exact cent rounding and explicit valid service days', () => {
  assert.equal(C.refundAmount(50000, 'half'), 25000);
  assert.equal(C.refundAmount(50001, 'half'), 25001);
  assert.equal(C.refundAmount(50000, 'remaining', 30, 10), 16667);
  assert.equal(C.refundAmount(50000, 'remaining', 30, 30), 0);
  assert.equal(C.refundAmount(100000000000, 'remaining', 36500, 1), 49998630137);
  for (const [total, used] of [[0, 0], [30, 31], [30, -1], [30.5, 1], [30, 0.1]]) assert.throws(() => C.refundAmount(50000, 'remaining', total, used));
});
test('backup roundtrip, duplicate restore idempotency, conflict and corrupted-data rejection', () => {
  const { db } = example();
  const restored = C.merge(C.empty(), clone(db));
  assert.deepEqual(restored, db); assert.deepEqual(C.merge(restored, clone(db)), db);
  const corruptions = [d => d.entries.push(d.entries[0]), d => { d.entries[1].after++; }, d => { d.entries[2].originalId = 'missing'; }, d => { d.customers = []; }, d => { d.entries[0].amount = 1.1; }, d => { d.entries[2].amount = 999999; }, d => { d.logs[0].at = 'invalid'; }];
  for (const corrupt of corruptions) { const bad = clone(db); corrupt(bad); assert.throws(() => C.merge(C.empty(), bad)); }
  const modified = clone(db); modified.entries[1].note = 'conflicting note';
  assert.throws(() => C.merge(db, modified), /冲突/);
  assert.deepEqual(C.validate(clone(db)), db);
});
test('customer receipts require a real entry, show only that operation and keep current balance isolated', () => {
  let { db } = example(); db = customer('C000002', db);
  const receipt = C.receipt(db, 'C000001', db.entries[2].id);
  assert.match(receipt, /本次退款金额：250.00/); assert.match(receipt, /当前可用余额：17,750.00/);
  assert.doesNotMatch(receipt, /\*\*|<[^>]+>|\||累计|预存记录|实际消费|18,000.00/);
  assert.throws(() => C.receipt(db, 'C000002', db.entries[2].id), /该客户/);
  assert.doesNotMatch(C.receipt(db, 'C000002', 'balance'), /18,000|Claude|250.00/);
  assert.match(C.receipt(db, 'C000001', db.entries[1].id), /扣款后余额：17,500.00/);
  assert.match(C.receipt(db, 'C000001', 'balance'), /当前可用余额：17,750.00/);
  for (const missing of [undefined, '', 'full', 'debit', 'refund', 'missing-id']) assert.throws(() => C.receipt(db, 'C000001', missing), /真实资金流水/);
});
function ui(seed = {}, reserveCore = C) {
  const values = new Map(Object.entries(seed)), handlers = {}, host = { innerHTML: '' };
  let fail = false, lockChain = Promise.resolve(), exported, clipboard, dialog, downloaded;
  const buttons = { disabled: false }, receipt = { value: '' }, copyStatus = { textContent: '' };
  const document = {
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
    querySelector: s => s === '#main' ? host : s === '.app.reserve-mode' ? {} : s === '#reserveDialog' ? dialog : s === '[data-reserve-receipt]' ? receipt : s === '[data-reserve-copy-status]' ? copyStatus : null,
    createElement: tag => tag === 'dialog' ? { innerHTML:'', showModal(){}, remove(){ dialog=undefined; }, querySelector(selector){ return selector==='form'?{values:{},elements:{originalId:{value:JSON.parse(values.get('zy_kb_customer_reserve_v1')||'{"entries":[]}').entries.find(e=>e.type==='debit')?.id}}}:selector==='[data-reserve-confirm]'?{}:selector==='button[type="submit"]'?buttons:null; } } : ({ click() {} }),
    body: { appendChild(el) { dialog=el; } },
  };
  const context = vm.createContext({ ReserveCore: reserveCore, ReserveReceipt: R, ReserveTestData: T, ReserveHistory: H, console, Date, Map, Set, JSON, Math, Number, String, Object, Promise, Blob, structuredClone, URL: { createObjectURL: value => { downloaded = value; return 'blob:test'; }, revokeObjectURL() {} },
    localStorage: { getItem: k => values.get(k) ?? null, setItem: (k, v) => { if (fail) throw new Error('synthetic storage quota'); values.set(k, v); }, removeItem: k => values.delete(k) },
    navigator: { locks: { request: (name, fn) => { const result = lockChain.then(fn); lockChain = result.catch(() => {}); return result; } }, clipboard: { writeText: async value => { clipboard = value; } } },
    document, window: { addEventListener() {} }, alert() {}, confirm: () => true, toast() {}, setTimeout: () => {}, FormData: class { constructor(form) { this.values = form.values || {}; } *[Symbol.iterator]() { yield* Object.entries(this.values); } get(k) { return this.values[k] || ''; } },
    XLSX: { utils: { book_new: () => ({}), json_to_sheet: x => x, book_append_sheet: (wb, rows, name) => { wb[name] = rows; } }, writeFile: (wb, name) => { exported = { wb, name }; } },
  });
  const source = fs.readFileSync(require.resolve('../js/reserve.js'), 'utf8');
  const expose = 'globalThis.reserveTest = { matches, filtered, render, status, workbook, receiptText, action, accountState, entryDetails, originalOrder, saveOperation, chooseReceipt, read, commitActive, switchMode, checkReceipt, loadRecent, recentKey, rememberCustomer, removeRecent, singleDebitFields, syncSingleProduct, syncSinglePrice, syncPreview, editHistory, operation, sizeReceipt, receiptDialog, customerDialog, confirmTransfer, collect, setSelected: code => {selected=code;}, setQuery: value => {query=value;}, setFilters: value => {filters=value;}, setSort: value => {sort=value;}, setDialog: value => {} };';
  vm.runInContext(source.replace('  globalThis.CustomerReserve =', expose + '\n  globalThis.CustomerReserve ='), context);
  return { api: context.CustomerReserve, context, test: context.reserveTest, values, host, exported: () => exported, download: async () => JSON.parse(await downloaded.text()), fail: v => { fail = v; }, clipboard: () => clipboard, receipt, handlers, setDialog: v => { dialog = v; }, buttons, copyStatus, getDialog: () => dialog };
}
test('atomic local storage, reload, unavailable storage/locks, and expected-snapshot concurrency protection', async () => {
  const a = ui({ knowledge: 'keep', zy_kb_ledger_entries_v1: 'original' });
  await a.api.commit(db => customer('C000001', db));
  const first = a.values.get(a.api.KEY);
  await a.api.commit(db => op(db, 'deposit', { amount: 1800000 }), first);
  assert.equal(C.summary(ui(Object.fromEntries(a.values)).api.read(), 'C000001').balance, 1800000);
  await assert.rejects(a.api.commit(db => op(db, 'withdrawal', { amount: 100 }), first), /其他窗口/);
  const before = a.values.get(a.api.KEY); a.fail(true);
  await assert.rejects(a.api.commit(db => op(db, 'deposit', { amount: 1 })), /quota/);
  assert.equal(a.values.get(a.api.KEY), before); a.fail(false);
  a.context.navigator.locks = undefined;
  await assert.rejects(a.api.commit(db => op(db, 'deposit', { amount: 1 })), /Web Locks/);
  assert.equal(a.values.get('knowledge'), 'keep'); assert.equal(a.values.get('zy_kb_ledger_entries_v1'), 'original');
  assert.throws(() => ui({ [a.api.KEY]: '{invalid' }).api.read());
});
test('rapid concurrent submission is rejected; combined-import callback failure restores exact reserve bytes', async () => {
  const a = ui(); await a.api.commit(() => customer());
  const first = a.api.commit(db => op(db, 'deposit', { amount: 1000 }));
  await assert.rejects(a.api.commit(db => op(db, 'deposit', { amount: 1000 })), /正在保存/);
  await first; assert.equal(C.summary(a.api.read(), 'C000001').balance, 1000);
  const before = a.values.get(a.api.KEY);
  await assert.rejects(a.api.commit(db => op(db, 'deposit', { amount: 1000 }), undefined, () => { throw new Error('synthetic knowledge write failed'); }), /knowledge/);
  assert.equal(a.values.get(a.api.KEY), before);
});
test('precise/fuzzy search reuses registered codes; filtered history and customer exports stay isolated', async () => {
  let { db } = example(); db = customer('C000002', db); db = op(db, 'deposit', { amount: 5000 }, 'C000002');
  const a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db), zy_kb_customer_codes_v1: JSON.stringify({ version: 1, records: [{ code: 'C000003', createdAt: '2026-11-25T00:00:00Z' }] }) });
  a.test.setQuery('C000001'); assert.equal(a.test.matches(db).length, 1);
  a.test.setQuery('C00000'); assert.equal(a.test.matches(db).length, 3);
  a.test.setQuery('C999999'); assert.equal(a.test.matches(db).length, 0);
  a.test.setQuery(''); a.test.setSort('balance'); assert.equal(a.test.matches(db)[0].code, 'C000001');
  a.test.setSelected('C000001'); a.test.setFilters({ product: 'Claude', package: '虚拟', type: 'refund', from: stamp, to: stamp }); assert.equal(a.test.filtered(db).length, 1);
  a.test.setSelected('C000002'); assert.equal(a.test.filtered(db).length, 0);
  a.test.setFilters({}); a.test.render(); assert.match(a.host.innerHTML, /C000002/); assert.doesNotMatch(a.host.innerHTML, /<td>.*Claude/);
  a.test.workbook('customer'); assert.equal(a.exported().wb['资金流水'].length, 1); assert.equal(a.exported().wb['资金流水'][0].客户编码, 'C000002');
  a.test.workbook('all'); assert.equal(a.exported().wb['资金流水'].length, 4);
  a.test.workbook('balances'); assert.equal(a.exported().wb['账户汇总'].length, 2);
  await a.test.action('entry-receipt', db.entries.find(e => e.code === 'C000002').id);
  await a.test.action('receipt', 'balance'); a.receipt.value = a.test.receiptText(db); await a.test.action('copy');
  assert.doesNotMatch(a.clipboard(), /客户编码|C000002/); assert.match(a.clipboard(), /50.00/);
});
test('real bundled SheetJS writes and reloads valid XLSX with numeric balances and formula-safe text cells', () => {
  const xlsxContext = vm.createContext({ console, setTimeout, Uint8Array, ArrayBuffer, TextDecoder, TextEncoder });
  vm.runInContext(fs.readFileSync(require.resolve('../vendor/ledger-import/xlsx-0.20.3.min.js'), 'utf8'), xlsxContext);
  const X = xlsxContext.XLSX, wb = X.utils.book_new();
  const rows = [{ 客户编码: 'C000001', 备注: '=1+1', 当前余额: 18001 }];
  X.utils.book_append_sheet(wb, X.utils.json_to_sheet(rows), '账户汇总');
  const bytes = X.write(wb, { type: 'array', bookType: 'xlsx' }), loaded = X.read(bytes, { type: 'array' });
  const sheet = loaded.Sheets['账户汇总']; assert.equal(sheet.B2.t, 's'); assert.equal(sheet.B2.f, undefined); assert.equal(sheet.C2.v, 18001);
});
function integrated(reserveSeed, importDocument, failKnowledge = false) {
  const a = ui(reserveSeed ? { zy_kb_customer_reserve_v1: JSON.stringify(reserveSeed) } : {});
  const oldGroups = [{ title: '虚拟知识库', items: [{ title: '虚拟文章', paragraphs: ['保留正文'] }] }];
  let result, pending = Promise.resolve();
  const storage = { getItem: k => a.values.get(k) ?? null, setItem: (k, v) => a.values.set(k, v), removeItem: k => a.values.delete(k) };
  const context = vm.createContext({ ...a.context, groups: clone(oldGroups), favs: ['synthetic-fav'], recent: ['synthetic-recent'], needsDataVersionWrite: true,
    KEY: 'knowledge', FKEY: 'favs', RKEY: 'recent', DATA_VERSION_KEY: 'version', PRICE_GALLERY_BACKUP_TYPE: 'gallery', CustomerReserve: a.api,
    structuredClone, localStorage: storage, confirm: () => true, alert: () => {}, showHome() {}, toast() {}, renderNav() {}, hydrateGroups() {}, applyArticleCategoryOverrides() {},
    mergeOriginalData: x => clone(x), getArticleImages: () => [], download: (name, data) => { result = JSON.parse(data); },
    document: { createElement: () => ({ type: '', files: [{ data: JSON.stringify(importDocument) }], click() { this.onchange?.(); } }) },
    FileReader: class { readAsText(file) { this.result = file.data; pending = this.onload(); } },
  });
  context.save = () => { storage.setItem('knowledge', JSON.stringify(context.groups)); if (failKnowledge) throw new Error('synthetic import failure'); storage.setItem('favs', JSON.stringify(context.favs)); storage.setItem('recent', JSON.stringify(context.recent)); storage.setItem('version', 'new'); };
  for (const key of ['knowledge', 'favs', 'recent', 'version']) storage.setItem(key, 'old-' + key);
  const src = fs.readFileSync(require.resolve('../js/script.js'), 'utf8');
  vm.runInContext(src.slice(src.indexOf('      function exportData()'), src.indexOf('      function closeClearLocalDataDialog()')) + src.slice(src.indexOf('      function importData()'), src.indexOf('      $("#q").addEventListener("input"')), context);
  return { ...a, context, oldGroups, excelExported: a.exported, exported: () => result, import: async () => { context.importData(); await pending; } };
}
test('main knowledge export keeps legacy arrays when empty and includes reserve only in compatible combined format', () => {
  const old = integrated(); old.context.exportData(); assert.ok(Array.isArray(old.exported())); assert.equal(old.exported()[0].items[0].paragraphs[0], '保留正文');
  const { db } = example(), combined = integrated(db); combined.context.exportData();
  assert.equal(combined.exported().backupType, 'zy-kb-with-reserve-backup');
  assert.deepEqual(combined.exported().reserve, db); assert.deepEqual(combined.exported().groups, combined.oldGroups);
});
test('main import supports old files, validates combined backups before writes, and rolls back failed combined writes', async () => {
  const newGroups = [{ title: '虚拟导入分类', items: [] }], { db } = example();
  const legacy = integrated(undefined, newGroups); await legacy.import(); assert.deepEqual(clone(legacy.context.groups), newGroups); assert.equal(legacy.values.has(legacy.api.KEY), false);
  const combined = { backupType: 'zy-kb-with-reserve-backup', groups: newGroups, reserve: db };
  const restored = integrated(undefined, combined); await restored.import(); assert.deepEqual(clone(restored.api.read()), db); assert.deepEqual(clone(restored.context.groups), newGroups);
  const bad = clone(combined); bad.reserve.entries[0].after++;
  const invalid = integrated(undefined, bad), invalidBefore = Object.fromEntries(invalid.values); await invalid.import(); assert.deepEqual(Object.fromEntries(invalid.values), invalidBefore);
  const failed = integrated(undefined, combined, true), before = Object.fromEntries(failed.values); await failed.import(); assert.deepEqual(Object.fromEntries(failed.values), before); assert.deepEqual(clone(failed.context.groups), failed.oldGroups);
});

async function searchUI(a, query) {
  const form = { dataset: { reserveForm: 'search' }, values: { query } };
  await a.handlers.submit[0]({ target: { closest: () => form }, preventDefault() {} });
}
test('UI v2: initial screen prioritizes search without customer-button wall or storage writes', () => {
  const { db } = example(), a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db) }), before = Object.fromEntries(a.values);
  a.test.render(); assert.match(a.host.innerHTML, /输入完整或部分编码/);
  assert.doesNotMatch(a.host.innerHTML, /data-reserve-action="select"/);
  assert.doesNotMatch(a.host.innerHTML, /reserve-results-head/);
  assert.deepEqual(accountStorage(a.values), before);
});
test('UI v2: fuzzy results show balance/status, selection collapses results, switching resets customer context', async () => {
  let { db } = example(); db = customer('C000002', db); db = op(db, 'deposit', { amount: 1234 }, 'C000002');
  const a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db) }), before = Object.fromEntries(a.values);
  await searchUI(a, 'c00000'); assert.match(a.host.innerHTML, /找到 2 位客户/);
  assert.match(a.host.innerHTML, /17,750.00/); assert.match(a.host.innerHTML, /12.34/); assert.match(a.host.innerHTML, /正常账户/);
  await a.test.action('select', 'C000001'); assert.doesNotMatch(a.host.innerHTML, /data-reserve-action="select"/); assert.match(a.host.innerHTML, /切换客户/);
  a.test.setFilters({ type: 'refund' }); await a.test.action('switch'); assert.match(a.host.innerHTML, /切换客户/);
  await a.test.action('cancel-switch'); assert.match(a.host.innerHTML, /data-reserve-form="search"/);
  await a.test.action('switch'); await searchUI(a, 'c000002');
  assert.equal(a.test.filtered(db).length, 1); assert.match(a.host.innerHTML, /<strong>C000002/);
  assert.doesNotMatch(a.host.innerHTML, /Claude|17,750.00|data-reserve-action="select"/);
  assert.match(a.test.receiptText(db), /请选择一笔资金操作/);
  assert.deepEqual(accountStorage(a.values), before);
});
test('UI v2: CRM customer without reserve opens an explicit unestablished account card', async () => {
  const a = ui({ zy_kb_customer_codes_v1: JSON.stringify({ version: 1, records: [{ code: 'C000003', createdAt: '2026-11-25T00:00:00Z' }] }) });
  await searchUI(a, 'C000003'); assert.match(a.host.innerHTML, /未建立账户/);
  assert.match(a.host.innerHTML, /data-reserve-action="establish" data-value="C000003"/);
  assert.doesNotMatch(a.host.innerHTML, /data-reserve-action="debit"|reserveDialog/);
  assert.equal(a.values.has(a.api.KEY), false);
  await a.test.action('switch'); await searchUI(a, 'C999999'); assert.match(a.host.innerHTML, /未找到该客户/);
});
test('UI v2: derived settled state retains history, allows deposits and preserves stored active/paused rules', () => {
  let { db } = example(); db = op(db, 'withdrawal', { amount: 1775000 });
  const a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db) }), snapshot = JSON.stringify(db);
  assert.equal(a.test.accountState(db, 'C000001').label, '已结清');
  assert.equal(a.test.accountState(db, 'C000002').label, '未建立账户');
  a.test.setSelected('C000001'); a.test.render(); assert.match(a.host.innerHTML, /历史记录完整保留，可继续追加预存/);
  for (const action of ['deposit', 'debit', 'refund', 'withdrawal']) assert.match(a.host.innerHTML, new RegExp(`data-reserve-action="${action}"`));
  assert.doesNotMatch(a.host.innerHTML, /data-reserve-action="delete-(?:customer|test-customer)"/);
  const next = op(db, 'deposit', { amount: 10000 }); assert.equal(a.test.accountState(next, 'C000001').label, '正常账户'); assert.equal(next.entries.length, db.entries.length + 1);
  assert.equal(JSON.stringify(db), snapshot); assert.equal(db.customers[0].status, 'active');
  const paused = C.customer(db, { code: 'C000001', edit: true, status: 'paused' });
  assert.throws(() => op(paused, 'deposit', { amount: 10000 }), /暂停/);
});
test('UI v2: inline history traces original orders, shows audit details honestly and escapes text', async () => {
  let { db, order } = example(); const refund = db.entries.at(-1);
  db = op(db, 'reversal', { originalId: refund.id, reason: '虚拟错账', note: '<script>unsafe</script>' });
  const a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db) });
  assert.equal(a.test.originalOrder(db, refund).id, order.id);
  assert.equal(a.test.originalOrder(db, db.entries.at(-1)).id, order.id);
  const detail = a.test.entryDetails(db, refund);
  assert.match(detail, new RegExp(order.id)); assert.match(detail, /原始扣款金额<\/dt><dd>500.00 元/);
  assert.match(detail, /服务周期<\/dt><dd>30 天/); assert.match(detail, /未记录（现有本地数据未采集操作人员）/);
  assert.match(detail, /账号触发风控/); assert.match(detail, /查看原始消费订单/);
  assert.match(a.test.entryDetails(db, db.entries.at(-1)), /&lt;script&gt;unsafe&lt;\/script&gt;/);
  await a.test.action('select', 'C000001'); assert.match(a.host.innerHTML, /<details class="reserve-entry"/);
  assert.ok(a.host.innerHTML.indexOf(`data-reserve-entry="${db.entries.at(-1).id}"`) < a.host.innerHTML.indexOf(`data-reserve-entry="${order.id}"`));
  a.test.setFilters({ type: 'refund', from: stamp, to: stamp, product: 'Claude' }); assert.equal(a.test.filtered(db).length, 1);
  await assert.rejects(a.test.action('detail', 'foreign-or-missing-order'), /流水不存在/);
});
test('UI v2: collapsed maintenance retains all six actions and reload reads unchanged records', async () => {
  const { db } = example(), a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db) });
  await a.test.action('select', 'C000001');
  assert.match(a.host.innerHTML, /reserve-maintenance-launcher/); await a.test.action('maintenance');
  for (const name of ['excel-customer', 'excel-balances', 'excel-all', 'backup', 'restore', 'catalog']) assert.match(a.getDialog().innerHTML, new RegExp(`data-reserve-action="${name}"`));
  const reloaded = ui(Object.fromEntries(a.values)); reloaded.api.open();
  assert.deepEqual(clone(reloaded.api.read()), db);
  await searchUI(reloaded, 'C000001'); assert.match(reloaded.host.innerHTML, /17,750.00/); assert.match(reloaded.host.innerHTML, /data-reserve-entry=/);
});

function record(db, type, values, code = 'C000001') {
  const operation = { type, code, crmStatus:'not_required', date: stamp, token: crypto.randomUUID(), ...values };
  const next = C.post(db, operation), entries = next.entries.filter(e => e.code === code && e.token === operation.token);
  return { db: next, entries, receipt: C.receipt(next, code, entries[0].id) };
}
function consecutiveDebits() {
  const deposit = record(customer(), 'deposit', { amount: 1800000 });
  const first = record(deposit.db, 'debit', { items: [debit(29900, 'ChatGPT')] });
  const second = record(first.db, 'debit', { items: [debit(24900, 'Claude')] });
  return { deposit, first, second };
}
test('operation receipt: initial deposit has real ID/date/amount/current balance without history', () => {
  const saved = record(customer(), 'deposit', { amount: 1800000 });
  assert.match(saved.receipt, /客户编码：C000001/); assert.match(saved.receipt, /初始预存回执/);
  assert.match(saved.receipt, /预存日期：2026-11-25/); assert.match(saved.receipt, /操作时间：/);
  assert.match(saved.receipt, /预存金额：18,000.00 元/); assert.match(saved.receipt, /当前可用余额：18,000.00 元/);
  assert.ok(saved.receipt.includes(saved.entries[0].id));
  assert.doesNotMatch(saved.receipt, /累计|扣款|退款|消费记录|前余额|后余额|\*\*|<[^>]+>|\|/);
  const snapshot = JSON.stringify(saved.db); C.receipt(saved.db, 'C000001', saved.entries[0].id); assert.equal(JSON.stringify(saved.db), snapshot);
});
test('operation receipt: second debit shows only 249 and correctly uses 17701 before / 17452 after', () => {
  const { deposit, first, second } = consecutiveDebits();
  assert.match(first.receipt, /本次扣款金额：299.00 元/); assert.match(first.receipt, /扣款后余额：17,701.00 元/);
  assert.match(second.receipt, /产品名称：Claude/); assert.match(second.receipt, /套餐名称：虚拟套餐/);
  assert.match(second.receipt, /本次扣款金额：249.00 元/); assert.match(second.receipt, /扣款前余额：17,701.00 元/);
  assert.match(second.receipt, /扣款后余额：17,452.00 元/); assert.match(second.receipt, /当前可用余额：17,452.00 元/);
  assert.ok(second.receipt.includes(second.entries[0].id));
  assert.doesNotMatch(second.receipt, /299.00|ChatGPT|累计|预存|历史流水/);
  assert.ok(!second.receipt.includes(first.entries[0].id)); assert.ok(!second.receipt.includes(deposit.entries[0].id));
  assert.equal(second.db.entries.length, 3); assert.equal(C.summary(second.db, 'C000001').balance, 1745200);
  const olderReceipt = C.receipt(second.db, 'C000001', first.entries[0].id);
  assert.match(olderReceipt, /扣款前余额：18,000.00/); assert.match(olderReceipt, /扣款后余额：17,701.00/);
  assert.match(olderReceipt, /当前可用余额：17,452.00/); assert.doesNotMatch(olderReceipt, /249.00|Claude/);
});
test('operation receipt: additional deposit includes only this top-up and its before/after balances', () => {
  const { second } = consecutiveDebits(), saved = record(second.db, 'deposit', { amount: 100000 });
  assert.match(saved.receipt, /追加预存回执/); assert.match(saved.receipt, /追加日期：2026-11-25/);
  assert.match(saved.receipt, /本次追加金额：1,000.00 元/); assert.match(saved.receipt, /追加前余额：17,452.00/);
  assert.match(saved.receipt, /追加后余额：18,452.00/); assert.match(saved.receipt, /当前可用余额：18,452.00/);
  assert.doesNotMatch(saved.receipt, /249.00|299.00|Claude|初始预存|累计/);
  assert.equal(saved.db.entries.length, 4);
});
test('operation receipt: repeated partial refunds include the linked order, never prior refunds or spending', () => {
  const { first, second } = consecutiveDebits();
  const one = record(second.db, 'refund', { originalId: first.entries[0].id, amount: 10000, reason: '账号触发风控' });
  const two = record(one.db, 'refund', { originalId: first.entries[0].id, amount: 4900, reason: '套餐异常' });
  assert.match(two.receipt, /关联套餐：ChatGPT 虚拟套餐/); assert.ok(two.receipt.includes(first.entries[0].id));
  assert.match(two.receipt, /本次退款金额：49.00 元/); assert.match(two.receipt, /退款前余额：17,552.00/);
  assert.match(two.receipt, /退款后余额：17,601.00/); assert.match(two.receipt, /当前可用余额：17,601.00/);
  assert.doesNotMatch(two.receipt, /100.00|299.00|249.00|累计|账号触发风控/);
  assert.ok(!two.receipt.includes(one.entries[0].id)); assert.ok(two.receipt.includes(two.entries[0].id));
  assert.equal(C.refunded(two.db, first.entries[0].id), 14900);
});
test('operation receipt: balance withdrawal and reversal preserve exact ledger history', () => {
  const { second } = consecutiveDebits(), saved = record(second.db, 'withdrawal', { amount: 50000, channel: '微信' });
  assert.match(saved.receipt, /余额退回回执/); assert.match(saved.receipt, /本次退回金额：500.00 元/);
  assert.match(saved.receipt, /退回前余额：17,452.00/); assert.match(saved.receipt, /退回后余额：16,952.00/);
  assert.match(saved.receipt, /当前可用余额：16,952.00/); assert.doesNotMatch(saved.receipt, /Claude|299.00|累计/);
  const snapshot = clone(saved.db.entries), corrected = record(saved.db, 'reversal', { originalId: saved.entries[0].id, reason: '虚拟测试错账' });
  assert.deepEqual(corrected.db.entries.slice(0, snapshot.length), snapshot);
  const originalReceipt = C.receipt(corrected.db, 'C000001', saved.entries[0].id);
  assert.match(originalReceipt, /已冲正/); assert.match(originalReceipt, /退回后余额：16,952.00/);
  assert.match(originalReceipt, /当前可用余额：17,452.00/);
});
test('operation receipt: multi-item debit includes this exact batch only and all corresponding real IDs', () => {
  const { second } = consecutiveDebits();
  const saved = record(second.db, 'debit', { items: [debit(2000, 'Gemini'), debit(3000, 'Grok')] });
  assert.match(saved.receipt, /产品名称：Gemini/); assert.match(saved.receipt, /产品名称：Grok/);
  assert.match(saved.receipt, /本次扣款金额：50.00 元/); assert.match(saved.receipt, /扣款前余额：17,452.00/);
  assert.match(saved.receipt, /扣款后余额：17,402.00/); assert.doesNotMatch(saved.receipt, /Claude|ChatGPT|299.00|249.00/);
  for (const e of saved.entries) assert.ok(saved.receipt.includes(e.id));
  assert.equal(C.receipt(saved.db, 'C000001', saved.entries[1].id), saved.receipt);
});
test('operation receipt UI: successful submit binds returned records by token even when another record is last', async () => {
  const db = customer('C000002', customer());
  const core = { ...C, post(current, operation) {
    const saved = C.post(current, operation);
    return C.post(saved, { crmStatus:'not_required',type: 'deposit', code: 'C000002', date: stamp, token: 'synthetic-unrelated-tail', amount: 99999 });
  } };
  const a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db) }, core);
  await a.test.action('select', 'C000001');
  const form = { dataset: { reserveForm: 'operation' }, values: { crmStatus:'not_required',fundingNote:'套餐外扣除', date: stamp, amount: '100.00', channel: '微信', note: '' }, querySelector: () => ({ disabled: false }) };
  a.setDialog({ reserveContext: { crmStatus:'not_required',type: 'deposit', code: 'C000001', token: 'synthetic-current-submit', expected: a.values.get(a.api.KEY) }, remove() {} });
  await a.handlers.submit[0]({ target: { closest: () => form }, preventDefault() {} });
  const stored = a.api.read(), own = stored.entries.find(e => e.token === 'synthetic-current-submit');
  assert.equal(stored.entries.at(-1).code, 'C000002');
  const receipt = a.test.receiptText(stored);
  await a.test.action('open-receipts');
  assert.ok(a.getDialog().innerHTML.includes(`value="${own.id}" selected`)); assert.match(receipt, /本次预存：¥100.00/);
  assert.match(receipt, /当前账户余额：¥100.00/); assert.doesNotMatch(receipt, /C000002|999.99|流水编号/);
  assert.match(a.getDialog().innerHTML, /选择资金记录/); assert.doesNotMatch(a.host.innerHTML, /复制完整备用金明细/);
});
test('operation receipt UI: no guessing on customer change, explicit historical selection and copy remain read-only', async () => {
  const { first, second } = consecutiveDebits(); const db = customer('C000002', second.db);
  const a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db) }), before = Object.fromEntries(a.values);
  await a.test.action('select', 'C000001'); assert.match(a.test.receiptText(db), /请选择一笔资金操作/);
  await assert.rejects(a.test.action('copy'), /真实资金流水/);
  await a.test.action('entry-receipt', first.entries[0].id);
  a.receipt.value = a.test.receiptText(db); await a.test.action('copy');
  assert.match(a.clipboard(), /本次扣款：¥299.00/); assert.doesNotMatch(a.clipboard(), /249.00/);
  assert.match(a.clipboard(), /扣款后余额：¥17,701.00/); assert.doesNotMatch(a.clipboard(),/当前账户余额/);
  await a.test.action('select', 'C000002'); assert.match(a.test.receiptText(db), /请选择一笔资金操作/);
  await assert.rejects(a.test.action('entry-receipt', first.entries[0].id), /该客户/);
  assert.deepEqual(accountStorage(a.values), before);
});

test('customer-friendly receipts: five templates use actual business date and contain no internal fields', () => {
  let db = customer();
  const records = [];
  function add(type, values) {
    const saved = record(db, type, { ...values, date: values.date || '2026-11-24', note: '仅供内部核查的记录', reason: type === 'refund' ? '内部售后核查原因' : '' });
    db = saved.db; records.push(saved.entries[0]); return saved.entries[0];
  }
  add('deposit', { amount: 1800000 });
  add('deposit', { amount: 100000, date: '2026-11-25' });
  const order = add('debit', { items: [debit(29900, 'ChatGPT')], date: '2026-11-26' });
  add('refund', { originalId: order.id, amount: 10000, date: '2026-11-27' });
  add('withdrawal', { amount: 50000, channel: '微信', date: '2026-11-28' });
  for (const e of records) {
    const text = R.create(db, e.code, e.id);
    assert.equal(text.split('\n')[0], R.dateLabel(e.date));
    assert.match(text, /您好/); assert.match(text, e.type==='debit'?/扣款后余额：¥/:/当前账户余额：¥/);
    assert.doesNotMatch(text, /备用金|C000001|UUID|流水|订单|内部|核查|操作时间|累计/);
    assert.ok(!text.includes(e.id)); assert.ok(!text.includes(e.batchId));
    assert.deepEqual(R.check(db, e.code, e.id, text), { ok: true, issues: [] });
  }
  assert.match(R.create(db, 'C000001', records[0].id), /预存款已到账/);
  assert.match(R.create(db, 'C000001', records[1].id), /本次充值：¥1,000.00/);
  assert.match(R.create(db, 'C000001', records[2].id), /消费项目：ChatGPT 虚拟套餐/);
  assert.match(R.create(db, 'C000001', records[3].id), /退款项目：ChatGPT 虚拟套餐/);
  assert.match(R.create(db, 'C000001', records[4].id), /本次退回：¥500.00/);
});
test('friendly checker blocks internal codes, UUIDs, order IDs, operator labels, notes and terminology', () => {
  const { db, order } = example(); db.entries[1].operator = 'agent-internal-007';
  db.entries[1].note = '客户风险核查记录严禁外发';
  const good = R.create(db, 'C000001', order.id);
  const leaks = ['客户编码：C000001', crypto.randomUUID(), order.id, order.batchId, order.token, '内部订单 ID：ORDER-7', 'agent-internal-007', '客户风险核查记录严禁外发', '备用金', 'localStorage 数据库', '操作人员：007'];
  for (const leak of leaks) {
    const result = R.check(db, 'C000001', order.id, good + '\n\n' + leak);
    assert.equal(result.ok, false, leak); assert.ok(result.issues.length);
  }
  const commonNote = clone(db); commonNote.entries[1].note = '请核对';
  assert.equal(R.check(commonNote, 'C000001', order.id, R.create(commonNote, 'C000001', order.id)).ok, true);
});
test('friendly checker locks date/amount/plan, rejects missing or extra financial lines and blank paragraphs', () => {
  const { second } = consecutiveDebits(), db = second.db, id = second.entries[0].id, good = R.create(db, 'C000001', id);
  const corruptions = [
    s => s.replace('【2026年11月25日】', '【2026年11月26日】'),
    s => s.replace('本次扣款：¥249.00', '本次扣款：¥248.00'),
    s => s + '\n扣款前余额：¥18,000.00',
    s => s.replace('扣款后余额：¥17,452.00', '扣款后余额：¥0.00'),
    s => s + '\n当前账户余额：¥17,451.00',
    s => s.replace('消费项目：Claude 虚拟套餐', '消费项目：Claude 其他套餐'),
    s => s.replace('本次扣款：¥249.00\n', ''),
    s => s + '\n\n另收费用：¥1.00', s => s + '\n\n本次扣款：¥249.00',
    s => s.replace('\n\n', '\n\n\n'), s => '\n' + s, s => s + '\n', s => s + '\n\n**谢谢**',
  ];
  for (const mutate of corruptions) assert.equal(R.check(db, 'C000001', id, mutate(good)).ok, false);
  const edited = good.replace('请核对，如有疑问请联系我们。', '感谢您的信任。如有疑问，请随时联系我们。');
  assert.equal(R.check(db, 'C000001', id, edited).ok, false);
});
test('historical friendly receipt uses business date and snapshot balances while current balance uses all entries', () => {
  const { first, second } = consecutiveDebits(), e = first.entries[0];
  const text = R.create(second.db, 'C000001', e.id);
  assert.match(text, /本次扣款：¥299.00/); assert.match(text, /扣款后余额：¥17,701.00/);
  assert.doesNotMatch(text,/当前账户余额|扣款前余额|249.00/);
  assert.equal(text.split('\n')[0], '【2026年11月25日】');
  assert.equal(R.check(second.db, 'C000001', e.id, text).ok, true);
});
test('copy checks execute before clipboard; debit snapshots stay valid after an unrelated deposit', async () => {
  const { second } = consecutiveDebits(), a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(second.db) });
  await a.test.action('select', 'C000001'); await a.test.action('entry-receipt', second.entries[0].id);
  const good = a.test.receiptText(a.api.read());
  a.receipt.value = good.replace('¥249.00', '¥999.00'); await a.test.action('copy'); assert.equal(a.clipboard(), undefined);
  assert.match(a.copyStatus.textContent, /已阻止复制/);
  a.receipt.value = good; await a.test.action('check-receipt'); assert.equal(a.copyStatus.textContent, '回执检查通过');
  await a.test.action('copy'); assert.equal(a.clipboard(), good);
  await a.api.commit(db => op(db, 'deposit', { amount: 10000 }));
  await a.test.action('copy'); assert.equal(a.clipboard(), good); assert.match(a.copyStatus.textContent, /检查通过/);
  a.receipt.value = a.test.receiptText(a.api.read()); await a.test.action('copy'); assert.match(a.clipboard(), /扣款后余额：¥17,452.00/);
});
test('test mode uses independent storage, excludes CRM and blocks direct formal mutations until exit', async () => {
  const { db } = example(), a = ui({ zy_kb_customer_reserve_v1: JSON.stringify(db), zy_kb_customer_codes_v1: JSON.stringify({version:1,records:[{code:'C000009'}]}), unrelated: 'keep' });
  const formal = a.values.get(a.api.KEY), crm = a.values.get('zy_kb_customer_codes_v1');
  await a.test.action('toggle-test'); assert.match(a.host.innerHTML, /测试模式/);
  assert.equal(a.test.matches(a.test.read()).length, 0);
  await a.test.commitActive(current => customer('C000001', current));
  await a.test.saveOperation({ crmStatus:'not_required',type:'deposit',code:'C000001',date:stamp,token:'test-op',amount:12345 });
  assert.equal(C.summary(a.test.read(), 'C000001').balance, 12345);
  assert.equal(C.summary(a.api.read(), 'C000001').balance, 1775000);
  await assert.rejects(a.api.commit(current => op(current,'deposit',{amount:1})), /返回正式模式/);
  assert.equal(a.values.get(a.api.KEY), formal); assert.equal(a.values.get('zy_kb_customer_codes_v1'), crm);
  await a.test.action('toggle-test'); assert.equal(C.summary(a.test.read(),'C000001').balance,1775000);
});
test('test data edit/delete recomputes test balances, handles refund dependencies and rejects invalid edits atomically', () => {
  let { db, order } = example(); const snapshot = JSON.stringify(db);
  const edited = T.edit(db, order.id, {amount:60000,date:'2026-11-24',note:'测试改价'});
  assert.equal(C.summary(edited,'C000001').balance,1765000); assert.equal(edited.entries.find(e=>e.id===order.id).date,'2026-11-24');
  assert.throws(()=>T.edit(db,order.id,{amount:10000,date:stamp}),/超过/); assert.equal(JSON.stringify(db),snapshot);
  const removed = T.remove(db,order.id); assert.equal(removed.entries.length,1); assert.equal(C.summary(removed,'C000001').balance,1800000);
  assert.equal(T.removeCustomer(db,'C000001').entries.length,0); assert.equal(JSON.stringify(db),snapshot);
});
test('test cleanup and test customer deletion never alter formal data or unrelated keys', async () => {
  const { db } = example(), a = ui({zy_kb_customer_reserve_v1:JSON.stringify(db),zy_kb_ledger_entries_v1:'original-ledger',unrelated:'keep'});
  const formal = a.values.get(a.api.KEY); await assert.rejects(a.test.action('clear-tests'),/仅测试模式/);
  await a.test.action('toggle-test'); await a.test.commitActive(current=>customer('C000001',current));
  await a.test.saveOperation({crmStatus:'not_required',type:'deposit',code:'C000001',date:stamp,token:'test-deposit',amount:1000});
  await a.test.action('select','C000001'); await a.test.action('delete-test-customer'); assert.equal(a.test.read().customers.length,0);
  await a.test.commitActive(current=>customer('C000002',current)); await a.test.action('clear-tests');
  assert.equal(a.test.read().customers.length,0); assert.equal(a.test.read().entries.length,0);
  assert.equal(a.values.get(a.api.KEY),formal); assert.equal(a.values.get('zy_kb_ledger_entries_v1'),'original-ledger'); assert.equal(a.values.get('unrelated'),'keep');
  await a.test.action('toggle-test'); assert.doesNotMatch(a.host.innerHTML,/清空全部测试数据|删除测试流水/);
});
test('formal and test JSON backups and Excel exports never mix their data spaces', async () => {
  const { db } = example(), a = integrated(db);
  await a.test.action('toggle-test'); await a.test.commitActive(current=>customer('C000099',current));
  await a.test.saveOperation({crmStatus:'not_required',type:'deposit',code:'C000099',date:stamp,token:'only-test-token',amount:99900});
  await a.test.action('backup'); const backup=await a.download();
  assert.equal(backup.backupType,'zy-kb-customer-reserve-test-backup'); assert.equal(backup.reserve.customers[0].code,'C000099');
  a.test.workbook('all'); assert.match(a.excelExported().name,/测试数据/); assert.equal(a.excelExported().wb['资金流水'].length,1);
  a.context.exportData(); assert.deepEqual(a.exported().reserve,db);
  await a.test.action('toggle-test'); await a.test.action('backup'); const formal=await a.download();
  assert.equal(formal.backupType,'zy-kb-customer-reserve-backup'); assert.deepEqual(formal.reserve,db);
});
test('formal/test restore rejects mismatched backup types and restores correct space idempotently', async () => {
  const {db}=example(), a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)}), formal=a.values.get(a.api.KEY);
  async function restore(backup) { const target={matches:s=>s==='[data-reserve-import]',files:[{size:1000,text:async()=>JSON.stringify(backup)}],value:'file'}; await a.handlers.change[0]({target}); }
  const testBackup={backupType:'zy-kb-customer-reserve-test-backup',reserve:db};
  await restore(testBackup); assert.equal(a.values.get(a.api.KEY),formal);
  await a.test.action('toggle-test'); await restore({backupType:'zy-kb-customer-reserve-backup',reserve:db}); assert.equal(a.test.read().entries.length,0);
  await restore(testBackup); assert.equal(a.test.read().entries.length,3); await restore(testBackup); assert.equal(a.test.read().entries.length,3);
  assert.equal(a.values.get(a.api.KEY),formal);
});
test('compact layout uses 46px search/actions, bounded history, dedicated receipt entry and collapsed maintenance', async () => {
  const {db}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)}); await a.test.action('select','C000001');
  assert.match(a.host.innerHTML, /reserve-search-strip/); assert.doesNotMatch(a.host.innerHTML,/reserve-account-meta|reserve-account-note/);
  assert.doesNotMatch(a.host.innerHTML,/<details class="reserve-card reserve-receipt-panel"/);
  assert.match(a.host.innerHTML,/data-reserve-action="open-receipts"/);
  assert.match(a.host.innerHTML,/reserve-maintenance-launcher/);
  const summary=a.host.innerHTML.match(/<summary class="reserve-entry-columns">([\s\S]*?)<\/summary>/)[1];
  assert.equal((summary.match(/data-label=/g)||[]).length,5);
  const css=fs.readFileSync(require.resolve('../css/reserve.css'),'utf8');
  assert.match(css,/\.reserve-search[^{}]*\{[^}]*height: 46px/);
  assert.match(css,/\.reserve-page \.reserve-operations \.btn[^{}]*\{[^}]*height: 46px/);
  assert.match(css,/\.reserve-history-list[^{}]*\{[^}]*max-height:[^}]*overflow-y: auto/);
});

test('test UI submit/edit/delete and in-flight mode switch guards preserve formal bytes', async () => {
  const {db,order}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)}),formal=a.values.get(a.api.KEY);
  await a.test.action('toggle-test'); await a.test.commitActive(()=>db); await a.test.action('select','C000001');
  const form={dataset:{reserveForm:'operation'},values:{crmStatus:'not_required',fundingNote:'套餐外扣除',amount:'600.00',date:'2026-11-24',note:'测试编辑'},querySelector:()=>({disabled:false})};
  a.setDialog({reserveContext:{type:'test-edit',originalId:order.id,space:'zy_kb_customer_reserve_test_v1',expected:a.values.get('zy_kb_customer_reserve_test_v1')},remove(){}});
  await a.handlers.submit[0]({target:{closest:()=>form},preventDefault(){}});
  assert.equal(a.test.read().entries.find(e=>e.id===order.id).amount,60000);
  await a.test.action('delete-test-entry',order.id); assert.equal(a.test.read().entries.length,1);
  assert.equal(a.values.get(a.api.KEY),formal);
  const pending=a.test.commitActive(current=>op(current,'deposit',{amount:100}));
  await assert.rejects(a.test.action('toggle-test'),/等待完成/); await pending;
  assert.equal(a.values.get(a.api.KEY),formal);
});
test('multi-item test date editing remains a single dated operation and friendly checks reject inconsistent imports', () => {
  const initial=record(customer(),'deposit',{amount:100000});
  const saved=record(initial.db,'debit',{items:[debit(1000,'Gemini'),debit(2000,'Grok')]});
  const next=T.edit(saved.db,saved.entries[1].id,{amount:2000,date:'2026-11-24',note:''});
  for(const e of C.receiptEntries(next,'C000001',saved.entries[1].id)) assert.equal(e.date,'2026-11-24');
  assert.match(R.create(next,'C000001',saved.entries[1].id),/^【2026年11月24日】/);
  const inconsistent=clone(next); inconsistent.entries.find(e=>e.id===saved.entries[1].id).date='2026-11-23';
  assert.equal(R.check(inconsistent,'C000001',saved.entries[0].id,'').ok,false);
});

test('round4 recent codes: at most eight, latest first, duplicates move left and reload persists', async()=>{
  let db=C.empty(); for(let i=1;i<=10;i++) db=customer(`C${String(i).padStart(6,'0')}`,db);
  const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)}),raw=a.values.get(a.api.KEY);
  for(let i=1;i<=10;i++) await a.test.action('select',`C${String(i).padStart(6,'0')}`);
  assert.equal(a.test.loadRecent().length,8); assert.equal(a.test.loadRecent()[0],'C000010'); assert.ok(!a.test.loadRecent().includes('C000001'));
  await a.test.action('select','C000005'); assert.equal(a.test.loadRecent()[0],'C000005'); assert.equal(new Set(a.test.loadRecent()).size,8);
  const reloaded=ui(Object.fromEntries(a.values)); assert.deepEqual(Array.from(reloaded.test.loadRecent()),Array.from(a.test.loadRecent()));
  assert.equal(a.values.get(a.api.KEY),raw);
});
test('round4 recent tag selection and removal touch only shortcut storage',async()=>{
  const {db}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)}),raw=a.values.get(a.api.KEY);
  await a.test.action('select','C000001'); await a.test.action('clear-search');
  await a.test.action('recent-select','C000001'); assert.match(a.host.innerHTML,/reserve-recent-tag is-current/);
  const tags=a.host.innerHTML.match(/<nav class="reserve-recents"[\s\S]*?<\/nav>/)[0];
  assert.match(tags,/C000001/); assert.doesNotMatch(tags,/虚拟验收客户|17,750|18,000/);
  await a.test.action('remove-recent','C000001'); assert.equal(a.test.loadRecent().length,0); assert.equal(a.values.get(a.api.KEY),raw);
});
test('round4 recent histories remain separate between formal and test modes',async()=>{
  const {db}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});
  await a.test.action('select','C000001'); const formal=a.values.get('zy_kb_customer_reserve_recent_v1');
  await a.test.action('toggle-test'); await a.test.commitActive(current=>customer('C000099',current));
  await a.test.action('select','C000099'); assert.deepEqual(Array.from(a.test.loadRecent()),['C000099']);
  assert.equal(a.values.get('zy_kb_customer_reserve_recent_v1'),formal);
  await a.test.action('clear-tests'); assert.equal(a.test.loadRecent().length,0);
  await a.test.action('toggle-test'); assert.deepEqual(Array.from(a.test.loadRecent()),['C000001']);
});
test('round4 layout: welcome, single-row shortcuts, five actions and expanded short guide',async()=>{
  const {db}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.render();
  assert.doesNotMatch(a.host.innerHTML,/reserve-welcome|reserve-account|reserve-history-list/);assert.match(a.host.innerHTML,/<details class="reserve-card reserve-guide" open>/);
  assert.ok(a.host.innerHTML.indexOf('reserve-recents')<a.host.innerHTML.indexOf('reserve-guide'));
  assert.ok(a.host.innerHTML.indexOf('reserve-guide')<a.host.innerHTML.indexOf('reserve-maintenance'));
  await a.test.action('select','C000001'); assert.doesNotMatch(a.host.innerHTML,/欢迎使用客户资金管理系统/);
  const actions=a.host.innerHTML.match(/<section class="reserve-operations"[\s\S]*?<\/section>/)[0]; assert.equal((actions.match(/data-reserve-action=/g)||[]).length,5);
  const css=fs.readFileSync(require.resolve('../css/reserve.css'),'utf8');assert.match(css,/\.reserve-recents[^{}]*\{[^}]*flex-wrap: nowrap[^}]*overflow-x: auto[^}]*white-space: nowrap/); assert.match(css,/\.reserve-operations[^{}]*\{[^}]*repeat\(5/);
  a.handlers.toggle[0]({target:{matches:selector=>selector==='.reserve-guide',open:false}});a.test.render();
  assert.match(a.host.innerHTML,/<details class="reserve-card reserve-guide">/);
});
test('round4 dedicated receipt entry reuses actual operations and the existing friendly checker',async()=>{
  const {db,order}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});await a.test.action('select','C000001');
  await a.test.action('open-receipts');assert.equal(a.getDialog().reserveContext.type,'receipt');assert.match(a.getDialog().innerHTML,/选择资金记录/);assert.doesNotMatch(a.getDialog().innerHTML,/维护|指南|check-receipt/);
  assert.match(a.host.innerHTML,/class="reserve-operations"/);await a.test.action('entry-receipt',order.id);
  a.receipt.value=a.test.receiptText(a.api.read());await a.test.action('copy');assert.match(a.copyStatus.textContent,/回执检查通过/);assert.doesNotMatch(a.clipboard(),/备用金|C000001|UUID/);
  await a.test.action('return-account');assert.match(a.host.innerHTML,/class="reserve-operations"/);
});
test('round4 single debit collection honors editable actual amount and compatible internal metadata',async()=>{
  let db=op(customer(),'deposit',{amount:100000});db=C.catalog(db,[{product:'ChatGPT',package:'Plus',period:'30 天',price:29900}]);
  const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});
  const fields=a.test.singleDebitFields(db);assert.match(fields,/data-reserve-product/);assert.match(fields,/data-reserve-package/);assert.doesNotMatch(fields,/name="period"|name="quantity"|add-item/);
  const operation={crmStatus:'not_required',type:'debit',code:'C000001',date:'2026-11-24',token:'single-submit'};
  a.setDialog({reserveContext:operation});const form={values:{crmStatus:'not_required',fundingNote:'套餐外扣除',product:'ChatGPT',package:'Plus',amount:'249.00',date:'2026-11-24',note:'实际成交价'}};
  const collected=a.test.collect(form);assert.equal(collected.items.length,1);assert.equal(collected.items[0].quantity,1);assert.equal(collected.items[0].period,'未记录');assert.equal(collected.items[0].amount,24900);
  const saved=await a.test.saveOperation(collected);assert.equal(saved.entries.length,1);assert.equal(C.summary(saved.db,'C000001').balance,75100);assert.equal(saved.entries[0].date,'2026-11-24');
  assert.match(R.create(saved.db,'C000001',saved.entries[0].id),/^【2026年11月24日】/);
  const duplicate=C.catalog(db,[{product:'ChatGPT',package:'Plus',period:'30 天',price:29900},{product:'ChatGPT',package:'Plus',period:'90 天',price:80000}]);
  a.values.set(a.api.KEY,JSON.stringify(duplicate));assert.equal(a.test.collect(form).items[0].period,'未记录');assert.equal(a.test.collect(form).items[0].amount,24900);
});
test('round4 simple deposits and withdrawals preserve reliable balances with date-only business input',()=>{
  const db=op(customer(),'deposit',{amount:1800000}),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});
  for(const type of ['deposit','withdrawal']){
    a.setDialog({reserveContext:{type,code:'C000001',token:'simple-'+type}});
    const op=a.test.collect({values:{crmStatus:'not_required',fundingNote:'套餐外扣除',amount:'100.00',date:'2026-11-20',note:''}});const saved=C.post(db,op);
    assert.equal(C.summary(saved,'C000001').balance,type==='deposit'?1810000:1790000);assert.equal(saved.entries.at(-1).date,'2026-11-20');
  }
  const source=fs.readFileSync(require.resolve('../js/reserve.js'),'utf8');assert.match(source,/field\('date', '业务发生日期', 'date', today\(\)\)/);
});
test('round4 formal edit preserves original information and recomputes all following balances',()=>{
  const {db,order}=example(),before=JSON.stringify(db);
  const next=H.edit(db,order.id,{amount:60000,date:'2026-11-24',product:'Claude',package:'Pro',note:'纠正错误成交价'});
  assert.equal(C.summary(next,'C000001').balance,1765000);assert.equal(next.entries[2].before,1740000);assert.equal(next.entries[2].after,1765000);
  assert.equal(next.entries[1].id,order.id);assert.equal(next.entries[1].createdAt,order.createdAt);assert.equal(next.entries[1].package,'Pro');
  assert.deepEqual(next.historyChanges[0].before[0],order);assert.equal(JSON.stringify(db),before);
  assert.equal(R.check(next,'C000001',order.id,R.create(next,'C000001',order.id)).ok,true);
  const noted=clone(db);noted.entries[1].note='这是旧版内部售后处理记录';
  const changed=H.edit(noted,order.id,{amount:60000,date:stamp,product:'Claude',package:'Pro',note:''});
  assert.equal(R.check(changed,'C000001',order.id,R.create(changed,'C000001',order.id)+'\n\n这是旧版内部售后处理记录').ok,false);
});
test('round4 formal edits reject excessive refunds, negative balances and invalid dates atomically',()=>{
  const {db,order}=example(),before=JSON.stringify(db);
  assert.throws(()=>H.edit(db,order.id,{amount:10000,date:stamp,product:'Claude',package:'Pro'}),/超过/);
  assert.throws(()=>H.edit(db,db.entries[0].id,{amount:1,date:stamp}),/余额/);
  assert.throws(()=>H.edit(db,order.id,{amount:50000,date:'2026-02-30'}));assert.equal(JSON.stringify(db),before);
});
test('round4 soft deletion includes linked refunds, excludes recycled entries from current funds and preserves bytes',()=>{
  const {db,order}=example(),before=JSON.stringify(db),next=H.remove(db,order.id);
  assert.equal(next.entries.length,1);assert.equal(next.recycleBin[0].entries.length,2);assert.equal(C.summary(next,'C000001').balance,1800000);
  assert.deepEqual(next.recycleBin[0].entries,db.entries.slice(1));assert.equal(JSON.stringify(db),before);
  assert.throws(()=>H.remove(db,db.entries[0].id),/余额/);
  const depositOnly=op(customer(),'deposit',{amount:10000}),emptyAccount=H.remove(depositOnly,depositOnly.entries[0].id);
  assert.equal(ui().test.accountState(emptyAccount,'C000001').label,'已结清');
});
test('round4 restore preserves original operation order and recomputes transactions added after deletion',()=>{
  const {db,order}=example();let next=H.remove(db,order.id),binId=next.recycleBin[0].id;
  next=op(next,'deposit',{amount:100000});next=H.restore(next,binId);
  assert.deepEqual(next.entries.slice(0,3).map(e=>e.id),db.entries.map(e=>e.id));assert.equal(next.entries[3].before,1775000);assert.equal(next.entries[3].after,1875000);
  assert.equal(next.recycleBin.length,0);assert.equal(C.summary(next,'C000001').balance,1875000);
  assert.throws(()=>H.restore(next,binId),/已恢复/);
});
test('round4 permanent deletion only affects trash and checks references between recycled groups',()=>{
  const {db,order}=example();let next=H.remove(db,db.entries[2].id),refundBin=next.recycleBin[0].id;
  next=H.remove(next,order.id);const debitBin=next.recycleBin[1].id;
  assert.throws(()=>H.purge(next,debitBin),/依赖/);assert.throws(()=>H.restore(next,refundBin),/关联|退款/);
  const balance=C.summary(next,'C000001').balance;next=H.purge(next,refundBin);next=H.purge(next,debitBin);
  assert.equal(next.recycleBin.length,0);assert.equal(C.summary(next,'C000001').balance,balance);assert.equal(next.entryOrder.length,1);
});
test('round4 edit with reversal recalculates linked reversal amounts and retains identities',()=>{
  let db=op(customer(),'deposit',{amount:1800000});db=op(db,'debit',{items:[debit(50000)]});const order=db.entries[1];db=op(db,'reversal',{originalId:order.id,reason:'录错'});
  const next=H.edit(db,order.id,{amount:40000,date:stamp,product:'Claude',package:'Pro',note:''});assert.equal(next.entries[2].amount,40000);assert.equal(next.entries[2].delta,40000);assert.equal(next.entries[2].id,db.entries[2].id);assert.equal(C.summary(next,'C000001').balance,1800000);
});
test('round4 JSON roundtrip preserves trash/order/revisions; old backups cannot silently resurrect records',async()=>{
  const {db,order}=example();const edited=H.edit(db,order.id,{amount:60000,date:stamp,product:'Claude',package:'Pro',note:''});const removed=H.remove(edited,order.id);
  const restored=H.merge(C.empty(),clone(removed));assert.deepEqual(restored,removed);assert.deepEqual(H.merge(restored,clone(removed)),removed);
  assert.throws(()=>H.merge(removed,db),/回收站/);assert.deepEqual(H.merge(C.empty(),db),db);
  const bad=clone(removed);bad.recycleBin[0].entries[0].code='C999999';assert.throws(()=>H.merge(C.empty(),bad));
  const missingOrder=clone(removed);delete missingOrder.entryOrder;assert.throws(()=>H.validate(missingOrder),/原流水顺序/);
  const combined=integrated(undefined,{backupType:'zy-kb-with-reserve-backup',groups:[{title:'虚拟分类',items:[]}],reserve:removed});
  await combined.import();assert.deepEqual(clone(combined.api.read()),removed);
  combined.context.exportData();assert.deepEqual(combined.exported().reserve,removed);
  combined.test.workbook('all');assert.equal(combined.excelExported().wb['资金流水'].length,1);
});
test('round4 formal edit UI requires confirmation and writes the original audit snapshot',async()=>{
  const {db,order}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});await a.test.action('select','C000001');
  const form={dataset:{reserveForm:'operation'},values:{crmStatus:'not_required',fundingNote:'套餐外扣除',amount:'600.00',date:'2026-11-24',product:'Claude',package:'Pro',note:'修改'},querySelector:()=>({disabled:false})};
  const ctx={type:'history-edit',code:'C000001',originalId:order.id,space:a.api.KEY,expected:a.values.get(a.api.KEY)};
  a.setDialog({reserveContext:ctx,remove(){}});const before=a.values.get(a.api.KEY);a.context.confirm=()=>false;
  await a.handlers.submit[0]({target:{closest:()=>form},preventDefault(){}});assert.equal(a.values.get(a.api.KEY),before);
  a.context.confirm=()=>true;await a.handlers.submit[0]({target:{closest:()=>form},preventDefault(){}});
  assert.equal(a.api.read().entries[1].amount,60000);assert.equal(a.api.read().historyChanges[0].before[0].amount,50000);
});
test('round4 formal soft-delete failure leaves ledger unchanged and test mode cannot enter formal recycling',async()=>{
  const {db,order}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});await a.test.action('select','C000001');const before=a.values.get(a.api.KEY);a.fail(true);
  await assert.rejects(a.test.action('delete-history',order.id),/quota/);assert.equal(a.values.get(a.api.KEY),before);a.fail(false);
  await a.test.action('delete-history',order.id);assert.equal(a.api.read().recycleBin.length,1);
  await a.test.action('toggle-test');await assert.rejects(a.test.action('recycle-bin'),/正式模式/);assert.equal(a.api.read().entries.length,1);
});

test('round4 stale order or balance receipt after another window deletes an operation never falls back to a different record',async()=>{
  const {db,order}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});await a.test.action('select','C000001');
  await a.test.action('entry-receipt',order.id);await a.test.action('receipt','balance');
  const target={value:order.id,matches:s=>s==='[data-reserve-receipt-order]'};await a.handlers.change[0]({target});
  await a.test.action('entry-receipt',order.id);await a.test.action('receipt','balance');
  await a.api.commit(current=>H.remove(current,order.id));assert.doesNotThrow(()=>a.test.render());
  assert.match(a.test.receiptText(a.api.read()),/不可用/);await assert.rejects(a.test.action('copy'),/真实资金流水/);
  assert.equal(a.clipboard(),undefined);assert.equal(a.api.read().entries.length,1);
});

test('round4 permanent-delete UI requires both confirmations and never changes active funds',async()=>{
  const {db,order}=example(),removed=H.remove(db,order.id),binId=removed.recycleBin[0].id,a=ui({zy_kb_customer_reserve_v1:JSON.stringify(removed)});
  const before=a.values.get(a.api.KEY);let confirmations=0;a.context.confirm=()=>++confirmations===1;
  await a.test.action('purge-history',binId);assert.equal(confirmations,2);assert.equal(a.values.get(a.api.KEY),before);
  confirmations=0;a.context.confirm=()=>{confirmations++;return true;};await a.test.action('purge-history',binId);
  assert.equal(confirmations,2);assert.equal(a.api.read().recycleBin.length,0);assert.equal(C.summary(a.api.read(),'C000001').balance,1800000);
});

const Calendar = require('../js/reserve-calendar.js');
test('round5 calendar: ISO dates, backdating and leap years remain exact',()=>{
  assert.equal(Calendar.iso(2026,1,2),'2026-01-02');
  assert.deepEqual(Calendar.parse('2024-02-29'),{year:2024,month:2,day:29});
  for(const value of ['2026-02-29','2026-13-01','2026-11-31','2026/11/27','2026-1-2'])assert.equal(Calendar.parse(value),null);
  assert.deepEqual(Calendar.parse('1999-12-31'),{year:1999,month:12,day:31});
  assert.equal(Calendar.days(2024,2).count,29); assert.equal(Calendar.days(2026,2).count,28);
  assert.equal(Calendar.days(2026,11).offset,0); assert.match(Calendar.current(),/^\d{4}-\d{2}-\d{2}$/);
});
test('round5 all fund dialogs use compact grids, short notes, dates and cancel/save footer',()=>{
  const {db}=example(), a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected('C000001');
  for(const type of ['debit','deposit','refund','withdrawal']){
    a.test.operation(type); const dlg=a.getDialog();
    assert.match(dlg.className,/reserve-compact-dialog/);assert.match(dlg.innerHTML,/data-reserve-date readonly/);
    assert.match(dlg.innerHTML,/name="note" rows="1"/);
    assert.ok(dlg.innerHTML.indexOf('取消')<dlg.innerHTML.indexOf('type="submit"'));
    if(type==='refund'){assert.match(dlg.innerHTML,/<details[^>]*reserve-refund-tools/);assert.doesNotMatch(dlg.innerHTML,/<details[^>]*reserve-refund-tools[^>]* open/);assert.match(dlg.innerHTML,/remaining/);}
    if(type==='debit')assert.doesNotMatch(dlg.innerHTML,/name="period"|name="quantity"|add-item/);
  }
  const empty=ui({zy_kb_customer_reserve_v1:JSON.stringify(customer())});empty.test.setSelected('C000001');empty.test.operation('deposit');assert.match(empty.getDialog().innerHTML,/data-reserve-source/);
});
function priceForm(db,type='debit') {
  const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)}), nodes={cycle:{value:'月付'},product:{value:'ChatGPT'},package:{value:'Plus'},amount:{value:'99.00'},list:{innerHTML:''},hint:{textContent:''},confirm:{textContent:''},submit:{disabled:false}};
  const form={values:{crmStatus:'not_required',fundingNote:'套餐外扣除',product:'ChatGPT',package:'Plus',amount:'239.00',date:'2026-11-24',note:'仅备注变化'}};
  const selectors={'[name="billingCycle"]':nodes.cycle,'[name="product"]':nodes.product,'[name="package"]':nodes.package,'[name="amount"]':nodes.amount,'#reservePackageOptions':nodes.list,'[data-reserve-price-hint]':nodes.hint,'[data-reserve-confirm]':nodes.confirm,'button[type="submit"]':nodes.submit,'form':form};
  a.setDialog({reserveContext:{type,code:'C000001',token:'price-test'},querySelector:s=>selectors[s]||null});return {a,nodes,form};
}
test('round5 configured price follows product/package, including custom configurations',()=>{
  const db=C.catalog(op(customer(),'deposit',{amount:100000}),[{product:'ChatGPT',package:'Plus',period:'月付',price:24900},{product:'自定义产品',package:'定制套餐',period:'月付',price:12345}]);
  const {a,nodes}=priceForm(db);a.test.syncSingleProduct();assert.match(nodes.list.innerHTML,/Plus/);assert.equal(nodes.amount.value,'249.00');
  nodes.package.value='Plus';a.test.syncSinglePrice();assert.equal(nodes.amount.value,'249.00');
  nodes.product.value='自定义产品';a.test.syncSingleProduct();assert.match(nodes.list.innerHTML,/定制套餐/);assert.doesNotMatch(nodes.list.innerHTML,/Plus/);
  nodes.package.value='定制套餐';a.test.syncSinglePrice();assert.equal(nodes.amount.value,'123.45');
  nodes.package.value='未配置套餐';nodes.amount.value='18.88';a.test.syncSinglePrice();assert.equal(nodes.amount.value,'');
  assert.match(a.test.singleDebitFields(db),/name="product"[^>]*list="reserveProductOptions"/);
});
test('round5 changing date, note or blurring package cannot overwrite negotiated amount',async()=>{
  const db=C.catalog(op(customer(),'deposit',{amount:100000}),[{product:'ChatGPT',package:'Plus',period:'月付',price:24900}]);
  const {a,nodes}=priceForm(db);a.test.syncSinglePrice();nodes.amount.value='239.00';
  for(const name of ['date','note'])for(const handler of a.handlers.input)handler({target:{name,value:name==='date'?'2026-10-01':'说明',matches:()=>false,closest:()=>true}});
  for(const handler of a.handlers.change)await handler({target:{matches:s=>s==='[data-reserve-package]',value:'Plus'}});
  assert.equal(nodes.amount.value,'239.00');assert.match(nodes.confirm.textContent,/239.00/);assert.equal(nodes.submit.disabled,false);
});
test('round5 historical editing retains actual original price, date and live financial validation',()=>{
  let {db,order}=example();db=C.catalog(db,[{product:'Claude',package:'虚拟套餐',period:'30天',price:99900}]);
  const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected('C000001');a.test.editHistory(order.id);
  const html=a.getDialog().innerHTML;assert.match(html,/value="500.00"/);assert.match(html,/value="2026-11-25"/);assert.doesNotMatch(html,/value="999.00"|data-reserve-product|data-reserve-package/);
  assert.match(html,/data-reserve-confirm/);assert.match(a.getDialog().className,/reserve-compact-dialog/);
  const form={values:{crmStatus:'not_required',fundingNote:'套餐外扣除',product:order.product,package:order.package,amount:'600.00',date:order.date,note:''}}, target={}, submit={};
  a.setDialog({reserveContext:{type:'history-edit',originalId:order.id,code:order.code},querySelector:s=>s==='form'?form:s==='[data-reserve-confirm]'?target:s==='button[type="submit"]'?submit:null});
  a.test.syncPreview();assert.match(target.textContent,/原金额：500.00.*修改后金额：600.00.*17,650.00/);assert.equal(submit.disabled,false);
  form.values.amount='1.00';a.test.syncPreview();assert.equal(submit.disabled,true);assert.match(target.textContent,/退款/);assert.equal(a.api.read().entries.find(e=>e.id===order.id).amount,50000);
});
test('round5 receipt resizes to real content and preserves the existing template and checks',async()=>{
  const {db,order}=example(), a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected('C000001');await a.test.action('entry-receipt',order.id);
  assert.match(a.getDialog().innerHTML,/选择资金记录/);assert.match(a.getDialog().innerHTML,/客户回执预览" rows="1"/);assert.match(a.getDialog().innerHTML,/一键复制回执/);
  a.receipt.style={};a.receipt.scrollHeight=281;a.test.sizeReceipt();assert.equal(a.receipt.style.height,'283px');
  a.receipt.value=R.create(db,'C000001',order.id);assert.equal(a.test.checkReceipt(),true);a.receipt.value=a.receipt.value.replace('500.00','599.00');assert.equal(a.test.checkReceipt(),false);
});
function calendarUI(value,required=true) {
  const events=[], listeners={}, attributes={}, popup={style:{},setAttribute(k,v){attributes[k]=v;},addEventListener(k,fn){listeners[k]=fn;},showModal(){this.modal=true;},remove(){this.removed=true;},getBoundingClientRect(){return {height:300,left:10,right:310,top:300,bottom:600};}};
  const documentHandlers={}, input={value,required,dispatchEvent:e=>events.push(e.type),focus(){this.focused=true;},getBoundingClientRect:()=>({left:700,bottom:710})};
  const context=vm.createContext({Date,Number,String,Array,Math,innerWidth:900,innerHeight:760,Event:class{constructor(type,options){this.type=type;this.bubbles=options.bubbles;}},document:{createElement:()=>popup,body:{appendChild(){}},addEventListener:(type,fn)=>documentHandlers[type]=fn}});
  vm.runInContext(fs.readFileSync(require.resolve('../js/reserve-calendar.js'),'utf8'),context);
  context.ReserveCalendar.open(input);return {context,popup,input,events,listeners,documentHandlers,attributes};
}
test('round5 calendar overlay is modal, viewport-clamped and starts from historical business date',()=>{
  const a=calendarUI('2024-02-29');assert.equal(a.popup.modal,true);assert.match(a.popup.innerHTML,/<option selected>2024/);assert.match(a.popup.innerHTML,/value="2" selected/);assert.match(a.popup.innerHTML,/data-calendar-date="2024-02-29" aria-current/);assert.equal(a.popup.style.left,'590px');assert.equal(a.popup.style.top,'452px');assert.equal(a.input.value,'2024-02-29');
});
test('round5 calendar year/month switching, navigation and day selection emit preview updates and close',()=>{
  const a=calendarUI('2026-12-01');
  a.listeners.change({target:{matches:s=>s==='[data-calendar-year]',value:'2024'}});
  a.listeners.change({target:{matches:s=>s==='[data-calendar-month]',value:'2'}});
  assert.match(a.popup.innerHTML,/data-calendar-date="2024-02-29"/);
  a.listeners.click({target:{closest:()=>({dataset:{calendarDate:'2024-02-29'}})}});
  assert.equal(a.input.value,'2024-02-29');assert.deepEqual(a.events,['input','change']);assert.equal(a.popup.removed,true);assert.equal(a.input.focused,true);
  const b=calendarUI('2026-12-01');b.listeners.click({target:{closest:()=>({dataset:{calendarStep:'1'},hasAttribute:()=>false})}});assert.match(b.popup.innerHTML,/data-calendar-date="2027-01-01"/);
});
test('round5 calendar today and Escape preserve a single business-date field',()=>{
  const a=calendarUI('2001-01-02');a.listeners.click({target:{closest:()=>({dataset:{calendarDate:Calendar.current()}})}});assert.equal(a.input.value,Calendar.current());
  const b=calendarUI('2026-11-20');let prevented=false;b.listeners.cancel({preventDefault(){prevented=true;}});assert.equal(prevented,true);assert.equal(b.popup.removed,true);assert.equal(b.input.value,'2026-11-20');assert.deepEqual(b.events,[]);
});
test('round5 optional customer/filter dates may be cleared without changing ledger dates',()=>{
  const a=calendarUI('2026-11-20',false);assert.match(a.popup.innerHTML,/data-calendar-clear/);
  a.listeners.click({target:{closest:()=>({dataset:{},hasAttribute:name=>name==='data-calendar-clear'})}});assert.equal(a.input.value,'');assert.deepEqual(a.events,['input','change']);
  assert.doesNotMatch(calendarUI('2026-11-20',true).popup.innerHTML,/data-calendar-clear/);
});

function opening(source='transfer',code='C000101',amount=51700) { return {fundingNote:'套餐外扣除',crmStatus:'pending',code,source,amount,date:stamp,name:'第六轮虚拟客户',token:crypto.randomUUID()}; }
test('round6 atomic account opening creates active customer and first real deposit together',()=>{
  const db=C.empty(), snapshot=JSON.stringify(db), values=opening('deposit'); const next=C.openAccount(db,values);
  assert.equal(next.customers.length,1);assert.equal(next.customers[0].status,'active');assert.equal(next.customers[0].initialDate,stamp);
  assert.equal(next.entries.length,1);assert.equal(next.entries[0].initial,true);assert.equal(next.entries[0].token,values.token);assert.equal(C.summary(next,values.code).deposit,51700);
  assert.equal(JSON.stringify(db),snapshot);
  for(const change of [{amount:0},{date:'2026-02-30'},{code:'bad'},{source:'refund'},{token:''}])assert.throws(()=>C.openAccount(db,{...values,...change}));
  assert.equal(JSON.stringify(db),snapshot);assert.throws(()=>C.openAccount(next,{...values,token:crypto.randomUUID()}),/已存在/);
});
test('round6 CRM historical transfer is independent from payment and refund, then pays 249 from 517',()=>{
  const next=C.openAccount(C.empty(),opening()), e=next.entries[0], summary=C.summary(next,'C000101');
  assert.equal(summary.deposit,0);assert.equal(summary.transfer,51700);assert.equal(summary.refund,0);assert.equal(summary.balance,51700);
  assert.equal(e.type,'transfer');assert.equal(e.originalId,'');assert.equal(next.customers[0].initialDate,'');assert.equal(C.delta(e),51700);assert.equal(C.label(e),'历史余额转入');
  const spent=op(next,'debit',{items:[{...debit(24900,'ChatGPT'),package:'Plus'}]},'C000101');assert.equal(C.summary(spent,'C000101').balance,26800);
  const topped=op(spent,'deposit',{amount:10000},'C000101');assert.equal(C.summary(topped,'C000101').deposit,10000);assert.equal(C.summary(topped,'C000101').transfer,51700);
});
test('round6 transfer edits, trash, restore, audit and reversals reuse existing replay constraints',()=>{
  let db=C.openAccount(C.empty(),opening());const id=db.entries[0].id;
  db=op(db,'deposit',{amount:100000},'C000101');db=op(db,'debit',{items:[debit(24900)]},'C000101');
  const edited=H.edit(db,id,{amount:60000,date:'2026-11-20',note:'内部历史更正'});assert.equal(C.summary(edited,'C000101').transfer,60000);assert.equal(C.summary(edited,'C000101').balance,135100);assert.equal(edited.historyChanges[0].before[0].amount,51700);
  const removed=H.remove(edited,id);assert.equal(C.summary(removed,'C000101').transfer,0);assert.equal(C.summary(removed,'C000101').balance,75100);
  const restored=H.restore(removed,removed.recycleBin[0].id);assert.equal(C.summary(restored,'C000101').transfer,60000);assert.equal(C.summary(restored,'C000101').balance,135100);
  const reversed=op(restored,'reversal',{originalId:id,reason:'虚拟重复转入'},'C000101');assert.equal(C.summary(reversed,'C000101').transfer,0);assert.equal(C.delta(reversed.entries.at(-1)),-60000);
  const single=C.openAccount(C.empty(),opening()), spent=op(single,'debit',{items:[debit(24900)]},'C000101');assert.throws(()=>H.remove(spent,single.entries[0].id),/余额/);assert.throws(()=>H.edit(spent,single.entries[0].id,{amount:10000,date:stamp,note:''}),/余额/);
});
test('round6 repeated transfer warning is scoped to customer, date, amount and source, with valid repeats allowed',()=>{
  let db=C.openAccount(C.empty(),opening()), first=db.entries[0];const operation={crmStatus:'not_required',type:'transfer',code:first.code,date:first.date,amount:first.amount,channel:first.channel};
  assert.equal(C.transferDuplicates(db,operation).length,1);
  for(const change of [{type:'deposit'},{code:'C000102'},{date:'2026-11-26'},{amount:51600},{channel:'其他历史来源'}])assert.equal(C.transferDuplicates(db,{...operation,...change}).length,0);
  const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});let asked=0;a.context.confirm=message=>{asked++;assert.match(message,/相同日期、金额及来源/);return false;};assert.equal(a.test.confirmTransfer(db,operation),false);assert.equal(asked,1);
  a.context.confirm=()=>true;assert.equal(a.test.confirmTransfer(db,operation),true);
  db=op(db,'transfer',{amount:51700,channel:first.channel},first.code);assert.equal(C.summary(db,first.code).transfer,103400);
  db=op(db,'reversal',{originalId:first.id,reason:'虚拟纠错'},first.code);assert.equal(C.transferDuplicates(db,operation).length,1);
});
test('round6 transfer receipt is friendly, business-dated, amount-protected and separate from payment templates',()=>{
  const db=C.openAccount(C.empty(),opening()), e=db.entries[0], receipt=R.create(db,e.code,e.id);
  assert.match(receipt,/^【2026年11月25日】/);assert.match(receipt,/历史剩余费用：¥517.00/);assert.match(receipt,/当前账户余额：¥517.00/);assert.match(receipt,/后续消费可直接从余额中抵扣/);
  assert.doesNotMatch(receipt,/预存款已到账|充值已到账|C000101|备用金|UUID|原 CRM|内部|流水编号/);assert.equal(R.check(db,e.code,e.id,receipt).ok,true);
  for(const text of [receipt.replace('25日','24日'),receipt.replace('517.00','518.00'),receipt+'\n'+e.id,receipt+'\n内部备注：禁止发送'])assert.equal(R.check(db,e.code,e.id,text).ok,false);
  const spent=op(db,'debit',{items:[debit(24900)]},e.code);const historical=R.create(spent,e.code,e.id);assert.match(historical,/历史剩余费用：¥517.00/);assert.match(historical,/当前账户余额：¥268.00/);assert.equal(R.check(spent,e.code,e.id,historical).ok,true);
});
test('round6 old/new JSON, recycle snapshots and Excel preserve separate payment/transfer totals',async()=>{
  const {db:old}=example(), snapshot=JSON.stringify(old);assert.deepEqual(H.validate(clone(old)),old);assert.deepEqual(H.merge(C.empty(),clone(old)),old);
  let db=C.openAccount(old,opening());db=H.edit(db,db.entries.at(-1).id,{amount:60000,date:stamp,note:'虚拟修正'});db=H.remove(db,db.entries.at(-1).id);
  const roundtrip=H.merge(C.empty(),clone(db));assert.deepEqual(roundtrip,db);assert.deepEqual(H.merge(roundtrip,clone(db)),db);assert.equal(JSON.stringify(old),snapshot);
  db=H.restore(roundtrip,roundtrip.recycleBin[0].id);const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db),zy_kb_ledger_entries_v1:'财务账原值'});a.test.setSelected('C000101');a.test.workbook('customer');
  const wb=a.exported().wb;assert.equal(wb.账户汇总[0].累计预存,0);assert.equal(wb.账户汇总[0].累计历史转入,600);assert.equal(wb.资金流水[0].类型,'历史余额转入');assert.equal(wb.资金流水[0].资金变动,600);
  await a.test.action('backup');assert.deepEqual((await a.download()).reserve,db);assert.equal(a.values.get('zy_kb_ledger_entries_v1'),'财务账原值');
});
test('round6 new-customer submit atomically commits and opens exact saved receipt, failures leave no partial account',async()=>{
  const a=ui({knowledge:'保留知识库',zy_kb_ledger_entries_v1:'保留记账台'});a.test.customerDialog();const ctx=a.getDialog().reserveContext;assert.equal(ctx.type,'opening');assert.match(a.getDialog().innerHTML,/name="source"/);assert.doesNotMatch(a.getDialog().innerHTML,/name="status"/);
  const form={dataset:{reserveForm:'operation'},values:{crmStatus:'not_required',fundingNote:'套餐外扣除',code:'C000101',source:'transfer',amount:'517.00',date:stamp,name:'虚拟客户'},querySelector:()=>({disabled:false})};
  a.setDialog({reserveContext:ctx,remove(){}});a.fail(true);await a.handlers.submit[0]({target:{closest:()=>form},preventDefault(){}});assert.equal(a.values.has(a.api.KEY),false);a.fail(false);
  a.setDialog({reserveContext:ctx,remove(){}});await a.handlers.submit[0]({target:{closest:()=>form},preventDefault(){}});
  const db=a.api.read(), own=db.entries.find(e=>e.token===ctx.token);assert.equal(db.customers.length,1);assert.equal(db.entries.length,1);assert.equal(own.code,'C000101');assert.equal(a.getDialog().reserveContext.type,'receipt');assert.ok(a.getDialog().innerHTML.includes(`value="${own.id}" selected`));assert.match(a.host.innerHTML,/¥517.00/);assert.equal(a.values.get('knowledge'),'保留知识库');assert.equal(a.values.get('zy_kb_ledger_entries_v1'),'保留记账台');
  await assert.rejects(a.test.commitActive(current=>C.openAccount(current,opening('deposit','C000101'))),/已存在/);assert.equal(a.api.read().entries.length,1);
});
test('round6 existing customer funding source collection and cancelled duplicate warning cannot write',async()=>{
  const db=C.openAccount(C.empty(),opening()), a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});await a.test.action('select','C000101');a.test.operation('deposit');const ctx=a.getDialog().reserveContext;
  const form={dataset:{reserveForm:'operation'},values:{crmStatus:'not_required',fundingNote:'套餐外扣除',source:'transfer',amount:'517.00',date:stamp,note:'仅虚拟备注'},querySelector:()=>({disabled:false})};a.setDialog({reserveContext:ctx,remove(){}});
  assert.equal(a.test.collect(form).type,'transfer');assert.equal(a.test.collect(form).channel,'原 CRM 历史余额');const before=a.values.get(a.api.KEY);a.context.confirm=()=>false;await a.handlers.submit[0]({target:{closest:()=>form},preventDefault(){}});assert.equal(a.values.get(a.api.KEY),before);
  a.context.confirm=()=>true;await a.handlers.submit[0]({target:{closest:()=>form},preventDefault(){}});assert.equal(C.summary(a.api.read(),'C000101').transfer,103400);
});
test('round6 combined opening and both funding types remain isolated in test mode and clear safely',async()=>{
  const formal=C.openAccount(C.empty(),opening()), a=ui({zy_kb_customer_reserve_v1:JSON.stringify(formal),zy_kb_ledger_entries_v1:'收入不变'}), before=a.values.get(a.api.KEY);
  await a.test.action('toggle-test');await a.test.commitActive(db=>C.openAccount(db,opening('deposit')));await a.test.saveOperation({crmStatus:'not_required',type:'transfer',code:'C000101',date:stamp,amount:20000,token:crypto.randomUUID(),channel:'原 CRM 历史余额'});
  assert.equal(C.summary(a.test.read(),'C000101').balance,71700);assert.equal(C.summary(a.api.read(),'C000101').balance,51700);assert.equal(a.values.get(a.api.KEY),before);
  await a.test.action('clear-tests');assert.equal(a.test.read().entries.length,0);assert.equal(a.values.get(a.api.KEY),before);assert.equal(a.values.get('zy_kb_ledger_entries_v1'),'收入不变');
});
test('round6 main state prioritizes vertical guide before query and account/five actions after query',async()=>{
  const {db}=example(), a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.render();assert.match(a.host.innerHTML,/<details class="reserve-card reserve-guide" open>/);assert.equal((a.host.innerHTML.match(/<li>/g)||[]).length,8);assert.doesNotMatch(a.host.innerHTML,/reserve-welcome|reserve-account|reserve-history-list|data-reserve-receipt|reserve-maintenance-body/);
  await a.test.action('select','C000001');assert.match(a.host.innerHTML,/<details class="reserve-card reserve-guide">/);assert.match(a.host.innerHTML,/查看操作指南/);assert.match(a.host.innerHTML,/累计历史转入/);assert.match(a.host.innerHTML,/data-reserve-action="edit"/);
  const operations=a.host.innerHTML.match(/<section class="reserve-operations"[\s\S]*?<\/section>/)[0];assert.equal((operations.match(/<button /g)||[]).length,5);assert.match(operations,/资金转入/);assert.doesNotMatch(operations,/追加预存/);
  const css=fs.readFileSync(require.resolve('../css/reserve.css'),'utf8');assert.match(css,/\.reserve-page \.reserve-maintenance-launcher[^}]*position:fixed[^}]*right:20px[^}]*bottom:20px[^}]*height:34px/);
});
test('round6 maintenance opens independently, disables unavailable client export and retains management functions',async()=>{
  const a=ui();a.test.render();await a.test.action('maintenance');let html=a.getDialog().innerHTML;assert.equal(a.getDialog().reserveContext.type,'maintenance');assert.match(html,/data-reserve-action="excel-customer"[^>]*disabled/);assert.match(html,/需先查询/);
  for(const action of ['excel-customer','excel-balances','excel-all','backup','restore','catalog','recycle-bin','manage-tests'])assert.match(html,new RegExp(`data-reserve-action="${action}"`));
  assert.doesNotMatch(a.host.innerHTML,/data-reserve-action="excel-all"/);await a.test.action('manage-tests');assert.match(a.host.innerHTML,/测试模式/);assert.match(a.getDialog().innerHTML,/clear-tests/);assert.equal(a.values.has(a.api.KEY),false);
});
test('round6 receipt dialog defaults to recent effective operation, explicit history and balance queries stay exact',async()=>{
  const {db,order}=example(), a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});await a.test.action('select','C000001');const account=a.host.innerHTML;
  await a.test.action('open-receipts');let html=a.getDialog().innerHTML;assert.ok(html.includes(`value="${db.entries.at(-1).id}" selected`));assert.match(html,/当前账户余额查询/);assert.match(html,/\+¥250.00/);assert.doesNotMatch(html,/check-receipt|数据维护|操作指南|历史消费订单/);assert.equal(a.host.innerHTML,account);
  await a.test.action('entry-receipt',order.id);assert.ok(a.getDialog().innerHTML.includes(`value="${order.id}" selected`));a.receipt.value=a.test.receiptText(db);await a.test.action('copy');assert.match(a.clipboard(),/本次扣款：¥500.00/);
  for(const handler of a.handlers.change)await handler({target:{value:'balance',matches:s=>s==='[data-reserve-receipt-entry]'}});assert.match(a.getDialog().innerHTML,/value="balance" selected/);a.receipt.value=a.test.receiptText(db);await a.test.action('copy');assert.match(a.clipboard(),/当前账户余额：¥17,750.00/);assert.doesNotMatch(a.clipboard(),/本次扣款/);
  await a.test.action('close');assert.equal(a.host.innerHTML,account);
});
test('round6 binary XLSX roundtrip preserves transfer type and numeric totals with the bundled library',()=>{
  const XLSX=require('../vendor/ledger-import/xlsx-0.20.3.min.js'),db=C.openAccount(C.empty(),opening());
  const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected('C000101');a.test.workbook('all');const sheets=a.exported().wb, wb=XLSX.utils.book_new();
  for(const [name,rows] of Object.entries(sheets))XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(rows),name);
  const binary=XLSX.write(wb,{type:'buffer',bookType:'xlsx'}), restored=XLSX.read(binary,{type:'buffer'}), totals=XLSX.utils.sheet_to_json(restored.Sheets.账户汇总), entries=XLSX.utils.sheet_to_json(restored.Sheets.资金流水);
  assert.equal(totals[0].累计预存,0);assert.equal(totals[0].累计历史转入,517);assert.equal(totals[0].当前余额,517);assert.equal(entries[0].类型,'历史余额转入');assert.equal(entries[0].资金变动,517);assert.equal(entries[0].业务日期,stamp);
});
test('round6 concurrent account creation cannot commit an unfunded account or duplicate first operation',async()=>{
  const a=ui(), values=opening('deposit');const results=await Promise.allSettled([a.test.commitActive(db=>C.openAccount(db,values)),a.test.commitActive(db=>C.openAccount(db,values))]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);assert.equal(a.api.read().customers.length,1);assert.equal(a.api.read().entries.length,1);assert.equal(C.summary(a.api.read(),'C000101').balance,51700);
  const before=a.values.get(a.api.KEY);await assert.rejects(a.test.commitActive(db=>C.openAccount(db,{...opening('transfer','C000102'),amount:0})));assert.equal(a.values.get(a.api.KEY),before);assert.equal(a.api.read().customers.some(c=>c.code==='C000102'),false);
});

function v7(cycle='年付',account='example@qq.com') {
  let db=op(customer(),'deposit',{amount:1800000});
  db=op(db,'debit',{items:[{product:'ChatGPT',package:'Pro 100',billingCycle:cycle,serviceAccount:account,quantity:1,amount:1197600}]});
  return {db,e:db.entries.at(-1)};
}
for(const cycle of C.CYCLES) test(`round7 cycle ${cycle} saves independently and matches only its configured price`,()=>{
  const {db,e}=v7(cycle); assert.equal(e.billingCycle,cycle); assert.equal(e.after,602400);
  const priced=C.catalog(db,C.CYCLES.map((c,i)=>({product:'ChatGPT',package:'Pro 100',period:c,price:(i+1)*12345})));
  assert.equal(C.referencePrice(priced,'ChatGPT','Pro 100',cycle),(C.CYCLES.indexOf(cycle)+1)*12345);
  assert.match(R.create(db,e.code,e.id),new RegExp(cycle+'套餐'));
});
test('round7 unknown legacy reference cycles never assume monthly or multiply prices',()=>{
  const db=C.catalog(C.empty(),[{product:'ChatGPT',package:'Pro 100',period:'30天',price:99900}]);
  for(const c of C.CYCLES) assert.equal(C.referencePrice(db,'ChatGPT','Pro 100',c),undefined);
  const {db:next,e}=v7('半年付');assert.equal(e.amount,1197600);assert.equal(C.summary(next,e.code).balance,602400);
});
test('round7 price replacement requires confirmation and cancellation preserves manual amount',()=>{
  const db=C.catalog(op(customer(),'deposit',{amount:1800000}),[{product:'ChatGPT',package:'Plus',period:'月付',price:99900}]);
  const {a,nodes}=priceForm(db);let prompts=0;a.context.confirm=()=>{prompts++;return false;};
  nodes.amount.value='239.00';a.test.syncSinglePrice();assert.equal(prompts,1);assert.equal(nodes.amount.value,'239.00');
  a.context.confirm=()=>true;a.test.syncSinglePrice();assert.equal(nodes.amount.value,'999.00');
  nodes.cycle.value='年付';a.test.syncSinglePrice();assert.equal(nodes.amount.value,'');assert.match(nodes.hint.textContent,/手动填写/);
});
test('round7 account trims outer spaces; multiple purchases never share mutable account state',()=>{
  let {db,e}=v7('年付','  example@qq.com  ');assert.equal(e.serviceAccount,'example@qq.com');
  db=op(db,'debit',{items:[{...debit(10000),billingCycle:'月付',serviceAccount:'second-account'}]});
  assert.equal(db.entries[1].serviceAccount,'example@qq.com');assert.equal(db.entries[2].serviceAccount,'second-account');
  assert.doesNotMatch(R.create(db,e.code,e.id),/second-account/);
});
test('round7 account rejects multiline, financial copy, passwords and internal identifiers',()=>{
  for(const account of ['abc\n本次扣款：1','abc\rdef','abc\u2028def','余额6024','内部备注','密码123','验证码123','订单123','C000001',crypto.randomUUID(),'account:other','abc 123']) assert.throws(()=>v7('年付',account),/对应账号/);
  assert.throws(()=>v7('周付'),/周期/);
});
test('round7 exact simplified receipt, actual date once, no redundant balances and direct clipboard',async()=>{
  const {db,e}=v7(),text=R.create(db,e.code,e.id);
  assert.equal(text,`【2026年11月25日】\n\n您好，本次服务费用已从您的账户余额中扣除。\n\n消费项目：ChatGPT Pro 100 / 年付套餐\n对应账号：example@qq.com\n本次扣款：¥11,976.00\n扣款后余额：¥6,024.00\n\n请核对，如有疑问请联系我们。`);
  assert.equal((text.match(/【/g)||[]).length,1);assert.doesNotMatch(text,/扣款前余额|当前账户余额/);
  const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected(e.code);await a.test.action('entry-receipt',e.id);a.receipt.value=text;await a.test.action('copy');assert.equal(a.clipboard(),text);assert.match(a.copyStatus.textContent,/已复制/);
});
test('round7 tampered account, cycle, amount, unregistered account or appended text cannot copy',()=>{
  const {db,e}=v7(),text=R.create(db,e.code,e.id);
  for(const value of [text.replace('example@qq.com','other@qq.com'),text.replace('年付','月付'),text.replace('11,976','11,977'),text+'\n对应账号：other@qq.com',text+'\nother@qq.com',text.replace('对应账号：example@qq.com\n',''),text+'\n密码：secret']) assert.equal(R.check(db,e.code,e.id,value).ok,false,value);
});
test('round7 optional account omitted, old entries without new fields and period still load without inference',()=>{
  const {db,e}=v7('月付','');let text=R.create(db,e.code,e.id);assert.doesNotMatch(text,/对应账号/);assert.equal(R.check(db,e.code,e.id,text).ok,true);
  delete e.billingCycle;delete e.serviceAccount;delete e.period;e.note='example@qq.com';H.validate(db);
  text=R.create(db,e.code,e.id);assert.match(text,/消费项目：ChatGPT Pro 100\n/);assert.doesNotMatch(text,/月付|对应账号/);assert.equal(R.check(db,e.code,e.id,text).ok,true);
});
test('round7 historical edit keeps original actual price, snapshots metadata, and validates linked refund cap',()=>{
  const {db,e}=v7();const priced=C.catalog(db,[{product:e.product,package:e.package,period:'年付',price:100}]);
  const values={amount:e.amount,date:e.date,product:e.product,package:e.package,billingCycle:'季付',serviceAccount:'new@qq.com',note:''};
  const next=H.edit(priced,e.id,values);assert.equal(next.entries[1].amount,1197600);assert.equal(next.historyChanges[0].before[0].serviceAccount,'example@qq.com');assert.equal(next.historyChanges[0].before[0].billingCycle,'年付');
  const refunded=op(next,'refund',{originalId:e.id,amount:50000,reason:'套餐异常'});assert.throws(()=>H.edit(refunded,e.id,{...values,amount:49999}),/超过/);assert.equal(refunded.entries[2].originalId,e.id);
});
test('round7 recycle restore and JSON merge preserve new fields and unchanged identities',()=>{
  const {db,e}=v7();const deleted=H.remove(db,e.id);assert.equal(deleted.recycleBin[0].entries[0].serviceAccount,e.serviceAccount);
  const imported=H.merge(C.empty(),JSON.parse(JSON.stringify(deleted))),restored=H.restore(imported,deleted.recycleBin[0].id);
  assert.deepEqual(restored.entries[1],e);assert.equal(C.summary(restored,e.code).balance,602400);
});
test('round7 account filter and compact history use per-entry account, cycle and safe escaping',()=>{
  const {db,e}=v7(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected(e.code);a.test.setFilters({serviceAccount:'EXAMPLE@'});assert.deepEqual(a.test.filtered(db).map(r=>r.id),[e.id]);a.test.render();assert.match(a.host.innerHTML,/年付套餐/);assert.match(a.host.innerHTML,/reserve-service-account/);assert.match(a.host.innerHTML,/title="example@qq.com"/);a.test.setFilters({serviceAccount:'missing'});assert.equal(a.test.filtered(db).length,0);
});
test('round7 Excel per-customer and all entries keep cycle and account columns; balance summary excludes account',()=>{
  const {db,e}=v7('年付','=1+1'),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected(e.code);
  for(const scope of ['customer','all']) { a.test.workbook(scope);const wb=a.exported().wb;assert.equal(wb['资金流水'][1].套餐周期,'年付');assert.equal(wb['资金流水'][1].对应账号,'=1+1');assert.equal(wb['账户汇总'][0].对应账号,undefined); }
  const ctx=vm.createContext({console,setTimeout,Uint8Array,ArrayBuffer,TextDecoder,TextEncoder});vm.runInContext(fs.readFileSync(require.resolve('../vendor/ledger-import/xlsx-0.20.3.min.js'),'utf8'),ctx);const X=ctx.XLSX,wb=X.utils.book_new();X.utils.book_append_sheet(wb,X.utils.json_to_sheet(a.exported().wb['资金流水']),'资金流水');const loaded=X.read(X.write(wb,{type:'array',bookType:'xlsx'}),{type:'array'});const sheet=loaded.Sheets['资金流水'];const cell=Object.values(sheet).find(c=>c?.v==='=1+1');assert.equal(cell.t,'s');assert.equal(cell.f,undefined);
});
test('round7 combined knowledge backup roundtrip carries per-order metadata',async()=>{
  const {db,e}=v7(),a=integrated(db);a.context.exportData();assert.equal(a.exported().reserve.entries[1].billingCycle,'年付');const target=integrated(undefined,a.exported());await target.import();assert.equal(target.api.read().entries[1].serviceAccount,e.serviceAccount);
});
test('round7 formal/test isolation and test edit retain new fields',async()=>{
  const {db,e}=v7(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)}),before=a.values.get(a.api.KEY);a.test.switchMode(true);await a.test.commitActive(()=>db);await a.test.commitActive(current=>T.edit(current,e.id,{amount:e.amount,date:e.date,note:'',billingCycle:'半年付',serviceAccount:'test-only@qq.com'}));assert.equal(a.values.get(a.api.KEY),before);assert.equal(a.test.read().entries[1].serviceAccount,'test-only@qq.com');a.test.switchMode(false);assert.equal(a.test.read().entries[1].billingCycle,'年付');
});
test('round7 debit form order, monthly default, guide and refund options expose registered fields',()=>{
  const {db,e}=v7(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected(e.code);a.test.operation('debit');const html=a.getDialog().innerHTML;const names=['product','package','billingCycle','amount','serviceAccount','date','note'];let pos=-1;for(const name of names){const next=html.indexOf(`name="${name}"`);assert.ok(next>pos,name);pos=next;}assert.match(html,/<option selected>月付/);assert.equal((html.match(/name="billingCycle"/g)||[]).length,1);a.test.operation('refund');assert.match(a.getDialog().innerHTML,/年付套餐 · example@qq.com/);
});

test('round7 registered email containing a field-name substring stays public; additional secrets remain blocked',()=>{
  for(const account of ['token@example.com','createdAt@example.com','UUID@example.com']) {
    const {db,e}=v7('年付',account),text=R.create(db,e.code,e.id);
    assert.equal(R.check(db,e.code,e.id,text).ok,true);
    assert.equal(R.check(db,e.code,e.id,text+'\n内部订单编号：secret').ok,false);
  }
});

// V8: explicit choices, optional legacy fields and operation-level CRM metadata.
test('V8 customer choice is required for new accounts; legacy reads do not migrate',()=>{
  assert.throws(()=>C.customer(C.empty(),{code:'C000001'}),/请选择资金说明/);
  const {db}=example(), legacy=clone(db); delete legacy.customers[0].fundingNote;
  legacy.entries.forEach(e=>delete e.crmStatus); const raw=JSON.stringify(legacy);
  const a=ui({zy_kb_customer_reserve_v1:raw});a.test.setSelected('C000001');a.test.render();
  assert.match(a.host.innerHTML,/资金说明：未设置/);assert.match(a.host.innerHTML,/CRM：未设置/);
  a.test.workbook('all');assert.equal(a.exported().wb['资金流水'][0].CRM状态,'未设置');
  assert.equal(op(legacy,'deposit',{amount:100,crmStatus:'pending'}).entries.at(-1).crmStatus,'pending');
  assert.equal(C.customer(legacy,{...legacy.customers[0],edit:true,fundingNote:'套餐外扣除'}).customers[0].fundingNote,'套餐外扣除');
  assert.equal(a.values.get(a.api.KEY),raw);assert.deepEqual(H.merge(C.empty(),legacy),legacy);
});
test('V8 editing customer labels retains notes and all money, refund and receipt behavior',()=>{
  const {db,order}=example(), before=R.create(db,'C000001',order.id);
  const next=C.customer(db,{...db.customers[0],edit:true,fundingNote:'套餐外扣除'});
  assert.equal(next.customers[0].name,db.customers[0].name);assert.deepEqual(next.entries,db.entries);
  assert.deepEqual(C.summary(next,'C000001'),C.summary(db,'C000001'));assert.equal(C.refunded(next,order.id),25000);
  assert.equal(R.create(next,'C000001',order.id),before);
  const log=JSON.parse(next.logs.at(-1).detail);assert.equal(log.before.fundingNote,'已有套餐内扣除');assert.equal(log.after.fundingNote,'套餐外扣除');
  const a=ui({zy_kb_customer_reserve_v1:JSON.stringify(next)});a.test.setSelected('C000001');a.test.render();assert.match(a.host.innerHTML,/资金说明：套餐外扣除/);assert.match(a.host.innerHTML,/名称或备注：虚拟验收客户/);
});
test('V8 every money creation requires pending or not_required; completion cannot be forged on creation',()=>{
  const {db,order}=example();
  const cases=[{type:'deposit',amount:100},{type:'transfer',amount:100},{type:'debit',items:[debit(100)]},{type:'refund',originalId:order.id,amount:100,reason:'虚拟原因'},{type:'withdrawal',amount:100,channel:'虚拟渠道'}];
  for(const props of cases) {
    for(const crmStatus of [undefined,'','completed','bad',null]) assert.throws(()=>C.post(db,{code:order.code,date:stamp,token:C.uid(),...props,crmStatus}),/请选择是否需要录入 CRM/);
    for(const crmStatus of ['pending','not_required']) assert.equal(C.post(db,{code:order.code,date:stamp,token:C.uid(),...props,crmStatus}).entries.at(-1).crmStatus,crmStatus);
  }
});
test('V8 opening choices are atomic and independent of source or customer funding note',()=>{
  const db=C.empty(),raw=JSON.stringify(db);
  for(const fundingNote of C.FUNDING_NOTES) for(const source of ['deposit','transfer']) for(const crmStatus of ['pending','not_required']) {
    const values={...opening(source),fundingNote,crmStatus}, next=C.openAccount(db,values);
    assert.equal(next.customers[0].fundingNote,fundingNote);assert.equal(next.entries[0].crmStatus,crmStatus);
    for(const bad of [{fundingNote:undefined},{crmStatus:undefined},{crmStatus:'completed'},{amount:0}])assert.throws(()=>C.openAccount(db,{...values,...bad}));
  }
  assert.equal(JSON.stringify(db),raw);
});
test('V8 new forms never preselect CRM and invalid collection retains input',()=>{
  const {db}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)});a.test.setSelected('C000001');
  for(const type of ['deposit','debit','refund','withdrawal']) {
    a.test.operation(type);const html=a.getDialog().innerHTML;
    assert.match(html,/是否需要录入 CRM/);assert.match(html,/<option value="">请选择是否需要录入 CRM<\/option>/);assert.doesNotMatch(html,/<option value="(?:pending|not_required)" selected/);
    const form={values:{amount:'1.23',date:stamp,note:'保留草稿',product:'Claude',package:'Pro'}};const original=clone(form.values);
    assert.throws(()=>a.test.collect(form),/请选择是否需要录入 CRM/);assert.deepEqual(form.values,original);
  }
  a.test.customerDialog();assert.match(a.getDialog().innerHTML,/请选择资金说明/);assert.match(a.getDialog().innerHTML,/请选择是否需要录入 CRM/);
});
test('V8 status completion and all corrections audit exact before/after without money changes',()=>{
  const {db,order}=example();let next=H.setCRM(db,order.id,'pending');
  next=H.setCRM(next,order.id,'completed',true);assert.equal(next.entries.find(e=>e.id===order.id).crmStatus,'completed');assert.ok(next.entries.find(e=>e.id===order.id).crmCompletedAt);
  next=H.setCRM(next,order.id,'pending');assert.equal(next.entries.find(e=>e.id===order.id).crmCompletedAt,undefined);
  next=H.setCRM(next,order.id,'not_required');
  assert.equal(next.entries.length,db.entries.length);assert.deepEqual(C.summary(next,order.code),C.summary(db,order.code));
  next.entries.forEach((e,i)=>{const row=clone(e);delete row.crmStatus;delete row.crmCompletedAt;const original=clone(db.entries[i]);delete original.crmStatus;assert.deepEqual(row,original);});
  const logs=next.logs.filter(l=>l.action==='修改 CRM 状态');assert.equal(logs.length,4);assert.equal(next.historyChanges.length,4);
  assert.deepEqual(logs.map(l=>[JSON.parse(l.detail).before,JSON.parse(l.detail).after]),[['无需录入','待录入'],['待录入','已录入'],['已录入','待录入'],['待录入','无需录入']]);
  assert.equal(H.setCRM(next,order.id,'not_required'),next);assert.throws(()=>H.setCRM(next,order.id,'completed',true),/请先/);assert.throws(()=>H.setCRM(next,order.id,'completed'),/请先/);
});
test('V8 legacy unset status can be corrected explicitly without guessing',()=>{
  const {db,order}=example();db.entries.forEach(e=>delete e.crmStatus);
  assert.equal(C.crmLabel(db.entries.find(e=>e.id===order.id)),'未设置');
  for(const status of ['pending','not_required']) {const next=H.setCRM(db,order.id,status);assert.equal(next.entries.find(e=>e.id===order.id).crmStatus,status);assert.equal(JSON.parse(next.logs.at(-1).detail).before,'未设置');}
});
test('V8 multi-item operations stay consistent and independent operations and refunds stay separate',()=>{
  let db=op(customer(),'deposit',{amount:100000});db=op(db,'debit',{items:[debit(10000),debit(20000)]});
  const group=db.entries.slice(1);db=op(db,'debit',{items:[debit(5000)]});const other=db.entries.at(-1);other.batchId=group[0].batchId;assert.doesNotThrow(()=>H.validate(db));
  db=op(db,'refund',{originalId:group[0].id,amount:1000,reason:'虚拟退款',crmStatus:'pending'});const refund=db.entries.at(-1);
  db=H.setCRM(db,group[1].id,'pending');db=H.setCRM(db,group[0].id,'completed',true);
  const rows=group.map(e=>db.entries.find(row=>row.id===e.id));assert.equal(rows[0].crmCompletedAt,rows[1].crmCompletedAt);assert.ok(rows.every(e=>e.crmStatus==='completed'));
  assert.equal(db.entries.find(e=>e.id===other.id).crmStatus,'not_required');assert.equal(db.entries.find(e=>e.id===refund.id).crmStatus,'pending');
  const invalid=clone(db);invalid.entries[2].crmStatus='pending';delete invalid.entries[2].crmCompletedAt;assert.throws(()=>H.validate(invalid),/批次 CRM 状态矛盾/);
});
test('V8 status changes use storage locks and snapshots; failures and concurrent changes preserve saved state',async()=>{
  const {db,order}=example(),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(db)}),raw=a.values.get(a.api.KEY);
  a.fail(true);await assert.rejects(a.test.commitActive(current=>H.setCRM(current,order.id,'pending'),raw),/quota/);assert.equal(a.values.get(a.api.KEY),raw);a.fail(false);
  const first=a.test.commitActive(current=>H.setCRM(current,order.id,'pending'),raw);
  await assert.rejects(a.test.commitActive(current=>H.setCRM(current,order.id,'not_required'),raw),/正在保存/);await first;
  await assert.rejects(a.test.commitActive(current=>H.setCRM(current,order.id,'completed',true),raw),/其他窗口/);
  assert.equal(a.api.read().entries.length,db.entries.length);assert.equal(a.clipboard(),undefined);
});
test('V8 editing, reversal, recycling and restoration retain labels and completed CRM data',()=>{
  let {db,order}=example();db=H.setCRM(H.setCRM(db,order.id,'pending'),order.id,'completed',true);
  const row=clone(db.entries.find(e=>e.id===order.id));
  db=H.edit(db,order.id,{amount:row.amount,date:row.date,note:row.note});assert.deepEqual(db.entries.find(e=>e.id===order.id),row);
  db=H.remove(db,order.id);assert.deepEqual(db.recycleBin[0].entries.find(e=>e.id===order.id),row);
  db=H.restore(db,db.recycleBin[0].id);assert.deepEqual(db.entries.find(e=>e.id===order.id),row);
  const refund=db.entries.find(e=>e.type==='refund');db=op(db,'reversal',{originalId:refund.id,reason:'虚拟冲正'});db=op(db,'reversal',{originalId:order.id,reason:'虚拟冲正'});
  assert.deepEqual(db.entries.find(e=>e.id===order.id),row);assert.equal(db.entries.at(-1).crmStatus,undefined);
  assert.equal(db.customers[0].fundingNote,'已有套餐内扣除');
});
test('V8 JSON roundtrip and duplicate restore preserve metadata and audit; conflicts are rejected atomically',()=>{
  const {db,order}=example(), changed=H.setCRM(db,order.id,'pending'), removed=H.remove(changed,order.id);
  for(const source of [changed,removed]) {const next=H.merge(C.empty(),clone(source));assert.deepEqual(next,source);assert.deepEqual(H.merge(next,clone(source)),next);}
  assert.throws(()=>H.merge(db,changed),/冲突/);assert.equal(db.entries.find(e=>e.id===order.id).crmStatus,'not_required');
});
test('V8 invalid enums, incompatible completion times and archived state contradictions reject backups',()=>{
  const {db,order}=example();
  for(const bad of ['bad','',null,'__proto__']) {const copy=clone(db);copy.customers[0].fundingNote=bad;assert.throws(()=>H.merge(C.empty(),copy),/资金说明/);}
  for(const patch of [{crmStatus:'bad'},{crmStatus:null},{crmStatus:'completed'},{crmCompletedAt:stamp},{crmStatus:'completed',crmCompletedAt:'bad'}]) {
    const copy=clone(db);Object.assign(copy.entries[1],patch);assert.throws(()=>H.validate(copy),/CRM/);
    const removed=H.remove(db,order.id);Object.assign(removed.recycleBin[0].entries[0],patch);assert.throws(()=>H.validate(removed),/CRM/);
    const edited=H.edit(db,order.id,{amount:order.amount,date:order.date});Object.assign(edited.historyChanges[0].before[0],patch);assert.throws(()=>H.validate(edited),/CRM/);
  }
  let multi=op(op(customer(),'deposit',{amount:100000}),'debit',{items:[debit(100),debit(200)]});multi=H.remove(multi,multi.entries[1].id);multi.recycleBin[0].entries[0].crmStatus='pending';assert.throws(()=>H.validate(multi),/批次 CRM/);
});
test('V8 actual Excel binary contains labels, CRM statuses and completion time as distinct text columns',()=>{
  const {db,order}=example(),next=H.setCRM(H.setCRM(db,order.id,'pending'),order.id,'completed',true),a=ui({zy_kb_customer_reserve_v1:JSON.stringify(next)});
  const XLSX=require('../vendor/ledger-import/xlsx-0.20.3.min.js');let binary;
  a.context.XLSX={...XLSX,writeFile:wb=>{binary=XLSX.write(wb,{type:'buffer',bookType:'xlsx'});}};a.test.workbook('all');
  const wb=XLSX.read(binary,{type:'buffer'}),customers=XLSX.utils.sheet_to_json(wb.Sheets['账户汇总']),rows=XLSX.utils.sheet_to_json(wb.Sheets['资金流水']);
  assert.equal(customers[0].资金说明,'已有套餐内扣除');const e=rows.find(e=>e.流水编号===order.id);assert.equal(e.CRM状态,'已录入');assert.equal(e.CRM完成时间,next.entries[1].crmCompletedAt);assert.equal(e.业务日期,stamp);assert.equal(e.资金说明,'已有套餐内扣除');assert.equal(e.资金变动,-500);
});
test('V8 internal metadata stays out of unchanged V7 receipts and copy rejects injected fields',()=>{
  let {db,order}=example();const before=db.entries.map(e=>R.create(db,e.code,e.id));db=H.setCRM(H.setCRM(db,order.id,'pending'),order.id,'completed',true);
  db.entries.forEach((e,i)=>{const receipt=R.create(db,e.code,e.id);assert.equal(receipt,before[i]);assert.equal(R.check(db,e.code,e.id,receipt).ok,true);assert.doesNotMatch(receipt,/CRM|资金说明|已有套餐内扣除|待录入|已录入/);});
  const e=db.entries[0],receipt=R.create(db,e.code,e.id);for(const internal of ['资金说明：已有套餐内扣除','CRM：已录入','crmStatus: pending','无需录入','CRM 完成时间']) assert.equal(R.check(db,e.code,e.id,receipt+'\n\n'+internal).ok,false);
});
test('V8 formal and test CRM state and audit remain isolated and test clear preserves formal bytes',async()=>{
  const {db,order}=example(),raw=JSON.stringify(db),a=ui({zy_kb_customer_reserve_v1:raw,zy_kb_customer_reserve_test_v1:raw});
  a.test.switchMode(true);await a.test.commitActive(current=>H.setCRM(current,order.id,'pending'));assert.equal(a.values.get(a.api.KEY),raw);
  await a.test.action('clear-tests');assert.equal(a.values.get(a.api.KEY),raw);assert.equal(a.test.read().entries.length,0);
});
test('V8 maximum legacy batch records a complete parseable audit and preserves each item',()=>{
  let db=op(customer(),'deposit',{amount:100000});db=op(db,'debit',{items:Array.from({length:100},()=>debit(100))});
  db=H.setCRM(db,db.entries[1].id,'pending');const detail=JSON.parse(db.logs.at(-1).detail);
  assert.equal(detail.batchId,db.entries[1].batchId);assert.equal(detail.token,db.entries[1].token);assert.equal(db.historyChanges[0].before.length,100);assert.ok(db.entries.slice(1).every(e=>e.crmStatus==='pending'));
  db=H.setCRM(db,db.entries[1].id,'completed',true);assert.equal(new Set(db.entries.slice(1).map(e=>e.crmCompletedAt)).size,1);assert.doesNotThrow(()=>H.merge(C.empty(),clone(db)));
  for(const bad of ['{',JSON.stringify({token:'x',batchId:'x',type:'debit',before:'bad',after:'pending',at:stamp})]) {const copy=clone(db);copy.logs.at(-1).detail=bad;assert.throws(()=>H.validate(copy),/CRM 状态审计/);}
});
test('V8 CRM guard preserves legitimate V7 public product and account wording',()=>{
  let db=op(customer(),'deposit',{amount:100000});db=op(db,'debit',{items:[{...debit(100),'product':'CRM 服务',serviceAccount:'crm@example.invalid'}]});
  const e=db.entries.at(-1),text=R.create(db,e.code,e.id);assert.equal(R.check(db,e.code,e.id,text).ok,true);assert.match(text,/CRM 服务/);assert.match(text,/crm@example.invalid/);
});
test('V8 composite knowledge backup and test JSON preserve completed state, labels and audit',async()=>{
  const {db,order}=example(),source=H.setCRM(H.setCRM(db,order.id,'pending'),order.id,'completed',true);
  const a=integrated(source);a.context.exportData();const backup=a.exported();assert.deepEqual(backup.reserve,source);
  const fresh=integrated(undefined,backup);await fresh.import();assert.deepEqual(clone(fresh.api.read()),source);
  await a.test.action('toggle-test');await a.test.commitActive(()=>source);await a.test.action('backup');const testBackup=await a.download();assert.equal(testBackup.backupType,'zy-kb-customer-reserve-test-backup');assert.deepEqual(testBackup.reserve,source);
});
