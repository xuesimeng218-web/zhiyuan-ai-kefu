/* Independent append-only customer reserve ledger. Amounts are integer cents. */
(function (root) {
  'use strict';
  const FUNDING_NOTES = ['已有套餐内扣除', '套餐外扣除'];
  const CRM = { pending: '待录入', not_required: '无需录入', completed: '已录入' };
  const crmLabel = e => CRM[e.crmStatus] || '未设置';
  function validateCRM(e) {
    if (e.crmStatus !== undefined && !Object.hasOwn(CRM,e.crmStatus)) fail('CRM 状态无效');
    if (e.crmStatus === 'completed' ? !timeOK(e.crmCompletedAt) : e.crmCompletedAt !== undefined) fail('CRM 完成时间与状态不一致');
  }
  function validateCRMGroups(rows) {
    const groups = new Map();
    for (const e of rows) {
      validateCRM(e);
      const key=JSON.stringify([e.code,e.type,e.token,e.batchId]);
      const state=JSON.stringify([e.crmStatus ?? null,e.crmCompletedAt ?? null]);
      if(groups.has(key) && groups.get(key)!==state) fail('同一业务批次 CRM 状态矛盾');
      groups.set(key,state);
    }
  }
  function crmChoice(value) {
    if (!['pending','not_required'].includes(value)) fail('请选择是否需要录入 CRM');
    return value;
  }
  const CYCLES = ['月付','季付','半年付','年付'];
  const cycleOf = row => row.billingCycle !== undefined ? row.billingCycle : (CYCLES.includes(row.period) ? row.period : '');
  const itemLabel = row => `${row.product} ${row.package}` + (cycleOf(row) ? ` / ${cycleOf(row)}套餐` : '');
  const accountOK = value => typeof value === 'string' && value.length <= 200 && (value === '' || /^[\p{L}\p{N}_.@+\-=]+$/u.test(value)) && !/备用金|密码|验证码|内部|余额|金额|订单|备注|C\d{6}|[0-9a-f]{8}-[0-9a-f-]{27}/i.test(value);
  function validateService(row) {
    if (row.billingCycle !== undefined && row.billingCycle !== '' && !CYCLES.includes(row.billingCycle)) fail('套餐周期无效');
    if (row.serviceAccount !== undefined && !accountOK(row.serviceAccount)) fail('对应账号须为单行账号标识，不得含账目或内部信息');
  }
  const referencePrice = (db, product, plan, cycle) => { const rows=db.catalog.filter(c=>c.product===product && c.package===plan && cycleOf(c)===cycle && CYCLES.includes(cycle)); return rows.length===1?rows[0].price:undefined; };
  const TYPES = { transfer: '历史余额转入', deposit: '预存', debit: '套餐消费', refund: '售后退款', withdrawal: '余额退回', reversal: '错账冲正' };
  const fail = message => { throw new Error(message); };
  const clone = value => JSON.parse(JSON.stringify(value));
  const uid = () => root.crypto.randomUUID();
  const stamp = () => new Date().toISOString();
  const dateOK = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const timeOK = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const text = (value, max = 500) => typeof value === 'string' && value.length <= max;
  const moneyOK = value => Number.isSafeInteger(value) && value > 0 && value <= 100000000000;
  function cents(value) {
    const str = String(value).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(str)) fail('金额须为正数，最多两位小数');
    const [whole, decimal = ''] = str.split('.');
    const result = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
    if (!moneyOK(result)) fail('金额超出允许范围');
    return result;
  }
  const format = value => (value / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const empty = () => ({ version: 1, customers: [], entries: [], catalog: [], logs: [] });
  const effective = (db, code) => {
    const reversed = new Set(db.entries.filter(e => e.type === 'reversal').map(e => e.originalId));
    return db.entries.filter(e => e.code === code && e.type !== 'reversal' && !reversed.has(e.id));
  };
  function summary(db, code) {
    const result = { deposit: 0, transfer: 0, debit: 0, refund: 0, withdrawal: 0 };
    for (const e of effective(db, code)) result[e.type] += e.amount;
    result.net = result.debit - result.refund;
    result.balance = result.deposit + result.transfer - result.debit + result.refund - result.withdrawal;
    if (Object.values(result).some(v => !Number.isSafeInteger(v))) fail('累计金额超出安全范围');
    return result;
  }
  const refunded = (db, id) => effective(db, db.entries.find(e => e.id === id)?.code).filter(e => e.type === 'refund' && e.originalId === id).reduce((n, e) => n + e.amount, 0);
  const delta = e => ['deposit', 'transfer', 'refund'].includes(e.type) ? e.amount : ['debit', 'withdrawal'].includes(e.type) ? -e.amount : e.delta;
  const label = e => e.type === 'deposit' ? (e.initial ? '初始预存' : '追加预存') : TYPES[e.type];
  function validate(db) {
    if (!db || db.version !== 1 || !['customers', 'entries', 'catalog', 'logs'].every(k => Array.isArray(db[k]))) fail('备用金数据结构不正确');
    const codes = new Set(), ids = new Set(), tokens = new Set(), reversed = new Set();
    const replay = empty();
    for (const c of db.customers) {
      if (!c || !/^C\d{6}$/.test(c.code) || codes.has(c.code) || !text(c.name, 120) || !['active', 'paused'].includes(c.status) || !timeOK(c.createdAt) || !timeOK(c.updatedAt) || (c.initialDate && !dateOK(c.initialDate))) fail('客户编码重复或档案不完整');
      if(c.fundingNote !== undefined && !FUNDING_NOTES.includes(c.fundingNote)) fail('资金说明无效');
      codes.add(c.code);
    }
    replay.customers = db.customers;
    for (const e of db.entries) {
      if (!e || !text(e.id, 100) || !e.id || ids.has(e.id) || !text(e.token, 100) || !e.token || !codes.has(e.code) || !TYPES[e.type] || !moneyOK(e.amount) || !dateOK(e.date) || !timeOK(e.createdAt) || !text(e.note) || !text(e.channel, 120) || !text(e.reason, 200)) fail('流水编号重复、客户缺失或流水字段无效');
      if (!text(e.batchId, 100) || !e.batchId || !text(e.originalId, 100)) fail('流水批次或关联编号无效');
      if (e.type === 'withdrawal' && !e.channel.trim()) fail('余额退回必须填写实际退款渠道');
      if (e.type === 'deposit' && typeof e.initial !== 'boolean') fail('预存类型无效');
      if (tokens.has(e.token) && e.type !== 'debit') fail('操作编号重复');
      if (tokens.has(e.token) && !replay.entries.some(x => x.token === e.token && x.type === 'debit' && x.code === e.code && x.batchId === e.batchId)) fail('扣款批次冲突');
      if (e.type === 'debit' && (!text(e.product, 120) || !e.product.trim() || !text(e.package, 120) || !e.package.trim() || (e.period !== undefined && !text(e.period, 120)) || !Number.isSafeInteger(e.quantity) || e.quantity < 1 || e.quantity > 100000 || !e.batchId)) fail('套餐项目不完整');
      validateService(e);
      const before = summary(replay, e.code).balance;
      const original = replay.entries.find(x => x.id === e.originalId);
      if (e.type === 'refund') {
        if (!original || original.type !== 'debit' || original.code !== e.code || reversed.has(original.id) || !e.reason.trim()) fail('退款必须关联本客户有效消费订单并填写原因');
        if (refunded(replay, original.id) + e.amount > original.amount) fail('累计退款不能超过原订单金额');
      }
      if (e.type === 'reversal') {
        if (!original || original.code !== e.code || original.type === 'reversal' || reversed.has(original.id) || e.amount !== original.amount || e.delta !== -delta(original) || !e.reason.trim()) fail('冲正关联无效、金额不符或重复冲正');
        if (original.type === 'debit' && refunded(replay, original.id)) fail('请先冲正该订单的售后退款');
        reversed.add(original.id);
      }
      if (e.before !== before || e.after !== before + delta(e) || e.after < 0 || !Number.isSafeInteger(e.after)) fail('余额不一致或余额不足');
      ids.add(e.id); tokens.add(e.token); replay.entries.push(e);
    }
    validateCRMGroups(db.entries);
    const catalogIds = new Set();
    for (const c of db.catalog) {
      if (!c || !text(c.id, 100) || !c.id || catalogIds.has(c.id) || !text(c.product, 120) || !c.product.trim() || !text(c.package, 120) || !c.package.trim() || !text(c.period, 120) || !c.period.trim() || !moneyOK(c.price)) fail('套餐配置无效');
      validateService(c);
      catalogIds.add(c.id);
    }
    const logIds = new Set();
    for (const log of db.logs) {
      if (!log || !text(log.id, 100) || !log.id || logIds.has(log.id) || !timeOK(log.at) || !text(log.action, 100) || !text(log.code, 7) || !text(log.detail, 3000)) fail('操作日志无效');
      if(log.action==='修改 CRM 状态') {
        let d; try { d=JSON.parse(log.detail); } catch(_) { fail('CRM 状态审计格式无效'); }
        if(!d || !text(d.token,100) || !d.token || !text(d.batchId,100) || !d.batchId || !Object.hasOwn(TYPES,d.type) || d.type==='reversal' || !['未设置',...Object.values(CRM)].includes(d.before) || !Object.values(CRM).includes(d.after) || !timeOK(d.at)) fail('CRM 状态审计字段无效');
      }
      logIds.add(log.id);
    }
    return db;
  }
  function addLog(db, action, code, detail) { db.logs.push({ id: uid(), at: stamp(), action, code, detail: JSON.stringify(detail).slice(0, 3000) }); }
  function customer(db, values) {
    const next = clone(db), code = String(values.code).trim().toUpperCase();
    const existing = next.customers.find(c => c.code === code);
    if (existing && !values.edit) fail('该客户已存在，请进入已有账户');
    if (values.edit && !existing) fail('客户不存在');
    if(!existing && !FUNDING_NOTES.includes(values.fundingNote)) fail('请选择资金说明');
    const fundingNote=values.fundingNote === undefined ? existing?.fundingNote : values.fundingNote;
    const row = { ...(fundingNote !== undefined ? {fundingNote} : {}), code, name: String(values.name || '').trim(), initialDate: values.initialDate || '', status: values.status || 'active', createdAt: existing?.createdAt || stamp(), updatedAt: stamp() };
    if (existing) Object.assign(existing, row); else next.customers.push(row);
    addLog(next, existing ? '编辑客户' : '新增客户', code, { before: db.customers.find(c => c.code === code) || null, after: row });
    return validate(next);
  }
  function post(db, operation) {
    const next = clone(db), c = next.customers.find(x => x.code === operation.code);
    if (!c) fail('请先选择客户');
    if (c.status !== 'active') fail('账户已暂停，请先编辑账户状态');
    if (!operation.token || db.entries.some(e => e.token === operation.token)) fail('该操作已提交，请勿重复提交');
    if(operation.type !== 'reversal') crmChoice(operation.crmStatus);
    const items = operation.type === 'debit' ? operation.items : [operation];
    if (!Array.isArray(items) || !items.length || items.length > 100) fail('请填写 1–100 个消费项目');
    const batchId = uid();
    for (const item of items) {
      const e = { id: uid(), token: operation.token, batchId, code: c.code, type: operation.type, date: operation.date, amount: item.amount, createdAt: stamp(), note: String(item.note || operation.note || ''), channel: String(operation.channel || ''), reason: String(operation.reason || ''), originalId: operation.originalId || '' };
      if(e.type !== 'reversal') e.crmStatus=operation.crmStatus;
      if (e.type === 'debit') Object.assign(e, { product: item.product, package: item.package, period: item.period || '未记录', quantity: item.quantity, ...(item.billingCycle !== undefined ? {billingCycle:item.billingCycle} : {}), ...(item.serviceAccount !== undefined ? {serviceAccount:String(item.serviceAccount).trim()} : {}) });
      if (e.type === 'deposit') e.initial = !next.entries.some(x => x.code === c.code && x.type === 'deposit');
      if (e.type === 'reversal') {
        const original = next.entries.find(x => x.id === e.originalId);
        if (!original) fail('原流水不存在');
        e.amount = original.amount; e.delta = -delta(original);
      }
      e.before = summary(next, c.code).balance; e.after = e.before + delta(e);
      next.entries.push(e);
    }
    if (operation.type === 'deposit' && !c.initialDate) c.initialDate = operation.date;
    c.updatedAt = stamp();
    addLog(next, TYPES[operation.type], c.code, { batchId, token: operation.token });
    return validate(next);
  }
  function openAccount(db, values) {
    if (!['deposit','transfer'].includes(values.source)) fail('请选择初始资金来源');
    const code = String(values.code || '').trim().toUpperCase();
    const next = customer(db, { code, name: values.name, fundingNote:values.fundingNote, status: 'active' });
    return post(next, { type:values.source, crmStatus:values.crmStatus, code, amount:values.amount, date:values.date, token:values.token, note:values.note || '', channel:values.source === 'transfer' ? '原 CRM 历史余额' : '' });
  }
  function transferDuplicates(db, operation) {
    if (operation.type !== 'transfer') return [];
    return effective(db,operation.code).filter(e=>e.type==='transfer' && e.date===operation.date && e.amount===operation.amount && (e.channel || '原 CRM 历史余额')===(operation.channel || '原 CRM 历史余额'));
  }
  function catalog(db, rows) {
    const next = clone(db); next.catalog = rows.map(row => ({ ...row, id: row.id || uid() }));
    addLog(next, '维护套餐配置', '', { before: db.catalog, after: next.catalog }); return validate(next);
  }
  function merge(db, imported) {
    validate(db); validate(imported);
    const next = clone(db);
    for (const key of ['customers', 'entries', 'catalog', 'logs']) {
      const idKey = key === 'customers' ? 'code' : 'id';
      for (const row of imported[key]) {
        const old = next[key].find(x => x[idKey] === row[idKey]);
        if (old && JSON.stringify(old) !== JSON.stringify(row)) fail('备份与现有数据冲突：' + row[idKey] + '；未导入任何数据');
        if (!old) next[key].push(clone(row));
      }
    }
    return validate(next);
  }
  function refundAmount(amount, mode, total, used) {
    if (!moneyOK(amount)) fail('原订单金额无效');
    if (mode === 'half') return Math.floor((amount + 1) / 2);
    if (mode !== 'remaining') fail('请选择有效退款计算方式');
    if (!Number.isSafeInteger(total) || total <= 0 || total > 36500 || !Number.isSafeInteger(used) || used < 0 || used > total) fail('总服务天数须为 1–36500 的整数，已使用天数须在范围内');
    // BigInt prevents intermediate multiplication from losing precision; round half up to cents.
    const numerator = BigInt(amount) * BigInt(total - used), denominator = BigInt(total) * 2n;
    return Number((numerator + denominator / 2n) / denominator);
  }
  function receiptEntries(db, code, entryId) {
    const entry = db.entries.find(e => e.id === entryId && e.code === code);
    if (!entry) fail('请选择该客户的一笔真实资金流水生成回执');
    // Only items belonging to this exact saved operation may share a receipt.
    return db.entries.filter(e => e.code === code && e.type === entry.type && e.batchId === entry.batchId && e.token === entry.token);
  }
  function receipt(db, code, entryId) {
    if (!db.customers.some(c => c.code === code)) fail('请先选择已建立备用金账户的客户');
    const balance = summary(db, code).balance;
    if (entryId === 'balance') return `客户备用金余额\n客户编码：${code}\n当前可用余额：${format(balance)} 元`;
    const group = receiptEntries(db, code, entryId), first = group[0], last = group[group.length - 1];
    const title = label(first), names = { transfer: '转入', deposit: first.initial ? '预存' : '追加', debit: '扣款', refund: '退款', withdrawal: '退回', reversal: '冲正' };
    const name = names[first.type], amount = group.reduce((sum, e) => sum + e.amount, 0);
    const lines = [`客户备用金${title}回执`, `客户编码：${code}`, `${name}日期：${first.date}`, `操作时间：${new Date(first.createdAt).toLocaleString('zh-CN', { hour12: false })}`];
    if (first.type === 'debit') {
      group.forEach((e, i) => {
        if (group.length > 1) lines.push(`消费项目 ${i + 1}：`);
        lines.push(`产品名称：${e.product}`, `套餐名称：${e.package}`);
        if (group.length > 1) lines.push(`项目扣款金额：${format(e.amount)} 元`);
      });
    }
    if (first.type === 'refund') {
      const order = db.entries.find(e => e.id === first.originalId && e.code === code && e.type === 'debit');
      if (!order) fail('退款关联的原消费订单不存在');
      lines.push(`关联套餐：${order.product} ${order.package}`, `关联原订单：${order.id}`);
      if (first.reason) lines.push(`退款原因：${first.reason}`);
    }
    if (first.type === 'reversal') lines.push(`关联原流水：${first.originalId}`);
    lines.push(`${first.type === 'deposit' && first.initial ? '预存金额' : '本次' + name + '金额'}：${first.type === 'reversal' ? (delta(first) >= 0 ? '+' : '-') : ''}${format(amount)} 元`);
    if (first.type !== 'deposit' || !first.initial) lines.push(`${name}前余额：${format(first.before)} 元`, `${name}后余额：${format(last.after)} 元`);
    if (group.some(e => db.entries.some(r => r.type === 'reversal' && r.originalId === e.id))) lines.push('提示：本次操作包含已冲正流水，以下余额已计入冲正。');
    lines.push(`当前可用余额：${format(balance)} 元`, `流水编号：${group.map(e => e.id).join('、')}`);
    return lines.join('\n');
  }
  root.ReserveCore = { FUNDING_NOTES, CRM, crmLabel, crmChoice, validateCRM, validateCRMGroups, CYCLES, cycleOf, itemLabel, accountOK, validateService, referencePrice, TYPES, empty, cents, format, uid, validate, customer, post, openAccount, transferDuplicates, catalog, merge, summary, effective, refunded, delta, label, refundAmount, receiptEntries, receipt, dateOK };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ReserveCore;
})(globalThis);
