// Live viewer for Agent Mode debates: http://127.0.0.1:4747
//
// Serves (from the shared disk store, so any MCP process's rooms show up):
//   /                         session list
//   /room/<id>                live room: round table, votes, transcript, report, host controls
//   /room/<id>/report.html    standalone shareable report
//   /room/<id>/report.md      report as Markdown       /room/<id>/transcript.md  full transcript
//   /api/rooms, /api/rooms/<id>, /api/rooms/<id>/events (SSE), POST /api/rooms/<id>/host
//
// Bound to 127.0.0.1 only. Read endpoints allow CORS from the Consensus Room
// web app and the extension (so they can embed / list agent sessions, incl.
// Chrome's Private Network Access preflight). Host actions (POST) are only
// accepted from the viewer's own origin or Consensus Room's own origins,
// never from arbitrary websites.
import http from 'node:http';
import { loadRoom, listRooms, roomMtime, withRoom } from './store.js';
import { summarize, transcriptMarkdown, hostAction, extractVote } from './engine.js';
import { mdToHtml, reportDocument, escapeHtml, BRAND_CSS } from './render.js';

export const DEFAULT_PORT = Number(process.env.CONSENSUS_ROOM_PORT || 4747);
const TRUSTED_ORIGINS = [/^https:\/\/consensus\.cusp42\.com$/, /^chrome-extension:\/\/[a-p]{32}$/, /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/];

let activeViewer = null; // { port, url, owned }

function corsHeaders(req) {
  const origin = req.headers.origin || '';
  const headers = { 'Access-Control-Allow-Private-Network': 'true', 'Vary': 'Origin' };
  if (TRUSTED_ORIGINS.some(p => p.test(origin))) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return headers;
}

function send(res, req, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...corsHeaders(req), ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

/** Public, viewer-safe room payload. */
function roomPayload(room) {
  return {
    ...summarize(room),
    question: room.question,
    goal: room.goal,
    host_name: room.hostName,
    started_by: room.startedBy,
    created_at: room.createdAt,
    moderator_id: room.moderatorId,
    seats: room.participants.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, runtime: p.runtime, joinedBy: p.joinedBy, isActive: p.isActive, role: p.rolePrompt, model: p.model })),
    rounds: room.rounds.map(r => ({
      number: r.number, status: r.status, wrapUp: r.wrapUp,
      hostGuidance: r.hostGuidance,
      transcripts: r.transcripts.map(t => ({ participantId: t.participantId, participantName: t.participantName, avatar: t.avatar, text: t.text, vote: r.number >= 2 ? extractVote(t.text) : null, by: t.by, timestamp: t.timestamp }))
    })),
    pending_host: room.pendingHost,
    wrap_up_requested: room.wrapUpRequested,
    final_report: room.finalReport,
    log: room.log.slice(-40)
  };
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 20000) throw new Error('body too large'); }
  return raw ? JSON.parse(raw) : {};
}

