/* V10: local recorded-flow balance, never an Alipay connection. V9 reader remains intact. */
(function(root){
'use strict';
const B=typeof module!=='undefined'&&module.exports?require('./alipay-receipt-core.js'):root.AlipayReceiptCore;
const VERSION=4,ALIPAY=B.ALIPAY,LABELS={...B.LABELS,inflow:'支付宝入账',otherExpense:'其他支出'};
const INFLOWS=['收款','转入','退款到账','其他'].map((name,i)=>({id:'inflow-'+(i+1),name}));
const OTHERS=['手续费','转出','其他'].map((name,i)=>({id:'other-'+(i+1),name}));
const fail=m=>{throw Error(m);},clone=structuredClone;
const text=(v,n,required=false)=>typeof v==='string'&&v.length<=n&&(!required||!!v.trim())&&!/[\x00-\x1f]/.test(v);
const idOK=v=>text(v,180,true),iso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const localTime=(d=new Date())=>B.localDate(d)+'T'+[d.getHours(),d.getMinutes(),d.getSeconds()].map(v=>String(v).padStart(2,'0')).join(':');
const timeOK=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(v)&&B.dateOK(v.slice(0,10))&&Number(v.slice(11,13))<24&&Number(v.slice(14,16))<60&&Number(v.slice(17,19))<60;
const safe=(n)=>{if(!Number.isSafeInteger(n))fail('账面金额超出安全整数范围');return n;};
const decimal=n=>(n<0?'-':'')+B.decimal(Math.abs(n));
const money=n=>(n<0?'-':'')+B.money(Math.abs(n));
const empty=()=>({...B.empty(),version:VERSION,nextSeq:1,ledgerVersion:0,opening:null,reconciliations:[],inflowCategories:clone(INFLOWS),expenseCategories:clone(OTHERS)});
const direction=e=>e.kind==='inflow'?'入账':'支出';
const label=(db,e)=>e.kind==='inflow'||e.kind==='otherExpense'?e.party||e.purpose:B.label(db,e);
function projection(db){return {...db,version:2,entries:db.entries.filter(e=>Object.hasOwn(B.LABELS,e.kind)),history:db.history.filter(h=>['create','edit','revoke','balance','supplier'].includes(h.action)&&(!h.before||h.action==='balance'||Object.hasOwn(B.LABELS,h.before.kind)))};}
const openingDay=o=>o.date||o.at.slice(0,10);
const checkPoint=q=>q.balanceAt||q.at;
function pointLE(at,seq,cut,cutSeq){return at<cut||(at===cut&&seq<=cutSeq);}
function openingOK(o){return o&&idOK(o.id)&&Number.isSafeInteger(o.amountCents)&&o.amountCents>=0&&timeOK(o.at)&&Number.isSafeInteger(o.throughSeq)&&o.throughSeq>=0&&text(o.note,500)&&iso(o.recordedAt)&&(o.date===undefined&&o.dateOnly===undefined||o.dateOnly===true&&B.dateOK(o.date));}
function entryCheck(db,e){
 if(!e||!Object.hasOwn(LABELS,e.kind)||!idOK(e.id)||!B.dateOK(e.date)||!Number.isSafeInteger(e.amountCents)||e.amountCents<=0||!text(e.note,500)||!text(e.purpose,240)||typeof e.revoked!=='boolean'||!iso(e.createdAt)||!iso(e.updatedAt))fail('余额流水无效');
 if(!Number.isSafeInteger(e.seq)||e.seq<1||!Number.isSafeInteger(e.financialVersion)||e.financialVersion<1||typeof e.legacy!=='boolean'||!['auto','included','after','unconfirmed'].includes(e.openingTreatment))fail('流水排序或起算归属无效');
 if(e.occurredAt!==null&&(!timeOK(e.occurredAt)||e.occurredAt.slice(0,10)!==e.date))fail('实际发生时间无效');
 if(e.timePrecision!==undefined&&e.timePrecision!=='day')fail('不支持的业务日期精度');
 if(e.timePrecision==='day'&&e.occurredAt!==null)fail('仅日期记录不能伪造精确发生时间');
 if(!e.legacy&&e.occurredAt===null&&e.timePrecision!=='day')fail('新记录必须明确业务日期精度');
 if(!db.channels.some(c=>c.id===e.channelId))fail('付款渠道引用缺失');
 if(e.channelId===ALIPAY){if(!['balance','external','unknown'].includes(e.fundingSource)||(!e.legacy&&e.fundingSource==='unknown'))fail('请明确选择支付宝资金来源');}
 else if(e.fundingSource!=='not-applicable')fail('非支付宝渠道不能扣减支付宝余额');
 if(['included','after'].includes(e.openingTreatment)&&e.channelId!==ALIPAY)fail('起算归属仅适用于支付宝');
 if(e.kind==='inflow'||e.kind==='otherExpense'){
  const list=e.kind==='inflow'?db.inflowCategories:db.expenseCategories;
  if(!list.some(c=>c.id===e.flowCategoryId)||!text(e.party,160)||!(e.party.trim()||e.purpose.trim()))fail('入账／其他支出的对象、用途或类别无效');
  if(e.kind==='inflow'&&(e.channelId!==ALIPAY||e.fundingSource!=='balance'||!e.party.trim()||!e.purpose.trim()))fail('入账必须是真实增加支付宝余额的到账');
 }
}
function validate(db){
 if(!db||db.version!==VERSION||!Array.isArray(db.entries)||!Array.isArray(db.history)||!Array.isArray(db.reconciliations)||!Number.isSafeInteger(db.nextSeq)||db.nextSeq<1||!Number.isSafeInteger(db.ledgerVersion)||db.ledgerVersion<0)fail('不支持或无效的余额数据版本');
 B.validate(projection(db));
 for(const list of [db.inflowCategories,db.expenseCategories]){if(!Array.isArray(list))fail('收支类别缺失');const ids=new Set();for(const c of list){if(!c||!idOK(c.id)||ids.has(c.id)||!text(c.name,160,true))fail('收支类别身份无效');ids.add(c.id);}}
 const ids=new Set(),seqs=new Set(),totals=new Map();
 for(const e of db.entries){entryCheck(db,e);if(ids.has(e.id)||seqs.has(e.seq)||e.seq>=db.nextSeq)fail('流水身份或稳定顺序重复');ids.add(e.id);seqs.add(e.seq);if(!e.revoked){const k=e.date+':'+direction(e);totals.set(k,safe((totals.get(k)||0)+e.amountCents));}}
 if(db.reconciliations.length&&!db.opening)fail('核对快照缺少起始配置');
 if(db.opening!==null&&!openingOK(db.opening))fail('起始配置无效');
 const qids=new Set();for(const q of db.reconciliations){if(!q||!idOK(q.id)||qids.has(q.id)||!timeOK(q.at)||!Number.isSafeInteger(q.actualCents)||q.actualCents<0||!Number.isSafeInteger(q.bookCents)||!Number.isSafeInteger(q.differenceCents)||q.actualCents-q.bookCents!==q.differenceCents||!text(q.note,500)||!iso(q.recordedAt)||!q.scope||!idOK(q.scope.openingId)||!Number.isSafeInteger(q.scope.throughSeq)||q.scope.throughSeq<0||q.scope.throughSeq>=db.nextSeq||!Number.isSafeInteger(q.scope.ledgerVersion)||q.scope.ledgerVersion>db.ledgerVersion||typeof q.scope.fingerprint!=='string')fail('核对快照无效');if(q.balanceAt!==undefined&&q.businessDate===undefined)fail('核对日期范围缺失');if(q.businessDate!==undefined&&(!B.dateOK(q.businessDate)||!timeOK(q.balanceAt)||q.balanceAt.slice(0,10)!==q.businessDate))fail('核对业务日期与范围不一致');qids.add(q.id);}
 for(const h of db.history){if(['edit','revoke'].includes(h.action))entryCheck(db,h.before);else if(h.action==='opening'){if(!iso(h.at)||!idOK(h.id)||h.before!==null&&!openingOK(h.before))fail('起始修改审计无效');}else if(h.action==='reconciliation'){if(!iso(h.at)||!qids.has(h.id))fail('核对审计引用无效');}else if(!['create','balance','supplier'].includes(h.action))fail('审计动作不支持');}
 return db;
}
function read(value){
 if(value?.version===VERSION)return validate(clone(value));
 if(value?.version===3)return validate({...clone(value),version:VERSION});
 const old=B.read(value),next={...old,version:VERSION,nextSeq:old.entries.length+1,ledgerVersion:0,opening:null,reconciliations:[],inflowCategories:clone(INFLOWS),expenseCategories:clone(OTHERS)};
 const seqs=new Map(old.entries.map((e,i)=>[e.id,i+1]));
 const upgrade=e=>({...e,seq:seqs.get(e.id)||1,financialVersion:1,legacy:true,occurredAt:null,fundingSource:e.channelId===ALIPAY?'unknown':'not-applicable',openingTreatment:e.channelId===ALIPAY?'unconfirmed':'auto'});
 next.entries=next.entries.map(upgrade);next.history=next.history.map(h=>['edit','revoke'].includes(h.action)?{...h,before:upgrade(h.before)}:h);
 return validate(next);
}
function resolve(db,collection,input,prefix,id){
 const chosen=input[prefix+'Id'],name=String(input[prefix+'Name']??'').trim();
 if(chosen){const c=db[collection].find(c=>c.id===chosen);if(!c||name&&c.name.trim()!==name)fail('历史对象已变化，请重新选择');return chosen;}
 if(!text(name,160,true)||input[prefix+'Create']!=='yes')fail('请明确选择历史对象或确认新建');
 if(db[collection].some(c=>B.normalizedName(c.name)===B.normalizedName(name)))fail('存在重复名称，请复用历史对象');
 if(!idOK(id)||db[collection].some(c=>c.id===id))fail('新增身份冲突');db[collection].push({id,name});return id;
}
function financial(e){return [e.kind,e.date,e.occurredAt,e.channelId,e.fundingSource,e.openingTreatment,e.amountCents,e.revoked,...(e.timePrecision==='day'?['day']:[])];}
function saveEntry(db,input,id,stamp,newId,objectIds={}){
 validate(db);const next=clone(db),old=id?next.entries.find(e=>e.id===id):null;
 if(id&&(!old||old.revoked))fail('记录已变更或撤销');if(old&&old.kind!==input.kind)fail('类型记错请撤销重记');
 const dateMode=!!input.date&&!input.occurredAt;
 const date=dateMode?input.date:input.occurredAt?.slice(0,10)||old?.date;
 if(!B.dateOK(date)||date>B.localDate(new Date(stamp)))fail('业务日期无效或不能晚于今天');
 const preserveExact=dateMode&&old?.occurredAt&&old.date===date;
 const occurredAt=preserveExact?old.occurredAt:dateMode?null:input.occurredAt||null;
 const dayPrecision=dateMode&&!preserveExact||old?.timePrecision==='day';
 let treatment=input.openingTreatment||old?.openingTreatment||'auto';
 if(dateMode&&old&&old.date!==date)treatment='auto';
 if(dateMode&&db.opening&&date===openingDay(db.opening)&&!preserveExact&&(!old||old.date!==date||!['included','after'].includes(old.openingTreatment))){
  treatment=input.openingTreatment||'unconfirmed';
  
 }
 if(!occurredAt&&!old?.legacy&&!dayPrecision)fail('请填写业务日期');
 if(occurredAt&&!timeOK(occurredAt))fail('实际发生时间需精确到秒');if(occurredAt&&occurredAt>localTime(new Date(stamp)))fail('实际发生时间不能晚于录入时点');
 let e;
 if(Object.hasOwn(B.LABELS,input.kind)){
  const view=projection(next);B.saveEntry(view,{...input,date},id,stamp,newId,objectIds);
  e=view.entries.find(e=>e.id===(old?.id||newId));for(const list of ['suppliers','channels','employees','categories'])next[list]=view[list];
 }else{
  if(!['inflow','otherExpense'].includes(input.kind))fail('不支持的业务类型');
  const channelId=input.kind==='inflow'?ALIPAY:resolve(next,'channels',input,'channel',objectIds.channel);
  const collection=input.kind==='inflow'?'inflowCategories':'expenseCategories';
  e={id:old?.id||newId,kind:input.kind,date,channelId,flowCategoryId:resolve(next,collection,input,'flowCategory',objectIds.flowCategory),party:String(input.party||'').trim(),purpose:String(input.purpose||'').trim(),amountCents:B.cents(input.amount),note:String(input.note||'').trim(),revoked:false,createdAt:old?.createdAt||stamp,updatedAt:stamp};
 }
 e={...e,...(dayPrecision?{timePrecision:'day'}:{}),occurredAt,seq:old?.seq||next.nextSeq,legacy:old?.legacy||false,openingTreatment:treatment,fundingSource:e.kind==='inflow'?'balance':e.channelId===ALIPAY?String(input.fundingSource||''):'not-applicable',financialVersion:old?.financialVersion||1};
 if(e.channelId===ALIPAY&&e.fundingSource!=='external'&&dayPrecision&&db.opening&&date===openingDay(db.opening)&&(!old||!old.legacy||old.date!==date)&&!['included','after'].includes(treatment))fail('初始化当天归属待确认：请选择已包含在起始余额，或起算后变动');
 if(e.channelId!==ALIPAY)e.openingTreatment='auto';
 if(old&&JSON.stringify(financial(old))!==JSON.stringify(financial(e)))e.financialVersion++;
 if(old){next.history.push({action:'edit',id:old.id,at:stamp,before:clone(old),balanceChanged:JSON.stringify(financial(old))!==JSON.stringify(financial(e))});next.entries[next.entries.indexOf(old)]=e;}else{next.entries.push(e);next.nextSeq++;next.history.push({action:'create',id:e.id,at:stamp});}
 next.ledgerVersion++;validate(next);Object.assign(db,next);return db;
}
function revoke(db,id,stamp){const next=clone(validate(db)),e=next.entries.find(e=>e.id===id);if(!e||e.revoked)fail('记录已撤销或不存在');next.history.push({action:'revoke',id,at:stamp,before:clone(e)});e.revoked=true;e.financialVersion++;e.updatedAt=stamp;next.ledgerVersion++;validate(next);Object.assign(db,next);return db;}
function relevant(db,at,throughSeq){
 const o=db.opening,pending=[],included=[],excluded=[];
 for(const e of db.entries){
  if(e.channelId!==ALIPAY||e.fundingSource==='external'||e.openingTreatment==='included'){excluded.push(e);continue;}
  if(e.timePrecision==='day'){
   if(e.date<openingDay(o)||e.date>at.slice(0,10)){excluded.push(e);continue;}
   if(e.date===openingDay(o)&&e.openingTreatment!=='after'){if(!e.revoked)pending.push({e,reason:'初始化同日：需确认已包含或起算后变动'});continue;}
   if(e.date===at.slice(0,10)&&e.seq>throughSeq){if(!e.revoked)pending.push({e,reason:'核对同日新增／补录，不能用录入时间推断发生在核对后'});continue;}
  }else{
   if(!e.occurredAt){if(e.date<=at.slice(0,10)&&!e.revoked)pending.push({e,reason:'旧记录实际时间／起算归属待确认'});continue;}
   if(o.dateOnly&&e.date===openingDay(o)&&e.openingTreatment!=='after'){if(!e.revoked)pending.push({e,reason:'初始化同日归属待确认'});continue;}
   if(!pointLE(e.occurredAt,e.seq,at,throughSeq)||(o.dateOnly?e.date<openingDay(o):pointLE(e.occurredAt,e.seq,o.at,o.throughSeq))){excluded.push(e);continue;}
  }
  if(e.fundingSource==='unknown'||e.openingTreatment==='unconfirmed'){if(!e.revoked)pending.push({e,reason:'支付宝资金来源或起算归属待确认'});continue;}
  included.push(e);
 }
 return {pending,included,excluded};
}
function bookAt(db,at,throughSeq=Number.MAX_SAFE_INTEGER){
 validate(db);if(!timeOK(at))fail('账面时点无效');
 if(!db.opening)return {status:'not-enabled',bookCents:null,pending:[],included:[],excluded:[]};
 if(db.opening.dateOnly?(at.slice(0,10)<openingDay(db.opening)||(at===openingDay(db.opening)+'T00:00:00'&&throughSeq===0)):at<db.opening.at||(at===db.opening.at&&throughSeq<db.opening.throughSeq))return {status:'before-start',bookCents:null,pending:[],included:[],excluded:[]};
 const r=relevant(db,at,throughSeq);let n=db.opening.amountCents;
 try{for(const e of r.included.filter(e=>!e.revoked).sort((a,b)=>(a.occurredAt||a.date).localeCompare(b.occurredAt||b.date)||a.seq-b.seq))n=safe(n+(e.kind==='inflow'?1:-1)*e.amountCents);}catch(_){return {...r,status:'overflow',bookCents:null};}
 return {...r,status:r.pending.length?'pending':'ready',bookCents:r.pending.length?null:n};
}
function fingerprint(db,at,seq){const r=relevant(db,at,seq);const changes=db.history.filter(h=>{
 if(!(h.action==='revoke'||h.action==='edit'&&h.balanceChanged===true)||h.before.channelId!==ALIPAY||h.before.fundingSource!=='balance'||h.before.openingTreatment==='included')return false;
 const old=relevant({...db,entries:[{...h.before,revoked:false}]},at,seq);return old.included.length||old.pending.length;
 }).map(h=>[h.action,h.id,h.at,h.before.financialVersion,...financial(h.before)]);return JSON.stringify([changes,db.opening,r.included.map(e=>[e.id,e.seq,e.financialVersion,...financial(e)]).sort((a,b)=>a[1]-b[1]),r.pending.map(v=>v.e.id)]);}
function previewOpening(db,input){
 if(input.date){
  if(!B.dateOK(input.date))fail('起算日期无效');
  const same=db.opening&&openingDay(db.opening)===input.date;
  const o=same?{...db.opening,amountCents:B.cents(input.amount,true),note:String(input.note||'').trim()}:{id:'preview',date:input.date,dateOnly:true,at:localTime(),amountCents:B.cents(input.amount,true),throughSeq:db.nextSeq-1,note:String(input.note||'').trim(),recordedAt:new Date().toISOString()};
  return {opening:o,...bookAt({...db,opening:o},'9999-12-31T23:59:59')};
 }
 const at=input.at;if(!timeOK(at))fail('起算时间需精确到秒');
 if(!['included','excluded'].includes(input.tieRule))fail('请明确选择同秒交易的起算归属');
 const o={id:'preview',at,amountCents:B.cents(input.amount,true),throughSeq:input.tieRule==='included'?db.nextSeq-1:0,note:String(input.note||'').trim(),recordedAt:new Date().toISOString()};
 const next={...db,opening:o},r=bookAt(next,'9999-12-31T23:59:59');return {opening:o,...r};
}
function setOpening(db,input,stamp,id){validate(db);if(input.confirmed!=='yes')fail('请先查看纳入／排除范围并确认');if(db.opening&&input.reconfirmed!=='yes')fail('修改起始余额需二次确认，既有核对及回执可能受影响');if(input.date?input.date>B.localDate(new Date(stamp)):input.at>localTime(new Date(stamp)))fail('起算时点不能在未来');const p=previewOpening(db,input),next=clone(db);if(p.opening.dateOnly)p.opening.at=localTime(new Date(stamp));next.history.push({action:'opening',id,at:stamp,before:clone(next.opening)});next.opening={...p.opening,id,recordedAt:stamp};next.ledgerVersion++;validate(next);Object.assign(db,next);return db;}
// The daily UI represents one balance account. Historical imports keep the low-level API.
function saveAccountEntry(db,input,id,stamp,newId,objectIds={}){
 validate(db);const old=id?db.entries.find(e=>e.id===id):null;
 if(id&&(!old||old.channelId!==ALIPAY))fail('旧渠道记录仅供查看');
 const next=clone(db);
 saveEntry(next,{...input,channelId:ALIPAY,channelName:'',channelCreate:'',fundingSource:old?old.fundingSource:'balance'},id,stamp,newId,objectIds);
 if(old&&old.date===input.date){
  const e=next.entries.find(e=>e.id===id);
  if(old.timePrecision===undefined)delete e.timePrecision;
  e.occurredAt=old.occurredAt;
  if(!input.openingTreatment)e.openingTreatment=old.openingTreatment;
  e.financialVersion=old.financialVersion+(JSON.stringify(financial(e))!==JSON.stringify(financial(old))?1:0);
  next.history.at(-1).balanceChanged=e.financialVersion!==old.financialVersion;
 }
 validate(next);Object.assign(db,next);return db;
}
function confirmationRows(db){
 if(!db.opening)return [];
 return bookAt(db,'9999-12-31T23:59:59').pending.map(({e})=>({e,
  needsScope:!['included','after'].includes(e.openingTreatment)&&(!e.occurredAt&&(e.timePrecision!=='day'||e.date===openingDay(db.opening))||db.opening.dateOnly&&e.date===openingDay(db.opening)||e.openingTreatment==='unconfirmed'),
  needsSource:e.fundingSource==='unknown'
 }));
}
function applyHistoryChoice(next,row,choice,stamp){
 const e=next.entries.find(e=>e.id===row.e.id),before=clone(e);
 const treatment=row.needsScope?choice?.treatment:e.openingTreatment;
 if(row.needsScope&&!['included','after'].includes(treatment))return false;
 if(treatment!=='included'&&row.needsSource&&!['balance','external'].includes(choice?.source))return false;
 if(row.needsScope)e.openingTreatment=treatment;
 if(treatment!=='included'&&row.needsSource)e.fundingSource=choice.source;
 if(e.fundingSource!=='external'&&treatment!=='included'&&!e.occurredAt){
  if(e.date<openingDay(next.opening))fail('未包含的收支早于开始日期，请把开始日期改到该笔收支当天或之前');
  e.timePrecision='day';
 }
 if(JSON.stringify(financial(e))!==JSON.stringify(financial(before))){
  e.financialVersion++;e.updatedAt=stamp;next.ledgerVersion++;
  next.history.push({action:'edit',id:e.id,at:stamp,before,balanceChanged:true});
 }
 return true;
}
function accountOpeningPlan(db,input,choices={},stamp=new Date().toISOString()){
 validate(db);
 if(!B.dateOK(input.date)||input.date>B.localDate(new Date(stamp)))fail('请选择有效的开始日期，不能晚于今天');
 const next=clone(db),preview=previewOpening(db,input);
 next.opening=preview.opening;
 const records=confirmationRows(next);
 for(const row of records)applyHistoryChoice(next,row,choices[row.e.id],stamp);
 const pending=confirmationRows(next);
 const at=(input.viewDate&&input.viewDate>=input.date?input.viewDate:input.date)+'T23:59:59';
 const result=bookAt(next,at),active=result.included.filter(e=>!e.revoked);
 return {next,records,pending,result,
  includedCount:next.entries.filter(e=>!e.revoked&&e.channelId===ALIPAY&&e.fundingSource!=='external'&&e.openingTreatment==='included').length,
  income:active.filter(e=>e.kind==='inflow').reduce((s,e)=>safe(s+e.amountCents),0),
  expense:active.filter(e=>e.kind!=='inflow').reduce((s,e)=>safe(s+e.amountCents),0)};
}
function setupAccountOpening(db,input,choices,stamp,id){
 const plan=accountOpeningPlan(db,input,choices,stamp);
 if(plan.pending.length)fail(`还有 ${plan.pending.length} 笔历史收支待确认，请完成下方选择`);
 if(plan.result.status!=='ready')fail('余额暂不能准确计算，请检查历史收支和开始日期');
 if(db.opening&&input.reconfirmed!=='yes')fail('修改开始记账配置需要再次确认');
 const next=plan.next,old=clone(db.opening);
 // Keep the original exact boundary for the same business date, including date-only metadata.
 next.opening={...next.opening,id,recordedAt:stamp};
 if(old&&openingDay(old)===input.date){next.opening.at=old.at;next.opening.throughSeq=old.throughSeq;}
 else if(next.opening.dateOnly)next.opening.at=localTime(new Date(stamp));
 next.history.push({action:'opening',id,at:stamp,before:old});next.ledgerVersion++;
 validate(next);Object.assign(db,next);return db;
}
function resolveAccountHistory(db,id,choice,stamp){
 validate(db);const row=confirmationRows(db).find(r=>r.e.id===id);
 if(!row)fail('这笔历史收支当前不需要确认，请重新读取');
 const next=clone(db);
 if(!applyHistoryChoice(next,row,choice,stamp))fail('请先确认这笔历史收支的余额影响');
 if(confirmationRows(next).some(r=>r.e.id===id))fail('该笔仍有日期或归属待确认，请检查开始日期');
 validate(next);Object.assign(db,next);return db;
}
function reconcile(db,input,stamp,id){
 validate(db);if(input.date&&!B.dateOK(input.date))fail('核对日期无效');const balanceAt=input.date?(input.date===B.localDate(new Date(stamp))?localTime(new Date(stamp)):input.date+'T23:59:59'):input.at;if(!timeOK(balanceAt)||balanceAt>localTime(new Date(stamp)))fail('核对时间需精确到秒且不能在未来');const throughSeq=db.nextSeq-1,r=bookAt(db,balanceAt,throughSeq);
 if(r.status!=='ready')fail('账面未能准确计算，请先启用或处理待确认记录');const actual=B.cents(input.actual,true),difference=safe(actual-r.bookCents),next=clone(db);
 const q={id,at:input.date?localTime(new Date(stamp)):input.at,...(input.date?{businessDate:input.date,balanceAt}:{}),actualCents:actual,bookCents:r.bookCents,differenceCents:difference,note:String(input.note||'').trim(),recordedAt:stamp,scope:{openingId:db.opening.id,throughSeq,ledgerVersion:db.ledgerVersion,fingerprint:fingerprint(db,balanceAt,throughSeq)}};
 next.reconciliations.push(q);next.history.push({action:'reconciliation',id,at:stamp});validate(next);Object.assign(db,next);return db;
}
function checkStatus(db,q,at){
 if(!q)return {valid:false,covers:false,label:'尚未完成本次核对'};
 const valid=!!db.opening&&q.scope.openingId===db.opening.id&&bookAt(db,checkPoint(q),q.scope.throughSeq).status==='ready'&&fingerprint(db,checkPoint(q),q.scope.throughSeq)===q.scope.fingerprint;
 const covers=valid&&at>=checkPoint(q)&&bookAt(db,at).status==='ready'&&fingerprint(db,at,Number.MAX_SAFE_INTEGER)===q.scope.fingerprint;
 return {valid,covers,label:!valid?'需重新核对':covers?'覆盖当前已录余额流水':'仅覆盖核对时点，尚未完成本次核对'};
}
function horizon(day,now=localTime()){return day===now.slice(0,10)?now:day+'T23:59:59';}
function daily(db,day,now=localTime()){
 const at=horizon(day,now),end=bookAt(db,at),start=bookAt(db,day+'T00:00:00',0),rows=end.included.filter(e=>!e.revoked&&e.date===day);
 const income=rows.filter(e=>e.kind==='inflow').reduce((s,e)=>safe(s+e.amountCents),0),expense=rows.filter(e=>e.kind!=='inflow').reduce((s,e)=>safe(s+e.amountCents),0);
 const checks=db.reconciliations.filter(q=>checkPoint(q)<=at).slice().sort((a,b)=>checkPoint(b).localeCompare(checkPoint(a))||db.reconciliations.indexOf(b)-db.reconciliations.indexOf(a));const q=checks[0]||null;
 return {at,startCents:start.bookCents,end,income,expense,check:q,checkState:checkStatus(db,q,at),current:day===now.slice(0,10)};
}
function summary(db,day){validate(db);const rows=db.entries.filter(e=>e.date===day&&!e.revoked&&e.channelId===ALIPAY),expenses=rows.filter(e=>e.kind!=='inflow');return {rows,total:expenses.reduce((n,e)=>safe(n+e.amountCents),0),income:rows.filter(e=>e.kind==='inflow').reduce((n,e)=>safe(n+e.amountCents),0),channels:db.channels.map(c=>({...c,rows:expenses.filter(e=>e.channelId===c.id)})).filter(c=>c.rows.length).map(c=>({...c,total:c.rows.reduce((n,e)=>safe(n+e.amountCents),0)}))};}
function sourceLabel(e){return e.channelId!==ALIPAY?'不影响支付宝余额':e.fundingSource==='balance'?'支付宝余额':e.fundingSource==='external'?'其他资金来源（不扣支付宝余额）':'资金来源待确认';}
function impact(db,e){if(e.channelId!==ALIPAY||e.fundingSource==='external')return '不影响支付宝余额';if(e.openingTreatment==='included')return '已明确含在起始余额内';if(!db.opening)return '未启用账面余额';if(e.timePrecision==='day'){if(e.date<openingDay(db.opening))return '业务日在起算前，不影响余额';if(e.date===openingDay(db.opening)&&e.openingTreatment!=='after')return '初始化同日归属待确认';return e.revoked?'已撤销，不计余额':e.kind==='inflow'?'增加支付宝余额':'减少支付宝余额';}if(!e.occurredAt||e.fundingSource==='unknown')return '余额影响待确认';if(pointLE(e.occurredAt,e.seq,db.opening.at,db.opening.throughSeq))return '起算前，不影响起算后余额';return e.revoked?'已撤销，不计余额':e.kind==='inflow'?'增加支付宝余额':'减少支付宝余额';}
// One pure text entry point for preview and clipboard. Balance math stays in daily().
function receipt(db,day){
 validate(db);if(!B.dateOK(day))fail('业务日期无效');
 const d=daily(db,day);
 if(d.end.status!=='ready')fail(d.end.status==='not-enabled'?'未启用账面余额，请设置起始余额':d.end.status==='before-start'?'所选日期早于起算边界':'资金来源或起算范围待确认，请先处理后生成总回执');
 const s=summary(db,day),lines=[`【${day.replace(/^(\d+)-0?(\d+)-0?(\d+)$/,'$1年$2月$3日')}】`];
 const subtotals={settlement:'结算合计',refund:'退款合计',reimbursement:'报销合计',otherExpense:'其他支出合计'};
 const parts=(values,deduplicate=false)=>{const items=values.map(v=>String(v||'').trim()).filter(Boolean);return (deduplicate?[...new Set(items)]:items).join('｜');};
 for(const kind of ['settlement','refund','reimbursement','otherExpense']){
  const rows=s.rows.filter(e=>e.kind===kind).sort((a,b)=>(a.occurredAt||a.date).localeCompare(b.occurredAt||b.date)||a.seq-b.seq);
  if(!rows.length)continue;
  const groups=new Map();
  for(const e of rows){
   const key=kind==='settlement'?e.supplierId:kind==='refund'&&e.code.trim()?'code:'+e.code.trim():'row:'+e.id;
   const g=groups.get(key);if(g)g.amount=safe(g.amount+e.amountCents);else groups.set(key,{e,amount:e.amountCents});
  }
  lines.push('',LABELS[kind]+'：');
  for(const {e,amount} of groups.values()){
   const name=kind==='settlement'?B.objectName(db,'suppliers',e.supplierId):kind==='refund'?(e.code.trim()||'微信名'+e.name.trim()):kind==='reimbursement'?parts([B.objectName(db,'employees',e.employeeId),B.objectName(db,'categories',e.categoryId),e.purpose]):parts([B.objectName(db,'expenseCategories',e.flowCategoryId),e.party,e.purpose],true);
   lines.push(`${name}：${money(amount)}`);
  }
  if(groups.size>1)lines.push(`${subtotals[kind]}：${money(rows.reduce((n,e)=>safe(n+e.amountCents),0))}`);
 }
 lines.push('',`今日支出合计：${money(s.total)}`,`企业支付宝余额：${money(d.end.bookCents)}`,'','请核对，如有出入请及时反馈。');
 return lines.join('\n');
}
function singleReceipt(db,id){validate(db);const e=db.entries.find(e=>e.id===id);if(!e||e.revoked)fail('撤销记录不能生成有效回执');let lines;
 if(Object.hasOwn(B.LABELS,e.kind))lines=B.singleReceipt(projection(db),id).split('\n');else lines=[`【${e.date}】`,'',LABELS[e.kind],`对象：${label(db,e)}`,`类别：${B.objectName(db,e.kind==='inflow'?'inflowCategories':'expenseCategories',e.flowCategoryId)}`,...(e.purpose?[`项目／用途：${e.purpose}`]:[]),`渠道：${B.objectName(db,'channels',e.channelId)}`,`${direction(e)}金额：${money(e.amountCents)}`,'','请核对，如有出入请及时反馈。'];
 lines.splice(lines.length-2,0,`收支方向：${direction(e)}`,`业务日期：${e.date}`,...(e.channelId===ALIPAY?[`资金来源：${sourceLabel(e)}`]:[]));return lines.join('\n');}
function filterEntries(db,f){return db.entries.map((e,i)=>({e,i})).filter(({e})=>(!f.from||e.date>=f.from)&&(!f.to||e.date<=f.to)&&(!f.kind||e.kind===f.kind)&&(!f.channelId||e.channelId===f.channelId)&&(f.status==='all'||(f.status==='revoked'?e.revoked:!e.revoked))&&(!f.keyword||label(db,e).toLowerCase().includes(f.keyword.trim().toLowerCase()))).sort((a,b)=>b.e.date.localeCompare(a.e.date)||(a.e.occurredAt||a.e.date).localeCompare(b.e.occurredAt||b.e.date)||a.e.seq-b.e.seq).map(v=>v.e);}
function backup(db,space,exportedAt){return {backupType:'zy-kb-alipay-receipts',space,exportedAt,data:clone(validate(db))};}
function restore(value,space,current){if(!value||value.backupType!=='zy-kb-alipay-receipts'||value.space!==space||!iso(value.exportedAt))fail('请选择当前空间的有效付款备份，其他账本不会清空本模块');if(current?.version===VERSION&&value.data?.version<VERSION&&(current.opening||current.reconciliations.length||current.entries.some(e=>e.timePrecision==='day'||!e.legacy||e.occurredAt!==null||e.openingTreatment==='included'||!['unknown','not-applicable'].includes(e.fundingSource))))fail('旧备份将丢失 V10 起始配置或新流水，禁止降级恢复；请保留新备份并另行处理');return read(value.data);}
async function commit(storage,locks,key,expected,mutate){if(!locks?.request)fail('保存需要 Web Locks');return locks.request(key,()=>{const raw=storage.getItem(key);if(raw!==expected)fail('数据已在其他窗口修改，请刷新后重试（输入保留）');const old=raw===null?empty():read(JSON.parse(raw));const next=mutate(clone(old));validate(next);next.revision=old.revision+1;validate(next);const json=JSON.stringify(next);storage.setItem(key,json);return {db:next,raw:json};});}
const API={...B,saveAccountEntry,confirmationRows,accountOpeningPlan,setupAccountOpening,resolveAccountHistory,VERSION,LABELS,INFLOWS,OTHERS,localTime,timeOK,openingDay,checkPoint,decimal,money,empty,validate,read,saveEntry,revoke,previewOpening,setOpening,reconcile,bookAt,daily,summary,sourceLabel,impact,label,direction,checkStatus,receipt,singleReceipt,filterEntries,backup,restore,commit,saveBalance:()=>fail('实际余额请通过同一时点核对保存，不能覆盖账面余额')};
if(typeof module!=='undefined'&&module.exports)module.exports=API;else{root.AlipayBalanceCore=API;root.AlipayReceiptCore=API;}
})(globalThis);
