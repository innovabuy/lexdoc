/**
 * EXT-2 (points 9 et 10) — Dépôt de pièces par le client depuis l'extranet, et alerte au cabinet.
 *
 * Mêmes garanties que le dépôt du cabinet :
 *   - type RÉEL du fichier (signature) + extension cohérente (D6 : PDF, JPEG, PNG, HEIC, Word, ODT) → 415 sinon ;
 *   - taille D6 (20 Mo par défaut) → 413 (contrôlée par multer, voir routes/extranet.routes.js) ;
 *   - chiffrement au repos (AES-256-GCM, comme le cabinet) ;
 *   - clé de stockage = identifiant + extension ASCII, nom d'origine exact en base (EXT-1 B).
 * Quota D7 : N fichiers par jour (heure de Paris) et par client, tous dossiers du cabinet → 429.
 * Le dossier doit appartenir à CE client dans CE cabinet, avec un accès extranet ACTIVÉ → 404 sinon.
 * Alerte D9 : cloche + e-mail au créateur du dossier et aux administrateurs actifs du cabinet. L'e-mail suit
 * la règle EXT-1 (journalisé « non envoyé » tant que l'envoi n'est pas configuré) ; une alerte en échec
 * n'annule jamais le dépôt.
 */
const prisma = require('../config/database');
const logger = require('../config/logger');
const storageService = require('./storage.service');
const notificationService = require('./notification.service');
const emailService = require('./email.service');
const timeline = require('./timeline.service');
const extranetCfg = require('../config/extranet');
const { AppError, NotFoundError, BadRequestError, ConflictError } = require('../utils/errors');
const { checkClientUpload, CLIENT_ALLOWED_LABEL } = require('../utils/file-type');
const { buildObjectKey, decodeUploadName } = require('../utils/storage-names');

/** Début du jour courant à Paris, en instant UTC. */
function startOfParisDay(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const parisAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = parisAsUtc - Math.floor(now.getTime() / 1000) * 1000; // décalage Paris − UTC
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset);
}

/** Accès extranet ACTIVÉ de ce client sur ce dossier de ce cabinet ; 404 sinon (on ne révèle rien). */
async function findClientFolderAccess(identity, folderId) {
  if (typeof folderId !== 'string' || !folderId) throw new NotFoundError('Dossier introuvable');
  const access = await prisma.clientAccess.findFirst({
    where: { folderId, isActivated: true, folder: { tenantId: identity.tenantId, clientId: identity.clientId, deletedAt: null } },
    include: { folder: { select: { id: true, reference: true, title: true, createdById: true, clientId: true, tenantId: true, client: { select: { firstName: true, lastName: true, companyName: true, type: true } } } } },
  });
  if (!access) throw new NotFoundError('Dossier introuvable');
  return access;
}

/** Demande EN ATTENTE d'un dossier de ce client (accès activé) ; 404 hors périmètre, 409 si déjà traitée. */
async function findClientRequest(identity, requestId) {
  if (typeof requestId !== 'string' || !requestId) throw new NotFoundError('Demande introuvable');
  const request = await prisma.documentRequest.findFirst({
    where: {
      id: requestId,
      tenantId: identity.tenantId,
      folder: { tenantId: identity.tenantId, clientId: identity.clientId, deletedAt: null, clientAccesses: { some: { isActivated: true } } },
    },
  });
  if (!request) throw new NotFoundError('Demande introuvable');
  if (request.status !== 'PENDING') throw new ConflictError('Cette demande a déjà été traitée ou n\'est plus active.', 'REQUEST_NOT_PENDING');
  return request;
}

async function countTodayUploads(identity) {
  return prisma.document.count({
    where: {
      tenantId: identity.tenantId,
      createdAt: { gte: startOfParisDay() },
      uploadedByClientAccess: { folder: { tenantId: identity.tenantId, clientId: identity.clientId } },
    },
  });
}

