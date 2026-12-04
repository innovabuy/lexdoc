/**
 * DOC-FIX-3B — Post-traitements DOCX après rendu docxtemplater.
 *
 * 1. applyBranding : logo (en-tête) et mentions légales (pied) du cabinet.
 *    Les parties du MODÈLE ne sont JAMAIS écrasées (avant DOC-FIX-3B, header1.xml/footer1.xml étaient
 *    réécrits quel que soit leur emplacement : l'assignation perdait son pied « Page X sur Y » et
 *    affichait les mentions sur les pages 2+ au lieu de la page 1).
 *    Le branding est écrit dans des parties dédiées (headerLexdoc.xml, footerLexdoc.xml) :
 *      - modèle avec « première page différente » (w:titlePg) → branding en page 1 (références « first ») ;
 *        les pages suivantes gardent les en-tête/pied « default » du modèle (pagination « Page X sur Y ») ;
 *      - modèle sans titlePg → branding sur toutes les pages (références « default »), comme auparavant.
 * 2. fixMailtoLinks : un lien mailto: suit l'adresse AFFICHÉE (le modèle d'assignation portait un lien codé
 *    en dur vers une adresse personnelle alors que le texte affiché est {cabinet_email}). Si le texte affiché
 *    n'est pas une adresse e-mail, le lien est retiré (texte conservé).
 */
const PizZip = require('pizzip');

const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_HEADER = `${NS_R}/header`;
const REL_FOOTER = `${NS_R}/footer`;
const REL_IMAGE = `${NS_R}/image`;
const HEADER_PART = 'headerLexdoc.xml';
const FOOTER_PART = 'footerLexdoc.xml';
const LOGO_PART = 'media/lexdocLogo.png';
const ID_HEADER = 'rIdLexdocHeader';
const ID_FOOTER = 'rIdLexdocFooter';
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

const escapeXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decodeXml = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function headerXml() {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
    `       xmlns:r="${NS_R}"`,
    '       xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
    '       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
    '       xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">',
    '  <w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:drawing>',
    '    <wp:inline distT="0" distB="0" distL="0" distR="0">',
    '      <wp:extent cx="1800000" cy="600000"/><wp:docPr id="9001" name="Logo"/>',
    '      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>',
    '        <pic:nvPicPr><pic:cNvPr id="9001" name="lexdocLogo.png"/><pic:cNvPicPr/></pic:nvPicPr>',
    '        <pic:blipFill><a:blip r:embed="rIdLexdocLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>',
    '        <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1800000" cy="600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>',
    '      </pic:pic></a:graphicData></a:graphic>',
    '    </wp:inline>',
    '  </w:drawing></w:r></w:p>',
    '</w:hdr>',
  ].join('\n');
}

function footerXml(mentions) {
  const runs = escapeXml(mentions).replace(/&quot;/g, '"').split('\n').map((line, idx) => [
    '    <w:r><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr>',
    `      ${idx > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${line}</w:t></w:r>`,
  ].join('\n')).join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '  <w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:pPr>',
    runs,
    '  </w:p>',
    '</w:ftr>',
  ].join('\n');
}

function addRelationship(relsXml, id, type, target) {
  if (relsXml.includes(`Id="${id}"`)) return relsXml;
  return relsXml.replace('</Relationships>', `  <Relationship Id="${id}" Type="${type}" Target="${target}"/>\n</Relationships>`);
}

function ensureContentTypes(zip, parts) {
  const ctFile = '[Content_Types].xml';
  let ct = zip.file(ctFile)?.asText();
  if (!ct) return;
  if (parts.png && !/Extension="png"/i.test(ct)) {
    ct = ct.replace('</Types>', '  <Default Extension="png" ContentType="image/png"/>\n</Types>');
  }
  if (parts.header && !ct.includes(`PartName="/word/${HEADER_PART}"`)) {
    ct = ct.replace('</Types>', `  <Override PartName="/word/${HEADER_PART}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>\n</Types>`);
  }
  if (parts.footer && !ct.includes(`PartName="/word/${FOOTER_PART}"`)) {
    ct = ct.replace('</Types>', `  <Override PartName="/word/${FOOTER_PART}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>\n</Types>`);
  }
  zip.file(ctFile, ct);
}

/** Section finale du corps (dernier <w:sectPr> du document) : { start, end, xml } ou null. */
function lastSectPr(docXml) {
  const start = docXml.lastIndexOf('<w:sectPr');
  if (start < 0) return null;
  const open = docXml.indexOf('>', start);
  if (docXml[open - 1] === '/') return { start, end: open + 1, xml: docXml.slice(start, open + 1) };
  const end = docXml.indexOf('</w:sectPr>', start) + '</w:sectPr>'.length;
  return { start, end, xml: docXml.slice(start, end) };
}

function isTitlePg(sectXml) {
  const m = sectXml.match(/<w:titlePg\b([^>]*)\/?>/);
  if (!m) return false;
  const v = (m[1].match(/w:val="([^"]*)"/) || [])[1];
  return !(v === '0' || v === 'false' || v === 'off');
}

