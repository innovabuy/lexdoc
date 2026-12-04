/**
 * Envoi des e-mails — EXT-1.
 *
 * UNE SEULE PORTE D'ENVOI : `deliver()`. Tout e-mail de l'application y passe et y est journalisé (email_logs).
 *
 * UN SEUL RELAIS SMTP, configuré par le cabinet (ops/EXTRANET.md) : Scaleway Transactional Email
 * (smtp.tem.scaleway.com, avec identifiant) ou relais SMTP Google Workspace (smtp-relay.gmail.com, authentifié
 * par l'adresse IP du serveur, sans identifiant). L'ancien envoi par un compte Gmail personnel est RETIRÉ ;
 * les anciennes variables SMTP_* ne sont plus lues. Aucun repli vers une autre configuration.
 *
 *   EMAIL_SENDING_ENABLED=true   (posé EN DERNIER, après vérification du domaine et envoi de test)
 *   EMAIL_SMTP_HOST              (obligatoire)
 *   EMAIL_SMTP_PORT              (587 par défaut, STARTTLS ; 465 = TLS direct)
 *   EMAIL_SMTP_USER / EMAIL_SMTP_PASSWORD   (facultatifs ; si l'un est renseigné, les deux sont exigés)
 *   EMAIL_FROM_ADDRESS           (obligatoire, adresse e-mail valide)
 *   EMAIL_FROM_NAME              (facultatif ; repli : nom du cabinet)
 * Envoi DÉSACTIVÉ tant que ces conditions ne sont pas réunies : rien ne part, l'e-mail est journalisé
 * « DISABLED / non envoyé : envoi désactivé » et l'appelant reçoit { status: 'disabled' }.
 *
 * TLS toujours vérifié. Reply-To : e-mail du cabinet (tenant).
 */
const nodemailer = require('nodemailer');
const fs = require('fs').promises;
const path = require('path');
const handlebars = require('handlebars');
const prisma = require('../config/database');
const logger = require('../config/logger');
const tpl = require('./email-templates');

const MSG_DISABLED = 'non envoyé : envoi désactivé';
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const v = (env, k) => (env[k] || '').trim();

/** État de la configuration d'envoi. Ne renvoie que des NOMS de variables, jamais de valeur. */
function emailConfigStatus(env = process.env) {
  const reasons = [];
  if (v(env, 'EMAIL_SENDING_ENABLED') !== 'true') reasons.push('EMAIL_SENDING_ENABLED n\'est pas « true »');
  if (!HOST_RE.test(v(env, 'EMAIL_SMTP_HOST'))) reasons.push('EMAIL_SMTP_HOST absent ou invalide');
  const port = v(env, 'EMAIL_SMTP_PORT');
  if (port && !/^\d{2,5}$/.test(port)) reasons.push('EMAIL_SMTP_PORT invalide');
  const user = v(env, 'EMAIL_SMTP_USER');
  const pass = v(env, 'EMAIL_SMTP_PASSWORD');
  if (!!user !== !!pass) reasons.push('EMAIL_SMTP_USER et EMAIL_SMTP_PASSWORD : renseigner les deux ou aucun');
  if (!EMAIL_RE.test(v(env, 'EMAIL_FROM_ADDRESS'))) reasons.push('EMAIL_FROM_ADDRESS absente ou invalide');
  return { enabled: reasons.length === 0, reasons, authenticated: !!(user && pass) };
}

class EmailService {
  constructor() {
    this._transporter = null;
    this._transportKey = null;
  }

