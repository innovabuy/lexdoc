/**
 * Document Request Routes
 *
 * Manage document requests to clients
 */

const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { enforceTenant } = require('../middleware/tenant');
const { successResponse, paginatedResponse } = require('../utils/response');
const { NotFoundError, BadRequestError } = require('../utils/errors');
const { parsePaginationParams } = require('../utils/helpers');
const logger = require('../config/logger');

router.use(authenticate);
router.use(enforceTenant);

const emailService = require('../services/email.service');
const timeline = require('../services/timeline.service');
const extranetCfg = require('../config/extranet');
const { clientSalutation, dateLongue } = require('../services/email-templates');

/**
 * EXT-3 — Prévient le client d'une nouvelle demande (texte 4.6, « à valider par le cabinet »).
 * Destinataires : les adresses des accès extranet ACTIVÉS du dossier (sinon le client ne pourrait pas répondre).
 * Même règle qu'EXT-1 : tant que l'envoi n'est pas configuré, journalisé « non envoyé ». Ne lève jamais :
 * la demande est créée dans tous les cas, l'écran indique ce qui s'est passé.
 */
async function notifyClientOfRequest({ tenantId, folderId, request, userId }) {
  const created = 'Demande créée.';
  try {
    const folder = await prisma.folder.findFirst({
      where: { id: folderId, tenantId },
      select: { id: true, title: true, client: { select: { type: true, civilite: true, firstName: true, lastName: true, companyName: true } }, clientAccesses: { where: { isActivated: true }, select: { email: true } } },
    });
    const emails = [...new Set((folder?.clientAccesses || []).map((a) => a.email).filter(Boolean))];
    if (!emails.length) {
      return { status: 'no_access', message: created, warning: 'Demande créée. Le client n\'a pas d\'espace client activé sur ce dossier : il n\'a pas été prévenu par e-mail.' };
    }
    const link = `${extranetCfg.portalUrl()}/extranet/folders/${folderId}`;
    const results = [];
    for (const to of emails) {
      // eslint-disable-next-line no-await-in-loop
      results.push(await emailService.sendDocumentRequestCreated({
        tenantId, to, client: clientSalutation(folder.client), requestTitle: request.title, description: request.description,
        folderTitle: folder.title, dueDate: request.dueDate ? dateLongue(request.dueDate) : null, link,
      }));
    }
    const status = results.every((r) => r.status === 'sent') ? 'sent' : results.some((r) => r.status === 'failed') ? 'failed' : 'disabled';
    const text = {
      sent: `e-mail envoyé au client (${emails.join(', ')})`,
      disabled: 'e-mail au client NON envoyé (envoi d\'e-mails non configuré)',
      failed: 'e-mail au client NON envoyé (échec de l\'envoi)',
    }[status];
    await timeline.addEvent({ folderId, type: 'extranet_demande_email', description: `Demande « ${request.title} » : ${text}`, userId, metadata: { requestId: request.id, status } });
    if (status === 'sent') return { status, message: 'Demande créée. Le client a été prévenu par e-mail.' };
    if (status === 'disabled') return { status, message: created, warning: 'Demande créée, e-mail non envoyé : l\'envoi d\'e-mails n\'est pas encore configuré. Le client la verra dans son espace.' };
    return { status, message: created, warning: 'Demande créée, mais l\'e-mail au client n\'a pas pu être envoyé. Le client la verra dans son espace ; vous pouvez le relancer.' };
  } catch (e) {
    logger.error('EXT-3 e-mail de nouvelle demande : échec', { error: e.message, requestId: request.id });
    return { status: 'failed', message: created, warning: 'Demande créée, mais l\'e-mail au client n\'a pas pu être envoyé.' };
  }
}

// ============================================================================
// LIST DOCUMENT REQUESTS
// ============================================================================

