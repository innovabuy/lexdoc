const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { successResponse } = require('../utils/response');
const { NotFoundError, UnauthorizedError, BadRequestError } = require('../utils/errors');

const { authenticate: authenticateCabinet } = require('../middleware/auth');
const { enforceTenant } = require('../middleware/tenant');
const notificationService = require('../services/notification.service');
const htmlToPdfService = require('../services/html-to-pdf.service');
const storageService = require('../services/storage.service');
const { sanitizeFilename } = require('../utils/helpers');

// SECU-1 — plus de valeur de repli ('your-secret-key' permettait de forger un jeton client si la variable manquait) :
// même source que le reste de l'application ; le serveur refuse de démarrer sans JWT_SECRET (config/required-secrets).
const { JWT_SECRET } = require('../config/constants');
const JWT_EXPIRES_IN = process.env.JWT_EXTRANET_EXPIRES_IN || '30d';

// ----------------------------------------------------------------------------
// SECU-1 — Session client extranet
//  - le client est identifié par son IDENTIFIANT (clientId) ET son CABINET (tenantId), tous deux tirés du
//    jeton signé et revérifiés en base sur l'accès ; jamais par l'e-mail seul. Un jeton sans ces deux
//    informations (émis avant SECU-1) est refusé : le client se reconnecte.
//  - journal : chaque requête d'un client authentifié est tracée À LA FIN de la réponse, avec la méthode,
//    la route, le code de réponse et, le cas échéant, l'identifiant du document concerné.
// ----------------------------------------------------------------------------
function signClientToken(access) {
  return jwt.sign(
    {
      accessId: access.id,
      folderId: access.folderId,
      clientId: access.folder.clientId,
      tenantId: access.folder.tenantId,
      email: access.email,
      type: 'client',
    },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: JWT_EXPIRES_IN }
  );
}

/** Libellé de journal : « API_REQUEST GET /api/extranet/me/documents/<id>/download 200 doc=<id> » */
function accessLogAction(req, res) {
  const route = `${req.baseUrl || ''}${req.path || ''}`.slice(0, 300);
  const doc = res.locals && res.locals.extranetDocumentId ? ` doc=${res.locals.extranetDocumentId}` : '';
  return `API_REQUEST ${req.method} ${route} ${res.statusCode}${doc}`;
}

const authenticateClient = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('No token provided');
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });

    if (decoded.type !== 'client' || !decoded.accessId || !decoded.clientId || !decoded.tenantId) {
      throw new UnauthorizedError('Invalid token type');
    }

    const access = await prisma.clientAccess.findUnique({
      where: { id: decoded.accessId },
      include: {
        folder: {
          include: {
            client: true,
            tenant: true,
          },
        },
      },
    });

    if (!access || !access.isActivated || !access.folder || access.folder.deletedAt) {
      throw new UnauthorizedError('Access not found or not activated');
    }
    // L'accès doit appartenir au client ET au cabinet inscrits dans le jeton.
    if (access.folder.clientId !== decoded.clientId || access.folder.tenantId !== decoded.tenantId) {
      throw new UnauthorizedError('Access not found or not activated');
    }

    req.clientAccess = access;
    req.folder = access.folder;
    req.tenant = access.folder.tenant;
    req.clientIdentity = { clientId: decoded.clientId, tenantId: decoded.tenantId, accessId: access.id };

    // Journal (SECU-1) : écrit quand la réponse est partie, pour connaître le code renvoyé.
    res.on('finish', () => {
      prisma.clientAccessLog.create({
        data: {
          accessId: access.id,
          action: accessLogAction(req, res),
          ipAddress: req.ip || 'unknown',
          userAgent: req.get('user-agent') || 'unknown',
        },
      }).catch(() => {});
    });

    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError' || error.name === 'NotBeforeError') {
      next(new UnauthorizedError('Invalid or expired token'));
    } else {
      next(error);
    }
  }
};

// ============================================================================
// PUBLIC ROUTES (no auth required)
// ============================================================================

// Serve tenant logo by tenant ID (public, for extranet pages)
router.get('/tenant/:tenantId/logo', async (req, res, next) => {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.params.tenantId },
      select: { logo: true },
    });
    if (!tenant?.logo) {
      return res.status(404).json({ success: false, error: { message: 'No logo found' } });
    }

    const storageService = require('../services/storage.service');
    const buffer = await storageService.downloadFile(tenant.logo);
    const ext = tenant.logo.split('.').pop().toLowerCase();
    const mimeMap = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp', gif: 'image/gif' };
    const contentType = mimeMap[ext] || 'application/octet-stream';

    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('Content-Length', buffer.length);
    return res.send(buffer);
  } catch (error) {
    next(error);
  }
});

