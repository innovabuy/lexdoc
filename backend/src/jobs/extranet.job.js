/**
 * EXT-1 — Tâches planifiées de l'extranet client (toutes les 15 minutes).
 *
 * 1. E-mail regroupé de partage (point 2, D8) : quand le cabinet partage des documents d'un dossier, UN e-mail
 *    par client, envoyé `EXTRANET_SHARE_EMAIL_DELAY_MIN` (15) minutes après le DERNIER partage du dossier,
 *    listant les documents. Les documents partagés AVANT EXT-1 n'ont pas de date de partage : aucun envoi
 *    rétroactif. Un lot traité est marqué même si l'envoi est désactivé : pas de rafale à l'activation de Scaleway.
 * 2. Relances d'invitation (point 6, D10) : J+3, J+7, J+14, du lundi au vendredi, 9 h–18 h heure de Paris,
 *    arrêtées dès l'activation. Chaque relance contient un NOUVEAU lien (jeton renouvelé, D3).
 *
 * Chaque relance est « réservée » (pending → processing) avant traitement : deux exécutions simultanées
 * ne l'envoient jamais deux fois.
 */
const cron = require('node-cron');
const prisma = require('../config/database');
const logger = require('../config/logger');
const cfg = require('../config/extranet');
const emailService = require('../services/email.service');
const extranetAccess = require('../services/extranet-access.service');
const timeline = require('../services/timeline.service');
const { clientSalutation } = require('../services/email-templates');

const PARIS_PARTS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
const WEEKDAY = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Vrai si `date` tombe dans la plage d'envoi des relances (jours et heures, heure de Paris). */
function inReminderWindow(date = new Date()) {
  const parts = Object.fromEntries(PARIS_PARTS.formatToParts(date).map((p) => [p.type, p.value]));
  const day = WEEKDAY[parts.weekday];
  const hour = parseInt(parts.hour, 10);
  const [from, to] = cfg.reminderHours();
  return cfg.reminderWeekdays().includes(day) && hour >= from && hour < to;
}

/** 1. E-mails regroupés de partage. */
async function runShareDigest(now = new Date()) {
  const delayMs = cfg.shareEmailDelayMinutes() * 60000;
  const docs = await prisma.document.findMany({
    where: { visibleExtranet: true, deletedAt: null, extranetSharedAt: { not: null }, extranetNotifiedAt: null, folder: { deletedAt: null } },
    select: { id: true, name: true, originalName: true, folderId: true, tenantId: true, extranetSharedAt: true },
    orderBy: { extranetSharedAt: 'asc' },
  });
  const byFolder = new Map();
  for (const d of docs) {
    if (!byFolder.has(d.folderId)) byFolder.set(d.folderId, []);
    byFolder.get(d.folderId).push(d);
  }

  const summary = { folders: 0, emails: 0, statuses: {} };
  for (const [folderId, list] of byFolder) {
    const last = Math.max(...list.map((d) => new Date(d.extranetSharedAt).getTime()));
    if (now.getTime() - last < delayMs) continue; // le cabinet partage peut-être encore : on attend.

    // Réservation du lot : seuls les documents encore non traités sont pris (exécutions concurrentes).
    // eslint-disable-next-line no-await-in-loop
    const claim = await prisma.document.updateMany({
      where: { id: { in: list.map((d) => d.id) }, extranetNotifiedAt: null, visibleExtranet: true },
      data: { extranetNotifiedAt: now },
    });
    if (claim.count === 0) continue;
    summary.folders += 1;

    // eslint-disable-next-line no-await-in-loop
    const folder = await prisma.folder.findUnique({ where: { id: folderId }, include: { client: true } });
    // eslint-disable-next-line no-await-in-loop
    const accesses = await prisma.clientAccess.findMany({ where: { folderId, isActivated: true }, select: { email: true } });
    const emails = [...new Set(accesses.map((a) => a.email))];
    const names = list.map((d) => d.name || d.originalName);
    const results = [];
    for (const to of emails) {
      // eslint-disable-next-line no-await-in-loop
      const mail = await emailService.sendDocumentsShared({
        tenantId: folder.tenantId, to, client: clientSalutation(folder.client), folderTitle: folder.title, documents: names,
        portalLink: `${cfg.portalUrl()}/extranet/login`,
      });
      results.push(mail.status);
      summary.emails += 1;
      summary.statuses[mail.status] = (summary.statuses[mail.status] || 0) + 1;
    }
    const sent = results.filter((r) => r === 'sent').length;
    // eslint-disable-next-line no-await-in-loop
    await timeline.addEvent({
      folderId,
      type: 'extranet_partage_email',
      description: emails.length === 0
        ? `${names.length} document(s) partagé(s) : aucun e-mail (le client n'a pas d'espace client actif sur ce dossier)`
        : `${names.length} document(s) partagé(s) : e-mail au client ${sent === emails.length ? 'envoyé' : 'NON envoyé'}`
          + (sent === emails.length ? '' : ` (${results.includes('disabled') ? 'envoi d\'e-mails non configuré' : 'échec d\'envoi'})`),
      metadata: { documents: list.map((d) => d.id), emailStatuses: results },
    });
  }
  return summary;
}