  /** Transport SMTP unique (créé à la demande, recréé si la configuration change). TLS toujours vérifié. */
  transport() {
    const host = v(process.env, 'EMAIL_SMTP_HOST');
    const port = parseInt(v(process.env, 'EMAIL_SMTP_PORT') || '587', 10);
    const user = v(process.env, 'EMAIL_SMTP_USER');
    const key = [host, port, user].join('|');
    if (!this._transporter || this._transportKey !== key) {
      this._transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        requireTLS: port !== 465,
        ...(user ? { auth: { user, pass: v(process.env, 'EMAIL_SMTP_PASSWORD') } } : {}),
        tls: { rejectUnauthorized: true, servername: host },
      });
      this._transportKey = key;
    }
    return this._transporter;
  }

  status() { return emailConfigStatus(); }

  async _log({ to, subject, template, status, errorMessage, notificationId, tenantId }) {
    if (!tenantId) { logger.warn('email_logs : envoi sans cabinet, non journalisé', { template }); return; }
    try {
      await prisma.emailLog.create({ data: {
        to: String(to).slice(0, 320), subject: String(subject).slice(0, 500), template, status,
        errorMessage: errorMessage ? String(errorMessage).slice(0, 1000) : null, notificationId: notificationId || null, tenantId,
      } });
    } catch (e) { logger.error('email_logs : écriture impossible', { error: e.message, template }); }
  }

  /**
   * Porte d'envoi unique. Ne lève jamais : renvoie { status: 'sent' | 'disabled' | 'failed', message, error? }.
   * @param tenantId cabinet au nom duquel l'e-mail part (nom affiché + Reply-To + journal)
   */
  async deliver({ tenantId, to, subject, html, text, template, notificationId }) {
    const tenant = tenantId
      ? await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, email: true } }).catch(() => null)
      : null;
    const cfg = emailConfigStatus();
    if (!cfg.enabled) {
      await this._log({ to, subject, template, status: 'DISABLED', errorMessage: MSG_DISABLED, notificationId, tenantId });
      logger.info('E-mail non envoyé : envoi désactivé', { template, reasons: cfg.reasons });
      return { status: 'disabled', message: MSG_DISABLED };
    }
    if (!EMAIL_RE.test(String(to || ''))) {
      await this._log({ to: to || '(vide)', subject, template, status: 'FAILED', errorMessage: 'adresse du destinataire invalide', notificationId, tenantId });
      return { status: 'failed', message: 'adresse du destinataire invalide', error: 'adresse du destinataire invalide' };
    }
    const replyTo = tenant && EMAIL_RE.test(tenant.email || '') ? tenant.email : undefined;
    try {
      await this.transport().sendMail({
        from: { name: v(process.env, 'EMAIL_FROM_NAME') || (tenant && tenant.name) || 'Espace client', address: v(process.env, 'EMAIL_FROM_ADDRESS') },
        replyTo,
        to,
        subject,
        html,
        text,
      });
      await this._log({ to, subject, template, status: 'SENT', notificationId, tenantId });
      return { status: 'sent', message: 'envoyé' };
    } catch (e) {
      const msg = (e && (e.response || e.message)) ? String(e.response || e.message).replace(/\s+/g, ' ').slice(0, 300) : 'erreur inconnue';
      await this._log({ to, subject, template, status: 'FAILED', errorMessage: msg, notificationId, tenantId });
      logger.error('E-mail en échec', { template, error: msg });
      return { status: 'failed', message: msg, error: msg };
    }
  }

  async _tenantName(tenantId) {
    const t = tenantId ? await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }).catch(() => null) : null;
    return (t && t.name) || 'Votre cabinet';
  }

  // --------------------------------------------------------------------------------------------
  // Modèles handlebars (signatures) — {{ }} échappe les valeurs.
  // --------------------------------------------------------------------------------------------
  async sendEmail(to, subject, template, data, tenantId) {
    const templateContent = await fs.readFile(path.join(__dirname, '../templates', `${template}.html`), 'utf-8');
    const html = handlebars.compile(templateContent)(data);
    return this.deliver({ tenantId, to, subject, html, template });
  }

  async sendSignatureInvitation(signature, document) {
    return this.sendEmail(signature.signerEmail, 'Document en attente de signature', 'signature-invitation', {
      signerName: signature.signerName, documentName: document.name, signatureUrl: signature.signatureUrl, deadline: document.signatureDeadline,
    }, document.tenantId);
  }

  async sendSignatureReminder(signature, document, reminderNumber, options = {}) {
    const n = Math.min(reminderNumber, 3);
    const subjects = {
      1: `Rappel : Document "${document.name}" en attente de signature`,
      2: `2e rappel : Document "${document.name}" - Action requise`,
      3: `URGENT - Dernier rappel : Document "${document.name}"`,
    };
    return this.sendEmail(signature.signerEmail, subjects[n], `signature-reminder-${n}`, {
      signerName: signature.signerName, documentName: document.name, folderName: options.folderName || document.folder?.title,
      signatureUrl: signature.signatureUrl, reminderNumber, tenantName: options.tenantName || document.tenant?.name || 'Votre cabinet', unsubscribeUrl: options.unsubscribeUrl || '#',
    }, options.tenantId || document.tenantId);
  }

  async sendTrackingReminder({ recipientEmail, recipientName, documentName, folderName, signatureUrl, reminderNumber, tenantName, tenantId }) {
    const n = Math.min(reminderNumber, 3);
    const subjects = {
      1: `Rappel : Document "${documentName}" en attente de signature`,
      2: `2e rappel : Document "${documentName}" - Action requise`,
      3: `URGENT - Dernier rappel : Document "${documentName}"`,
    };
    return this.sendEmail(recipientEmail, subjects[n], `signature-reminder-${n}`, {
      signerName: recipientName, documentName, folderName, signatureUrl, reminderNumber, tenantName: tenantName || 'Votre cabinet', unsubscribeUrl: '#',
    }, tenantId);
  }

  // --------------------------------------------------------------------------------------------
  // Extranet client (textes « à valider par le cabinet » : services/email-templates.js)
  // --------------------------------------------------------------------------------------------
  async sendClientInvitation({ tenantId, to, client, folderTitle, activationLink, validityDays }) {
    const m = tpl.invitation({ cabinet: await this._tenantName(tenantId), client, dossier: folderTitle, link: activationLink, validityDays });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'extranet-invitation' });
  }

  async sendClientAccessReady({ tenantId, to, client, folderTitle, loginLink }) {
    const m = tpl.accesDisponible({ cabinet: await this._tenantName(tenantId), client, dossier: folderTitle, link: loginLink });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'extranet-acces-disponible' });
  }

  async sendInvitationReminder({ tenantId, to, client, invitedAt, activationLink, validityDays }) {
    const m = tpl.relanceInvitation({ cabinet: await this._tenantName(tenantId), client, invitedAt, link: activationLink, validityDays });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'extranet-relance-invitation' });
  }

  async sendDocumentsShared({ tenantId, to, client, folderTitle, documents, portalLink }) {
    const m = tpl.documentsPartages({ cabinet: await this._tenantName(tenantId), client, dossier: folderTitle, documents, link: portalLink });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'extranet-documents-partages' });
  }

  async sendPasswordReset({ tenantId, to, resetLink, validityMinutes }) {
    const m = tpl.motDePasseOublie({ cabinet: await this._tenantName(tenantId), link: resetLink, validityMinutes });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'extranet-mot-de-passe-oublie' });
  }

  async sendDepositAlert({ tenantId, to, client, reference, folderTitle, files, requestTitle, folderLink }) {
    const m = tpl.alerteDepot({ client, reference, dossier: folderTitle, fichiers: files, demande: requestTitle, link: folderLink });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'extranet-alerte-depot' });
  }

  /** EXT-3 — nouvelle demande de documents (texte 4.6, à valider par le cabinet). */
  async sendDocumentRequestCreated({ tenantId, to, client, requestTitle, description, folderTitle, dueDate, link }) {
    const m = tpl.nouvelleDemande({ cabinet: await this._tenantName(tenantId), client, demande: requestTitle, precisions: description, dossier: folderTitle, echeance: dueDate, link });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'extranet-nouvelle-demande' });
  }

  async sendDocumentRequestReminder({ tenantId, to, clientName, requestTitle, folderTitle, dueDate }) {
    const m = tpl.relanceDemande({ cabinet: await this._tenantName(tenantId), client: clientName, demande: requestTitle, dossier: folderTitle, echeance: dueDate });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'relance-demande-document' });
  }

  async sendFormCompletionEmail({ tenantId, to, clientName, formLink, expiresIn }) {
    const m = tpl.formulaire({ cabinet: await this._tenantName(tenantId), client: clientName, link: formLink, validity: expiresIn });
    return this.deliver({ tenantId, to, subject: m.subject, html: m.html, text: m.text, template: 'formulaire-client' });
  }
}

const instance = new EmailService();
module.exports = instance;
module.exports.emailConfigStatus = emailConfigStatus;
module.exports.MSG_DISABLED = MSG_DISABLED;
