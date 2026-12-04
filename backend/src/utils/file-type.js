/**
 * GO-LIVE-6 B1 — Validation du CONTENU réel d'un upload par sa signature (magic number),
 * et NON par l'extension ou le mimetype déclaré (tous deux falsifiables).
 * Un .exe renommé .docx est rejeté : sa signature (MZ / 0x4D5A) n'est pas dans la liste.
 *
 * Formats métier autorisés : PDF, Word (.doc/.docx), OpenDocument (.odt), images JPG/PNG.
 * (docx/odt/xlsx partagent la signature ZIP ; .doc/.xls la signature OLE.)
 */

const SIGNATURES = [
  { kind: 'pdf', hex: '25504446' }, // %PDF
  { kind: 'png', hex: '89504E47' }, // \x89PNG
  { kind: 'jpg', hex: 'FFD8FF' }, // JPEG (JFIF/EXIF)
  { kind: 'zip', hex: '504B0304' }, // ZIP -> docx / odt / xlsx
  { kind: 'zip', hex: '504B0506' }, // ZIP vide
  { kind: 'zip', hex: '504B0708' }, // ZIP spanned
  { kind: 'ole', hex: 'D0CF11E0' }, // OLE compound -> .doc / .xls (Office 97-2003)
];

// Types métier acceptés (par "kind" détecté sur le contenu)
const ALLOWED_KINDS = new Set(['pdf', 'png', 'jpg', 'zip', 'ole']);

const ALLOWED_LABEL = 'PDF, Word (.doc/.docx), OpenDocument (.odt), images JPG/PNG';

/**
 * @param {Buffer} buffer  premiers octets du fichier
 * @returns {string|null}  'pdf' | 'png' | 'jpg' | 'zip' | 'ole' | null (inconnu)
 */
// EXT-2 (D6) — photo de téléphone (HEIC/HEIF) : boîte ISO « ftyp » à l'octet 4, suivie de la marque.
// Reconnue ici mais NON ajoutée aux types du cabinet (ALLOWED_KINDS inchangé) : seul le dépôt client l'accepte.
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'heif']);

function detectMagic(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (buffer.length >= 12 && buffer.toString('latin1', 4, 8) === 'ftyp' && HEIF_BRANDS.has(buffer.toString('latin1', 8, 12))) return 'heic';
  const head = buffer.subarray(0, 8).toString('hex').toUpperCase();
  for (const s of SIGNATURES) {
    if (head.startsWith(s.hex)) return s.kind;
  }
  return null;
}

/**
 * @param {Buffer} buffer
 * @returns {{ ok: boolean, kind: string|null }}
 */
function assertAllowedUpload(buffer) {
  const kind = detectMagic(buffer);
  return { ok: !!kind && ALLOWED_KINDS.has(kind), kind };
}

/**
 * EXT-2 (D6) — Dépôt CLIENT : PDF, JPEG, PNG, HEIC, Word, ODT.
 * Le CONTENU décide (signature), et l'extension doit correspondre au contenu : un .exe renommé .pdf est refusé,
 * un .xlsx (ZIP) aussi. Le type MIME enregistré est déduit du contenu, jamais repris de la déclaration du navigateur.
 */
const CLIENT_TYPES = {
  pdf: { exts: ['.pdf'], mime: () => 'application/pdf' },
  jpg: { exts: ['.jpg', '.jpeg'], mime: () => 'image/jpeg' },
  png: { exts: ['.png'], mime: () => 'image/png' },
  heic: { exts: ['.heic', '.heif'], mime: (ext) => (ext === '.heif' ? 'image/heif' : 'image/heic') },
  ole: { exts: ['.doc'], mime: () => 'application/msword' },
  zip: {
    exts: ['.docx', '.odt'],
    mime: (ext) => (ext === '.odt' ? 'application/vnd.oasis.opendocument.text' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    // Un ZIP quelconque (xlsx, archive…) ne passe pas : on exige la marque Word ou OpenDocument texte.
    check: (buffer, ext) => (ext === '.odt'
      ? buffer.toString('latin1', 30, 90).includes('mimetypeapplication/vnd.oasis.opendocument.text')
      : buffer.includes('word/')),
  },
};
const CLIENT_ALLOWED_LABEL = 'PDF, JPEG, PNG, HEIC (photo de téléphone), Word (.doc/.docx), OpenDocument (.odt)';

function checkClientUpload(buffer, originalName) {
  const kind = detectMagic(buffer);
  const m = /\.[A-Za-z0-9]{1,8}$/.exec(String(originalName || ''));
  const ext = m ? m[0].toLowerCase() : '';
  const t = kind ? CLIENT_TYPES[kind] : null;
  if (!t || !t.exts.includes(ext) || (t.check && !t.check(buffer, ext))) return { ok: false, kind, ext };
  return { ok: true, kind, ext, mimeType: t.mime(ext) };
}

module.exports = { detectMagic, assertAllowedUpload, ALLOWED_KINDS, ALLOWED_LABEL, checkClientUpload, CLIENT_ALLOWED_LABEL };
