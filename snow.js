// HTML exports: (1) paste-ready article body for ServiceNow Knowledge, (2) a self-contained single-file page.
// Paste mode uses class-free markup with inline styles only, because article editors strip <style> blocks and classes.
import { themeCss, themeHtml } from './gtheme.js';
const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(t) {
  let s = esc(t);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=$|[\s).,;:])/g, '$1<em>$2</em>');
  s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
  return s;
}

// Light Markdown: paragraphs, "- " / "1. " lists, line breaks inside a paragraph.
export function mdToHtml(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  let list = null, para = [];
  const endPara = () => { if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; };
  const endList = () => { if (list) out.push(`</${list}>`); list = null; };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      endPara();
      const kind = ul ? 'ul' : 'ol';
      if (list !== kind) { endList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline((ul || ol)[1])}</li>`);
    } else if (!line.trim()) { endPara(); endList(); }
    else { endList(); para.push(line.trim()); }
  }
  endPara(); endList();
  return out.join('\n');
}

function calloutHtml(c, mode) {
  const body = String(c.text).split('\n').map(inline).join('<br>');
  if (mode === 'page') return `<div class="callout ${esc(c.type)}"><strong>${esc(c.label)}</strong><div>${body}</div></div>`;
  return `<table style="width:100%;border-collapse:collapse;margin:8px 0;"><tbody><tr><td style="border-left:4px solid ${c.accent || c.color};background:${c.bg};padding:8px 12px;"><strong style="color:${c.color};">${esc(c.label)}</strong><br>${body}</td></tr></tbody></table>`;
}

/**
 * o: { title, details:[[label,value]], prerequisites, notes, includeTitle,
 *      steps:[{title,text,url,image:{src,w,h}|null, callout:{type,label,color,bg,text}|null}] }
 */
function render(o, mode) {
  const out = [];
  // article editors strip <style>, so a heading colour has to be written on each heading
  const tcAdd = (label, cls) => (o._tc ? o._tc.add(label, cls) : ''); // contents-list entry plus the id it links to
  const th = mode === 'paste' && o.theme ? o.theme : null;
  const hc = th && th.headingColor ? ` style="color:${th.headingColor};"` : '';
  // article editors keep inline styles, so the accent line under headings and the details table are written inline too
  const acc = th && th.accent ? th.accent : '';
  const h2s = th && (th.headingColor || acc) ? ` style="${th.headingColor ? `color:${th.headingColor};` : ''}${acc ? `border-bottom:2px solid ${acc};padding-bottom:4px;` : ''}"` : '';
  const infoHtml = (list) => (th && th.details === 'table'
    ? `<table style="width:100%;border-collapse:collapse;margin:8px 0;"><tbody>${list.map(([k, v]) => `<tr><td style="width:28%;padding:7px 10px;border-bottom:1px solid #dde1ec;background:#f6f7fb;font-weight:bold;color:#5c6577;vertical-align:top;">${esc(k)}</td><td style="padding:7px 10px;border-bottom:1px solid #dde1ec;vertical-align:top;">${esc(v)}</td></tr>`).join('')}</tbody></table>`
    : '<p>' + list.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>') + '</p>');
  if (o.includeTitle) {
    if (th && th.logo) out.push(`<p><img src="${th.logo}" alt="" style="height:48px;width:auto;border:0;"></p>`);
    out.push(`<h1${hc}>${esc(o.title)}</h1>`);
  }
  const det = (o.details || []).filter(([, v]) => v && String(v).trim());
  if (det.length) out.push(`<h2${h2s}>Document control</h2>`, mode === 'paste' ? infoHtml(det) : '<p>' + det.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>') + '</p>');
  if (o.description && o.description.trim()) out.push(`<h2${h2s}${tcAdd('Purpose', 'l0')}>Purpose</h2>`, mdToHtml(o.description));
  if (o.scope && o.scope.trim()) out.push(`<h2${h2s}${tcAdd('Scope', 'l0')}>Scope</h2>`, mdToHtml(o.scope));
  if (o.roles && o.roles.trim()) out.push(`<h2${h2s}${tcAdd('Roles and responsibilities', 'l0')}>Roles and responsibilities</h2>`, mdToHtml(o.roles));
  if (o.prerequisites && o.prerequisites.trim()) out.push(`<h2${h2s}${tcAdd('Prerequisites', 'l0')}>Prerequisites</h2>`, mdToHtml(o.prerequisites));
  out.push(mode === 'page' ? `<h2 class="rule"${tcAdd('Steps', 'l0')}>Steps</h2>` : `<h2${h2s}>Steps</h2>`);
  const hasSec = o.steps.some((s) => s.section);
  const hasDec = o.steps.some((s) => s.decision && s.decision.to);
  o.steps.forEach((s, i) => {
    const t = String(s.title || '').replace(/\s+/g, ' ').trim();
    if (s.section) out.push(`<h3${hc}${tcAdd(s.section, 'l1 b')}>${esc(s.section)}</h3>`);
    const sid = hasDec && mode === 'page' ? ` id="step${i + 1}"` : '';
    const tm = s.mins ? ` <small class="mins">(${s.mins} min)</small>` : '';
    out.push(`<h${hasSec ? 4 : 3}${hc}${tcAdd(`Step ${i + 1}${t ? ': ' + t : ''}`, 'l1')}${sid}>Step ${i + 1}${t ? ': ' + esc(t) : ''}${tm}</h${hasSec ? 4 : 3}>`);
    if (o.runMode && mode === 'page') out.push(`<p class="run"><label><input type="checkbox" data-run="${i}"> Done</label></p>`);
    if (s.text && s.text.trim()) out.push(mdToHtml(s.text));
    if (s.decision) {
      const dc = s.decision, lead = dc.text ? `${esc(dc.text)}${dc.to ? ', go to ' : '.'}` : (dc.to ? 'Go to ' : '');
      out.push(`<p class="decision"><strong>Decision:</strong> ${lead}${dc.to ? (mode === 'page' ? `<a href="#step${dc.to}">Step ${dc.to}</a>.` : `Step ${dc.to}.`) : ''}</p>`);
    }
    if (s.callout) out.push(calloutHtml(s.callout, mode));
    if (s.image) {
      const style = mode === 'page' ? '' : ' style="max-width:100%;height:auto;border:1px solid #cfd4e0;border-radius:4px;"';
      out.push(`<p><img src="${s.image.src}" alt="${esc(s.alt || `Step ${i + 1}`)}" width="${s.image.w}" height="${s.image.h}"${style}></p>`);
    }
    if (s.url) out.push(`<p><em>Page: ${esc(s.url)}</em></p>`);
  });
  if (o.notes && o.notes.trim()) out.push(mode === 'page' ? `<h2 class="rule"${tcAdd('Notes', 'l0')}>Notes</h2>` : `<h2${h2s}>Notes</h2>`, mdToHtml(o.notes));
  if (o.references && o.references.trim()) out.push(mode === 'page' ? `<h2 class="rule"${tcAdd('References', 'l0')}>References</h2>` : `<h2${h2s}>References</h2>`, mdToHtml(o.references));
  const detEnd = (o.detailsEnd || []).filter(([, v]) => v && String(v).trim());
  if (detEnd.length) out.push(`<h2${h2s}>Document control</h2>`, mode === 'paste' ? infoHtml(detEnd) : '<p>' + detEnd.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>') + '</p>');
  return out.join('\n');
}

export const buildSnowHtml = (o) => render(o, 'paste');

export function snowFile(title, fragment, previewCss = '') {
  return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${esc(title)}</title>${previewCss ? `<style>${previewCss}</style>` : ''}</head>\n<body>\n${fragment}\n</body></html>\n`;
}

