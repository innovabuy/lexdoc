/**
 * EXT-3 (point 12) — Tableau de bord, liste filtrée / recherche, fiche document de l'espace client,
 * et e-mail au client à la création d'une demande de documents (texte 4.6).
 *
 * ATTAQUES : les compteurs, les filtres et la recherche ne révèlent JAMAIS un document non partagé, supprimé,
 * d'un dossier sans accès activé, d'un autre client ou d'un autre cabinet ; fiche hors périmètre → 404.
 */
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

// ---------------------------------------------------------------- fausse base (filtres Prisma utilisés par le code)
const mockSmtp = { sent: [] };
const TABLES = ['document', 'folder', 'clientAccess', 'client', 'tenant', 'user', 'documentRequest', 'auditLog', 'timelineEvent',
  'clientAccessLog', 'notification', 'notificationPreference', 'emailLog'];
const mockRows = Object.fromEntries(TABLES.map((t) => [t, {}]));
let mockSeq = 0;
const RELATIONS = {
  folder: ['folder', 'folderId'], document: ['document', 'documentId'], access: ['clientAccess', 'accessId'],
  client: ['client', 'clientId'], tenant: ['tenant', 'tenantId'], createdBy: ['user', 'createdById'],
  uploadedByClientAccess: ['clientAccess', 'uploadedByClientAccessId'], responseDocument: ['document', 'responseDocumentId'],
};
const isObj = (v) => v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v);
function mockCmp(val, v) {
  if (!isObj(v)) return (val ?? null) === (v ?? null);
  return Object.entries(v).every(([op, x]) => {
    switch (op) {
      case 'in': return x.includes(val);
      case 'notIn': return !x.includes(val);
      case 'gte': return val != null && new Date(val) >= x;
      case 'gt': return val != null && new Date(val) > x;
      case 'lte': return val != null && new Date(val) <= x;
      case 'lt': return val != null && new Date(val) < x;
      case 'not': return isObj(x) ? !mockCmp(val, x) : (val ?? null) !== x;
      case 'startsWith': return typeof val === 'string' && val.startsWith(x);
      case 'contains': return typeof val === 'string' && (v.mode === 'insensitive' ? val.toLowerCase().includes(x.toLowerCase()) : val.includes(x));
      case 'mode': return true;
      default: throw new Error(`opérateur non simulé : ${op}`);
    }
  });
}
function mockMatch(table, row, where) {
  return Object.entries(where || {}).every(([k, v]) => {
    if (k === 'AND') return v.every((w) => mockMatch(table, row, w));
    if (k === 'OR') return v.some((w) => mockMatch(table, row, w));
    if (k === 'NOT') return (Array.isArray(v) ? v : [v]).every((w) => !mockMatch(table, row, w));
    if (k === 'clientAccesses') return Object.values(mockRows.clientAccess).some((a) => a.folderId === row.id && mockMatch('clientAccess', a, v.some));
    if (RELATIONS[k] && isObj(v)) {
      const [t, fk] = RELATIONS[k]; const target = mockRows[t][row[fk]];
      return !!target && mockMatch(t, target, v);
    }
    return mockCmp(row[k], v);
  });
}
function mockShape(table, row, spec) {
  if (!spec || (!spec.select && !spec.include)) return { ...row };
  const out = spec.select ? Object.fromEntries(Object.keys(spec.select).filter((k) => !RELATIONS[k] && k !== 'clientAccesses').map((k) => [k, row[k]])) : { ...row };
  const rel = { ...(spec.select || {}), ...(spec.include || {}) };
  for (const [k, sub] of Object.entries(rel)) {
    if (k === 'clientAccesses' && sub) {
      out[k] = Object.values(mockRows.clientAccess).filter((a) => a.folderId === row.id && mockMatch('clientAccess', a, sub.where)).map((a) => mockShape('clientAccess', a, sub));
      continue;
    }
    if (!RELATIONS[k] || !sub) continue;
    const [t, fk] = RELATIONS[k]; const target = mockRows[t][row[fk]];
    out[k] = target ? mockShape(t, target, sub === true ? null : sub) : null;
  }
  return out;
}
function mockQuery(t, { where, orderBy, skip, take, distinct } = {}) {
  let rows = Object.values(mockRows[t]).filter((x) => mockMatch(t, x, where));
  const ob = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  if (ob.length) {
    rows = rows.slice().sort((a, b) => {
      for (const o of ob) {
        const [k, dir] = Object.entries(o)[0];
        const d = typeof dir === 'string' ? dir : dir.sort;
        const av = a[k] ?? null; const bv = b[k] ?? null;
        if (av === bv) continue;
        if (av === null) return 1; if (bv === null) return -1;
        const c = av < bv ? -1 : 1;
        return d === 'desc' ? -c : c;
      }
      return 0;
    });
  }
  if (distinct) { const seen = new Set(); rows = rows.filter((r) => { const key = distinct.map((d) => r[d]).join('|'); return seen.has(key) ? false : seen.add(key); }); }
  if (skip) rows = rows.slice(skip);
  if (take) rows = rows.slice(0, take);
  return rows;
}
const mockModel = (t) => ({
  findFirst: async (a = {}) => { const r = mockQuery(t, a)[0]; return r ? mockShape(t, r, a) : null; },
  findUnique: async (a) => { const r = a.where.id ? mockRows[t][a.where.id] : mockQuery(t, a)[0]; return r ? mockShape(t, r, a) : null; },
  findMany: async (a = {}) => mockQuery(t, a).map((r) => mockShape(t, r, a)),
  count: async ({ where } = {}) => mockQuery(t, { where }).length,
  create: async ({ data, include, select }) => { mockSeq += 1; const row = { id: `${t}-${mockSeq}`, createdAt: new Date(), ...data }; mockRows[t][row.id] = row; return mockShape(t, row, { include, select }); },
  update: async ({ where, data }) => Object.assign(mockRows[t][where.id], data),
  updateMany: async ({ where, data }) => { const rs = mockQuery(t, { where }); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; },
});
const mockPrisma = Object.fromEntries(TABLES.map((t) => [t, mockModel(t)]));

