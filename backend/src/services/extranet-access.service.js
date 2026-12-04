/**
 * EXT-1 — Accès extranet : invitation, jetons, relances, mot de passe.
 *
 *  - Jetons d'activation et de réinitialisation : seul leur HACHÉ (sha256) est stocké (D11). Le jeton en clair
 *    ne sort que dans le lien de l'e-mail.
 *  - Réinvitation (point 4) : un accès DÉJÀ ACTIF n'est jamais coupé (ni désactivé, ni mot de passe effacé).
 *  - Résultat de l'e-mail (point 5) : sent | disabled | failed, enregistré sur les accès et renvoyé à l'écran.
 *  - Relances d'invitation (point 6) : type `extranet_invitation`, J+3/J+7/J+14 (D10), annulées à l'activation.
 */
const crypto = require('crypto');
const prisma = require('../config/database');
const logger = require('../config/logger');
const cfg = require('../config/extranet');
const emailService = require('./email.service');
const timeline = require('./timeline.service');
const { clientSalutation } = require('./email-templates');

const REMINDER_TYPE = 'extranet_invitation';

const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('hex');

/** Messages affichés au cabinet selon le résultat de l'e-mail. */
const INVITATION_MESSAGES = {
  sent: (email) => `Invitation envoyée à ${email}.`,
  disabled: () => 'Accès créé, e-mail non envoyé : l\'envoi d\'e-mails n\'est pas encore configuré.',
  failed: (email, err) => `Accès créé, mais l'e-mail d'invitation à ${email} n'a pas pu être envoyé (${err || 'erreur inconnue'}). `
    + 'Réessayez plus tard.',
};

/** Règles du mot de passe client (identiques à l'activation). Renvoie un message d'erreur ou null. */
function passwordProblem(password) {
  if (typeof password !== 'string') return 'Mot de passe requis';
  if (password.length < 12) return 'Le mot de passe doit contenir au moins 12 caractères';
  if (!/[A-Z]/.test(password)) return 'Le mot de passe doit contenir au moins une majuscule';
  if (!/[a-z]/.test(password)) return 'Le mot de passe doit contenir au moins une minuscule';
  if (!/[0-9]/.test(password)) return 'Le mot de passe doit contenir au moins un chiffre';
  return null;
}

/** Nouveau jeton d'activation pour un accès non activé : retourne le jeton EN CLAIR (pour le lien). */
async function renewActivation(accessId, validityDays = cfg.inviteValidityDays(), tx = prisma) {
  const token = newToken();
  const tokenExpiresAt = new Date(Date.now() + validityDays * 24 * 3600 * 1000);
  await tx.clientAccess.update({
    where: { id: accessId },
    data: { activationTokenHash: hashToken(token), activationToken: null, tokenExpiresAt },
  });
  return token;
}

/** Retrouve un accès non activé par son jeton (haché), non expiré. */
function findByActivationToken(token) {
  if (!token || typeof token !== 'string') return null;
  return prisma.clientAccess.findFirst({
    where: { activationTokenHash: hashToken(token), tokenExpiresAt: { gt: new Date() }, isActivated: false },
    include: { folder: { include: { client: true, tenant: { select: { id: true, name: true, logo: true, primaryColor: true } } } } },
  });
}

const activationLink = (token) => `${cfg.portalUrl()}/extranet/activate/${token}`;
const loginLink = () => `${cfg.portalUrl()}/extranet/login`;

/** Programme les relances J+n d'invitation d'un client (annule les relances en attente précédentes). */
async function scheduleInvitationReminders({ tenantId, clientId, referenceId }) {
  await prisma.clientReminder.updateMany({
    where: { tenantId, clientId, type: REMINDER_TYPE, status: 'pending' },
    data: { status: 'cancelled' },
  });
  const now = Date.now();
  const days = cfg.reminderDays();
  for (let i = 0; i < days.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await prisma.clientReminder.create({ data: {
      tenantId, clientId, type: REMINDER_TYPE, referenceId: referenceId || null,
      scheduledAt: new Date(now + days[i] * 24 * 3600 * 1000), reminderNumber: i + 1, channel: 'email', status: 'pending',
    } });
  }
  return days.length;
}

/** Annule les relances d'invitation en attente d'un client (appelé à l'activation). */
function cancelInvitationReminders({ tenantId, clientId }) {
  return prisma.clientReminder.updateMany({
    where: { tenantId, clientId, type: REMINDER_TYPE, status: { in: ['pending', 'processing'] } },
    data: { status: 'cancelled' },
  });
}

/**
 * Invite un client sur une liste de dossiers (même cabinet).
 *  - accès absent : créé, non activé, nouveau jeton ;
 *  - accès non activé : nouveau jeton ;
 *  - accès ACTIF : inchangé (point 4).
 * Envoie UN e-mail : invitation (s'il reste un accès à activer) ou « espace disponible » (tout est déjà actif).
 * @returns {{ emailStatus, emailError, message, httpStatus, created, renewed, alreadyActive, activationUrl, remindersCreated }}
 */
