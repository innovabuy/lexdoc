/**
 * SECU-1 — tests d'attaque et de non-régression sécurité.
 *  1. Extranet : un client ne voit QUE les documents « visible extranet » des dossiers de CE client, dans CE cabinet
 *     (identité tirée du jeton) ; anciennes routes supprimées ; jeton forgé refusé ; journal détaillé.
 *  2. /api/health public minimal, /api/health/detailed réservé à un ADMIN authentifié.
 *  3. Confirmation de recommandé réservée à l'ADMIN.
 *  4. Retour OAuth DocuSign : state signé, lié à un ADMIN, 10 min ; forgé/expiré → refusé sans appel DocuSign.
 *  5. Secrets obligatoires : plus aucune valeur de repli ; le serveur refuse de démarrer sans eux.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');

// ---------------------------------------------------------------------------
// Base simulée (fonctions simples : non affectées par resetMocks)
// ---------------------------------------------------------------------------
const mockState = { logs: [], updateManyWhere: null, upserts: [], dbDown: false, users: {} };
const mockData = {
  tenants: { T1: { id: 'T1', name: 'RECETTE-T1' }, T2: { id: 'T2', name: 'RECETTE-T2' } },
  clients: { C1: { id: 'C1' }, C2: { id: 'C2' }, C3: { id: 'C3' } },
  folders: {
    F1: { id: 'F1', tenantId: 'T1', clientId: 'C1', deletedAt: null },
    F1B: { id: 'F1B', tenantId: 'T1', clientId: 'C1', deletedAt: null }, // même client, pas d'accès activé
    F2: { id: 'F2', tenantId: 'T1', clientId: 'C2', deletedAt: null }, // autre client, même cabinet
    F3: { id: 'F3', tenantId: 'T2', clientId: 'C3', deletedAt: null }, // autre cabinet, MÊME e-mail
  },
  accesses: {
    A1: { id: 'A1', folderId: 'F1', email: 'meme@exemple.test', isActivated: true, passwordHash: null, createdAt: new Date(1), lastLoginAt: null },
    A1B: { id: 'A1B', folderId: 'F1B', email: 'meme@exemple.test', isActivated: false, passwordHash: null, createdAt: new Date(2), lastLoginAt: null },
    A2: { id: 'A2', folderId: 'F2', email: 'autre@exemple.test', isActivated: true, passwordHash: null, createdAt: new Date(3), lastLoginAt: null },
    A3: { id: 'A3', folderId: 'F3', email: 'meme@exemple.test', isActivated: true, passwordHash: null, createdAt: new Date(4), lastLoginAt: null },
  },
  documents: {
    D1: { id: 'D1', folderId: 'F1', tenantId: 'T1', visibleExtranet: true, deletedAt: null, objectKey: 'k1', originalName: 'd1.pdf', createdAt: new Date() },
    D1H: { id: 'D1H', folderId: 'F1', tenantId: 'T1', visibleExtranet: false, deletedAt: null, objectKey: 'k1h', originalName: 'cache.pdf', createdAt: new Date() },
    D1DEL: { id: 'D1DEL', folderId: 'F1', tenantId: 'T1', visibleExtranet: true, deletedAt: new Date(), objectKey: 'kdel', originalName: 'suppr.pdf', createdAt: new Date() },
    D1B: { id: 'D1B', folderId: 'F1B', tenantId: 'T1', visibleExtranet: true, deletedAt: null, objectKey: 'k1b', originalName: 'd1b.pdf', createdAt: new Date() },
    D2: { id: 'D2', folderId: 'F2', tenantId: 'T1', visibleExtranet: true, deletedAt: null, objectKey: 'k2', originalName: 'd2.pdf', createdAt: new Date() },
    D3: { id: 'D3', folderId: 'F3', tenantId: 'T2', visibleExtranet: true, deletedAt: null, objectKey: 'k3', originalName: 'd3.pdf', createdAt: new Date() },
  },
};

function mockRelated(kind, entity, key) {
  if (key === 'folder') return mockData.folders[entity.folderId];
  if (key === 'clientAccesses' && kind === 'folder') return Object.values(mockData.accesses).filter((a) => a.folderId === entity.id);
  return undefined;
}
function mockMatch(kind, entity, where) {
  if (!entity) return false;
  return Object.entries(where || {}).every(([k, v]) => {
    if (k === 'folder') return mockMatch('folder', mockRelated(kind, entity, 'folder'), v);
    if (k === 'clientAccesses') return (mockRelated(kind, entity, 'clientAccesses') || []).some((a) => mockMatch('access', a, v.some));
    if (v && typeof v === 'object' && !(v instanceof Date) && 'not' in v) {
      return v.not === null ? entity[k] != null : (typeof v.not === 'object' ? entity[k] !== v.not.not : entity[k] !== v.not);
    }
    if (v && typeof v === 'object' && !(v instanceof Date)) return false;
    return (entity[k] ?? null) === v;
  });
}
function mockWithFolder(a) {
  const folder = mockData.folders[a.folderId];
  return { ...a, folder: { ...folder, client: mockData.clients[folder.clientId], tenant: mockData.tenants[folder.tenantId], _count: { documents: Object.values(mockData.documents).filter((d) => d.folderId === folder.id && d.visibleExtranet && !d.deletedAt).length } } };
}

const mockDb = {
  clientAccess: {
    findUnique: async ({ where }) => (mockData.accesses[where.id] ? mockWithFolder(mockData.accesses[where.id]) : null),
    findFirst: async ({ where }) => { const a = Object.values(mockData.accesses).find((x) => mockMatch('access', x, where)); return a ? mockWithFolder(a) : null; },
    findMany: async ({ where }) => Object.values(mockData.accesses).filter((x) => mockMatch('access', x, where)).map(mockWithFolder),
    update: async ({ where, data }) => ({ ...mockData.accesses[where.id], ...data }),
    updateMany: async ({ where }) => { mockState.updateManyWhere = where; return { count: 0 }; },
  },
  clientAccessLog: { create: async ({ data }) => { mockState.logs.push(data); return data; } },
  clientReminder: { updateMany: async () => ({ count: 0 }) }, // EXT-1 : arrêt des relances à l'activation
  document: {
    findFirst: async ({ where }) => Object.values(mockData.documents).find((d) => mockMatch('document', d, where)) || null,
    findMany: async ({ where }) => Object.values(mockData.documents).filter((d) => mockMatch('document', d, where)).map((d) => ({ ...d, signatures: [] })),
  },
  tenantSettings: {
    findUnique: async () => null,
    upsert: async (args) => { mockState.upserts.push(args); return {}; },
  },
  user: { findUnique: async ({ where }) => (where.id && mockState.users[where.id]) || null },
  $queryRaw: async () => { if (mockState.dbDown) throw new Error('db down: détail interne'); return [{ 1: 1 }]; },
};

jest.mock('../../src/config/database', () => mockDb);
jest.mock('../../src/services/storage.service', () => ({ generatePresignedUrl: async (k) => `https://stockage.test/${k}`, downloadFile: async () => Buffer.from('x') }));
jest.mock('../../src/services/notification.service', () => ({}));
jest.mock('../../src/services/html-to-pdf.service', () => ({}));
jest.mock('../../src/services/timeline.service', () => ({ record: async () => {}, addEvent: async () => null })); // EXT-1 : historique du dossier
const mockDocusignCalls = [];
jest.mock('../../src/services/docusign.service', () => ({
  getAuthorizationUrl: (state) => `https://account-d.docusign.com/oauth/auth?state=${encodeURIComponent(state)}`,
  exchangeCodeForToken: async (code) => { mockDocusignCalls.push(['exchange', code]); return { accessToken: 'at', refreshToken: 'rt' }; },
  getUserInfo: async () => { mockDocusignCalls.push(['userinfo']); return { accountId: 'acc', accountName: 'Compte' }; },
}));
const mockSendingboxCalls = [];
jest.mock('../../src/services/sendingbox.service', () => ({ sendRegisteredMail: async () => { mockSendingboxCalls.push('send'); return {}; } }));

const SECRET = process.env.JWT_SECRET; // posé par tests/setup.js
const extranetRouter = require('../../src/routes/extranet.routes');
const healthRouter = require('../../src/routes/health.routes');
const docusignRouter = require('../../src/routes/docusign.routes');
const oauthState = require('../../src/services/oauth-state.service');
const { authenticate } = require('../../src/middleware/auth');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { missingSecrets, assertRequiredSecrets } = require('../../src/config/required-secrets');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/extranet', extranetRouter);
  app.use('/api/health', healthRouter);
  app.use('/api/integrations/docusign', docusignRouter);
  app.use('/api/documents', docusignRouter);
  app.use((req, res) => res.status(404).json({ success: false }));
  app.use(errorHandler);
  return app;
}
const app = makeApp();

function clientToken(accessId, overrides = {}, secret = SECRET) {
  const a = mockData.accesses[accessId];
  const f = mockData.folders[a.folderId];
  return jwt.sign({ accessId, folderId: f.id, clientId: f.clientId, tenantId: f.tenantId, email: a.email, type: 'client', ...overrides }, secret, { expiresIn: '1h' });
}
function cabinetToken(userId) { return jwt.sign({ userId }, SECRET, { expiresIn: '1h' }); }
const flush = () => new Promise((r) => setTimeout(r, 20));

beforeAll(async () => {
  mockData.accesses.A1.passwordHash = await bcrypt.hash('MotDePasse-Cabinet1', 4);
  mockData.accesses.A3.passwordHash = await bcrypt.hash('MotDePasse-Cabinet2', 4);
  mockData.accesses.A2.passwordHash = await bcrypt.hash('MotDePasse-Autre1', 4);
});
beforeEach(() => {
  mockState.logs = []; mockState.updateManyWhere = null; mockState.upserts = []; mockState.dbDown = false;
  mockDocusignCalls.length = 0; mockSendingboxCalls.length = 0;
  mockState.users = {
    ADM1: { id: 'ADM1', tenantId: 'T1', role: 'ADMIN', isActive: true, tenant: mockData.tenants.T1 },
    ASS1: { id: 'ASS1', tenantId: 'T1', role: 'ASSISTANT', isActive: true, tenant: mockData.tenants.T1 },
    ADM2: { id: 'ADM2', tenantId: 'T2', role: 'ADMIN', isActive: true, tenant: mockData.tenants.T2 },
    OFF1: { id: 'OFF1', tenantId: 'T1', role: 'ADMIN', isActive: false, tenant: mockData.tenants.T1 },
  };
});

// ===========================================================================
// 1. EXTRANET
// ===========================================================================
describe('SECU-1 · extranet — routes supprimées', () => {
  const declared = extranetRouter.stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
  test.each([
    'GET /dashboard', 'GET /documents', 'GET /documents/:id', 'GET /documents/:id/download', 'GET /activity',
    'GET /document-requests', 'GET /document-requests/:id', 'POST /document-requests/:id/respond',
    'PATCH /document-requests/:id/notes', 'POST /documents/upload', 'POST /change-password',
  ])('%s n\'est plus déclarée', (r) => { expect(declared).not.toContain(r); });

  test.each([
    ['get', '/api/extranet/dashboard'], ['get', '/api/extranet/documents'], ['get', '/api/extranet/documents/D1H'],
    ['get', '/api/extranet/documents/D1H/download'], ['get', '/api/extranet/activity'], ['get', '/api/extranet/document-requests'],
    ['post', '/api/extranet/documents/upload'], ['post', '/api/extranet/change-password'],
  ])('%s %s avec une session client valide → 404', async (m, url) => {
    const res = await request(app)[m](url).set('Authorization', `Bearer ${clientToken('A1')}`);
    expect(res.status).toBe(404);
  });

  test('adresse inconnue sous /api/extranet : 404 rendu par le routeur extranet lui-même (même monté avant des routeurs authentifiés)', async () => {
    const full = express();
    full.use(express.json());
    full.use('/api/extranet', extranetRouter);
    full.use('/api', (req, res) => res.status(401).json({ success: false })); // simule folderPersonRoutes monté sur « / »
    full.use(errorHandler);
    expect((await request(full).get('/api/extranet/dashboard').set('Authorization', `Bearer ${clientToken('A1')}`)).status).toBe(404);
    expect((await request(full).get('/api/extranet/documents')).status).toBe(404);
    expect((await request(full).post('/api/extranet/change-password').set('Authorization', `Bearer ${clientToken('A1', {}, 'your-secret-key')}`)).status).toBe(401);
    await flush();
    expect(mockState.logs.map((l) => l.action)).toContain('API_REQUEST GET /api/extranet/dashboard 404');
  });

  test('les routes utilisées par l\'extranet en ligne sont toujours déclarées', () => {
    for (const r of ['POST /login', 'POST /activate', 'GET /me', 'GET /me/folders', 'GET /me/folders/:folderId/documents',
      'GET /me/documents/:id/download', 'GET /me/profile', 'GET /client-form', 'POST /client-form']) {
      expect(declared).toContain(r);
    }
  });
});

describe('SECU-1 · extranet — jetons', () => {
  test('jeton client signé avec l\'ancienne valeur de repli « your-secret-key » → 401', async () => {
    const res = await request(app).get('/api/extranet/me/folders').set('Authorization', `Bearer ${clientToken('A1', {}, 'your-secret-key')}`);
    expect(res.status).toBe(401);
  });
  test('jeton émis avant SECU-1 (sans clientId ni tenantId) → 401', async () => {
    const old = jwt.sign({ accessId: 'A1', folderId: 'F1', email: 'meme@exemple.test', type: 'client' }, SECRET, { expiresIn: '1h' });
    const res = await request(app).get('/api/extranet/me/folders').set('Authorization', `Bearer ${old}`);
    expect(res.status).toBe(401);
  });
  test('jeton dont le client ne correspond pas à l\'accès → 401', async () => {
    const res = await request(app).get('/api/extranet/me/folders').set('Authorization', `Bearer ${clientToken('A1', { clientId: 'C2' })}`);
    expect(res.status).toBe(401);
  });
  test('jeton dont le cabinet ne correspond pas à l\'accès → 401', async () => {
    const res = await request(app).get('/api/extranet/me/folders').set('Authorization', `Bearer ${clientToken('A1', { tenantId: 'T2' })}`);
    expect(res.status).toBe(401);
  });
  test('jeton cabinet utilisé sur l\'extranet → 401', async () => {
    const res = await request(app).get('/api/extranet/me/folders').set('Authorization', `Bearer ${cabinetToken('ADM1')}`);
    expect(res.status).toBe(401);
  });
  test('jeton client refusé par les routes du cabinet (401)', async () => {
    let captured;
    await authenticate({ headers: { authorization: `Bearer ${clientToken('A1')}` } }, {}, (e) => { captured = e; });
    expect(captured && captured.statusCode).toBe(401);
  });
});

describe('SECU-1 · extranet — tests d\'attaque sur les documents', () => {
  const dl = (id, acc = 'A1') => request(app).get(`/api/extranet/me/documents/${id}/download`).set('Authorization', `Bearer ${clientToken(acc)}`);

  test('document partagé de son dossier → 200', async () => {
    const res = await dl('D1');
    expect(res.status).toBe(200);
    // EXT-1 : le fichier est servi par le serveur (plus de lien MinIO), en pièce jointe, sous son nom d'origine.
    expect(res.headers['content-disposition']).toContain('attachment; filename="d1.pdf"');
  });
  test('document NON partagé de son propre dossier → 404', async () => { expect((await dl('D1H')).status).toBe(404); });
  test('document partagé mais supprimé → 404', async () => { expect((await dl('D1DEL')).status).toBe(404); });
  test('document d\'un autre dossier du même client, sans accès extranet activé → 404', async () => { expect((await dl('D1B')).status).toBe(404); });
  test('document d\'un autre client du même cabinet → 404', async () => { expect((await dl('D2')).status).toBe(404); });
  test('document d\'un autre cabinet (même e-mail) → 404', async () => { expect((await dl('D3')).status).toBe(404); });
  test('document inexistant → 404', async () => { expect((await dl('NOPE')).status).toBe(404); });

  test('liste des documents de son dossier : uniquement les documents partagés non supprimés', async () => {
    const res = await request(app).get('/api/extranet/me/folders/F1/documents').set('Authorization', `Bearer ${clientToken('A1')}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((d) => d.id)).toEqual(['D1']);
  });
  test.each([['F2', 'autre client'], ['F3', 'autre cabinet'], ['F1B', 'sans accès activé']])('liste du dossier %s (%s) → 404', async (fid) => {
    const res = await request(app).get(`/api/extranet/me/folders/${fid}/documents`).set('Authorization', `Bearer ${clientToken('A1')}`);
    expect(res.status).toBe(404);
  });
});

describe('SECU-1 · extranet — même e-mail dans deux cabinets', () => {
  async function login(password) {
    const res = await request(app).post('/api/extranet/login').send({ email: 'Meme@Exemple.test', password });
    return res;
  }
  test('chaque client se connecte sur SON cabinet et ne voit que SES dossiers et documents', async () => {
    const r1 = await login('MotDePasse-Cabinet1');
    const r2 = await login('MotDePasse-Cabinet2');
    expect(r1.status).toBe(200); expect(r2.status).toBe(200);
    const p1 = jwt.verify(r1.body.data.token, SECRET); const p2 = jwt.verify(r2.body.data.token, SECRET);
    expect([p1.clientId, p1.tenantId]).toEqual(['C1', 'T1']);
    expect([p2.clientId, p2.tenantId]).toEqual(['C3', 'T2']);

    const f1 = await request(app).get('/api/extranet/me/folders').set('Authorization', `Bearer ${r1.body.data.token}`);
    const f2 = await request(app).get('/api/extranet/me/folders').set('Authorization', `Bearer ${r2.body.data.token}`);
    expect(f1.body.data.map((f) => f.id)).toEqual(['F1']);
    expect(f2.body.data.map((f) => f.id)).toEqual(['F3']);

    expect((await request(app).get('/api/extranet/me/documents/D3/download').set('Authorization', `Bearer ${r1.body.data.token}`)).status).toBe(404);
    expect((await request(app).get('/api/extranet/me/documents/D1/download').set('Authorization', `Bearer ${r2.body.data.token}`)).status).toBe(404);
    expect((await request(app).get('/api/extranet/me/documents/D3/download').set('Authorization', `Bearer ${r2.body.data.token}`)).status).toBe(200);
  });
  test('mauvais mot de passe → 401', async () => { expect((await login('MotDePasse-Faux9')).status).toBe(401); });
  test('l\'activation n\'active plus les accès du même e-mail dans un autre cabinet ou pour un autre client', async () => {
    mockData.accesses.A1B.activationToken = 'tok';
    mockData.accesses.A1B.tokenExpiresAt = new Date(Date.now() + 3600e3);
    const findFirst = mockDb.clientAccess.findFirst;
    mockDb.clientAccess.findFirst = async () => mockWithFolder(mockData.accesses.A1B);
    try {
      const res = await request(app).post('/api/extranet/activate').send({ token: 'tok', password: 'NouveauMotDePasse1' });
      expect(res.status).toBe(200);
      expect(mockState.updateManyWhere.folder).toEqual({ tenantId: 'T1', clientId: 'C1' });
      const p = jwt.verify(res.body.data.token, SECRET);
      expect([p.clientId, p.tenantId]).toEqual(['C1', 'T1']);
    } finally { mockDb.clientAccess.findFirst = findFirst; }
  });
});

describe('SECU-1 · extranet — journal d\'accès détaillé', () => {
  test('téléchargement réussi : méthode, route, code 200 et identifiant du document', async () => {
    await request(app).get('/api/extranet/me/documents/D1/download').set('Authorization', `Bearer ${clientToken('A1')}`);
    await flush();
    expect(mockState.logs.map((l) => l.action)).toContain('API_REQUEST GET /api/extranet/me/documents/D1/download 200 doc=D1');
    expect(mockState.logs.every((l) => l.accessId === 'A1')).toBe(true);
  });
  test('tentative refusée : tracée avec le code 404', async () => {
    await request(app).get('/api/extranet/me/documents/D2/download').set('Authorization', `Bearer ${clientToken('A1')}`);
    await flush();
    expect(mockState.logs.map((l) => l.action)).toContain('API_REQUEST GET /api/extranet/me/documents/D2/download 404');
  });
  test('liste des dossiers : tracée avec la route et le code', async () => {
    await request(app).get('/api/extranet/me/folders?x=1').set('Authorization', `Bearer ${clientToken('A1')}`);
    await flush();
    expect(mockState.logs.map((l) => l.action)).toContain('API_REQUEST GET /api/extranet/me/folders 200');
  });
});

// ===========================================================================
// 2. SANTÉ
// ===========================================================================
describe('SECU-1 · santé', () => {
  test('GET /api/health : uniquement status et timestamp', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['status', 'timestamp']);
    expect(res.body.status).toBe('ok');
  });
  test('GET /api/health/db : uniquement un état', async () => {
    const res = await request(app).get('/api/health/db');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
  test('GET /api/health/db base indisponible : 503 et aucun détail d\'erreur', async () => {
    mockState.dbDown = true;
    const res = await request(app).get('/api/health/db');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'error' });
  });
  test('GET /api/health/detailed sans session → 401', async () => {
    expect((await request(app).get('/api/health/detailed')).status).toBe(401);
  });
  test('GET /api/health/detailed avec une session client extranet → 401', async () => {
    expect((await request(app).get('/api/health/detailed').set('Authorization', `Bearer ${clientToken('A1')}`)).status).toBe(401);
  });
  test('GET /api/health/detailed non-ADMIN → 403', async () => {
    expect((await request(app).get('/api/health/detailed').set('Authorization', `Bearer ${cabinetToken('ASS1')}`)).status).toBe(403);
  });
  test('/health de server.js : uniquement status et timestamp (lecture du source)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/server.js'), 'utf8');
    const block = src.slice(src.indexOf("app.get('/health'"), src.indexOf('});', src.indexOf("app.get('/health'")));
    expect(block).toMatch(/status: 'ok', timestamp/);
    expect(block).not.toMatch(/uptime|environment|NODE_ENV/);
  });
});

// ===========================================================================
// 3. CONFIRMATION DE RECOMMANDÉ
// ===========================================================================
describe('SECU-1 · confirmation de recommandé', () => {
  test('non-ADMIN → 403 et le prestataire n\'est pas appelé', async () => {
    const res = await request(app).post('/api/documents/D1/send-registered/confirm')
      .set('Authorization', `Bearer ${cabinetToken('ASS1')}`).send({ recipientPersonId: 'p', type: 'LRAR' });
    expect(res.status).toBe(403);
    expect(mockSendingboxCalls).toHaveLength(0);
  });
  test('sans session → 401', async () => {
    expect((await request(app).post('/api/documents/D1/send-registered/confirm').send({})).status).toBe(401);
  });
  test('ADMIN : passe le contrôle de rôle (pas de 401/403)', async () => {
    const res = await request(app).post('/api/documents/D1/send-registered/confirm')
      .set('Authorization', `Bearer ${cabinetToken('ADM1')}`).send({ recipientPersonId: 'p', type: 'LRAR' });
    expect([401, 403]).not.toContain(res.status);
  });
});

// ===========================================================================
// 4. RETOUR OAUTH DOCUSIGN
// ===========================================================================
describe('SECU-1 · OAuth DocuSign — state', () => {
  const derivedKey = () => crypto.createHmac('sha256', SECRET).update('lexdoc:docusign-oauth-state:v1').digest();

  test('state valide (ADMIN du cabinet) → cabinet du state', async () => {
    const st = oauthState.createState({ tenantId: 'T1', userId: 'ADM1' });
    await expect(oauthState.verifyState(st)).resolves.toBe('T1');
  });
  test('state forgé : identifiant de cabinet en clair → refusé', async () => {
    await expect(oauthState.verifyState('T1')).rejects.toBeInstanceOf(oauthState.InvalidStateError);
  });
  test('state signé avec le secret de session (et non la clé dérivée) → refusé', async () => {
    const st = jwt.sign({ tid: 'T1', uid: 'ADM1', purpose: 'docusign-oauth' }, SECRET, { expiresIn: '10m' });
    await expect(oauthState.verifyState(st)).rejects.toBeInstanceOf(oauthState.InvalidStateError);
  });
  test('state signé avec « your-secret-key » → refusé', async () => {
    const st = jwt.sign({ tid: 'T1', uid: 'ADM1', purpose: 'docusign-oauth' }, 'your-secret-key', { expiresIn: '10m' });
    await expect(oauthState.verifyState(st)).rejects.toBeInstanceOf(oauthState.InvalidStateError);
  });
  test('state expiré (plus de 10 minutes) → refusé', async () => {
    const st = jwt.sign({ tid: 'T1', uid: 'ADM1', purpose: 'docusign-oauth', exp: Math.floor(Date.now() / 1000) - 1 }, derivedKey());
    await expect(oauthState.verifyState(st)).rejects.toMatchObject({ reason: 'expiré' });
  });
  test('le state créé expire bien après 10 minutes', () => {
    const p = jwt.decode(oauthState.createState({ tenantId: 'T1', userId: 'ADM1' }));
    expect(p.exp - p.iat).toBe(600);
  });
  test('state d\'un autre usage → refusé', async () => {
    const st = jwt.sign({ tid: 'T1', uid: 'ADM1', purpose: 'autre' }, derivedKey(), { expiresIn: '10m' });
    await expect(oauthState.verifyState(st)).rejects.toMatchObject({ reason: 'usage invalide' });
  });
  test.each([
    ['ASS1', 'T1', 'utilisateur non administrateur'],
    ['ADM2', 'T1', 'cabinet incohérent'],
    ['OFF1', 'T1', 'utilisateur inconnu ou inactif'],
    ['INCONNU', 'T1', 'utilisateur inconnu ou inactif'],
  ])('state signé mais utilisateur %s sur le cabinet %s → refusé (%s)', async (uid, tid, reason) => {
    const st = jwt.sign({ tid, uid, purpose: 'docusign-oauth' }, derivedKey(), { expiresIn: '10m' });
    await expect(oauthState.verifyState(st)).rejects.toMatchObject({ reason });
  });

  test('callback avec state forgé : redirection erreur, AUCUN appel DocuSign, AUCUNE écriture', async () => {
    const res = await request(app).get('/api/integrations/docusign/callback').query({ code: 'c', state: 'T1' });
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/docusign=error/);
    expect(mockDocusignCalls).toHaveLength(0);
    expect(mockState.upserts).toHaveLength(0);
  });
  test('callback via le second montage /api/documents/callback : même refus', async () => {
    const res = await request(app).get('/api/documents/callback').query({ code: 'c', state: 'T2' });
    expect(res.headers.location).toMatch(/docusign=error/);
    expect(mockDocusignCalls).toHaveLength(0);
    expect(mockState.upserts).toHaveLength(0);
  });
  test('callback avec state valide : échange du code et jetons enregistrés sur le cabinet du state', async () => {
    const st = oauthState.createState({ tenantId: 'T1', userId: 'ADM1' });
    const res = await request(app).get('/api/integrations/docusign/callback').query({ code: 'c', state: st });
    expect(res.headers.location).toMatch(/docusign=connected/);
    expect(mockDocusignCalls[0]).toEqual(['exchange', 'c']);
    expect(mockState.upserts).toHaveLength(1);
    expect(mockState.upserts[0].where).toEqual({ tenantId: 'T1' });
  });
  test('auth-url : non-ADMIN → 403', async () => {
    expect((await request(app).get('/api/integrations/docusign/auth-url').set('Authorization', `Bearer ${cabinetToken('ASS1')}`)).status).toBe(403);
  });
  test('auth-url : ADMIN → state signé lié à cet ADMIN et à son cabinet', async () => {
    const res = await request(app).get('/api/integrations/docusign/auth-url').set('Authorization', `Bearer ${cabinetToken('ADM1')}`);
    expect(res.status).toBe(200);
    const st = new URL(res.body.data.url).searchParams.get('state');
    expect(st).not.toBe('T1');
    await expect(oauthState.verifyState(st)).resolves.toBe('T1');
  });
});

// ===========================================================================
// 5. SECRETS OBLIGATOIRES
// ===========================================================================
describe('SECU-1 · secrets obligatoires', () => {
  const full = { JWT_SECRET: 'a'.repeat(40), ENCRYPTION_KEY: 'b'.repeat(64), DOCUSIGN_DEMO_MODE: 'true' };
  test('tous présents → rien ne manque', () => { expect(missingSecrets(full)).toEqual([]); });
  test.each(['JWT_SECRET', 'ENCRYPTION_KEY'])('%s absent, vide ou blanc → signalé', (k) => {
    expect(missingSecrets({ ...full, [k]: undefined })).toEqual([k]);
    expect(missingSecrets({ ...full, [k]: '' })).toEqual([k]);
    expect(missingSecrets({ ...full, [k]: '   ' })).toEqual([k]);
  });
  test('hors mode démo DocuSign : clés DocuSign exigées', () => {
    expect(missingSecrets({ ...full, DOCUSIGN_DEMO_MODE: 'false' })).toEqual(['DOCUSIGN_INTEGRATION_KEY', 'DOCUSIGN_SECRET_KEY']);
  });
  test('le message nomme la variable sans afficher aucune valeur', () => {
    try { assertRequiredSecrets({ ...full, JWT_SECRET: '' }); throw new Error('aurait dû échouer'); } catch (e) {
      expect(e.code).toBe('MISSING_SECRETS');
      expect(e.message).toMatch(/JWT_SECRET/);
      expect(e.message).not.toMatch(/b{64}/);
    }
  });

  function startServer(envOverrides) {
    // Environnement de TEST isolé : dossier temporaire sans .env (dotenv ne trouve rien), aucun secret réel.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'secu1-'));
    const env = { PATH: process.env.PATH, NODE_ENV: 'test', PORT: '0', HOST: '127.0.0.1', ...envOverrides };
    Object.keys(env).forEach((k) => env[k] === undefined && delete env[k]);
    const r = spawnSync(process.execPath, [path.join(__dirname, '../../src/server.js')], { cwd, env, encoding: 'utf8', timeout: 20000 });
    fs.rmSync(cwd, { recursive: true, force: true });
    return r;
  }
  test('serveur lancé SANS JWT_SECRET → refuse de démarrer (code 1, message explicite, aucune valeur affichée)', () => {
    const r = startServer({ ENCRYPTION_KEY: 'c'.repeat(64), DOCUSIGN_DEMO_MODE: 'true' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/DÉMARRAGE REFUSÉ/);
    expect(r.stderr).toMatch(/JWT_SECRET/);
    expect(r.stderr + r.stdout).not.toMatch(/c{64}/);
    expect(r.stdout).not.toMatch(/LexDoc API started/);
  });
  test('serveur lancé avec JWT_SECRET VIDE → refuse de démarrer', () => {
    const r = startServer({ JWT_SECRET: '', ENCRYPTION_KEY: 'c'.repeat(64), DOCUSIGN_DEMO_MODE: 'true' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/JWT_SECRET/);
  });
  test('serveur lancé SANS ENCRYPTION_KEY → refuse de démarrer', () => {
    const r = startServer({ JWT_SECRET: 'd'.repeat(40), DOCUSIGN_DEMO_MODE: 'true' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/ENCRYPTION_KEY/);
    expect(r.stderr + r.stdout).not.toMatch(/d{40}/);
  });

  test('plus aucune valeur de repli de secret dans le code', () => {
    const root = path.join(__dirname, '../../src');
    const files = [];
    (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.js$/.test(f)) files.push(p); } }(root));
    const offenders = [];
    for (const f of files) {
      // Code seulement : les commentaires qui documentent l'ancien repli ne comptent pas.
      const src = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
      if (/your-secret-key/.test(src)) offenders.push(`${f}: your-secret-key`);
      if (/process\.env\.[A-Z_]*(SECRET|ENCRYPTION_KEY|_KEY|PASSWORD|_PASS)[A-Z_]*\s*(\|\||\?\?)/.test(src)) offenders.push(`${f}: repli sur secret`);
    }
    // Exception documentée : VAPID_PUBLIC_KEY (clé PUBLIQUE, repli null, aucun secret).
    expect(offenders.filter((o) => !/push\.service\.js: repli/.test(o))).toEqual([]);
  });
  test('stockage : sans ENCRYPTION_KEY, chiffrer échoue explicitement (plus de clé aléatoire)', () => {
    const saved = process.env.ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEY;
    try {
      jest.isolateModules(() => {
        jest.unmock('../../src/services/storage.service');
        const s = jest.requireActual('../../src/services/storage.service');
        const inst = s.encrypt ? s : new s();
        inst.encryptionKey = null;
        expect(() => inst.encrypt(Buffer.from('x'))).toThrow(/ENCRYPTION_KEY manquant/);
      });
    } finally { if (saved !== undefined) process.env.ENCRYPTION_KEY = saved; }
  });
});