const PAGE_CSS = `
body{margin:0;background:#f6f7fb;color:#1d2433;font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:920px;margin:0 auto;padding:32px 28px 64px;background:#fff;min-height:100vh}
h1{margin:0 0 10px;font-size:28px}
h2{margin:28px 0 8px;font-size:21px}h2.rule{margin-top:36px;padding-top:12px;border-top:1px solid #dde1ec}
h3{margin:26px 0 8px;padding-bottom:4px;border-bottom:1px solid #dde1ec;font-size:18px}h4{margin:18px 0 6px;font-size:15px}
p{margin:8px 0}ul,ol{padding-left:22px}
code{padding:1px 5px;background:#e9ecf4;border-radius:4px;font:13px ui-monospace,Menlo,monospace}
img{max-width:100%;height:auto;border:1px solid #cfd4e0;border-radius:4px}
.meta{padding:10px 14px;background:#f3f5fa;border-radius:8px;font-size:14px}
div.flow svg{max-width:100%;height:auto}
@media print{.runbar,.run{display:none}}
.runbar{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:12px;margin:0 -28px 12px;padding:10px 28px;background:#fff;border-bottom:1px solid #dde1ec}
.runbar .rbar{flex:1;height:8px;border-radius:4px;background:#e9ecf4;overflow:hidden}.runbar .rbar i{display:block;height:100%;width:0;background:#00875a;transition:width .2s}
.runbar button{font:inherit;padding:3px 10px;border:1px solid #cfd4e0;border-radius:6px;background:#fff;cursor:pointer}
.run label{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border:1px solid #cfd4e0;border-radius:999px;background:#f6f7fb;cursor:pointer;font-size:13px}
.run input{width:16px;height:16px}
.is-done{opacity:.55}
table.rev{border-collapse:collapse;width:100%;font-size:14px}table.rev td,table.rev th{border-bottom:1px solid #dde1ec;padding:7px 10px;text-align:left;vertical-align:top}table.rev th{background:#f6f7fb}
.mins{color:#6b7280;font-weight:400}.decision{background:#f6f7fb;border-left:4px solid #6b7280;padding:6px 12px;border-radius:4px}
.callout{margin:10px 0;padding:8px 14px;border-left:4px solid;border-radius:4px}
.callout strong{display:block;margin-bottom:2px}
.callout.info{background:#deebff;border-color:#0065ff}.callout.info strong{color:#0747a6}
.callout.note{background:#eae6ff;border-color:#6554c0}.callout.note strong{color:#403294}
.callout.success{background:#e3fcef;border-color:#00875a}.callout.success strong{color:#006644}
.callout.warning{background:#fffae6;border-color:#ff991f}.callout.warning strong{color:#974f0c}
.callout.error{background:#ffebe6;border-color:#de350b}.callout.error strong{color:#bf2600}
@media print{body{background:#fff}main{padding:0;max-width:none}h3{break-after:avoid}img{break-inside:avoid}}
`;

