/**
 * DOC-FIX-3B — branding sans écrasement, liens mailto, bloc postulant conditionnel,
 * et contrôle des 3 modèles Pragma Vox livrés (mise en page par règles, métadonnées neutres).
 */
jest.mock('../../src/config/database', () => ({}));
jest.mock('../../src/services/storage.service', () => ({}));
const fs = require('fs');
const path = require('path');
const PizZip = require('pizzip');
const { applyBranding, fixMailtoLinks } = require('../../src/services/docx-branding');
const { generateDocument } = require('../../src/services/template-engine.service');

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function makeDocx({ sectPr, extraParts = {}, rels = '', body = '<w:p><w:r><w:t>Corps</w:t></w:r></w:p>', prefix = 'r' }) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const ns = prefix === 'r' ? R : `xmlns:${prefix}="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W} ${ns}><w:body>${body}${sectPr}</w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
  for (const [k, v] of Object.entries(extraParts)) zip.file(k, v);
  return zip.generate({ type: 'nodebuffer' });
}
const branding = { _branding: { logoBuffer: PNG, mentionsLegales: 'Cabinet X\nAdresse Y' } };
const HDR = (txt) => `<?xml version="1.0"?><w:hdr ${W}><w:p><w:r><w:t>${txt}</w:t></w:r></w:p></w:hdr>`;
const FTR = (txt) => `<?xml version="1.0"?><w:ftr ${W}><w:p><w:r><w:t>${txt}</w:t></w:r></w:p></w:ftr>`;
const REL = (id, kind, target) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${target}"/>`;

describe('DOC-FIX-3B — applyBranding ne écrase jamais les parties du modèle', () => {
  test('modèle avec titlePg : branding en page 1 (first), pagination « default » conservée', () => {
    const src = makeDocx({
      sectPr: '<w:sectPr><w:headerReference w:type="first" r:id="rId8"/><w:footerReference w:type="default" r:id="rId9"/><w:footerReference w:type="first" r:id="rId10"/><w:pgSz w:w="11906" w:h="16838"/><w:titlePg/></w:sectPr>',
      rels: REL('rId8', 'header', 'header1.xml') + REL('rId9', 'footer', 'footer1.xml') + REL('rId10', 'footer', 'footer2.xml'),
      extraParts: { 'word/header1.xml': HDR('ENTETE MODELE'), 'word/footer1.xml': FTR('Page X sur Y'), 'word/footer2.xml': FTR('') },
    });
    const z = new PizZip(applyBranding(src, branding));
    const doc = z.file('word/document.xml').asText();
    expect(z.file('word/header1.xml').asText()).toContain('ENTETE MODELE');
    expect(z.file('word/footer1.xml').asText()).toContain('Page X sur Y');
    expect(doc).toContain('<w:footerReference w:type="default" r:id="rId9"/>');
    expect(doc).toContain('<w:headerReference w:type="first" r:id="rIdLexdocHeader"/>');
    expect(doc).toContain('<w:footerReference w:type="first" r:id="rIdLexdocFooter"/>');
    expect(doc).not.toContain('r:id="rId8"');
    expect(doc).not.toContain('r:id="rId10"');
    expect(doc.indexOf('rIdLexdocHeader')).toBeLessThan(doc.indexOf('<w:pgSz'));
    expect(z.file('word/footerLexdoc.xml').asText()).toContain('Cabinet X');
    expect(z.file('word/media/lexdocLogo.png')).toBeTruthy();
    expect(z.file('[Content_Types].xml').asText()).toContain('/word/headerLexdoc.xml');
  });

  test('modèle sans titlePg : branding sur toutes les pages (default)', () => {
    const src = makeDocx({ sectPr: '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>' });
    const doc = new PizZip(applyBranding(src, branding)).file('word/document.xml').asText();
    expect(doc).toContain('<w:headerReference w:type="default" r:id="rIdLexdocHeader"/>');
    expect(doc).toContain('<w:footerReference w:type="default" r:id="rIdLexdocFooter"/>');
  });

  test('préfixe d\'espace de noms du modèle respecté (ns7)', () => {
    const src = makeDocx({ prefix: 'ns7', sectPr: '<w:sectPr><w:titlePg/></w:sectPr>' });
    const doc = new PizZip(applyBranding(src, branding)).file('word/document.xml').asText();
    expect(doc).toContain('ns7:id="rIdLexdocHeader"');
  });

  test('sans branding : document inchangé', () => {
    const src = makeDocx({ sectPr: '<w:sectPr/>' });
    expect(applyBranding(src, {})).toBe(src);
  });
});

