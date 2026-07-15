import { Router, Request, Response } from 'express';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { getTurns, getTurn, getLatestTurns, type Turn, type TurnMeta } from './turns.js';
import { listPersistedTurns, type PersistedTurnRow } from '../db/repositories/diagnosticTurns.js';
import { diagnosticsEnabled } from './trace.js';

// ---------------------------------------------------------------------------
// /dashboard — password-gated admin GUI focused on the ORCHESTRATION GRAPH:
// every prompt sent/received between the agents (Router, Convo, Ops, Composer,
// Judge, Autonome, Reflexion, …) rendered as a live flow diagram, per chat, per
// user, with full payload drill-down per hop. The most recent turn per chat is persisted
// (see diagnosticTurns repository) so the view survives restarts.
//
// Auth: DASHBOARD_PASSWORD (default "changeme1234"). A correct login sets a
// stateless HMAC cookie derived from the password, so sessions survive restarts
// and rotating the password invalidates every session at once.
// ---------------------------------------------------------------------------

const PASSWORD = process.env.DASHBOARD_PASSWORD || 'changeme1234';
const SECRET = createHash('sha256').update(`maria-dashboard-v1:${PASSWORD}`).digest();
const SESSION_TOKEN = createHmac('sha256', SECRET).update('admin-session').digest('hex');
const COOKIE = 'maria_dash';
const COOKIE_MAX_AGE_S = 30 * 24 * 3600;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function cookieValue(req: Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === COOKIE) return rest.join('=');
  }
  return null;
}

function authed(req: Request): boolean {
  const v = cookieValue(req);
  return !!v && safeEqual(v, SESSION_TOKEN);
}

// Light brute-force damper: max 20 login attempts per IP per minute.
const attempts = new Map<string, { count: number; windowStart: number }>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || now - a.windowStart > 60_000) { attempts.set(ip, { count: 1, windowStart: now }); return false; }
  a.count++;
  return a.count > 20;
}

// Strip events for list endpoints (metas are small; full payloads load per turn).
function toMeta(t: Turn): TurnMeta {
  const { events: _events, ...meta } = t;
  return meta;
}

// Persisted rows are only consulted for keys with no LIVE turns (post-restart), and
// cached briefly so the dashboard's poll loop doesn't hammer Supabase.
let persistedCache: { at: number; rows: PersistedTurnRow[] } | null = null;
async function persistedRows(): Promise<PersistedTurnRow[]> {
  if (persistedCache && Date.now() - persistedCache.at < 10_000) return persistedCache.rows;
  const rows = await listPersistedTurns();
  persistedCache = { at: Date.now(), rows };
  return rows;
}

export function createAdminDashboardRouter(): Router {
  const router = Router();

  router.post('/dashboard/login', (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (rateLimited(ip)) { res.status(429).json({ error: 'too many attempts, wait a minute' }); return; }
    const password = typeof (req.body as { password?: unknown })?.password === 'string'
      ? (req.body as { password: string }).password : '';
    if (!safeEqual(password, PASSWORD)) { res.status(401).json({ error: 'wrong password' }); return; }
    res.setHeader('Set-Cookie', `${COOKIE}=${SESSION_TOKEN}; Path=/dashboard; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_S}`);
    res.json({ ok: true });
  });

  router.post('/dashboard/logout', (_req: Request, res: Response) => {
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/dashboard; HttpOnly; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });

  router.get('/dashboard/api/state', async (req: Request, res: Response) => {
    if (!authed(req)) { res.status(401).json({ error: 'unauthorized' }); return; }
    const live = getLatestTurns();
    const liveKeys = new Set(live.map(t => t.key));
    const chats = live.map(t => ({ ...toMeta(t), live: true, turnCount: getTurns(t.key).length }));
    for (const row of await persistedRows()) {
      if (liveKeys.has(row.key)) continue;
      if (!row.turn || typeof row.turn !== 'object') continue;
      chats.push({ ...toMeta(row.turn), live: false, turnCount: 1 });
    }
    chats.sort((a, b) => b.lastAt - a.lastAt);
    res.json({ enabled: diagnosticsEnabled, now: Date.now(), chats });
  });

  router.get('/dashboard/api/turns', async (req: Request, res: Response) => {
    if (!authed(req)) { res.status(401).json({ error: 'unauthorized' }); return; }
    const key = String(req.query.key ?? '');
    if (!key) { res.status(400).json({ error: 'key required' }); return; }
    const live = getTurns(key);
    if (live.length) { res.json({ live: true, turns: live.map(toMeta) }); return; }
    const row = (await persistedRows()).find(r => r.key === key);
    res.json({ live: false, turns: row?.turn ? [toMeta(row.turn)] : [] });
  });

  router.get('/dashboard/api/turn', async (req: Request, res: Response) => {
    if (!authed(req)) { res.status(401).json({ error: 'unauthorized' }); return; }
    const key = String(req.query.key ?? '');
    const id = String(req.query.id ?? 'latest');
    if (!key) { res.status(400).json({ error: 'key required' }); return; }
    const live = getTurns(key);
    if (live.length) {
      const turn = id === 'latest' ? live[live.length - 1] : getTurn(key, id);
      if (!turn) { res.status(404).json({ error: 'turn not found' }); return; }
      res.json({ live: true, turn });
      return;
    }
    const row = (await persistedRows()).find(r => r.key === key);
    if (!row?.turn || (id !== 'latest' && row.turn.id !== id)) { res.status(404).json({ error: 'turn not found' }); return; }
    res.json({ live: false, turn: row.turn });
  });

  router.get('/dashboard', (req: Request, res: Response) => {
    res.status(200).set('Content-Type', 'text/html');
    res.send(authed(req) ? APP_PAGE : LOGIN_PAGE);
  });

  return router;
}

