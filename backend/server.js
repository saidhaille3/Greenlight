const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('http');
const { AccessToken } = require('livekit-server-sdk');
const { Resend } = require('resend');
const admin = require('firebase-admin');

// --- INIT ---
const app = express();
app.use(express.json());
if (process.env.RENDER==='true') app.set('trust proxy',1);
app.use('/backend', (req,res)=>res.sendStatus(404));
app.use(express.static(require('node:path').resolve(__dirname,'..')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// --- RESEND ---
const resend = process.env.RESEND_API_KEY?.trim()
  ? new Resend(process.env.RESEND_API_KEY.trim())
  : null;

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

const db = admin.firestore();

// --- LIVEKIT ---
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;
const LIVEKIT_URL = process.env.LIVEKIT_URL;

// --- MUX ---
const Mux = require('@mux/mux-node');
const mux = new Mux({
  tokenId: process.env.MUX_TOKEN_ID,
  tokenSecret: process.env.MUX_TOKEN_SECRET,
});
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
const live = db.collection('greenlightHuddlesV1');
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
 if(!key)throw fail(503,'Hosting has not been configured yet.');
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
 const now=Date.now(), expires=now+4*3600000;
 const room=await daily('rooms',{name:roomName(r),privacy:'private',properties:{
  exp:Math.floor(expires/1000),eject_at_room_exp:true,sfu_switchover:0,enable_knocking:false,enable_screenshare:false,
  start_video_off:true,enable_chat:false,...(r.recording?{enable_recording:'cloud'}:{})
 }});
 const host=new URL(room.url).hostname;
 if(!/^[a-z0-9-]+\.daily\.co$/.test(host))throw Error('Invalid room domain');
 return {...r,domain:host.split('.')[0],startedAt:now,scheduledFor:null,expires};
}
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
 res.json({rooms:cache.rows.filter(valid).map(r=>visible(r,req.uid)),recording:process.env.HUDDLE_RECORDING==='true'});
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
 if(action!=='join'&&!host)throw fail(403,'Only the host can do that.');
 if(action==='end'){
  if(r.startedAt)await daily('rooms/'+roomName(r),{properties:{exp:Math.floor(Date.now()/1000)+5,eject_at_room_exp:true}});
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