function clientDisplayName(client) {
  if (!client) return 'Le client';
  if (client.type === 'COMPANY' && client.companyName) return client.companyName;
  return [client.firstName, client.lastName].filter(Boolean).join(' ') || client.companyName || 'Le client';
}

/** Alerte D9 : cloche + e-mail (créateur du dossier + administrateurs actifs). Ne lève jamais. */
async function alertCabinet({ folder, tenantId, document, request }) {
  const summary = { recipients: 0, emails: {} };
  try {
    const admins = await prisma.user.findMany({ where: { tenantId, role: 'ADMIN', isActive: true }, select: { id: true } });
    const ids = [...new Set([folder.createdById, ...admins.map((a) => a.id)].filter(Boolean))];
    const users = await prisma.user.findMany({ where: { id: { in: ids }, tenantId, isActive: true }, select: { id: true, email: true } });
    const client = clientDisplayName(folder.client);
    const type = request ? 'DOCUMENT_REQUEST_FULFILLED' : 'DOCUMENT_UPLOADED';
    const link = `/dossiers/${folder.id}`;
    const portal = (process.env.FRONTEND_URL || '').replace(/\/+$/, '');
    for (const u of users) {
      summary.recipients += 1;
      try {
        // eslint-disable-next-line no-await-in-loop
        const notif = await notificationService.create({
          userId: u.id,
          tenantId,
          type,
          title: request ? 'Réponse du client à une demande' : 'Pièce déposée par le client',
          message: `${client} a déposé « ${document.originalName} » dans le dossier ${folder.reference || ''}${request ? ` (demande « ${request.title} »)` : ''}.`,
          entityType: 'Document',
          entityId: document.id,
          link,
          sendEmail: false, // e-mail dédié ci-dessous (modèle « alerte de dépôt »)
        });
        // eslint-disable-next-line no-await-in-loop
        const prefs = await notificationService.getUserPreferences(u.id);
        if (!notificationService.shouldSendEmail(type, prefs)) { summary.emails.preference = (summary.emails.preference || 0) + 1; continue; }
        // eslint-disable-next-line no-await-in-loop
        const r = await emailService.sendDepositAlert({
          tenantId, to: u.email, client, reference: folder.reference || '', folderTitle: folder.title || '',
          files: [document.originalName], requestTitle: request ? request.title : null, folderLink: `${portal}${link}`,
        });
        summary.emails[r.status] = (summary.emails[r.status] || 0) + 1;
        if (r.status === 'sent') {
          // eslint-disable-next-line no-await-in-loop
          await prisma.notification.update({ where: { id: notif.id }, data: { emailSent: true, emailSentAt: new Date() } });
        }
      } catch (e) {
        summary.emails.error = (summary.emails.error || 0) + 1;
        logger.error('EXT-2 alerte de dépôt : échec pour un destinataire', { error: e.message, documentId: document.id });
      }
    }
  } catch (e) {
    logger.error('EXT-2 alerte de dépôt : échec', { error: e.message, documentId: document.id });
  }
  return summary;
}

/**
 * Dépôt d'une pièce par le client. `requestId` facultatif (réponse à une demande du cabinet).
 * Erreurs : 400 (pas de fichier), 404 (hors périmètre), 409 (demande déjà traitée), 415 (type), 429 (quota).
 */