router.get('/', async (req, res, next) => {
  try {
    const { page, pageSize, skip, take } = parsePaginationParams(req.query);
    const { folderId, status, priority, search } = req.query;

    const where = {
      tenantId: req.tenant.id,
      ...(folderId && { folderId }),
      ...(status && { status }),
      ...(priority && { priority }),
      ...(search && {
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ],
      }),
    };

    const [requests, total] = await Promise.all([
      prisma.documentRequest.findMany({
        where,
        include: {
          folder: {
            select: { id: true, title: true, reference: true },
          },
          createdBy: {
            select: { id: true, firstName: true, lastName: true },
          },
          responseDocument: {
            select: { id: true, name: true, originalName: true },
          },
        },
        orderBy: [
          { status: 'asc' }, // PENDING first
          { priority: 'desc' }, // URGENT first
          { dueDate: 'asc' }, // Earliest due date first
        ],
        skip,
        take,
      }),
      prisma.documentRequest.count({ where }),
    ]);

    return paginatedResponse(res, requests, total, page, pageSize);
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET REQUESTS BY FOLDER
// ============================================================================

router.get('/folder/:folderId', async (req, res, next) => {
  try {
    // Verify folder belongs to tenant
    const folder = await prisma.folder.findFirst({
      where: { id: req.params.folderId, tenantId: req.tenant.id },
    });

    if (!folder) {
      throw new NotFoundError('Folder not found');
    }

    const requests = await prisma.documentRequest.findMany({
      where: {
        folderId: req.params.folderId,
        tenantId: req.tenant.id,
      },
      include: {
        createdBy: {
          select: { id: true, firstName: true, lastName: true },
        },
        responseDocument: {
          select: { id: true, name: true, originalName: true, createdAt: true },
        },
      },
      orderBy: [
        { status: 'asc' },
        { priority: 'desc' },
        { dueDate: 'asc' },
      ],
    });

    return successResponse(res, requests);
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// GET SINGLE REQUEST
// ============================================================================

router.get('/:id', async (req, res, next) => {
  try {
    const request = await prisma.documentRequest.findFirst({
      where: {
        id: req.params.id,
        tenantId: req.tenant.id,
      },
      include: {
        folder: {
          select: { id: true, title: true, reference: true, client: true },
        },
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        responseDocument: true,
      },
    });

    if (!request) {
      throw new NotFoundError('Document request not found');
    }

    return successResponse(res, request);
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// CREATE REQUEST
// ============================================================================

router.post('/', async (req, res, next) => {
  try {
    const { folderId, title, description, priority, dueDate } = req.body;

    if (!folderId) {
      throw new BadRequestError('Folder ID is required');
    }

    if (!title || title.trim().length === 0) {
      throw new BadRequestError('Title is required');
    }

    // Verify folder belongs to tenant
    const folder = await prisma.folder.findFirst({
      where: { id: folderId, tenantId: req.tenant.id },
    });

    if (!folder) {
      throw new NotFoundError('Folder not found');
    }

    const request = await prisma.documentRequest.create({
      data: {
        folderId,
        title: title.trim(),
        description,
        priority: priority || 'NORMAL',
        dueDate: dueDate ? new Date(dueDate) : null,
        createdById: req.user.id,
        tenantId: req.tenant.id,
      },
      include: {
        folder: {
          select: { id: true, title: true, reference: true },
        },
        createdBy: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    // Log audit
    await prisma.auditLog.create({
      data: {
        action: 'DOCUMENT_REQUEST_CREATED',
        entityType: 'DocumentRequest',
        entityId: request.id,
        userId: req.user.id,
        tenantId: req.tenant.id,
        metadata: { folderId, title },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      },
    });

    logger.info('Document request created', {
      requestId: request.id,
      folderId,
      userId: req.user.id,
    });

    // EXT-3 — e-mail au client (texte 4.6) : uniquement s'il a un espace client ACTIVÉ sur ce dossier.
    const notice = await notifyClientOfRequest({ tenantId: req.tenant.id, folderId, request, userId: req.user.id });
    return res.status(201).json({
      success: true,
      data: { ...request, clientEmail: notice.status },
      message: notice.message,
      ...(notice.warning ? { warning: notice.warning } : {}),
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// UPDATE REQUEST
// ============================================================================

router.put('/:id', async (req, res, next) => {
  try {
    const { title, description, priority, dueDate, status } = req.body;

    const existing = await prisma.documentRequest.findFirst({
      where: { id: req.params.id, tenantId: req.tenant.id },
    });

    if (!existing) {
      throw new NotFoundError('Document request not found');
    }

    const request = await prisma.documentRequest.update({
      where: { id: req.params.id },
      data: {
        title: title?.trim() || existing.title,
        description: description !== undefined ? description : existing.description,
        priority: priority || existing.priority,
        dueDate: dueDate !== undefined ? (dueDate ? new Date(dueDate) : null) : existing.dueDate,
        status: status || existing.status,
      },
      include: {
        folder: {
          select: { id: true, title: true, reference: true },
        },
        createdBy: {
          select: { id: true, firstName: true, lastName: true },
        },
        responseDocument: true,
      },
    });

    return successResponse(res, request, 'Document request updated');
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// COMPLETE REQUEST (Link response document)
// ============================================================================

router.post('/:id/complete', async (req, res, next) => {
  try {
    const { responseDocumentId, responseNotes } = req.body;

    const existing = await prisma.documentRequest.findFirst({
      where: { id: req.params.id, tenantId: req.tenant.id },
    });

    if (!existing) {
      throw new NotFoundError('Document request not found');
    }

    if (existing.status === 'COMPLETED') {
      throw new BadRequestError('Request is already completed');
    }

    // Verify document belongs to tenant if provided
    if (responseDocumentId) {
      const document = await prisma.document.findFirst({
        where: { id: responseDocumentId, tenantId: req.tenant.id },
      });
      if (!document) {
        throw new NotFoundError('Response document not found');
      }
    }

    const request = await prisma.documentRequest.update({
      where: { id: req.params.id },
      data: {
        status: 'COMPLETED',
        responseDocumentId: responseDocumentId || null,
        responseDate: new Date(),
        responseNotes,
      },
      include: {
        folder: {
          select: { id: true, title: true, reference: true },
        },
        responseDocument: true,
      },
    });

    // Log audit
    await prisma.auditLog.create({
      data: {
        action: 'DOCUMENT_REQUEST_COMPLETED',
        entityType: 'DocumentRequest',
        entityId: request.id,
        userId: req.user.id,
        tenantId: req.tenant.id,
        metadata: { responseDocumentId },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      },
    });

    return successResponse(res, request, 'Document request completed');
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// CANCEL REQUEST
// ============================================================================

router.post('/:id/cancel', async (req, res, next) => {
  try {
    const existing = await prisma.documentRequest.findFirst({
      where: { id: req.params.id, tenantId: req.tenant.id },
    });

    if (!existing) {
      throw new NotFoundError('Document request not found');
    }

    if (existing.status === 'COMPLETED') {
      throw new BadRequestError('Cannot cancel a completed request');
    }

    const request = await prisma.documentRequest.update({
      where: { id: req.params.id },
      data: { status: 'CANCELLED' },
    });

    return successResponse(res, request, 'Document request cancelled');
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// SEND REMINDER
// ============================================================================

router.post('/:id/remind', async (req, res, next) => {
  try {
    const existing = await prisma.documentRequest.findFirst({
      where: { id: req.params.id, tenantId: req.tenant.id },
      include: {
        folder: {
          include: { client: true },
        },
      },
    });

    if (!existing) {
      throw new NotFoundError('Document request not found');
    }

    if (existing.status !== 'PENDING') {
      throw new BadRequestError('Can only remind for pending requests');
    }

    // Update reminder count
    const request = await prisma.documentRequest.update({
      where: { id: req.params.id },
      data: {
        reminderCount: { increment: 1 },
        lastReminderAt: new Date(),
      },
    });

    // Send email reminder to client — EXT-1 : porte d'envoi unique, résultat réel renvoyé à l'écran.
    const folder = existing.folder;
    const client = folder?.client;
    let mail = { status: 'failed', message: 'le client n\'a pas d\'adresse e-mail' };
    if (client?.email) {
      const emailService = require('../services/email.service');
      const { clientSalutation } = require('../services/email-templates');
      mail = await emailService.sendDocumentRequestReminder({
        tenantId: req.tenant.id,
        to: client.email,
        clientName: clientSalutation(client),
        requestTitle: existing.title,
        folderTitle: folder.title,
        dueDate: existing.dueDate ? new Date(existing.dueDate).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' }) : null,
      });
    }

    logger.info('Document request reminder', { requestId: request.id, reminderCount: request.reminderCount, emailStatus: mail.status });

    const message = {
      sent: 'Relance envoyée',
      disabled: 'Relance enregistrée, e-mail non envoyé : l\'envoi d\'e-mails n\'est pas encore configuré.',
      failed: `Relance enregistrée, mais l'e-mail n'a pas pu être envoyé (${mail.message}).`,
    }[mail.status];
    if (mail.status === 'failed') {
      return res.status(502).json({ success: false, error: { code: 'REMINDER_EMAIL_FAILED', message }, data: { ...request, emailStatus: mail.status } });
    }
    return res.status(200).json({ success: true, message, warning: mail.status === 'disabled', data: { ...request, emailStatus: mail.status } });

  } catch (error) {
    next(error);
  }
});

// ============================================================================
// DELETE REQUEST
// ============================================================================

router.delete('/:id', async (req, res, next) => {
  try {
    const existing = await prisma.documentRequest.findFirst({
      where: { id: req.params.id, tenantId: req.tenant.id },
    });

    if (!existing) {
      throw new NotFoundError('Document request not found');
    }

    await prisma.documentRequest.delete({
      where: { id: req.params.id },
    });

    return successResponse(res, null, 'Document request deleted');
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// STATS
// ============================================================================

router.get('/stats/summary', async (req, res, next) => {
  try {
    const { folderId } = req.query;

    const where = {
      tenantId: req.tenant.id,
      ...(folderId && { folderId }),
    };

    const [total, pending, completed, cancelled, overdue] = await Promise.all([
      prisma.documentRequest.count({ where }),
      prisma.documentRequest.count({ where: { ...where, status: 'PENDING' } }),
      prisma.documentRequest.count({ where: { ...where, status: 'COMPLETED' } }),
      prisma.documentRequest.count({ where: { ...where, status: 'CANCELLED' } }),
      prisma.documentRequest.count({
        where: {
          ...where,
          status: 'PENDING',
          dueDate: { lt: new Date() },
        },
      }),
    ]);

    return successResponse(res, {
      total,
      pending,
      completed,
      cancelled,
      overdue,
      completionRate: total > 0 ? Math.round((completed / total) * 100) : 0,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
