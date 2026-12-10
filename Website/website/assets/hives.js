/* ---------- My Hives: the real dashboard. Log in, see your own hives live, add a hive with a pairing code. ---------- */
(function(){
var root=document.documentElement,NS='http://www.w3.org/2000/svg',API='https://api.combguard.com';
function $(id){return document.getElementById(id);}
if(!$('h-app'))return;
function el(t,a,p){var e=document.createElementNS(NS,t);for(var k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e;}
function cl(v,a,b){return v<a?a:v>b?b:v;}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function store(k,v){try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v);}catch(e){return null;}}
function api(path,body){return fetch(API+path,{method:body?'POST':'GET',credentials:'include',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined})
  .then(function(r){return r.json().catch(function(){return {};}).then(function(d){return {ok:r.ok,status:r.status,data:d};});})
  .catch(function(){return {ok:false,status:0,data:{error:'Couldn’t reach CombGuard. Check your internet.'}};});}

/* ---------- units: readings arrive in °C and kg ---------- */
var units=store('cg-units')==='si'?'si':'us';
function T(c){return c==null?null:units==='us'?c*9/5+32:c;}
function Wt(kg){return kg==null?null:units==='us'?kg*2.20462:kg;}
var M=[
  {k:'weight_kg',l:'Weight',u:function(){return units==='us'?'lb':'kg';},cv:Wt,d:1},
  {k:'brood_temp_c',l:'Brood temp',u:function(){return units==='us'?'°F':'°C';},cv:T,d:1},
  {k:'co2_ppm',l:'CO₂',u:function(){return 'ppm';},d:0},
  {k:'inside_rh',l:'Humidity inside',u:function(){return '%';},d:0},
  {k:'sound_hz',l:'Hum pitch',u:function(){return 'Hz';},d:0},
  {k:'outside_temp_c',l:'Outside',u:function(){return units==='us'?'°F':'°C';},cv:T,d:0},
  {k:'battery_v',l:'Battery',u:function(){return 'V';},d:2}];
function mOf(k){for(var i=0;i<M.length;i++)if(M[i].k===k)return M[i];}
function v(m,r){var x=r?r[m.k]:null;if(x==null||!isFinite(+x))return null;return m.cv?m.cv(+x):+x;}

/* status ranges in °C / % / ppm / V / kg (starting points; tune them with your bee lab) */
var R={brood:[[32,36],[30,37]],rh:[[50,70],[40,80]],co2:[[0,6000],[0,10000]],batt:[[3.7,5],[3.5,5]]};
function lvl(x,r){if(x==null)return 0;return x>=r[0][0]&&x<=r[0][1]?1:x>=r[1][0]&&x<=r[1][1]?2:3;}

/* ---------- state ---------- */
var user=null,hives=[],latest={},sel=store('cg-hive'),metric='weight_kg',hours=24,table=false,rows=[],cmp={},lastLoad=0,timer=0,pollT=0;
var COLS=['var(--s1)','var(--s2)','var(--s3)','#2F9E44','#C2255C','#1971C2'];
var DAYS=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'],MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function hm(ts){var d=new Date(ts),h=d.getHours(),m=d.getMinutes(),ap=h>=12?'pm':'am';h=h%12||12;return h+':'+(m<10?'0':'')+m+' '+ap;}
function dayName(ts){var d=new Date(ts),t=new Date();if(d.toDateString()===t.toDateString())return 'Today';t.setDate(t.getDate()-1);if(d.toDateString()===t.toDateString())return 'Yesterday';return DAYS[d.getDay()]+' '+MON[d.getMonth()]+' '+d.getDate();}
function ago(iso){if(!iso)return 'no readings yet';var m=Math.round((Date.now()-new Date(iso))/6e4);if(m<1)return 'just now';if(m<60)return m+' min ago';var h=Math.floor(m/60);return h<48?h+' hr ago':Math.floor(h/24)+' days ago';}
function ageMin(iso){return iso?(Date.now()-new Date(iso))/6e4:Infinity;}
/* how often the selected hive reads, and when a missing reading counts as late / offline */
function every(h){h=h||cur();return h&&h.interval_min?+h.interval_min:15;}
function lateMin(h){return Math.max(45,every(h)*2+15);}
function offMin(h){return Math.max(180,every(h)*4+30);}
function everyText(m){return m%60===0?(m===60?'every hour':'every '+m/60+' hours'):'every '+m+' min';}
function hiveCol(id){var i=0;for(var k=0;k<hives.length;k++)if(hives[k].id===id)i=k;return COLS[i%COLS.length];}
function cur(){for(var i=0;i<hives.length;i++)if(hives[i].id===sel)return hives[i];return null;}

/* ---------- views ---------- */
function show(which){$('h-loading').hidden=which!=='loading';$('h-auth').hidden=which!=='auth';$('h-app').hidden=which!=='app';$('h-acct').hidden=which!=='app';
  $('h-lede').textContent=which==='app'?'Live readings from every CombGuard on your account. Each monitor reports every 15 minutes unless you change it.':'Log in to see the CombGuard monitors on your account and add new ones.';}

/* ---------- sign in ---------- */
var signup=false;
function mode(s){signup=s;$('h-tab-in').setAttribute('aria-checked',!s);$('h-tab-up').setAttribute('aria-checked',s);$('h-f-name').hidden=!s;$('h-f-code').hidden=!s;
  $('h-go').textContent=s?'Create account':'Log in';$('h-pass').autocomplete=s?'new-password':'current-password';$('h-err').textContent='';}
$('h-tab-in').onclick=function(){mode(false);};$('h-tab-up').onclick=function(){mode(true);};
$('h-form').addEventListener('submit',function(e){e.preventDefault();var b=$('h-go');b.disabled=true;$('h-err').textContent='';
  var body={email:$('h-email').value,password:$('h-pass').value};if(signup){body.name=$('h-name').value;body.code=$('h-code').value;}
  api(signup?'/auth/signup':'/auth/login',body).then(function(r){b.disabled=false;if(!r.ok){$('h-err').textContent=r.data.error||'Something went wrong. Try again.';return;}signedIn(r.data.user);});});
$('h-logout').onclick=function(){api('/auth/logout',{}).then(function(){user=null;clearInterval(timer);show('auth');});};
function signedIn(u){user=u;$('h-who').textContent=u.name||u.email;show('app');loadAll(true);clearInterval(timer);timer=setInterval(tick,15000);}

/* ---------- data ---------- */
function loadAll(first){return Promise.all([api('/hives'),api('/latest')]).then(function(res){var h=res[0],l=res[1];
    if(h.status===401){user=null;show('auth');return;}
    if(!h.ok){$('h-upd').textContent='Couldn’t load your hives. Trying again soon.';return;}
    hives=h.data||[];latest={};(l.ok&&Array.isArray(l.data)?l.data:[]).forEach(function(r){latest[r.hive_id]=r;});
    if(!cur()){var mine=hives.filter(function(x){return x.mine;});sel=(mine[0]||hives[0]||{}).id||null;}
    renderPicker();
    var none=!hives.length;$('h-empty').hidden=!none;$('h-hive').hidden=none;
    if(none){$('h-upd').textContent='No hives yet';return;}
    return Promise.all([loadHive(),loadCompare(first)]).then(render);});}
function loadHive(){if(!sel)return Promise.resolve();return api('/history?hive='+encodeURIComponent(sel)+'&hours='+Math.max(hours,24)).then(function(r){
    rows=(r.ok&&r.data&&r.data.readings)||[];rows.forEach(function(x){x.t=new Date(x.recorded_at).getTime();});lastLoad=Date.now();});}
function loadCompare(force){if(!force&&Date.now()-(cmp._t||0)<10*6e4)return Promise.resolve();var list=hives.slice(0,6);
  return Promise.all(list.map(function(h){return api('/history?hive='+encodeURIComponent(h.id)+'&hours=168');})).then(function(res){cmp={_t:Date.now()};
    res.forEach(function(r,i){var rs=(r.ok&&r.data&&r.data.readings)||[];cmp[list[i].id]=rs.filter(function(x){return x.weight_kg!=null;}).map(function(x){return {t:new Date(x.recorded_at).getTime(),w:+x.weight_kg};});});});}
function tick(){if(document.hidden||!user)return;var h=cur();$('h-upd').textContent=liveText(h);if(Date.now()-lastLoad>6e4)loadAll(false);}
function liveText(h){if(!h)return '';var a=ageMin(h.last_seen),lt=lateMin(h),of=offMin(h);$('h-dot').style.background=a>of?'var(--crit)':a>lt?'var(--warn)':h.last_seen?'var(--good)':'var(--muted)';
  return h.last_seen?(a>of?'Offline · last reading ':a>lt?'Late · last reading ':'Live · last reading ')+ago(h.last_seen):'Waiting for the first reading';}

/* ---------- controls ---------- */
function renderPicker(){var hb=$('h-hives');hb.innerHTML='';hives.forEach(function(h){var b=document.createElement('button');b.type='button';b.setAttribute('role','radio');b.setAttribute('aria-checked',h.id===sel?'true':'false');
  b.innerHTML='<i class="sd" style="background:'+hiveCol(h.id)+'"></i><span>'+esc(h.name||h.id)+'<small>'+esc(h.shared?'Team hive':(h.location||'My hive'))+'</small></span>';
  b.onclick=function(){if(sel===h.id)return;sel=h.id;store('cg-hive',sel);renderPicker();loadHive().then(render);};hb.appendChild(b);});}
[].forEach.call(document.querySelectorAll('#h-range button'),function(b){b.onclick=function(){hours=+b.dataset.h;loadHive().then(render);};});
[].forEach.call(document.querySelectorAll('#h-units button'),function(b){b.onclick=function(){units=b.dataset.u;store('cg-units',units);render();};});
$('h-tbl-btn').onclick=function(){table=!table;this.setAttribute('aria-pressed',table);this.textContent=table?'View as chart':'View as table';renderMain();};
var tilesEl=$('h-tiles');
M.forEach(function(m){var b=document.createElement('button');b.type='button';b.className='d-tile';b.dataset.k=m.k;
  b.innerHTML='<span class="dtl">'+m.l+'</span><span class="tv"></span><span class="td"></span><svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path/></svg>';
  b.onclick=function(){metric=m.k;render();};tilesEl.appendChild(b);});

/* ---------- status + tiles ---------- */
function inRange(){var t0=Date.now()-hours*36e5;return rows.filter(function(r){return r.t>=t0;});}
function last(){return rows.length?rows[rows.length-1]:(latest[sel]||null);}
function near(t){var best=null,bd=Infinity;rows.forEach(function(r){var d=Math.abs(r.t-t);if(d<bd){bd=d;best=r;}});return bd<3*36e5?best:null;}
function renderStatus(){var h=cur(),L=last(),box=$('h-status');
  if(!L){box.innerHTML='<span class="ico" style="background:var(--muted)" aria-hidden="true">&middot;</span><div><b>'+esc(h.name)+': waiting for the first reading</b><span>Once the monitor is on and connected, its readings show up here within '+(every(h)<=15?'15 minutes':esc(everyText(every(h)).replace('every ','')))+'.</span></div>';return;}
  var why=[],worst=1,u=units==='us';function add(n,txt){if(n>1){why.push(txt);worst=Math.max(worst,n);}}
  add(lvl(L.brood_temp_c,R.brood),'brood temperature is '+fmtT(L.brood_temp_c));
  add(lvl(L.inside_rh,R.rh),'inside humidity is '+Math.round(L.inside_rh)+'%');
  add(lvl(L.co2_ppm,R.co2),'CO₂ is '+Math.round(L.co2_ppm)+' ppm');
  add(lvl(L.battery_v,R.batt),'the battery is low ('+(+L.battery_v).toFixed(2)+' V)');
  var day=rows.filter(function(r){return r.t>=Date.now()-864e5&&r.weight_kg!=null;}).map(function(r){return +r.weight_kg;});
  if(day.length>1&&L.weight_kg!=null){var drop=Math.max.apply(null,day)-L.weight_kg;add(drop>=2?3:drop>=1?2:1,'it lost '+fmtW(drop)+' in 24 hours (possible swarm or robbing)');}
  var a=ageMin(L.recorded_at);add(a>offMin(h)?3:a>lateMin(h)?2:1,'no new reading for '+ago(L.recorded_at).replace(' ago',''));
  var sev=worst===1?'good':worst===2?'warn':'crit',head=worst===1?'All quiet':worst===2?'Worth a look':'Check this hive';
  var p=worst===1?'Everything is in its usual range. Last reading '+ago(L.recorded_at)+'.':why.map(function(s,i){return i?s:s.charAt(0).toUpperCase()+s.slice(1);}).join('; ')+'.';
  box.innerHTML='<span class="ico '+sev+'" aria-hidden="true">'+(sev==='good'?'✓':'!')+'</span><div><b>'+esc(h.name)+': '+head+'</b><span>'+esc(p)+'</span></div>';}
function fmtT(c){return c==null?'—':T(+c).toFixed(1)+(units==='us'?' °F':' °C');}
function fmtW(kg){return Wt(kg).toFixed(1)+(units==='us'?' lb':' kg');}
function spark(arr){arr=arr.filter(function(x){return x!=null;});if(arr.length<2)return '';var lo=Math.min.apply(null,arr),hi=Math.max.apply(null,arr),sp=hi-lo||1;
  return 'M'+arr.map(function(x,i){return (i/(arr.length-1)*100).toFixed(1)+' '+(28-(x-lo)/sp*26).toFixed(1);}).join(' L');}
function renderTiles(){var L=last(),R0=near(Date.now()-864e5),list=inRange(),st=Math.max(1,Math.floor(list.length/60));
  [].forEach.call(tilesEl.children,function(b){var m=mOf(b.dataset.k),now=v(m,L),then=v(m,R0),arr=[];for(var i=0;i<list.length;i+=st)arr.push(v(m,list[i]));
    var extra=m.k==='outside_temp_c'&&L&&L.outside_rh!=null?' · '+Math.round(L.outside_rh)+'%':m.k==='battery_v'&&L&&L.solar_v!=null?' · sun '+(+L.solar_v).toFixed(1)+' V':'';
    b.querySelector('.tv').innerHTML=now==null?'—':now.toFixed(m.d)+'<small>'+m.u()+'</small>';
    b.querySelector('.td').textContent=now!=null&&then!=null&&R0!==L?((now-then>=0?'▲ ':'▼ ')+Math.abs(now-then).toFixed(m.d)+' vs. yesterday'+extra):(now==null?'no reading yet':'latest'+extra);
    b.querySelector('path').setAttribute('d',spark(arr));b.setAttribute('aria-pressed',m.k===metric?'true':'false');
    b.setAttribute('aria-label',m.l+' '+(now==null?'no reading':now.toFixed(m.d)+' '+m.u())+'. Show on the chart.');});}

/* ---------- charts (time along the bottom; gaps in the data stay gaps) ---------- */
function nice(lo,hi,n){var sp=hi-lo||1,s=Math.pow(10,Math.floor(Math.log10(sp/n))),e=sp/n/s;s*=e>=5?10:e>=2?5:e>=1.5?2:1;var a=Math.floor(lo/s)*s,b=Math.ceil(hi/s)*s,out=[];for(var x=a;x<=b+s/2;x+=s)out.push(+x.toFixed(6));return out;}
function xticks(t0,t1){var out=[],span=t1-t0,d=new Date(t0);d.setMinutes(0,0,0);
  if(span<=26*36e5){while(d.getTime()<=t1){var h=d.getHours();if(d.getTime()>=t0&&h%6===0)out.push({t:d.getTime(),l:h===0?'12 am':h===12?'noon':(h%12)+(h<12?' am':' pm')});d.setHours(d.getHours()+1);}}
  else{d.setHours(12);var every=span>10*864e5?5:1;while(d.getTime()<=t1){if(d.getTime()>=t0&&(every===1||d.getDate()%5===0))out.push({t:d.getTime(),l:every===1?DAYS[d.getDay()]:MON[d.getMonth()]+' '+d.getDate()});d.setDate(d.getDate()+1);}}
  return out;}
function chart(box,o){box.innerHTML='';var W=box.clientWidth,Hh=box.clientHeight;if(!W)return;
  var pts=[];o.series.forEach(function(s){s.p.forEach(function(q){pts.push(q.y);});});
  if(!pts.length){box.innerHTML='<div class="h-none">No readings in this time range yet</div>';return;}
  var ml=o.ml||46,mr=o.mr||14,mt=12,mb=26,iw=W-ml-mr,ih=Hh-mt-mb,lo=Math.min.apply(null,pts),hi=Math.max.apply(null,pts),pad=(hi-lo)*.12||1,ticks=nice(lo-pad,hi+pad,4),y0=ticks[0],y1=ticks[ticks.length-1];
  function X(t){return ml+(t-o.t0)/(o.t1-o.t0)*iw;}function Y(y){return mt+(1-(y-y0)/(y1-y0))*ih;}
  var svg=el('svg',{viewBox:'0 0 '+W+' '+Hh,role:'img','aria-label':o.aria},box),g=el('g',{'class':'grid'},svg),ax=el('g',{'class':'axis'},svg);
  ticks.forEach(function(t){var y=Y(t);el('line',{x1:ml,x2:W-mr,y1:y,y2:y},g);var tx=el('text',{x:ml-8,y:y+4,'text-anchor':'end'},ax);tx.textContent=o.tf?o.tf(t):t;});
  var xt=xticks(o.t0,o.t1),minGap=W<520?70:52,lastX=-1e9;xt.forEach(function(x){var px=X(x.t);if(px-lastX<minGap)return;lastX=px;var tx=el('text',{x:px,y:Hh-6,'text-anchor':'middle'},ax);tx.textContent=x.l;});
  var gapMs=o.gap||3*36e5;
  o.series.forEach(function(s,si){var d='',segs=[],cur=[];s.p.forEach(function(q,i){if(i&&q.t-s.p[i-1].t>gapMs){segs.push(cur);cur=[];}cur.push(q);});if(cur.length)segs.push(cur);
    segs.forEach(function(sg){var path='M'+sg.map(function(q){return X(q.t).toFixed(1)+' '+Y(q.y).toFixed(1);}).join(' L');
      if(sg.length===1)el('circle',{cx:X(sg[0].t),cy:Y(sg[0].y),r:3,fill:s.c},svg);
      if(o.area&&si===0&&sg.length>1)el('path',{d:path+' L'+X(sg[sg.length-1].t).toFixed(1)+' '+(mt+ih)+' L'+X(sg[0].t).toFixed(1)+' '+(mt+ih)+' Z','class':'area',fill:s.c},svg);
      el('path',{d:path,'class':'ln',stroke:s.c},svg);});
    if(o.labels&&s.p.length){var lq=s.p[s.p.length-1],lt=el('text',{x:X(lq.t)+6,y:Y(lq.y)+4,'class':'lab'},svg);lt.textContent=s.lab;}});
  var hov=el('g',{visibility:'hidden'},svg),xh=el('line',{'class':'xh',y1:mt,y2:mt+ih,x1:0,x2:0},hov),dots=o.series.map(function(s){return el('circle',{r:5,fill:s.c,'class':'hd',cx:0,cy:0},hov);});
  var tip=document.createElement('div');tip.className='d-tip';box.appendChild(tip);
  function nearest(s,t){var b=null,bd=Infinity;s.p.forEach(function(q){var dd=Math.abs(q.t-t);if(dd<bd){bd=dd;b=q;}});return bd<gapMs?b:null;}
  function move(e){var r=box.getBoundingClientRect(),px=e.clientX-r.left;if(px<ml-4||px>W-mr+4){leave();return;}var t=o.t0+cl((px-ml)/iw,0,1)*(o.t1-o.t0),q0=nearest(o.series[0],t)||o.series.map(function(s){return nearest(s,t);}).filter(Boolean)[0];
    if(!q0){leave();return;}var x=X(q0.t);hov.setAttribute('visibility','visible');xh.setAttribute('x1',x);xh.setAttribute('x2',x);
    var lines=o.series.map(function(s,k){var q=nearest(s,q0.t);if(q){dots[k].setAttribute('cx',X(q.t));dots[k].setAttribute('cy',Y(q.y));dots[k].style.display='';}else dots[k].style.display='none';
      return q?'<span><i style="background:'+s.c+'"></i>'+(o.series.length>1?esc(s.lab)+': ':'')+o.vf(q.y)+'</span>':'';}).join('');
    tip.innerHTML='<b>'+dayName(q0.t)+', '+hm(q0.t)+'</b>'+lines;tip.style.opacity=1;var tw=tip.offsetWidth;tip.style.left=cl(x+(x>W*.6?-tw-14:14),0,W-tw)+'px';tip.style.top=(mt+6)+'px';}
  function leave(){tip.style.opacity=0;hov.setAttribute('visibility','hidden');}
  box.onpointermove=move;box.onpointerdown=move;box.onpointerleave=leave;}
function renderMain(){var h=cur(),m=mOf(metric),list=inRange(),t1=Date.now(),t0=t1-hours*36e5,rl=hours===24?'last 24 hours':'last '+(hours/24)+' days',series,sub,temp=metric==='brood_temp_c'||metric==='outside_temp_c';
  function ser(k,lab,c){var mm=mOf(k)||{k:k,cv:null};return {lab:lab,c:c,k:k,p:list.map(function(r){return {t:r.t,y:v(mm,r)};}).filter(function(q){return q.y!=null;})};}
  if(temp){series=[ser('brood_temp_c','Brood (inside)','var(--in)'),ser('outside_temp_c','Outside','var(--out)')];sub='Brood and outside temperature, '+rl+', '+m.u();}
  else if(metric==='inside_rh'){series=[ser('inside_rh','Inside','var(--in)'),{lab:'Outside',c:'var(--out)',p:list.filter(function(r){return r.outside_rh!=null;}).map(function(r){return {t:r.t,y:+r.outside_rh};})}];sub='Humidity inside and outside, '+rl+', %';}
  else{series=[ser(metric,m.l,'var(--in)')];sub=m.l+', '+rl+', '+m.u()+(metric==='battery_v'?' (the solar panel charges it by day)':'');}
  series=series.filter(function(s,i){return i===0||s.p.length;});
  $('h-ch-title').textContent=(h?h.name:'')+': '+(temp?'Brood vs. outside':m.l);$('h-ch-sub').textContent=sub;
  $('h-legend').innerHTML=series.length>1?series.map(function(s){return '<span><i style="background:'+s.c+'"></i>'+esc(s.lab)+'</span>';}).join(''):'';
  var ch=$('h-chart'),tb=$('h-table'),unit=temp?m.u():metric==='inside_rh'?'%':m.u();ch.hidden=table;tb.hidden=!table;
  if(table){var rs=list.slice().reverse(),step=Math.max(1,Math.round(rs.length/120));var pick=rs.filter(function(r,i){return i%step===0;});
    tb.innerHTML=pick.length?'<table><caption class="sr">'+esc(sub)+'</caption><thead><tr><th>Time</th>'+series.map(function(s){return '<th>'+esc(s.lab)+'</th>';}).join('')+'</tr></thead><tbody>'+pick.map(function(r){
      return '<tr><td>'+dayName(r.t)+', '+hm(r.t)+'</td>'+series.map(function(s){var q=null;s.p.forEach(function(x){if(x.t===r.t)q=x;});return '<td>'+(q?q.y.toFixed(m.d)+' '+unit:'—')+'</td>';}).join('')+'</tr>';}).join('')+'</tbody></table>':'<div class="h-none">No readings in this time range yet</div>';return;}
  chart(ch,{series:series,t0:t0,t1:t1,gap:Math.max(hours<=24?75*6e4:4*36e5,every(h)*2.5*6e4),vf:function(y){return y.toFixed(m.d)+' '+unit;},tf:function(t){return metric==='battery_v'?t.toFixed(1):Math.round(t*10)/10;},
    area:series.length===1,labels:series.length>1,mr:series.length>1?104:14,aria:sub+(series[0].p.length?'. Latest '+series[0].p[series[0].p.length-1].y.toFixed(m.d)+' '+unit:'. No readings yet')+'.'});}
function renderCompare(){var t1=Date.now(),t0=t1-7*864e5,list=hives.slice(0,6),u=units==='us';
  var series=list.map(function(h){var p=(cmp[h.id]||[]).filter(function(q){return q.t>=t0;});var b0=p.length?p[0].w:0;
    var pp=p.map(function(q){return {t:q.t,y:Wt(q.w-b0)};}),dl=pp.length?pp[pp.length-1].y:0;
    return {lab:(h.name||h.id)+(pp.length?' '+(dl>=0?'+':'')+dl.toFixed(1)+(u?' lb':' kg'):''),c:hiveCol(h.id),p:pp};});
  $('h-cmp-legend').innerHTML=list.map(function(h){return '<span><i style="background:'+hiveCol(h.id)+'"></i>'+esc(h.name||h.id)+'</span>';}).join('');
  chart($('h-cmp'),{series:series,t0:t0,t1:t1,gap:4*36e5,vf:function(y){return (y>=0?'+':'')+y.toFixed(1)+(u?' lb':' kg');},tf:function(t){return (t>0?'+':'')+t;},labels:true,mr:118,ml:40,aria:'Weight change for each of your hives over the last 7 days.'});}
function renderSettings(){var h=cur(),mine=h&&h.mine;$('h-rename').hidden=!mine;$('h-danger').hidden=!mine;$('h-set-err').textContent='';
  $('h-set-sub').textContent=mine?'Name, place and monitor':'The team’s shared hive. Only the team can change it.';
  renderInterval(h);
  if(mine){if(document.activeElement!==$('h-rn'))$('h-rn').value=h.name||'';if(document.activeElement!==$('h-rl'))$('h-rl').value=h.location||'';}
  var L=last();$('h-meta').innerHTML='<span>Hive ID <b>'+esc(h.id)+'</b></span>'+(h.device?'<span>Monitor <b>'+esc(h.device)+'</b></span>':'')+'<span>Last reading <b>'+(L?dayName(L.t||new Date(L.recorded_at).getTime())+', '+hm(L.t||new Date(L.recorded_at).getTime()):'none yet')+'</b></span>'+(L&&L.wifi_rssi!=null?'<span>Wi-Fi signal <b>'+esc(L.wifi_rssi)+' dBm</b></span>':'');}
function render(){if(!cur())return;[].forEach.call(document.querySelectorAll('#h-range button'),function(b){b.setAttribute('aria-checked',+b.dataset.h===hours?'true':'false');});
  [].forEach.call(document.querySelectorAll('#h-units button'),function(b){b.setAttribute('aria-checked',b.dataset.u===units?'true':'false');});
  $('h-upd').textContent=liveText(cur());renderStatus();renderTiles();renderMain();renderCompare();renderSettings();}

/* ---------- reading interval ---------- */
var intNote='';
function renderInterval(h){var m=every(h),can=(h.mine||h.shared)&&h.interval_ready!==false,preset=[5,15,30,60].indexOf(m)>=0,custom=!$('h-int-form').hidden;
  [].forEach.call(document.querySelectorAll('#h-int-seg button'),function(b){var d=+b.dataset.m;b.disabled=!can;b.setAttribute('aria-checked',(d?d===m&&!custom:(!preset||custom))?'true':'false');});
  if(!preset&&!custom&&document.activeElement!==$('h-int-n'))$('h-int-n').value=m;
  $('h-int-note').textContent=intNote||(h.interval_ready===false?'Changing this needs a quick database update first (migration_interval.sql in the 2.2 update).':
    !can?'Only the hive’s owner can change this.':'Now '+everyText(m)+'. Shorter means more battery: every 5 min wakes the monitor 3 times as often as every 15.');}
function saveInterval(m){var h=cur();if(!h)return;intNote='Saving…';renderInterval(h);
  api('/hives/interval',{hive:h.id,minutes:m}).then(function(r){if(!r.ok){intNote='';$('h-set-err').textContent=r.data.error||'Couldn’t save.';renderInterval(h);return;}
    var old=every(h);h.interval_min=m;$('h-int-form').hidden=true;
    intNote='Saved: '+everyText(m)+'. The monitor switches after its next reading (within '+everyText(old).replace('every ','')+'). To switch now, press its Reset button once.';
    renderInterval(h);setTimeout(function(){intNote='';if(cur())renderInterval(cur());},20000);});}
[].forEach.call(document.querySelectorAll('#h-int-seg button'),function(b){b.onclick=function(){$('h-set-err').textContent='';var d=+b.dataset.m;
  if(!d){$('h-int-form').hidden=false;$('h-int-n').value=every();renderInterval(cur());$('h-int-n').focus();return;}
  $('h-int-form').hidden=true;if(d!==every())saveInterval(d);else renderInterval(cur());};});
$('h-int-form').addEventListener('submit',function(e){e.preventDefault();var n=Math.round(+$('h-int-n').value);
  if(!(n>=1&&n<=1440)){$('h-set-err').textContent='Pick a number of minutes from 1 to 1440 (once a day).';return;}$('h-set-err').textContent='';saveInterval(n);});

/* ---------- rename / remove ---------- */
$('h-rename').addEventListener('submit',function(e){e.preventDefault();api('/hives/rename',{hive:sel,name:$('h-rn').value,location:$('h-rl').value}).then(function(r){
  if(!r.ok){$('h-set-err').textContent=r.data.error||'Couldn’t save.';return;}loadAll(false);});});
var armed=0;$('h-remove').onclick=function(){var b=this;if(!armed){armed=setTimeout(function(){armed=0;b.textContent='Remove hive';},4000);b.textContent='Tap again to remove';return;}
  clearTimeout(armed);armed=0;b.textContent='Remove hive';api('/hives/remove',{hive:sel}).then(function(r){if(!r.ok){$('h-set-err').textContent=r.data.error||'Couldn’t remove it.';return;}sel=null;store('cg-hive','');loadAll(true);});};

/* ---------- add a hive ---------- */
var dlg=$('h-dlg');
function step(n){[1,2,3].forEach(function(i){$('h-s'+i).hidden=i!==n;});}
function openAdd(){step(1);$('h-add-err').textContent='';$('h-nn').value='';$('h-nl').value='';if(dlg.showModal)dlg.showModal();else dlg.setAttribute('open','');setTimeout(function(){$('h-nn').focus();},40);}
function closeAdd(){clearInterval(pollT);if(dlg.close)dlg.close();else dlg.removeAttribute('open');}
$('h-add').onclick=openAdd;$('h-add2').onclick=openAdd;
[].forEach.call(dlg.querySelectorAll('[data-close]'),function(b){b.onclick=closeAdd;});
dlg.addEventListener('close',function(){clearInterval(pollT);});
$('h-addform').addEventListener('submit',function(e){e.preventDefault();var name=$('h-nn').value.trim();if(!name){$('h-add-err').textContent='Give the hive a name.';return;}
  api('/hives/pair-code',{name:name,location:$('h-nl').value}).then(function(r){if(!r.ok){$('h-add-err').textContent=r.data.error||'Couldn’t make a code.';return;}
    var code=r.data.code,until=new Date(r.data.expires_at);$('h-pcode').textContent=code;$('h-pexp').textContent='Works once, until '+hm(until.getTime())+'.';$('h-wait').textContent='Waiting for the monitor to connect…';step(2);
    clearInterval(pollT);pollT=setInterval(function(){api('/hives/pair-status?code='+encodeURIComponent(code)).then(function(s){if(!s.ok)return;
      if(s.data.status==='expired'){clearInterval(pollT);$('h-wait').textContent='This code has expired. Close this and make a new one.';}
      if(s.data.status==='paired'){clearInterval(pollT);$('h-done-t').textContent=(s.data.name||'Your hive')+' is connected';
        $('h-open').onclick=function(){closeAdd();sel=s.data.hive_id;store('cg-hive',sel);loadAll(true);};step(3);}});},4000);});});

/* ---------- start ---------- */
var rt=0;window.addEventListener('resize',function(){clearTimeout(rt);rt=setTimeout(function(){if(user&&cur()){renderMain();renderCompare();}},150);});
document.addEventListener('visibilitychange',function(){if(!document.hidden&&user)tick();});
show('loading');
api('/auth/me').then(function(r){if(r.ok&&r.data.user)signedIn(r.data.user);else{show('auth');if(r.status===0)$('h-err').textContent=r.data.error;}});
})();
