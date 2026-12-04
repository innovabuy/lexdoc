/**
 * EXT-1 — Modèles d'e-mail de l'extranet client.
 *
 * TEXTES « À VALIDER PAR LE CABINET » (rapport EXT-A § 4) : ils ne partent qu'une fois l'envoi Scaleway activé.
 * Règles : au nom du cabinet, vouvoiement, sans jargon, un seul bouton, aucune pièce jointe.
 *
 * Sécurité : TOUTES les valeurs (noms, titres, liens) sont échappées par `layout()` : un nom contenant du HTML
 * est affiché tel quel, jamais interprété. Chaque modèle produit une version HTML et une version texte brut.
 */
const PARIS = 'Europe/Paris';

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function safeUrl(u) {
  const s = String(u || '');
  return /^https?:\/\//i.test(s) ? s : '#';
}

function dateLongue(d) {
  if (!d) return '';
  return new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(d));
}

/** « Madame Durand », « Monsieur Martin », la dénomination d'une société, ou '' si inconnu. */
function clientSalutation(client) {
  if (!client) return '';
  if (client.type && client.type !== 'INDIVIDUAL') return (client.companyName || '').trim();
  const nom = (client.lastName || '').trim();
  const civ = (client.civilite || '').trim().toLowerCase();
  if (nom && /^(mme|madame)/.test(civ)) return `Madame ${nom}`;
  if (nom && /^(m\.?|monsieur|mr)$/.test(civ)) return `Monsieur ${nom}`;
  return `${client.firstName || ''} ${nom}`.trim() || (client.companyName || '').trim();
}

const jours = (n) => `${n} jour${n > 1 ? 's' : ''}`;
const minutes = (n) => `${n} minutes`;

/**
 * Mise en page commune. `blocks` : chaînes (paragraphes, \n = retour à la ligne), { list: [...] }, { button: { label, url } }.
 */
