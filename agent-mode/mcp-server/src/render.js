// HTML rendering for Agent Mode: a tiny, dependency-free, XSS-safe Markdown
// renderer (shared verbatim with the live viewer's browser script via
// toString()), and the standalone shareable report document.

// Everything is escaped first; only the markup this function itself emits is
// HTML. Supports #/##/### headings, - / * / 1. lists, > quotes, **bold**,
// *italic*, `code`, ``` fences, --- rules, and http(s) links.
export function mdToHtml(markdown) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  const lines = String(markdown || '').replace(/\r/g, '').split('\n');
  const out = [];
  let list = null;
  let para = [];
  let fence = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of lines) {
    if (fence !== null) {
      if (/^```/.test(raw)) { out.push(`<pre><code>${esc(fence.join('\n'))}</code></pre>`); fence = null; } else fence.push(raw);
      continue;
    }
    const line = raw.trimEnd();
    if (/^```/.test(line)) { flushPara(); closeList(); fence = []; continue; }
    if (!line.trim()) { flushPara(); closeList(); continue; }
    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      flushPara(); closeList();
      const level = Math.min(m[1].length + 1, 4);
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
    } else if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushPara(); closeList(); out.push('<hr>');
    } else if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
      flushPara();
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara();
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      flushPara(); closeList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`);
    } else {
      closeList(); para.push(line.trim());
    }
  }
  if (fence !== null) out.push(`<pre><code>${esc(fence.join('\n'))}</code></pre>`);
  flushPara(); closeList();
  return out.join('\n');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export const BRAND_CSS = `
  :root { --blue:#2563eb; --blue-dark:#1d4ed8; --ink:#111827; --muted:#6b7280; --line:#e5e7eb; --bg:#f8fafc; --green:#16a34a; --green-bg:#f0fdf4; --red:#dc2626; --amber:#d97706; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; margin:0; color:var(--ink); background:var(--bg); line-height:1.6; }
  a { color: var(--blue); }
  .prose h2 { font-size:1.45rem; margin:1.4rem 0 .6rem; }
  .prose h3 { font-size:1.12rem; margin:1.3rem 0 .4rem; color:var(--blue-dark); border-bottom:1px solid var(--line); padding-bottom:.25rem; }
  .prose h4 { font-size:1rem; margin:1rem 0 .3rem; }
  .prose p { margin:.45rem 0; }
  .prose ul, .prose ol { margin:.35rem 0 .6rem 1.2rem; padding:0; }
  .prose li { margin:.15rem 0; }
  .prose blockquote { margin:.6rem 0; padding:.5rem .9rem; border-left:3px solid var(--blue); background:#eff6ff; border-radius:0 8px 8px 0; color:#1e3a8a; }
  .prose code { background:#f1f5f9; padding:.05rem .3rem; border-radius:4px; font-size:.9em; }
  .prose pre { background:#0f172a; color:#e2e8f0; padding:.8rem; border-radius:8px; overflow:auto; }
  .prose hr { border:0; border-top:1px solid var(--line); margin:1.4rem 0; }
`;

/** Standalone, shareable report page (no external assets, prints cleanly). */
export function reportDocument(room) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Consensus Report — ${escapeHtml(room.topic)}</title>
<style>${BRAND_CSS}
  body { background:#fff; }
  .page { max-width: 860px; margin: 0 auto; padding: 2.2rem 1.4rem 3rem; }
  .bar { display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid var(--blue); padding-bottom:.6rem; margin-bottom:1.2rem; font-size:.9rem; color:var(--muted); }
  .bar b { color:var(--ink); }
  @media print { .page { padding: 0; } a { color: inherit; } body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head>
<body><div class="page">
  <div class="bar"><span><b>Consensus Room</b> · Agent Mode</span><span>${escapeHtml(new Date(room.concludedAt || room.updatedAt).toLocaleDateString())}</span></div>
  <article class="prose">${mdToHtml(room.finalReport || '')}</article>
</div></body></html>`;
}