async function depositClientFile({ identity, folderId, requestId, file, notes, ip, userAgent }) {
  const request = requestId ? await findClientRequest(identity, requestId) : null;
  const access = await findClientFolderAccess(identity, request ? request.folderId : folderId);
  const { folder } = access;

  if (!file || !file.buffer || !file.size) throw new BadRequestError('Aucun fichier reçu. Choisissez un fichier à transmettre.', 'NO_FILE');
  const originalName = decodeUploadName(file.originalname || 'piece');
  const check = checkClientUpload(file.buffer, originalName);
  if (!check.ok) {
    logger.warn('EXT-2 dépôt client refusé (type)', { detected: check.kind, ext: check.ext, tenantId: identity.tenantId, accessId: access.id });
    throw new AppError(`Ce type de fichier n'est pas accepté. Formats acceptés : ${CLIENT_ALLOWED_LABEL}.`, 415, 'UNSUPPORTED_FILE_TYPE');
  }

  const quota = extranetCfg.clientUploadDailyQuota();
  if (await countTodayUploads(identity) >= quota) {
    throw new AppError(`Vous avez atteint la limite de ${quota} fichiers transmis aujourd'hui. Vous pourrez en transmettre d'autres demain, ou contactez le cabinet.`, 429, 'DAILY_UPLOAD_LIMIT');
  }

  const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 2000) : '';
  const objectKey = buildObjectKey(identity.tenantId, 'documents', originalName);
  const uploaded = await storageService.uploadFile(file.buffer, objectKey, { mimeType: check.mimeType }, true);

  const document = await prisma.document.create({
    data: {
      name: originalName,
      description: cleanNotes || null,
      type: 'OTHER',
      tags: [],
      filename: objectKey.split('/').pop(),
      originalName,
      mimeType: check.mimeType,
      size: BigInt(file.size),
      checksum: uploaded.checksum,
      bucketName: uploaded.bucket,
      objectKey: uploaded.objectKey,
      isEncrypted: uploaded.isEncrypted,
      folderId: folder.id,
      tenantId: identity.tenantId,
      createdById: folder.createdById, // champ obligatoire (utilisateur du cabinet) : le responsable du dossier
      uploadedByClientAccessId: access.id, // l'auteur réel : le client
      visibleExtranet: false, // le cabinet décide ensuite de le partager ou non
      status: 'DRAFT',
    },
  });
  if (uploaded.isEncrypted) {
    await prisma.$executeRaw`
      UPDATE documents
      SET checksum = ${uploaded.checksum || ''} || '|' || ${uploaded.iv || ''} || '|' || ${uploaded.authTag || ''}
      WHERE id = ${document.id}
    `;
  }

  let requestCompleted = false;
  if (request) {
    const upd = await prisma.documentRequest.updateMany({
      where: { id: request.id, status: 'PENDING' },
      data: { status: 'COMPLETED', responseDocumentId: document.id, responseDate: new Date(), responseNotes: cleanNotes || null },
    });
    requestCompleted = upd.count === 1;
  }

  await prisma.auditLog.create({
    data: {
      action: 'DOCUMENT_UPLOADED_BY_CLIENT',
      entityType: 'Document',
      entityId: document.id,
      userId: null,
      tenantId: identity.tenantId,
      ipAddress: ip || null,
      userAgent: userAgent || null,
      metadata: { clientAccessId: access.id, folderId: folder.id, requestId: request ? request.id : null, size: file.size, mimeType: check.mimeType },
    },
  });
  await timeline.addEvent({
    folderId: folder.id,
    type: request ? 'extranet_reponse_demande' : 'extranet_depot_client',
    description: request
      ? `${clientDisplayName(folder.client)} a répondu à la demande « ${request.title} » : « ${originalName} »`
      : `${clientDisplayName(folder.client)} a déposé « ${originalName} »`,
    documentId: document.id,
    metadata: { clientAccessId: access.id, requestId: request ? request.id : null, size: file.size },
  });

  const alert = await alertCabinet({ folder, tenantId: identity.tenantId, document: { id: document.id, originalName }, request });

  return {
    document: { id: document.id, name: originalName, originalName, mimeType: check.mimeType, size: file.size, createdAt: document.createdAt },
    request: request ? { id: request.id, status: requestCompleted ? 'COMPLETED' : request.status } : null,
    alert,
  };
}

module.exports = { depositClientFile, findClientFolderAccess, startOfParisDay, countTodayUploads, alertCabinet };