jest.mock('../../src/config/database', () => mockPrisma);
jest.mock('../../src/config/minio', () => ({ putObject: async () => ({}), getObject: async () => require('stream').Readable.from([Buffer.from('x')]) }));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: async (m) => { mockSmtp.sent.push(m); return { messageId: 'x' }; } }) }));
jest.mock('../../src/services/html-to-pdf.service', () => ({}));
// Cabinet : utilisateur U1 du cabinet T1 (l'authentification du cabinet est testée ailleurs).
jest.mock('../../src/middleware/auth', () => ({ authenticate: (req, res, next) => { req.user = { id: 'U1', role: 'LAWYER', tenantId: 'T1' }; next(); }, requireRole: () => (req, res, next) => next() }));
jest.mock('../../src/middleware/tenant', () => ({ enforceTenant: (req, res, next) => { req.tenant = { id: 'T1' }; next(); } }));

process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
const SECRET = process.env.JWT_SECRET;
const extranetRouter = require('../../src/routes/extranet.routes');
const documentRequestRouter = require('../../src/routes/document-request.routes');
const { errorHandler } = require('../../src/middleware/errorHandler');
const emailService = require('../../src/services/email.service');
const tpl = require('../../src/services/email-templates');

const app = express();
app.use(express.json());
app.use('/api/extranet', extranetRouter);
app.use('/api/document-requests', documentRequestRouter);
app.use(errorHandler);

