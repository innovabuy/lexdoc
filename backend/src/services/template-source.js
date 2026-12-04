/**
 * DOC-FIX-1 B4 — Chargement du fichier source (.docx) d'un modèle pour /templates/generate
 * (/templates/generate/force, qui l'utilisait aussi, est supprimée depuis DOC-FIX-4 ; les deux blocs étaient dupliqués ; dans /generate, le `catch`
 * référençait le `const objectKey` déclaré plus loin dans la route → ReferenceError (TDZ) → 500
 * pour tout modèle absent de MinIO, c.-à-d. les 50 modèles génériques).
 *
 * MinIO d'abord ; à défaut, fallback fichier local CONSERVÉ mais BRUYANT (log ERROR « [TEMPLATE P0] »,
 * GO-LIVE-1.E LOT 4) ; aucun fichier → 400.
 */
const fs = require('fs');
const path = require('path');
const storageService = require('./storage.service');
const logger = require('../config/logger');
const { BadRequestError } = require('../utils/errors');

const TEMPLATES_DIR = path.join(__dirname, '../../templates');

function templateObjectKey(sourceFileUrl) {
  // sourceFileUrl : clé d'objet, ou URL complète (on garde « dossier/fichier »)
  return sourceFileUrl.startsWith('http') ? sourceFileUrl.split('/').slice(-2).join('/') : sourceFileUrl;
}

async function loadTemplateSource(template, { origin = 'generate' } = {}) {
  if (!template || !template.sourceFileUrl) throw new BadRequestError('Template has no source file (.docx)');
  const key = templateObjectKey(template.sourceFileUrl);
  try {
    // Les modèles ne sont pas chiffrés : téléchargement direct
    return await storageService.downloadFile(key);
  } catch (err) {
    logger.error(`[TEMPLATE P0] Template absent de MinIO — fallback fichier local utilisé (${origin}). À CORRIGER : uploader le template dans MinIO (sinon un déploiement propre ou une restauration de backup ne génère RIEN).`, {
      src: key, template: template.name, err: err.message,
    });
    const localPath = path.join(TEMPLATES_DIR, template.sourceFileUrl);
    if (fs.existsSync(localPath)) return fs.readFileSync(localPath);
    throw new BadRequestError('Template source file not found');
  }
}

module.exports = { loadTemplateSource, templateObjectKey, TEMPLATES_DIR };
