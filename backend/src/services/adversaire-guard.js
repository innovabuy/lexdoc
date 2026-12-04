/**
 * DOC-FIX-2 B — Garde-fou « plusieurs parties adverses ».
 *
 * Aujourd'hui les modèles n'impriment qu'UNE partie adverse (section singulière `adversaire`).
 * Un dossier qui en compte plusieurs ne doit JAMAIS produire en silence un document incomplet :
 *  - courrier (mise en demeure) : un seul destinataire par lettre → choix OBLIGATOIRE du destinataire ;
 *  - acte de procédure (assignation) et toute autre catégorie : refus explicite tant que la gestion
 *    de plusieurs défendeurs n'est pas livrée.
 * (« personne morale » dans « Mise en demeure personne morale » désigne la CLIENTE créancière, pas le destinataire :
 *  aucun contrôle du type du destinataire — retrait décidé par Jeff avant commit.)
 * Les modèles qui ne déclarent aucune variable `adversaire.*` (lettre de mission, génériques) sont inchangés.
 */
const { BadRequestError } = require('../utils/errors');

// Clé du champ « destinataire » du formulaire (renvoyée dans additionalData, retirée avant fusion).
const DESTINATAIRE_KEY = 'destinataire.adversaire_id';
const MED_PERSONNE_MORALE = /(^|\/)mise_en_demeure_personne_morale\.template\.docx$/;
const MSG_CLIENTE_NON_SOCIETE = 'Ce modèle est rédigé pour une cliente société (« Je suis saisi des intérêts de la société … ») : '
  + 'la cliente de ce dossier n\'en est pas une. Aucun document n\'a été généré.';

function usesAdversaire(template) {
  const variables = Array.isArray(template && template.variables) ? template.variables : [];
  return variables.some((v) => v && typeof v.key === 'string' && v.key.startsWith('adversaire.'));
}

function isMedPersonneMorale(template) {
  return MED_PERSONNE_MORALE.test((template && template.sourceFileUrl) || '');
}

/**
 * DOC-FIX-2 — garde-fou CLIENTE (règle positive) : « Mise en demeure personne morale » n'est autorisée
 * QUE si la cliente du dossier est une société (type COMPANY). Personne physique, association ou tout
 * type futur → 400 CLIENTE_NON_SOCIETE, avant l'ouverture du formulaire.
 */
function checkCliente(template, clientType) {
  if (isMedPersonneMorale(template) && clientType !== 'COMPANY') {
    throw new BadRequestError(MSG_CLIENTE_NON_SOCIETE, 'CLIENTE_NON_SOCIETE');
  }
}

/** Libellé lisible d'une partie adverse (déjà formatée par formatPartieAdverse). */
function libellePartie(p) {
  if (!p) return '';
  if (p.type === 'MORALE') return (p.raison_sociale || '').trim() || 'Société sans dénomination';
  return `${p.prenom || ''} ${p.nom || ''}`.trim() || 'Personne sans nom';
}

function messageMultiDefendeurs(parties) {
  return `Ce modèle ne gère pas encore plusieurs défendeurs : le dossier compte ${parties.length} parties adverses `
    + `(${parties.map(libellePartie).join(' ; ')}). Aucun document n'a été généré. `
    + 'Pour l\'instant, cet acte ne peut viser qu\'une seule partie adverse.';
}

const MSG_DESTINATAIRE_INVALIDE = 'Le destinataire choisi n\'est pas une partie adverse de ce dossier.';

function champDestinataire(template, parties, chosenId) {
  const med = /mise en demeure/i.test((template && template.name) || '');
  return {
    key: DESTINATAIRE_KEY,
    label: med ? 'Destinataire de la mise en demeure' : 'Destinataire du courrier',
    type: 'select',
    // Une fois choisi, le destinataire n'est plus « manquant » (et n'est plus modifiable dans ce formulaire :
    // les champs pré-remplis viennent de CE destinataire).
    required: !chosenId,
    locked: !!chosenId,
    currentValue: chosenId || '',
    help: `Le dossier compte ${parties.length} parties adverses. `
      + `${med ? 'Une mise en demeure' : 'Un courrier'} s'adresse à un seul destinataire : générez une lettre par partie adverse.`,
    options: parties.map((p) => ({ value: p.id, label: libellePartie(p) })),
  };
}

/**
 * @param template  modèle (variables, category, name, sourceFileUrl)
 * @param parties   data.parties_adverses (formatées, avec `id`, dans l'ordre du dossier)
 * @param chosenId  identifiant FolderPerson choisi (ou null)
 * @returns {{ action: 'unchanged' }
 *         | { action: 'choose', field }
 *         | { action: 'use', partie, field|null, suffixeTitre: string }}
 * @throws BadRequestError (400) avec un code explicite.
 */
function resolveAdversaire(template, parties, chosenId) {
  parties = Array.isArray(parties) ? parties : [];
  if (!usesAdversaire(template)) return { action: 'unchanged' };

  let partie;
  let field = null;
  let suffixeTitre = '';
  if (parties.length > 1) {
    if (template.category !== 'courriers') {
      throw new BadRequestError(messageMultiDefendeurs(parties), 'MULTI_DEFENDEURS_NON_GERE');
    }
    if (!chosenId) return { action: 'choose', field: champDestinataire(template, parties, null) };
    partie = parties.find((p) => p.id === chosenId);
    if (!partie) throw new BadRequestError(MSG_DESTINATAIRE_INVALIDE, 'DESTINATAIRE_INVALIDE');
    field = champDestinataire(template, parties, chosenId);
    suffixeTitre = ` – ${libellePartie(partie)}`;
  } else {
    partie = parties[0] || null;
    if (chosenId && (!partie || partie.id !== chosenId)) {
      throw new BadRequestError(MSG_DESTINATAIRE_INVALIDE, 'DESTINATAIRE_INVALIDE');
    }
  }
  return { action: 'use', partie, field, suffixeTitre };
}

/** Extrait le destinataire choisi (body.adversaireId ou champ du formulaire) et le retire de additionalData. */
function extractChosenId(body) {
  const add = body && body.additionalData && typeof body.additionalData === 'object' ? { ...body.additionalData } : body && body.additionalData;
  let chosenId = (body && typeof body.adversaireId === 'string' && body.adversaireId) || null;
  if (add && typeof add === 'object' && DESTINATAIRE_KEY in add) {
    if (!chosenId && typeof add[DESTINATAIRE_KEY] === 'string' && add[DESTINATAIRE_KEY]) chosenId = add[DESTINATAIRE_KEY];
    delete add[DESTINATAIRE_KEY];
  }
  return { chosenId, additionalData: add };
}

module.exports = {
  DESTINATAIRE_KEY,
  resolveAdversaire,
  checkCliente,
  isMedPersonneMorale,
  MSG_CLIENTE_NON_SOCIETE,
  extractChosenId,
  usesAdversaire,
  libellePartie,
  MSG_DESTINATAIRE_INVALIDE,
};