async function inviteClient({ tenant, client, folders, email, userId }) {
  const to = String(email || '').trim().toLowerCase();
  const result = { created: 0, renewed: 0, alreadyActive: 0, linked: 0, activationUrl: null, remindersCreated: 0 };
  let firstToken = null;
  const touched = [];

  for (const folder of folders) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await prisma.clientAccess.findUnique({ where: { folderId_email: { folderId: folder.id, email: to } } });
    if (existing && existing.isActivated) { result.alreadyActive += 1; touched.push(existing.id); continue; }
    // Client déjà actif sur un autre dossier du même cabinet : le nouveau dossier lui est ouvert directement,
    // avec le même mot de passe (pas de second mot de passe à créer).
    if (client && client.id) {
      // eslint-disable-next-line no-await-in-loop
      const active = await prisma.clientAccess.findFirst({
        where: { email: to, isActivated: true, passwordHash: { not: null }, folder: { tenantId: tenant.id, clientId: client.id, deletedAt: null } },
        orderBy: { createdAt: 'asc' },
      });
      if (active) {
        const data = { isActivated: true, passwordHash: active.passwordHash, passwordVersion: active.passwordVersion, activationToken: null, activationTokenHash: null, tokenExpiresAt: null };
        // eslint-disable-next-line no-await-in-loop
        const linked = existing
          ? await prisma.clientAccess.update({ where: { id: existing.id }, data })
          : await prisma.clientAccess.create({ data: { folderId: folder.id, email: to, ...data } });
        result.alreadyActive += 1; result.linked = (result.linked || 0) + 1; touched.push(linked.id);
        continue;
      }
    }
    let accessId = existing && existing.id;
    if (!existing) {
      // eslint-disable-next-line no-await-in-loop
      const created = await prisma.clientAccess.create({ data: { folderId: folder.id, email: to } });
      accessId = created.id; result.created += 1;
    } else {
      result.renewed += 1;
    }
    // eslint-disable-next-line no-await-in-loop
    const token = await renewActivation(accessId);
    if (!firstToken) firstToken = token;
    touched.push(accessId);
  }

  const firstFolder = folders[0];
  const salutation = clientSalutation(client);
  let mail;
  if (firstToken) {
    result.activationUrl = activationLink(firstToken);
    mail = await emailService.sendClientInvitation({
      tenantId: tenant.id, to, client: salutation, folderTitle: firstFolder.title, activationLink: result.activationUrl, validityDays: cfg.inviteValidityDays(),
    });
  } else {
    mail = await emailService.sendClientAccessReady({ tenantId: tenant.id, to, client: salutation, folderTitle: firstFolder.title, loginLink: loginLink() });
  }

  await prisma.clientAccess.updateMany({
    where: { id: { in: touched } },
    data: { invitationEmailStatus: mail.status, invitationEmailError: mail.status === 'sent' ? null : mail.message, invitationEmailAt: new Date() },
  });

  if (firstToken && client && client.id) {
    result.remindersCreated = await scheduleInvitationReminders({ tenantId: tenant.id, clientId: client.id, referenceId: firstFolder.id });
  }

  const libelle = { sent: 'envoyée', disabled: 'NON envoyée (envoi d\'e-mails non configuré)', failed: 'NON envoyée (échec d\'envoi)' }[mail.status];
  await timeline.addEvent({
    folderId: firstFolder.id,
    type: mail.status === 'sent' ? 'extranet_invitation' : 'extranet_invitation_echec',
    description: `Invitation extranet ${libelle} à ${to}`,
    userId,
    metadata: { email: to, emailStatus: mail.status, clientId: client && client.id, created: result.created, renewed: result.renewed, alreadyActive: result.alreadyActive },
  });

  logger.info('Invitation extranet', { tenantId: tenant.id, emailStatus: mail.status, created: result.created, renewed: result.renewed, alreadyActive: result.alreadyActive });

  return {
    ...result,
    emailStatus: mail.status,
    emailError: mail.status === 'failed' ? mail.message : null,
    message: INVITATION_MESSAGES[mail.status](to, mail.message),
    httpStatus: mail.status === 'failed' ? 502 : 200,
  };
}

/** Réponse HTTP standard d'une invitation (200 envoyé / 200 avertissement désactivé / 502 échec). */
function sendInvitationResponse(res, outcome, extra = {}) {
  const data = { ...extra, emailStatus: outcome.emailStatus, created: outcome.created, renewed: outcome.renewed, alreadyActive: outcome.alreadyActive, remindersCreated: outcome.remindersCreated };
  if (outcome.httpStatus === 502) {
    return res.status(502).json({ success: false, error: { code: 'INVITATION_EMAIL_FAILED', message: outcome.message }, data });
  }
  return res.status(200).json({ success: true, message: outcome.message, warning: outcome.emailStatus === 'disabled', data });
}

/**
 * Applique un nouveau mot de passe à tous les accès du MÊME client, dans le MÊME cabinet, pour la même adresse
 * (multi-dossiers) ; incrémente la version du mot de passe (D12 : les sessions ouvertes deviennent invalides)
 * et efface tout jeton de réinitialisation.
 */
async function setPasswordForClient({ access, passwordHash }) {
  const where = { email: access.email, isActivated: true, folder: { tenantId: access.folder.tenantId, clientId: access.folder.clientId } };
  await prisma.clientAccess.updateMany({
    where,
    data: { passwordHash, passwordVersion: { increment: 1 }, resetTokenHash: null, resetTokenExpiresAt: null },
  });
  return prisma.clientAccess.findUnique({ where: { id: access.id }, include: { folder: { include: { client: true, tenant: { select: { id: true, name: true, logo: true, primaryColor: true } } } } } });
}

/** D2 (cabinet) — seuls les rôles configurés (par défaut ADMIN, LAWYER) peuvent inviter un client. */
function requireInviteRole(req, res, next) {
  const { ForbiddenError } = require('../utils/errors');
  const roles = cfg.inviteRoles();
  if (!req.user || !roles.includes(req.user.role)) {
    return next(new ForbiddenError('Invitation à l\'extranet réservée aux avocats et administrateurs du cabinet'));
  }
  return next();
}

module.exports = {
  requireInviteRole,
  REMINDER_TYPE, INVITATION_MESSAGES, hashToken, newToken, passwordProblem, renewActivation, findByActivationToken,
  activationLink, loginLink, scheduleInvitationReminders, cancelInvitationReminders, inviteClient, sendInvitationResponse, setPasswordForClient,
};
