const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('http');
const { AccessToken } = require('livekit-server-sdk');
const { Resend } = require('resend');
const admin = require('firebase-admin');

// --- INIT ---
const app = express();
app.use('/api/writer', require('./writer.cjs')); // Pulse, the article helper
app.use('/api/draft', require('./draft.cjs')); // the draft game
app.use(express.json());
if (process.env.RENDER==='true') app.set('trust proxy',1);
app.use('/backend', (req,res)=>res.sendStatus(404));
app.use(express.static(require('node:path').resolve(__dirname,'..')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// --- RESEND ---
const resend = process.env.RESEND_API_KEY?.trim()
  ? new Resend(process.env.RESEND_API_KEY.trim()) : null;

let db = null;
try {
  if (!admin.apps.length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    if (serviceAccount.project_id !== 'greenlight-a8e86') throw Error();
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  }
  db = admin.firestore();
} catch {
  console.error('Check FIREBASE_SERVICE_ACCOUNT in Render. Expected service account JSON for greenlight-a8e86.');
}

// --- LIVEKIT ---
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;
const LIVEKIT_URL = process.env.LIVEKIT_URL;

// --- MUX ---
const Mux = require('@mux/mux-node');
const mux = process.env.MUX_TOKEN_ID?.trim() && process.env.MUX_TOKEN_SECRET?.trim() ? new Mux({
  tokenId: process.env.MUX_TOKEN_ID,
  tokenSecret: process.env.MUX_TOKEN_SECRET,
}) : null;
const LIVE_STREAM_ID = process.env.MUX_LIVE_STREAM_ID;

// --- STATE ---
const chatHistory = [];
let viewerCount = 0;
const spaces = {};
let latestRecording = {
  playbackId: 'PASTE_YOUR_ID_HERE',
  title: 'Replay · Apr 18',
};

// --- WEBSOCKET ---
function broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(client => {
    if (client.readyState === 1) client.send(msg);
  });
}

wss.on('connection', (ws) => {
  viewerCount++;
  broadcast({ type: 'viewers', count: viewerCount });
  ws.send(JSON.stringify({ type: 'history', messages: chatHistory }));
  ws.on('close', () => {
    viewerCount--;
    broadcast({ type: 'viewers', count: viewerCount });
  });
});

// --- CHAT ---
app.post('/api/chat', (req, res) => {
  const { username, text } = req.body;
  if (!username || !text) return res.status(400).json({ error: 'Missing fields' });
  const msg = { username, text };
  chatHistory.push(msg);
  if (chatHistory.length > 50) chatHistory.shift();
  broadcast({ type: 'chat', ...msg });
  res.json({ ok: true });
});

// --- NEWSLETTER ---
app.post('/api/send-newsletter', async (req, res) => {
  const { title, tag, summary, articleId, heroImage, secretKey } = req.body;

  if (!process.env.NEWSLETTER_SECRET || secretKey !== process.env.NEWSLETTER_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    if (!resend || !db) return res.status(503).json({error:'Newsletter is not configured.'});
    const snap = await db
      .collection('newsletter_subscribers')
      .where('status', '==', 'active')
      .get();

    if (snap.empty) {
      return res.json({ ok: true, sent: 0, message: 'No subscribers' });
    }

    const emails = snap.docs.map(doc => doc.data().email);
    const articleUrl = `https://glsnetwork.com/?article=${articleId}`;

    await Promise.all(emails.map(email =>
      resend.emails.send({
        from: 'Greenlight <newsletter@glsnetwork.com>',
        to: email,
        subject: `New Drop: ${title}`,
        html: `
          <!DOCTYPE html>
          <html>
          <body style="margin:0; padding:0; background:#0a0a0a; font-family:'Inter',sans-serif;">
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0a; padding:40px 20px;">
              <tr>
                <td align="center">
                  <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px; width:100%;">

                    <tr>
                      <td style="padding-bottom:32px;">
                        <p style="margin:0; font-size:11px; font-weight:900; letter-spacing:0.3em; text-transform:uppercase; color:#d4af37;">
                          Greenlight Sports Network
                        </p>
                      </td>
                    </tr>

                    ${heroImage ? `
                    <tr>
                      <td style="padding-bottom:24px;">
                        <img src="${heroImage}" alt="${title}"
                             style="width:100%; border-radius:16px; display:block;" />
                      </td>
                    </tr>` : ''}

                    <tr>
                      <td style="padding-bottom:12px;">
                        <span style="font-size:10px; font-weight:900; letter-spacing:0.25em; text-transform:uppercase; color:#10b981;">
                          ${tag || 'Greenlight'}
                        </span>
                      </td>
                    </tr>

                    <tr>
                      <td style="padding-bottom:16px;">
                        <h1 style="margin:0; font-size:36px; font-weight:900; text-transform:uppercase; letter-spacing:-0.03em; line-height:1; color:#ffffff;">
                          ${title}
                        </h1>
                      </td>
                    </tr>

                    ${summary ? `
                    <tr>
                      <td style="padding-bottom:32px;">
                        <p style="margin:0; font-size:15px; color:rgba(255,255,255,0.55); line-height:1.7;">
                          ${summary}
                        </p>
                      </td>
                    </tr>` : ''}

                    <tr>
                      <td style="padding-bottom:48px;">
                        <a href="${articleUrl}"
                           style="display:inline-block; background:#d4af37; color:#000000;
                                  font-size:10px; font-weight:900; text-transform:uppercase;
                                  letter-spacing:0.2em; padding:16px 32px; border-radius:12px;
                                  text-decoration:none;">
                          Read Full Story
                        </a>
                      </td>
                    </tr>

                    <tr>
                      <td style="border-top:1px solid rgba(255,255,255,0.08); padding-top:32px;">
                        <p style="margin:0; font-size:10px; color:rgba(255,255,255,0.2); letter-spacing:0.1em; text-transform:uppercase;">
                          © 2026 Greenlight Network LLC
                        </p>
                        <p style="margin:8px 0 0; font-size:10px; color:rgba(255,255,255,0.2);">
                          You're receiving this because you subscribed at glsnetwork.com.
                        </p>
                      </td>
                    </tr>

                  </table>
                </td>
              </tr>
            </table>
          </body>
          </html>
        `,
      })
    ));

    res.json({ ok: true, sent: emails.length });
  } catch (err) {
    console.error('Newsletter error:', err);
    res.status(500).json({ error: err.message });
  }
});

// --- MUX STREAM STATUS ---
app.get('/api/stream-status', async (req, res) => {
  try {
    if (!mux || !LIVE_STREAM_ID) return res.json({live:false, viewers:viewerCount, title:'Live Stream'});
    const stream = await mux.video.liveStreams.retrieve(LIVE_STREAM_ID);
    const isLive = stream.status === 'active';
    res.json({
      live: isLive,
      viewers: viewerCount,
      title: 'Live Stream',
      playbackId: stream.playback_ids?.[0]?.id || null,
      recordingPlaybackId: !isLive && latestRecording ? latestRecording.playbackId : null,
      recordingTitle: !isLive && latestRecording ? latestRecording.title : null,
    });
  } catch (err) {
    console.error('Mux status error:', err.message);
    res.json({ live: false, viewers: viewerCount, title: 'Live Stream' });
  }
});

// --- MUX WEBHOOK ---
app.post('/api/mux-webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const body = JSON.parse(req.body);
  const { type, data } = body;

  if (type === 'video.live_stream.active') {
    latestRecording = null;
  }

  if (type === 'video.asset.ready' && data.live_stream_id === LIVE_STREAM_ID) {
    const playbackId = data.playback_ids?.[0]?.id;
    if (playbackId) {
      latestRecording = {
        playbackId,
        title: `Replay · ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
        createdAt: Date.now(),
      };
      console.log('Recording saved:', playbackId);
    }
  }

  res.json({ ok: true });
});

// --- RECORDING ---
app.delete('/api/recording', (req, res) => {
  latestRecording = null;
  res.json({ ok: true, message: 'Recording cleared' });
});

// Daily huddles. The provider key never leaves this process.
const {randomUUID,createHmac} = require('node:crypto');
const huddles = express.Router();
app.use('/api/huddles',huddles);
const key = process.env.DAILY_API_KEY?.trim();
const live = db?.collection('greenlightHuddlesV1');
const origins = new Set(['https://glsnetwork.com','https://www.glsnetwork.com',process.env.RENDER_EXTERNAL_URL,process.env.HUDDLE_ORIGIN].filter(Boolean));
const fail=(status,message)=>Object.assign(new Error(message),{status,display:message});
const limited=new Map();
function limit(k,n){
  let bucket=limited.get(k);
  if(!bucket||bucket.until<=Date.now())limited.set(k,bucket={count:0,until:Date.now()+60000});
  if(++bucket.count>n) throw fail(429,'Please wait a minute before trying again.');
}
setInterval(()=>{for(const [id,b] of limited)if(b.until<=Date.now())limited.delete(id)},60000).unref();
const protect=(fn)=>async(req,res,next)=>{
 try{await fn(req,res,next)}catch(e){
  if(!e.display)console.error('Huddle operation failed',e.code||e.name);
  res.status(e.display?e.status:503).json({error:e.display||'Huddles are temporarily unavailable. Try again shortly.'});
 }
};
huddles.use(protect(async(req,res,next)=>{
 const origin=req.get('origin');
 if(origin&&!origins.has(origin))throw fail(403,'Use the Greenlight website to join.');
 if(origin)res.set('Access-Control-Allow-Origin',origin).vary('Origin');
 res.set({'Cache-Control':'no-store','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'GET, POST, OPTIONS'});
 if(req.method==='OPTIONS')return res.sendStatus(204);
 if(!live || !key) {
  const missing=[!live && 'FIREBASE_SERVICE_ACCOUNT',!key && 'DAILY_API_KEY'].filter(Boolean);
  throw fail(503,'Check Render settings for '+missing.join(' and ')+'.');
 }
 if(req.method==='POST'){
  if(!req.is('application/json'))throw fail(415,'JSON required');
  limit('ip:'+req.ip,90);
 }
 if(req.get('authorization')){
  try{
   const token=await admin.auth().verifyIdToken(req.get('authorization').replace(/^Bearer /,''));
   if(token.aud!=='greenlight-a8e86'||token.firebase?.sign_in_provider==='anonymous')throw Error();
   req.uid=token.uid;
  }catch{throw fail(401,'Sign in again with your Greenlight account.')}
 }
 next();
}));
async function daily(path,data){
 const response=await fetch('https://api.daily.co/v1/'+path,{
  method:'POST',signal:AbortSignal.timeout(12000),
  headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(data)
 });
 if(!response.ok){
  console.error('Daily',path.split('/')[0],response.status);
  throw fail(502,'Audio service unavailable. Please try again.');
 }
 return response.json();
}
const clean=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
const mac=s=>createHmac('sha256',key).update(s).digest('hex');
const sign=r=>mac(JSON.stringify([r.id,r.owner,r.name,r.topic,r.createdBy,r.category,r.scheduledFor,r.startedAt,r.expires,r.recording,r.domain]));
function valid(r){return r&&r.sig===sign(r)&&r.expires>Date.now()}
const save=(ref,r)=>ref.set({...r,sig:sign(r)});
const roomName=r=>'gl-'+r.id;
const roomURL=r=>'https://'+r.domain+'.daily.co/'+roomName(r);
function visible(r,uid){
 return {docId:r.id,name:r.name,topic:r.topic,category:r.category,live:!!r.startedAt,startedAt:r.startedAt,
  createdBy:r.currentHost?.name||r.createdBy,hostPhoto:r.currentHost?.photo||"",scheduledFor:r.scheduledFor,recording:r.recording,mine:uid===r.owner,
  speakers:[r.createdBy],listeners:[],count:r.count||1};
}
async function publish(r){
 if(r.recording&&!allowedHost(r.owner))throw fail(403,'Recording unavailable. Create a live-only room.');
 const now=Date.now(), expires=now+(r.recording?minutes*60000:4*3600000);
 const room=await daily('rooms',{name:roomName(r),privacy:'private',properties:{
  exp:Math.floor(expires/1000),eject_at_room_exp:true,sfu_switchover:0,enable_knocking:false,enable_screenshare:false,
  start_video_off:true,enable_chat:false,
 }});
 const host=new URL(room.url).hostname;
 if(!/^[a-z0-9-]+\.daily\.co$/.test(host))throw Error('Invalid room domain');
 return {...r,domain:host.split('.')[0],startedAt:now,scheduledFor:null,expires};
}
// Signed archive metadata. Keep the entire greenlightHuddlesV1 tree server-only.
const vault=live?.doc('_archive'), library=vault?.collection('episodes');
const day=86400000, retention=30*day;
const admins=new Set((process.env.REPLAY_ADMIN_UIDS||'').split(',').map(x=>x.trim()).filter(Boolean));
const adminUser=uid=>!!uid&&admins.has(uid);
const cap=Math.max(0,Math.min(1000,parseInt(process.env.REPLAY_DAILY_LIMIT??'5',10)||0));
const minutes=Math.min(240,Math.max(5,parseInt(process.env.REPLAY_MINUTES,10)||60));
const enabled=()=>process.env.HUDDLE_RECORDING==='true'&&cap>0;
const allowedHost=uid=>enabled()&&(!process.env.REPLAY_HOST_UIDS?.trim()||adminUser(uid)||process.env.REPLAY_HOST_UIDS.split(',').some(x=>x.trim()===uid));
const signedEpisode=e=>mac(JSON.stringify([e.id,e.owner,e.title,e.category,e.start,e.end,e.asset,e.published,e.keep,e.remove,e.duration,e.expires,e.state]));
const stamp=e=>({...e,signature:signedEpisode(e)});
const trusted=(doc,e)=>e&&doc.id===e.id&&e.signature===signedEpisode(e);
const stale=e=>e.remove||(!e.keep&&Date.now()>=e.expires);
const mayRead=(e,uid)=>!stale(e)&&(e.owner===uid||adminUser(uid)||(e.published&&e.state==='ready'));
const uuid=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
async function media(path,method='GET'){
 const response=await fetch('https://api.daily.co/v1/'+path,{method,headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(12000)});
 if(method==='DELETE'&&(response.ok||response.status===404))return;
 if(!response.ok)throw fail(502,'Recording service unavailable. Check Daily cloud recording access.');
 return response.json();
}
async function begin(r){
 if(!r.recording||!allowedHost(r.owner))throw fail(403,'Recording disabled.');
 const ref=library.doc(r.id),bucket=vault.collection('usage').doc(new Date().toISOString().slice(0,10));
 const start=Date.now();
 const reserved=await db.runTransaction(async tx=>{
  const old=await tx.get(ref);if(old.exists)return false;
  const used=(await tx.get(bucket)).data()?.used||0;
  if(used>=cap)throw fail(429,'Today’s recording limit has been reached. This room is live only.');
  tx.set(bucket,{used:used+1});
  tx.create(ref,stamp({id:r.id,owner:r.owner,title:r.name,category:r.category,start,end:r.expires,
   published:false,keep:false,remove:false,expires:r.expires+retention,state:'capturing',asset:'',duration:0,plays:0}));
  return true;
 });
 if(!reserved)return;
 try{await daily('rooms/'+roomName(r)+'/recordings/start',{type:'cloud-audio-only',maxDuration:minutes*60})}
 catch(err){await finish(r.id);throw fail(502,'Recording could not start. Check Daily audio recording access.')}
}
async function finish(id){
 const ref=library.doc(id);
 await db.runTransaction(async tx=>{
  const doc=await tx.get(ref),e=doc.data();
  if(!trusted(doc,e)||e.state!=='capturing')return;
  e.end=Date.now();e.expires=e.end+retention;e.state='processing';tx.set(ref,stamp(e));
 });
}
const busyEpisodes=new Set();
async function processEpisode(doc){
 const e=doc.data(),ref=doc.ref;
 if(!trusted(doc,e)||busyEpisodes.has(e.id)||(!e.remove&&e.end>Date.now()))return;
 const expired=stale(e);
 if(!expired&&['ready','failed'].includes(e.state))return;
 busyEpisodes.add(e.id);
 try{
  const room='gl-'+e.id;
  const result=await media('recordings?room_name='+encodeURIComponent(room));
  const assets=result.data.filter(a=>(a.room_name===room||a.s3key?.split('/').includes(room))&&uuid(a.id));
  if(expired){
   for(const id of new Set([...assets.map(a=>a.id),e.asset].filter(Boolean)))await media('recordings/'+id,'DELETE');
   await db.recursiveDelete(ref);return;
  }
  const asset=assets.find(a=>a.status==='finished'&&a.duration>0);
  if(asset){
   e.asset=asset.id;e.start=Math.round(asset.start_ts*1000);e.duration=asset.duration;e.state='ready';
  }else if(Date.now()>e.end+day)e.state='failed';
  else if(e.state==='capturing')e.state='processing';
  else return;
  await ref.update(stamp(e),{lastUpdateTime:doc.updateTime});
 }finally{busyEpisodes.delete(e.id)}
}
let lastSweep=0;
async function sweep(){
 if(!key||!library||Date.now()-lastSweep<25000)return;
 lastSweep=Date.now();
 const rows=await library.get();
 for(const d of rows.docs)await processEpisode(d).catch(()=>console.warn('Replay check pending',d.id));
}
const runSweep=()=>sweep().catch(()=>console.warn('Replay cleanup pending'));
setInterval(runSweep,300000).unref();
huddles.get('/replays',protect(async(req,res)=>{
 runSweep();
 const docs=(await library.get()).docs;
 const list=docs.map(d=>trusted(d,d.data())?d.data():null).filter(e=>e&&mayRead(e,req.uid)).sort((a,b)=>b.start-a.start);
 const hosts=new Map();
 const items=await Promise.all(list.map(async e=>{
  if(!hosts.has(e.owner))hosts.set(e.owner,member(e.owner).catch(()=>({name:'Greenlight member',photo:''})));
  const host=await hosts.get(e.owner);
  return {id:e.id,name:e.title,category:e.category,host:host.name,photo:host.photo,mine:req.uid===e.owner,admin:adminUser(req.uid),state:e.state,
   start:e.start,plays:e.plays,published:e.published,duration:e.duration,expires:e.keep?null:e.expires};
 }));
 res.json({items});
}));
huddles.post('/replays/:id/:op',protect(async(req,res)=>{
 const {id,op}=req.params,uid=req.uid;
 if(!uid)throw fail(401,'Sign in to access replays.');
 if(!uuid(id))throw fail(404,'Replay unavailable.');
 const ref=library.doc(id),doc=await ref.get(),e=doc.data();
 if(!trusted(doc,e)||!mayRead(e,uid))throw fail(404,'Replay is private or unavailable.');
 if(op==='play'||op==='count'){
  if(e.state!=='ready')throw fail(409,'Recording still processing.');
  if(op==='count'){
   limit('play:'+uid+id,3);
   await ref.update({plays:admin.firestore.FieldValue.increment(1)});
   return res.json({ok:true});
  }
  const link=await media('recordings/'+e.asset+'/access-link?valid_for_secs=3600');
  if(!link.download_link?.startsWith('https://'))throw fail(502,'Audio unavailable.');
  const rows=(await ref.collection('timeline').orderBy('time').get()).docs;
  const speakers=new Set([e.owner]),chat=[];
  for(const row of rows){
   const {who,text,time,sig}=row.data();
   if(sig!==mac(JSON.stringify([id,who,text,time]))||time>e.start+e.duration*1000+1000)continue;
   if(text)chat.push({who,text,at:Math.max(0,(time-e.start)/1000)});else speakers.add(who);
  }
  const people=await Promise.all([...speakers].map(u=>member(u).catch(()=>null)));
  return res.json({url:link.download_link,expires:link.expires,chat,speakers:people.filter(Boolean)});
 }
 if(e.owner!==uid&&!adminUser(uid))throw fail(403,'Host only.');
 if(e.state==='capturing')throw fail(409,'End the room first.');
 if(op==='delete'){e.remove=true;e.published=false}
 else if(op==='keep'&&adminUser(uid)){e.keep=!e.keep;if(!e.keep)e.expires=Date.now()+retention}
 else if(op==='publish'&&e.state==='ready')e.published=!e.published;
 else throw fail(403,'Action unavailable.');
 await ref.update(stamp(e),{lastUpdateTime:doc.updateTime});
 if(e.remove)await processEpisode(await ref.get()).catch(()=>console.warn('Replay deletion pending',id));
 res.json({ok:true});
}));

let cache=null;
huddles.get('/',protect(async(req,res)=>{
 if(!cache||cache.until<Date.now()){
  const snap=await live.where('expires','>',Date.now()).get();
  const rows=snap.docs.map(d=>d.data()).filter(valid);
  const hosts=new Map();
  for(const r of rows)if(!hosts.has(r.owner))hosts.set(r.owner,member(r.owner).catch(()=>null));
  await Promise.all(rows.map(async r=>{r.currentHost=await hosts.get(r.owner)}));
  cache={until:Date.now()+15000,rows};
 }
 res.json({rooms:cache.rows.filter(valid).map(r=>visible(r,req.uid)),recording:!!req.uid&&allowedHost(req.uid),minutes});
}));
// Only public display fields are returned. Never put private profile documents in the lobby.
async function member(uid){
 if(!uid)throw fail(401,'Sign in to Greenlight.');
 const profile=(await db.collection('users').doc(uid).get()).data();
 const name=clean(profile?.username,32).replace(/[<>&"']/g,'');
 if(!name)throw fail(403,'Complete your Greenlight profile first.');
 const src=String(profile.profilePic||'');
 const allowed=src.length<=49000&&(/^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(src)||src.startsWith('https://firebasestorage.googleapis.com/v0/b/greenlight-a8e86.firebasestorage.app/o/avatars%2F'+uid+'?'));
 return {uid,name,photo:allowed?src:''};
}
huddles.post('/',protect(async(req,res)=>{
 if(!req.uid)throw fail(401,'Please sign in to host.');
 limit('create:'+req.uid,3);
 if(req.body.recording===true&&!allowedHost(req.uid))throw fail(403,'Recording is unavailable.');
 const b=req.body, name=clean(b.name,60), createdBy=(await member(req.uid)).name, category=b.category;
 if(!name||!createdBy||!['general','nba','nfl','mlb','soccer','nhl','ufc','fantasy'].includes(category))throw fail(400,'Check your title, name and category.');
 const when=b.scheduledFor??null, now=Date.now();
 if(when!==null&&(!Number.isSafeInteger(when)||when<=now||when>now+90*86400000))throw fail(400,'Choose a time within the next 90 days.');
 const id=randomUUID(),ref=live.doc(id);
 let r={id,owner:req.uid,name,createdBy,topic:clean(b.topic,500),category,scheduledFor:when,startedAt:null,
   recording:b.recording===true&&process.env.HUDDLE_RECORDING==='true',expires:(when||now)+4*3600000};
 if(!when)r=await publish(r);
 await save(ref,r);cache=null;
 res.json(visible(r,req.uid));
}));
huddles.post('/:id/:action',protect(async(req,res)=>{
 const {id,action}=req.params;
 if(!/^[a-f0-9-]{36}$/.test(id))throw fail(404,'Invalid huddle.');
 const ref=live.doc(id),snap=await ref.get();
 let r=snap.data();
 if(!valid(r)||r.id!==id)throw fail(404,'This huddle has ended.');
 const host=req.uid===r.owner;
 if(!req.uid)throw fail(401,'Sign in to Greenlight.');
 if(action==='faces'){
  const ids=[...new Set(Array.isArray(req.body.ids)?req.body.ids:[])];
  if(!ids.length||ids.length>24||!ids.every(v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v)))throw fail(400,'Invalid participants');
  const snaps=await db.getAll(...ids.map(v=>ref.collection('faces').doc(v)));
  const faces={};
  for(const doc of snaps){
   const data=doc.data();
   if(data&&data.signature===mac(JSON.stringify([id,doc.id,data.uid,data.name,data.photo])))faces[doc.id]={uid:data.uid,name:data.name,photo:data.photo};
  }
  return res.json({faces});
 }
 if(action==='timeline'&&r.recording&&r.startedAt){
  const participant=req.body.participant;
  if(!uuid(participant))throw fail(400,'Unknown participant');
  const f=(await ref.collection('faces').doc(participant).get()).data();
  if(!f||f.signature!==mac(JSON.stringify([id,participant,f.uid,f.name,f.photo])))throw fail(403,'Unknown member');
  const speaker=req.body.speaker===true;
  if(speaker?!host:f.uid!==req.uid)throw fail(403,'Access denied');
  limit('timeline:'+req.uid,60);
  const who=speaker?f.uid:f.name,text=speaker?'':clean(req.body.text,200),time=Date.now();
  if(!speaker&&!text)throw fail(400,'Missing message');
  const timeline=library.doc(id).collection('timeline');
  const row=speaker?timeline.doc('mic-'+participant):timeline.doc();
  await row.set({who,text,time,sig:mac(JSON.stringify([id,who,text,time]))});
  return res.json({ok:true});
 }
 if(action!=='join'&&!host)throw fail(403,'Only the host can do that.');
 if(action==='capture'&&r.startedAt&&r.recording){
  await begin(r);return res.json({ok:true});
 }
 if(action==='end'){
  if(r.startedAt)await daily('rooms/'+roomName(r),{properties:{exp:Math.floor(Date.now()/1000)+5,eject_at_room_exp:true}});
  if(r.recording&&r.startedAt)await finish(r.id);
  await ref.delete();cache=null;
  db.recursiveDelete(ref.collection('faces')).catch(()=>console.warn('Avatar cleanup pending'));return res.json({ok:true});
 }
 if(action==='start'){
  if(!r.startedAt){
   limit('start:'+req.uid,4);
   r=await publish(r);
   await ref.update({...r,sig:sign(r)},{lastUpdateTime:snap.updateTime});cache=null;
  }
  return res.json(visible(r,req.uid));
 }
 if(!r.startedAt)throw fail(409,'The host has not started this huddle yet.');
 if(action==='count'){
  const count=req.body.count;
  if(!Number.isInteger(count)||count<1||count>100000)throw fail(400,'Invalid count');
  if(count!==r.count)await ref.update({count});
  return res.json({ok:true});
 }
 if(action!=='join')throw fail(404,'Unknown action');
 const face=await member(req.uid);
 const userName=face.name,participantId=randomUUID();
 if(!userName)throw fail(400,'Enter a display name.');
 const {token}=await daily('meeting-tokens',{properties:{
  room_name:roomName(r),exp:Math.min(Math.floor(r.expires/1000),Math.floor(Date.now()/1000)+300),
  is_owner:host,user_name:userName,user_id:participantId,start_video_off:true,start_audio_off:!host,
  enable_screenshare:false,permissions:{canSend:host?['audio']:false,canAdmin:host}
 }});
 if(!token)throw Error('Missing join token');
 if(req.uid)await ref.collection('faces').doc(participantId).set({
  ...face,expiresAt:new Date(r.expires),signature:mac(JSON.stringify([id,participantId,face.uid,face.name,face.photo]))
 });
 res.json({room:visible(r,req.uid),token,url:roomURL(r),face,participantId});
}));

// Earlier LiveKit routes are separate from Daily rooms.
app.use('/api/spaces', (req,res,next)=>process.env.ENABLE_LEGACY_SPACES==='true'?next():res.sendStatus(410));
// --- SPACES ---
app.get('/api/spaces', (req, res) => {
  const list = Object.values(spaces).map(s => ({
    id: s.id, name: s.name,
    speakerCount: s.speakers.length, listenerCount: s.listeners.length,
  }));
  res.json({ spaces: list });
});

app.get('/api/spaces/:id', (req, res) => {
  const s = spaces[req.params.id];
  if (!s) return res.status(404).json({ error: 'Not found' });
  res.json({ id: s.id, name: s.name, speakerCount: s.speakers.length, listenerCount: s.listeners.length });
});

app.post('/api/spaces/create', async (req, res) => {
  const { name, hostName } = req.body;
  const spaceId = 'space_' + Date.now();
  spaces[spaceId] = { id: spaceId, name, host: hostName, speakers: [hostName], listeners: [] };
  const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, { identity: hostName });
  token.addGrant({ roomJoin: true, room: spaceId, canPublish: true, canSubscribe: true });
  res.json({ spaceId, token: await token.toJwt(), livekitUrl: LIVEKIT_URL });
});

app.post('/api/spaces/join', async (req, res) => {
  const { spaceId, username, asSpeaker } = req.body;
  const space = spaces[spaceId];
  if (!space) return res.status(404).json({ error: 'Space not found' });
  if (asSpeaker && !space.speakers.includes(username)) space.speakers.push(username);
  if (!asSpeaker && !space.listeners.includes(username)) space.listeners.push(username);
  const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, { identity: username });
  token.addGrant({ roomJoin: true, room: spaceId, canPublish: asSpeaker, canSubscribe: true });
  res.json({ token: await token.toJwt(), livekitUrl: LIVEKIT_URL });
});

app.post('/api/spaces/promote', async (req, res) => {
  const { spaceId, username } = req.body;
  const space = spaces[spaceId];
  if (!space) return res.status(404).json({ error: 'Not found' });
  if (!space.speakers.includes(username)) space.speakers.push(username);
  space.listeners = space.listeners.filter(l => l !== username);
  res.json({ ok: true });
});

// --- START ---
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on ${PORT}`));
