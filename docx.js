// Word (.docx) export. Writes the OOXML by hand (no libraries) so it works offline in the extension.
// Real headings, real lists and embedded PNG screenshots, so Confluence's "Import Word document" and Loop/SharePoint keep them.
import { makeZip } from './zip.js';
import { LOGO_SIZES, coverLines, FONTS, SIZES, DEFAULT_THEME, cleanTheme, expandTokens, wmHex } from './gtheme.js';

const enc = new TextEncoder();
const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const EMU = 9525;                 // per pixel at 96 dpi
const MAX_W = 6120000;            // text width on A4 with 2 cm margins
const MAX_H = 8600000;            // keep tall screenshots inside one page
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

export function buildDocx(o) {
  const th = o.theme ? cleanTheme(o.theme) : DEFAULT_THEME;
  const FONT = FONTS[th.font], K = SIZES[th.headingSize];
  const SECC = th.accent2 ? th.accent2.slice(1).toUpperCase() : '5C6577';
  const HEADC = th.headingColor ? th.headingColor.slice(1).toUpperCase() : '1D2433';
  const ACCC = th.accent ? th.accent.slice(1).toUpperCase() : '';
  const ctx = o.themeCtx || { title: o.title };
  const logoOk = !!(o.logo && th.logo);
  const rels = [];      // { id, type, target, external }
  const media = [];     // { name, data }
  let relN = 3;         // rId1 styles, rId2 numbering
  const nums = [];      // extra decimal list instances
  let imgN = 0;

  const rPr = (f) => {
    const x = [];
    if (f.font) x.push(`<w:rFonts w:ascii="${f.font}" w:hAnsi="${f.font}" w:cs="${f.font}"/>`);
    if (f.bold) x.push('<w:b/>');
    if (f.italic) x.push('<w:i/>');
    if (f.strike) x.push('<w:strike/>');
    if (f.color) x.push(`<w:color w:val="${f.color}"/>`);
    if (f.size) x.push(`<w:sz w:val="${f.size}"/>`);
    if (f.link) x.push('<w:rStyle w:val="Hyperlink"/>');
    return x.length ? `<w:rPr>${x.join('')}</w:rPr>` : '';
  };
  const run = (t, f = {}) => `<w:r>${rPr(f)}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;

  // inline Markdown -> runs (bold, italic, code, links)
  const inline = (text, base = {}) => {
    const out = [];
    const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\(https?:[^)\s]+\))|((?:^|(?<=[\s(]))\*[^*\s][^*]*\*(?=$|[\s).,;:]))|(~~[^~]+~~)/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(run(text.slice(last, m.index), base));
      const tok = m[0];
      if (m[1]) out.push(run(tok.slice(1, -1), { ...base, font: 'Consolas' }));
      else if (m[2]) out.push(run(tok.slice(2, -2), { ...base, bold: true }));
      else if (m[3]) {
        const mm = /^\[([^\]]+)\]\((https?:[^)\s]+)\)$/.exec(tok);
        const id = `rId${relN++}`;
        rels.push({ id, type: 'hyperlink', target: mm[2], external: true });
        out.push(`<w:hyperlink r:id="${id}">${run(mm[1], { ...base, link: true })}</w:hyperlink>`);
      } else if (m[5]) out.push(run(tok.slice(2, -2), { ...base, strike: true }));
      else out.push(run(tok.slice(1, -1), { ...base, italic: true }));
      last = m.index + tok.length;
    }
    if (last < text.length) out.push(run(text.slice(last), base));
    return out.join('');
  };

  const para = (inner, { style, keepNext, spacing, ind } = {}) => {
    const p = [];
    if (style) p.push(`<w:pStyle w:val="${style}"/>`);
    if (keepNext) p.push('<w:keepNext/>');
    if (spacing) p.push(`<w:spacing ${spacing}/>`);
    if (ind) p.push(`<w:ind ${ind}/>`);
    return `<w:p>${p.length ? `<w:pPr>${p.join('')}</w:pPr>` : ''}${inner}</w:p>`;
  };
  const listPara = (inner, numId) => `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${inner}</w:p>`;

  // Light Markdown blocks -> paragraphs and real lists
  const md = (src, base = {}) => {
    const out = [];
    let para_ = [], list = null;
    const endPara = () => { if (para_.length) out.push(para(para_.map((l) => inline(l, base)).join('<w:r><w:br/></w:r>'))); para_ = []; };
    const endList = () => { list = null; };
    for (const raw of String(src || '').replace(/\r/g, '').split('\n')) {
      const line = raw.trimEnd();
      const ul = /^\s*[-*•]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (ul || ol) {
        endPara();
        const kind = ul ? 'ul' : 'ol';
        if (!list || list.kind !== kind) {
          let numId = 1;
          if (kind === 'ol') { numId = 100 + nums.length; nums.push(numId); }
          list = { kind, numId };
        }
        out.push(listPara(inline((ul || ol)[1], base), list.numId));
      } else if (!line.trim()) { endPara(); endList(); }
      else { endList(); para_.push(line.trim()); }
    }
    endPara();
    return out.join('');
  };

  const drawing = (rid, w, h, id, name, alt) => `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${id}" name="${name}" descr="${esc(alt)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}" descr="${esc(alt)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const logoSize = (maxW, maxH) => { const k = Math.min(maxW / o.logo.w, maxH / o.logo.h); return [Math.round(o.logo.w * k * EMU), Math.round(o.logo.h * k * EMU)]; };
  const image = (im, alt) => {
    imgN++;
    const name = `image${imgN}.${im.ext === 'jpg' ? 'jpg' : 'png'}`;
    media.push({ name: `word/media/${name}`, data: im.bytes });
    const id = `rId${relN++}`;
    rels.push({ id, type: 'image', target: `media/${name}` });
    let w = im.w * EMU, h = im.h * EMU;
    const k = Math.min(1, MAX_W / w, MAX_H / h);
    w = Math.round(w * k); h = Math.round(h * k);
    return `<w:p><w:pPr><w:spacing w:before="60" w:after="160"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${imgN}" name="Picture ${imgN}" descr="${esc(alt)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${imgN}" name="${name}" descr="${esc(alt)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  };

  // Callout: a one-cell shaded table with a thick coloured left edge
  const callout = (c) => {
    const col = c.color.replace('#', ''), bg = c.bg.replace('#', '');
    const lines = String(c.text).split('\n').filter((l) => l.trim());
    const body = para(run(c.label, { bold: true, color: col }), { spacing: 'w:before="40" w:after="20"' })
      + lines.map((l) => para(inline(l), { spacing: 'w:before="0" w:after="40"' })).join('');
    return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:left w:val="single" w:sz="32" w:space="0" w:color="${col}"/></w:tblBorders><w:tblCellMar><w:left w:w="160" w:type="dxa"/><w:right w:w="160" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="9638"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="pct"/><w:shd w:val="clear" w:color="auto" w:fill="${bg}"/></w:tcPr>${body}</w:tc></w:tr></w:tbl>${para('', { spacing: 'w:before="0" w:after="80"' })}`;
  };

  // ---- body ----
  const b = [];
  const infoTbl = (det) => {
    const cell = (w, inner, fill) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr><w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>${inner}</w:p></w:tc>`;
    const L1 = 2300, L2 = (th.pageSize === 'letter' ? 9972 : 9638) - 2300;
    b.push(`<w:tbl><w:tblPr><w:tblW w:w="${L1 + L2}" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="DDE1EC"/><w:left w:val="single" w:sz="4" w:space="0" w:color="DDE1EC"/><w:right w:val="single" w:sz="4" w:space="0" w:color="DDE1EC"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="DDE1EC"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="DDE1EC"/></w:tblBorders><w:tblCellMar><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${L1}"/><w:gridCol w:w="${L2}"/></w:tblGrid>${det.map(([k, v]) => `<w:tr>${cell(L1, run(k, { bold: true, color: SECC }), 'F6F7FB')}${cell(L2, run(v))}</w:tr>`).join('')}</w:tbl>`);
  };
  if (th.coverOn) {
    const L = coverLines(th, ctx), jc = th.coverAlign === 'center' ? '<w:jc w:val="center"/>' : th.coverAlign === 'right' ? '<w:jc w:val="right"/>' : '';
    const P = (inner, sp) => `<w:p><w:pPr><w:spacing ${sp}/>${jc}</w:pPr>${inner}</w:p>`;
    b.push(P('', `w:before="${th.coverPos === 'top' ? 1200 : th.coverPos === 'bottom' ? 6000 : 2600}" w:after="0"`));
    if (logoOk && th.coverLogo) {
      const id = `rId${relN++}`; imgN++;
      media.push({ name: 'word/media/logo.png', data: o.logo.bytes });
      rels.push({ id, type: 'image', target: 'media/logo.png' });
      const [lw, lh] = logoSize(200, 90);
      b.push(P(drawing(id, lw, lh, imgN, 'Logo', 'Logo'), 'w:before="0" w:after="480"'));
    }
    b.push(P(run(o.title || 'Guide', { bold: true, color: HEADC, size: Math.round(72 * K), font: FONT.docx }), 'w:before="0" w:after="160"'));
    if (th.coverBar) b.push(`<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="18" w:space="1" w:color="${ACCC || HEADC}"/></w:pBdr><w:spacing w:before="0" w:after="240"/>${th.coverAlign === 'center' ? '<w:ind w:left="3600" w:right="3600"/>' : th.coverAlign === 'right' ? '<w:ind w:left="7200"/>' : '<w:ind w:right="7200"/>'}</w:pPr></w:p>`);
    if (L.sub) b.push(P(run(L.sub, { color: SECC, size: 32 }), 'w:before="0" w:after="240"'));
    for (const line of L.by) b.push(P(run(line, { color: SECC, size: 23 }), 'w:before="0" w:after="40"'));
    if (L.table) infoTbl(L.rows);
    if (L.note) b.push(P(run(L.note, { color: SECC, size: 20 }), `w:before="${th.coverPos === 'bottom' ? 1600 : 4200}" w:after="0"`));
    b.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  } else b.push(para(run(o.title || 'Guide'), { style: 'Title' }));
  let bmN = 0;
  const bm = (inner) => { const n = ++bmN; return `<w:bookmarkStart w:id="${n}" w:name="_toc${n}"/>${inner}<w:bookmarkEnd w:id="${n}"/>`; };
  // the contents list is built after the body, so it follows the headings in the order they appear
  const tocItems = [];
  const tocAt = th.toc && o.steps.length ? b.length : -1;
  const only = th.tocScope === 'steps', hasSecs0 = o.steps.some((s) => s.section);
  const tb = (label, lvl, bold, inner) => {
    if (tocAt < 0 || (only && bold && !(lvl === 1))) return inner; // steps-only: no document-section entries
    tocItems.push([label, only ? (bold ? 0 : (hasSecs0 ? 1 : 0)) : lvl, bold]); return bm(inner);
  };
  const infoBlock = (list) => {
  const det = (list || []).filter(([, v]) => v && String(v).trim());
  if (det.length && th.details === 'table') {
    b.push(para(tb('Document information', 0, true, run('Document information')), { style: 'Heading1' }));
    infoTbl(det);
    b.push(para('', { spacing: 'w:before="0" w:after="60"' }));
  } else if (det.length) {
    b.push(para(tb('Document information', 0, true, run('Document information')), { style: 'Heading1' }));
    det.forEach(([k, v]) => b.push(para(run(`${k}: `, { bold: true }) + run(v), { spacing: 'w:before="0" w:after="20"' })));
  }
  };
  infoBlock(o.details);
  const revBlock = (revs) => {
  if (revs.length) {
    b.push(para(tb('Revision history', 0, true, run('Revision history')), { style: 'Heading1' }));
    const W = [1100, 1500, 2000, (th.pageSize === 'letter' ? 9972 : 9638) - 4600];
    const rc = (w, t, head) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="F6F7FB"/>' : ''}</w:tcPr><w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>${run(t, { bold: !!head })}</w:p></w:tc>`;
    const rr = (cells, head) => `<w:tr><w:trPr><w:cantSplit/>${head ? '<w:tblHeader/>' : ''}</w:trPr>${cells.map((c, k) => rc(W[k], c, head)).join('')}</w:tr>`;
    b.push(`<w:tbl><w:tblPr><w:tblW w:w="${W.reduce((a, c) => a + c, 0)}" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="DDE1EC"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="DDE1EC"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="DDE1EC"/></w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${W.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rr(['Version', 'Date', 'Author', 'Change'], true)}${revs.map((r) => rr(r, false)).join('')}</w:tbl>`);
    b.push(para('', { spacing: 'w:before="0" w:after="60"' }));
  }
  };
  revBlock(o.revisions || []);
  if (o.flow) { b.push(para(tb('Flow diagram', 0, true, run('Flow diagram')), { style: 'Heading1' })); b.push(image(o.flow, 'Flow diagram')); }
  if (o.description && o.description.trim()) { b.push(para(tb('Purpose', 0, true, run('Purpose')), { style: 'Heading1' })); b.push(md(o.description)); }
  if (o.scope && o.scope.trim()) { b.push(para(tb('Scope', 0, true, run('Scope')), { style: 'Heading1' })); b.push(md(o.scope)); }
  if (o.roles && o.roles.trim()) { b.push(para(tb('Roles and responsibilities', 0, true, run('Roles and responsibilities')), { style: 'Heading1' })); b.push(md(o.roles)); }
  if (o.prerequisites && o.prerequisites.trim()) { b.push(para(tb('Prerequisites', 0, true, run('Prerequisites')), { style: 'Heading1' })); b.push(md(o.prerequisites)); }
  b.push(para(tb('Steps', 0, true, run('Steps')), { style: 'Heading1' }));
  const hasSec = o.steps.some((s) => s.section);
  const hasDec = o.steps.some((s) => s.decision && s.decision.to);
  o.steps.forEach((s, i) => {
    const t = String(s.title || '').replace(/\s+/g, ' ').trim();
    if (s.section) b.push(para(tb(s.section, 1, true, run(s.section)), { style: 'Heading2' }));
    let hd = run(`Step ${i + 1}${t ? ': ' + t : ''}`);
    if (s.mins) hd += run(`  (${s.mins} min)`, { color: '666666', size: 20 });
    if (hasDec) hd = `<w:bookmarkStart w:id="${1000 + i}" w:name="_step${i + 1}"/>${hd}<w:bookmarkEnd w:id="${1000 + i}"/>`;
    b.push(para(tb(`Step ${i + 1}${t ? ': ' + t : ''}`, 1, false, hd), { style: hasSec ? 'Heading3' : 'Heading2' }));
    if (s.text && s.text.trim()) {
      let x = md(s.text);
      // keep the step text on the same page as its screenshot (Word: keep with next); keepNext follows pStyle in the schema order
      if (s.image) x = x.replace(/<w:p>(?!<w:pPr>)/g, '<w:p><w:pPr><w:keepNext/></w:pPr>').replace(/<w:pPr>(<w:pStyle [^>]*\/>)?(?!<w:keepNext)/g, (m, ps) => `<w:pPr>${ps || ''}<w:keepNext/>`);
      b.push(x);
    }
    if (s.decision) {
      const dc = s.decision, lead = dc.text ? `${dc.text}${dc.to ? ', go to ' : '.'}` : (dc.to ? 'Go to ' : '');
      b.push(para(run('Decision: ', { bold: true }) + run(lead) + (dc.to ? `<w:hyperlink w:anchor="_step${dc.to}" w:history="1">${run(`Step ${dc.to}`, { color: '0563C1' })}</w:hyperlink>${run('.')}` : ''), { spacing: 'w:before="40" w:after="80"' }));
    }
    if (s.callout) b.push(callout(s.callout));
    if (s.image) b.push(image(s.image, `Step ${i + 1}`));
    if (s.url) b.push(para(run(`Page: ${s.url}`, { italic: true, color: '666666', size: 18 })));
  });
  if (o.notes && o.notes.trim()) { b.push(para(tb('Notes', 0, true, run('Notes')), { style: 'Heading1' })); b.push(md(o.notes)); }
  if (o.references && o.references.trim()) { b.push(para(tb('References', 0, true, run('References')), { style: 'Heading1' })); b.push(md(o.references)); }
  infoBlock(o.detailsEnd);
  revBlock(o.revisionsEnd || []);
  if (tocAt >= 0) {
    const toc = [para(run('Contents'), { style: 'Heading1' }), ...tocItems.map(([label, lvl, bold], k) => para(`<w:hyperlink w:anchor="_toc${k + 1}" w:history="1">${run(label, { bold })}</w:hyperlink>`, { spacing: 'w:before="0" w:after="40"', ind: lvl ? 'w:left="360"' : '' }))];
    if (th.coverOn) toc.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    b.splice(tocAt, 0, ...toc);
  }
  // header and footer parts: three slots (left, centre, right) with page-number fields
  const PGW = th.pageSize === 'letter' ? 12240 : 11906, PGH = th.pageSize === 'letter' ? 15840 : 16838, TW = PGW - 2268;
  const hasHead = !!(th.watermark || th.header.l || th.header.c || th.header.r || (logoOk && th.logoPos !== 'none'));
  const hasFoot = !(th.footerDefault && !th.footer.l && !th.footer.c && !th.footer.r) && !!(th.footer.l || th.footer.c || th.footer.r);
  const FR = '<w:rPr><w:color w:val="' + (th.accent2 ? SECC : '6B7387') + '"/><w:sz w:val="16"/></w:rPr>';
  const fld = (code) => `<w:r>${FR}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${FR}<w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r>${FR}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${FR}<w:t>1</w:t></w:r><w:r>${FR}<w:fldChar w:fldCharType="end"/></w:r>`;
  const slotRuns = (str) => expandTokens(str, ctx).split(/(\{pages?\})/).map((part) => (part === '{page}' ? fld('PAGE') : part === '{pages}' ? fld('NUMPAGES') : part ? run(part, { color: th.accent2 ? SECC : '6B7387', size: 16 }) : '')).join('');
  const slotPara = (spec, logoRun, logoPos, extra = '') => {
    const cell = { l: slotRuns(spec.l), c: slotRuns(spec.c), r: slotRuns(spec.r) };
    if (logoRun) cell[logoPos === 'left' ? 'l' : logoPos === 'right' ? 'r' : 'c'] = logoRun + cell[logoPos === 'left' ? 'l' : logoPos === 'right' ? 'r' : 'c'];
    return `<w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="${Math.round(TW / 2)}"/><w:tab w:val="right" w:pos="${TW}"/></w:tabs><w:spacing w:before="0" w:after="0"/></w:pPr>${extra}${cell.l}<w:r><w:tab/></w:r>${cell.c}<w:r><w:tab/></w:r>${cell.r}</w:p>`;
  };
  const NSP = NS;
  let headerXml = '', footerXml = '', headRels = '';
  if (hasHead) {
    let logoRun = '';
    if (logoOk && th.logoPos !== 'none') {
      media.push({ name: 'word/media/hlogo.png', data: o.logo.bytes });
      headRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/hlogo.png"/></Relationships>`;
      const [lw, lh] = logoSize(...(LOGO_SIZES[th.logoSize] || LOGO_SIZES.medium).docx);
      logoRun = drawing('rId1', lw, lh, 900, 'Logo', 'Logo');
    }
    let wm = '';
    if (th.watermark) {
      const n = th.watermark.length, wpt = Math.min(470, n * 70), hpt = Math.round(wpt / (n * 0.6));
      wm = `<w:r><w:rPr><w:noProof/></w:rPr><w:pict><v:shapetype id="_x0000_t136" coordsize="21600,21600" o:spt="136" adj="10800" path="m@7,l@8,m@5,21600l@6,21600e"><v:formulas><v:f eqn="sum #0 0 10800"/><v:f eqn="prod #0 2 1"/><v:f eqn="sum 21600 0 @1"/><v:f eqn="sum 0 0 @2"/><v:f eqn="sum 21600 0 @3"/><v:f eqn="if @0 @3 0"/><v:f eqn="if @0 21600 @1"/><v:f eqn="if @0 0 @2"/><v:f eqn="if @0 @4 21600"/><v:f eqn="mid @5 @6"/><v:f eqn="mid @8 @5"/><v:f eqn="mid @7 @8"/><v:f eqn="mid @6 @7"/><v:f eqn="sum @6 0 @5"/></v:formulas><v:path textpathok="t" o:connecttype="custom" o:connectlocs="@9,0;@10,10800;@11,21600;@12,10800" o:connectangles="270,180,90,0"/><v:textpath on="t" fitshape="t"/><v:handles><v:h position="#0,bottomRight" xrange="6629,14971"/></v:handles><o:lock v:ext="edit" text="t" shapetype="t"/></v:shapetype><v:shape id="PowerPlusWaterMarkObject1" o:spid="_x0000_s2049" type="#_x0000_t136" style="position:absolute;margin-left:0;margin-top:0;width:${wpt}pt;height:${hpt}pt;rotation:315;z-index:-251658752;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin" o:allowincell="f" fillcolor="${wmHex(th) || '#b8bfcc'}" stroked="f"><v:fill opacity=".4"/><v:textpath style="font-family:&quot;${FONT.docx}&quot;;font-size:1pt;font-weight:bold" string="${esc(th.watermark)}"/></v:shape></w:pict></w:r>`;
    }
    headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr ${NSP} xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w10="urn:schemas-microsoft-com:office:word">${slotPara(th.header, logoRun, th.logoPos, wm)}</w:hdr>`;
  }
  if (hasFoot) footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr ${NSP}>${slotPara(th.footer, '', 'center')}</w:ftr>`;
  const refs = (hasHead ? `<w:headerReference w:type="default" r:id="rIdH"/>` : '') + (hasFoot ? `<w:footerReference w:type="default" r:id="rIdF"/>` : '');
  const sect = `<w:sectPr>${refs}<w:pgSz w:w="${PGW}" w:h="${PGH}"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/>${th.coverOn ? '<w:titlePg/>' : ''}</w:sectPr>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${b.join('')}${sect}</w:body></w:document>`;

  // ---- styles ----
  const hs = (id, name, size, color, before, after) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="${after}"/><w:outlineLvl w:val="${id === 'Heading1' ? 0 : 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT.docx}" w:hAnsi="${FONT.docx}" w:cs="${FONT.docx}" w:eastAsia="${FONT.docx}"/><w:sz w:val="22"/><w:lang w:val="en-AU"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="0" w:after="160"/></w:pPr><w:rPr><w:b/>' + (th.headingColor ? '<w:color w:val="' + HEADC + '"/>' : '') + '<w:sz w:val="' + Math.round(48 * K) + '"/></w:rPr></w:style>'
    + hs('Heading1', 'heading 1', Math.round(32 * K), HEADC, 320, 100) + hs('Heading2', 'heading 2', Math.round(26 * K), HEADC, 240, 80) + hs('Heading3', 'heading 3', Math.round(23 * K), HEADC, 200, 60)
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="40"/></w:pPr></w:style>'
    + '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="' + (ACCC || '0563C1') + '"/><w:u w:val="single"/></w:rPr></w:style></w:styles>';

  // ---- numbering: id 1 = bullets, 100+ = decimal lists that each restart at 1 ----
  const lvl = (fmt, text) => `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/>${lvl('bullet', '•')}</w:abstractNum>`
    + `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/>${lvl('decimal', '%1.')}</w:abstractNum>`
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
    + nums.map((n) => `<w:num w:numId="${n}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('')
    + '</w:numbering>';

  const RT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="${RT}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${RT}/numbering" Target="numbering.xml"/>`
    + (hasHead ? `<Relationship Id="rIdH" Type="${RT}/header" Target="header1.xml"/>` : '') + (hasFoot ? `<Relationship Id="rIdF" Type="${RT}/footer" Target="footer1.xml"/>` : '')
    + rels.map((r) => `<Relationship Id="${r.id}" Type="${RT}/${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('') + '</Relationships>';
  const types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' + (hasHead ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : '') + (hasFoot ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : '') + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>';
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RT}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(o.title || 'Guide')}</dc:title><dc:creator>Runbook Recorder</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`;

  const f = (name, text) => ({ name, data: enc.encode(text) });
  const zip = makeZip([
    f('[Content_Types].xml', types), f('_rels/.rels', rootRels), f('docProps/core.xml', core),
    f('word/document.xml', document), f('word/styles.xml', styles), f('word/numbering.xml', numbering), f('word/_rels/document.xml.rels', docRels),
    ...(hasHead ? [f('word/header1.xml', headerXml)] : []), ...(headRels ? [f('word/_rels/header1.xml.rels', headRels)] : []), ...(hasFoot ? [f('word/footer1.xml', footerXml)] : []),
    ...media,
  ]);
  return new Blob([zip], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
