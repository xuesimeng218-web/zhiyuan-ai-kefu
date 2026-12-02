/* Customer-facing text only; money and operation linkage come from the existing ledger. */
(function (root) {
  'use strict';
  const C = root.ReserveCore;
  const dateLabel = date => { const [y, m, d] = date.split('-'); return `【${y}年${Number(m)}月${Number(d)}日】`; };
  function model(db, code, entryId, balanceOnly = false) {
    const entries = C.receiptEntries(db, code, entryId), first = entries[0], last = entries[entries.length - 1];
    if (entries.some(e => e.date !== first.date)) throw new Error('该操作的业务日期不一致，请先核对流水');
    const current = C.summary(db, code).balance, amount = entries.reduce((sum, e) => sum + e.amount, 0);
    const money = value => '¥' + C.format(value), date = dateLabel(first.date);
    let greeting, fields;
    if (balanceOnly) { greeting = '您好，您的当前账户余额如下。'; fields = [['当前账户余额', money(current)]]; }
    else if (first.type === 'transfer') {
      greeting = '历史剩余费用转入您的账户。'; fields = [['历史剩余费用', money(amount)], ['当前账户余额', money(current)]];
    } else if (first.type === 'deposit' && first.initial) {
      greeting = '您好，您的预存款已到账。'; fields = [['本次预存', money(amount)], ['当前账户余额', money(current)]];
    } else if (first.type === 'deposit') {
      greeting = '您好，您的账户充值已到账。'; fields = [['本次充值', money(amount)], ['充值前余额', money(first.before)], ['充值后余额', money(last.after)], ['当前账户余额', money(current)]];
    } else if (first.type === 'debit') {
      greeting = '您好，本次服务费用已从您的账户余额中扣除。';
      fields = [['消费项目', entries.map(e => C.itemLabel(e)).join('、')], ...(entries.some(e=>e.serviceAccount)?[['对应账号',entries.map(e=>e.serviceAccount).filter(Boolean).join('、')]]:[]), ['本次扣款', money(amount)], ['扣款后余额', money(last.after)]];
    } else if (first.type === 'refund') {
      const order = db.entries.find(e => e.id === first.originalId && e.code === code && e.type === 'debit');
      if (!order) throw new Error('退款关联订单不存在');
      greeting = '您好，本次售后退款已返还至您的账户余额。';
      fields = [['退款项目', `${order.product} ${order.package}`], ['本次退款', money(amount)], ['退款前余额', money(first.before)], ['退款后余额', money(last.after)], ['当前账户余额', money(current)]];
    } else if (first.type === 'withdrawal') {
      greeting = '您好，本次账户余额退回情况如下。'; fields = [['本次退回', money(amount)], ['退回前余额', money(first.before)], ['退回后余额', money(last.after)], ['当前账户余额', money(current)]];
    } else {
      greeting = '您好，您的账户余额已完成调整。'; fields = [['本次调整', (C.delta(first) >= 0 ? '+' : '-') + money(amount)], ['调整前余额', money(first.before)], ['调整后余额', money(last.after)], ['当前账户余额', money(current)]];
    }
    const withdrawn = entries.some(e => db.entries.some(r => r.type === 'reversal' && r.originalId === e.id));
    const notice = withdrawn ? '提示：本次操作已撤销，当前账户余额已更新。' : '';
    const protectedLines = [date, ...fields.map(([label, value]) => label + '：' + value)];
    if (notice) protectedLines.push(notice);
    return { date, fields, protectedLines, greeting, notice, text: [date, greeting, fields.map(([label, value]) => label + '：' + value).join('\n'), notice, first.type === 'transfer' && !balanceOnly ? '后续消费可直接从余额中抵扣，请您核对。' : '请核对，如有疑问请联系我们。'].filter(Boolean).join('\n\n') };
  }
  function create(db, code, entryId, balanceOnly = false) { return model(db, code, entryId, balanceOnly).text; }
  function check(db, code, entryId, value, balanceOnly = false) {
    const issues = [], text = String(value || '').replace(/\r\n?/g, '\n');
    let expected;
    try { expected = model(db, code, entryId, balanceOnly); } catch (error) { return { ok: false, issues: [error.message] }; }
    // Only exact, registered account lines are public fields. Keep identifier/secret checks below.
    const accountLines=expected.fields.filter(([label])=>label==='对应账号').map(([label,value])=>label+'：'+value);
    const scan=text.split('\n').filter(line=>!accountLines.includes(line)).join('\n').normalize('NFKC');
    if (/(?:C\d{6})/i.test(scan)) issues.push('包含客户编码');
    if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(scan)) issues.push('包含流水 UUID');
    if (/密码|验证码|备用金|localStorage|IndexedDB|数据库|UUID|客户编码|流水编号|订单\s*(?:ID|编号)|内部|操作人员|操作员|操作时间|创建时间|录入时间|备注|售后原因|退款原因|token|schemaVersion|batchId|originalId|createdAt|customerCode/i.test(scan)) issues.push('包含不适合对外发送的内部术语或字段');
    // Preserve legitimate V7 registered public fields, even when their product/account contains CRM.
    const extra=text.split('\n').filter(line=>!expected.protectedLines.includes(line.trim())).join('\n').normalize('NFKC');
    if(/CRM|资金说明|已有套餐内扣除|套餐外扣除|待录入|无需录入|已录入|未设置|fundingNote|crmStatus|crmCompletedAt/i.test(extra)) issues.push('包含资金说明或 CRM 内部信息');
    const known = new Map();
    const remember = (value, label) => { if (typeof value === 'string' && value.trim().length >= 2) known.set(value.trim(), label); };
    db.customers.forEach(c => remember(c.code, '客户编码'));
    const internalEntries = [...db.entries, ...(db.recycleBin || []).flatMap(bin => bin.entries), ...(db.historyChanges || []).flatMap(change => change.before)];
    internalEntries.forEach(e => {
      for (const key of ['id', 'originalId', 'token', 'batchId']) remember(e[key], '内部流水或订单编号');
      remember(e.operator, '内部操作人员标识'); remember(e.note, '内部备注'); remember(e.reason, '内部售后原因');
    });
    for (const [secret, label] of known) {
      // A note like “请核对” may coincide with fixed public copy; that is not a note leak.
      const publicCoincidence = ['内部备注', '内部售后原因'].includes(label) && expected.text.includes(secret);
      if (!publicCoincidence && text.includes(secret)) issues.push('包含' + label);
    }
    const debitReceipt = !balanceOnly && db.entries.find(e=>e.id===entryId)?.type==='debit';
    if(debitReceipt && text !== expected.text) issues.push('扣款回执须与正式流水一致，请编辑流水后重新生成');
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    if (text.split('\n')[0] !== expected.date) issues.push('首行日期与实际业务发生日期不一致');
    for (const line of expected.protectedLines) {
      const count = lines.filter(item => item === line).length;
      if (count !== 1) issues.push(count > 1 ? '账目字段重复：' + line.split('：')[0] : '账目字段缺失或与真实流水不一致：' + line.split('：')[0]);
    }
    for (const line of lines) {
      if (expected.protectedLines.includes(line) || line === expected.greeting) continue;
      if (/[¥￥\d]|[零一二三四五六七八九十百千万两]+元|(?:金额|余额|套餐|消费项目|退款项目|日期)\s*[:：]|本次(?:扣款|退款|预存|充值|退回)/.test(line.normalize('NFKC'))) issues.push('说明文字含额外或异常账目信息：' + line);
    }
    if (!text.trim()) issues.push('回执内容为空');
    if (text.startsWith('\n') || text.endsWith('\n') || /\n{3,}|^[ \t]+$/m.test(text)) issues.push('存在不必要的空白行');
    if (/\*\*|<\/?[a-z][^>]*>|\|/i.test(text)) issues.push('请使用纯文本，不使用 HTML、Markdown 或表格符号');
    return { ok: issues.length === 0, issues: [...new Set(issues)] };
  }
  root.ReserveReceipt = { create, check, model, dateLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ReserveReceipt;
})(globalThis);