// Activate account (set password)
router.post('/activate', async (req, res, next) => {
  try {
    const { token, password } = req.body;

    if (!token || !password) {
      throw new BadRequestError('Token and password are required');
    }

    if (password.length < 12) {
      throw new BadRequestError('Le mot de passe doit contenir au moins 12 caractères');
    }
    if (!/[A-Z]/.test(password)) {
      throw new BadRequestError('Le mot de passe doit contenir au moins une majuscule');
    }
    if (!/[a-z]/.test(password)) {
      throw new BadRequestError('Le mot de passe doit contenir au moins une minuscule');
    }
    if (!/[0-9]/.test(password)) {
      throw new BadRequestError('Le mot de passe doit contenir au moins un chiffre');
    }

    const access = await prisma.clientAccess.findFirst({
      where: {
        activationToken: token,
        tokenExpiresAt: { gt: new Date() },
        isActivated: false,
      },
      include: {
        folder: { include: { client: true } },
      },
    });

    if (!access) {
      throw new NotFoundError('Invalid or expired activation token');
    }

    const passwordHash = await bcrypt.hash(password, 10);

    // Activate the primary access (the one matching the token)
    await prisma.clientAccess.update({
      where: { id: access.id },
      data: {
        passwordHash,
        isActivated: true,
        activationToken: null,
        tokenExpiresAt: null,
      },
    });

    // Also activate the other pending accesses of the SAME client in the SAME cabinet (multi-folder).
    // SECU-1 : avant, tous les accès portant le même e-mail étaient activés, y compris dans un autre cabinet.
    await prisma.clientAccess.updateMany({
      where: {
        email: access.email,
        isActivated: false,
        id: { not: access.id },
        folder: { tenantId: access.folder.tenantId, clientId: access.folder.clientId },
      },
      data: {
        passwordHash,
        isActivated: true,
        activationToken: null,
        tokenExpiresAt: null,
      },
    });

    // Log activation
    await prisma.clientAccessLog.create({
      data: {
        accessId: access.id,
        action: 'ACCOUNT_ACTIVATED',
        ipAddress: req.ip || 'unknown',
        userAgent: req.get('user-agent') || 'unknown',
      },
    });

    // Generate JWT so client is logged in immediately
    const jwtToken = signClientToken(access);

    const client = access.folder.client;
    return successResponse(res, {
      token: jwtToken,
      email: access.email,
      clientId: client?.id,
      profileCompletionPercent: client?.profileCompletionPercent || 0,
    }, 'Account activated successfully');
  } catch (error) {
    next(error);
  }
});