/** 2. Relances d'invitation. */
async function runInvitationReminders(now = new Date()) {
  const summary = { processed: 0, cancelled: 0, sent: 0, not_sent: 0, failed: 0, outsideWindow: false };
  if (!inReminderWindow(now)) { summary.outsideWindow = true; return summary; }

  const due = await prisma.clientReminder.findMany({
    where: { type: extranetAccess.REMINDER_TYPE, status: 'pending', scheduledAt: { lte: now } },
    orderBy: { scheduledAt: 'asc' },
    take: 200,
  });
  for (const r of due) {
    // eslint-disable-next-line no-await-in-loop
    const claim = await prisma.clientReminder.updateMany({ where: { id: r.id, status: 'pending' }, data: { status: 'processing' } });
    if (claim.count === 0) continue;
    summary.processed += 1;
    let status = 'failed';
    try {
      // eslint-disable-next-line no-await-in-loop
      const pending = await prisma.clientAccess.findMany({
        where: { isActivated: false, folder: { tenantId: r.tenantId, clientId: r.clientId, deletedAt: null } },
        include: { folder: { include: { client: true } } },
        orderBy: { createdAt: 'asc' },
      });
      if (pending.length === 0) {
        status = 'cancelled'; // client activé (ou plus d'accès en attente) : la relance n'a plus d'objet
      } else {
        const byEmail = new Map();
        for (const a of pending) {
          if (!byEmail.has(a.email)) byEmail.set(a.email, []);
          byEmail.get(a.email).push(a);
        }
        const outcomes = [];
        for (const [to, list] of byEmail) {
          let firstToken = null;
          for (const a of list) {
            // eslint-disable-next-line no-await-in-loop
            const tok = await extranetAccess.renewActivation(a.id);
            if (!firstToken) firstToken = tok;
          }
          // eslint-disable-next-line no-await-in-loop
          const mail = await emailService.sendInvitationReminder({
            tenantId: r.tenantId, to, client: clientSalutation(list[0].folder.client), invitedAt: r.createdAt,
            activationLink: extranetAccess.activationLink(firstToken), validityDays: cfg.inviteValidityDays(),
          });
          outcomes.push(mail.status);
          // eslint-disable-next-line no-await-in-loop
          await timeline.addEvent({
            folderId: list[0].folderId,
            type: mail.status === 'sent' ? 'extranet_relance' : 'extranet_relance_echec',
            description: `Relance d'invitation n° ${r.reminderNumber} ${mail.status === 'sent' ? 'envoyée' : 'NON envoyée'} à ${to}`
              + (mail.status === 'disabled' ? ' (envoi d\'e-mails non configuré)' : mail.status === 'failed' ? ' (échec d\'envoi)' : ''),
            metadata: { reminderId: r.id, emailStatus: mail.status },
          });
        }
        if (outcomes.every((o) => o === 'sent')) status = 'sent';
        else if (outcomes.includes('failed')) status = 'failed';
        else status = 'not_sent';
      }
    } catch (e) {
      logger.error('Relance d\'invitation extranet en erreur', { reminderId: r.id, error: e.message });
      status = 'failed';
    }
    // eslint-disable-next-line no-await-in-loop
    await prisma.clientReminder.update({ where: { id: r.id }, data: { status, sentAt: status === 'sent' ? new Date() : null } });
    summary[status] = (summary[status] || 0) + 1;
  }
  return summary;
}

async function runOnce(now = new Date()) {
  const share = await runShareDigest(now).catch((e) => { logger.error('Extranet : e-mails de partage en erreur', { error: e.message }); return null; });
  const reminders = await runInvitationReminders(now).catch((e) => { logger.error('Extranet : relances en erreur', { error: e.message }); return null; });
  if ((share && share.folders) || (reminders && reminders.processed)) logger.info('Extranet job', { share, reminders });
  return { share, reminders };
}

let task = null;
function start() {
  if (task) return;
  let running = false;
  task = cron.schedule('*/15 * * * *', async () => {
    if (running) return;
    running = true;
    try { await runOnce(); } finally { running = false; }
  });
  logger.info('Extranet job scheduled every 15 minutes');
}

module.exports = { start, runOnce, runShareDigest, runInvitationReminders, inReminderWindow };