// ---------------------------------------------------------------------------
// Login page
// ---------------------------------------------------------------------------
const LOGIN_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Maria · admin</title>
<style>
:root{--bg:#0b0d12;--card:#151923;--line:#252b3a;--acc:#6ea8fe;--err:#ff6b6b;--fg:#e7eaf0;--mut:#8b93a7}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 -apple-system,system-ui,sans-serif;background:radial-gradient(1200px 600px at 50% -10%,#141a2b 0%,var(--bg) 60%);color:var(--fg);display:flex;align-items:center;justify-content:center;min-height:100vh}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:2.2rem;width:min(360px,92vw);box-shadow:0 20px 60px rgba(0,0,0,.5)}
h1{font-size:1.15rem;margin:0 0 .3rem}.sub{color:var(--mut);font-size:.85rem;margin-bottom:1.4rem}
input{width:100%;background:#0e1119;color:var(--fg);border:1px solid var(--line);border-radius:10px;padding:.7rem .9rem;font:inherit;margin-bottom:.9rem}
input:focus{outline:none;border-color:var(--acc)}
button{width:100%;background:var(--acc);color:#0b0d12;border:0;border-radius:10px;padding:.7rem;font:inherit;font-weight:700;cursor:pointer}
button:hover{filter:brightness(1.1)}
.err{color:var(--err);font-size:.85rem;min-height:1.2rem;margin:.4rem 0 0}
</style></head><body>
<div class="card">
  <h1>🏡 Maria · Admin Dashboard</h1>
  <div class="sub">Orchestration monitor — enter the admin password.</div>
  <form id="f">
    <input id="pw" type="password" placeholder="password" autofocus autocomplete="current-password">
    <button type="submit">Enter</button>
    <div class="err" id="err"></div>
  </form>
</div>
<script>
document.getElementById('f').onsubmit = async function(ev){
  ev.preventDefault();
  var err = document.getElementById('err'); err.textContent = '';
  try{
    var r = await fetch('/dashboard/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('pw').value})});
    if(r.ok){ location.reload(); return; }
    var j = await r.json().catch(function(){return {};});
    err.textContent = j.error || 'login failed';
  }catch(e){ err.textContent = 'network error'; }
};
</script></body></html>`;

// ---------------------------------------------------------------------------
// App page — the orchestration graph GUI.
// NOTE: client JS deliberately uses no template literals (no backticks / \${),
// so it nests safely inside this TS template string.
// ---------------------------------------------------------------------------
const APP_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Maria · orchestration</title>
<style>
:root{--bg:#0b0d12;--panel:#12151d;--card:#171b26;--line:#252b3a;--fg:#e7eaf0;--mut:#8b93a7;--acc:#6ea8fe;--ok:#5bd6a0;--warn:#ffb454;--err:#ff6b6b}
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;font:13.5px/1.5 -apple-system,system-ui,sans-serif;background:var(--bg);color:var(--fg);display:flex;flex-direction:column;overflow:hidden}
header{display:flex;align-items:center;gap:.8rem;padding:.55rem 1rem;border-bottom:1px solid var(--line);background:var(--panel);flex:none}
header h1{font-size:.95rem;margin:0}
header .grow{flex:1}
.pill{font-size:.72rem;padding:.15rem .55rem;border-radius:99px;border:1px solid var(--line);color:var(--mut)}
.pill.live{color:var(--ok);border-color:var(--ok)}
button{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:.3rem .7rem;font:inherit;font-size:.8rem;cursor:pointer}
button:hover{border-color:var(--acc)}
button.on{border-color:var(--ok);color:var(--ok)}
#layout{flex:1;display:flex;min-height:0}
/* sidebar */
#side{width:270px;flex:none;border-right:1px solid var(--line);background:var(--panel);overflow-y:auto}
.userhead{padding:.5rem .8rem .25rem;font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:var(--mut);position:sticky;top:0;background:var(--panel)}
.chat{padding:.55rem .8rem;border-bottom:1px solid #1a1f2c;cursor:pointer}
.chat:hover{background:#161b28}
.chat.sel{background:#1a2233;border-left:3px solid var(--acc);padding-left:calc(.8rem - 3px)}
.chat .row1{display:flex;align-items:center;gap:.4rem}
.chat .src{flex:none}
.chat .name{font-weight:600;font-size:.83rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chat .when{margin-left:auto;color:var(--mut);font-size:.7rem;flex:none}
.chat .trig{color:var(--mut);font-size:.76rem;margin-top:.15rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dot{width:7px;height:7px;border-radius:99px;background:var(--ok);display:inline-block;flex:none}
.dot.cold{background:#3a4356}
/* main */
#main{flex:1;display:flex;flex-direction:column;min-width:0}
#turnbar{display:flex;gap:.4rem;align-items:center;padding:.45rem .9rem;border-bottom:1px solid var(--line);overflow-x:auto;flex:none;background:var(--panel)}
.tchip{font-size:.74rem;padding:.2rem .6rem;border-radius:8px;border:1px solid var(--line);color:var(--mut);cursor:pointer;white-space:nowrap}
.tchip.sel{border-color:var(--acc);color:var(--acc)}
#stage{flex:1;display:flex;min-height:0}
#graphwrap{flex:1;min-width:0;position:relative;overflow:hidden}
#graph{width:100%;height:100%;display:block}
.empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--mut)}
/* steps column */
#steps{width:330px;flex:none;border-left:1px solid var(--line);background:var(--panel);overflow-y:auto}
.stepshead{padding:.5rem .8rem;font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:var(--mut);border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--panel);z-index:2}
.step{padding:.45rem .8rem;border-bottom:1px solid #1a1f2c;cursor:pointer;display:flex;gap:.5rem;align-items:baseline}
.step:hover{background:#161b28}
.step.sel{background:#1a2233}
.step .n{flex:none;width:22px;height:22px;border-radius:99px;background:#232a3b;color:var(--fg);font-size:.72rem;display:flex;align-items:center;justify-content:center;align-self:center;font-weight:700}
.step .body{min-width:0;flex:1}
.step .flow{font-size:.8rem;font-weight:600}
.step .meta{color:var(--mut);font-size:.7rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip{display:inline-block;font-size:.66rem;padding:.03rem .4rem;border-radius:6px;border:1px solid;margin-right:.3rem;vertical-align:1px}
/* detail drawer */
#detail{position:absolute;top:0;right:0;bottom:0;width:min(560px,90%);background:#10131b;border-left:1px solid var(--line);box-shadow:-18px 0 40px rgba(0,0,0,.45);transform:translateX(102%);transition:transform .18s ease;display:flex;flex-direction:column;z-index:10}
#detail.open{transform:none}
#detail .dhead{display:flex;align-items:center;gap:.6rem;padding:.6rem .9rem;border-bottom:1px solid var(--line);flex:none}
#detail .dhead .t{font-weight:700;font-size:.9rem}
#detail .dbody{overflow-y:auto;padding:.7rem .9rem;flex:1}
.kv{display:flex;flex-wrap:wrap;gap:.35rem .9rem;font-size:.76rem;color:var(--mut);margin-bottom:.6rem}
.kv b{color:var(--fg);font-weight:600}
details.sec{border:1px solid var(--line);border-radius:10px;margin:.45rem 0;overflow:hidden}
details.sec>summary{cursor:pointer;padding:.45rem .7rem;background:var(--card);font-weight:600;font-size:.8rem;list-style:none;display:flex;align-items:center}
details.sec>summary .cnt{margin-left:auto;color:var(--mut);font-weight:400;font-size:.72rem}
details.sec pre{margin:0;padding:.55rem .7rem;background:#0b0e14;overflow:auto;white-space:pre-wrap;word-break:break-word;max-height:26rem;font-size:.76rem;line-height:1.45}
.copy{margin-left:.5rem;font-size:.66rem;padding:.05rem .4rem}
/* svg */
.node rect{rx:12;stroke-width:1.4}
.node text{fill:var(--fg);font-size:12.5px;font-weight:600}
.node .subtitle{fill:var(--mut);font-size:9.5px;font-weight:400}
.node.dim{opacity:.22}
.node.pulse rect{filter:drop-shadow(0 0 7px currentColor)}
.edge{fill:none;stroke-width:1.7;opacity:.9}
.edge.ret{stroke-dasharray:5 4;opacity:.7}
.edge.selected{stroke-width:3;opacity:1;filter:drop-shadow(0 0 5px currentColor)}
.badge circle{stroke-width:1.2}
.badge text{font-size:9.5px;font-weight:700;fill:#0b0d12}
.badge{cursor:pointer}
.badge.sel circle{stroke:#fff;stroke-width:2}
.flowdot{pointer-events:none}
@keyframes dash{to{stroke-dashoffset:-18}}
.edge.animate{stroke-dasharray:9 9;animation:dash .7s linear infinite}
</style></head><body>
<header>
  <h1>🏡 Maria · Orchestration</h1>
  <span class="pill" id="statuspill">loading…</span>
  <div class="grow"></div>
  <button id="livebtn" class="on">● live</button>
  <button id="refreshbtn">refresh</button>
  <button id="logoutbtn">logout</button>
</header>
<div id="layout">
  <div id="side"></div>
  <div id="main">
    <div id="turnbar"></div>
    <div id="stage">
      <div id="graphwrap">
        <svg id="graph" viewBox="0 0 1160 740" preserveAspectRatio="xMidYMid meet"></svg>
        <div class="empty" id="emptymsg">select a chat on the left</div>
        <div id="detail">
          <div class="dhead"><span class="t" id="dtitle"></span><div class="grow" style="flex:1"></div><button id="dclose">close ✕</button></div>
          <div class="dbody" id="dbody"></div>
        </div>
      </div>
      <div id="steps"><div class="stepshead">transactions</div><div id="steplist"></div></div>
    </div>
  </div>
</div>
<script>
'use strict';
// ---------- helpers ----------
function esc(s){ return (s==null?'':String(s)).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
function ago(ts){ var d=Date.now()-ts; if(d<60e3)return Math.max(1,Math.round(d/1e3))+'s'; if(d<3600e3)return Math.round(d/60e3)+'m'; if(d<86400e3)return Math.round(d/3600e3)+'h'; return Math.round(d/86400e3)+'d'; }
function fmtTime(ts){ return new Date(ts).toLocaleTimeString(); }
function api(path){ return fetch(path).then(function(r){ if(r.status===401){ location.reload(); throw new Error('unauthorized'); } if(!r.ok) throw new Error('http '+r.status); return r.json(); }); }

// ---------- node catalog ----------
var NODES = {
  user:     {x:95,  y:260, label:'User',      sub:'iMessage',        color:'#6ea8fe', icon:'👤'},
  gmail:    {x:95,  y:500, label:'Gmail',     sub:'push / inbox',    color:'#ff7b72', icon:'📧'},
  sched:    {x:95,  y:640, label:'Scheduler', sub:'automations',     color:'#8be9a8', icon:'⏰'},
  router:   {x:300, y:260, label:'Router',    sub:'webhook · batch', color:'#9aa5b1', icon:'🚦'},
  judge:    {x:300, y:500, label:'Judge',     sub:'email triage',    color:'#f6c453', icon:'⚖️'},
  autonome: {x:300, y:640, label:'Autonome',  sub:'proactive voice', color:'#7bd5f5', icon:'🔔'},
  classify: {x:520, y:105, label:'Classifier',sub:'group gate',      color:'#b58cf6', icon:'🔀'},
  convo:    {x:520, y:260, label:'Convo',     sub:'Maria · chat',    color:'#5bd6a0', icon:'💬'},
  mm:       {x:520, y:410, label:'MM',        sub:'media reader',    color:'#4cc9c0', icon:'🖼️'},
  fallfirm: {x:520, y:565, label:'Fallfirm',  sub:'fallback voicer', color:'#d7a3ff', icon:'🛟'},
  memory:   {x:745, y:105, label:'Memory',    sub:'tiers · prefs',   color:'#9aa5b1', icon:'🧠'},
  ops:      {x:745, y:300, label:'Ops',       sub:'research engine', color:'#ffb454', icon:'🔎'},
  composer: {x:745, y:490, label:'Composer',  sub:'answer voicer',   color:'#ff8fa3', icon:'✍️'},
  reflexion:{x:745, y:640, label:'Reflexion', sub:'memory curator',  color:'#a3b8ff', icon:'🪞'}
};
var TOOL_X = 980, TOOL_Y0 = 120, TOOL_DY = 72;

// Map one trace event -> {node, edges:[{from,to,ret}]}. node = where the badge sits
// when the event has no natural single edge (Ops loop steps).
function mapEvent(ev){
  var l = ev.label || '', r = ev.role || '';
  var edges = [], node = null;
  function toolEdges(){
    var out = [];
    (ev.toolCalls||[]).forEach(function(tc){ out.push({from:'ops', to:'tool:'+tc.name}); });
    return out;
  }
  if (l==='turn:start'){ edges=[{from:'user',to:'router'}]; }
  else if (l==='classify'||l==='classify:effect'||r==='classify'){ edges=[{from:'router',to:'classify'},{from:'classify',to:'router',ret:true}]; }
  else if (l==='convo'){ edges=[{from:'router',to:'convo'}]; if(ev.response!=null) edges.push({from:'convo',to:'user',ret:true}); }
  else if (ev.type==='delegation' && l==='delegate:media_read'){ edges=[{from:'convo',to:'mm'}]; }
  else if (ev.type==='delegation' && l==='delegate:memory_update'){ edges=[{from:'convo',to:'reflexion'}]; }
  else if (ev.type==='delegation' && l.indexOf('autonome')===0){ edges=[{from:'sched',to:'autonome'},{from:'autonome',to:'ops'}]; }
  else if (ev.type==='delegation'){ edges=[{from:'convo',to:'ops'}]; }
  else if (l==='mm:consult_ops'){ edges=[{from:'mm',to:'ops'}]; }
  else if (l.indexOf('mm:')===0 || r==='mm'){ node='mm'; }
  else if (l.indexOf('ops:')===0 || r==='ops'){ node='ops'; edges=toolEdges(); }
  else if (l==='composer'){ edges=[{from:'ops',to:'composer'}]; if(ev.response!=null) edges.push({from:'composer',to:'user',ret:true}); }
  else if (l.indexOf('fallfirm')===0 || l==='voiceInstant' || r==='fallfirm'){ node='fallfirm'; if(ev.response!=null) edges=[{from:'fallfirm',to:'user'}]; }
  else if (l==='judge' || r==='judge'){ edges=[{from:'gmail',to:'judge'}]; if(ev.response!=null) edges.push({from:'judge',to:'user',ret:true}); }
  else if (l==='autonome' || r==='autonome'){ edges=[{from:'sched',to:'autonome'}]; if(ev.response!=null) edges.push({from:'autonome',to:'user',ret:true}); }
  else if (l==='reflexion:wake_scheduled'){ edges=[{from:'reflexion',to:'sched'}]; }
  else if (l==='reflexion:start'){ edges=[{from:(ev.detail&&ev.detail.trigger)==='delegated'?'convo':'sched',to:'reflexion'}]; }
  else if (l==='reflexion:done'||l==='reflexion:aborted'){ node='reflexion'; edges=[{from:'reflexion',to:'memory',ret:true}]; }
  else if (l.indexOf('reflexion')===0 || r==='reflexion'){ node='reflexion'; }
  else if (l==='dossier_update' || l==='directive_validate'){ node='memory'; }
  else { node='router'; }
  if (!edges.length && !node) node='router';
  return {node:node, edges:edges};
}
function agentColor(ev){
  var m = mapEvent(ev);
  var id = m.node || (m.edges.length ? m.edges[0].to : 'router');
  if (id.indexOf('tool:')===0) return '#c9d1d9';
  return (NODES[id]||NODES.router).color;
}
function flowLabel(ev){
  var m = mapEvent(ev), names = {};
  Object.keys(NODES).forEach(function(k){ names[k]=NODES[k].label; });
  function nm(id){ return id.indexOf('tool:')===0 ? id.slice(5) : (names[id]||id); }
  if (m.edges.length){ var e=m.edges[0]; var s=nm(e.from)+' → '+nm(e.to); if(m.edges.length>1){ var last=m.edges[m.edges.length-1]; if(last.ret) s+=' ⤸ '+nm(last.to);} return s; }
  return nm(m.node);
}

// ---------- state ----------
var state = { chats:[], selKey:null, turns:[], selTurnId:null, turn:null, selStep:null, live:true };

// ---------- sidebar ----------
function renderSide(){
  var byUser = {};
  state.chats.forEach(function(c){ var u=c.handle||'unknown user'; (byUser[u]=byUser[u]||[]).push(c); });
  var html = '';
  Object.keys(byUser).forEach(function(u){
    html += '<div class="userhead">'+esc(u)+'</div>';
    byUser[u].forEach(function(c){
      var src = c.source==='email'?'📧':c.source==='automation'?'⏰':c.source==='system'?'⚙️':'💬';
      var name = c.chatId ? ('chat '+c.chatId.slice(0,10)) : u;
      html += '<div class="chat'+(c.key===state.selKey?' sel':'')+'" data-key="'+esc(c.key)+'">'
        + '<div class="row1"><span class="src">'+src+'</span><span class="dot'+(c.live?'':' cold')+'"></span>'
        + '<span class="name">'+esc(name)+'</span><span class="when">'+ago(c.lastAt)+'</span></div>'
        + '<div class="trig">'+esc(c.trigger||c.agents.join(' · ')||'—')+'</div></div>';
    });
  });
  var side = document.getElementById('side');
  side.innerHTML = html || '<div class="userhead">no activity yet</div>';
  Array.prototype.forEach.call(side.querySelectorAll('.chat'), function(el){
    el.onclick = function(){ selectChat(el.getAttribute('data-key')); };
  });
}

// ---------- turn bar ----------
function renderTurnBar(){
  var bar = document.getElementById('turnbar');
  if (!state.turns.length){ bar.innerHTML='<span class="pill">no turns</span>'; return; }
  var html = '<span class="pill">turns</span>';
  state.turns.slice().reverse().forEach(function(t){
    var src = t.source==='email'?'📧':t.source==='automation'?'⏰':t.source==='system'?'⚙️':'💬';
    html += '<span class="tchip'+(t.id===state.selTurnId?' sel':'')+'" data-id="'+esc(t.id)+'">'+src+' '+fmtTime(t.startedAt)+' · '+t.eventCount+' ev</span>';
  });
  bar.innerHTML = html;
  Array.prototype.forEach.call(bar.querySelectorAll('.tchip'), function(el){
    el.onclick = function(){ loadTurn(state.selKey, el.getAttribute('data-id')); };
  });
}

// ---------- graph ----------
function nodeSvg(id, def, active, pulse){
  var w=132, h=48;
  return '<g class="node'+(active?'':' dim')+(pulse?' pulse':'')+'" data-node="'+esc(id)+'" style="color:'+def.color+'">'
    + '<rect x="'+(def.x-w/2)+'" y="'+(def.y-h/2)+'" width="'+w+'" height="'+h+'" rx="12" fill="#171b26" stroke="'+def.color+'"></rect>'
    + '<text x="'+(def.x-w/2+12)+'" y="'+(def.y-2)+'">'+def.icon+' '+esc(def.label)+'</text>'
    + '<text class="subtitle" x="'+(def.x-w/2+12)+'" y="'+(def.y+14)+'">'+esc(def.sub)+'</text>'
    + '</g>';
}
function edgePath(a, b, bend){
  var mx=(a.x+b.x)/2, my=(a.y+b.y)/2;
  var dx=b.x-a.x, dy=b.y-a.y, len=Math.sqrt(dx*dx+dy*dy)||1;
  var nx=-dy/len, ny=dx/len;
  var cx=mx+nx*bend, cy=my+ny*bend;
  return {d:'M '+a.x+' '+a.y+' Q '+cx+' '+cy+' '+b.x+' '+b.y, cx:cx, cy:cy};
}
function pointOnQuad(a,c,b,t){
  var mt=1-t;
  return { x: mt*mt*a.x + 2*mt*t*c.x + t*t*b.x, y: mt*mt*a.y + 2*mt*t*c.y + t*t*b.y };
}
function renderGraph(){
  var svg = document.getElementById('graph');
  var empty = document.getElementById('emptymsg');
  if (!state.turn){ svg.innerHTML=''; empty.style.display='flex'; empty.textContent = state.selKey ? 'no turn data' : 'select a chat on the left'; return; }
  empty.style.display='none';
  var events = state.turn.events || [];

  // dynamic tool nodes for this turn
  var nodes = {}; Object.keys(NODES).forEach(function(k){ nodes[k]=NODES[k]; });
  var toolNames = [];
  events.forEach(function(ev){ (ev.toolCalls||[]).forEach(function(tc){ if(toolNames.indexOf(tc.name)<0) toolNames.push(tc.name); }); });
  toolNames.forEach(function(nm,i){
    nodes['tool:'+nm]={x:TOOL_X, y:TOOL_Y0+i*TOOL_DY, label:nm.length>14?nm.slice(0,13)+'…':nm, sub:'tool', color:'#c9d1d9', icon:'🧰'};
  });

  // collect edges + badges
  var active = {}, edgeMap = {}, nodeBadges = {};
  events.forEach(function(ev, idx){
    var m = mapEvent(ev), n = idx+1;
    m.edges.forEach(function(e){
      if (!nodes[e.from] || !nodes[e.to]) return;
      active[e.from]=1; active[e.to]=1;
      var k = e.from+'>'+e.to+(e.ret?'~':'');
      if (!edgeMap[k]) edgeMap[k]={from:e.from,to:e.to,ret:!!e.ret,steps:[]};
      edgeMap[k].steps.push({n:n, ev:ev});
    });
    if (m.node && nodes[m.node]){ active[m.node]=1; (nodeBadges[m.node]=nodeBadges[m.node]||[]).push({n:n, ev:ev}); }
  });
  active.user = 1;

  var defs = '<defs>'
    + '<marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="context-stroke"></path></marker>'
    + '</defs>';

  var edgeSvg='', badgeSvg='';
  var lastN = events.length;
  Object.keys(edgeMap).forEach(function(k){
    var e = edgeMap[k], a = nodes[e.from], b = nodes[e.to];
    var bend = e.ret ? -34 : (e.from==='user'||e.to==='user' ? 40 : 26);
    if (e.from===e.to) return;
    var p = edgePath(a,b,bend);
    var color = (nodes[e.to]||{}).color || '#8b93a7';
    var isSel = state.selStep!=null && e.steps.some(function(s){return s.n===state.selStep;});
    var isLatest = e.steps.some(function(s){return s.n===lastN;});
    edgeSvg += '<path class="edge'+(e.ret?' ret':'')+(isSel?' selected':'')+(isLatest&&state.live?' animate':'')+'" d="'+p.d+'" stroke="'+color+'" marker-end="url(#arr)" style="color:'+color+'"></path>';
    // number badges spaced along the curve
    e.steps.forEach(function(s, i){
      var t = 0.5 + (i - (e.steps.length-1)/2) * 0.16;
      t = Math.max(.18, Math.min(.82, t));
      var pt = pointOnQuad(a, {x:p.cx,y:p.cy}, b, t);
      badgeSvg += '<g class="badge'+(state.selStep===s.n?' sel':'')+'" data-step="'+s.n+'">'
        + '<circle cx="'+pt.x+'" cy="'+pt.y+'" r="10.5" fill="'+color+'" stroke="#0b0d12"></circle>'
        + '<text x="'+pt.x+'" y="'+(pt.y+3.4)+'" text-anchor="middle">'+s.n+'</text></g>';
    });
  });

  var nodeSvgStr='';
  Object.keys(nodes).forEach(function(id){
    var badges = nodeBadges[id]||[];
    var pulse = badges.some(function(s){return s.n===lastN;}) && state.live;
    nodeSvgStr += nodeSvg(id, nodes[id], !!active[id], pulse);
    // stack node badges under the node (ops loop steps, memory writes)
    badges.forEach(function(s, i){
      var def=nodes[id], bx=def.x-50+ (i%5)*25, by=def.y+38+Math.floor(i/5)*24;
      badgeSvg += '<g class="badge'+(state.selStep===s.n?' sel':'')+'" data-step="'+s.n+'">'
        + '<circle cx="'+bx+'" cy="'+by+'" r="10.5" fill="'+def.color+'" stroke="#0b0d12"></circle>'
        + '<text x="'+bx+'" y="'+(by+3.4)+'" text-anchor="middle">'+s.n+'</text></g>';
    });
  });

  svg.innerHTML = defs + edgeSvg + nodeSvgStr + badgeSvg;
  Array.prototype.forEach.call(svg.querySelectorAll('.badge'), function(el){
    el.addEventListener('click', function(){ selectStep(Number(el.getAttribute('data-step'))); });
  });
}

// ---------- step list ----------
function stepSummary(ev){
  var bits = [];
  if (ev.model) bits.push(ev.model.replace(/^anthropic\\//,'').replace(/^google\\//,''));
  if (ev.latencyMs!=null) bits.push(ev.latencyMs+'ms');
  if (ev.toolCalls&&ev.toolCalls.length) bits.push(ev.toolCalls.length+' tool call'+(ev.toolCalls.length>1?'s':''));
  if (ev.label==='turn:start' && ev.detail && ev.detail.text) bits.push('“'+String(ev.detail.text).slice(0,60)+'”');
  return bits.join(' · ');
}
function renderSteps(){
  var list = document.getElementById('steplist');
  if (!state.turn){ list.innerHTML=''; return; }
  var html='';
  (state.turn.events||[]).forEach(function(ev, idx){
    var n=idx+1, color=agentColor(ev);
    html += '<div class="step'+(state.selStep===n?' sel':'')+'" data-step="'+n+'">'
      + '<div class="n" style="background:'+color+';color:#0b0d12">'+n+'</div>'
      + '<div class="body"><div class="flow">'+esc(flowLabel(ev))
      + ' <span class="chip" style="color:'+color+';border-color:'+color+'">'+esc(ev.label||ev.type)+'</span></div>'
      + '<div class="meta">'+fmtTime(ev.ts)+(stepSummary(ev)?' · '+esc(stepSummary(ev)):'')+'</div></div></div>';
  });
  list.innerHTML = html || '<div class="step">no events</div>';
  Array.prototype.forEach.call(list.querySelectorAll('.step'), function(el){
    el.onclick = function(){ selectStep(Number(el.getAttribute('data-step'))); };
  });
}

// ---------- detail ----------
function section(title, val, open){
  if (val==null || val==='') return '';
  var txt = typeof val==='string' ? val : JSON.stringify(val, null, 2);
  return '<details class="sec"'+(open?' open':'')+'><summary>'+esc(title)
    + '<button class="copy" data-copy="1">copy</button><span class="cnt">'+txt.length+' ch</span></summary>'
    + '<pre>'+esc(txt)+'</pre></details>';
}
function renderDetail(){
  var d = document.getElementById('detail');
  if (state.selStep==null || !state.turn){ d.classList.remove('open'); return; }
  var ev = (state.turn.events||[])[state.selStep-1];
  if (!ev){ d.classList.remove('open'); return; }
  document.getElementById('dtitle').textContent = '#'+state.selStep+' · '+flowLabel(ev);
  var kv = '<div class="kv">'
    + '<span>type <b>'+esc(ev.type)+'</b></span>'
    + (ev.label?'<span>label <b>'+esc(ev.label)+'</b></span>':'')
    + (ev.role?'<span>role <b>'+esc(ev.role)+'</b></span>':'')
    + (ev.provider?'<span>provider <b>'+esc(ev.provider)+'</b></span>':'')
    + (ev.model?'<span>model <b>'+esc(ev.model)+'</b></span>':'')
    + (ev.latencyMs!=null?'<span>latency <b>'+ev.latencyMs+'ms</b></span>':'')
    + '<span>time <b>'+fmtTime(ev.ts)+'</b></span>'
    + (ev.taskId?'<span>task <b>'+esc(String(ev.taskId).slice(0,12))+'</b></span>':'')
    + '</div>';
  var body = kv
    + (ev.raw!=null?section('RAW response (wire, unparsed)', ev.raw, true):'')
    + section(ev.raw!=null?'response text (extracted from raw)':'response (received)', ev.response, ev.raw==null)
    + section('messages (sent)', ev.messages, false)
    + section('system prompt', ev.system, false)
    + (ev.toolCalls&&ev.toolCalls.length?section('tool calls (parsed)', ev.toolCalls, false):'')
    + (ev.detail?section('detail', ev.detail, true):'');
  var el = document.getElementById('dbody');
  el.innerHTML = body || '<div class="kv">no payload</div>';
  Array.prototype.forEach.call(el.querySelectorAll('.copy'), function(btn){
    btn.onclick = function(e){
      e.preventDefault(); e.stopPropagation();
      var pre = btn.closest('details').querySelector('pre');
      navigator.clipboard.writeText(pre.textContent).then(function(){ btn.textContent='copied'; setTimeout(function(){btn.textContent='copy';},1200); });
    };
  });
  d.classList.add('open');
}
function selectStep(n){
  state.selStep = state.selStep===n ? null : n;
  renderGraph(); renderSteps(); renderDetail();
}

// ---------- data loading ----------
function selectChat(key){
  state.selKey = key; state.selTurnId = null; state.turn = null; state.selStep = null;
  renderSide();
  api('/dashboard/api/turns?key='+encodeURIComponent(key)).then(function(j){
    state.turns = j.turns||[];
    var latest = state.turns.length ? state.turns[state.turns.length-1].id : null;
    state.selTurnId = latest;
    renderTurnBar();
    if (latest) loadTurn(key, latest); else { renderGraph(); renderSteps(); renderDetail(); }
  }).catch(function(){});
}
function loadTurn(key, id){
  state.selTurnId = id;
  renderTurnBar();
  api('/dashboard/api/turn?key='+encodeURIComponent(key)+'&id='+encodeURIComponent(id)).then(function(j){
    state.turn = j.turn;
    if (state.selStep!=null && (!state.turn.events || state.selStep>state.turn.events.length)) state.selStep=null;
    renderGraph(); renderSteps(); renderDetail();
  }).catch(function(){});
}
var lastSeen = {};
function refresh(){
  api('/dashboard/api/state').then(function(j){
    state.chats = j.chats||[];
    document.getElementById('statuspill').textContent = state.chats.length+' chats · diagnostics '+(j.enabled?'on':'OFF');
    document.getElementById('statuspill').className = 'pill'+(j.enabled?' live':'');
    renderSide();
    if (!state.selKey && state.chats.length) selectChat(state.chats[0].key);
    // live update: if the selected chat advanced and we're viewing its latest turn, reload
    if (state.selKey){
      var c = state.chats.find(function(x){return x.key===state.selKey;});
      if (c && lastSeen[state.selKey] !== c.lastAt){
        lastSeen[state.selKey] = c.lastAt;
        api('/dashboard/api/turns?key='+encodeURIComponent(state.selKey)).then(function(t){
          state.turns = t.turns||[];
          renderTurnBar();
          var latest = state.turns.length ? state.turns[state.turns.length-1].id : null;
          var viewingLatest = !state.selTurnId || !state.turns.some(function(x){return x.id===state.selTurnId;}) || state.selTurnId===latest || (state.turn && state.turn.lastAt < c.lastAt && state.selTurnId===latest);
          if (latest && (state.selTurnId===latest || viewingLatest)) loadTurn(state.selKey, latest);
        }).catch(function(){});
      }
    }
  }).catch(function(){});
}

// ---------- wiring ----------
document.getElementById('dclose').onclick = function(){ state.selStep=null; renderGraph(); renderSteps(); renderDetail(); };
document.getElementById('refreshbtn').onclick = refresh;
document.getElementById('livebtn').onclick = function(){
  state.live = !state.live;
  this.className = state.live?'on':'';
  this.textContent = state.live?'● live':'○ paused';
};
document.getElementById('logoutbtn').onclick = function(){
  fetch('/dashboard/logout',{method:'POST'}).then(function(){ location.reload(); });
};
setInterval(function(){ if(state.live) refresh(); }, 4000);
refresh();
</script></body></html>`;
