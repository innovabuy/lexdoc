/**
 * EXT-1 — Réglages de l'extranet client.
 *
 * Chaque valeur par défaut applique la proposition du rapport EXT-A ; les décisions marquées « cabinet » sont
 * EN ATTENTE DE VALIDATION DU CABINET (voir ops/EXTRANET.md). Elles se règlent par variable d'environnement
 * (backend/.env puis `pm2 restart lexdoc-api`), sans redéploiement de code. Lues à chaque appel.
 */
function int(name, def, min, max) {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? def : parseInt(raw, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(n, min), max);
}
function list(name, def) {
  const raw = process.env[name];
  const v = raw === undefined || raw.trim() === '' ? def : raw;
  return v.split(',').map((x) => x.trim()).filter(Boolean);
}

module.exports = {
  /** D2 (cabinet) — rôles autorisés à inviter un client sur l'extranet. */
  inviteRoles: () => list('EXTRANET_INVITE_ROLES', 'ADMIN,LAWYER').map((r) => r.toUpperCase()),
  /** D3 (cabinet) — validité d'un lien d'invitation, en jours (renouvelé à chaque relance). */
  inviteValidityDays: () => int('EXTRANET_INVITE_VALIDITY_DAYS', 7, 1, 30),
  /** D4 (Jeff) — validité du lien « mot de passe oublié », en minutes. */
  resetValidityMinutes: () => int('EXTRANET_RESET_VALIDITY_MINUTES', 30, 5, 120),
  /** D4 (Jeff) — demandes « mot de passe oublié » par heure et par adresse. */
  resetMaxPerHour: () => int('EXTRANET_RESET_MAX_PER_HOUR', 3, 1, 20),
  /** D5 (Jeff) — durée de session du client. */
  sessionDuration: () => process.env.JWT_EXTRANET_EXPIRES_IN || '7d',
  /** D8 (cabinet) — délai après le dernier partage d'un dossier avant l'e-mail regroupé, en minutes. */
  shareEmailDelayMinutes: () => int('EXTRANET_SHARE_EMAIL_DELAY_MIN', 15, 0, 1440),
  /** D10 (cabinet) — relances d'invitation : jours après l'invitation. */
  reminderDays: () => list('EXTRANET_REMINDER_DAYS', '3,7,14').map((d) => parseInt(d, 10)).filter((d) => d > 0 && d <= 60).slice(0, 3), // D10 : 3 relances au plus
  /** D10 (cabinet) — jours d'envoi des relances (1 = lundi … 7 = dimanche), heure de Paris. */
  reminderWeekdays: () => list('EXTRANET_REMINDER_WEEKDAYS', '1,2,3,4,5').map((d) => parseInt(d, 10)),
  /** D10 (cabinet) — plage horaire d'envoi des relances [début, fin[, heure de Paris. */
  reminderHours: () => {
    const [a, b] = list('EXTRANET_REMINDER_HOURS', '9-18')[0].split('-').map((h) => parseInt(h, 10));
    return [Number.isFinite(a) ? a : 9, Number.isFinite(b) ? b : 18];
  },
  /** D17 (cabinet) — types de fichiers consultables dans le navigateur (aperçu). Les autres sont téléchargés. */
  previewMimeTypes: () => list('EXTRANET_PREVIEW_MIME', 'application/pdf,image/jpeg,image/png'),
  /** D6 (cabinet) — taille maximale d'un dépôt client, en Mo (le cabinet garde 50 Mo). */
  clientUploadMaxMb: () => int('EXTRANET_UPLOAD_MAX_MB', 20, 1, 45),
  /** D7 (Jeff) — nombre de fichiers qu'un client peut déposer par jour (heure de Paris), tous dossiers du cabinet confondus. */
  clientUploadDailyQuota: () => int('EXTRANET_UPLOAD_DAILY_QUOTA', 30, 1, 500),
  /** URL publique de l'extranet (liens des e-mails). */
  portalUrl: () => (process.env.CLIENT_PORTAL_URL || process.env.FRONTEND_URL || '').replace(/\/+$/, ''),
};