function handler(port) {
  return async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'OPTIONS') return send(res, req, 204, '');
      if (path === '/api/health') return send(res, req, 200, { app: 'consensus-room-agent-viewer', ok: true, port });
      if (path === '/api/rooms' && req.method === 'GET') {
        return send(res, req, 200, { rooms: listRooms().slice(0, 50).map(r => ({ ...summarize(r), question: r.question, started_by: r.startedBy, created_at: r.createdAt, url: `http://127.0.0.1:${port}/room/${r.id}` })) });
      }
      let m;
      if ((m = path.match(/^\/api\/rooms\/(cr-[a-z0-9]+)$/)) && req.method === 'GET') {
        return send(res, req, 200, roomPayload(loadRoom(m[1])));
      }
      if ((m = path.match(/^\/api\/rooms\/(cr-[a-z0-9]+)\/events$/))) {
        const id = m[1];
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', ...corsHeaders(req) });
        let last = 0;
        const tick = () => {
          const mtime = roomMtime(id);
          if (mtime && mtime !== last) {
            last = mtime;
            try { res.write(`data: ${JSON.stringify(roomPayload(loadRoom(id)))}\n\n`); } catch { /* mid-write; next tick */ }
          } else res.write(': ping\n\n');
        };
        tick();
        const timer = setInterval(tick, 1000);
        req.on('close', () => clearInterval(timer));
        return;
      }
      if ((m = path.match(/^\/api\/rooms\/(cr-[a-z0-9]+)\/host$/)) && req.method === 'POST') {
        const origin = req.headers.origin || '';
        if (!TRUSTED_ORIGINS.some(p => p.test(origin))) return send(res, req, 403, { error: 'host actions are only accepted from the Consensus Room viewer or app' });
        const body = await readJson(req);
        const { room } = withRoom(m[1], r => hostAction(r, { mode: body.mode, message: body.message, participantId: body.participant_id }));
        return send(res, req, 200, { ok: true, status: room.status });
      }
      if ((m = path.match(/^\/room\/(cr-[a-z0-9]+)\/report\.html$/))) {
        const room = loadRoom(m[1]);
        if (!room.finalReport) return send(res, req, 404, 'The report is not ready yet.', 'text/plain; charset=utf-8');
        return send(res, req, 200, reportDocument(room), 'text/html; charset=utf-8');
      }
      if ((m = path.match(/^\/room\/(cr-[a-z0-9]+)\/(report|transcript)\.md$/))) {
        const room = loadRoom(m[1]);
        const md = m[2] === 'report' ? room.finalReport : transcriptMarkdown(room);
        if (!md) return send(res, req, 404, 'The report is not ready yet.', 'text/plain; charset=utf-8');
        const file = `consensus-${m[2]}-${room.id}.md`;
        return send(res, req, 200, md, 'text/markdown; charset=utf-8', { 'Content-Disposition': `attachment; filename="${file}"` });
      }
      if ((m = path.match(/^\/room\/(cr-[a-z0-9]+)$/))) {
        const room = loadRoom(m[1]);
        return send(res, req, 200, roomPage(room), 'text/html; charset=utf-8');
      }
      if (path === '/') return send(res, req, 200, listPage(), 'text/html; charset=utf-8');
      return send(res, req, 404, { error: 'not found' });
    } catch (error) {
      const status = /not found/.test(error.message) ? 404 : 400;
      return send(res, req, status, { error: error.message });
    }
  };
}

async function probe(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(800) });
    const j = await r.json();
    return j?.app === 'consensus-room-agent-viewer';
  } catch { return false; }
}

/**
 * Make sure a viewer is reachable. If another Consensus Room MCP process
 * already serves one, reuse it (rooms are on shared disk); otherwise start
 * our own, trying a few ports. Never throws — the debate works without it.
 */