// One self-contained page (CSS and screenshots embedded) to open in any browser or share as a file.
export function buildPageHtml(o) {
  const dm = o.theme && o.theme.details;
  const tc = o.theme && o.theme.toc && o.steps.length ? { items: [], n: 0, only: o.theme.tocScope === 'steps', sec: o.steps.some((s) => s.section), add(label, cls) { if (this.only) { if (cls === 'l0') return ''; cls = cls === 'l1 b' ? 'l0 b' : (this.sec ? 'l1' : 'l0'); } else if (cls === 'l0') cls = 'l0 b'; const id = ++this.n; this.items.push(`<li class="${cls}"><a href="#toc${id}">${esc(label)}</a></li>`); return ` id="toc${id}"`; } } : null;
  const mk = (label) => (tc ? tc.add(label, 'l0') : '');
  const infoOf = (list) => {
    const det = (list || []).filter(([, v]) => v && String(v).trim());
    return !det.length ? '' : dm === 'table' ? `<h2${mk('Document control')}>Document control</h2><table class="info">${det.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>` : `<h2${mk('Document control')}>Document control</h2><p class="meta">${det.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>')}</p>`;
  };
  const revOf = (list) => {
    const rv = (list || []).filter((r) => r.some(Boolean));
    return rv.length ? `<h2${mk('Revision history')}>Revision history</h2><table class="rev"><tr><th>Version</th><th>Date</th><th>Author</th><th>Change</th></tr>${rv.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>` : '';
  };
  const meta = infoOf(o.details);
  const revHtml = revOf(o.revisions);
  const flowHtml = o.flow ? `<h2${mk('Flow diagram')}>Flow diagram</h2><div class="flow">${o.flow.svg}</div>` : '';
  const body = render({ ...o, includeTitle: false, details: [], detailsEnd: [], _tc: tc }, 'page');
  const endHtml = infoOf(o.detailsEnd) + revOf(o.revisionsEnd); // after the body, so contents entries stay in page order
  const nav = tc ? `<nav class="toc"><h2>Contents</h2><ul>${tc.items.join('')}</ul></nav>` : '';
  const th = themeHtml(o.theme, o.themeCtx || { title: o.title }, esc);
  const title = th.cover ? '' : `<h1>${esc(o.title)}</h1>`;
  const runBar = o.runMode ? '<div class="runbar" id="runbar"><b id="runTxt"></b><span class="rbar"><i id="runFill"></i></span><button type="button" id="runReset">Reset</button></div>' : '';
  const runJs = o.runMode ? `<script>(function(){var K='rr-run:'+${JSON.stringify(o.title || 'guide').replace(/</g, '\\u003c')};var boxes=[].slice.call(document.querySelectorAll('input[data-run]'));var st={};try{st=JSON.parse(localStorage.getItem(K)||'{}')}catch(e){}function paint(){var n=0;boxes.forEach(function(b){var on=!!st[b.dataset.run];b.checked=on;if(on)n++;var h=b.closest('p').nextElementSibling;var el=b.closest('p').previousElementSibling;if(el)el.classList.toggle('is-done',on)});document.getElementById('runTxt').textContent=n+' of '+boxes.length+' done';document.getElementById('runFill').style.width=(boxes.length?100*n/boxes.length:0)+'%'}function save(){try{localStorage.setItem(K,JSON.stringify(st))}catch(e){}}boxes.forEach(function(b){b.addEventListener('change',function(){st[b.dataset.run]=b.checked;save();paint()})});document.getElementById('runReset').addEventListener('click',function(){st={};save();paint()});paint()})();</script>` : '';
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title><style>${PAGE_CSS}${themeCss(o.theme)}</style></head>\n<body><main>\n${th.head}${th.cover}${title}\n${runBar}${nav}${meta}${revHtml}${flowHtml}\n${body}${endHtml}\n</main>${runJs}</body></html>\n`;
}

// Interactive walkthrough: one self-contained page that shows one step at a time (Next / Back, arrow keys,
// a step list) and turns decision steps into branch buttons. No server, no tracking.
export function buildWalkthroughHtml(o) {
  const accent = (o.theme && o.theme.accent) || '#2a5bd7';
  const steps = o.steps || [];
  const n = steps.length;
  const det = (o.details || []).filter(([, v]) => v && String(v).trim());
  const intro = [`<h1>${esc(o.title)}</h1>`];
  if (det.length) intro.push('<p class="meta">' + det.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>') + '</p>');
  if (o.description && o.description.trim()) intro.push(mdToHtml(o.description));
  if (o.scope && o.scope.trim()) intro.push('<h2>Scope</h2>', mdToHtml(o.scope));
  if (o.roles && o.roles.trim()) intro.push('<h2>Roles and responsibilities</h2>', mdToHtml(o.roles));
  if (o.prerequisites && o.prerequisites.trim()) intro.push('<h2>Before you start</h2>', mdToHtml(o.prerequisites));
  intro.push(`<p><button class="go" data-next>Start</button></p>`);
  const slides = [`<section class="slide" data-i="0">${intro.join('\n')}</section>`];
  steps.forEach((s, i) => {
    const t = String(s.title || '').replace(/\s+/g, ' ').trim();
    const b = [];
    if (s.section) b.push(`<p class="sec">${esc(s.section)}</p>`);
    b.push(`<h2>Step ${i + 1}${t ? ': ' + esc(t) : ''}${s.mins ? ` <small class="mins">(${s.mins} min)</small>` : ''}</h2>`);
    if (s.text && s.text.trim()) b.push(mdToHtml(s.text));
    if (s.callout) b.push(calloutHtml(s.callout, 'page'));
    if (s.image) b.push(`<p><img src="${s.image.src}" alt="${esc(s.alt || `Step ${i + 1}`)}" width="${s.image.w}" height="${s.image.h}"></p>`);
    if (s.url) b.push(`<p><em>Page: ${esc(s.url)}</em></p>`);
    if (s.decision && s.decision.to) b.push(`<div class="branch"><p><strong>${esc(s.decision.text || 'Decision')}</strong></p><button class="alt" data-go="${s.decision.to}">Yes, go to Step ${s.decision.to}</button><button class="alt" data-next>No, continue</button></div>`);
    else if (s.decision) b.push(`<p class="decision"><strong>Decision:</strong> ${esc(s.decision.text)}</p>`);
    slides.push(`<section class="slide" data-i="${i + 1}" hidden>${b.join('\n')}</section>`);
  });
  const end = [`<h2>All done</h2>`];
  const detEnd = (o.detailsEnd || []).filter(([, v]) => v && String(v).trim());
  if (detEnd.length) end.push('<p class="meta">' + detEnd.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>') + '</p>');
  if (o.notes && o.notes.trim()) end.push(mdToHtml(o.notes));
  if (o.references && o.references.trim()) end.push('<h2>References</h2>', mdToHtml(o.references));
  end.push('<p><button class="alt" data-go="0">Back to the start</button></p>');
  slides.push(`<section class="slide" data-i="${n + 1}" hidden>${end.join('\n')}</section>`);
  const css = `${PAGE_CSS}
main{max-width:860px}
.slide[hidden]{display:none}
.top{position:sticky;top:0;background:#fff;z-index:5;margin:0 -28px 14px;padding:10px 28px;border-bottom:1px solid #dde1ec;display:flex;gap:12px;align-items:center}
.top .pbar{flex:1;height:8px;border-radius:4px;background:#e9ecf4;overflow:hidden}.top .pbar i{display:block;height:100%;width:0;background:${accent};transition:width .2s}
.top select{max-width:240px;font:inherit}
.nav{display:flex;gap:10px;margin-top:24px;padding-top:14px;border-top:1px solid #dde1ec}.nav .sp{flex:1}
button{font:inherit;cursor:pointer;border-radius:8px;padding:8px 16px;border:1px solid #cfd4e0;background:#fff}
button.go,.nav button.next{background:${accent};border-color:${accent};color:#fff}
button.alt{margin:4px 8px 4px 0}
button:disabled{opacity:.4;cursor:default}
.sec{margin:0;color:#5b6478;font-weight:700;text-transform:uppercase;font-size:12px;letter-spacing:.04em}
.branch{padding:10px 14px;background:#fff7e0;border-left:4px solid #e0a526;border-radius:4px}
@media print{.slide[hidden]{display:block}.top,.nav{display:none}}`;
  const js = `(function(){var S=[].slice.call(document.querySelectorAll('.slide')),N=S.length-1,cur=0,hist=[];var sel=document.getElementById('jump'),fill=document.getElementById('fill'),back=document.getElementById('back'),next=document.getElementById('next');
function show(i,push){if(i<0||i>N)return;if(push&&i!==cur)hist.push(cur);cur=i;S.forEach(function(s,k){s.hidden=k!==i});sel.value=String(i);fill.style.width=(100*i/N)+'%';back.disabled=!hist.length&&i===0;next.disabled=i===N||i===0;next.textContent=i===N-1?'Finish':'Next';window.scrollTo(0,0);try{history.replaceState(null,'','#s'+i)}catch(e){}}
function prev(){if(hist.length)show(hist.pop(),false);else show(Math.max(0,cur-1),false)}
S.forEach(function(s,k){var o=document.createElement('option');o.value=String(k);var h=s.querySelector('h2,h1');o.textContent=k===0?'Start':k===N?'Done':(h?h.textContent.replace(/\\s*\\(\\d+ min\\)\\s*$/,''):'Step '+k);sel.appendChild(o)});
document.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-next'))show(Math.min(N,cur+1),true);else if(b.hasAttribute('data-go'))show(Number(b.getAttribute('data-go')),true)});
next.addEventListener('click',function(){show(Math.min(N,cur+1),true)});back.addEventListener('click',prev);sel.addEventListener('change',function(){show(Number(sel.value),true)});
document.addEventListener('keydown',function(e){if(/INPUT|SELECT|TEXTAREA/.test((e.target.tagName||'')))return;if(e.key==='ArrowRight')show(Math.min(N,cur+1),true);else if(e.key==='ArrowLeft')prev()});
var m=/^#s(\\d+)$/.exec(location.hash);show(m&&Number(m[1])<=N?Number(m[1]):0,false)})();`;
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title><style>${css}${themeCss(o.theme)}</style></head>\n<body><main>\n<div class="top"><select id="jump" aria-label="Jump to a step"></select><span class="pbar"><i id="fill"></i></span></div>\n${slides.join('\n')}\n<div class="nav"><button id="back" type="button">Back</button><span class="sp"></span><button id="next" type="button" class="next">Next</button></div>\n</main><script>${js}</script></body></html>\n`;
}
