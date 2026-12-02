// Actual Chrome acceptance. Fresh profile + incognito context + random localhost origin.
// Downloads and screenshots are synthetic and stay outside the repository.
const {spawn}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),artifacts=process.env.RESERVE_QA_ARTIFACTS || fs.mkdtempSync(path.join(os.tmpdir(),'reserve-v8-artifacts-'));
fs.mkdirSync(artifacts,{recursive:true});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<120;i++){const v=await fn();if(v)return v;await delay(100);}throw Error('Acceptance wait timed out');}
(async()=>{
  const preview=spawn(process.execPath,[path.join(__dirname,'reserve-preview.cjs')],{cwd:root});
  let output='';preview.stdout.on('data',d=>output+=d);
  const url=await until(()=>output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]);
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'reserve-v8-chrome-'));
  const chrome=spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*',`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','about:blank'],{stdio:'ignore'});
  let ws;
  try {
    const portFile=path.join(profile,'DevToolsActivePort');await until(()=>fs.existsSync(portFile));
    const [port,endpoint]=fs.readFileSync(portFile,'utf8').trim().split('\n');
    ws=new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
    let sequence=0;const requests=new Map();ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.id){const p=requests.get(m.id);requests.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}};
    const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++sequence;requests.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});
    const {browserContextId}=await send('Target.createBrowserContext');
    await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:artifacts,browserContextId});
    await send('Browser.grantPermissions',{origin:url,browserContextId,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
    const {targetId}=await send('Target.createTarget',{url:'about:blank',browserContextId});
    const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
    const cdp=(method,params)=>send(method,params,sessionId);
    await cdp('Page.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
    await cdp('Page.navigate',{url});
    async function evaluate(expression){const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
    const read=()=>evaluate(`JSON.parse(localStorage.getItem('zy_kb_customer_reserve_v1') || '{"customers":[],"entries":[]}')`);
    const click=selector=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});e.click();})()`);
    const action=(name)=>click(`[data-reserve-action="${name}"]`);
    const fill=values=>evaluate(`(()=>{for(const [k,v] of Object.entries(${JSON.stringify(values)})){const e=document.querySelector('#reserveDialog [name="'+k+'"]');if(!e)throw Error('Missing field '+k);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}})()`);
    const submit=()=>click('#reserveDialog button[type="submit"]');
    const close=()=>action('close');
    const waitDialog=type=>until(()=>evaluate(`document.querySelector('#reserveDialog')?.reserveContext?.type===${JSON.stringify(type)}`));
    const screenshot=async name=>{const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(artifacts,name+'.png'),Buffer.from(r.data,'base64'));};
    const checks=[];function passed(name){checks.push(name);console.log('PASS '+name);}
    await until(()=>evaluate(`!!document.querySelector('[data-reserve-action="customer"]')`));
    // Stub native confirmations only in this isolated synthetic context.
    await evaluate(`window.confirm=()=>true;window.alert=m=>{window.qaAlert=m;};`);
    await action('customer');await waitDialog('opening');
    await fill({code:'C987651',name:'虚拟验收备注：保留原备注',amount:'1000.00'});
    assert.equal(await evaluate(`document.querySelector('#reserveDialog button[type="submit"]').disabled`),true);
    await fill({fundingNote:'已有套餐内扣除'});
    assert.match(await evaluate(`document.querySelector('[data-reserve-confirm]').textContent`),/请选择是否需要录入 CRM/);
    await screenshot('02-crm-required');
    await fill({crmStatus:'pending'});await submit();await waitDialog('receipt');
    let db=await read();assert.equal(db.customers[0].fundingNote,'已有套餐内扣除');assert.equal(db.entries[0].crmStatus,'pending');assert.equal(db.entries.length,1);
    const initialReceipt=await evaluate(`document.querySelector('[data-reserve-receipt]').value`);assert.doesNotMatch(initialReceipt,/CRM|资金说明|C987651|备注/);
    await screenshot('05-v7-receipt');await action('copy');
    assert.match(await evaluate(`document.querySelector('[data-reserve-copy-status]').textContent`),/已复制/);
    assert.equal(await evaluate(`navigator.clipboard.readText()`),initialReceipt);await close();passed('atomic opening, required choices, V7 receipt and actual clipboard');
    assert.equal(await evaluate(`document.querySelectorAll('.reserve-operations > button').length`),5);
    assert.match(await evaluate(`document.querySelector('.reserve-customer-identity').textContent`),/资金说明：已有套餐内扣除.*虚拟验收备注/);
    await screenshot('01-customer-label-note');
    for(const type of ['deposit','debit','withdrawal']){
      await action(type);await waitDialog(type);
      if(type==='debit')await fill({product:'ChatGPT',package:'虚拟套餐',billingCycle:'季付',amount:'100.00',serviceAccount:'qa@example.invalid'});
      else await fill({amount:'1.00'});
      assert.equal(await evaluate(`document.querySelector('#reserveDialog [name="crmStatus"]').value`),'');
      assert.equal(await evaluate(`document.querySelector('#reserveDialog button[type="submit"]').disabled`),true);
      assert.match(await evaluate(`document.querySelector('[data-reserve-confirm]').textContent`),/请选择是否需要录入 CRM/);
      if(type==='debit') {await fill({crmStatus:'not_required'});await submit();await waitDialog('receipt');await action('copy');assert.match(await evaluate(`document.querySelector('[data-reserve-copy-status]').textContent`),/已复制/);}
      await close();
    }
    await action('refund');await fill({amount:'25.00',reason:'虚拟部分退款'});
    assert.equal(await evaluate(`document.querySelector('#reserveDialog [name="crmStatus"]').value`),'');
    assert.equal(await evaluate(`document.querySelector('#reserveDialog button[type="submit"]').disabled`),true);
    await fill({crmStatus:'pending'});await submit();await waitDialog('receipt');await action('copy');await close();
    db=await read();assert.equal(db.entries[1].crmStatus,'not_required');assert.equal(db.entries[2].crmStatus,'pending');assert.equal(db.entries[2].amount,2500);assert.equal(db.entries[2].after,92500);
    passed('all money forms require fresh CRM choice; debit and independent partial refund work');
    const count=db.entries.length,balance=db.entries.at(-1).after;
    await screenshot('03-crm-pending');await action('crm-complete');
    await until(async()=>(await read()).entries.some(e=>e.crmStatus==='completed'));
    const completed=(await read()).entries.find(e=>e.crmStatus==='completed');assert.ok(completed.crmCompletedAt);
    await screenshot('04-crm-completed');
    await click(`[data-reserve-entry="${completed.id}"] > summary`);
    await click(`[data-reserve-action="crm-history"][data-value="${completed.id}"]`);await screenshot('06-crm-audit');assert.match(await evaluate(`document.querySelector('#reserveDialog').textContent`),/待录入 → 已录入/);await close();
    await click(`[data-reserve-action="crm-edit"][data-value="${completed.id}"]`);await fill({crmStatus:'pending'});await submit();await until(async()=>(await read()).entries.find(e=>e.id===completed.id).crmStatus==='pending');
    await click(`[data-reserve-action="crm-edit"][data-value="${completed.id}"]`);await fill({crmStatus:'not_required'});await submit();await until(async()=>(await read()).entries.find(e=>e.id===completed.id).crmStatus==='not_required');
    db=await read();assert.equal(db.entries.length,count);assert.equal(db.entries.at(-1).after,balance);assert.equal(db.logs.filter(l=>l.action==='修改 CRM 状态').length,3);passed('CRM completion, corrections and audit preserve balance and count');
    // Test actual UI storage failure, preserving the form and state.
    await click(`[data-reserve-action="crm-edit"][data-value="${completed.id}"]`);await fill({crmStatus:'pending'});
    const beforeFailure=await evaluate(`localStorage.getItem('zy_kb_customer_reserve_v1')`);
    await evaluate(`window.qaSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw Error('synthetic quota failure');};`);await submit();
    await until(()=>evaluate(`document.querySelector('#reserveDialog .reserve-error')?.textContent.includes('synthetic quota')`));
    assert.equal(await evaluate(`localStorage.getItem('zy_kb_customer_reserve_v1')`),beforeFailure);assert.equal(await evaluate(`document.querySelector('#reserveDialog [name="crmStatus"]').value`),'pending');
    await evaluate(`Storage.prototype.setItem=window.qaSetItem`);await close();passed('real DOM failed save keeps prior state and form values');
    await action('maintenance');await action('excel-all');await until(()=>fs.readdirSync(artifacts).some(n=>n.endsWith('.xlsx')));
    const XLSX=require('../vendor/ledger-import/xlsx-0.20.3.min.js');const xlsxFile=fs.readdirSync(artifacts).find(n=>n.endsWith('.xlsx'));
    const wb=XLSX.read(fs.readFileSync(path.join(artifacts,xlsxFile)),{type:'buffer'}),rows=XLSX.utils.sheet_to_json(wb.Sheets['资金流水']);
    assert.equal(rows.length,count);assert.equal(rows[0].资金说明,'已有套餐内扣除');assert.ok(rows.every(e=>e.CRM状态));
    await action('backup');await until(()=>fs.readdirSync(artifacts).some(n=>n.endsWith('.json')));
    const backupFile=fs.readdirSync(artifacts).find(n=>n.endsWith('.json'));const backup=JSON.parse(fs.readFileSync(path.join(artifacts,backupFile),'utf8'));assert.equal(backup.reserve.entries.length,count);
    // Restore through the actual file input and native change handler, twice.
    const {root:dom}=await cdp('DOM.getDocument');const {nodeId}=await cdp('DOM.querySelector',{nodeId:dom.nodeId,selector:'[data-reserve-import]'});
    await cdp('DOM.setFileInputFiles',{nodeId,files:[path.join(artifacts,backupFile)]});
    await until(()=>evaluate(`document.querySelector('#preview-status').textContent.includes('备份导入完成')`));assert.equal((await read()).entries.length,count);
    await action('maintenance');const {root:dom2}=await cdp('DOM.getDocument');const {nodeId:input2}=await cdp('DOM.querySelector',{nodeId:dom2.nodeId,selector:'[data-reserve-import]'});await cdp('DOM.setFileInputFiles',{nodeId:input2,files:[path.join(artifacts,backupFile)]});await until(()=>evaluate(`!document.querySelector('#reserveDialog')`));assert.equal((await read()).entries.length,count);
    passed('actual XLSX download and JSON backup/file-input repeated restore');
    const debit=db.entries.find(e=>e.type==='debit');await click(`[data-reserve-action="delete-history"][data-value="${debit.id}"]`);
    await until(async()=>(await read()).entries.length===1);assert.equal((await read()).recycleBin[0].entries.length,2);
    await action('maintenance');await action('recycle-bin');await action('restore-history');await until(async()=>(await read()).entries.length===count);await close();
    assert.equal((await read()).entries.at(-1).after,balance);passed('actual recycle and restore retain CRM and money');
    const formal=await evaluate(`localStorage.getItem('zy_kb_customer_reserve_v1')`);
    await action('maintenance');await action('manage-tests');await close();
    await action('customer');await fill({code:'C987652',name:'虚拟测试客户',fundingNote:'套餐外扣除',amount:'5.00',crmStatus:'not_required'});await submit();await waitDialog('receipt');await close();
    await action('maintenance');await action('clear-tests');assert.equal(await evaluate(`localStorage.getItem('zy_kb_customer_reserve_v1')`),formal);assert.equal(await evaluate(`JSON.parse(localStorage.getItem('zy_kb_customer_reserve_test_v1')).entries.length`),0);passed('formal and test isolation and test clear protection');
    // Return to formal account and inspect a smaller viewport for overflow.
    await action('maintenance');await action('manage-tests');await close();
    await evaluate(`(()=>{const f=document.querySelector('[data-reserve-form="search"]');f.querySelector('[name="query"]').value='C987651';f.requestSubmit();})()`);
    await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:900,deviceScaleFactor:1,mobile:false});
    assert.equal(await evaluate(`document.documentElement.scrollWidth<=innerWidth`),true);await screenshot('07-compact-layout');
    fs.writeFileSync(path.join(artifacts,'acceptance.txt'),['V8 isolated Chrome acceptance',`Origin: ${url}`,`Directory: ${root}`,`Checks: ${checks.length}`, ...checks.map(s=>'PASS '+s),'No daily browser profile or real customer data accessed.'].join('\n'));
    console.log(`ARTIFACTS ${artifacts}`);
    await send('Target.disposeBrowserContext',{browserContextId});
  }finally{ws?.close();chrome.kill();preview.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
