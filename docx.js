// Word (.docx) export. Writes the OOXML by hand (no libraries) so it works offline in the extension.
// Real headings, real lists and embedded PNG screenshots, so Confluence's "Import Word document" and Loop/SharePoint keep them.
import { makeZip } from './zip.js';

const enc = new TextEncoder();
const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const EMU = 9525;                 // per pixel at 96 dpi
const MAX_W = 6120000;            // text width on A4 with 2 cm margins
const MAX_H = 8600000;            // keep tall screenshots inside one page
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

export function buildDocx(o) {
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
  b.push(para(run(o.title || 'Guide'), { style: 'Title' }));
  const det = (o.details || []).filter(([, v]) => v && String(v).trim());
  if (det.length) {
    b.push(para(run('Document information'), { style: 'Heading1' }));
    det.forEach(([k, v]) => b.push(para(run(`${k}: `, { bold: true }) + run(v), { spacing: 'w:before="0" w:after="20"' })));
  }
  if (o.description && o.description.trim()) { b.push(para(run('Description'), { style: 'Heading1' })); b.push(md(o.description)); }
  if (o.prerequisites && o.prerequisites.trim()) { b.push(para(run('Prerequisites'), { style: 'Heading1' })); b.push(md(o.prerequisites)); }
  b.push(para(run('Steps'), { style: 'Heading1' }));
  const hasSec = o.steps.some((s) => s.section);
  o.steps.forEach((s, i) => {
    const t = String(s.title || '').replace(/\s+/g, ' ').trim();
    if (s.section) b.push(para(run(s.section), { style: 'Heading2' }));
    b.push(para(run(`Step ${i + 1}${t ? ': ' + t : ''}`), { style: hasSec ? 'Heading3' : 'Heading2' }));
    if (s.text && s.text.trim()) b.push(md(s.text));
    if (s.callout) b.push(callout(s.callout));
    if (s.image) b.push(image(s.image, `Step ${i + 1}`));
    if (s.url) b.push(para(run(`Page: ${s.url}`, { italic: true, color: '666666', size: 18 })));
  });
  if (o.notes && o.notes.trim()) { b.push(para(run('Notes'), { style: 'Heading1' })); b.push(md(o.notes)); }
  const sect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${b.join('')}${sect}</w:body></w:document>`;

  // ---- styles ----
  const hs = (id, name, size, color, before, after) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="${after}"/><w:outlineLvl w:val="${id === 'Heading1' ? 0 : 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-AU"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="0" w:after="160"/></w:pPr><w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style>'
    + hs('Heading1', 'heading 1', 32, '1F3A6E', 320, 100) + hs('Heading2', 'heading 2', 26, '2A5BD7', 240, 80) + hs('Heading3', 'heading 3', 23, '2A5BD7', 200, 60)
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="40"/></w:pPr></w:style>'
    + '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style></w:styles>';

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
    + rels.map((r) => `<Relationship Id="${r.id}" Type="${RT}/${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('') + '</Relationships>';
  const types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>';
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RT}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(o.title || 'Guide')}</dc:title><dc:creator>Runbook Recorder</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`;

  const f = (name, text) => ({ name, data: enc.encode(text) });
  const zip = makeZip([
    f('[Content_Types].xml', types), f('_rels/.rels', rootRels), f('docProps/core.xml', core),
    f('word/document.xml', document), f('word/styles.xml', styles), f('word/numbering.xml', numbering), f('word/_rels/document.xml.rels', docRels),
    ...media,
  ]);
  return new Blob([zip], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