const ENV_KEYS = ['EMAIL_SENDING_ENABLED', 'EMAIL_SMTP_HOST', 'EMAIL_SMTP_PORT', 'EMAIL_SMTP_USER', 'EMAIL_SMTP_PASSWORD', 'EMAIL_FROM_ADDRESS', 'EMAIL_FROM_NAME', 'CLIENT_PORTAL_URL'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
afterAll(() => { for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

const token = (accessId, folderId, clientId, tenantId) => jwt.sign({ accessId, folderId, clientId, tenantId, email: 'c@exemple.invalid', type: 'client', pv: 0 }, SECRET, { expiresIn: '1h' });
const TOK = { C1: () => token('A1', 'F1', 'C1', 'T1'), C2: () => token('A2', 'F2', 'C2', 'T1'), C3: () => token('A3', 'F3', 'C3', 'T2') };
const get = (tok, url) => request(app).get(`/api/extranet${url}`).set('Authorization', `Bearer ${tok}`);
const DAY = 86400000;
const now = Date.now();
const VISIBLE = ['D1', 'D2', 'D5']; // le SEUL périmètre du client C1
const FORBIDDEN = ['D3', 'D4', 'D6', 'D7', 'D8'];

beforeEach(() => {
  for (const t of TABLES) mockRows[t] = {};
  mockSmtp.sent = [];
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.CLIENT_PORTAL_URL = 'https://espace.exemple.invalid';
  emailService._transporter = null;
  Object.assign(mockRows.tenant, { T1: { id: 'T1', name: 'Cabinet Un', email: 'contact@un.exemple.invalid' }, T2: { id: 'T2', name: 'Cabinet Deux' } });
  Object.assign(mockRows.client, {
    C1: { id: 'C1', tenantId: 'T1', type: 'INDIVIDUAL', civilite: 'Mme', firstName: 'Anne', lastName: 'Lefèvre' },
    C2: { id: 'C2', tenantId: 'T1', type: 'INDIVIDUAL', firstName: 'Paul', lastName: 'Autre' },
    C3: { id: 'C3', tenantId: 'T2', type: 'COMPANY', companyName: 'Société Trois' },
  });
  const f = (id, tenantId, clientId, status, title) => ({ id, tenantId, clientId, status, title, reference: id, deletedAt: null, createdById: 'U1', updatedAt: new Date(now) });
  Object.assign(mockRows.folder, {
    F1: f('F1', 'T1', 'C1', 'OPEN', 'Succession'), F1c: f('F1c', 'T1', 'C1', 'CLOSED', 'Bail (clos)'), F1b: f('F1b', 'T1', 'C1', 'OPEN', 'Sans accès'),
    F2: f('F2', 'T1', 'C2', 'OPEN', 'Autre client'), F3: f('F3', 'T2', 'C3', 'OPEN', 'Autre cabinet'),
  });
  const a = (id, folderId, isActivated, email = 'c@exemple.invalid') => ({ id, folderId, email, isActivated, passwordVersion: 0 });
  Object.assign(mockRows.clientAccess, { A1: a('A1', 'F1', true), A1c: a('A1c', 'F1c', true), A1b: a('A1b', 'F1b', false), A2: a('A2', 'F2', true, 'autre@exemple.invalid'), A3: a('A3', 'F3', true) });
  const d = (id, folderId, tenantId, name, mimeType, extra = {}) => ({
    id, folderId, tenantId, name, originalName: `${name}.${mimeType === 'application/pdf' ? 'pdf' : mimeType.startsWith('image/') ? 'jpg' : 'docx'}`,
    mimeType, size: BigInt(1000), status: 'DRAFT', visibleExtranet: true, deletedAt: null, createdAt: new Date(now - 20 * DAY), extranetSharedAt: null, ...extra,
  });
  const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  Object.assign(mockRows.document, {
    D1: d('D1', 'F1', 'T1', 'Acte de vente signé', 'application/pdf', { extranetSharedAt: new Date(now - 2 * DAY) }),
    D2: d('D2', 'F1', 'T1', 'Photo du constat', 'image/jpeg', { extranetSharedAt: new Date(now - 1000) }),
    D3: d('D3', 'F1', 'T1', 'Secret interne acte', 'application/pdf', { visibleExtranet: false }),
    D4: d('D4', 'F1', 'T1', 'Acte supprimé', 'application/pdf', { deletedAt: new Date(), extranetSharedAt: new Date(now - 1000) }),
    D5: d('D5', 'F1c', 'T1', 'Contrat de bail', WORD, { createdAt: new Date(now - 10 * DAY) }),
    D6: d('D6', 'F1b', 'T1', 'Acte dossier sans accès', 'application/pdf', { extranetSharedAt: new Date(now - 1000) }),
    D7: d('D7', 'F2', 'T1', 'Acte autre client', 'application/pdf', { extranetSharedAt: new Date(now - 1000) }),
    D8: d('D8', 'F3', 'T2', 'Acte autre cabinet', 'application/pdf', { extranetSharedAt: new Date(now - 1000) }),
  });
  Object.assign(mockRows.timelineEvent, {
    E1: { id: 'E1', folderId: 'F1', documentId: 'D1', type: 'extranet_document_consulte', createdAt: new Date(now - DAY) },
    E2: { id: 'E2', folderId: 'F1', documentId: 'D1', type: 'extranet_document_telecharge', createdAt: new Date(now - DAY + 1000) },
    E3: { id: 'E3', folderId: 'F1', documentId: 'D3', type: 'extranet_document_consulte', createdAt: new Date(now - DAY) }, // non partagé : ignoré
    E7: { id: 'E7', folderId: 'F2', documentId: 'D7', type: 'extranet_document_consulte', createdAt: new Date(now - DAY) },
  });
  Object.assign(mockRows.clientAccessLog, {
    L1: { id: 'L1', accessId: 'A1', action: 'LOGIN', createdAt: new Date(now - DAY) }, // visite précédente
    L2: { id: 'L2', accessId: 'A1', action: 'LOGIN', createdAt: new Date(now - 60000) }, // session en cours
    L7: { id: 'L7', accessId: 'A2', action: 'LOGIN', createdAt: new Date(now - 30000) }, // autre client : ignoré
  });
  Object.assign(mockRows.documentRequest, {
    R1: { id: 'R1', folderId: 'F1', tenantId: 'T1', title: 'Pièce d\'identité', status: 'PENDING', createdAt: new Date(now) },
    R1x: { id: 'R1x', folderId: 'F1', tenantId: 'T1', title: 'Ancienne', status: 'COMPLETED', createdAt: new Date(now) },
    R1b: { id: 'R1b', folderId: 'F1b', tenantId: 'T1', title: 'Sans accès', status: 'PENDING', createdAt: new Date(now) },
    R2: { id: 'R2', folderId: 'F2', tenantId: 'T1', title: 'Autre client', status: 'PENDING', createdAt: new Date(now) },
    R3: { id: 'R3', folderId: 'F3', tenantId: 'T2', title: 'Autre cabinet', status: 'PENDING', createdAt: new Date(now) },
  });
  Object.assign(mockRows.user, { U1: { id: 'U1', tenantId: 'T1', firstName: 'Avo', lastName: 'Cat', email: 'avocat@un.exemple.invalid' } });
});

const ids = (res) => (res.body.data.documents || res.body.data.recentDocuments || []).map((x) => x.id).sort();

describe('EXT-3 · tableau de bord', () => {
  test('compteurs calculés dans le périmètre seulement', async () => {
    const res = await get(TOK.C1(), '/me/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.data.counts).toEqual({ sharedDocuments: 3, newSinceLastVisit: 1, unopened: 2, activeFolders: 1, pendingRequests: 1 });
    expect(new Date(res.body.data.lastVisitAt).getTime()).toBe(now - DAY);
    expect(ids(res)).toEqual(VISIBLE);
    expect(res.body.data.pendingRequests.map((r) => r.id)).toEqual(['R1']);
    expect(res.body.data.folders.map((f) => f.id).sort()).toEqual(['F1', 'F1c']);
    const d1 = res.body.data.recentDocuments.find((x) => x.id === 'D1');
    expect(d1).toEqual(expect.objectContaining({ opened: true, kind: 'pdf', previewable: true, folder: expect.objectContaining({ id: 'F1' }) }));
  });
  test('première visite (une seule connexion) : tout est « nouveau »', async () => {
    delete mockRows.clientAccessLog.L1;
    const res = await get(TOK.C1(), '/me/dashboard');
    expect(res.body.data.lastVisitAt).toBeNull();
    expect(res.body.data.counts.newSinceLastVisit).toBe(3);
  });
  test('un document qu\'on partage ou retire change les compteurs ; un non partagé jamais', async () => {
    mockRows.document.D3.extranetSharedAt = new Date(); // date posée mais NON partagé
    mockRows.document.D2.visibleExtranet = false;
    const res = await get(TOK.C1(), '/me/dashboard');
    expect(res.body.data.counts).toEqual(expect.objectContaining({ sharedDocuments: 2, newSinceLastVisit: 0, unopened: 1 }));
  });
  test('autre client du même cabinet : uniquement SES chiffres', async () => {
    const res = await get(TOK.C2(), '/me/dashboard');
    expect(res.body.data.counts).toEqual({ sharedDocuments: 1, newSinceLastVisit: 1, unopened: 0, activeFolders: 1, pendingRequests: 1 });
    expect(ids(res)).toEqual(['D7']);
  });
  test('client d\'un autre cabinet : uniquement SES chiffres', async () => {
    const res = await get(TOK.C3(), '/me/dashboard');
    expect(ids(res)).toEqual(['D8']);
    expect(res.body.data.pendingRequests.map((r) => r.id)).toEqual(['R3']);
  });
  test('sans jeton → 401', async () => {
    expect((await request(app).get('/api/extranet/me/dashboard')).status).toBe(401);
  });
});

describe('EXT-3 · liste, filtres et recherche', () => {
  test('sans filtre : exactement les 3 documents du périmètre', async () => {
    const res = await get(TOK.C1(), '/me/documents');
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual(VISIBLE);
    expect(res.body.data.total).toBe(3);
    expect(res.body.data.folders.map((f) => f.id).sort()).toEqual(['F1', 'F1c']);
  });
  test.each([
    ['acte', ['D1']], ['ACTE', ['D1']], ['secret', []], ['supprimé', []], ['autre', []], ['sans accès', []], ['constat', ['D2']], ['.docx', ['D5']],
  ])('recherche « %s » → %j (jamais hors périmètre)', async (q, expected) => {
    const res = await get(TOK.C1(), `/me/documents?q=${encodeURIComponent(q)}`);
    expect(ids(res)).toEqual(expected);
    expect(res.body.data.total).toBe(expected.length);
  });
  test.each([['pdf', ['D1']], ['image', ['D2']], ['word', ['D5']], ['other', []]])('type %s → %j', async (type, expected) => {
    expect(ids(await get(TOK.C1(), `/me/documents?type=${type}`))).toEqual(expected);
  });
  test('dossier F1 → ses 2 documents partagés ; F1c → 1', async () => {
    expect(ids(await get(TOK.C1(), '/me/documents?folderId=F1'))).toEqual(['D1', 'D2']);
    expect(ids(await get(TOK.C1(), '/me/documents?folderId=F1c'))).toEqual(['D5']);
  });
  test.each([['F1b (son dossier sans accès activé)', 'F1b'], ['F2 (autre client)', 'F2'], ['F3 (autre cabinet)', 'F3'], ['inexistant', 'zzz']])(
    'ATTAQUE filtre sur le dossier %s → 404', async (_, folderId) => {
      const res = await get(TOK.C1(), `/me/documents?folderId=${folderId}`);
      expect(res.status).toBe(404);
      expect(res.body.data).toBeUndefined();
    },
  );
  test('« non consultés » : D2 et D5 (D1 a été consulté)', async () => {
    expect(ids(await get(TOK.C1(), '/me/documents?unopened=1'))).toEqual(['D2', 'D5']);
  });
  test('dates de partage (heure de Paris)', async () => {
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    expect(ids(await get(TOK.C1(), `/me/documents?from=${day(now - 3 * DAY)}`))).toEqual(['D1', 'D2']);
    expect(ids(await get(TOK.C1(), `/me/documents?to=${day(now - 5 * DAY)}`))).toEqual(['D5']);
  });
  test.each([['from=2026-13-45'], ['to=hier'], ['type=exe'], [`q=${'a'.repeat(101)}`], ['folderId[]=F1']])('paramètre invalide %s → 400 ou 404, jamais 500', async (qs) => {
    const res = await get(TOK.C1(), `/me/documents?${qs}`);
    expect([400, 404]).toContain(res.status);
  });
  test('ATTAQUE : toutes les combinaisons de filtres restent dans le périmètre', async () => {
    const combos = [];
    for (const q of ['', 'acte', 'a', 'e', ' ']) for (const type of ['', 'pdf', 'image', 'word', 'other']) for (const unopened of ['', '1']) for (const folderId of ['', 'F1', 'F1c']) combos.push({ q, type, unopened, folderId });
    for (const c of combos) {
      const qs = Object.entries(c).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
      // eslint-disable-next-line no-await-in-loop
      const res = await get(TOK.C1(), `/me/documents?${qs}`);
      expect(res.status).toBe(200);
      const got = ids(res);
      expect(got.every((x) => VISIBLE.includes(x))).toBe(true);
      expect(res.body.data.total).toBe(got.length);
      expect(JSON.stringify(res.body)).not.toMatch(/Secret|supprimé|autre client|autre cabinet|sans accès/);
    }
  });
  test('client de l\'autre cabinet : ne trouve que son document', async () => {
    expect(ids(await get(TOK.C3(), '/me/documents?q=acte'))).toEqual(['D8']);
  });
  test('pagination bornée (50 au plus)', async () => {
    const res = await get(TOK.C1(), '/me/documents?pageSize=1000');
    expect(res.body.data.pageSize).toBe(50);
  });
});

describe('EXT-3 · fiche document', () => {
  test('fiche D1 : aperçu possible, historique partagé / consulté / téléchargé', async () => {
    const res = await get(TOK.C1(), '/me/documents/D1');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(expect.objectContaining({ id: 'D1', originalName: 'Acte de vente signé.pdf', previewable: true, opened: true }));
    expect(res.body.data.history.map((h) => h.type)).toEqual(['partage', 'consultation', 'telechargement']);
  });
  test('fiche D5 (Word) : pas d\'aperçu, jamais ouvert, partagé = date de création', async () => {
    const res = await get(TOK.C1(), '/me/documents/D5');
    expect(res.body.data).toEqual(expect.objectContaining({ previewable: false, opened: false }));
    expect(res.body.data.history).toHaveLength(1);
  });
  test.each(FORBIDDEN.concat(['nexistepas']))('ATTAQUE fiche %s hors périmètre → 404', async (id) => {
    const res = await get(TOK.C1(), `/me/documents/${id}`);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(/Secret|supprimé|autre|sans accès/);
  });
  test('ATTAQUE : autre client ou autre cabinet sur la fiche D1 → 404', async () => {
    expect((await get(TOK.C2(), '/me/documents/D1')).status).toBe(404);
    expect((await get(TOK.C3(), '/me/documents/D1')).status).toBe(404);
  });
});

describe('EXT-3 · e-mail au client à la création d\'une demande (texte 4.6)', () => {
  const create = (body) => request(app).post('/api/document-requests').send({ title: 'Avis d\'imposition 2025', description: 'Les 3 pages', ...body });
  test('envoi NON configuré : demande créée (201), e-mail journalisé « non envoyé », avertissement, historique', async () => {
    const res = await create({ folderId: 'F1', dueDate: '2026-12-20T10:00:00Z' });
    expect(res.status).toBe(201);
    expect(res.body.data.clientEmail).toBe('disabled');
    expect(res.body.warning).toContain('e-mail non envoyé');
    const logs = Object.values(mockRows.emailLog);
    expect(logs).toEqual([expect.objectContaining({ to: 'c@exemple.invalid', status: 'DISABLED', template: 'extranet-nouvelle-demande', tenantId: 'T1' })]);
    expect(mockSmtp.sent).toHaveLength(0);
    expect(Object.values(mockRows.timelineEvent).find((e) => e.type === 'extranet_demande_email').description).toContain('NON envoyé');
  });
  test('envoi configuré : au nom du cabinet, vouvoiement, UN bouton « Voir la demande » vers l\'espace client', async () => {
    Object.assign(process.env, { EMAIL_SENDING_ENABLED: 'true', EMAIL_SMTP_HOST: 'smtp-relay.gmail.com', EMAIL_FROM_ADDRESS: 'notifications@un.exemple.invalid' });
    const res = await create({ folderId: 'F1', dueDate: '2026-12-20T10:00:00Z' });
    expect(res.status).toBe(201);
    expect(res.body.data.clientEmail).toBe('sent');
    expect(res.body.warning).toBeUndefined();
    const m = mockSmtp.sent[0];
    expect(m.to).toBe('c@exemple.invalid');
    expect(m.subject).toBe('Cabinet Un – Document demandé : « Avis d\'imposition 2025 »');
    expect(m.from).toEqual({ name: 'Cabinet Un', address: 'notifications@un.exemple.invalid' });
    expect(m.text).toContain('Bonjour Madame Lefèvre,');
    expect(m.text).toContain('Voir la demande : https://espace.exemple.invalid/extranet/folders/F1');
    expect(m.text).toContain('20 décembre 2026');
    expect(m.text).toMatch(/vous|Vous/);
    expect((m.html.match(/<a /g) || [])).toHaveLength(1);
  });
  test('dossier SANS accès activé : demande créée, pas d\'e-mail, avertissement clair', async () => {
    const res = await create({ folderId: 'F1b' });
    expect(res.status).toBe(201);
    expect(res.body.data.clientEmail).toBe('no_access');
    expect(res.body.warning).toContain('pas d\'espace client activé');
    expect(Object.values(mockRows.emailLog)).toHaveLength(0);
  });
  test('titre contenant du HTML : échappé dans l\'e-mail', () => {
    const m = tpl.nouvelleDemande({ cabinet: 'Cab', client: 'Madame X', demande: '<script>x</script>', dossier: 'D', link: 'https://a.invalid/' });
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&lt;script&gt;');
  });
  test('dossier d\'un autre cabinet : 404, aucun e-mail', async () => {
    const res = await create({ folderId: 'F3' });
    expect(res.status).toBe(404);
    expect(Object.values(mockRows.emailLog)).toHaveLength(0);
  });
});
