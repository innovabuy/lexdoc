/**
 * DOC-FIX-1 D1-bis — Date d'audience : folder.dateAudience est la SEULE source de vérité.
 *
 * Elle peut être saisie à trois endroits — wizard de création, fiche du dossier (PUT /folders/:id),
 * formulaire de génération (/templates/generate et /generate/force, clé additionalData
 * « dossier.date_audience ») — et, dans tous les cas, elle est interprétée en heure de Paris
 * (parseAudienceParis) puis ENREGISTRÉE sur le dossier. Toute modification est tracée par un
 * événement de chronologie (ancienne valeur, nouvelle valeur, utilisateur, date, origine).
 */
const { BadRequestError } = require('../utils/errors');
const { parseAudienceParis, isDateOnly, formatDateFr, frenchHourInWords, toIsoDateParis } = require('../utils/legal-format');

const AUDIENCE_KEY = 'dossier.date_audience';
// Balises CALCULÉES depuis dateAudience : jamais demandées à l'utilisateur.
const COMPUTED_AUDIENCE_KEYS = ['dossier.date_audience_lettres', 'dossier.heure_audience'];

const ORIGINES = {
  generation: 'génération de document',
  generation_force: 'génération de document (forcée)',
  fiche: 'fiche du dossier',
  wizard: 'création du dossier',
};

/** Valeur brute de date d'audience fournie dans additionalData (clé à point ou objet imbriqué), ou undefined. */
function audienceFromAdditionalData(additionalData) {
  if (!additionalData || typeof additionalData !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(additionalData, AUDIENCE_KEY)) return additionalData[AUDIENCE_KEY];
  if (additionalData.dossier && typeof additionalData.dossier === 'object'
    && Object.prototype.hasOwnProperty.call(additionalData.dossier, 'date_audience')) {
    return additionalData.dossier.date_audience;
  }
  return undefined;
}

/** parseAudienceParis avec erreur HTTP 400 (message français) au lieu d'une exception brute. */
function parseAudienceOr400(raw) {
  try {
    return parseAudienceParis(raw);
  } catch (e) {
    throw new BadRequestError(e.message);
  }
}

/**
 * Date d'audience effective pour une génération : la saisie du formulaire si présente et non vide,
 * sinon celle du dossier. { date, fromInput } — fromInput=true ⇒ à enregistrer sur le dossier.
 */
function resolveAudience(folder, additionalData) {
  const raw = audienceFromAdditionalData(additionalData);
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    return { date: parseAudienceOr400(raw), fromInput: true };
  }
  return { date: folder && folder.dateAudience ? new Date(folder.dateAudience) : null, fromInput: false };
}

/** Le modèle imprime-t-il l'heure d'audience ? (variable déclarée ou balise présente) */
function templateUsesHeureAudience(template) {
  const vars = Array.isArray(template && template.variables) ? template.variables : [];
  return vars.some((v) => v && v.key === 'dossier.heure_audience');
}

/**
 * Champ à redemander si le modèle imprime l'heure mais que la date connue n'en a pas
 * (date seule, 00:00:00.000 UTC). Renvoie l'entrée « missing » ou null.
 */
function audienceTimeMissing(template, date) {
  if (!date || !templateUsesHeureAudience(template) || !isDateOnly(date)) return null;
  return {
    key: AUDIENCE_KEY,
    label: "Date et heure d'audience (heure manquante)",
    required: true,
    currentValue: toIsoDateParis(date), // le front préremplit la date, l'heure reste à saisir
  };
}

const describe = (d) => (d ? `${formatDateFr(d)}${frenchHourInWords(d) ? ` à ${frenchHourInWords(d)}` : ' (sans heure)'}` : 'aucune');

/**
 * Enregistre la nouvelle date d'audience sur le dossier et trace l'événement — seulement si elle change.
 * @param {object} db       client Prisma (ou transaction)
 * @param {object} p        { folder, newDate (Date|null), userId, origin ∈ ORIGINES }
 * @returns {boolean} true si modifiée
 */
async function persistAudienceChange(db, { folder, newDate, userId, origin }) {
  const before = folder.dateAudience ? new Date(folder.dateAudience) : null;
  const after = newDate ? new Date(newDate) : null;
  if ((before ? before.getTime() : null) === (after ? after.getTime() : null)) return false;
  await db.folder.update({ where: { id: folder.id }, data: { dateAudience: after } });
  await db.timelineEvent.create({
    data: {
      folderId: folder.id,
      type: 'audience_modifiee',
      description: `Date d'audience modifiée (${ORIGINES[origin] || origin}) : ${describe(before)} → ${describe(after)}`,
      metadata: {
        ancienneValeur: before ? before.toISOString() : null,
        nouvelleValeur: after ? after.toISOString() : null,
        origine: origin,
        utilisateurId: userId || null,
        date: new Date().toISOString(),
      },
      userId: userId || null,
    },
  });
  return true;
}

module.exports = {
  AUDIENCE_KEY,
  COMPUTED_AUDIENCE_KEYS,
  audienceFromAdditionalData,
  parseAudienceOr400,
  resolveAudience,
  templateUsesHeureAudience,
  audienceTimeMissing,
  persistAudienceChange,
};
