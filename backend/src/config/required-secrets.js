/**
 * SECU-1 — secrets obligatoires au démarrage.
 *
 * Plus AUCUNE valeur de repli pour un secret : un secret manquant ou vide empêche le serveur de
 * démarrer, avec un message explicite qui NOMME la variable sans jamais afficher de valeur.
 *  - JWT_SECRET     : signe les jetons du cabinet ET des clients extranet (repli 'your-secret-key' supprimé :
 *                     sans lui, n'importe qui pouvait fabriquer un jeton client valide).
 *  - ENCRYPTION_KEY : chiffrement AES-256-GCM des documents au repos (repli « clé aléatoire » supprimé :
 *                     les fichiers chiffrés après un redémarrage sans clé devenaient illisibles à jamais).
 *  - DOCUSIGN_INTEGRATION_KEY / DOCUSIGN_SECRET_KEY : seulement hors mode démo (repli '' supprimé).
 * Les secrets de webhook (DOCUSIGN_/SENDINGBOX_WEBHOOK_SECRET) n'ont pas de repli : fail-closed à la requête,
 * alerte au démarrage en production (inchangé).
 */
const ALWAYS = ['JWT_SECRET', 'ENCRYPTION_KEY'];

function requiredSecrets(env = process.env) {
  const list = [...ALWAYS];
  if (env.DOCUSIGN_DEMO_MODE !== 'true') list.push('DOCUSIGN_INTEGRATION_KEY', 'DOCUSIGN_SECRET_KEY');
  return list;
}

/** Noms des secrets manquants ou vides (jamais leurs valeurs). */
function missingSecrets(env = process.env) {
  return requiredSecrets(env).filter((k) => typeof env[k] !== 'string' || env[k].trim() === '');
}

/** Lève une erreur explicite si un secret manque. */
function assertRequiredSecrets(env = process.env) {
  const missing = missingSecrets(env);
  if (missing.length) {
    const err = new Error(
      `DÉMARRAGE REFUSÉ — secret(s) obligatoire(s) manquant(s) ou vide(s) : ${missing.join(', ')}. `
      + 'Renseignez-les dans backend/.env (fichier 600) puis relancez. Aucune valeur de repli n\'est utilisée.',
    );
    err.code = 'MISSING_SECRETS';
    err.missing = missing;
    throw err;
  }
}

module.exports = { requiredSecrets, missingSecrets, assertRequiredSecrets, ALWAYS };
