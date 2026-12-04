/**
 * EXT-1 — Extranet client : téléchargement déchiffré, partage + e-mail regroupé, historique, réinvitation sans
 * coupure, statut réel de l'e-mail, relances d'invitation, mot de passe oublié / changement, porte d'envoi unique
 * (Scaleway seulement, désactivée par défaut, aucun repli Gmail).
 *
 * Base simulée en mémoire (fonctions simples : non affectées par resetMocks). Aucun réseau, aucun e-mail réel.
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');

// ---------------------------------------------------------------------------
// Base simulée générique
// ---------------------------------------------------------------------------
const mockDb = { tables: {}, seq: 0 };
const mockSmtp = { sent: [], options: [], fail: false };
const mockMinio = {};

function mockTable(name) { if (!mockDb.tables[name]) mockDb.tables[name] = {}; return mockDb.tables[name]; }
function mockRel(model, row, key) {
  const t = mockDb.tables;
  if (key === 'folder' && row.folderId) return (t.folder || {})[row.folderId];
  if (key === 'clientAccesses' && model === 'folder') return Object.values(t.clientAccess || {}).filter((a) => a.folderId === row.id);
  return undefined;
}
function mockCmp(val, cond) {
  if (cond === null) return val == null;
  if (cond instanceof Date) return val instanceof Date && val.getTime() === cond.getTime();
  if (cond && typeof cond === 'object') {
    return Object.entries(cond).every(([op, x]) => {
      if (op === 'not') return x === null ? val != null : (x && typeof x === 'object' ? !mockCmp(val, x) : val !== x);
      if (op === 'in') return x.includes(val);
      if (op === 'gt') return val != null && new Date(val) > new Date(x);
      if (op === 'gte') return val != null && new Date(val) >= new Date(x);
      if (op === 'lt') return val != null && new Date(val) < new Date(x);
      if (op === 'lte') return val != null && new Date(val) <= new Date(x);
      if (op === 'contains') return String(val || '').includes(x);
      throw new Error(`opérateur non simulé : ${op}`);
    });
  }
  return (val ?? null) === cond;
}
function mockMatch(model, row, where) {
  if (!row) return false;
  return Object.entries(where || {}).every(([k, v]) => {
    if (k === 'folder') return mockMatch('folder', mockRel(model, row, 'folder'), v);
    if (k === 'clientAccesses') return (mockRel(model, row, 'clientAccesses') || []).some((a) => mockMatch('clientAccess', a, v.some));
    if (k === 'folderId_email') return row.folderId === v.folderId && row.email === v.email;
    return mockCmp(row[k], v);
  });
}
function mockInclude(model, row, include) {
  if (!row || !include) return row ? { ...row } : row;
  const out = { ...row };
  if (include.folder) {
    const f = mockDb.tables.folder[row.folderId];
    out.folder = f ? { ...f } : null;
    if (f && include.folder.include) {
      if (include.folder.include.client) out.folder.client = (mockDb.tables.client || {})[f.clientId] || null;
      if (include.folder.include.tenant) out.folder.tenant = (mockDb.tables.tenant || {})[f.tenantId] || null;
    }
  }
  if (include.client && row.clientId) out.client = (mockDb.tables.client || {})[row.clientId] || null;
  if (include.tenant && row.tenantId) out.tenant = (mockDb.tables.tenant || {})[row.tenantId] || null;
  return out;
}
function mockApply(row, data) {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && !(v instanceof Date) && 'increment' in v) row[k] = (row[k] || 0) + v.increment;
    else row[k] = v;
  }
  row.updatedAt = new Date();
  return row;
}
function mockModel(name, defaults = {}) {
  const rows = () => Object.values(mockTable(name));
  const sort = (list, orderBy) => {
    const o = Array.isArray(orderBy) ? orderBy[0] : orderBy;
    if (!o) return list;
    const [k, dir] = Object.entries(o)[0];
    const d = typeof dir === 'object' ? dir.sort : dir;
    return [...list].sort((a, b) => ((a[k] ?? 0) > (b[k] ?? 0) ? 1 : -1) * (d === 'desc' ? -1 : 1));
  };
  return {
    findUnique: async ({ where, include, select }) => {
      const r = where.id ? mockTable(name)[where.id] : rows().find((x) => mockMatch(name, x, where));
      return r ? mockInclude(name, r, include || (select && select.folder ? { folder: true } : null)) : null;
    },
    findFirst: async ({ where, include, orderBy } = {}) => {
      const r = sort(rows().filter((x) => mockMatch(name, x, where)), orderBy)[0];
      return r ? mockInclude(name, r, include) : null;
    },
    findMany: async ({ where, include, orderBy, take } = {}) => sort(rows().filter((x) => mockMatch(name, x, where)), orderBy)
      .slice(0, take || 1e9).map((r) => mockInclude(name, r, include)),
    count: async ({ where } = {}) => rows().filter((x) => mockMatch(name, x, where)).length,
    create: async ({ data }) => {
      mockDb.seq += 1;
      const row = { id: data.id || `${name}-${mockDb.seq}`, createdAt: new Date(Date.now() + mockDb.seq), ...defaults, ...data };
      mockTable(name)[row.id] = row;
      return { ...row };
    },
    update: async ({ where, data }) => {
      const r = mockTable(name)[where.id];
      if (!r) throw new Error(`${name} ${where.id} introuvable`);
      return { ...mockApply(r, data) };
    },
    updateMany: async ({ where, data }) => {
      const list = rows().filter((x) => mockMatch(name, x, where));
      list.forEach((r) => mockApply(r, data));
      return { count: list.length };
    },
    groupBy: async () => [],
  };
}
const mockPrisma = {
  tenant: mockModel('tenant'),
  client: mockModel('client'),
  folder: mockModel('folder'),
  clientAccess: mockModel('clientAccess', { isActivated: false, passwordHash: null, passwordVersion: 0, lastLoginAt: null, activationToken: null, activationTokenHash: null }),
  clientAccessLog: mockModel('clientAccessLog'),
  document: mockModel('document'),
  emailLog: mockModel('emailLog'),
  clientReminder: mockModel('clientReminder'),
  timelineEvent: mockModel('timelineEvent'),
  auditLog: mockModel('auditLog'),
  user: mockModel('user'),
  tenantSettings: mockModel('tenantSettings'),
  $transaction: async (fn) => fn(mockPrisma),
};
// authenticate() charge l'utilisateur avec son cabinet.
const mockUserFind = mockPrisma.user.findUnique;
mockPrisma.user.findUnique = async (args) => mockUserFind({ ...args, include: { tenant: true } });

jest.mock('../../src/config/database', () => mockPrisma);
jest.mock('../../src/config/minio', () => ({
  getObject: async (bucket, key) => {
    if (!(key in mockMinio)) { const e = new Error('NoSuchKey'); e.code = 'NoSuchKey'; throw e; }
    return require('stream').Readable.from([mockMinio[key]]);
  },
}));
jest.mock('nodemailer', () => ({
  createTransport: (opts) => {
    mockSmtp.options.push(opts);
    return { sendMail: async (m) => { if (mockSmtp.fail) throw new Error('535 Authentication failed'); mockSmtp.sent.push(m); return { messageId: 'x' }; } };
  },
}));
jest.mock('../../src/services/notification.service', () => ({}));
jest.mock('../../src/services/html-to-pdf.service', () => ({}));

const SECRET = process.env.JWT_SECRET;
process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.FRONTEND_URL = 'https://extranet.exemple.test';

const extranetRouter = require('../../src/routes/extranet.routes');
const clientAccessRouter = require('../../src/routes/client-access.routes');
const clientRouter = require('../../src/routes/client.routes');
const { errorHandler } = require('../../src/middleware/errorHandler');
const emailService = require('../../src/services/email.service');
const { emailConfigStatus, MSG_DISABLED } = require('../../src/services/email.service');
const tpl = require('../../src/services/email-templates');
const extranetAccess = require('../../src/services/extranet-access.service');
const extranetJob = require('../../src/jobs/extranet.job');
const storageService = require('../../src/services/storage.service');

const app = express();
app.use(express.json());
app.use('/api/extranet', extranetRouter);
app.use('/api/client-access', clientAccessRouter);
app.use('/api/clients', clientRouter);
app.use(errorHandler);

const SCW_ENV = {
  EMAIL_SENDING_ENABLED: 'true', EMAIL_SMTP_HOST: 'smtp.tem.scaleway.com', EMAIL_SMTP_PORT: '587',
  EMAIL_SMTP_USER: 'projet-test', EMAIL_SMTP_PASSWORD: 'cle-test', EMAIL_FROM_ADDRESS: 'notifications@pragmavox-doc.com',
};
const GOOGLE_ENV = { EMAIL_SENDING_ENABLED: 'true', EMAIL_SMTP_HOST: 'smtp-relay.gmail.com', EMAIL_SMTP_PORT: '587', EMAIL_FROM_ADDRESS: 'secretariat@cabinet.exemple.test' };
const EMAIL_KEYS = [...Object.keys(SCW_ENV), 'EMAIL_FROM_NAME', 'SCW_TEM_SMTP_HOST', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
function emailOn() { Object.assign(process.env, SCW_ENV); }
function emailOff() { EMAIL_KEYS.forEach((k) => delete process.env[k]); }

let PW_HASH;
async function seed() {
  for (const k of Object.keys(mockDb.tables)) mockDb.tables[k] = {};
  Object.keys(mockMinio).forEach((k) => delete mockMinio[k]);
  mockSmtp.sent = []; mockSmtp.options = []; mockSmtp.fail = false;
  emailService._transporter = null; // transport recréé à chaque test (configuration propre au test)
  extranetRouter._resetForgotLimiter();
  const T = mockTable('tenant');
  T.T1 = { id: 'T1', name: 'Cabinet <Essai> & Associés', email: 'contact@cabinet.exemple.test' };
  T.T2 = { id: 'T2', name: 'Autre cabinet', email: 'autre@cabinet.exemple.test' };
  const C = mockTable('client');
  C.C1 = { id: 'C1', tenantId: 'T1', type: 'INDIVIDUAL', civilite: 'Mme', firstName: 'Anne', lastName: 'Durand', email: 'client@exemple.invalid' };
  C.C2 = { id: 'C2', tenantId: 'T1', type: 'INDIVIDUAL', firstName: 'Paul', lastName: '<img src=x onerror=alert(1)>', email: 'paul@exemple.invalid' };
  C.C3 = { id: 'C3', tenantId: 'T2', type: 'INDIVIDUAL', firstName: 'Eve', lastName: 'Martin', email: 'client@exemple.invalid' };
  const F = mockTable('folder');
  F.F1 = { id: 'F1', tenantId: 'T1', clientId: 'C1', reference: 'D-1', title: 'Dossier Durand', deletedAt: null, createdAt: new Date(1) };
  F.F1B = { id: 'F1B', tenantId: 'T1', clientId: 'C1', reference: 'D-2', title: 'Second dossier', deletedAt: null, createdAt: new Date(2) };
  F.F2 = { id: 'F2', tenantId: 'T1', clientId: 'C2', reference: 'D-3', title: 'Dossier Paul', deletedAt: null, createdAt: new Date(3) };
  F.F3 = { id: 'F3', tenantId: 'T2', clientId: 'C3', reference: 'X-1', title: 'Dossier autre cabinet', deletedAt: null, createdAt: new Date(4) };
  const A = mockTable('clientAccess');
  A.A1 = { id: 'A1', folderId: 'F1', email: 'client@exemple.invalid', isActivated: true, passwordHash: PW_HASH, passwordVersion: 0, createdAt: new Date(1), lastLoginAt: null };
  A.A3 = { id: 'A3', folderId: 'F3', email: 'client@exemple.invalid', isActivated: true, passwordHash: PW_HASH, passwordVersion: 0, createdAt: new Date(2), lastLoginAt: null };
  const U = mockTable('user');
  U.ADM1 = { id: 'ADM1', tenantId: 'T1', role: 'ADMIN', isActive: true };
  U.LAW1 = { id: 'LAW1', tenantId: 'T1', role: 'LAWYER', isActive: true };
  U.ASS1 = { id: 'ASS1', tenantId: 'T1', role: 'ASSISTANT', isActive: true };
}

function clientToken(accessId, extra = {}) {
  const a = mockDb.tables.clientAccess[accessId];
  const f = mockDb.tables.folder[a.folderId];
  return jwt.sign({ accessId, folderId: f.id, clientId: f.clientId, tenantId: f.tenantId, email: a.email, type: 'client', pv: a.passwordVersion, ...extra }, SECRET, { expiresIn: '1h' });
}
const cabinet = (userId) => `Bearer ${jwt.sign({ userId }, SECRET, { expiresIn: '1h' })}`;
const rows = (t) => Object.values(mockDb.tables[t] || {});
const flush = () => new Promise((r) => setTimeout(r, 20));

beforeAll(async () => { PW_HASH = await bcrypt.hash('MotDePasse-Client1', 4); });
beforeEach(async () => { emailOff(); await seed(); });
afterAll(() => emailOff());

// ===========================================================================
// 1. Porte d'envoi unique — Scaleway seulement, désactivée par défaut
// ===========================================================================
describe('EXT-1 · envoi d\'e-mails : un relais SMTP configuré, désactivé sans configuration', () => {
  test('sans configuration : désactivé, la raison nomme les variables (jamais de valeur)', () => {
    const st = emailConfigStatus({});
    expect(st.enabled).toBe(false);
    expect(st.reasons.join(' ')).toContain('EMAIL_SENDING_ENABLED');
  });
  test('ancienne configuration Gmail seule : TOUJOURS désactivé (aucun repli)', () => {
    expect(emailConfigStatus({ SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'x@gmail.com', EMAIL_SENDING_ENABLED: 'true' }).enabled).toBe(false);
  });
  test.each([
    ['hôte absent', { EMAIL_SMTP_HOST: '' }],
    ['hôte invalide', { EMAIL_SMTP_HOST: 'pas un hôte' }],
    ['expéditeur absent', { EMAIL_FROM_ADDRESS: '' }],
    ['expéditeur invalide', { EMAIL_FROM_ADDRESS: 'notifications' }],
    ['interrupteur absent', { EMAIL_SENDING_ENABLED: '' }],
    ['interrupteur autre que true', { EMAIL_SENDING_ENABLED: 'oui' }],
    ['identifiant sans mot de passe', { EMAIL_SMTP_PASSWORD: '' }],
    ['mot de passe sans identifiant', { EMAIL_SMTP_USER: '' }],
    ['port invalide', { EMAIL_SMTP_PORT: 'abc' }],
  ])('%s → désactivé', (_, over) => { expect(emailConfigStatus({ ...SCW_ENV, ...over }).enabled).toBe(false); });
  test('anciennes variables SCW_TEM_* seules : désactivé (plus lues)', () => {
    expect(emailConfigStatus({ EMAIL_SENDING_ENABLED: 'true', SCW_TEM_SMTP_HOST: 'smtp.tem.scaleway.com', SCW_TEM_SMTP_USER: 'u', SCW_TEM_SMTP_PASSWORD: 'p', EMAIL_FROM_ADDRESS: 'n@pragmavox-doc.com' }).enabled).toBe(false);
  });
  test('Scaleway (avec identifiant) → activé, authentifié', () => { expect(emailConfigStatus(SCW_ENV)).toEqual(expect.objectContaining({ enabled: true, authenticated: true })); });
  test('relais Google Workspace SANS identifiant (autorisation par IP) → activé, non authentifié', () => {
    expect(emailConfigStatus(GOOGLE_ENV)).toEqual(expect.objectContaining({ enabled: true, authenticated: false }));
  });
  test('port vide → 587 STARTTLS par défaut', () => { expect(emailConfigStatus({ ...GOOGLE_ENV, EMAIL_SMTP_PORT: '' }).enabled).toBe(true); });
  test('relais Google : transport sans authentification, TLS vérifié, nom d\'expéditeur configurable', async () => {
    Object.assign(process.env, GOOGLE_ENV, { EMAIL_FROM_NAME: 'Secrétariat Pragma Vox' });
    const r = await emailService.deliver({ tenantId: 'T1', to: 'client@exemple.invalid', subject: 'S', html: 'x', template: 't' });
    expect(r.status).toBe('sent');
    const opts = mockSmtp.options[mockSmtp.options.length - 1];
    expect(opts).toEqual(expect.objectContaining({ host: 'smtp-relay.gmail.com', port: 587, requireTLS: true, secure: false, tls: expect.objectContaining({ rejectUnauthorized: true, servername: 'smtp-relay.gmail.com' }) }));
    expect(opts.auth).toBeUndefined();
    expect(mockSmtp.sent[0].from).toEqual({ name: 'Secrétariat Pragma Vox', address: 'secretariat@cabinet.exemple.test' });
    expect(mockSmtp.sent[0].replyTo).toBe('contact@cabinet.exemple.test');
  });
  test('port 465 : TLS direct', async () => {
    Object.assign(process.env, SCW_ENV, { EMAIL_SMTP_PORT: '465' });
    await emailService.deliver({ tenantId: 'T1', to: 'client@exemple.invalid', subject: 'S', html: 'x', template: 't' });
    expect(mockSmtp.options[mockSmtp.options.length - 1]).toEqual(expect.objectContaining({ port: 465, secure: true, auth: { user: 'projet-test', pass: 'cle-test' } }));
  });

  test('désactivé : rien ne part, e-mail journalisé DISABLED « non envoyé : envoi désactivé »', async () => {
    const r = await emailService.deliver({ tenantId: 'T1', to: 'client@exemple.invalid', subject: 'S', html: '<p>x</p>', template: 't' });
    expect(r.status).toBe('disabled');
    expect(mockSmtp.sent).toHaveLength(0);
    expect(mockSmtp.options).toHaveLength(0);
    expect(rows('emailLog')).toEqual([expect.objectContaining({ status: 'DISABLED', errorMessage: MSG_DISABLED, tenantId: 'T1', to: 'client@exemple.invalid' })]);
  });
  test('activé (Scaleway) : TLS vérifié, expéditeur au nom du cabinet par défaut, réponse au cabinet, journal SENT', async () => {
    emailOn();
    const r = await emailService.deliver({ tenantId: 'T1', to: 'client@exemple.invalid', subject: 'S', html: '<p>x</p>', text: 'x', template: 't' });
    expect(r.status).toBe('sent');
    expect(mockSmtp.options[mockSmtp.options.length - 1]).toEqual(expect.objectContaining({ host: 'smtp.tem.scaleway.com', port: 587, requireTLS: true, auth: { user: 'projet-test', pass: 'cle-test' }, tls: expect.objectContaining({ rejectUnauthorized: true }) }));
    expect(mockSmtp.sent[0]).toEqual(expect.objectContaining({
      from: { name: 'Cabinet <Essai> & Associés', address: 'notifications@pragmavox-doc.com' }, replyTo: 'contact@cabinet.exemple.test', to: 'client@exemple.invalid', text: 'x',
    }));
    expect(rows('emailLog')[0].status).toBe('SENT');
  });
  test('activé mais refus du relais : FAILED journalisé, l\'appelant reçoit l\'échec (ne lève pas)', async () => {
    emailOn(); mockSmtp.fail = true;
    const r = await emailService.deliver({ tenantId: 'T1', to: 'client@exemple.invalid', subject: 'S', html: 'x', template: 't' });
    expect(r.status).toBe('failed');
    expect(rows('emailLog')[0]).toEqual(expect.objectContaining({ status: 'FAILED', errorMessage: expect.stringContaining('535') }));
  });
  test('le code ne contient plus aucune configuration Gmail ni variable SMTP_* ni transport direct', () => {
    const src = path.join(__dirname, '../../src');
    const files = [];
    (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.js$/.test(f)) files.push(p); } })(src);
    const code = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // commentaires ignorés
    const hits = files.filter((f) => /smtp\.gmail\.com|process\.env\.SMTP_|SCW_TEM|transporter\.sendMail|jfper54/.test(code(f)));
    expect(hits).toEqual([]);
  });
});

// ===========================================================================
// 2. Modèles : échappement, version texte
// ===========================================================================
describe('EXT-1 · modèles d\'e-mail', () => {
  test('les valeurs sont échappées (nom de client contenant du HTML)', () => {
    const m = tpl.invitation({ cabinet: 'Cab <b>', client: tpl.clientSalutation(mockDb.tables.client.C2), dossier: '<script>x</script>', link: 'https://e.test/a', validityDays: 7 });
    expect(m.html).not.toMatch(/<script>|<img src=x/);
    expect(m.html).toContain('&lt;script&gt;');
    expect(m.text).toContain('https://e.test/a');
    expect(m.text).toContain('valable 7 jours');
  });
  test('lien non http(s) neutralisé', () => {
    expect(tpl.invitation({ cabinet: 'C', client: '', dossier: 'd', link: 'javascript:alert(1)', validityDays: 7 }).html).not.toContain('javascript:');
  });
  test('formule de politesse : Madame Durand ; société : dénomination', () => {
    expect(tpl.clientSalutation(mockDb.tables.client.C1)).toBe('Madame Durand');
    expect(tpl.clientSalutation({ type: 'COMPANY', companyName: 'SARL Test' })).toBe('SARL Test');
  });
  test('e-mail regroupé : liste des documents, pluriel', () => {
    const m = tpl.documentsPartages({ cabinet: 'C', client: 'Madame Durand', dossier: 'D', documents: ['a.pdf', 'b.pdf'], link: 'https://e.test' });
    expect(m.subject).toContain('2 nouveaux documents');
    expect(m.text).toContain('– a.pdf\n– b.pdf');
  });
});

// ===========================================================================
// 3. Téléchargement / aperçu (point 1) — fichier déchiffré identique à l'original
// ===========================================================================
describe('EXT-1 · téléchargement déchiffré par le serveur', () => {
  const original = Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(5000)]);
  beforeEach(() => {
    const enc = storageService.encrypt(original);
    mockMinio['tenant/T1/doc-enc'] = enc.encryptedData;
    const D = mockTable('document');
    D.D1 = { id: 'D1', folderId: 'F1', tenantId: 'T1', name: 'Convention', originalName: 'convention signée.pdf', mimeType: 'application/pdf', visibleExtranet: true, deletedAt: null, isEncrypted: true, checksum: `abc|${enc.iv}|${enc.authTag}`, objectKey: 'tenant/T1/doc-enc' };
    D.DWORD = { id: 'DWORD', folderId: 'F1', tenantId: 'T1', name: 'Acte', originalName: 'acte.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', visibleExtranet: true, deletedAt: null, isEncrypted: false, checksum: 'x', objectKey: 'tenant/T1/word' };
    mockMinio['tenant/T1/word'] = Buffer.from('PK word');
    D.DH = { ...D.D1, id: 'DH', visibleExtranet: false };
    D.DX = { ...D.D1, id: 'DX', folderId: 'F3', tenantId: 'T2' };
    D.DLOST = { ...D.D1, id: 'DLOST', objectKey: 'absent' };
  });
  test('contenu téléchargé IDENTIQUE à l\'original (sha256), en pièce jointe, sans lien MinIO', async () => {
    const res = await request(app).get('/api/extranet/me/documents/D1/download').set('Authorization', `Bearer ${clientToken('A1')}`).buffer(true).parse((r, cb) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    expect(crypto.createHash('sha256').update(res.body).digest('hex')).toBe(crypto.createHash('sha256').update(original).digest('hex'));
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="convention signee\.pdf"; filename\*=UTF-8''convention%20sign%C3%A9e\.pdf$/);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(JSON.stringify(res.headers)).not.toMatch(/localhost|9003|X-Amz/i);
  });
  test('aperçu PDF : inline, en bac à sable', async () => {
    const res = await request(app).get('/api/extranet/me/documents/D1/view').set('Authorization', `Bearer ${clientToken('A1')}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^inline;/);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-security-policy']).toContain('sandbox');
  });
  test('aperçu d\'un fichier Word refusé (400) ; téléchargement autorisé', async () => {
    expect((await request(app).get('/api/extranet/me/documents/DWORD/view').set('Authorization', `Bearer ${clientToken('A1')}`)).status).toBe(400);
    expect((await request(app).get('/api/extranet/me/documents/DWORD/download').set('Authorization', `Bearer ${clientToken('A1')}`)).status).toBe(200);
  });
  test.each([['non partagé', 'DH'], ['autre cabinet', 'DX'], ['inexistant', 'NOPE']])('document %s → 404 (téléchargement et aperçu)', async (_, id) => {
    expect((await request(app).get(`/api/extranet/me/documents/${id}/download`).set('Authorization', `Bearer ${clientToken('A1')}`)).status).toBe(404);
    expect((await request(app).get(`/api/extranet/me/documents/${id}/view`).set('Authorization', `Bearer ${clientToken('A1')}`)).status).toBe(404);
  });
  test('fichier absent du stockage → 503 lisible, pas 500', async () => {
    const res = await request(app).get('/api/extranet/me/documents/DLOST/download').set('Authorization', `Bearer ${clientToken('A1')}`);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('DOCUMENT_UNAVAILABLE');
  });
  test('historique du dossier (point 3) : consulté / téléchargé, visibles par le cabinet', async () => {
    await request(app).get('/api/extranet/me/documents/D1/view').set('Authorization', `Bearer ${clientToken('A1')}`);
    await request(app).get('/api/extranet/me/documents/D1/download').set('Authorization', `Bearer ${clientToken('A1')}`);
    expect(rows('timelineEvent').map((e) => [e.type, e.folderId, e.documentId])).toEqual([
      ['extranet_document_consulte', 'F1', 'D1'], ['extranet_document_telecharge', 'F1', 'D1'],
    ]);
    await flush();
    expect(rows('clientAccessLog').map((l) => l.action)).toEqual(expect.arrayContaining(['DOCUMENT_VIEW:D1', 'DOCUMENT_DOWNLOAD:D1', 'API_REQUEST GET /api/extranet/me/documents/D1/download 200 doc=D1']));
  });
});

// ===========================================================================
// 4–6. Invitation : accès actif jamais coupé, statut réel de l'e-mail, relances
// ===========================================================================
describe('EXT-1 · invitation et réinvitation', () => {
  const invite = (user, body) => request(app).post('/api/client-access/invite').set('Authorization', cabinet(user)).send(body);

  test('envoi désactivé : accès créé, 200 avec le message exact, e-mail journalisé non envoyé, historique exact', async () => {
    const res = await invite('ADM1', { folderId: 'F2', email: 'paul@exemple.invalid' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Accès créé, e-mail non envoyé : l\'envoi d\'e-mails n\'est pas encore configuré.');
    expect(res.body.warning).toBe(true);
    expect(res.body.data.emailStatus).toBe('disabled');
    const acc = rows('clientAccess').find((a) => a.folderId === 'F2');
    expect(acc).toEqual(expect.objectContaining({ isActivated: false, activationToken: null, invitationEmailStatus: 'disabled' }));
    expect(acc.activationTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows('emailLog')[0].status).toBe('DISABLED');
    expect(rows('timelineEvent')[0]).toEqual(expect.objectContaining({ type: 'extranet_invitation_echec', description: expect.stringContaining('NON envoyée') }));
  });
  test('envoi activé : 200 « Invitation envoyée », le lien contient un jeton dont SEUL le haché est stocké', async () => {
    emailOn();
    const res = await invite('LAW1', { folderId: 'F2', email: 'paul@exemple.invalid' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Invitation envoyée à paul@exemple.invalid.');
    const link = mockSmtp.sent[0].text.match(/\/extranet\/activate\/([0-9a-f]{64})/)[1];
    const acc = rows('clientAccess').find((a) => a.folderId === 'F2');
    expect(acc.activationTokenHash).toBe(crypto.createHash('sha256').update(link).digest('hex'));
    expect(JSON.stringify(rows('clientAccess'))).not.toContain(link);
    expect(mockSmtp.sent[0].html).not.toContain('<img src=x');
  });
  test('envoi en échec : 502 INVITATION_EMAIL_FAILED, l\'écran n\'affiche plus « envoyée »', async () => {
    emailOn(); mockSmtp.fail = true;
    const res = await invite('ADM1', { folderId: 'F2', email: 'paul@exemple.invalid' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('INVITATION_EMAIL_FAILED');
    expect(res.body.error.message).not.toMatch(/^Invitation envoyée/);
  });
  test('D2 : un ASSISTANT ne peut pas inviter (403)', async () => {
    expect((await invite('ASS1', { folderId: 'F2', email: 'paul@exemple.invalid' })).status).toBe(403);
  });
  test('réinvitation d\'un client ACTIF : accès inchangé (mot de passe conservé, toujours actif), e-mail « espace disponible »', async () => {
    emailOn();
    const before = { ...mockDb.tables.clientAccess.A1 };
    const res = await request(app).post('/api/client-access/A1/resend').set('Authorization', cabinet('ADM1'));
    expect(res.status).toBe(200);
    const after = mockDb.tables.clientAccess.A1;
    expect([after.isActivated, after.passwordHash, after.passwordVersion]).toEqual([true, before.passwordHash, 0]);
    expect(mockSmtp.sent[0].subject).toContain('Votre espace client sécurisé');
    expect(mockSmtp.sent[0].text).toContain('/extranet/login');
    expect(rows('clientReminder')).toHaveLength(0); // pas de relance : rien à activer
    // la session ouverte reste valide
    expect((await request(app).get('/api/extranet/me').set('Authorization', `Bearer ${clientToken('A1')}`)).status).toBe(200);
  });
  test('fiche client : nouveau dossier d\'un client déjà actif → ouvert directement avec le même mot de passe', async () => {
    const res = await request(app).post('/api/clients/C1/invite-extranet').set('Authorization', cabinet('ADM1'));
    expect(res.status).toBe(200);
    const b = rows('clientAccess').find((a) => a.folderId === 'F1B');
    expect([b.isActivated, b.passwordHash]).toEqual([true, PW_HASH]);
    expect(res.body.data).toEqual(expect.objectContaining({ alreadyActive: 2, created: 0, emailStatus: 'disabled' }));
  });
  test('relances (point 6) : 3 relances J+3/J+7/J+14 programmées, les précédentes annulées', async () => {
    await invite('ADM1', { folderId: 'F2', email: 'paul@exemple.invalid' });
    await invite('ADM1', { folderId: 'F2', email: 'paul@exemple.invalid' });
    const rem = rows('clientReminder');
    expect(rem.filter((r) => r.status === 'cancelled')).toHaveLength(3);
    const pending = rem.filter((r) => r.status === 'pending').sort((a, b) => a.reminderNumber - b.reminderNumber);
    expect(pending.map((r) => Math.round((r.scheduledAt - Date.now()) / 86400000))).toEqual([3, 7, 14]);
    expect(pending.every((r) => r.type === 'extranet_invitation' && r.clientId === 'C2')).toBe(true);
  });
  test('activation par le lien : accès activé, jeton effacé, relances annulées, historique « activé »', async () => {
    emailOn();
    await invite('ADM1', { folderId: 'F2', email: 'paul@exemple.invalid' });
    const token = mockSmtp.sent[0].text.match(/\/extranet\/activate\/([0-9a-f]{64})/)[1];
    expect((await request(app).get(`/api/extranet/verify-token/${token}`)).status).toBe(200);
    const res = await request(app).post('/api/extranet/activate').send({ token, password: 'NouveauMotDePasse1' });
    expect(res.status).toBe(200);
    const acc = rows('clientAccess').find((a) => a.folderId === 'F2');
    expect([acc.isActivated, acc.activationTokenHash]).toEqual([true, null]);
    expect(rows('clientReminder').every((r) => r.status === 'cancelled')).toBe(true);
    expect(rows('timelineEvent').map((e) => e.type)).toContain('extranet_active');
    expect((await request(app).post('/api/extranet/activate').send({ token, password: 'NouveauMotDePasse1' })).status).toBe(404); // usage unique
    expect((await request(app).get('/api/extranet/me').set('Authorization', `Bearer ${res.body.data.token}`)).status).toBe(200);
  });
  test('ancien jeton d\'activation EN CLAIR (avant EXT-1) : refusé', async () => {
    mockTable('clientAccess').OLD = { id: 'OLD', folderId: 'F2', email: 'paul@exemple.invalid', isActivated: false, activationToken: 'ancien', tokenExpiresAt: new Date(Date.now() + 864e5), createdAt: new Date() };
    expect((await request(app).get('/api/extranet/verify-token/ancien')).status).toBe(404);
  });
});

// ===========================================================================
// 6 bis. Tâche planifiée : relances et e-mail regroupé
// ===========================================================================
describe('EXT-1 · tâche planifiée', () => {
  const MONDAY_10H_PARIS = new Date('2026-12-07T09:00:00Z');
  test('plage d\'envoi : lundi-vendredi 9 h–18 h heure de Paris', () => {
    expect(extranetJob.inReminderWindow(MONDAY_10H_PARIS)).toBe(true);
    expect(extranetJob.inReminderWindow(new Date('2026-12-06T10:00:00Z'))).toBe(false); // dimanche
    expect(extranetJob.inReminderWindow(new Date('2026-12-07T07:30:00Z'))).toBe(false); // 8 h 30
    expect(extranetJob.inReminderWindow(new Date('2026-12-07T17:00:00Z'))).toBe(false); // 18 h
  });
  test('relance due : nouveau lien (ancien jeton invalidé), statut sent, historique', async () => {
    emailOn();
    await extranetAccess.inviteClient({ tenant: { id: 'T1' }, client: mockDb.tables.client.C2, folders: [mockDb.tables.folder.F2], email: 'paul@exemple.invalid', userId: 'ADM1' });
    const firstHash = rows('clientAccess').find((a) => a.folderId === 'F2').activationTokenHash;
    rows('clientReminder').forEach((r) => { r.scheduledAt = new Date('2026-12-01'); });
    mockSmtp.sent = [];
    const out = await extranetJob.runInvitationReminders(MONDAY_10H_PARIS);
    expect(out.processed).toBe(3);
    expect(rows('clientAccess').find((a) => a.folderId === 'F2').activationTokenHash).not.toBe(firstHash);
    expect(mockSmtp.sent[0].subject).toContain('Rappel : votre espace client vous attend');
    expect(rows('clientReminder').every((r) => r.status === 'sent')).toBe(true);
  });
  test('relance hors plage : rien n\'est traité', async () => {
    await extranetAccess.inviteClient({ tenant: { id: 'T1' }, client: mockDb.tables.client.C2, folders: [mockDb.tables.folder.F2], email: 'paul@exemple.invalid' });
    rows('clientReminder').forEach((r) => { r.scheduledAt = new Date('2026-12-01'); });
    expect((await extranetJob.runInvitationReminders(new Date('2026-12-06T10:00:00Z'))).outsideWindow).toBe(true);
    expect(rows('clientReminder').every((r) => r.status === 'pending')).toBe(true);
  });
  test('envoi désactivé : relance « not_sent », jamais « sent »', async () => {
    await extranetAccess.inviteClient({ tenant: { id: 'T1' }, client: mockDb.tables.client.C2, folders: [mockDb.tables.folder.F2], email: 'paul@exemple.invalid' });
    rows('clientReminder').forEach((r) => { r.scheduledAt = new Date('2026-12-01'); });
    await extranetJob.runInvitationReminders(MONDAY_10H_PARIS);
    expect(rows('clientReminder').map((r) => r.status)).toEqual(['not_sent', 'not_sent', 'not_sent']);
  });
  test('client activé entre-temps : relance annulée, aucun e-mail', async () => {
    emailOn();
    await extranetAccess.inviteClient({ tenant: { id: 'T1' }, client: mockDb.tables.client.C2, folders: [mockDb.tables.folder.F2], email: 'paul@exemple.invalid' });
    rows('clientAccess').forEach((a) => { a.isActivated = true; });
    rows('clientReminder').forEach((r) => { r.scheduledAt = new Date('2026-12-01'); });
    mockSmtp.sent = [];
    await extranetJob.runInvitationReminders(MONDAY_10H_PARIS);
    expect(mockSmtp.sent).toHaveLength(0);
    expect(rows('clientReminder').every((r) => r.status === 'cancelled')).toBe(true);
  });

  function share(id, folderId, minutesAgo, now) {
    mockTable('document')[id] = { id, folderId, tenantId: mockDb.tables.folder[folderId].tenantId, name: `${id}.pdf`, visibleExtranet: true, deletedAt: null, extranetSharedAt: new Date(now - minutesAgo * 60000), extranetNotifiedAt: null };
  }
  test('e-mail regroupé (point 2) : UN e-mail par dossier listant les documents, après 15 min sans nouveau partage', async () => {
    emailOn();
    const now = Date.now();
    share('P1', 'F1', 40, now); share('P2', 'F1', 20, now); share('P3', 'F1', 16, now);
    await extranetJob.runShareDigest(new Date(now));
    expect(mockSmtp.sent).toHaveLength(1);
    expect(mockSmtp.sent[0].to).toBe('client@exemple.invalid');
    expect(mockSmtp.sent[0].subject).toContain('3 nouveaux documents');
    expect(mockSmtp.sent[0].text).toMatch(/P1\.pdf[\s\S]*P2\.pdf[\s\S]*P3\.pdf/);
    expect(rows('document').every((d) => d.extranetNotifiedAt)).toBe(true);
    await extranetJob.runShareDigest(new Date(now + 3600e3));
    expect(mockSmtp.sent).toHaveLength(1); // jamais deux fois
  });
  test('partage récent (< 15 min) dans le dossier : on attend', async () => {
    emailOn();
    const now = Date.now();
    share('P1', 'F1', 40, now); share('P2', 'F1', 5, now);
    await extranetJob.runShareDigest(new Date(now));
    expect(mockSmtp.sent).toHaveLength(0);
  });
  test('documents partagés AVANT EXT-1 (sans date de partage) : aucun envoi rétroactif', async () => {
    emailOn();
    mockTable('document').OLD = { id: 'OLD', folderId: 'F1', tenantId: 'T1', name: 'ancien.pdf', visibleExtranet: true, deletedAt: null, extranetSharedAt: null, extranetNotifiedAt: null };
    await extranetJob.runShareDigest(new Date());
    expect(mockSmtp.sent).toHaveLength(0);
  });
  test('envoi désactivé : lot marqué traité (pas de rafale à l\'activation) et historique « NON envoyé »', async () => {
    const now = Date.now();
    share('P1', 'F1', 40, now);
    await extranetJob.runShareDigest(new Date(now));
    expect(rows('emailLog')[0].status).toBe('DISABLED');
    expect(mockDb.tables.document.P1.extranetNotifiedAt).toBeTruthy();
    expect(rows('timelineEvent')[0].description).toContain('NON envoyé');
  });
});

// ===========================================================================
// 7. Mot de passe oublié / réinitialisation / changement
// ===========================================================================
describe('EXT-1 · mot de passe', () => {
  const forgot = (email) => request(app).post('/api/extranet/forgot-password').send({ email });

  test('réponse identique, que l\'adresse existe ou non', async () => {
    const a = await forgot('client@exemple.invalid');
    const b = await forgot('inconnu@exemple.invalid');
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body).toEqual(b.body);
  });
  test('un lien par cabinet pour une adresse présente dans deux cabinets ; seul le haché est stocké', async () => {
    emailOn();
    await forgot('client@exemple.invalid');
    expect(mockSmtp.sent).toHaveLength(2);
    expect(mockSmtp.sent.map((m) => m.from.name).sort()).toEqual(['Autre cabinet', 'Cabinet <Essai> & Associés']);
    const tok = mockSmtp.sent[0].text.match(/reset-password\/([0-9a-f]{64})/)[1];
    expect(JSON.stringify(rows('clientAccess'))).not.toContain(tok);
  });
  test('D4 : 3 demandes par heure et par adresse, au-delà rien n\'est envoyé', async () => {
    emailOn();
    for (let i = 0; i < 5; i += 1) await forgot('client@exemple.invalid'); // eslint-disable-line no-await-in-loop
    expect(mockSmtp.sent).toHaveLength(6); // 3 demandes × 2 cabinets
  });
  test('réinitialisation : usage unique, durée 30 min, sessions ouvertes fermées, connexion avec le nouveau mot de passe', async () => {
    emailOn();
    const oldSession = clientToken('A1');
    await forgot('client@exemple.invalid');
    const mail = mockSmtp.sent.find((m) => m.from.name.startsWith('Cabinet'));
    const tok = mail.text.match(/reset-password\/([0-9a-f]{64})/)[1];
    const a1 = mockDb.tables.clientAccess.A1;
    expect(Math.round((a1.resetTokenExpiresAt - Date.now()) / 60000)).toBe(30);
    expect((await request(app).post('/api/extranet/reset-password').send({ token: tok, password: 'court' })).status).toBe(400);
    const ok = await request(app).post('/api/extranet/reset-password').send({ token: tok, password: 'NouveauSecret2026' });
    expect(ok.status).toBe(200);
    expect((await request(app).post('/api/extranet/reset-password').send({ token: tok, password: 'EncoreAutre2026x' })).status).toBe(400);
    expect((await request(app).get('/api/extranet/me').set('Authorization', `Bearer ${oldSession}`)).status).toBe(401);
    expect(mockDb.tables.clientAccess.A3.passwordHash).toBe(PW_HASH); // l'autre cabinet n'est pas touché
    const login = await request(app).post('/api/extranet/login').send({ email: 'client@exemple.invalid', password: 'NouveauSecret2026' });
    expect(login.status).toBe(200);
    expect(login.body.data.access.folder.id).toBe('F1');
  });
  test('lien expiré → 400', async () => {
    emailOn();
    await forgot('client@exemple.invalid');
    const tok = mockSmtp.sent[0].text.match(/reset-password\/([0-9a-f]{64})/)[1];
    rows('clientAccess').forEach((a) => { a.resetTokenExpiresAt = new Date(Date.now() - 1000); });
    expect((await request(app).post('/api/extranet/reset-password').send({ token: tok, password: 'NouveauSecret2026' })).status).toBe(400);
  });
  test('changement par le client connecté : mot de passe actuel exigé, nouveau jeton, autres sessions fermées (D12)', async () => {
    const other = clientToken('A1');
    const bad = await request(app).post('/api/extranet/me/change-password').set('Authorization', `Bearer ${clientToken('A1')}`).send({ currentPassword: 'faux', newPassword: 'NouveauSecret2026' });
    expect(bad.status).toBe(400);
    const res = await request(app).post('/api/extranet/me/change-password').set('Authorization', `Bearer ${clientToken('A1')}`).send({ currentPassword: 'MotDePasse-Client1', newPassword: 'NouveauSecret2026' });
    expect(res.status).toBe(200);
    expect(jwt.verify(res.body.data.token, SECRET).pv).toBe(1);
    expect((await request(app).get('/api/extranet/me').set('Authorization', `Bearer ${res.body.data.token}`)).status).toBe(200);
    expect((await request(app).get('/api/extranet/me').set('Authorization', `Bearer ${other}`)).status).toBe(401);
  });
  test('D5 : session client de 7 jours ; D13 : messagerie et agenda masqués', async () => {
    const login = await request(app).post('/api/extranet/login').send({ email: 'client@exemple.invalid', password: 'MotDePasse-Client1' });
    const p = jwt.verify(login.body.data.token, SECRET);
    expect(p.exp - p.iat).toBe(7 * 86400);
    const me = await request(app).get('/api/extranet/me').set('Authorization', `Bearer ${login.body.data.token}`);
    expect(me.body.data.features).toEqual({ enableMessaging: false, enableAgenda: false });
  });
});