// Login
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      throw new BadRequestError('Email and password are required');
    }

    // SECU-1 : une même adresse peut exister dans plusieurs cabinets (ou pour plusieurs clients). On ne prend
    // plus « le premier accès trouvé » : on retient l'accès dont le mot de passe correspond (le plus récemment
    // utilisé en premier). Le jeton émis porte le client ET le cabinet de CET accès.
    const candidates = await prisma.clientAccess.findMany({
      where: {
        email: email.trim().toLowerCase(),
        isActivated: true,
        passwordHash: { not: null },
        folder: { deletedAt: null },
      },
      orderBy: [{ lastLoginAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
      include: {
        folder: {
          include: {
            client: true,
            tenant: { select: { id: true, name: true, logo: true, primaryColor: true } },
          },
        },
      },
    });

    let access = null;
    for (const candidate of candidates) {
      // eslint-disable-next-line no-await-in-loop
      if (await bcrypt.compare(password.trim(), candidate.passwordHash)) { access = candidate; break; }
    }
    if (!access) {
      throw new UnauthorizedError('Invalid credentials');
    }

    // Update last login
    await prisma.clientAccess.update({
      where: { id: access.id },
      data: { lastLoginAt: new Date() },
    });

    // Log login
    await prisma.clientAccessLog.create({
      data: {
        accessId: access.id,
        action: 'LOGIN',
        ipAddress: req.ip || 'unknown',
        userAgent: req.get('user-agent') || 'unknown',
      },
    });

    // Generate token
    const token = signClientToken(access);

    return successResponse(res, {
      token,
      access: {
        id: access.id,
        email: access.email,
        folder: {
          id: access.folder.id,
          reference: access.folder.reference,
          title: access.folder.title,
        },
        client: access.folder.client
          ? {
              firstName: access.folder.client.firstName,
              lastName: access.folder.client.lastName,
              companyName: access.folder.client.companyName,
            }
          : null,
        tenant: access.folder.tenant,
        profileCompletionPercent: access.folder.client?.profileCompletionPercent || 0,
        profileSubmittedAt: access.folder.client?.profileSubmittedAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Check token validity
router.get('/verify-token/:token', async (req, res, next) => {
  try {
    const access = await prisma.clientAccess.findFirst({
      where: {
        activationToken: req.params.token,
        tokenExpiresAt: { gt: new Date() },
        isActivated: false,
      },
      include: {
        folder: {
          include: {
            client: true,
            tenant: { select: { name: true, logo: true, primaryColor: true } },
          },
        },
      },
    });

    if (!access) {
      return res.status(404).json({ success: false, valid: false, error: { message: 'Invalid or expired token' } });
    }

    return successResponse(res, {
      valid: true,
      email: access.email,
      folderTitle: access.folder.title,
      clientName: access.folder.client?.companyName ||
        `${access.folder.client?.firstName || ''} ${access.folder.client?.lastName || ''}`.trim(),
      tenant: access.folder.tenant,
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// PROTECTED ROUTES (client auth required)
// ============================================================================

// Get current client info
router.get('/me', authenticateClient, async (req, res, next) => {
  try {
    const access = req.clientAccess;

    // Récupérer les settings du tenant pour les features extranet
    const tenantSettings = await prisma.tenantSettings.findUnique({
      where: { tenantId: req.tenant.id },
      select: { enableMessaging: true, enableAgenda: true },
    });

    return successResponse(res, {
      id: access.id,
      email: access.email,
      lastLoginAt: access.lastLoginAt,
      folder: {
        id: access.folder.id,
        reference: access.folder.reference,
        title: access.folder.title,
        description: access.folder.description,
        status: access.folder.status,
      },
      client: access.folder.client
        ? {
            firstName: access.folder.client.firstName,
            lastName: access.folder.client.lastName,
            companyName: access.folder.client.companyName,
            email: access.folder.client.email,
          }
        : null,
      tenant: {
        name: access.folder.tenant.name,
        logo: access.folder.tenant.logo,
        primaryColor: access.folder.tenant.primaryColor,
      },
      features: {
        enableMessaging: tenantSettings?.enableMessaging ?? true,
        enableAgenda: tenantSettings?.enableAgenda ?? true,
      },
    });
  } catch (error) {
    next(error);
  }
});

// SECU-1 — 11 routes obsolètes SUPPRIMÉES (aucune n'était appelée par l'extranet en ligne) :
//   GET /dashboard, GET /documents, GET /documents/:id, GET /documents/:id/download  (ignoraient « visible extranet » : fuite)
//   GET /activity, GET /document-requests, GET /document-requests/:id, POST /document-requests/:id/respond,
//   PATCH /document-requests/:id/notes, POST /documents/upload, POST /change-password  (sans écran)
// Le dépôt de pièces et le changement de mot de passe seront refaits avec leurs écrans (lot EXTRANET).

// ============================================================================
// PROFILE WIZARD ROUTES
// ============================================================================

const STEP_FIELDS = {
  1: {
    allowed: ['civilite', 'lastName', 'firstName', 'birthDate', 'lieuNaissance', 'departementNaissance', 'paysNaissance', 'nationalite', 'profession', 'secu'],
    required: ['civilite', 'lastName', 'firstName', 'birthDate'],
    label: 'Identité',
  },
  2: {
    allowed: ['address', 'addressLine2', 'postalCode', 'city', 'phone', 'adressePro', 'complementAdressePro', 'cpPro', 'villePro', 'telPro'],
    required: ['address', 'postalCode', 'city'],
    label: 'Coordonnées',
  },
  3: {
    allowed: ['situationFamiliale', 'conjointNom', 'conjointPrenom', 'conjointDateNaissance', 'conjointNationalite', 'conjointProfession', 'regimeMatrimonial', 'dateContratMariage', 'notaireMariage', 'nbEnfantsMineurs', 'nbEnfantsMajeurs'],
    required: ['situationFamiliale'],
    label: 'Situation familiale',
  },
  4: {
    allowed: ['pereNom', 'perePrenom', 'mereNomJeuneFille', 'merePrenom'],
    required: ['pereNom', 'mereNomJeuneFille'],
    label: 'Filiation',
  },
};

const DATE_FIELDS = ['birthDate', 'conjointDateNaissance', 'dateContratMariage'];
const INT_FIELDS = ['nbEnfantsMineurs', 'nbEnfantsMajeurs'];

function calculateProfileCompletion(client) {
  const allRequired = Object.values(STEP_FIELDS).flatMap((s) => s.required);
  const filled = allRequired.filter((f) => client[f] != null && String(client[f]).trim() !== '').length;
  return Math.round((filled / allRequired.length) * 100);
}

function getProfileMissingFields(client) {
  const missing = [];
  for (const [step, config] of Object.entries(STEP_FIELDS)) {
    for (const field of config.required) {
      if (!client[field] || String(client[field]).trim() === '') {
        missing.push({ step: parseInt(step), field, label: config.label });
      }
    }
  }
  return missing;
}

function getProfileCurrentStep(client) {
  for (const [step, config] of Object.entries(STEP_FIELDS)) {
    const allFilled = config.required.every((f) => client[f] != null && String(client[f]).trim() !== '');
    if (!allFilled) return parseInt(step);
  }
  return 5;
}

// ============================================================================
// FORM-TOKEN ROUTES (invitation link, no password required)
// ============================================================================

const authenticateFormToken = async (req, res, next) => {
  try {
    const token = req.params.token;
    if (!token) throw new BadRequestError('Token is required');

    const client = await prisma.client.findFirst({
      where: {
        invitationToken: token,
        invitationExpiresAt: { gt: new Date() },
      },
      include: {
        tenant: { select: { id: true, name: true, logo: true, primaryColor: true } },
      },
    });

    if (!client) {
      throw new NotFoundError('Lien invalide ou expiré');
    }

    req.formClient = client;
    req.tenant = client.tenant;
    next();
  } catch (error) {
    next(error);
  }
};

// Verify form token
router.get('/form/verify/:token', async (req, res, next) => {
  try {
    const token = req.params.token;
    if (!token) throw new BadRequestError('Token is required');

    const client = await prisma.client.findFirst({
      where: {
        invitationToken: token,
        invitationExpiresAt: { gt: new Date() },
      },
      include: {
        tenant: { select: { id: true, name: true, logo: true, primaryColor: true } },
      },
    });

    if (!client) {
      return res.status(404).json({ success: false, error: { message: 'Lien invalide ou expiré' } });
    }

    return successResponse(res, {
      valid: true,
      clientName: client.companyName || `${client.firstName || ''} ${client.lastName || ''}`.trim(),
      tenant: client.tenant,
    });
  } catch (error) {
    next(error);
  }
});

// Get profile via form token
router.get('/form/:token/profile', authenticateFormToken, async (req, res, next) => {
  try {
    const client = req.formClient;
    const safeClient = { ...client };
    delete safeClient.extranetPassword;
    delete safeClient.invitationToken;
    delete safeClient.invitationExpiresAt;
    delete safeClient.tenant;
    return successResponse(res, safeClient);
  } catch (error) {
    next(error);
  }
});

// Get completeness via form token
router.get('/form/:token/completeness', authenticateFormToken, async (req, res, next) => {
  try {
    const client = req.formClient;
    const percent = calculateProfileCompletion(client);
    const missing = getProfileMissingFields(client);
    const step = getProfileCurrentStep(client);
    return successResponse(res, { percent, missing, step, profileLastStep: client.profileLastStep });
  } catch (error) {
    next(error);
  }
});

// Save step via form token
router.patch('/form/:token/step/:step', authenticateFormToken, async (req, res, next) => {
  try {
    const step = parseInt(req.params.step);
    if (step < 1 || step > 4) throw new BadRequestError('Step must be between 1 and 4');

    const stepConfig = STEP_FIELDS[step];
    const client = req.formClient;

    const updateData = {};
    for (const field of stepConfig.allowed) {
      if (req.body[field] !== undefined) {
        if (DATE_FIELDS.includes(field)) {
          updateData[field] = req.body[field] ? new Date(req.body[field]) : null;
        } else if (INT_FIELDS.includes(field)) {
          updateData[field] = req.body[field] != null ? parseInt(req.body[field]) : null;
        } else {
          updateData[field] = req.body[field] === '' ? null : req.body[field];
        }
      }
    }

    const newStep = Math.max(client.profileLastStep || 0, step);
    const updated = await prisma.client.update({
      where: { id: client.id },
      data: { ...updateData, profileLastStep: newStep },
    });

    const percent = calculateProfileCompletion(updated);
    await prisma.client.update({
      where: { id: client.id },
      data: { profileCompletionPercent: percent },
    });

    // Timeline event on first folder
    const firstFolder = await prisma.folder.findFirst({
      where: { clientId: client.id },
      orderBy: { createdAt: 'desc' },
    });
    if (firstFolder) {
      await prisma.timelineEvent.create({
        data: {
          folderId: firstFolder.id,
          type: 'extranet_profile_step',
          description: `Client a complété l'étape ${stepConfig.label} (formulaire)`,
          metadata: { step, percent },
        },
      });
    }

    // Notify cabinet users
    const tenantId = req.tenant.id;
    const users = await prisma.user.findMany({
      where: { tenantId, isActive: true, role: { in: ['ADMIN', 'LAWYER'] } },
      select: { id: true },
    });

    const clientName = `${client.firstName || ''} ${client.lastName || ''}`.trim() || 'Client';
    for (const user of users) {
      await notificationService.create({
        userId: user.id,
        tenantId,
        type: 'CLIENT_STEP_COMPLETED',
        title: 'Fiche client mise à jour',
        message: `${clientName} a complété l'étape "${stepConfig.label}" (${percent}%)`,
        entityType: 'Client',
        entityId: client.id,
        link: `/clients/${client.id}`,
        sendEmail: false,
      });
    }

    return successResponse(res, { step, percent, profileLastStep: newStep });
  } catch (error) {
    next(error);
  }
});

// Submit profile via form token
router.post('/form/:token/submit', authenticateFormToken, async (req, res, next) => {
  try {
    const client = req.formClient;

    const updated = await prisma.client.update({
      where: { id: client.id },
      data: {
        profileSubmittedAt: new Date(),
        profileSubmittedVersion: (client.profileSubmittedVersion || 0) + 1,
        profileCompletionPercent: calculateProfileCompletion(client),
        invitationToken: null,
        invitationExpiresAt: null,
      },
    });

    // Cancel pending profile reminders
    await prisma.clientReminder.updateMany({
      where: { clientId: client.id, status: 'pending', type: 'profile_completion' },
      data: { status: 'cancelled' },
    });

    // Timeline event
    const firstFolder = await prisma.folder.findFirst({
      where: { clientId: client.id },
      orderBy: { createdAt: 'desc' },
    });
    if (firstFolder) {
      await prisma.timelineEvent.create({
        data: {
          folderId: firstFolder.id,
          type: 'extranet_profile_submitted',
          description: 'Client a soumis sa fiche complète (formulaire)',
          metadata: { version: updated.profileSubmittedVersion },
        },
      });
    }

    // Notify cabinet users
    const tenantId = req.tenant.id;
    const users = await prisma.user.findMany({
      where: { tenantId, isActive: true, role: { in: ['ADMIN', 'LAWYER'] } },
      select: { id: true },
    });

    const clientName = `${client.firstName || ''} ${client.lastName || ''}`.trim() || 'Client';
    for (const user of users) {
      await notificationService.create({
        userId: user.id,
        tenantId,
        type: 'CLIENT_PROFILE_COMPLETE',
        title: 'Fiche client complète',
        message: `${clientName} a soumis sa fiche d'informations complète`,
        entityType: 'Client',
        entityId: client.id,
        link: `/clients/${client.id}`,
        sendEmail: true,
      });
    }

    return successResponse(res, { submitted: true, version: updated.profileSubmittedVersion });
  } catch (error) {
    next(error);
  }
});

// Get full client profile
router.get('/me/profile', authenticateClient, async (req, res, next) => {
  try {
    const client = await prisma.client.findUnique({
      where: { id: req.clientAccess.folder.clientId },
    });
    if (!client) throw new NotFoundError('Client not found');

    const safeClient = { ...client };
    delete safeClient.extranetPassword;
    delete safeClient.invitationToken;
    return successResponse(res, safeClient);
  } catch (error) {
    next(error);
  }
});

// Get profile completeness
router.get('/me/profile/completeness', authenticateClient, async (req, res, next) => {
  try {
    const client = await prisma.client.findUnique({
      where: { id: req.clientAccess.folder.clientId },
    });
    if (!client) throw new NotFoundError('Client not found');

    const percent = calculateProfileCompletion(client);
    const missing = getProfileMissingFields(client);
    const step = getProfileCurrentStep(client);

    return successResponse(res, { percent, missing, step, profileLastStep: client.profileLastStep });
  } catch (error) {
    next(error);
  }
});

// Save profile step
router.patch('/me/profile/step/:step', authenticateClient, async (req, res, next) => {
  try {
    const step = parseInt(req.params.step);
    if (step < 1 || step > 4) throw new BadRequestError('Step must be between 1 and 4');

    const stepConfig = STEP_FIELDS[step];
    const clientId = req.clientAccess.folder.clientId;
    const client = await prisma.client.findUnique({ where: { id: clientId } });
    if (!client) throw new NotFoundError('Client not found');

    const updateData = {};
    for (const field of stepConfig.allowed) {
      if (req.body[field] !== undefined) {
        if (DATE_FIELDS.includes(field)) {
          updateData[field] = req.body[field] ? new Date(req.body[field]) : null;
        } else if (INT_FIELDS.includes(field)) {
          updateData[field] = req.body[field] != null ? parseInt(req.body[field]) : null;
        } else {
          updateData[field] = req.body[field] === '' ? null : req.body[field];
        }
      }
    }

    const newStep = Math.max(client.profileLastStep || 0, step);
    const updated = await prisma.client.update({
      where: { id: clientId },
      data: { ...updateData, profileLastStep: newStep },
    });

    const percent = calculateProfileCompletion(updated);
    await prisma.client.update({
      where: { id: clientId },
      data: { profileCompletionPercent: percent },
    });

    // Timeline event
    await prisma.timelineEvent.create({
      data: {
        folderId: req.clientAccess.folderId,
        type: 'extranet_profile_step',
        description: `Client a complété l'étape ${stepConfig.label}`,
        metadata: { step, percent },
      },
    });

    // Notify cabinet users
    const tenantId = req.tenant.id;
    const users = await prisma.user.findMany({
      where: { tenantId, isActive: true, role: { in: ['ADMIN', 'LAWYER'] } },
      select: { id: true },
    });

    const clientName = `${client.firstName || ''} ${client.lastName || ''}`.trim() || 'Client';
    for (const user of users) {
      await notificationService.create({
        userId: user.id,
        tenantId,
        type: 'CLIENT_STEP_COMPLETED',
        title: 'Fiche client mise à jour',
        message: `${clientName} a complété l'étape "${stepConfig.label}" (${percent}%)`,
        entityType: 'Client',
        entityId: clientId,
        link: `/clients/${clientId}`,
        sendEmail: false,
      });
    }

    return successResponse(res, { step, percent, profileLastStep: newStep });
  } catch (error) {
    next(error);
  }
});

// Submit profile (final validation)
router.post('/me/profile/submit', authenticateClient, async (req, res, next) => {
  try {
    const clientId = req.clientAccess.folder.clientId;
    const client = await prisma.client.findUnique({ where: { id: clientId } });
    if (!client) throw new NotFoundError('Client not found');

    const updated = await prisma.client.update({
      where: { id: clientId },
      data: {
        profileSubmittedAt: new Date(),
        profileSubmittedVersion: (client.profileSubmittedVersion || 0) + 1,
        profileCompletionPercent: calculateProfileCompletion(client),
      },
    });

    // Cancel pending profile reminders
    await prisma.clientReminder.updateMany({
      where: { clientId, status: 'pending', type: 'profile_completion' },
      data: { status: 'cancelled' },
    });

    // Timeline event
    await prisma.timelineEvent.create({
      data: {
        folderId: req.clientAccess.folderId,
        type: 'extranet_profile_submitted',
        description: 'Client a soumis sa fiche complète',
        metadata: { version: updated.profileSubmittedVersion },
      },
    });

    // Notify cabinet users
    const tenantId = req.tenant.id;
    const users = await prisma.user.findMany({
      where: { tenantId, isActive: true, role: { in: ['ADMIN', 'LAWYER'] } },
      select: { id: true },
    });

    const clientName = `${client.firstName || ''} ${client.lastName || ''}`.trim() || 'Client';
    for (const user of users) {
      await notificationService.create({
        userId: user.id,
        tenantId,
        type: 'CLIENT_PROFILE_COMPLETE',
        title: 'Fiche client complète',
        message: `${clientName} a soumis sa fiche d'informations complète`,
        entityType: 'Client',
        entityId: clientId,
        link: `/clients/${clientId}`,
        sendEmail: true,
      });
    }

    return successResponse(res, { submitted: true, version: updated.profileSubmittedVersion });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// MULTI-FOLDER ACCESS
// ============================================================================

// List all accessible folders for this client email
router.get('/me/folders', authenticateClient, async (req, res, next) => {
  try {
    // SECU-1 : dossiers de CE client dans CE cabinet (identité tirée du jeton), pas « même e-mail ».
    const { clientId, tenantId } = req.clientIdentity;
    const accesses = await prisma.clientAccess.findMany({
      where: {
        isActivated: true,
        folder: { tenantId, clientId, deletedAt: null },
      },
      include: {
        folder: {
          select: {
            id: true,
            reference: true,
            title: true,
            type: true,
            status: true,
            updatedAt: true,
            _count: {
              select: {
                documents: { where: { visibleExtranet: true, deletedAt: null } },
              },
            },
          },
        },
      },
    });

    const seen = new Set();
    const folders = accesses
      .filter((a) => (seen.has(a.folder.id) ? false : seen.add(a.folder.id)))
      .map((a) => ({
        ...a.folder,
        documentCount: a.folder._count.documents,
      }));

    return successResponse(res, folders);
  } catch (error) {
    next(error);
  }
});

// Get documents in a specific folder (only visibleExtranet = true)
router.get('/me/folders/:folderId/documents', authenticateClient, async (req, res, next) => {
  try {
    // SECU-1 : le dossier doit appartenir à CE client dans CE cabinet, avec un accès extranet activé.
    const { clientId, tenantId } = req.clientIdentity;
    const access = await prisma.clientAccess.findFirst({
      where: {
        folderId: req.params.folderId,
        isActivated: true,
        folder: { tenantId, clientId, deletedAt: null },
      },
    });
    if (!access) throw new NotFoundError('Folder not found');

    const documents = await prisma.document.findMany({
      where: {
        folderId: req.params.folderId,
        tenantId,
        visibleExtranet: true,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        type: true,
        mimeType: true,
        status: true,
        createdAt: true,
        originalName: true,
        size: true,
        signatures: {
          select: {
            id: true,
            signerEmail: true,
            signerName: true,
            signatureUrl: true,
            status: true,
          },
        },
      },
    });

    // Convert BigInt size to Number for JSON serialization
    const serializable = documents.map(d => ({
      ...d,
      size: d.size != null ? Number(d.size) : null,
      signatures: d.signatures || [],
    }));

    return successResponse(res, serializable);
  } catch (error) {
    next(error);
  }
});

// Download a document (must be visible extranet + client has access)
router.get('/me/documents/:id/download', authenticateClient, async (req, res, next) => {
  try {
    // SECU-1 : document « visible extranet » d'un dossier de CE client dans CE cabinet, ouvert à l'extranet.
    // Hors de ce périmètre : 404 (on ne révèle pas l'existence du document).
    const { clientId, tenantId } = req.clientIdentity;
    const document = await prisma.document.findFirst({
      where: {
        id: req.params.id,
        tenantId,
        visibleExtranet: true,
        deletedAt: null,
        folder: {
          tenantId,
          clientId,
          deletedAt: null,
          clientAccesses: { some: { isActivated: true } },
        },
      },
    });

    if (!document) throw new NotFoundError('Document not found');
    res.locals.extranetDocumentId = document.id;

    const storageService = require('../services/storage.service');
    const url = await storageService.generatePresignedUrl(document.objectKey);

    // Log download
    await prisma.clientAccessLog.create({
      data: {
        accessId: req.clientAccess.id,
        action: `DOCUMENT_DOWNLOAD:${document.id}`,
        ipAddress: req.ip || 'unknown',
        userAgent: req.get('user-agent') || 'unknown',
      },
    });

    return successResponse(res, { url, filename: document.originalName });
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// ADMIN ROUTES (cabinet auth, not client auth)
// ============================================================================

// Recent extranet activity
router.get('/admin/activity', authenticateCabinet, enforceTenant, async (req, res, next) => {
  try {
    const logs = await prisma.clientAccessLog.findMany({
      where: {
        access: { folder: { tenantId: req.tenant.id } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        access: {
          select: {
            email: true,
            folder: {
              select: { id: true, title: true, client: { select: { firstName: true, lastName: true } } },
            },
          },
        },
      },
    });

    return successResponse(res, logs);
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// FORMULAIRE PARAMÉTRABLE (Client Form)
// ============================================================================

// GET /api/extranet/client-form — Récupérer le formulaire à remplir
router.get('/client-form', authenticateClient, async (req, res, next) => {
  try {
    const clientId = req.clientAccess.folder.client.id;
    const tenantId = req.tenant.id;
    const folderId = req.folder.id;

    // Chercher un template par défaut ou lié au type de dossier
    let template = await prisma.clientFormTemplate.findFirst({
      where: {
        tenantId,
        isActive: true,
        deletedAt: null,
        folderType: req.folder.type,
      },
      include: {
        sections: { where: { isActive: true }, orderBy: { ordre: 'asc' } },
      },
    });

    // Fallback sur le template par défaut
    if (!template) {
      template = await prisma.clientFormTemplate.findFirst({
        where: {
          tenantId,
          isActive: true,
          deletedAt: null,
          isDefault: true,
        },
        include: {
          sections: { where: { isActive: true }, orderBy: { ordre: 'asc' } },
        },
      });
    }

    if (!template) {
      return successResponse(res, { template: null, response: null }, 'Aucun formulaire configuré');
    }

    // Chercher une réponse existante
    const response = await prisma.clientFormResponse.findFirst({
      where: { clientId, templateId: template.id, folderId },
    });

    return successResponse(res, { template, response });
  } catch (error) {
    next(error);
  }
});

// POST /api/extranet/client-form — Sauvegarder / soumettre le formulaire
router.post('/client-form', authenticateClient, async (req, res, next) => {
  try {
    const { templateId, data, step, submit } = req.body;
    const clientId = req.clientAccess.folder.client.id;
    const tenantId = req.tenant.id;
    const folderId = req.folder.id;

    if (!templateId) throw new BadRequestError('templateId est requis');

    // Vérifier que le template existe et appartient au tenant
    const template = await prisma.clientFormTemplate.findFirst({
      where: { id: templateId, tenantId, isActive: true, deletedAt: null },
      include: { sections: { where: { isActive: true }, orderBy: { ordre: 'asc' } } },
    });
    if (!template) throw new NotFoundError('Template non trouvé');

    // Upsert de la réponse
    const existing = await prisma.clientFormResponse.findFirst({
      where: { clientId, templateId, folderId },
    });

    let response;
    if (existing) {
      // Fusionner les données existantes avec les nouvelles
      const mergedData = { ...(existing.data || {}), ...(data || {}) };
      response = await prisma.clientFormResponse.update({
        where: { id: existing.id },
        data: {
          data: mergedData,
          lastStep: step || existing.lastStep,
          ...(submit && { status: 'SUBMITTED', submittedAt: new Date() }),
        },
      });
    } else {
      response = await prisma.clientFormResponse.create({
        data: {
          tenantId,
          clientId,
          templateId,
          folderId,
          data: data || {},
          lastStep: step || 0,
          ...(submit && { status: 'SUBMITTED', submittedAt: new Date() }),
        },
      });
    }

    // Si soumission, notifier le cabinet
    if (submit) {
      try {
        const client = req.clientAccess.folder.client;
        const folder = req.folder;
        // Créer une notification pour les avocats du cabinet
        const users = await prisma.user.findMany({
          where: { tenantId, isActive: true, role: { in: ['ADMIN', 'LAWYER'] } },
          select: { id: true },
        });
        for (const user of users) {
          await notificationService.create({
            userId: user.id,
            tenantId,
            type: 'CLIENT_PROFILE_COMPLETE',
            title: 'Formulaire client soumis',
            message: `${client.firstName || ''} ${client.lastName || ''} a soumis le formulaire "${template.name}" pour le dossier ${folder.reference}`,
            metadata: { clientId, folderId, templateId, responseId: response.id },
          });
        }
      } catch (notifError) {
        // Ne pas bloquer la soumission pour une erreur de notification
        console.error('Notification error:', notifError.message);
      }

      // Générer un PDF récapitulatif et l'attacher au dossier
      try {
        const client = req.clientAccess.folder.client;
        const folder = req.folder;
        const formData = response.data || (existing ? { ...(existing.data || {}), ...(data || {}) } : data || {});
        const clientFullName = [client.firstName, client.lastName].filter(Boolean).join(' ') || 'Client';
        const dateStr = new Date().toLocaleDateString('fr-FR');

        const htmlContent = buildFormPdfHtml(template, formData, clientFullName, folder.reference, dateStr);
        const pdfBuffer = await htmlToPdfService.convertHtmlToPdf(htmlContent);

        const docName = `Fiche de renseignements - ${clientFullName} - ${dateStr}`;
        const filename = sanitizeFilename(`${docName}.pdf`);
        const objectKey = `${tenantId}/documents/${Date.now()}-${filename}`;

        const uploaded = await storageService.uploadFile(pdfBuffer, objectKey, {
          originalName: filename,
          mimeType: 'application/pdf',
        }, true);

        const document = await prisma.document.create({
          data: {
            name: docName,
            description: `Fiche de renseignements soumise le ${dateStr} via le formulaire "${template.name}"`,
            type: 'OTHER',
            filename: objectKey.split('/').pop(),
            originalName: filename,
            mimeType: 'application/pdf',
            size: BigInt(pdfBuffer.length),
            checksum: uploaded.checksum,
            bucketName: uploaded.bucket,
            objectKey: uploaded.objectKey,
            isEncrypted: uploaded.isEncrypted,
            folderId,
            tenantId,
            clientId,
            status: 'DRAFT',
          },
        });

        // Stocker les métadonnées d'encryption
        if (uploaded.isEncrypted && uploaded.iv && uploaded.authTag) {
          await prisma.$executeRaw`
            UPDATE documents
            SET checksum = ${uploaded.checksum || ''} || '|' || ${uploaded.iv || ''} || '|' || ${uploaded.authTag || ''}
            WHERE id = ${document.id}
          `;
        }
      } catch (pdfError) {
        // Ne pas bloquer la soumission pour une erreur de génération PDF
        console.error('PDF generation error:', pdfError.message);
      }
    }

    return successResponse(res, response, submit ? 'Formulaire soumis' : 'Brouillon enregistré');
  } catch (error) {
    next(error);
  }
});

// ============================================================================
// HELPER : Génération HTML pour PDF récapitulatif
// ============================================================================

const SECTION_FIELD_LABELS = {
  IDENTITE: {
    title: 'Identité principale',
    fields: [
      ['nom', 'Nom'], ['prenom', 'Prénom'], ['dateNaissance', 'Date de naissance'],
      ['lieuNaissance', 'Lieu de naissance'], ['nationalite', 'Nationalité'],
      ['profession', 'Profession'], ['numeroSecuriteSociale', 'N° sécurité sociale'],
    ],
  },
  COORDONNEES: {
    title: 'Coordonnées',
    fields: [
      ['domicilePersonnel', 'Domicile personnel'], ['telephonePersonnel', 'Téléphone personnel'],
      ['domicileProfessionnel', 'Domicile professionnel'], ['telephoneProfessionnel', 'Téléphone professionnel'],
      ['telecopie', 'Télécopie'], ['email', 'Email'],
    ],
  },
  SITUATION_FAMILIALE: {
    title: 'Situation familiale',
    fields: [
      ['nombreEnfantsMineurs', "Enfants mineurs"], ['nombreEnfantsMajeurs', "Enfants majeurs"],
      ['estSalarieSociete', 'Salarié(e) de la société'], ['deviendraaSalarieSociete', 'Deviendra salarié(e)'],
    ],
  },
  FILIATION: {
    title: 'Filiation',
    fields: [
      ['nomPrenomsPere', 'Nom et prénoms du père'], ['nomJeuneFillePrenomsEre', 'Nom et prénoms de la mère'],
    ],
  },
  CONJOINT_PACS: {
    title: 'Conjoint / PACS',
    fields: [
      ['statutConjoint', 'Statut'], ['conjointNom', 'Nom du conjoint'], ['conjointPrenom', 'Prénom du conjoint'],
      ['conjointDateNaissance', 'Date de naissance'], ['conjointLieuNaissance', 'Lieu de naissance'],
      ['conjointNationalite', 'Nationalité'], ['conjointProfession', 'Profession'],
      ['pacsSign', 'PACS signé'], ['pacsDate', 'Date du PACS'],
    ],
  },
  SITUATION_MATRIMONIALE: {
    title: 'Situation matrimoniale',
    fields: [
      ['dateLieuMariage', 'Date et lieu du mariage'], ['contratMariage', 'Contrat de mariage'],
      ['typeContratMariage', 'Type de contrat'], ['dateContratMariage', 'Date du contrat'],
      ['nomAdresseNotaire', 'Notaire'], ['dateDecesConjoint', 'Date de décès du conjoint'],
      ['dateDivorce', 'Date du divorce'],
    ],
  },
  INFORMATIONS_PROJET: {
    title: 'Informations projet',
    fields: [
      ['nomSociete', 'Nom de la société'], ['objetSocial', 'Objet social'],
      ['montantCapital', 'Capital'], ['repartitionCapital', 'Répartition du capital'],
      ['apports', 'Apports'], ['projetImmobilier', 'Projet immobilier'],
      ['dirigeants', 'Dirigeants'], ['siegeSocial', 'Siège social'],
      ['modeJouissance', 'Mode de jouissance'], ['optionIS', 'Option IS'],
      ['optionTVA', 'Option TVA'], ['regimeTVA', 'Régime TVA'],
    ],
  },
};

function formatPdfValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (value === 'true') return 'Oui';
  if (value === 'false') return 'Non';
  // Date ISO
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    try { return new Date(value).toLocaleDateString('fr-FR'); } catch { return value; }
  }
  const statusLabels = { MARIE: 'Marié(e)', PACSE: 'Pacsé(e)', CELIBATAIRE: 'Célibataire', VEUF: 'Veuf/Veuve', DIVORCE: 'Divorcé(e)' };
  if (statusLabels[value]) return statusLabels[value];
  return String(value);
}

function buildFormPdfHtml(template, formData, clientName, folderRef, dateStr) {
  const activeSections = template.sections.filter((s) => s.isActive);

  let sectionsHtml = '';
  for (const section of activeSections) {
    const def = SECTION_FIELD_LABELS[section.section];
    if (!def) continue;

    let rowsHtml = '';
    for (const [key, label] of def.fields) {
      const val = formData[key];
      if (val === undefined && val === null) continue;
      rowsHtml += `<tr><td class="label">${label}</td><td class="value">${formatPdfValue(val)}</td></tr>`;
    }

    if (rowsHtml) {
      sectionsHtml += `
        <div class="section">
          <h2>${def.title}</h2>
          <table>${rowsHtml}</table>
        </div>`;
    }
  }

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Helvetica Neue', Arial, sans-serif; font-size: 11pt; color: #1e293b; line-height: 1.5; }
  .header { border-bottom: 2px solid #0066ff; padding-bottom: 16px; margin-bottom: 24px; }
  .header h1 { font-size: 18pt; color: #0066ff; margin-bottom: 4px; }
  .header .meta { font-size: 9pt; color: #64748b; }
  .section { margin-bottom: 20px; page-break-inside: avoid; }
  .section h2 { font-size: 12pt; color: #0066ff; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; margin-bottom: 8px; }
  table { width: 100%; border-collapse: collapse; }
  tr { border-bottom: 1px solid #f1f5f9; }
  td { padding: 5px 8px; vertical-align: top; }
  td.label { width: 40%; font-weight: 600; color: #475569; font-size: 10pt; }
  td.value { color: #1e293b; font-size: 10pt; }
  .footer { margin-top: 32px; padding-top: 12px; border-top: 1px solid #e2e8f0; font-size: 8pt; color: #94a3b8; text-align: center; }
</style>
</head>
<body>
  <div class="header">
    <h1>Fiche de renseignements</h1>
    <div class="meta">
      <strong>${clientName}</strong> &mdash; Dossier ${folderRef}<br>
      Formulaire : ${template.name} &mdash; Soumis le ${dateStr}
    </div>
  </div>
  ${sectionsHtml}
  <div class="footer">
    Document généré automatiquement par LexDoc le ${dateStr}. Ce document est confidentiel.
  </div>
</body>
</html>`;
}

// ============================================================================
// SECU-1 — toute adresse inconnue sous /api/extranet répond 404 ICI (avant : la requête continuait vers les
// routeurs du cabinet montés sur « / », qui répondaient 401). Avec une session client, la tentative est
// authentifiée puis tracée dans le journal d'accès (route, méthode, 404) ; un jeton invalide reste 401.
// ============================================================================
router.use((req, res, next) => {
  const notFound = () => next(new NotFoundError('Route not found'));
  if (req.headers.authorization) {
    return authenticateClient(req, res, (err) => (err ? next(err) : notFound()));
  }
  return notFound();
});

module.exports = router;
