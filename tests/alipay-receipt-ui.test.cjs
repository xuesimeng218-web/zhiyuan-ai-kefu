const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');
const C=require('../js/alipay-receipt-core.js');
const source=fs.readFileSync(require.resolve('../js/alipay-receipt.js'),'utf8');
const formal='zy_kb_alipay_receipts_v1',testKey='zy_kb_alipay_receipts_test_v1';
function setup(seed={}){
 const m=new Map(Object.entries(seed)),status={textContent:''},host={innerHTML:'',querySelector:()=>({})},rows={innerHTML:''};let accepted=true,quota=false,clipboardError=false,copies=[],confirmations=0,locks={request:async(k,fn)=>fn()},blob,modal=null;
 const storage={getItem:k=>m.get(k)??null,setItem:(k,v)=>{if(quota)throw Error('quota');m.set(k,v);}};
 const context=vm.createContext({AlipayReceiptCore:C,structuredClone,Date,Set,Map,JSON,Number,String,Math,Blob,crypto:require('node:crypto').webcrypto,localStorage:storage,navigator:{get locks(){return locks;},clipboard:{writeText:async s=>{if(clipboardError)throw Error('denied');copies.push(s);}}},
 document:{addEventListener(){},querySelector:s=>s==='#arDialog'?modal:s.includes('data-ar-dialog-status')?(modal?status:null):s==='[data-ar-status]'?status:s==='#main'?host:s==='[data-ar-rows]'?rows:null,querySelectorAll:()=>[],body:{appendChild:n=>{modal=n;}},createElement:tag=>tag==='dialog'?{innerHTML:'',addEventListener(){},showModal(){},querySelector:()=>null,close(){},remove(){modal=null;}}:{click(){}}},addEventListener(){},
 FormData:class{constructor(f){this.entries=()=>Object.entries(f.values);}[Symbol.iterator](){return this.entries()[Symbol.iterator]();}},
 confirm:()=>{confirmations++;return accepted;},alert:s=>{status.textContent=s;},setTimeout:()=>{},URL:{createObjectURL:b=>{blob=b;return 'blob:fake';},revokeObjectURL(){}}});
 vm.runInContext(source.replace('  globalThis.AlipayReceipts=', '  globalThis.ui={click,submit,input,change,html,day:()=>day};\n  globalThis.AlipayReceipts='),context);
 host.innerHTML=context.AlipayReceipts.render();
 return {m,storage,status,context,host,rows,copies,ui:context.ui,modal:()=>modal,blob:()=>blob,setAccept:x=>accepted=x,confirmations:()=>confirmations,fail:x=>quota=x,failCopy:x=>clipboardError=x,setLocks:x=>locks=x,
 click:(action,attrs={})=>context.ui.click({target:{closest:()=>({dataset:{ar:action,...attrs}})}}),
 form:(kind,values={},id='')=>({dataset:{arForm:kind,id},values,closest(){return this;}}),
 input:f=>context.ui.input({target:{closest:s=>s==='[data-ar-form]'?f:null,matches:()=>false}}),submit:f=>context.ui.submit({target:{closest:()=>f},preventDefault(){}}),
 filter:(name,value)=>context.ui.change({target:{dataset:{arFilter:name},value,matches:s=>s==='[data-ar-filter]'}}),
 file:obj=>context.ui.change({target:{matches:s=>s==='[data-ar-file]',files:[{text:async()=>JSON.stringify(obj)}],value:''}})};
}
async function balance(x,amount='0'){await x.click('balance');const f=x.form('balance',{balance:amount});x.input(f);await x.submit(f);}
async function refund(x,values={},id=''){await x.click(id?'edit':'new',id?{id}:{kind:'refund'});await x.submit(x.form('refund',{date:x.ui.day(),amount:'249',code:'C000341',name:'虚拟小王',note:'私有备注',purpose:'退款用途',channelId:C.ALIPAY,...values},id));}
test('empty summary; missing balance blocks total; saved zero permits copy; clipboard failure shown',async()=>{
 const x=setup();assert.match(x.host.innerHTML,/尚未填写/);await x.click('copy');assert.equal(x.copies.length,0);await balance(x);await x.click('copy');assert.equal(x.copies.length,1);assert.match(x.copies[0],/企业支付宝余额：¥0.00/);assert.ok(!x.copies[0].includes('今日支出'));x.failCopy(true);await x.click('copy');assert.match(x.status.textContent,/无法复制.*denied/);
});
test('unsaved balance or transaction blocks total; cancel requires confirmation and does not save',async()=>{
 const x=setup();await balance(x,'10');await x.click('balance');const f=x.form('balance',{balance:'20'});x.input(f);await x.click('copy');assert.match(x.status.textContent,/先保存/);x.setAccept(false);await x.click('close');assert.ok(x.modal());x.setAccept(true);await x.click('close');await x.click('copy');assert.match(x.copies[0],/¥10.00/);
 await x.click('new',{kind:'refund'});const f2=x.form('refund',{amount:'99',name:'虚拟'});x.input(f2);await x.click('copy');assert.equal(x.copies.length,1);assert.match(x.status.textContent,/先保存/);
});
test('event submits refund, refresh persistence, edit, confirmed revoke and audit',async()=>{
 const x=setup();await refund(x);await balance(x,'6200');await x.click('copy');assert.match(x.copies[0],/C000341（虚拟小王）：¥249.00/);assert.ok(!x.copies[0].includes('私有备注'));
 let db=JSON.parse(x.m.get(formal));const id=db.entries[0].id;await refund(x,{amount:'100'},id);x.setAccept(false);await x.click('revoke',{id});assert.equal(JSON.parse(x.m.get(formal)).entries[0].revoked,false);x.setAccept(true);await x.click('revoke',{id});db=JSON.parse(x.m.get(formal));assert.equal(db.entries[0].revoked,true);assert.equal(db.history.filter(h=>h.action==='edit').length,1);
 const reloaded=setup(Object.fromEntries(x.m));assert.ok(!reloaded.host.innerHTML.includes('data-ar-row="'+id));assert.match(reloaded.host.innerHTML,/¥6,200.00/);await reloaded.filter('status','revoked');assert.match(reloaded.rows.innerHTML,/已撤销/);
});
test('double submit pending lock writes once; failed save retains dialog, inputs and storage',async()=>{
 const x=setup();let release;x.setLocks({request:async(k,fn)=>{await new Promise(r=>release=r);return fn();}});
 await x.click('new',{kind:'refund'});const f=x.form('refund',{date:x.ui.day(),amount:'10',code:'',name:'虚拟',note:'',channelId:C.ALIPAY});x.input(f);const first=x.submit(f);await x.submit(f);release();await first;assert.equal(JSON.parse(x.m.get(formal)).entries.length,1);
 const before=x.m.get(formal);x.setLocks({request:async(k,fn)=>fn()});x.fail(true);await x.click('new',{kind:'refund'});x.input(f);await x.submit(f);assert.equal(x.m.get(formal),before);assert.match(x.status.textContent,/保存失败/);assert.ok(x.modal());await x.click('copy');assert.match(x.status.textContent,/先保存/);
});
test('stale snapshot prevents save/copy/backup; formal/test separation',async()=>{
 const x=setup();await balance(x);const before=x.m.get(formal);x.m.set(formal,JSON.stringify({...JSON.parse(before),revision:99}));await x.click('copy');assert.match(x.status.textContent,/数据已变更/);await x.click('balance');await x.submit(x.form('balance',{balance:'10'}));assert.match(x.status.textContent,/其他窗口/);await x.click('close');await x.click('backup');assert.match(x.status.textContent,/刷新后备份/);
 const y=setup();await y.click('space');await balance(y,'12');assert.equal(y.m.has(formal),false);assert.equal(JSON.parse(y.m.get(testKey)).balances[y.ui.day()].amountCents,1200);assert.ok(![...y.m.keys()].some(k=>k.includes('customer_reserve')));await y.click('space');assert.match(y.host.innerHTML,/尚未填写/);
});
test('JSON restore roundtrip, cancellation, wrong space, invalid/old/future backup and quota atomicity',async()=>{
 const x=setup();await balance(x,'120');await x.click('backup');const backup=JSON.parse(await x.blob().text());await balance(x,'240');const before=x.m.get(formal);
 x.setAccept(false);await x.file(backup);assert.equal(x.m.get(formal),before);x.setAccept(true);
 for(const bad of [{...backup,space:'test'},{backupType:'zy-kb-ledger-backup'},{...backup,data:{version:1}},{...backup,data:{...backup.data,version:99}}]){await x.file(bad);assert.equal(x.m.get(formal),before);assert.match(x.status.textContent,/恢复失败/);}
 x.fail(true);await x.file(backup);assert.equal(x.m.get(formal),before);x.fail(false);await x.file(backup);assert.equal(JSON.parse(x.m.get(formal)).balances[x.ui.day()].amountCents,12000);
});
test('cross date supplement and detail filters leave day summary and total receipt unchanged',async()=>{
 const x=setup();await balance(x,'10');const original=x.ui.day();await x.click('next');await refund(x,{date:original,amount:'1',code:'',name:'虚拟'});assert.ok(!x.host.innerHTML.includes('data-ar-row='));await x.click('prev');assert.match(x.host.innerHTML,/虚拟/);
 await x.click('copy');const total=x.copies.at(-1);await x.filter('kind','settlement');assert.match(x.rows.innerHTML,/没有符合/);await x.click('copy');assert.equal(x.copies.at(-1),total);assert.match(x.host.innerHTML,/全部渠道、全部业务/);
});
test('single receipt needs no balance and matches view; navigation name/position; safe escaped display',async()=>{
 const index=fs.readFileSync(require.resolve('../index.html'),'utf8');assert.ok(index.indexOf('data-ledger-view="alipay"')<index.indexOf('data-ledger-view="manual"'));assert.match(index,/企业付款与余额回执/);
 const x=setup();assert.match(x.context.AlipayReceipts.dataTools(),/旧记账台备份不含回执/);await refund(x,{name:'<script>虚拟</script>'});assert.ok(!x.host.innerHTML.includes('<script>虚拟'));assert.match(x.host.innerHTML,/&lt;script&gt;虚拟/);
 const id=JSON.parse(x.m.get(formal)).entries[0].id;await x.click('view-entry',{id});assert.match(x.modal().innerHTML,/&lt;script&gt;虚拟/);await x.click('copy-entry',{id});assert.match(x.copies[0],/退款金额：¥249.00/);assert.ok(!x.copies[0].includes('余额'));await x.click('close');await x.click('view-total');assert.match(x.status.textContent,/先填写/);
});
test('new supplier and channel do not leak from cancelled, invalid or storage-failed dialog',async()=>{
 const x=setup();await x.click('new',{kind:'settlement'});const before=x.m.get(formal),values={date:x.ui.day(),amount:'10',note:'',supplierName:'虚拟新供应商',supplierCreate:'yes',channelName:'虚拟新渠道',channelCreate:'yes'};const f=x.form('settlement',values);x.input(f);x.setAccept(true);await x.click('close');assert.equal(x.m.get(formal),before);
 await x.click('new',{kind:'settlement'});x.fail(true);await x.submit(f);assert.equal(x.m.get(formal),before);assert.ok(x.modal());x.fail(false);await x.submit({...f,values:{...values,amount:'1.001'}});assert.equal(x.m.get(formal),before);await x.submit(f);const d=JSON.parse(x.m.get(formal));assert.equal(d.entries.length,1);assert.equal(d.suppliers.length,1);assert.equal(d.channels.length,4);
});
test('keyword blur does not rebuild rows between pointerdown and click on row actions',async()=>{
 const x=setup();await refund(x);let writes=0;Object.defineProperty(x.rows,'innerHTML',{set(){writes++;},get(){return '';}});
 x.ui.input({target:{value:'虚拟',closest:()=>null,matches:s=>s==='[data-ar-filter="keyword"]'}});assert.equal(writes,1);
 await x.filter('keyword','虚拟');assert.equal(writes,1,'blur change must not replace the button being clicked');
 const id=JSON.parse(x.m.get(formal)).entries[0].id;await x.click('view-entry',{id});assert.ok(x.modal());
});
test('custom channel names are escaped in summary/filter/table and receipt dialogs',async()=>{
 const db=C.empty();db.channels.push({id:'custom',name:'<img src=x onerror="bad()">'});C.saveEntry(db,{kind:'refund',date:C.localDate(),code:'',name:'虚拟客户',channelId:'custom',amount:'1',note:'',purpose:''},'',new Date().toISOString(),'r');
 const x=setup({[formal]:JSON.stringify(db)});assert.ok(!x.host.innerHTML.includes('<img src=x'));assert.match(x.host.innerHTML,/&lt;img/);await x.click('view-entry',{id:'r'});assert.ok(!x.modal().innerHTML.includes('<img src=x'));assert.match(x.modal().innerHTML,/&lt;img/);
});
