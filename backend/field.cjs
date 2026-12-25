'use strict';
// One shared set of real dates. No generated fixtures or inferred start times.
const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',dateStyle:'short'});
const day=d=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(d));
const euro={BAS:'Baskonia',ASV:'ASVEL',PRS:'Paris Basketball',LJU:'Cedevita Olimpija',TRN:'Trento'};
function calendar(src,data,ids){
 const rows=[],name=t=>euro[t.code]||t.abbreviatedName||t.name;
 if(['E','U'].includes(src)){
  for(const e of data.data||[]){
   if(e.season?.code!==src+'2026'||!e.utcDate||(!e.confirmedDate&&!e.played))continue;
   const l=e.local.club,r=e.road.club;
   if(!euro[l.code]&&!euro[r.code])continue;
   rows.push({id:e.identifier,d:day(e.utcDate),h:name(l),a:name(r),v:e.venue?.name||'',s:src,neutral:!!e.isNeutralVenue})
  }
 }else{
  const aus=src==='A',lookup=Object.fromEntries(Object.entries(ids).map(([k,v])=>[v,k]));
  if(+data.season?.year!==2027)return [];
  for(const e of data.events||[]){
   const c=e.competitions?.[0];if(!c||!e.date||!/^\d+$/.test(e.id)||/postpon|cancel|suspend/i.test(c.status?.type?.name))continue;
   const team=z=>{const t=c.competitors.find(q=>q.homeAway===z)?.team;return t&&(aus?(+t.id===8?'SE Melbourne':t.displayName):lookup[t.id]||t.location||t.displayName)};
   const h=team('home'),a=team('away');if(!h||!a)continue;
   rows.push({id:String(e.id),d:day(e.date),h,a,v:c.venue?.fullName||'',s:aus?'A':'N',neutral:!!c.neutralSite})
  }
 }
 return rows;
}
const key=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b\.?/g,'').replace(/[^a-z]/g,'');
function readBoard(src,text,keys){
 const hit={},lines=text.split('\n').map(x=>x.trim()).filter(Boolean),valid=new Set(keys);
 for(let i=0;i<lines.length-1;i++){
  let x=lines[i],m;
  if(src==='nc')m=x.match(/^#(\d+)\.\s*(.*?)\s*\|/);
  else if(src==='br')m=x.match(/^(\d+)\.\s+.+?:\s*(.+?)\s*\(/);
  else if(['espn','yahoo','nbc'].includes(src))m=x.match(/^(\d+)\.\s*([^|,]*)/);
  else m=x.match(/^(\d+)$/);
  if(!m||Number(m[1])>100||!+m[1])continue;
  if(src==='tank'&&!lines[i+2]?.includes('|'))continue;
  const id=key(m[2]||lines[i+1].split(/[,|]/)[0]);
  if(valid.has(id)&&!hit[id]&&!Object.values(hit).includes(+m[1]))hit[id]=+m[1];
 }
 return hit;
}
const strip=s=>s.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi,'').replace(/<[^>]*>/g,'\n').replace(/&#(?:39|x27);|&apos;|&rsquo;/gi,"'").replace(/&nbsp;/gi,' ');
function mount(router,get,keys){
 const seed=require('./gls/class.json'),start=seed.games;
 let live={games:start,boards:seed.boards,asOf:seed.asOf},next=0,refreshing=false;
 async function refresh(){
  refreshing=true;
  try{
   const ids=seed.schools,seen=new Map(),succeeded=new Set(),boards=live.boards.slice();
   const jobs=[...Object.values(ids),'E','U','A'].map(src=>async()=>{
    const url=/^[EU]$/.test(src)?'https://api-live.euroleague.net/v2/competitions/'+src+'/seasons/'+src+'2026/games':'https://site.api.espn.com/apis/site/v2/sports/basketball/'+(src==='A'?'nbl/teams/8':'mens-college-basketball/teams/'+src)+'/schedule?season=2027';
    const data=await get(url);
    if(typeof src==='number'&&+data.team?.id!==src)return;
    const items=calendar(src,data,ids);
    if(items.length<8)return;
    succeeded.add(src);
    for(const it of items)seen.set(it.id,it);
   });
   for(const [i,b] of boards.entries())if(['cbs','tank'].includes(b.id))jobs.unshift(async()=>{
    const res=await fetch(b.url,{signal:AbortSignal.timeout(10000)});if(!res.ok)return;
    const source=strip(await res.text());if(!/2027/.test(source))return;
    const ranks=readBoard(b.id,source,keys);
    if(Object.keys(ranks).length>=Math.max(20,Object.keys(b.ranks).length*.72)&&[1,2,3].some(n=>Object.values(ranks).includes(n)))boards[i]={...b,ranks,date:day(Date.now())};
   });
   await Promise.all(Array.from({length:4},async()=>{while(jobs.length){try{await jobs.shift()()}catch{/* retain the previous snapshot */}}}));
   for(const it of live.games){
    const active=it.s==='N'?[ids[it.a],ids[it.h]].some(t=>succeeded.has(t)):succeeded.has(it.s);
    if(!active&&!seen.has(it.id))seen.set(it.id,it)
   }
   live={boards,games:[...seen.values()].sort((a,b)=>a.d.localeCompare(b.d)),asOf:succeeded.size?day(Date.now()):live.asOf,feeds:succeeded.size};
  }finally{next=Date.now()+6*3600000;refreshing=false}
 }
 router.get('/field',(req,res)=>{if(Date.now()>next&&!refreshing)refresh().catch(()=>{});res.set('Cache-Control','public, max-age=600').json(live)});
}
module.exports={calendar,key,readBoard,strip,mount,day};
