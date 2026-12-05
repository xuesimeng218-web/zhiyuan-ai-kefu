const C=require('../js/alipay-balance-core.js');
const day='2026-12-03',stamp='2026-12-05T00:00:00Z';
function fixture(single=false){const d=C.empty();d.suppliers=[{id:'s-a',name:'供应商A'},{id:'s-b',name:'供应商B'}];C.setOpening(d,{date:'2026-12-02',amount:single?'6700':'7849',confirmed:'yes'},stamp,'o');let n=0;
 const add=(x)=>C.saveEntry(d,{date:day,channelId:C.ALIPAY,fundingSource:'balance',note:'保密内部备注',purpose:'',...x},'',stamp,'e'+(++n));
 add({kind:'settlement',supplierId:'s-a',amount:'500'});if(!single){add({kind:'settlement',supplierId:'s-b',amount:'800'});add({kind:'refund',code:'C000341',name:'不应输出',amount:'249'});add({kind:'refund',code:'',name:'小王',amount:'100'});}return d;}
const sample1='【2026年12月3日】\n\n供应商结算：\n供应商A：¥500.00\n供应商B：¥800.00\n结算合计：¥1,300.00\n\n客户售后退款：\nC000341：¥249.00\n微信名小王：¥100.00\n退款合计：¥349.00\n\n今日支出合计：¥1,649.00\n企业支付宝余额：¥6,200.00\n\n请核对，如有出入请及时反馈。';
const sample2='【2026年12月3日】\n\n供应商结算：\n供应商A：¥500.00\n\n今日支出合计：¥500.00\n企业支付宝余额：¥6,200.00\n\n请核对，如有出入请及时反馈。';
module.exports={C,fixture,sample1,sample2,day,stamp};