describe('DOC-FIX-3B — liens mailto', () => {
  const run = (body, rels) => {
    const zip = new PizZip(makeDocx({ sectPr: '<w:sectPr/>', body, rels }));
    fixMailtoLinks(zip);
    return { doc: zip.file('word/document.xml').asText(), rels: zip.file('word/_rels/document.xml.rels').asText() };
  };
  const HL = (id, txt) => `<w:p><w:hyperlink r:id="${id}"><w:r><w:t>${txt}</w:t></w:r></w:hyperlink></w:p>`;
  const MAILREL = (id, to) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="mailto:${to}" TargetMode="External"/>`;

  test('la cible suit l\'adresse affichée', () => {
    const r = run(HL('rId9', 'contact@cabinet.fr'), MAILREL('rId9', 'ancienne@exemple.fr'));
    expect(r.rels).toContain('Target="mailto:contact@cabinet.fr"');
    expect(r.rels).not.toContain('ancienne@exemple.fr');
  });
  test('texte affiché qui n\'est pas une adresse : lien retiré, texte conservé', () => {
    const r = run(HL('rId9', '[A COMPLETER]'), MAILREL('rId9', 'ancienne@exemple.fr'));
    expect(r.doc).not.toContain('<w:hyperlink');
    expect(r.doc).toContain('[A COMPLETER]');
  });
  test('une relation partagée par deux adresses différentes est dédoublée', () => {
    const r = run(HL('rId9', 'a@x.fr') + HL('rId9', 'b@x.fr'), MAILREL('rId9', 'old@x.fr'));
    expect(r.rels).toContain('mailto:a@x.fr');
    expect(r.rels).toContain('mailto:b@x.fr');
  });
});

describe('DOC-FIX-3B — modèles Pragma Vox livrés', () => {
  const DIR = path.join(__dirname, '../../templates/pragmavox');
  const FILES = ['assignation_refere_commerce', 'lettre_mission_constitution', 'mise_en_demeure_personne_morale']
    .map((n) => path.join(DIR, `${n}.template.docx`));

  test.each(FILES)('%s : règles de mise en page et métadonnées neutres', (file) => {
    const z = new PizZip(fs.readFileSync(file));
    const doc = z.file('word/document.xml').asText();
    const styles = z.file('word/styles.xml').asText();
    expect(styles).toMatch(/<w:pPrDefault><w:pPr>.*<w:widowControl\/>/s);
    expect(doc).not.toContain('<w:widowControl w:val="0"/>');
    expect(doc).not.toContain('<w:highlight');
    expect(doc).not.toMatch(/<w:br w:type="page"\/>/);
    const rows = (doc.match(/<w:tr[ >]/g) || []).length;
    expect((doc.match(/<w:cantSplit\/>/g) || []).length).toBe(rows);
    expect(doc).not.toContain('<w:tblpPr');
    const core = z.file('docProps/core.xml')?.asText() || '';
    expect(core).not.toMatch(/<(dc:title|dc:subject|dc:creator|cp:keywords|cp:lastModifiedBy|dc:description)>[^<]/);
    expect(z.file('docProps/app.xml')?.asText() || '').not.toMatch(/<Company>[^<]/);
    // aucun média orphelin (logo de 900 Ko retiré)
    const allRels = Object.keys(z.files).filter((n) => n.endsWith('.rels')).map((n) => z.file(n).asText()).join('');
    for (const m of Object.keys(z.files).filter((n) => n.startsWith('word/media/'))) {
      expect(allRels).toContain(m.replace('word/', ''));
    }
    // pied « default » porteur de la pagination PAGE / NUMPAGES (pages 2+)
    const sect = doc.slice(doc.lastIndexOf('<w:sectPr'));
    const id = (sect.match(/<w:footerReference w:type="default" \w+:id="([^"]+)"/) || [])[1];
    expect(id).toBeTruthy();
    const target = (z.file('word/_rels/document.xml.rels').asText().match(new RegExp(`Id="${id}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${id}"`)) || []).slice(1).find(Boolean);
    const footer = z.file(`word/${target}`).asText();
    expect(footer).toContain('PAGE');
    expect(footer).toContain('NUMPAGES');
    expect(sect).toContain('<w:titlePg');
  });

  test('assignation : bloc « avocat postulant » affiché seulement s\'il y a un postulant', () => {
    const tpl = fs.readFileSync(FILES[0]);
    const text = (buf) => new PizZip(buf).file('word/document.xml').asText().replace(/<[^>]+>/g, '');
    const sans = text(generateDocument(tpl, { postulant: { present: false } }));
    expect(sans).not.toContain('Ayant pour avocat postulant');
    expect(sans).not.toMatch(/\{[#/]postulant_present\}/);
    expect(sans).toContain('Ayant pour avocat plaidant');
    const avec = text(generateDocument(tpl, { postulant: { present: true, nom_complet: 'Claire Dumont' } }));
    expect(avec).toContain('Ayant pour avocat postulant');
    expect(avec).toContain('Claire Dumont');
  });
});