function layout({ cabinet, blocks }) {
  const htmlBlocks = blocks.map((b) => {
    if (typeof b === 'string') return `<p style="margin:0 0 14px">${esc(b).replace(/\n/g, '<br>')}</p>`;
    if (b.list) return `<ul style="margin:0 0 14px;padding-left:20px">${b.list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
    if (b.button) {
      return `<p style="margin:22px 0;text-align:center"><a href="${esc(safeUrl(b.button.url))}" style="display:inline-block;background:#1f3a5f;color:#ffffff;padding:12px 26px;border-radius:6px;text-decoration:none;font-weight:bold">${esc(b.button.label)}</a></p>`;
    }
    return '';
  }).join('\n');
  const html = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#222;line-height:1.55">
<div style="max-width:600px;margin:0 auto;padding:24px 16px">
<div style="background:#ffffff;border-radius:8px;padding:28px 24px">
<p style="margin:0 0 20px;font-size:18px;font-weight:bold;color:#1f3a5f">${esc(cabinet)}</p>
${htmlBlocks}
</div></div></body></html>`;
  const text = blocks.map((b) => {
    if (typeof b === 'string') return b;
    if (b.list) return b.list.map((x) => `– ${x}`).join('\n');
    if (b.button) return `${b.button.label} : ${safeUrl(b.button.url)}`;
    return '';
  }).join('\n\n');
  return { html, text };
}

const bonjour = (client) => (client ? `Bonjour ${client},` : 'Bonjour,');
const signature = (cabinet) => `Bien cordialement,\n${cabinet}`;

/** 4.1 Invitation. */
function invitation({ cabinet, client, dossier, link, validityDays }) {
  return {
    subject: `${cabinet} – Votre espace client sécurisé`,
    ...layout({ cabinet, blocks: [
      bonjour(client),
      `${cabinet} met à votre disposition un espace client sécurisé. Vous y retrouverez les documents de votre dossier « ${dossier} » et pourrez nous transmettre vos pièces.`,
      'Pour l\'activer, choisissez votre mot de passe en cliquant sur le bouton ci-dessous :',
      { button: { label: 'Activer mon espace client', url: link } },
      `Ce lien est personnel et valable ${jours(validityDays)}. Si vous n'êtes pas à l'origine de cette demande ou si vous avez une question, répondez simplement à cet e-mail : votre message nous parviendra directement.`,
      signature(cabinet),
    ] }),
  };
}

/** 4.1 bis — Réinvitation d'un client dont l'espace est DÉJÀ actif (aucun nouveau mot de passe). */
function accesDisponible({ cabinet, client, dossier, link }) {
  return {
    subject: `${cabinet} – Votre espace client sécurisé`,
    ...layout({ cabinet, blocks: [
      bonjour(client),
      `Votre espace client sécurisé ${cabinet} est actif. Vous y retrouverez les documents de votre dossier « ${dossier} ».`,
      'Pour vous connecter, utilisez votre adresse e-mail et votre mot de passe habituel :',
      { button: { label: 'Accéder à mon espace client', url: link } },
      'Si vous avez oublié votre mot de passe, utilisez le lien « Mot de passe oublié » de la page de connexion. Pour toute question, répondez simplement à cet e-mail.',
      signature(cabinet),
    ] }),
  };
}

/** 4.2 Relance d'invitation (J+3, J+7, J+14) — contient un NOUVEAU lien. */
function relanceInvitation({ cabinet, client, invitedAt, link, validityDays }) {
  return {
    subject: `${cabinet} – Rappel : votre espace client vous attend`,
    ...layout({ cabinet, blocks: [
      bonjour(client),
      `Nous vous avons invité(e) le ${dateLongue(invitedAt)} à activer votre espace client sécurisé, qui vous permet de consulter les documents de votre dossier et de nous transmettre vos pièces.`,
      'Il vous suffit de choisir votre mot de passe :',
      { button: { label: 'Activer mon espace client', url: link } },
      `Ce nouveau lien est valable ${jours(validityDays)}. Si vous avez déjà activé votre espace, vous pouvez ignorer ce message.`,
      signature(cabinet),
    ] }),
  };
}

/** 4.3 Nouveau(x) document(s) disponible(s) — regroupé. */
function documentsPartages({ cabinet, client, dossier, documents, link }) {
  const n = documents.length;
  const s = n > 1 ? 's' : '';
  return {
    subject: `${cabinet} – ${n} nouveau${n > 1 ? 'x' : ''} document${s} dans votre espace client`,
    ...layout({ cabinet, blocks: [
      bonjour(client),
      `${cabinet} a déposé ${n} nouveau${n > 1 ? 'x' : ''} document${s} dans votre espace client, pour le dossier « ${dossier} » :`,
      { list: documents },
      { button: { label: 'Consulter mes documents', url: link } },
      'Pour des raisons de confidentialité, les documents ne sont pas joints à ce message : ils restent consultables dans votre espace sécurisé.',
      signature(cabinet),
    ] }),
  };
}

/** 4.4 Mot de passe oublié. */
function motDePasseOublie({ cabinet, link, validityMinutes }) {
  return {
    subject: `${cabinet} – Réinitialisation de votre mot de passe`,
    ...layout({ cabinet, blocks: [
      'Bonjour,',
      `Une demande de réinitialisation du mot de passe de votre espace client ${cabinet} a été faite. Pour choisir un nouveau mot de passe :`,
      { button: { label: 'Choisir un nouveau mot de passe', url: link } },
      `Ce lien ne peut servir qu'une fois et expire dans ${minutes(validityMinutes)}. Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe actuel reste valable.`,
      signature(cabinet),
    ] }),
  };
}

/** 4.5 Alerte de dépôt au cabinet (utilisée par le lot EXT-2). */
function alerteDepot({ client, reference, dossier, fichiers, demande, link }) {
  const n = fichiers.length;
  return {
    subject: `[Espace client] ${client} a déposé ${n} pièce${n > 1 ? 's' : ''} – dossier ${reference}`,
    ...layout({ cabinet: 'Espace client', blocks: [
      'Bonjour,',
      `${client} a déposé ${n} pièce${n > 1 ? 's' : ''} dans le dossier ${reference} « ${dossier} » :`,
      { list: fichiers },
      ...(demande ? [`En réponse à la demande : « ${demande} »`] : []),
      { button: { label: 'Ouvrir le dossier', url: link } },
      'Ce message est envoyé automatiquement par LexDoc.',
    ] }),
  };
}

/**
 * 4.6 — EXT-3 : nouvelle demande de documents (cabinet → client). TEXTE À VALIDER PAR LE CABINET.
 * Au nom du cabinet, vouvoiement, un seul bouton « Voir la demande » (vers l'espace client).
 */
function nouvelleDemande({ cabinet, client, demande, precisions, dossier, echeance, link }) {
  return {
    subject: `${cabinet} – Document demandé : « ${demande} »`,
    ...layout({ cabinet, blocks: [
      bonjour(client),
      `Dans le cadre de votre dossier${dossier ? ` « ${dossier} »` : ''}, nous avons besoin du document suivant :`,
      { list: [`${demande}`, ...(precisions ? [`Précisions : ${precisions}`] : []), ...(echeance ? [`À nous transmettre avant le ${echeance}`] : [])] },
      'Vous pouvez nous le transmettre directement depuis votre espace client sécurisé, depuis un ordinateur ou un téléphone (une photo suffit) :',
      { button: { label: 'Voir la demande', url: link } },
      'Pour toute question, répondez simplement à cet e-mail : votre message nous parviendra directement.',
      signature(cabinet),
    ] }),
  };
}

/** Relance d'une demande de document (cabinet → client), mise au même format échappé. */
function relanceDemande({ cabinet, client, demande, dossier, echeance }) {
  return {
    subject: `${cabinet} – Rappel : document demandé « ${demande} »`,
    ...layout({ cabinet, blocks: [
      bonjour(client),
      'Nous vous rappelons qu\'un document vous a été demandé dans le cadre de votre dossier :',
      { list: [`${demande}`, ...(dossier ? [`Dossier : ${dossier}`] : []), ...(echeance ? [`Date limite : ${echeance}`] : [])] },
      'Merci de nous le transmettre dans les meilleurs délais. Pour toute question, répondez simplement à cet e-mail.',
      signature(cabinet),
    ] }),
  };
}

/** Formulaire de complétude (lien sans mot de passe), au même format échappé. */
function formulaire({ cabinet, client, link, validity }) {
  return {
    subject: `${cabinet} – Informations à compléter pour votre dossier`,
    ...layout({ cabinet, blocks: [
      bonjour(client),
      `${cabinet} vous invite à compléter vos informations personnelles au moyen d'un formulaire en ligne sécurisé. Elles sont nécessaires au suivi de votre dossier.`,
      { button: { label: 'Compléter mes informations', url: link } },
      `Ce lien est valable ${validity}.`,
      signature(cabinet),
    ] }),
  };
}

module.exports = {
  esc, layout, dateLongue, clientSalutation,
  invitation, accesDisponible, relanceInvitation, documentsPartages, motDePasseOublie, alerteDepot, relanceDemande, formulaire, nouvelleDemande,
};
