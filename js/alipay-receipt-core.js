/* Independent company payment register. No ledger or customer-reserve writes. */
(function (root) {
  'use strict';
  const VERSION = 2;
  const ALIPAY = 'channel-alipay';
  const CHANNELS = [{id:ALIPAY,name:'企业支付宝'},{id:'channel-bank',name:'公户'},{id:'channel-wecom',name:'企业微信'}];
  const CATEGORY_NAMES = ['生活开支','办公用品','房租水电','投流推广','代理网络','供应商采购','税费','差旅','其他'];
  const CATEGORIES = CATEGORY_NAMES.map((name,i)=>({id:`category-${i+1}`,name}));
  const EMPLOYEES = ['小薛','奔腾','驰骋'].map((name,i)=>({id:`employee-${i+1}`,name}));
  const LABELS = {settlement:'供应商结算',refund:'客户售后退款',reimbursement:'员工报销'};
  const fail = message => { throw new Error(message); };
  const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  function dateOK(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(value+'T12:00:00');
    return Number.isFinite(+d) && localDate(d) === value;
  }
  function cents(value, zero = false) {
    const s=String(value??'').trim();
    if (!/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(s)) fail('金额须为数字，最多两位小数');
    const [w,f='']=s.split('.');
    const n=Number(w)*100+Number(f.padEnd(2,'0'));
    if (!Number.isSafeInteger(n) || n<(zero?0:1)) fail(zero?'余额须为非负金额':'金额须大于 0');
    return n;
  }
  const decimal=n=>`${Math.floor(n/100)}.${String(n%100).padStart(2,'0')}`;
  const money=n=>{const [w,f]=decimal(n).split('.');return '¥'+w.replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+f;};
  const text=(x,max,required=false)=>typeof x==='string' && x.length<=max && (!required || !!x.trim()) && !/[\r\n\u0000-\u001f]/.test(x);
  const idOK=x=>text(x,180,true);
  const amountOK=(n,zero=false)=>Number.isSafeInteger(n) && n>=(zero?0:1);
  const timeOK=x=>typeof x==='string' && Number.isFinite(Date.parse(x));
  const normalizedName=name=>name.normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('zh-CN');
  const empty=()=>({version:VERSION,revision:0,suppliers:[],channels:structuredClone(CHANNELS),employees:structuredClone(EMPLOYEES),categories:structuredClone(CATEGORIES),entries:[],balances:{},history:[]});
  function catalog(rows,label) {
    if(!Array.isArray(rows)) fail(label+'名单无效');
    const ids=new Set();
    for(const item of rows) {
      if(!item || !idOK(item.id) || ids.has(item.id) || !text(item.name,160,true)) fail(label+'名单或身份重复、无效');
      ids.add(item.id);
    }
    return ids;
  }
  function entryOK(e,refs,legacy=false) {
    if(!e || !idOK(e.id) || !dateOK(e.date) || !amountOK(e.amountCents) || !text(e.note,500) || typeof e.revoked!=='boolean' || !timeOK(e.createdAt) || !timeOK(e.updatedAt)) return false;
    if(legacy ? !['settlement','refund'].includes(e.kind) : !Object.hasOwn(LABELS,e.kind)) return false;
    if(!legacy && (!refs.channels.has(e.channelId) || !text(e.purpose,240))) return false;
    if(legacy && e.channelId && e.channelId!==ALIPAY) return false;
    if(e.kind==='settlement') return refs.suppliers.has(e.supplierId);
    if(e.kind==='refund') return text(e.code,80) && text(e.name,120) && !!(e.code.trim()||e.name.trim());
    return e.channelId===ALIPAY && refs.employees.has(e.employeeId) && refs.categories.has(e.categoryId) && text(e.purpose,240,true);
  }
  function validateDocument(db,legacy=false) {
    if(!db || db.version!==(legacy?1:VERSION) || !Number.isSafeInteger(db.revision) || db.revision<0 || !Array.isArray(db.entries) || !Array.isArray(db.history) || !db.balances || typeof db.balances!=='object' || Array.isArray(db.balances)) fail('回执数据版本或结构无效，已停止写入');
    const refs={suppliers:catalog(db.suppliers,'供应商')};
    if(!legacy) {
      for(const [collection,label] of [['channels','付款渠道'],['employees','报销人员'],['categories','费用类别']]) refs[collection]=catalog(db[collection],label);
      for(const builtin of CHANNELS) if(!db.channels.some(c=>c.id===builtin.id && c.name===builtin.name)) fail('内置渠道身份或名称冲突');
      for(const builtin of CATEGORIES) if(!db.categories.some(c=>c.id===builtin.id && c.name===builtin.name)) fail('内置费用类别身份冲突');
    }
    const seen=new Set(),totals=new Map();
    for(const e of db.entries) {
      if(!entryOK(e,refs,legacy) || seen.has(e.id)) fail('回执明细或对象引用无效');
      seen.add(e.id);
      if(!e.revoked) {const n=(totals.get(e.date)||0)+e.amountCents;if(!Number.isSafeInteger(n)) fail('当日金额合计超出安全范围');totals.set(e.date,n);}
    }
    for(const [day,b] of Object.entries(db.balances)) if(!dateOK(day) || !b || !amountOK(b.amountCents,true) || !timeOK(b.updatedAt)) fail('余额数据无效');
    for(const h of db.history) {
      if(!h || !['create','edit','revoke','balance','supplier'].includes(h.action) || !timeOK(h.at) || !idOK(h.id)) fail('修改历史无效');
      if(['edit','revoke'].includes(h.action) && (!entryOK(h.before,refs,legacy) || h.before.id!==h.id)) fail('修改历史快照或引用无效');
      if(h.action==='balance' && h.before!==null && (!h.before || !amountOK(h.before.amountCents,true) || !timeOK(h.before.updatedAt))) fail('余额历史无效');
    }
    return db;
  }
  const validate=db=>validateDocument(db);
  function read(value) {
    if(!value || typeof value!=='object' || Array.isArray(value))fail('回执数据结构无效，未修改数据');
    if(value.version===VERSION) return validate(structuredClone(value));
    if(value.version!==1) fail('不支持此回执数据版本，未修改数据');
    validateDocument(value,true);
    const next={...structuredClone(value),version:VERSION,channels:structuredClone(CHANNELS),employees:structuredClone(EMPLOYEES),categories:structuredClone(CATEGORIES)};
    const upgrade=e=>({...e,channelId:ALIPAY,purpose:''});
    next.entries=next.entries.map(upgrade);
    next.history=next.history.map(h=>['edit','revoke'].includes(h.action)?{...h,before:upgrade(h.before)}:h);
    return validate(next);
  }
  function resolve(db,collection,input,prefix,newId) {
    const selected=input[prefix+'Id'],name=String(input[prefix+'Name']??'').trim();
    if(selected) {
      const item=db[collection].find(x=>x.id===selected);
      if(!item || name && item.name.trim()!==name) fail('所选对象已改变，请重新选择');
      return selected;
    }
    if(!text(name,160,true)) fail('请填写有效的对象名称');
    if(db[collection].some(x=>normalizedName(x.name)===normalizedName(name))) fail('存在明显重复名称，请从历史候选中明确选择复用');
    if(input[prefix+'Create']!=='yes') fail('请明确选择历史对象或确认创建新对象');
    if(!idOK(newId) || db[collection].some(x=>x.id===newId)) fail('新增对象身份冲突');
    db[collection].push({id:newId,name});
    return newId;
  }
  function saveEntry(db,input,id,stamp,newId,objectIds={}) {
    validate(db);
    const next=structuredClone(db),old=id?next.entries.find(e=>e.id===id):null;
    if(id && (!old || old.revoked)) fail('记录已变更，请重新打开');
    if(old && old.kind!==input.kind) fail('编辑不能更换业务类型，请撤销后重记');
    const e={id:old?.id||newId,kind:input.kind,date:input.date,amountCents:cents(input.amount),purpose:String(input.purpose??'').trim(),note:String(input.note??'').trim(),revoked:false,createdAt:old?.createdAt||stamp,updatedAt:stamp};
    if(e.kind==='reimbursement') {
      if(input.channelId && input.channelId!==ALIPAY || input.channelCreate==='yes') fail('员工报销固定使用企业支付宝');
      e.channelId=ALIPAY;
      e.employeeId=resolve(next,'employees',input,'employee',objectIds.employee);
      e.categoryId=resolve(next,'categories',input,'category',objectIds.category);
    } else {
      e.channelId=resolve(next,'channels',input,'channel',objectIds.channel);
      if(e.kind==='settlement') e.supplierId=resolve(next,'suppliers',input,'supplier',objectIds.supplier);
      else if(e.kind==='refund') {e.code=String(input.code??'').trim();e.name=String(input.name??'').trim();}
    }
    if(old) {next.history.push({action:'edit',id,at:stamp,before:structuredClone(old)});next.entries[next.entries.indexOf(old)]=e;}
    else {next.entries.push(e);next.history.push({action:'create',id:e.id,at:stamp});}
    validate(next);Object.assign(db,next);return db;
  }
  function revoke(db,id,stamp) {
    const next=structuredClone(validate(db)),e=next.entries.find(e=>e.id===id);
    if(!e || e.revoked) fail('记录已撤销或不存在');
    next.history.push({action:'revoke',id,at:stamp,before:structuredClone(e)});e.revoked=true;e.updatedAt=stamp;
    validate(next);Object.assign(db,next);return db;
  }
  function saveBalance(db,day,amount,stamp) {
    if(!dateOK(day)) fail('业务日期无效');
    const n=cents(amount,true);
    db.history.push({action:'balance',id:day,at:stamp,before:structuredClone(db.balances[day]||null)});
    db.balances[day]={amountCents:n,updatedAt:stamp};return validate(db);
  }
  const customer=e=>e.code?e.code+(e.name?`（${e.name}）`:''):e.name;
  const objectName=(db,collection,id)=>db[collection].find(x=>x.id===id)?.name || '对象不存在';
  const label=(db,e)=>e.kind==='settlement'?objectName(db,'suppliers',e.supplierId):e.kind==='refund'?customer(e):objectName(db,'employees',e.employeeId);
  const dateTitle=day=>{const [y,m,d]=day.split('-').map(Number);return `【${y}年${m}月${d}日】`;};
  function summary(db,day) {
    validate(db);if(!dateOK(day)) fail('业务日期无效');
    const rows=db.entries.filter(e=>e.date===day && !e.revoked);
    return {rows,total:rows.reduce((n,e)=>n+e.amountCents,0),channels:db.channels.map(c=>({...c,rows:rows.filter(e=>e.channelId===c.id)})).filter(c=>c.rows.length).map(c=>({...c,total:c.rows.reduce((n,e)=>n+e.amountCents,0)}))};
  }
  function receipt(db,day) {
    const s=summary(db,day);
    if(!db.balances[day]) fail('请先填写并保存所选日期的企业支付宝实际余额');
    const lines=[dateTitle(day)];let balanceShown=false;
    for(const channel of s.channels) {
      lines.push('',channel.name);
      for(const kind of Object.keys(LABELS)) {
        const rows=channel.rows.filter(e=>e.kind===kind);if(!rows.length)continue;
        lines.push(LABELS[kind]+'：');
        if(kind==='reimbursement') {for(const e of rows) lines.push(`${label(db,e)}｜${objectName(db,'categories',e.categoryId)}｜${e.purpose}：${money(e.amountCents)}`);continue;}
        const groups=new Map();
        for(const e of rows) {
          const k=kind==='settlement'?e.supplierId:e.code?'code:'+e.code:'row:'+e.id;
          const g=groups.get(k);
          if(g){g.amount+=e.amountCents;if(e.name)g.names.add(e.name);}else groups.set(k,{e,amount:e.amountCents,names:new Set(e.name?[e.name]:[])});
        }
        for(const g of groups.values()) {
          const name=kind==='settlement'?label(db,g.e):g.e.code?g.e.code+(g.names.size?`（${[...g.names].join(' / ')}）`:''):g.e.name;
          lines.push(`${name}：${money(g.amount)}`);
        }
      }
      lines.push('',`${channel.id===ALIPAY?'支付宝':channel.name}支出合计：${money(channel.total)}`);
      if(channel.id===ALIPAY){lines.push(`企业支付宝余额：${money(db.balances[day].amountCents)}`);balanceShown=true;}
    }
    if(!balanceShown)lines.push('',`企业支付宝余额：${money(db.balances[day].amountCents)}`);
    if(s.rows.length)lines.push('',`今日支出总计：${money(s.total)}`);
    lines.push('','请核对，如有出入请及时反馈。');return lines.join('\n');
  }
  function singleReceipt(db,id) {
    validate(db);const e=db.entries.find(e=>e.id===id);
    if(!e || e.revoked) fail('撤销或不存在的记录不能生成有效付款回执');
    const lines=[dateTitle(e.date),'',LABELS[e.kind]];
    if(e.kind==='reimbursement')lines.push(`报销人员：${label(db,e)}`,`费用类别：${objectName(db,'categories',e.categoryId)}`,`报销项目：${e.purpose}`);
    else {lines.push(`${e.kind==='settlement'?'供应商':'客户'}：${label(db,e)}`);if(e.purpose)lines.push(`${e.kind==='settlement'?'结算项目／用途':'退款项目／说明'}：${e.purpose}`);}
    lines.push(`付款渠道：${objectName(db,'channels',e.channelId)}`,`${e.kind==='reimbursement'?'报销':e.kind==='settlement'?'结算':'退款'}金额：${money(e.amountCents)}`,'','请核对，如有出入请及时反馈。');return lines.join('\n');
  }
  function filterEntries(db,filters) {
    const keyword=String(filters.keyword||'').trim().toLocaleLowerCase('zh-CN');
    return db.entries.map((e,index)=>({e,index})).filter(({e})=>
      (!filters.from || e.date>=filters.from) && (!filters.to || e.date<=filters.to) &&
      (!filters.kind || e.kind===filters.kind) && (!filters.channelId || e.channelId===filters.channelId) &&
      (filters.status==='all' || (filters.status==='revoked'?e.revoked:!e.revoked)) &&
      (!keyword || label(db,e).toLocaleLowerCase('zh-CN').includes(keyword)))
      .sort((a,b)=>b.e.date.localeCompare(a.e.date)||a.index-b.index).map(({e})=>e);
  }
  function backup(db,space,exportedAt) {return {backupType:'zy-kb-alipay-receipts',space,exportedAt,data:validate(structuredClone(db))};}
  function restore(value,space) {
    if(!value || value.backupType!=='zy-kb-alipay-receipts' || value.space!==space) fail('请选择当前空间的付款回执备份；旧记账台备份不含本模块，不会清空回执');
    if(!timeOK(value.exportedAt)) fail('备份时间无效');
    return read(value.data);
  }
  async function commit(storage,locks,key,expected,mutate) {
    if(!locks?.request) fail('保存需要 Web Locks，请使用 localhost 或 HTTPS 下的 Chrome / Edge');
    return locks.request(key,()=>{
      const raw=storage.getItem(key);if(raw!==expected)fail('数据已在其他窗口修改，请刷新后重试（未保存内容仍保留）');
      const db=raw===null?empty():read(JSON.parse(raw));
      const next=mutate(structuredClone(db));validate(next);next.revision=db.revision+1;validate(next);
      const json=JSON.stringify(next);storage.setItem(key,json);return {db:next,raw:json};
    });
  }
  const api={VERSION,ALIPAY,CHANNELS,CATEGORIES,EMPLOYEES,LABELS,localDate,dateOK,cents,decimal,money,normalizedName,empty,validate,read,saveEntry,saveBalance,revoke,customer,objectName,label,summary,receipt,singleReceipt,filterEntries,backup,restore,commit};
  if(typeof module!=='undefined' && module.exports)module.exports=api;else root.AlipayReceiptCore=api;
})(globalThis);
