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
  const toc = mode === 'page' && o.theme && o.theme.toc && o.steps.length;
  const hc = mode === 'paste' && o.theme && o.theme.headingColor ? ` style="color:${o.theme.headingColor};"` : '';
  if (o.includeTitle) out.push(`<h1${hc}>${esc(o.title)}</h1>`);
  if (toc) {
    let k = 0;
    const items = [];
    o.steps.forEach((s, i) => {
      const t = String(s.title || '').replace(/\s+/g, ' ').trim();
      if (s.section) items.push(`<li class="l0"><a href="#toc${++k}">${esc(s.section)}</a></li>`);
      items.push(`<li class="${s.section ? 'l1' : 'l0'}"><a href="#toc${++k}">Step ${i + 1}${t ? ': ' + esc(t) : ''}</a></li>`);
    });
    out.push(`<nav class="toc"><h2>Contents</h2><ul>${items.join('')}</ul></nav>`);
  }
  let tk = 0;
  const tid = () => (toc ? ` id="toc${++tk}"` : '');
  const det = (o.details || []).filter(([, v]) => v && String(v).trim());
  if (det.length) out.push(`<h2${hc}>Document information</h2>`, '<p>' + det.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>') + '</p>');
  if (o.description && o.description.trim()) out.push(`<h2${hc}>Description</h2>`, mdToHtml(o.description));
  if (o.prerequisites && o.prerequisites.trim()) out.push(`<h2${hc}>Prerequisites</h2>`, mdToHtml(o.prerequisites));
  out.push(mode === 'page' ? '<h2 class="rule">Steps</h2>' : `<h2${hc}>Steps</h2>`);
  const hasSec = o.steps.some((s) => s.section);
  const hasDec = o.steps.some((s) => s.decision && s.decision.to);
  o.steps.forEach((s, i) => {
    const t = String(s.title || '').replace(/\s+/g, ' ').trim();
    if (s.section) out.push(`<h3${hc}${tid()}>${esc(s.section)}</h3>`);
    const sid = hasDec && mode === 'page' ? ` id="step${i + 1}"` : '';
    const tm = s.mins ? ` <small class="mins">(${s.mins} min)</small>` : '';
    out.push(`<h${hasSec ? 4 : 3}${hc}${tid()}${sid}>Step ${i + 1}${t ? ': ' + esc(t) : ''}${tm}</h${hasSec ? 4 : 3}>`);
    if (s.text && s.text.trim()) out.push(mdToHtml(s.text));
    if (s.decision) {
      const dc = s.decision, lead = dc.text ? `${esc(dc.text)}${dc.to ? ', go to ' : '.'}` : (dc.to ? 'Go to ' : '');
      out.push(`<p class="decision"><strong>Decision:</strong> ${lead}${dc.to ? (mode === 'page' ? `<a href="#step${dc.to}">Step ${dc.to}</a>.` : `Step ${dc.to}.`) : ''}</p>`);
    }
    if (s.callout) out.push(calloutHtml(s.callout, mode));
    if (s.image) {
      const style = mode === 'page' ? '' : ' style="max-width:100%;height:auto;border:1px solid #ccc;"';
      out.push(`<p><img src="${s.image.src}" alt="Step ${i + 1}" width="${s.image.w}" height="${s.image.h}"${style}></p>`);
    }
    if (s.url) out.push(`<p><em>Page: ${esc(s.url)}</em></p>`);
  });
  if (o.notes && o.notes.trim()) out.push(mode === 'page' ? '<h2 class="rule">Notes</h2>' : `<h2${hc}>Notes</h2>`, mdToHtml(o.notes));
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
  const det = (o.details || []).filter(([, v]) => v && String(v).trim());
  const dm = o.theme && o.theme.details;
  const meta = !det.length || dm === 'hidden' ? '' : dm === 'table' ? `<h2>Document information</h2><table class="info">${det.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>` : `<h2>Document information</h2><p class="meta">${det.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>')}</p>`;
  const rv = (o.revisions || []).filter((r) => r.some(Boolean));
  const revHtml = rv.length && dm !== 'hidden' ? `<h2>Revision history</h2><table class="rev"><tr><th>Version</th><th>Date</th><th>Author</th><th>Change</th></tr>${rv.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>` : '';
  const flowHtml = o.flow ? `<h2>Flow diagram</h2><div class="flow">${o.flow.svg}</div>` : '';
  const body = render({ ...o, includeTitle: false, details: [] }, 'page');
  const th = themeHtml(o.theme, o.themeCtx || { title: o.title }, esc);
  const title = th.cover ? '' : `<h1>${esc(o.title)}</h1>`;
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title><style>${PAGE_CSS}${themeCss(o.theme)}</style></head>\n<body><main>\n${th.head}${th.cover}${title}\n${meta}${revHtml}${flowHtml}\n${body}\n</main></body></html>\n`;
}
