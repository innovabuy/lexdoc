/**
 * EXT-1 (décision B) — Noms de fichiers.
 *
 * 1. Clé de stockage (MinIO) : identifiant unique + extension ASCII. Elle ne contient JAMAIS le nom d'origine
 *    (accents, espaces, « ../ », emoji…). Le nom d'origine reste en base (`documents.originalName`), tel quel.
 * 2. Téléchargement : Content-Disposition avec repli ASCII (`filename=`) et nom exact encodé (`filename*`, RFC 5987).
 */
const crypto = require('crypto');
const path = require('path');

/** Extension sûre (« .pdf », « .docx »…) tirée du nom d'origine, sinon ''. */
function safeExtension(originalName) {
  const ext = path.extname(String(originalName || '').normalize('NFC')).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : '';
}

/**
 * Clé de stockage : `<cabinet>/<dossier logique>/<horodatage>-<aléa>[-v<n>]<.ext>`.
 * @param {string} tenantId
 * @param {string} area   ex. 'documents', 'templates'
 * @param {string} originalName  sert UNIQUEMENT à l'extension
 */
function buildObjectKey(tenantId, area, originalName, { version } = {}) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(tenantId))) throw new Error('identifiant de cabinet invalide pour la clé de stockage');
  if (!/^[a-z0-9-]+$/.test(String(area))) throw new Error('zone de stockage invalide');
  const v = version ? `-v${parseInt(version, 10)}` : '';
  return `${tenantId}/${area}/${Date.now()}-${crypto.randomBytes(8).toString('hex')}${v}${safeExtension(originalName)}`;
}

/** Content-Disposition (RFC 6266 / 5987) : repli ASCII + nom exact en UTF-8. */
function contentDisposition(kind, name) {
  const original = String(name || 'document').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/]/g, '_').trim() || 'document';
  const ascii = original.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '_').replace(/["\;%]/g, '_').trim() || 'document';
  const encoded = encodeURIComponent(original).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind === 'inline' ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Nom de fichier reçu par multer/busboy : le paramètre `filename=` est décodé en latin1 par défaut, si bien qu'un
 * « signé.pdf » envoyé en UTF-8 par le navigateur arrive « signÃ©.pdf ». On le redécode en UTF-8 quand c'est le
 * cas (caractères tous ≤ U+00FF et suite UTF-8 valide) ; sinon (nom ASCII, ou déjà correct via `filename*`) il
 * est rendu tel quel. Résultat en forme NFC.
 */
function decodeUploadName(name) {
  const s = String(name || '');
  if (/^[\x00-\x7f]*$/.test(s) || /[^\x00-\xff]/.test(s)) return s.normalize('NFC');
  const utf8 = Buffer.from(s, 'latin1').toString('utf8');
  return (utf8.includes('\ufffd') ? s : utf8).normalize('NFC');
}

module.exports = { safeExtension, buildObjectKey, contentDisposition, decodeUploadName };