export async function ensureViewer(preferred = DEFAULT_PORT) {
  if (activeViewer) return activeViewer;
  for (let port = preferred; port < preferred + 10; port++) {
    if (await probe(port)) {
      activeViewer = { port, url: `http://127.0.0.1:${port}`, owned: false };
      return activeViewer;
    }
    const started = await new Promise(resolve => {
      const server = http.createServer(handler(port));
      server.once('error', () => resolve(null));
      server.listen(port, '127.0.0.1', () => { server.unref(); resolve(server); });
    });
    if (started) {
      activeViewer = { port, url: `http://127.0.0.1:${port}`, owned: true, server: started };
      return activeViewer;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

const PAGE_CSS = `${BRAND_CSS}
  header { background:#fff; border-bottom:1px solid var(--line); position:sticky; top:0; z-index:5; }
  header .in { max-width:1180px; margin:0 auto; padding:.7rem 1.2rem; display:flex; align-items:center; justify-content:space-between; gap:1rem; }
  .brand { font-weight:700; } .brand small { color:var(--muted); font-weight:400; }
  main { max-width:1180px; margin:0 auto; padding:1.2rem; }
  .card { background:#fff; border:1px solid var(--line); border-radius:12px; padding:1rem 1.1rem; }
  .muted { color:var(--muted); } .small { font-size:.85rem; }
  .pill { display:inline-block; font-size:.75rem; font-weight:600; padding:.12rem .55rem; border-radius:999px; border:1px solid var(--line); background:#fff; }
  .pill.running { color:var(--blue-dark); border-color:#bfdbfe; background:#eff6ff; }
  .pill.awaiting_report { color:var(--amber); border-color:#fde68a; background:#fffbeb; }
  .pill.concluded { color:var(--green); border-color:#bbf7d0; background:var(--green-bg); }
  .pill.stopped { color:var(--muted); }
  .btn { display:inline-block; border-radius:8px; padding:.45rem .8rem; font-weight:600; font-size:.88rem; border:1px solid var(--line); background:#fff; color:#374151; cursor:pointer; text-decoration:none; }
  .btn:hover { background:var(--bg); } .btn.primary { background:var(--blue); color:#fff; border-color:var(--blue); } .btn.primary:hover { background:var(--blue-dark); }
  .btn:disabled { opacity:.5; cursor:not-allowed; }
`;

function listPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Consensus Room · Agent sessions</title><style>${PAGE_CSS}
  .row { display:grid; grid-template-columns: 1fr auto; gap:.4rem 1rem; align-items:center; padding:.8rem 0; border-top:1px solid var(--line); }
  .row:first-child { border-top:0; } .row a.t { font-weight:600; color:var(--ink); text-decoration:none; } .row a.t:hover { color:var(--blue); }
</style></head><body>
<header><div class="in"><div class="brand">Consensus Room <small>· Agent sessions</small></div><a class="btn" href="https://consensus.cusp42.com" target="_blank" rel="noopener">consensus.cusp42.com</a></div></header>
<main><div class="card"><div id="list" class="muted">Loading…</div></div>
<p class="muted small">Debates started by AI agents through the Consensus Room MCP server appear here live. Ask your agent: <i>“Use Consensus Room to debate …”</i></p></main>
<script>
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function load() {
  const { rooms } = await (await fetch('/api/rooms')).json();
  document.getElementById('list').innerHTML = rooms.length ? rooms.map(r => \`<div class="row"><div><a class="t" href="/room/\${r.room_id}">\${esc(r.topic)}</a>
    <div class="muted small">\${esc(r.participants.map(p => p.name).join(' · '))} — round \${r.round}/\${r.max_rounds} · by \${esc(r.started_by)} · \${new Date(r.created_at).toLocaleString()}</div></div>
    <span class="pill \${r.status}">\${r.status.replace('_', ' ')}</span></div>\`).join('') : 'No agent sessions yet.';
}
load(); setInterval(load, 3000);
</script></body></html>`;
}

function roomPage(room) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(room.topic)} · Consensus Room</title><style>${PAGE_CSS}
  .grid { display:grid; grid-template-columns: 360px 1fr; gap:1rem; align-items:start; }
  @media (max-width: 900px) { .grid { grid-template-columns: 1fr; } }
  .q { font-size:.98rem; margin:.2rem 0 .5rem; max-height:10.5em; overflow:auto; }
  .table { position:relative; width:300px; height:300px; margin:.4rem auto; }
  .center { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); width:120px; height:120px; border-radius:50%; background:#eff6ff; border:2px solid #bfdbfe; display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; font-size:.8rem; color:var(--blue-dark); font-weight:600; transition:all .4s; }
  .center.done { background:var(--green-bg); border-color:#86efac; color:var(--green); }
  .center b { font-size:1.35rem; }
  .seat { position:absolute; width:86px; margin-left:-43px; margin-top:-34px; text-align:center; font-size:.74rem; line-height:1.15; }
  .seat .av { width:44px; height:44px; margin:0 auto 3px; border-radius:50%; background:#fff; border:2px solid var(--line); display:flex; align-items:center; justify-content:center; font-size:1.25rem; position:relative; }
  .seat.answered .av { border-color:var(--blue); }
  .seat.typing .av { animation: pulse 1.2s infinite; }
  .seat.off { opacity:.4; }
  .seat .vote { position:absolute; right:-6px; top:-6px; font-size:.62rem; font-weight:700; border-radius:999px; padding:.05rem .3rem; color:#fff; }
  .vote.YES { background:var(--green); } .vote.NO { background:var(--red); }
  @keyframes pulse { 0%,100% { box-shadow:0 0 0 0 rgba(37,99,235,.35);} 50% { box-shadow:0 0 0 7px rgba(37,99,235,0);} }
  .round { margin-bottom:.9rem; } .round > summary { cursor:pointer; font-weight:700; padding:.3rem 0; list-style:none; }
  .round > summary::-webkit-details-marker { display:none; }
  .msg { border:1px solid var(--line); border-radius:10px; padding:.7rem .85rem; margin:.5rem 0; background:#fff; }
  .msg .who { display:flex; align-items:center; gap:.45rem; font-weight:600; margin-bottom:.2rem; }
  .msg .who .tag { margin-left:auto; }
  .msg.host { background:#fffbeb; border-color:#fde68a; }
  .msg .body { font-size:.93rem; } .msg .body.clamp { max-height:13.5em; overflow:hidden; -webkit-mask-image:linear-gradient(#000 70%, transparent); mask-image:linear-gradient(#000 70%, transparent); }
  .more { font-size:.8rem; color:var(--blue); cursor:pointer; background:none; border:0; padding:0; }
  .report { border:2px solid #86efac; background:linear-gradient(#f0fdf4, #fff 140px); }
  textarea, select { width:100%; font:inherit; border:1px solid var(--line); border-radius:8px; padding:.5rem; }
  .row { display:flex; gap:.5rem; flex-wrap:wrap; align-items:center; }
  .log div { font-size:.78rem; color:var(--muted); padding:.12rem 0; border-top:1px dashed var(--line); }
  .toast { position:fixed; bottom:1rem; right:1rem; background:var(--ink); color:#fff; padding:.5rem .9rem; border-radius:8px; font-size:.85rem; opacity:0; transition:opacity .3s; }
  .toast.show { opacity:1; }
</style></head><body>
<header><div class="in"><div class="brand">Consensus Room <small>· Agent Mode · live</small></div>
<div class="row"><a class="btn" href="/">All sessions</a><span id="status" class="pill">…</span></div></div></header>
<main><div class="grid">
  <div style="display:flex; flex-direction:column; gap:1rem;">
    <div class="card"><div class="muted small">Question</div><div class="q" id="question"></div><div class="muted small" id="goal"></div>
      <div class="table" id="table"></div><div class="muted small" style="text-align:center" id="tableNote"></div></div>
    <div class="card" id="hostCard"><b>Host controls</b>
      <p class="muted small" style="margin:.2rem 0 .5rem">You are the host. Your message reaches every participant in the next round.</p>
      <textarea id="hostMsg" rows="3" placeholder="Steer the debate, add a fact, or argue a point…"></textarea>
      <div class="row" style="margin-top:.5rem">
        <select id="hostMode" style="width:auto"><option value="facilitate">🎯 as facilitator</option><option value="discuss">💬 as participant</option></select>
        <button class="btn primary" id="sendHost">Send</button>
      </div>
      <div class="row" style="margin-top:.6rem"><button class="btn" id="wrapUp">Wrap up</button><button class="btn" id="stop">End meeting</button></div>
      <p class="muted small" id="hostNote" style="margin:.4rem 0 0"></p>
    </div>
    <div class="card"><b>Share</b><div class="row" style="margin-top:.5rem">
      <button class="btn" id="copyLink">Copy link</button>
      <a class="btn" id="dlTranscript" href="/room/${room.id}/transcript.md">Transcript .md</a>
      <a class="btn" id="dlReport" href="/room/${room.id}/report.md">Report .md</a>
      <a class="btn" id="openReport" href="/room/${room.id}/report.html" target="_blank" rel="noopener">Report page (print → PDF)</a>
      <button class="btn" id="copyReport">Copy report</button></div></div>
    <div class="card log"><b class="small">Activity</b><div id="log"></div></div>
  </div>
  <div style="display:flex; flex-direction:column; gap:1rem;">
    <div class="card report" id="reportCard" hidden><div class="prose" id="report"></div></div>
    <div class="card"><div id="rounds" class="muted">Waiting for the first answers…</div></div>
  </div>
</div></main>
<div class="toast" id="toast"></div>
<script>
const ROOM_ID = ${JSON.stringify(room.id)};
${mdToHtml.toString()}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const $ = id => document.getElementById(id);
const expanded = new Set();
let state = null;
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('show'); setTimeout(() => el.classList.remove('show'), 1800); }
function render(r) {
  state = r;
  document.title = r.topic + ' · Consensus Room';
  $('status').className = 'pill ' + r.status; $('status').textContent = r.status === 'running' ? 'round ' + r.round + ' of ' + r.max_rounds : r.status.replace('_', ' ');
  $('question').textContent = r.question; $('goal').textContent = 'Goal: ' + r.goal;
  const cur = r.rounds[r.rounds.length - 1];
  const answered = new Set((cur?.transcripts || []).map(t => t.participantId));
  const lastVote = {};
  for (const rd of r.rounds) for (const t of rd.transcripts) if (t.vote) lastVote[t.participantId] = t.vote;
  const n = r.seats.length, R = 118;
  const yes = r.seats.filter(s => s.isActive && lastVote[s.id] === 'YES').length;
  const active = r.seats.filter(s => s.isActive).length;
  const done = r.status === 'concluded' || /Consensus reached/.test(r.end_reason || '');
  $('table').innerHTML = '<div class="center ' + (done ? 'done' : '') + '">' + (done ? '<b>✓</b>' + (r.status === 'concluded' ? 'Report ready' : 'Consensus') : '<b>' + yes + '/' + active + '</b>YES votes') + '</div>' +
    r.seats.map((s, i) => { const a = -Math.PI / 2 + i * 2 * Math.PI / n; const x = 150 + R * Math.cos(a), y = 150 + R * Math.sin(a);
      const typing = r.status === 'running' && s.isActive && !answered.has(s.id) && (s.runtime !== 'external' || s.joinedBy);
      const cls = ['seat', answered.has(s.id) ? 'answered' : '', typing ? 'typing' : '', s.isActive ? '' : 'off'].join(' ');
      const v = lastVote[s.id] ? '<span class="vote ' + lastVote[s.id] + '">' + lastVote[s.id] + '</span>' : '';
      return '<div class="' + cls + '" style="left:' + x + 'px; top:' + y + 'px" title="' + esc(s.role) + '"><div class="av">' + esc(s.avatar) + v + '</div>' + esc(s.name) + (s.runtime === 'external' ? '<br><span class="muted">' + esc(s.joinedBy || 'open seat') + '</span>' : '') + '</div>'; }).join('');
  $('tableNote').textContent = r.status === 'running' ? 'Pulsing seats are thinking · moderator: ' + r.moderator : (r.end_reason || '');
  $('rounds').innerHTML = r.rounds.slice().reverse().map(rd => {
    const host = (rd.hostGuidance || []).map(g => '<div class="msg host"><div class="who">👑 ' + esc(r.host_name) + ' <span class="muted small">' + (g.mode === 'facilitate' ? 'facilitator' : 'participant') + (g.late ? ' · after the last round' : '') + '</span></div><div class="body">' + esc(g.text) + '</div></div>').join('');
    const msgs = rd.transcripts.map(t => { const key = rd.number + ':' + t.participantId; const long = t.text.length > 900 && !expanded.has(key);
      return '<div class="msg"><div class="who"><span>' + esc(t.avatar || '') + '</span>' + esc(t.participantName) + (t.vote ? '<span class="pill tag" style="color:' + (t.vote === 'YES' ? 'var(--green)' : 'var(--red)') + '">CONSENSUS: ' + t.vote + '</span>' : '') + '</div><div class="body prose ' + (long ? 'clamp' : '') + '">' + mdToHtml(t.text) + '</div>' + (t.text.length > 900 ? '<button class="more" data-k="' + key + '">' + (long ? 'Show all' : 'Show less') + '</button>' : '') + '</div>'; }).join('');
    const waiting = rd.status === 'collecting' ? '<div class="muted small">Waiting on: ' + esc(r.seats.filter(s => s.isActive && !rd.transcripts.some(t => t.participantId === s.id)).map(s => s.name).join(', ')) + '</div>' : '';
    return '<details class="round" ' + (rd.number >= r.rounds.length - 1 ? 'open' : '') + '><summary>Round ' + rd.number + (rd.wrapUp ? ' · final wrap-up' : '') + (rd.number === 1 ? ' · independent answers' : '') + '</summary>' + host + msgs + waiting + '</details>';
  }).join('') || 'Waiting for the first answers…';
  document.querySelectorAll('.more').forEach(b => b.onclick = () => { const k = b.dataset.k; expanded.has(k) ? expanded.delete(k) : expanded.add(k); render(state); });
  if (r.final_report) { $('reportCard').hidden = false; $('report').innerHTML = mdToHtml(r.final_report); }
  const live = r.status === 'running';
  ['sendHost', 'wrapUp'].forEach(id => $(id).disabled = !live); $('stop').disabled = !(live || r.status === 'awaiting_report') || r.status === 'awaiting_report';
  $('hostNote').textContent = r.status === 'awaiting_report' ? 'Debate finished — the moderator is writing the report.' : (r.pending_host?.length ? r.pending_host.length + ' host message(s) queued for the next round.' : '') + (r.wrap_up_requested ? ' Wrap-up requested.' : '');
  ['dlReport', 'openReport', 'copyReport'].forEach(id => { const el = $(id); el.style.opacity = r.final_report ? 1 : .45; el.style.pointerEvents = r.final_report ? '' : 'none'; });
  $('log').innerHTML = r.log.slice().reverse().slice(0, 12).map(l => '<div>' + new Date(l.at).toLocaleTimeString() + ' — ' + esc(l.text) + '</div>').join('');
}
async function host(mode, message) {
  const res = await fetch('/api/rooms/' + ROOM_ID + '/host', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, message }) });
  const j = await res.json(); toast(res.ok ? 'Sent to the room' : (j.error || 'Failed'));
}
$('sendHost').onclick = () => { const m = $('hostMsg').value.trim(); if (!m) return; host($('hostMode').value, m); $('hostMsg').value = ''; };
$('wrapUp').onclick = () => host('wrap_up');
$('stop').onclick = () => host('stop');
$('copyLink').onclick = () => { navigator.clipboard.writeText(location.href); toast('Link copied (works on this computer)'); };
$('copyReport').onclick = () => { if (state?.final_report) { navigator.clipboard.writeText(state.final_report); toast('Report copied as Markdown'); } };
const es = new EventSource('/api/rooms/' + ROOM_ID + '/events');
es.onmessage = e => render(JSON.parse(e.data));
fetch('/api/rooms/' + ROOM_ID).then(r => r.json()).then(render);
</script></body></html>`;
}

