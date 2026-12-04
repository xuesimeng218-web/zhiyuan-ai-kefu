const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('../js/alipay-receipt-core.js');
const stamp='2026-12-03T08:00:00.000Z', day='2026-12-03';
let serial=0;
function seed(){const db=C.empty();db.suppliers=[{id:'s1',name:'虚拟供应商甲'},{id:'s2',name:'虚拟供应商乙'},{id:'s3',name:'无交易对象'}];return db;}
function add(db,kind='settlement',options={}){return C.saveEntry(db,{kind,date:day,channelId:C.ALIPAY,supplierId:'s1',code:'C000341',name:'小王',amount:'10',note:'内部内容',...options},'',stamp,'r'+(++serial));}
function balance(db,amountCents=0){db.balances[day]={amountCents,updatedAt:stamp};return db;}
function memory(){const m=new Map();return {m,getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)};}
const locks={request:async(k,fn)=>fn()};
test('integer cents strict inputs and exact 0.1 + 0.2; zero only allowed for balance',()=>{
 for(const bad of ['', ' ', '-1','1.001','1e2','1,000','NaN','Infinity','.1','01','0x10','9007199254740992'])assert.throws(()=>C.cents(bad));
 assert.throws(()=>C.cents('0'));assert.equal(C.cents('0',true),0);assert.equal(C.cents('0.10')+C.cents('0.20'),30);assert.equal(C.money(154900),'¥1,549.00');
});
test('local business date and invalid dates',()=>{assert.equal(C.localDate(new Date(2026,11,3,0,1)),day);assert.ok(C.dateOK(day));assert.ok(!C.dateOK('2026-02-30'));assert.ok(!C.dateOK('2026-13-01'));});
test('only suppliers with daily transactions included; merge by stable identity',()=>{
 const db=seed();add(db);add(db,'settlement',{amount:'500'});add(db,'settlement',{supplierId:'s2',amount:'800'});balance(db,620000);
 const receipt=C.receipt(db,day);assert.match(receipt,/虚拟供应商甲：¥510.00/);assert.match(receipt,/今日支出总计：¥1,310.00/);assert.ok(!receipt.includes('无交易对象'));assert.equal(db.entries.length,3);assert.ok(!receipt.includes('客户售后退款'));assert.ok(!receipt.includes('内部内容'));
 db.suppliers[1].name=db.suppliers[0].name;assert.equal(C.receipt(db,day).match(/虚拟供应商甲：/g).length,2);
});
test('refund only; customer code, name, both; same names remain separate',()=>{
 const db=seed();add(db,'refund');add(db,'refund',{amount:'239'});add(db,'refund',{code:'',name:'重名'});add(db,'refund',{code:'',name:'重名'});add(db,'refund',{code:'C000342',name:''});balance(db);
 const s=C.receipt(db,day);assert.match(s,/C000341（小王）：¥249.00/);assert.match(s,/C000342：¥10.00/);assert.equal(s.match(/重名：¥10.00/g).length,2);assert.ok(!s.includes('供应商结算'));assert.throws(()=>add(db,'refund',{code:'',name:''}));
});
test('both classifications; cross date; empty day and zero balance',()=>{
 const db=seed();add(db);add(db,'refund',{amount:'249'});balance(db);
 const s=C.receipt(db,day);assert.match(s,/供应商结算/);assert.match(s,/客户售后退款/);assert.match(s,/今日支出总计：¥259.00/);assert.match(s,/企业支付宝余额：¥0.00/);
 const next='2026-12-04';assert.throws(()=>C.receipt(db,next),/先填写/);db.balances[next]={amountCents:200,updatedAt:stamp};const empty=C.receipt(db,next);assert.ok(!empty.includes('结算：'));assert.match(empty,/¥2.00/);
 add(db,'refund',{date:next,amount:'100'});assert.match(C.receipt(db,day),/¥259.00/);
});
test('edit and revoke retain original snapshots and recalculate business dates',()=>{
 const db=seed();add(db);balance(db);db.balances['2026-12-04']={amountCents:0,updatedAt:stamp};const e=db.entries[0];C.saveEntry(db,{kind:'settlement',date:'2026-12-04',channelId:C.ALIPAY,supplierId:'s2',amount:'20',note:'改'},e.id,stamp,'unused');
 assert.equal(db.entries.length,1);assert.equal(db.history[1].before.amountCents,1000);assert.ok(!C.receipt(db,day).includes('今日支出'));
 C.revoke(db,e.id,stamp);assert.equal(db.history[2].before.revoked,false);assert.equal(db.entries[0].revoked,true);assert.ok(!C.receipt(db,'2026-12-04').includes('供应商结算：'));assert.throws(()=>C.revoke(db,e.id,stamp));
});
test('missing old module is empty; JSON roundtrip preserves history, no reserve fields',()=>{
 const db=seed();add(db);balance(db);C.revoke(db,db.entries[0].id,stamp);const restored=C.validate(JSON.parse(JSON.stringify(db)));assert.deepEqual(restored,db);assert.equal(C.empty().entries.length,0);assert.ok(!JSON.stringify(db).includes('crmStatus'));assert.equal(C.receipt(restored,day),C.receipt(db,day));
});
test('invalid imported document rejected including cents, dates, duplicate IDs, audit, overflow',()=>{
 const db=seed();add(db);for(const change of [d=>d.entries[0].amountCents=1.1,d=>d.entries.push(d.entries[0]),d=>d.entries[0].date='2026-02-30',d=>d.entries[0].supplierId='absent',d=>d.history.push({action:'edit',at:stamp,id:'x',before:{}}),d=>d.balances[day]={amountCents:'0',updatedAt:stamp}]){const d=structuredClone(db);change(d);assert.throws(()=>C.validate(d));}
 const d=seed();add(d,'settlement',{amount:'90071992547409.90'});assert.throws(()=>add(d,'settlement',{amount:'1'}));
});
test('snapshot conflict and double submission only persist once',async()=>{
 const s=memory();let mutate=0;const apply=d=>{mutate++;d.suppliers=seed().suppliers;add(d);return d;};await C.commit(s,locks,'test',null,apply);await assert.rejects(C.commit(s,locks,'test',null,apply),/其他窗口/);assert.equal(mutate,1);assert.equal(JSON.parse(s.getItem('test')).entries.length,1);
});
test('single-key atomic failure; invalid mutation and cancelled/no mutation preserve data',async()=>{
 const s=memory();await C.commit(s,locks,'test',null,d=>{d.suppliers=seed().suppliers;add(d);return d;});const before=s.getItem('test');
 const failing={getItem:s.getItem,setItem(){throw Error('quota');}};
 await assert.rejects(C.commit(failing,locks,'test',before,d=>{add(d);return d;}),/quota/);assert.equal(s.getItem('test'),before);
 await assert.rejects(C.commit(s,locks,'test',before,d=>{d.entries[0].amountCents=-1;return d;}));assert.equal(s.getItem('test'),before);await assert.rejects(C.commit(s,null,'test',before,d=>d),/Web Locks/);
});
test('formal/test keys and customer reserve never touched; balance update remains one day',async()=>{
 const s=memory();s.setItem('zy_kb_customer_reserve_v1','protected');s.setItem('zy_kb_customer_reserve_test_v1','protected-test');
 const formal='zy_kb_alipay_receipts_v1',testKey='zy_kb_alipay_receipts_test_v1';
 let r=await C.commit(s,locks,testKey,null,d=>balance(d,100));r=await C.commit(s,locks,testKey,r.raw,d=>balance(d,0));
 assert.equal(Object.keys(r.db.balances).length,1);assert.equal(s.getItem(formal),null);assert.equal(s.getItem('zy_kb_customer_reserve_v1'),'protected');assert.equal(s.getItem('zy_kb_customer_reserve_test_v1'),'protected-test');assert.deepEqual(C.validate(JSON.parse(s.getItem(testKey))),r.db);
});
function oldV9(){const d=seed();add(d);balance(d,620000);C.saveEntry(d,{kind:'settlement',date:day,channelId:C.ALIPAY,supplierId:'s1',amount:'20',note:'原修改'},d.entries[0].id,stamp,'unused');const legacy=structuredClone(d);legacy.version=1;delete legacy.channels;delete legacy.employees;delete legacy.categories;for(const e of [...legacy.entries,...legacy.history.filter(h=>h.before&&h.action==='edit').map(h=>h.before)]){delete e.channelId;delete e.purpose;}return legacy;}
function freshInput(kind='settlement',overrides={}){return {kind,date:day,channelId:C.ALIPAY,supplierId:'s1',amount:'10',note:'内部',purpose:'用途',...overrides};}
test('legacy V9 migration preserves all identities, cents, balances and history; pure and idempotent',()=>{
 const legacy=oldV9(),original=JSON.stringify(legacy),d=C.read(legacy);assert.equal(d.version,2);assert.equal(JSON.stringify(legacy),original);assert.deepEqual(d.suppliers,legacy.suppliers);assert.deepEqual(d.balances,legacy.balances);assert.equal(d.entries[0].id,legacy.entries[0].id);assert.equal(d.entries[0].amountCents,2000);assert.equal(d.entries[0].channelId,C.ALIPAY);assert.equal(d.history[1].before.channelId,C.ALIPAY);assert.equal(d.history[1].before.amountCents,1000);assert.deepEqual(C.read(d),d);assert.equal(d.entries.length,1);const padded=oldV9();padded.suppliers[0].name=' 虚拟旧供应商 ';const p=C.read(padded);C.saveEntry(p,freshInput('settlement',{supplierName:' 虚拟旧供应商 '}),'',stamp,'padded');assert.equal(p.suppliers[0].name,padded.suppliers[0].name);assert.equal(p.suppliers.length,padded.suppliers.length);
});
test('legacy restore works; unsupported version and conflicting built-in identities fail atomically',async()=>{
 const backup={backupType:'zy-kb-alipay-receipts',space:'test',exportedAt:stamp,data:oldV9()};const d=C.restore(backup,'test');assert.equal(d.version,2);assert.match(C.receipt(d,day),/支付宝支出合计：¥20.00/);
 for(const bad of [{...backup,space:'formal'},{...backup,data:{...d,version:99}},{...backup,data:{...d,channels:d.channels.map(c=>c.id===C.ALIPAY?{...c,name:'公户'}:c)}},{...backup,data:{...d,channels:[...d.channels,d.channels[0]]}}])assert.throws(()=>C.restore(bad,'test'));
 const storage=memory();storage.setItem('test',JSON.stringify(backup.data));const before=storage.getItem('test');await assert.rejects(C.commit({...storage,setItem(){throw Error('quota');}},locks,'test',before,next=>C.saveBalance(next,day,'0',stamp)),/quota/);assert.equal(storage.getItem('test'),before);const r=await C.commit(storage,locks,'test',before,next=>C.saveBalance(next,day,'0',stamp));assert.equal(r.db.version,2);assert.equal(r.db.entries.length,1);
});
test('direct new supplier and custom channel are saved together; failed validation leaves no orphan',()=>{
 const db=seed(),before=JSON.stringify(db),input=freshInput('settlement',{supplierId:'',supplierName:'新供应商',supplierCreate:'yes',channelId:'',channelName:'自定义渠道',channelCreate:'yes'});
 for(const bad of [{...input,amount:'1.001'},{...input,date:'2026-02-30'},{...input,supplierCreate:''},{...input,channelCreate:''}]){assert.throws(()=>C.saveEntry(db,bad,'',stamp,'r',{supplier:'s-new',channel:'c-new'}));assert.equal(JSON.stringify(db),before);}
 C.saveEntry(db,input,'',stamp,'new',{supplier:'s-new',channel:'c-new'});assert.equal(db.suppliers.length,4);assert.equal(db.channels.length,4);assert.equal(db.entries[0].supplierId,'s-new');assert.equal(db.entries[0].channelId,'c-new');
});
test('obvious duplicate names prompt explicit historical reuse; close names stay distinct',()=>{
 const db=seed();db.suppliers[0].name='ACME  公司';assert.throws(()=>C.saveEntry(db,freshInput('settlement',{supplierId:'',supplierName:' ａｃｍｅ 公司 ',supplierCreate:'yes'}),'',stamp,'x',{supplier:'s-new'}),/重复名称/);assert.equal(db.suppliers.length,3);
 C.saveEntry(db,freshInput('settlement',{supplierId:'',supplierName:'ACME 公司分部',supplierCreate:'yes'}),'',stamp,'x',{supplier:'s-new'});assert.equal(db.suppliers.length,4);
 const before=JSON.stringify(db);assert.throws(()=>C.saveEntry(db,freshInput('settlement',{supplierName:'另一个名称'}),'',stamp,'y'),/重新选择/);assert.equal(JSON.stringify(db),before);
});
test('channels are explicit for new settlement/refund and same supplier never merges across channels',()=>{
 const db=seed();assert.throws(()=>C.saveEntry(db,freshInput('settlement',{channelId:''}),'',stamp,'none'));
 add(db,'settlement',{amount:'500'});add(db,'settlement',{channelId:'channel-bank',amount:'800'});add(db,'refund',{channelId:'channel-wecom',amount:'249'});balance(db,620000);
 const text=C.receipt(db,day);assert.match(text,/支付宝支出合计：¥500.00/);assert.match(text,/公户支出合计：¥800.00/);assert.match(text,/企业微信支出合计：¥249.00/);assert.match(text,/今日支出总计：¥1,549.00/);assert.equal(text.match(/虚拟供应商甲：/g).length,2);assert.ok(!text.includes('虚拟供应商乙'));
});
test('employee reimbursement requires employee/category/project; fixed alipay; new identities atomic',()=>{
 const db=seed(),before=JSON.stringify(db),input=freshInput('reimbursement',{employeeId:'employee-1',categoryId:'category-2',purpose:'打印纸',amount:'80'});
 for(const bad of [{...input,channelId:'channel-bank'},{...input,employeeId:''},{...input,categoryId:''},{...input,purpose:''}]){assert.throws(()=>C.saveEntry(db,bad,'',stamp,'r'));assert.equal(JSON.stringify(db),before);}
 C.saveEntry(db,input,'',stamp,'r');assert.equal(db.entries[0].channelId,C.ALIPAY);assert.equal(db.entries.length,1);assert.equal(db.suppliers.length,3);
 C.saveEntry(db,{...input,employeeId:'',employeeName:'虚拟小张',employeeCreate:'yes',categoryId:'',categoryName:'新类别',categoryCreate:'yes'},'',stamp,'new',{employee:'employee-new',category:'category-new'});balance(db);
 assert.match(C.receipt(db,day),/小薛｜办公用品｜打印纸：¥80.00/);assert.match(C.receipt(db,day),/虚拟小张｜新类别｜打印纸：¥80.00/);
});
test('single receipts use exact saved fields without daily balance, IDs or private fields; revoked rejects',()=>{
 const db=seed();C.saveEntry(db,freshInput('reimbursement',{employeeId:'employee-1',categoryId:'category-2',purpose:'打印纸',amount:'80'}),'',stamp,'r');const text=C.singleReceipt(db,'r');assert.match(text,/报销人员：小薛/);assert.match(text,/费用类别：办公用品/);assert.match(text,/报销金额：¥80.00/);assert.ok(!text.includes('余额'));assert.ok(!text.includes('内部'));assert.throws(()=>C.receipt(db,day),/先填写/);C.revoke(db,'r',stamp);assert.throws(()=>C.singleReceipt(db,'r'),/撤销/);
 const d=seed();add(d,'settlement',{purpose:''});const single=C.singleReceipt(d,d.entries[0].id);assert.ok(!single.includes('用途'));assert.match(single,/付款渠道：企业支付宝/);
});
test('only other-channel payments still show alipay balance exactly once without fabricated channel',()=>{
 const db=seed();add(db,'settlement',{channelId:'channel-bank'});balance(db,0);const text=C.receipt(db,day);assert.equal(text.match(/企业支付宝余额/g).length,1);assert.ok(!text.includes('支付宝支出合计'));assert.ok(!text.includes('\n企业支付宝\n'));assert.match(text,/今日支出总计：¥10.00/);
});
test('filters only affect unified details; revoked default hidden; stable date/order sorting',()=>{
 const db=seed();add(db);add(db,'refund',{channelId:'channel-bank',name:'筛选客户'});add(db,'settlement',{date:'2026-12-04'});balance(db);const text=C.receipt(db,day),second=db.entries[1];C.revoke(db,db.entries[0].id,stamp);
 const filters={from:day,to:day,kind:'refund',channelId:'channel-bank',keyword:'筛选',status:'active'};assert.deepEqual(C.filterEntries(db,filters).map(e=>e.id),[second.id]);assert.equal(C.filterEntries(db,{from:day,to:day,status:'active'}).length,1);assert.equal(C.filterEntries(db,{from:day,to:day,status:'revoked'}).length,1);assert.equal(C.filterEntries(db,{status:'all'})[0].date,'2026-12-04');assert.equal(C.summary(db,day).total,1000);assert.match(C.receipt(db,day),/公户支出合计/);assert.ok(text.includes('支付宝支出合计'));
});
test('edits change object/channel/project and audit snapshot; backup references preserved or rejected',()=>{
 const db=seed();add(db);const e=db.entries[0];C.saveEntry(db,freshInput('settlement',{channelId:'channel-bank',supplierId:'s2',purpose:'修改后用途',amount:'25'}),e.id,stamp,'unused');balance(db);assert.equal(C.summary(db,day).channels[0].id,'channel-bank');assert.equal(db.history[1].before.channelId,C.ALIPAY);assert.match(C.singleReceipt(db,e.id),/修改后用途/);
 const backup=C.backup(db,'test',stamp);assert.deepEqual(C.restore(backup,'test'),db);
 for(const mutate of [d=>d.channels=d.channels.filter(c=>c.id!=='channel-bank'),d=>d.suppliers=d.suppliers.filter(s=>s.id!=='s1'),d=>d.categories.push(d.categories[0]),d=>d.entries[0].supplierId='other']){const bad=structuredClone(backup);mutate(bad.data);assert.throws(()=>C.restore(bad,'test'));}
});
test('failed combined new employee/category save and stale snapshot do not leak objects',async()=>{
 const s=memory(),db=seed();s.setItem('test',JSON.stringify(db));const before=s.getItem('test'),input=freshInput('reimbursement',{employeeId:'',employeeName:'新员工',employeeCreate:'yes',categoryId:'',categoryName:'新费用',categoryCreate:'yes'});
 await assert.rejects(C.commit({...s,setItem(){throw Error('quota');}},locks,'test',before,d=>C.saveEntry(d,input,'',stamp,'r',{employee:'en',category:'cn'})),/quota/);assert.equal(s.getItem('test'),before);
 await C.commit(s,locks,'test',before,d=>C.saveBalance(d,day,'0',stamp));await assert.rejects(C.commit(s,locks,'test',before,d=>C.saveEntry(d,input,'',stamp,'r',{employee:'en',category:'cn'})),/其他窗口/);assert.equal(JSON.parse(s.getItem('test')).employees.length,3);
});
test('refund code grouping stays inside channel; different codes and name-only duplicates remain separate',()=>{
 const db=seed();add(db,'refund',{amount:'10'});add(db,'refund',{amount:'20'});add(db,'refund',{amount:'30',channelId:'channel-bank'});add(db,'refund',{amount:'5',code:'C000342'});add(db,'refund',{amount:'5',code:'',name:'同名'});add(db,'refund',{amount:'5',code:'',name:'同名'});balance(db);
 const text=C.receipt(db,day);assert.equal(text.match(/C000341（小王）：¥30.00/g).length,2);assert.equal(text.match(/同名：¥5.00/g).length,2);assert.match(text,/C000342（小王）：¥5.00/);assert.match(text,/今日支出总计：¥75.00/);
});
test('null, array and unknown data version are rejected without attempting an upgrade',()=>{for(const invalid of [null,[],{}, {version:3}])assert.throws(()=>C.read(invalid));});
