const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { enforceTenant } = require('../middleware/tenant');
const { successResponse, paginatedResponse } = require('../utils/response');
const { NotFoundError, BadRequestError } = require('../utils/errors');
const { parsePaginationParams, omitSensitiveFields } = require('../utils/helpers');
const extranetAccess = require('../services/extranet-access.service');

router.use(authenticate);
router.use(enforceTenant);

// ============================================================================
// CLIENT ACCESS MANAGEMENT (Avocat side)
// ============================================================================

// List all client accesses for tenant
router.get('/', async (req, res, next) => {
  try {
    const { page, pageSize, skip, take } = parsePaginationParams(req.query);
    const { folderId, isActivated, search } = req.query;

    const where = {
      folder: { tenantId: req.tenant.id },
    };

    if (folderId) where.folderId = folderId;
    if (isActivated !== undefined) where.isActivated = isActivated === 'true';
    if (search) {
      where.email = { contains: search, mode: 'insensitive' };
    }

    const [accesses, total] = await Promise.all([
      prisma.clientAccess.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          folder: {
            select: {
              id: true,
              reference: true,
              title: true,
              client: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  companyName: true,
                  email: true,
                },
              },
            },
          },
          _count: { select: { accessLogs: true } },
        },
      }),
      prisma.clientAccess.count({ where }),
    ]);

    // Remove sensitive fields
    const sanitized = accesses.map((a) => ({
      ...omitSensitiveFields(a),
      passwordHash: undefined,
      activationToken: undefined,
      activationTokenHash: undefined,
      resetTokenHash: undefined,
    }));

    return paginatedResponse(res, sanitized, { page, pageSize, total });
  } catch (error) {
    next(error);
  }
});

// Get client access by ID
router.get('/:id', async (req, res, next) => {
  try {
    const access = await prisma.clientAccess.findFirst({
      where: {
        id: req.params.id,
        folder: { tenantId: req.tenant.id },
      },
      include: {
        folder: {
          select: {
            id: true,
            reference: true,
            title: true,
            client: true,
          },
        },
        accessLogs: {
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
      },
    });

    if (!access) throw new NotFoundError('Client access not found');

    return successResponse(res, {
      ...omitSensitiveFields(access),
      passwordHash: undefined,
      activationToken: undefined,
      activationTokenHash: undefined,
      resetTokenHash: undefined,
    });
  } catch (error) {
    next(error);
  }
});

// Invite client to folder (create access)
// EXT-1 — même logique que la fiche client : accès actif jamais coupé, résultat réel de l'e-mail, relances, rôles (D2).
router.post('/invite', extranetAccess.requireInviteRole, async (req, res, next) => {
  try {
    const { folderId, email } = req.body;

    if (!folderId || !email) {
      throw new BadRequestError('Folder ID and email are required');
    }
    if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(String(email).trim())) {
      throw new BadRequestError('Adresse e-mail invalide');
    }

    // Verify folder belongs to tenant
    const folder = await prisma.folder.findFirst({
      where: { id: folderId, tenantId: req.tenant.id, deletedAt: null },
      include: { client: true },
    });
    if (!folder) throw new NotFoundError('Folder not found');

    const outcome = await extranetAccess.inviteClient({
      tenant: req.tenant, client: folder.client, folders: [folder], email, userId: req.user.id,
    });
    return extranetAccess.sendInvitationResponse(res, outcome, { email: String(email).trim().toLowerCase(), folderId });
  } catch (error) {
    next(error);
  }
});

// Revoke client access
router.delete('/:id', async (req, res, next) => {
  try {
    const access = await prisma.clientAccess.findFirst({
      where: {
        id: req.params.id,
        folder: { tenantId: req.tenant.id },
      },
    });

    if (!access) throw new NotFoundError('Client access not found');

    await prisma.clientAccess.delete({
      where: { id: req.params.id },
    });

    return successResponse(res, null, 'Client access revoked');
  } catch (error) {
    next(error);
  }
});

// Resend invitation
router.post('/:id/resend', extranetAccess.requireInviteRole, async (req, res, next) => {
  try {
    const access = await prisma.clientAccess.findFirst({
      where: {
        id: req.params.id,
        folder: { tenantId: req.tenant.id, deletedAt: null },
      },
      include: {
        folder: { include: { client: true } },
      },
    });

    if (!access) throw new NotFoundError('Client access not found');

    // EXT-1 — un accès actif n'est plus réinitialisé : le client reçoit un rappel de connexion.
    const outcome = await extranetAccess.inviteClient({
      tenant: req.tenant, client: access.folder.client, folders: [access.folder], email: access.email, userId: req.user.id,
    });
    return extranetAccess.sendInvitationResponse(res, outcome, { id: access.id, email: access.email });
  } catch (error) {
    next(error);
  }
});

// Get access logs
router.get('/:id/logs', async (req, res, next) => {
  try {
    const access = await prisma.clientAccess.findFirst({
      where: {
        id: req.params.id,
        folder: { tenantId: req.tenant.id },
      },
    });

    if (!access) throw new NotFoundError('Client access not found');

    const { page, pageSize, skip, take } = parsePaginationParams(req.query);

    const [logs, total] = await Promise.all([
      prisma.clientAccessLog.findMany({
        where: { accessId: req.params.id },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      prisma.clientAccessLog.count({
        where: { accessId: req.params.id },
      }),
    ]);

    return paginatedResponse(res, logs.map((l) => omitSensitiveFields(l)), { page, pageSize, total });
  } catch (error) {
    next(error);
  }
});

// Get stats
router.get('/stats/summary', async (req, res, next) => {
  try {
    const [total, activated, pending, recentLogins] = await Promise.all([
      prisma.clientAccess.count({
        where: { folder: { tenantId: req.tenant.id } },
      }),
      prisma.clientAccess.count({
        where: { folder: { tenantId: req.tenant.id }, isActivated: true },
      }),
      prisma.clientAccess.count({
        where: { folder: { tenantId: req.tenant.id }, isActivated: false },
      }),
      prisma.clientAccess.count({
        where: {
          folder: { tenantId: req.tenant.id },
          isActivated: true,
          lastLoginAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) }, // Last 7 days
        },
      }),
    ]);

    return successResponse(res, {
      total,
      activated,
      pending,
      recentLogins,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
