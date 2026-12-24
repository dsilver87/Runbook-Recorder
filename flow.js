// Flow diagram of a guide drawn as a self-contained SVG (sections as dashed groups, steps in order,
// decision steps as amber boxes with a jump arrow). Used by the PDF, Word file and web page.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export const FLOW_MAX_STEPS = 30;

/** steps: [{section, title, decision:{text,to}|null}] (to = 1-based step number or 0). */
export function flowSvg(steps, { accent = '#2a5bd7', ink = '#1d2433' } = {}) {
  const NX = 30, NW = 330, H = 32, HD = 46, GAP = 22, FONT = 'Helvetica, Arial, sans-serif';
  const lanes = steps.filter((s) => s.decision && s.decision.to).length;
  const W = NX + NW + 40 + lanes * 16;
  const cx = NX + NW / 2;
  const parts = [], pos = [];
  let y = 8;
  const pill = (label, yy) => parts.push(`<rect x="${cx - 36}" y="${yy}" width="72" height="24" rx="12" fill="${accent}"/><text x="${cx}" y="${yy + 16}" text-anchor="middle" font-size="12" font-weight="700" fill="#fff">${label}</text>`);
  pill('Start', y); const startBottom = y + 24; y += 24 + GAP;
  let prevBottom = startBottom, group = null;
  const groups = [];
  steps.forEach((s, i) => {
    if (s.section) { if (group) { group.end = y - GAP + 10; } y += 6; group = { label: s.section, start: y, end: 0 }; groups.push(group); y += 20; }
    const dec = !!s.decision;
    const h = dec ? HD : H;
    pos.push({ top: y, h, mid: y + h / 2 });
    parts.push(`<line x1="${cx}" y1="${prevBottom}" x2="${cx}" y2="${y - 1}" stroke="#8a93a6" stroke-width="1.4" marker-end="url(#ah)"/>`);
    const fill = dec ? '#fff7e0' : '#f6f7fb', stroke = dec ? '#e0a526' : '#c9cfdd';
    parts.push(`<rect x="${NX}" y="${y}" width="${NW}" height="${h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>`);
    const title = `${i + 1}. ${cut(s.title, 40) || 'Step'}`;
    if (dec) {
      parts.push(`<text x="${cx}" y="${y + 19}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${ink}">${esc(title)}</text>`);
      parts.push(`<text x="${cx}" y="${y + 36}" text-anchor="middle" font-size="10.5" font-style="italic" fill="#7a5a00">${esc(cut(s.decision.text, 46) || 'Decision')}${s.decision.to ? esc(` → step ${s.decision.to}`) : ''}</text>`);
    } else parts.push(`<text x="${cx}" y="${y + 20}" text-anchor="middle" font-size="12.5" fill="${ink}">${esc(title)}</text>`);
    prevBottom = y + h;
    y += h + GAP;
  });
  if (group) group.end = y - GAP + 10;
  const last = steps.length ? prevBottom : startBottom;
  parts.push(`<line x1="${cx}" y1="${last}" x2="${cx}" y2="${y - 1}" stroke="#8a93a6" stroke-width="1.4" marker-end="url(#ah)"/>`);
  pill('End', y);
  const H2 = y + 24 + 8;
  // jump arrows on the right
  let lane = 0;
  steps.forEach((s, i) => {
    if (!(s.decision && s.decision.to) || !pos[s.decision.to - 1]) return;
    const a = pos[i], b = pos[s.decision.to - 1], lx = NX + NW + 22 + lane * 16;
    lane++;
    parts.push(`<path d="M${NX + NW} ${a.mid} H${lx} V${b.mid} H${NX + NW + 1}" fill="none" stroke="#e0a526" stroke-width="1.6" stroke-dasharray="5 3" marker-end="url(#ahj)"/>`);
  });
  const groupSvg = groups.map((g) => `<rect x="${NX - 12}" y="${g.start}" width="${NW + 24}" height="${g.end - g.start}" rx="8" fill="none" stroke="#aab2c5" stroke-dasharray="4 3"/><text x="${NX - 4}" y="${g.start + 14}" font-size="11" font-weight="700" fill="#5b6478">${esc(cut(g.label, 50))}</text>`).join('');
  const defs = `<defs><marker id="ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#8a93a6"/></marker><marker id="ahj" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#e0a526"/></marker></defs>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H2}" width="${W}" height="${H2}" font-family="${FONT}">${defs}<rect width="${W}" height="${H2}" fill="#fff"/>${groupSvg}${parts.join('')}</svg>`;
  return { svg, w: W, h: H2 };
}
