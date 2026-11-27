(function (root) {
  'use strict';
  const iso = (year, month, day) => `${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
  function parse(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
    if (!match) return null;
    const [year,month,day]=match.slice(1).map(Number), date=new Date(year,month-1,day);
    return year>=1900 && year<=2200 && date.getFullYear()===year && date.getMonth()===month-1 && date.getDate()===day ? {year,month,day} : null;
  }
  function days(year,month) { return { offset:new Date(year,month-1,1).getDay(), count:new Date(year,month,0).getDate() }; }
  function current() { const d=new Date(); return iso(d.getFullYear(),d.getMonth()+1,d.getDate()); }
  let popup=null;
  function close() { popup?.remove(); popup=null; }
  function open(input) {
    close();
    let cursor=parse(input.value)||parse(current());
    const el=document.createElement('dialog'); popup=el; el.className='reserve-calendar'; el.setAttribute('aria-label','选择业务日期');
    function choose(value) {
      input.value=value; close(); input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true})); input.focus();
    }
    function draw() {
      const grid=days(cursor.year,cursor.month);
      el.innerHTML=`<header><button type="button" data-calendar-step="-1" aria-label="上个月">‹</button><select aria-label="年份" data-calendar-year>${Array.from({length:301},(_,i)=>1900+i).map(year=>`<option${year===cursor.year?' selected':''}>${year}</option>`).join('')}</select><select aria-label="月份" data-calendar-month>${Array.from({length:12},(_,i)=>`<option value="${i+1}"${i+1===cursor.month?' selected':''}>${i+1}月</option>`).join('')}</select><button type="button" data-calendar-step="1" aria-label="下个月">›</button></header><div class="reserve-calendar-grid">${'日一二三四五六'.split('').map(day=>`<span>${day}</span>`).join('')}${'<span></span>'.repeat(grid.offset)}${Array.from({length:grid.count},(_,i)=>{const date=iso(cursor.year,cursor.month,i+1);return `<button type="button" data-calendar-date="${date}"${date===input.value?' aria-current="date"':''}>${i+1}</button>`;}).join('')}</div><footer><button type="button" data-calendar-date="${current()}">今天</button>${input.required ? '' : '<button type="button" data-calendar-clear>清空</button>'}<button type="button" data-calendar-close>取消</button></footer>`;
    }
    el.addEventListener('click',event=>{
      const target=event.target.closest('button');
      if(target?.dataset.calendarDate) choose(target.dataset.calendarDate);
      else if(target?.hasAttribute('data-calendar-clear')) choose('');
      else if(target?.hasAttribute('data-calendar-close')) close();
      else if(target?.dataset.calendarStep) { const d=new Date(cursor.year,cursor.month-1+Number(target.dataset.calendarStep),1); if(d.getFullYear()<1900||d.getFullYear()>2200)return; cursor={year:d.getFullYear(),month:d.getMonth()+1,day:1}; draw(); }
      else if(event.target===el) { const r=el.getBoundingClientRect(); if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)close(); }
    });
    el.addEventListener('change',event=>{if(event.target.matches('[data-calendar-year]'))cursor.year=Number(event.target.value);if(event.target.matches('[data-calendar-month]'))cursor.month=Number(event.target.value);draw();});
    el.addEventListener('cancel',event=>{event.preventDefault();close();});
    document.body.appendChild(el); draw(); el.showModal();
    const r=input.getBoundingClientRect(), h=el.getBoundingClientRect().height;
    el.style.left=Math.max(8,Math.min(r.left,innerWidth-310))+'px';
    el.style.top=Math.max(8,Math.min(r.bottom+5,innerHeight-h-8))+'px';
  }
  const api={iso,parse,days,current,open,close};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else { root.ReserveCalendar=api;
    document.addEventListener('click',event=>{ const input=event.target.closest('input[data-reserve-date]'); if(input)open(input); });
    document.addEventListener('keydown',event=>{if(event.target.matches('input[data-reserve-date]')&&['Enter',' ','ArrowDown'].includes(event.key)){event.preventDefault();open(event.target);}});
  }
})(globalThis);
