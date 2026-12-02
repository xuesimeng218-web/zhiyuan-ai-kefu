// Local synthetic acceptance fixture. Only the isolated test ledger is seeded.
const http=require('node:http'), fs=require('node:fs'), path=require('node:path');
const root=path.resolve(__dirname,'..');
const allowed=new Set(['css/style.css','css/reserve.css','js/reserve-core.js','js/reserve-receipt.js','js/reserve-history.js','js/reserve-test-data.js','js/reserve-calendar.js','js/reserve.js','vendor/ledger-import/xlsx-0.20.3.min.js']);
const bootstrap=`
const C=ReserveCore, key='zy_kb_customer_reserve_test_v1';
if(!localStorage.getItem(key)) {
 let db=C.customer(C.empty(),{code:'C000341',name:'隔离虚拟验收客户',fundingNote:'已有套餐内扣除'});
 db=C.post(db,{type:'deposit',crmStatus:'pending',code:'C000341',date:'2026-11-27',amount:1800000,token:C.uid()});
 localStorage.setItem(key,JSON.stringify(db));
}
globalThis.setMode=()=>document.querySelector('.app').classList.add('reserve-mode');
globalThis.toast=message=>document.getElementById('preview-status').textContent=message;
openCustomerReserve();
`;
const server=http.createServer((req,res)=>{
 const route=new URL(req.url,'http://localhost').pathname.slice(1);res.setHeader('Cache-Control','no-store');
 if(!route) {res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>V8 · 隔离虚拟账本验收</title><link rel="stylesheet" href="/css/style.css"><link rel="stylesheet" href="/css/reserve.css"><style>.app.reserve-mode{grid-template-columns:180px minmax(0,1fr)} .sidebar{padding:24px 14px} #preview-status{position:fixed;bottom:12px;left:20px;color:#6d28d9;z-index:20;font-size:14px} </style><body><div class="app"><aside class="sidebar"><h3>智源客服知识库</h3><p>客户备用金 · V8</p><p>隔离虚拟验收</p><p>此地址仅供本地测试<br>无真实客户数据</p></aside><main id="main" class="main"></main></div><div id="preview-status" role="status"></div>${[...allowed].filter(x=>x.endsWith('.js')).map(x=>'<script src="/'+x+'"></script>').join('')}<script>${bootstrap}</script></body></html>`);}
 if(!allowed.has(route)){res.statusCode=404;return res.end();}res.setHeader('Content-Type',route.endsWith('.js')?'text/javascript':'text/css');res.end(fs.readFileSync(path.join(root,route)));
});
server.listen(0,'127.0.0.1',()=>console.log(`Isolated reserve preview: http://127.0.0.1:${server.address().port}/`));
