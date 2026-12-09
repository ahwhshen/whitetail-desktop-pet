'use strict';
const fs=require('node:fs'), path=require('node:path'), https=require('node:https'), crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const dir=path.join(process.env.LOCALAPPDATA,'WhiteTailRelay'), load=n=>fs.readFileSync(path.join(dir,n));
const cfg=JSON.parse(load('server.json').toString().replace(/^\uFEFF/,'')), cert=load('server.crt');
const token=process.env.WHITETAIL_SLACK_TOKEN; delete process.env.WHITETAIL_SLACK_TOKEN;
const db=new DatabaseSync(path.join(dir,'dm.sqlite'));
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS incoming(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,channel TEXT,root TEXT,body TEXT); CREATE TABLE IF NOT EXISTS receipt(id TEXT PRIMARY KEY,body TEXT); CREATE TABLE IF NOT EXISTS cursor(k TEXT PRIMARY KEY,v TEXT);');
const iso=ts=>new Date(Number(ts)*1000).toISOString(),offset=1e10;
let state='checking',detail='';
async function slack(method,args={}) {
 for (;;) {
   const r=await fetch('https://slack.com/api/'+method,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(args),signal:AbortSignal.timeout(12000)});
   if (r.status !== 429) {
     const v=await r.json();if(!v.ok)throw Error(v.error||'Slack error');return v;
   }
   state='error'; detail='ratelimited';
   const seconds=Number(r.headers.get('retry-after'));
   // Resume this page. Restarting from page one can exhaust the same quota forever.
   await new Promise(resolve => setTimeout(resolve,1000*(seconds > 0 ? seconds : 60)));
 }
}
const names=new Map();
db.exec('CREATE TABLE IF NOT EXISTS ownmsg(id TEXT PRIMARY KEY,channel TEXT,root TEXT)');
async function record(ch,m,old){
 if(m.ts&&m.user===cfg.slackOwner){db.prepare('INSERT OR IGNORE INTO ownmsg VALUES(?,?,?)').run('dm:'+ch+':'+m.ts,ch,m.thread_ts||m.ts);return}
 if(!m.ts||m.user!==cfg.slackDot||m.user===cfg.slackOwner||!m.text||['message_changed','message_deleted'].includes(m.subtype))return;
 const id='dm:'+ch+':'+m.ts, root=m.thread_ts||m.ts;
 if(db.prepare('SELECT 1 FROM incoming WHERE id=?').get(id))return;
 if(!names.has(m.user)){const u=(await slack('users.info',{user:m.user})).user;names.set(m.user,u.profile.display_name||u.real_name||u.name||m.user)}
 const row={id,threadId:'dm:'+ch+':'+root,text:m.text,sender:names.get(m.user),timestamp:iso(m.ts),historical:old};
 db.prepare('INSERT OR IGNORE INTO incoming(id,channel,root,body) VALUES(?,?,?,?)').run(id,ch,root,JSON.stringify(row));
}
const day = 86400, overlap = 300, archiveInterval = 300;
async function pages(method, args, visit) {
 const boundary = method === 'conversations.history' ? 'latest' : 'oldest';
 let cursor = '';
 const cursors = new Set();
 for (;;) {
   const page = await slack(method, {...args, limit:100, ...(cursor ? {cursor} : {})});
   const rows = page.messages;
   await visit(rows);
   cursor = page.response_metadata?.next_cursor || '';
   if (cursor) {
     if (cursors.has(cursor)) throw Error('Slack pagination cursor repeated');
     cursors.add(cursor);
   } else {
     if (!page.has_more) return;
     // Time pages are newest-first for history and oldest-first for replies.
     const edge = rows.at(-1)?.ts;
     const previous = Number(args[boundary]);
     if (!edge || !(boundary === 'latest' ? Number(edge) < previous : Number(edge) > previous))
       throw Error('Slack pagination did not advance');
     args = {...args, [boundary]:edge};
     cursors.clear();
   }
 }
}
let verified=false, nextArchiveAt=0;
async function poll(){
 try {
 if(!verified){const v=await slack('auth.test');if(v.team_id!==cfg.slackTeam||v.user_id!==cfg.slackOwner)throw Error('account mismatch');verified=true}
 const now = Date.now()/1000, channel = cfg.slackChannel;
 const readCursor = db.prepare('SELECT v FROM cursor WHERE k=?');
 const last = readCursor.get(channel)?.v;
 const archiveKey = 'archive:'+channel;
 const archive = readCursor.get(archiveKey)?.v;
 const scanArchive = !archive || (now >= nextArchiveAt && now-Number(archive) >= archiveInterval);
 const since = Number(last || now-day);
 const rootFloor = Math.min(last ? since-overlap : since, now-day);
 const archiveSince = Number(archive || Math.min(since,now-day));
 const replyFloor = (scanArchive ? archiveSince : since) - (last ? overlap : 0);
 // History filters on the parent's ts. Periodically discover even unknown old
 // parents, recording only messages inside the applicable delivery window.
 const history = {channel, latest:String(now)};
 if (!scanArchive) history.oldest = String(rootFloor);
 await pages('conversations.history', history, async rows => {
   for (const m of rows.toReversed()) {
     if (Number(m.ts) >= rootFloor) await record(channel,m,!last);
     if (!m.reply_count || Number(m.latest_reply || now) < replyFloor) continue;
     await pages('conversations.replies', {channel, ts:m.ts, oldest:String(replyFloor), latest:String(now)}, async replies => {
       for (const reply of replies) {
         if (reply.ts === m.ts || Number(reply.ts) <= replyFloor || Number(reply.ts) >= now) continue;
         const historical = !last || (!archive && Number(reply.ts) < Number(last));
         await record(channel,reply,historical);
       }
     });
   }
 });
 // Commit only after both history and all selected threads have been drained.
 if (scanArchive) {
   db.prepare('INSERT OR REPLACE INTO cursor VALUES(?,?),(?,?)').run(channel,String(now),archiveKey,String(now));
   nextArchiveAt = Date.now()/1000 + archiveInterval;
 } else db.prepare('INSERT OR REPLACE INTO cursor VALUES(?,?)').run(channel,String(now));
 state='ready';detail='';
 }catch(e){state='error';detail=String(e.message).slice(0,120)}
 setTimeout(poll,15000);
}
const auth='Bearer '+cfg.pairToken,hash=x=>crypto.createHash('sha256').update(x).digest();
const server=https.createServer({cert,key:load('server.key')},async(req,res)=>{
 const json=(code,v)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(v))};
 try{
 if(!crypto.timingSafeEqual(hash(req.headers.authorization||''),hash(auth)))return json(401,{});
 const u=new URL(req.url,'https://localhost'),p=u.pathname;
 const legacy=()=>{const q=https.request({hostname:'127.0.0.1',port:18643,path:req.url,method:req.method,ca:cert,checkServerIdentity:(_,peer)=>peer.fingerprint256===new crypto.X509Certificate(cert).fingerprint256?undefined:Error('certificate mismatch'),headers:{authorization:auth,'content-type':'application/json'}},r=>{res.writeHead(r.statusCode,{'content-type':'application/json'});r.pipe(res)});q.on('error',()=>json(502,{error:'Original relay unavailable'}));return q};
 if(req.method==='GET'&&p==='/v1/status')return json(200,{dotChannel:cfg.slackChannel,slack:state,slackDetail:detail,version:'0.1.0+dm'});
 if(req.method==='GET'&&p==='/v1/quota'){legacy().end();return}
 if(req.method==='GET'&&p==='/v1/messages'){
 const limit=Math.min(100,Math.max(1,+u.searchParams.get('limit')||50)),after=Math.max(0,(+u.searchParams.get('after')||0)-offset);
 const rows=db.prepare('SELECT seq,body FROM incoming WHERE channel=? AND seq>? ORDER BY seq LIMIT ?').all(cfg.slackChannel,after,limit+1);
 return json(200,{messages:rows.slice(0,limit).map(x=>({...JSON.parse(x.body),seq:offset+x.seq})),hasMore:rows.length>limit})
 }
 if(req.method==='GET'&&/^\/v1\/replies\/[\w-]+$/.test(p)){const r=db.prepare('SELECT body FROM receipt WHERE id=?').get(p.split('/').pop());if(r)return json(200,JSON.parse(r.body));legacy().end();return}
 if(req.method!=='POST'||p!=='/v1/replies')return json(404,{});
 let b='';for await(const chunk of req){b+=chunk;if(Buffer.byteLength(b)>20000)return json(413,{})}
 const v=JSON.parse(b);if(typeof v.text!=='string'||!v.text.trim()||[...v.text].length>3000||!/^\w{8}-(?:\w{4}-){3}\w{12}$/.test(v.requestId)||typeof v.messageId!=='string')return json(400,{});
 const existing = db.prepare('SELECT body FROM receipt WHERE id=?').get(v.requestId);
 if (existing) return json(200,JSON.parse(existing.body));
 // Both compose and reply are top-level posts to the configured Dot DM.
 // Past clients used bare Slack timestamps for this same conversation.
 const validTarget = !v.messageId || /^\d+\.\d+$/.test(v.messageId) ||
   db.prepare('SELECT channel FROM incoming WHERE id=? UNION ALL SELECT channel FROM ownmsg WHERE id=?').get(v.messageId,v.messageId)?.channel === cfg.slackChannel;
 if (!validTarget) return json(200,{state:'failed',requestId:v.requestId,error:'无法识别这条来信，请打开 Dot 私聊重新发送。'});
 const save = receipt => db.prepare('INSERT OR REPLACE INTO receipt VALUES(?,?)').run(v.requestId,JSON.stringify(receipt));
 const pending = {state:'pending',requestId:v.requestId};
 save(pending);
 json(202,pending);
 try {
   const ts = await require('./dot-send.cjs').send(cfg.slackChannel,v.text);
   const id = 'dm:'+cfg.slackChannel+':'+ts;
   db.prepare('INSERT OR IGNORE INTO ownmsg VALUES(?,?,?)').run(id,cfg.slackChannel,ts);
   save({state:'sent',requestId:v.requestId,id});
 } catch {
   save({state:'uncertain',requestId:v.requestId,error:'未取得 Slack 的送达确认。请先核对原私聊。'});
 }
 }catch{if(!res.headersSent)json(500,{error:'Request failed'});else res.end()}
});
// An interrupted send might already have reached Slack.
db.exec("UPDATE receipt SET body=json_set(body,'$.state','uncertain') WHERE json_extract(body,'$.state')='pending'");
server.listen(8643);poll();