function applyBranding(docBuffer, data) {
  const branding = data && data._branding;
  if (!branding) return docBuffer;
  const hasLogo = !!branding.logoBuffer;
  const hasMentions = !!branding.mentionsLegales;
  if (!hasLogo && !hasMentions) return docBuffer;

  const zip = new PizZip(docBuffer);
  let docXml = zip.file('word/document.xml')?.asText();
  let relsXml = zip.file('word/_rels/document.xml.rels')?.asText();
  if (!docXml || !relsXml) return docBuffer;

  // Préfixe lié à l'espace de noms des relations dans le document (r, ns7, …)
  let prefix = (docXml.match(/xmlns:([A-Za-z0-9_]+)="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships"/) || [])[1];
  if (!prefix) {
    prefix = 'r';
    docXml = docXml.replace(/<w:document\b/, `<w:document xmlns:r="${NS_R}"`);
  }

  if (hasLogo) {
    zip.file(`word/${LOGO_PART}`, branding.logoBuffer);
    zip.file(`word/${HEADER_PART}`, headerXml());
    zip.file(`word/_rels/${HEADER_PART}.rels`, [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      `  <Relationship Id="rIdLexdocLogo" Type="${REL_IMAGE}" Target="${LOGO_PART}"/>`,
      '</Relationships>',
    ].join('\n'));
    relsXml = addRelationship(relsXml, ID_HEADER, REL_HEADER, HEADER_PART);
  }
  if (hasMentions) {
    zip.file(`word/${FOOTER_PART}`, footerXml(branding.mentionsLegales));
    relsXml = addRelationship(relsXml, ID_FOOTER, REL_FOOTER, FOOTER_PART);
  }

  let sect = lastSectPr(docXml);
  if (!sect) {
    docXml = docXml.replace('</w:body>', '<w:sectPr></w:sectPr></w:body>');
    sect = lastSectPr(docXml);
  }
  let sxml = sect.xml.endsWith('/>') ? sect.xml.replace(/\s*\/>$/, '></w:sectPr>') : sect.xml;
  const slot = isTitlePg(sxml) ? 'first' : 'default';
  const drop = (kind) => {
    sxml = sxml.replace(new RegExp(`<w:${kind}Reference\\b(?=[^>]*w:type="${slot}")[^>]*/>`, 'g'), '');
  };
  let refs = '';
  if (hasLogo) { drop('header'); refs += `<w:headerReference w:type="${slot}" ${prefix}:id="${ID_HEADER}"/>`; }
  if (hasMentions) { drop('footer'); refs += `<w:footerReference w:type="${slot}" ${prefix}:id="${ID_FOOTER}"/>`; }
  // Les références sont les premiers enfants de w:sectPr (ordre du schéma)
  sxml = sxml.replace(/^<w:sectPr\b[^>]*>/, (open) => open + refs);
  docXml = docXml.slice(0, sect.start) + sxml + docXml.slice(sect.end);

  zip.file('word/document.xml', docXml);
  zip.file('word/_rels/document.xml.rels', relsXml);
  ensureContentTypes(zip, { png: hasLogo, header: hasLogo, footer: hasMentions });
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Rend chaque lien mailto: cohérent avec l'adresse affichée (zip PizZip modifié en place). */
function fixMailtoLinks(zip) {
  const relsPath = 'word/_rels/document.xml.rels';
  const docPath = 'word/document.xml';
  let rels = zip.file(relsPath)?.asText();
  let doc = zip.file(docPath)?.asText();
  if (!rels || !doc) return;
  const mailRels = {};
  for (const tag of rels.match(/<Relationship\b[^>]*>/g) || []) {
    const id = (tag.match(/\bId="([^"]+)"/) || [])[1];
    const target = (tag.match(/\bTarget="([^"]*)"/) || [])[1];
    if (id && target && /^mailto:/i.test(target)) mailRels[id] = target;
  }
  if (!Object.keys(mailRels).length) return;

  const assigned = {}; // id → cible retenue
  const extra = [];
  let n = 0;
  doc = doc.replace(/<w:hyperlink\b([^>]*)>([\s\S]*?)<\/w:hyperlink>/g, (all, attrs, inner) => {
    const idm = attrs.match(/([A-Za-z0-9_]+):id="([^"]+)"/);
    if (!idm || !mailRels[idm[2]]) return all;
    const id = idm[2];
    const text = decodeXml(inner.replace(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g, '$1').replace(/<[^>]+>/g, '')).trim();
    if (!EMAIL_RE.test(text)) return inner; // pas d'adresse affichée : lien retiré, texte conservé
    const target = `mailto:${text}`;
    if (assigned[id] === undefined || assigned[id] === target) { assigned[id] = target; return all; }
    const nid = `rIdLexdocMailto${++n}`;
    extra.push([nid, target]);
    return all.replace(`${idm[1]}:id="${id}"`, `${idm[1]}:id="${nid}"`);
  });
  for (const [id, target] of Object.entries(assigned)) {
    rels = rels.replace(new RegExp(`(<Relationship\\b[^>]*\\bId="${id}"[^>]*\\bTarget=")[^"]*(")`), `$1${escapeXml(target)}$2`)
      .replace(new RegExp(`(<Relationship\\b[^>]*\\bTarget=")[^"]*("[^>]*\\bId="${id}")`), `$1${escapeXml(target)}$2`);
  }
  for (const [id, target] of extra) {
    rels = rels.replace('</Relationships>', `  <Relationship Id="${id}" Type="${NS_R}/hyperlink" Target="${escapeXml(target)}" TargetMode="External"/>\n</Relationships>`);
  }
  zip.file(relsPath, rels);
  zip.file(docPath, doc);
}

module.exports = { applyBranding, fixMailtoLinks, lastSectPr, isTitlePg, HEADER_PART, FOOTER_PART, LOGO_PART };
