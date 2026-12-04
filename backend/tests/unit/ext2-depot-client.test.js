/**
 * EXT-2 (points 9 à 11) — Dépôt de pièces par le CLIENT et réponse aux demandes du cabinet.
 *  - mêmes contrôles que le cabinet : type RÉEL (signature) + extension cohérente, taille D6, chiffrement au repos,
 *    clé de stockage sans le nom d'origine (EXT-1 B) ;
 *  - quota D7 (fichiers par jour et par client, heure de Paris) ;
 *  - alerte D9 : cloche + e-mail au créateur du dossier et aux administrateurs actifs, jamais à un autre cabinet ;
 *    e-mail journalisé « non envoyé » tant que l'envoi n'est pas configuré ;
 *  - ATTAQUES : autre client, autre cabinet, dossier sans accès activé, demande d'un autre dossier, .exe renommé,
 *    fichier trop gros, 31e fichier du jour → refus clairs, jamais 500.
 */
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

// ---------------------------------------------------------------- fausse base (filtres imbriqués utilisés par le code)
const mockStore = { objects: {} };
const mockSmtp = { sent: [] };
const TABLES = ['document', 'folder', 'clientAccess', 'client', 'tenant', 'user', 'documentRequest', 'auditLog', 'timelineEvent',
  'clientAccessLog', 'notification', 'notificationPreference', 'emailLog'];
const mockRows = Object.fromEntries(TABLES.map((t) => [t, {}]));
let mockSeq = 0;
const RELATIONS = { // champ relationnel → [table cible, clé étrangère sur la ligne]
  folder: ['folder', 'folderId'], uploadedByClientAccess: ['clientAccess', 'uploadedByClientAccessId'],
  responseDocument: ['document', 'responseDocumentId'], client: ['client', 'clientId'], tenant: ['tenant', 'tenantId'],
};
function mockMatch(table, row, where) {
  return Object.entries(where || {}).every(([k, v]) => {
    if (k === 'clientAccesses') return Object.values(mockRows.clientAccess).some((a) => a.folderId === row.id && mockMatch('clientAccess', a, v.some));
    if (RELATIONS[k] && v && typeof v === 'object' && !(v instanceof Date)) {
      const [t, fk] = RELATIONS[k]; const target = mockRows[t][row[fk]];
      return !!target && mockMatch(t, target, v);
    }
    const val = row[k] ?? null;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('in' in v) return v.in.includes(val);
      if ('gte' in v) return val !== null && new Date(val) >= v.gte;
      if ('not' in v) return val !== v.not;
    }
    return val === (v ?? null);
  });
}
function mockShape(table, row, spec) {
  if (!spec) return { ...row };
  const out = spec.select ? Object.fromEntries(Object.keys(spec.select).filter((k) => !RELATIONS[k]).map((k) => [k, row[k]])) : { ...row };
  const rel = { ...(spec.select || {}), ...(spec.include || {}) };
  for (const [k, sub] of Object.entries(rel)) {
    if (!RELATIONS[k] || !sub) continue;
    const [t, fk] = RELATIONS[k]; const target = mockRows[t][row[fk]];
    out[k] = target ? mockShape(t, target, sub === true ? null : sub) : null;
  }
  return out;
}
const mockModel = (t) => ({
  findFirst: async ({ where, include, select } = {}) => { const r = Object.values(mockRows[t]).find((x) => mockMatch(t, x, where)); return r ? mockShape(t, r, { include, select }) : null; },
  findUnique: async ({ where, include, select }) => {
    const r = where.id ? mockRows[t][where.id] : Object.values(mockRows[t]).find((x) => mockMatch(t, x, where));
    return r ? mockShape(t, r, (include || select) ? { include, select } : null) : null;
  },
  findMany: async ({ where, select, include } = {}) => Object.values(mockRows[t]).filter((x) => mockMatch(t, x, where)).map((r) => mockShape(t, r, (include || select) ? { include, select } : null)),
  count: async ({ where } = {}) => Object.values(mockRows[t]).filter((x) => mockMatch(t, x, where)).length,
  create: async ({ data }) => { mockSeq += 1; const row = { id: `${t}-${mockSeq}`, createdAt: new Date(), ...data }; mockRows[t][row.id] = row; return { ...row }; },
  update: async ({ where, data }) => Object.assign(mockRows[t][where.id], data),
  updateMany: async ({ where, data }) => { const rs = Object.values(mockRows[t]).filter((x) => mockMatch(t, x, where)); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; },
});
const mockPrisma = Object.fromEntries(TABLES.map((t) => [t, mockModel(t)]));
mockPrisma.$executeRaw = async (strings, checksum, iv, authTag, id) => { mockRows.document[id].checksum = `${checksum}|${iv}|${authTag}`; return 1; };

jest.mock('../../src/config/database', () => mockPrisma);
jest.mock('../../src/config/minio', () => ({
  putObject: async (bucket, key, data, size, meta) => {
    for (const v of Object.values(meta || {})) if (!/^[\x20-\x7e]*$/.test(String(v))) throw new Error('SignatureDoesNotMatch');
    mockStore.objects[key] = Buffer.from(data); return {};
  },
  getObject: async (bucket, key) => require('stream').Readable.from([mockStore.objects[key]]),
}));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: async (m) => { mockSmtp.sent.push(m); return { messageId: 'x' }; } }) }));
jest.mock('../../src/services/html-to-pdf.service', () => ({}));

process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
const SECRET = process.env.JWT_SECRET;
const extranetRouter = require('../../src/routes/extranet.routes');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { checkClientUpload, assertAllowedUpload } = require('../../src/utils/file-type');
const { startOfParisDay } = require('../../src/services/extranet-deposit.service');
const emailService = require('../../src/services/email.service');

const app = express();
app.use(express.json());
app.use('/api/extranet', extranetRouter);
app.use(errorHandler);

const EMAIL_KEYS = ['EMAIL_SENDING_ENABLED', 'EMAIL_SMTP_HOST', 'EMAIL_SMTP_PORT', 'EMAIL_SMTP_USER', 'EMAIL_SMTP_PASSWORD', 'EMAIL_FROM_ADDRESS', 'EMAIL_FROM_NAME',
  'EXTRANET_UPLOAD_MAX_MB', 'EXTRANET_UPLOAD_DAILY_QUOTA'];
const savedEnv = Object.fromEntries(EMAIL_KEYS.map((k) => [k, process.env[k]]));
afterAll(() => { for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

// ---------------------------------------------------------------- fichiers de test (contenus réels)
const PDF = (tag = '') => Buffer.from(`%PDF-1.4\n% ${tag} ${crypto.randomBytes(8).toString('hex')}\n%%EOF\n`, 'latin1');
const PNG = Buffer.concat([Buffer.from('89504E470D0A1A0A', 'hex'), crypto.randomBytes(32)]);
const JPG = Buffer.concat([Buffer.from('FFD8FFE0', 'hex'), crypto.randomBytes(32)]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic', 'latin1'), Buffer.from([0, 0, 0, 0]), Buffer.from('mif1heic', 'latin1'), crypto.randomBytes(32)]);
const EXE = Buffer.concat([Buffer.from('MZ', 'latin1'), Buffer.from([0x90, 0, 3, 0]), crypto.randomBytes(64)]);
const DOCX = Buffer.concat([Buffer.from('504B0304', 'hex'), Buffer.alloc(26), Buffer.from('[Content_Types].xml word/document.xml', 'latin1')]);
const XLSX = Buffer.concat([Buffer.from('504B0304', 'hex'), Buffer.alloc(26), Buffer.from('[Content_Types].xml xl/workbook.xml', 'latin1')]);
const ODT = Buffer.concat([Buffer.from('504B0304', 'hex'), Buffer.alloc(26), Buffer.from('mimetypeapplication/vnd.oasis.opendocument.text', 'latin1'), crypto.randomBytes(16)]);
const DOC = Buffer.concat([Buffer.from('D0CF11E0A1B11AE1', 'hex'), crypto.randomBytes(32)]);

const token = (accessId, folderId, clientId, tenantId) => jwt.sign({ accessId, folderId, clientId, tenantId, email: 'c@exemple.invalid', type: 'client', pv: 0 }, SECRET, { expiresIn: '1h' });
const TOK = { C1: () => token('A1', 'F1', 'C1', 'T1'), C2: () => token('A2', 'F2', 'C2', 'T1'), C3: () => token('A3', 'F3', 'C3', 'T2') };
const deposer = (tok, folderId, buf, name, extra = (r) => r) => extra(request(app).post(`/api/extranet/me/folders/${folderId}/documents`).set('Authorization', `Bearer ${tok}`))
  .attach('file', buf, { filename: name, contentType: 'application/octet-stream' });
const repondre = (tok, reqId, buf, name) => request(app).post(`/api/extranet/me/document-requests/${reqId}/respond`).set('Authorization', `Bearer ${tok}`)
  .field('notes', 'Voici la pièce').attach('file', buf, { filename: name, contentType: 'application/pdf' });
const docs = () => Object.values(mockRows.document);
const clientDocs = () => docs().filter((d) => d.uploadedByClientAccessId);

beforeEach(() => {
  for (const t of TABLES) mockRows[t] = {};
  mockStore.objects = {}; mockSmtp.sent = [];
  for (const k of EMAIL_KEYS) delete process.env[k];
  emailService._transporter = null;
  Object.assign(mockRows.tenant, { T1: { id: 'T1', name: 'Cabinet Un', email: 'contact@un.exemple.invalid' }, T2: { id: 'T2', name: 'Cabinet Deux', email: 'contact@deux.exemple.invalid' } });
  Object.assign(mockRows.client, {
    C1: { id: 'C1', tenantId: 'T1', type: 'INDIVIDUAL', firstName: 'Anne', lastName: 'Lefèvre' },
    C2: { id: 'C2', tenantId: 'T1', type: 'INDIVIDUAL', firstName: 'Paul', lastName: 'Autre' },
    C3: { id: 'C3', tenantId: 'T2', type: 'COMPANY', companyName: 'Société Trois' },
  });
  Object.assign(mockRows.folder, {
    F1: { id: 'F1', tenantId: 'T1', clientId: 'C1', deletedAt: null, reference: 'D-001', title: 'Succession', createdById: 'U1' },
    F1b: { id: 'F1b', tenantId: 'T1', clientId: 'C1', deletedAt: null, reference: 'D-002', title: 'Sans accès', createdById: 'U1' },
    F1c: { id: 'F1c', tenantId: 'T1', clientId: 'C1', deletedAt: null, reference: 'D-003', title: 'Deuxième dossier', createdById: 'U2' },
    F2: { id: 'F2', tenantId: 'T1', clientId: 'C2', deletedAt: null, reference: 'D-010', title: 'Autre client', createdById: 'U1' },
    F3: { id: 'F3', tenantId: 'T2', clientId: 'C3', deletedAt: null, reference: 'X-1', title: 'Autre cabinet', createdById: 'U9' },
  });
  Object.assign(mockRows.clientAccess, {
    A1: { id: 'A1', folderId: 'F1', email: 'c@exemple.invalid', isActivated: true, passwordVersion: 0 },
    A1b: { id: 'A1b', folderId: 'F1b', email: 'c@exemple.invalid', isActivated: false, passwordVersion: 0 },
    A1c: { id: 'A1c', folderId: 'F1c', email: 'c@exemple.invalid', isActivated: true, passwordVersion: 0 },
    A2: { id: 'A2', folderId: 'F2', email: 'c@exemple.invalid', isActivated: true, passwordVersion: 0 },
    A3: { id: 'A3', folderId: 'F3', email: 'c@exemple.invalid', isActivated: true, passwordVersion: 0 },
  });
  Object.assign(mockRows.user, {
    U1: { id: 'U1', tenantId: 'T1', role: 'LAWYER', isActive: true, email: 'avocat@un.exemple.invalid' },
    U2: { id: 'U2', tenantId: 'T1', role: 'ADMIN', isActive: true, email: 'admin@un.exemple.invalid' },
    U3: { id: 'U3', tenantId: 'T1', role: 'ADMIN', isActive: false, email: 'ancien@un.exemple.invalid' },
    U4: { id: 'U4', tenantId: 'T1', role: 'ASSISTANT', isActive: true, email: 'assistant@un.exemple.invalid' },
    U9: { id: 'U9', tenantId: 'T2', role: 'ADMIN', isActive: true, email: 'admin@deux.exemple.invalid' },
  });
  Object.assign(mockRows.documentRequest, {
    R1: { id: 'R1', folderId: 'F1', tenantId: 'T1', title: 'Pièce d\'identité', status: 'PENDING', createdById: 'U1', createdAt: new Date() },
    R1done: { id: 'R1done', folderId: 'F1', tenantId: 'T1', title: 'Ancienne demande', status: 'COMPLETED', createdById: 'U1', createdAt: new Date() },
    R1b: { id: 'R1b', folderId: 'F1b', tenantId: 'T1', title: 'Dossier sans accès', status: 'PENDING', createdById: 'U1', createdAt: new Date() },
    R2: { id: 'R2', folderId: 'F2', tenantId: 'T1', title: 'Autre client', status: 'PENDING', createdById: 'U1', createdAt: new Date() },
    R3: { id: 'R3', folderId: 'F3', tenantId: 'T2', title: 'Autre cabinet', status: 'PENDING', createdById: 'U9', createdAt: new Date() },
  });
});

describe('EXT-2 · dépôt client : contrôles identiques au cabinet', () => {
  test('PDF au nom accentué → 201 ; chiffré au repos ; clé sans le nom ; auteur = le client ; non partagé', async () => {
    const content = PDF('a');
    const res = await deposer(TOK.C1(), 'F1', content, 'Avis d’imposition 2025 – n° 3.pdf');
    expect(res.status).toBe(201);
    expect(res.body.data.document).toEqual(expect.objectContaining({ originalName: 'Avis d’imposition 2025 – n° 3.pdf', mimeType: 'application/pdf' }));
    const d = clientDocs()[0];
    expect(d).toEqual(expect.objectContaining({ folderId: 'F1', tenantId: 'T1', uploadedByClientAccessId: 'A1', createdById: 'U1', visibleExtranet: false, isEncrypted: true }));
    expect(d.originalName).toBe('Avis d’imposition 2025 – n° 3.pdf');
    expect(d.objectKey).toMatch(/^T1\/documents\/\d{13}-[0-9a-f]{16}\.pdf$/);
    expect(d.checksum.split('|')).toHaveLength(3);
    expect(mockStore.objects[d.objectKey].equals(content)).toBe(false); // chiffré
    expect(Object.values(mockRows.auditLog)[0]).toEqual(expect.objectContaining({ action: 'DOCUMENT_UPLOADED_BY_CLIENT', userId: null, tenantId: 'T1' }));
    expect(Object.values(mockRows.timelineEvent).map((e) => e.type)).toContain('extranet_depot_client');
  });

  test.each([
    ['PNG', PNG, 'photo.png', 'image/png'],
    ['JPEG', JPG, 'scan.JPEG', 'image/jpeg'],
    ['HEIC (photo de téléphone)', HEIC, 'IMG_0042.HEIC', 'image/heic'],
    ['Word .docx', DOCX, 'courrier.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['Word .doc', DOC, 'ancien.doc', 'application/msword'],
    ['OpenDocument .odt', ODT, 'note.odt', 'application/vnd.oasis.opendocument.text'],
  ])('%s accepté, type MIME déduit du contenu', async (_, buf, name, mime) => {
    const res = await deposer(TOK.C1(), 'F1', buf, name);
    expect(res.status).toBe(201);
    expect(clientDocs()[0].mimeType).toBe(mime);
  });

  test.each([
    ['.exe renommé en .pdf', EXE, 'facture.pdf'],
    ['.exe sous son nom', EXE, 'setup.exe'],
    ['PDF sous une extension .exe', PDF(), 'piege.exe'],
    ['tableur (ZIP) renommé en .docx', XLSX, 'compta.docx'],
    ['PDF sans extension', PDF(), 'document'],
    ['HTML renommé en .png', Buffer.from('<html><script>alert(1)</script></html>'), 'image.png'],
  ])('%s → 415, rien de stocké', async (_, buf, name) => {
    const res = await deposer(TOK.C1(), 'F1', buf, name);
    expect(res.status).toBe(415);
    expect(res.body.error).toEqual(expect.objectContaining({ code: 'UNSUPPORTED_FILE_TYPE', message: expect.stringContaining('Formats acceptés') }));
    expect(docs()).toHaveLength(0);
    expect(Object.keys(mockStore.objects)).toHaveLength(0);
  });

  test('taille D6 : 21 Mo → 413 avec message clair (20 Mo max), rien de stocké', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(21 * 1024 * 1024, 0x20)]);
    const res = await deposer(TOK.C1(), 'F1', big, 'gros.pdf');
    expect(res.status).toBe(413);
    expect(res.body.error).toEqual({ code: 'FILE_TOO_LARGE', message: 'Fichier trop volumineux : 20 Mo au maximum par fichier.' });
    expect(docs()).toHaveLength(0);
  });

  test('taille D6 réglable (EXTRANET_UPLOAD_MAX_MB=1) : 2 Mo → 413', async () => {
    process.env.EXTRANET_UPLOAD_MAX_MB = '1';
    const res = await deposer(TOK.C1(), 'F1', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2 * 1024 * 1024)]), 'a.pdf');
    expect(res.status).toBe(413);
    expect(res.body.error.message).toContain('1 Mo');
  });

  test('aucun fichier → 400 ; deux fichiers → 400 ; jamais 500', async () => {
    const none = await request(app).post('/api/extranet/me/folders/F1/documents').set('Authorization', `Bearer ${TOK.C1()}`).field('notes', 'x');
    expect(none.status).toBe(400);
    const two = await request(app).post('/api/extranet/me/folders/F1/documents').set('Authorization', `Bearer ${TOK.C1()}`)
      .attach('file', PDF(), 'a.pdf').attach('file', PDF(), 'b.pdf');
    expect(two.status).toBe(400);
    expect(docs()).toHaveLength(0);
  });

  test('sans jeton → 401 ; jeton du cabinet → 401', async () => {
    expect((await request(app).post('/api/extranet/me/folders/F1/documents').attach('file', PDF(), 'a.pdf')).status).toBe(401);
    const cab = jwt.sign({ userId: 'U1', tenantId: 'T1' }, SECRET);
    expect((await deposer(cab, 'F1', PDF(), 'a.pdf')).status).toBe(401);
    expect(docs()).toHaveLength(0);
  });

  test('le type HEIC reste REFUSÉ côté cabinet (liste du cabinet inchangée)', () => {
    expect(assertAllowedUpload(HEIC).ok).toBe(false);
    expect(checkClientUpload(HEIC, 'a.heic').ok).toBe(true);
  });
});

describe('EXT-2 · ATTAQUES : périmètre (404, rien de stocké, aucune alerte)', () => {
  test.each([
    ['dossier d\'un AUTRE client du même cabinet', 'F2'],
    ['dossier d\'un AUTRE cabinet', 'F3'],
    ['dossier du client SANS accès activé', 'F1b'],
    ['dossier inexistant', 'nexistepas'],
  ])('dépôt dans le %s → 404', async (_, folderId) => {
    const res = await deposer(TOK.C1(), folderId, PDF(), 'a.pdf');
    expect(res.status).toBe(404);
    expect(docs()).toHaveLength(0);
    expect(Object.keys(mockRows.notification)).toHaveLength(0);
  });

  test.each([
    ['demande du dossier d\'un AUTRE client', 'R2'],
    ['demande d\'un AUTRE cabinet', 'R3'],
    ['demande d\'un dossier SANS accès activé… du même client (accès activé ailleurs)', 'R1b'],
    ['demande inexistante', 'R404'],
  ])('réponse à la %s → 404', async (_, reqId) => {
    // R1b : le dossier F1b n'a AUCUN accès activé → 404, même si le client a un accès activé sur F1.
    const res = await repondre(TOK.C1(), reqId, PDF(), 'a.pdf');
    expect(res.status).toBe(404);
    expect(docs()).toHaveLength(0);
    expect(Object.values(mockRows.documentRequest).filter((r) => r.responseDocumentId)).toHaveLength(0);
  });

  test('client de l\'autre cabinet : ne peut ni déposer chez T1 ni lister ses demandes', async () => {
    expect((await deposer(TOK.C3(), 'F1', PDF(), 'a.pdf')).status).toBe(404);
    expect((await request(app).get('/api/extranet/me/folders/F1/requests').set('Authorization', `Bearer ${TOK.C3()}`)).status).toBe(404);
    expect((await request(app).get('/api/extranet/me/folders/F1/uploads').set('Authorization', `Bearer ${TOK.C3()}`)).status).toBe(404);
  });

  test('pièce déposée : invisible pour un autre client (téléchargement → 404)', async () => {
    const res = await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf');
    const id = res.body.data.document.id;
    expect((await request(app).get(`/api/extranet/me/documents/${id}/download`).set('Authorization', `Bearer ${TOK.C2()}`)).status).toBe(404);
    expect((await request(app).get('/api/extranet/me/folders/F2/uploads').set('Authorization', `Bearer ${TOK.C2()}`)).body.data.uploads).toHaveLength(0);
  });
});

describe('EXT-2 · quota D7 (30 fichiers par jour et par client, heure de Paris)', () => {
  const seed = (n, accessId, when = new Date()) => {
    for (let i = 0; i < n; i += 1) {
      const id = `seed-${accessId}-${i}-${when.getTime()}`;
      mockRows.document[id] = { id, tenantId: 'T1', folderId: mockRows.clientAccess[accessId].folderId, uploadedByClientAccessId: accessId, createdAt: when, deletedAt: null };
    }
  };
  test('30 déjà déposés aujourd\'hui (sur DEUX dossiers du client) → 31e refusé 429, message clair', async () => {
    seed(20, 'A1'); seed(10, 'A1c');
    const res = await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf');
    expect(res.status).toBe(429);
    expect(res.body.error).toEqual(expect.objectContaining({ code: 'DAILY_UPLOAD_LIMIT', message: expect.stringContaining('30 fichiers') }));
    expect(clientDocs().filter((d) => !d.id.startsWith('seed'))).toHaveLength(0);
  });
  test('29 aujourd\'hui → le 30e passe ; les dépôts d\'hier et ceux d\'un AUTRE client ne comptent pas', async () => {
    seed(29, 'A1'); seed(40, 'A1', new Date(Date.now() - 2 * 86400000)); seed(40, 'A2');
    expect((await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf')).status).toBe(201);
    expect((await deposer(TOK.C1(), 'F1', PDF(), 'b.pdf')).status).toBe(429);
  });
  test('les fichiers refusés (type) ne consomment pas le quota', async () => {
    seed(29, 'A1');
    expect((await deposer(TOK.C1(), 'F1', EXE, 'x.pdf')).status).toBe(415);
    expect((await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf')).status).toBe(201);
  });
  test('quota réglable (EXTRANET_UPLOAD_DAILY_QUOTA=2)', async () => {
    process.env.EXTRANET_UPLOAD_DAILY_QUOTA = '2';
    expect((await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf')).status).toBe(201);
    expect((await deposer(TOK.C1(), 'F1', PDF(), 'b.pdf')).status).toBe(201);
    const r = await deposer(TOK.C1(), 'F1', PDF(), 'c.pdf');
    expect(r.status).toBe(429);
    expect(r.body.error.message).toContain('2 fichiers');
  });
  test('début de journée = minuit heure de Paris (hiver et été)', () => {
    expect(startOfParisDay(new Date('2026-12-04T23:30:00Z')).toISOString()).toBe('2026-12-04T23:00:00.000Z');
    expect(startOfParisDay(new Date('2026-12-04T22:30:00Z')).toISOString()).toBe('2026-12-03T23:00:00.000Z');
    expect(startOfParisDay(new Date('2026-07-04T10:00:00Z')).toISOString()).toBe('2026-07-03T22:00:00.000Z');
  });
});

describe('EXT-2 · réponse à une demande du cabinet', () => {
  test('réponse → 201, demande COMPLETED, document lié, note, historique', async () => {
    const res = await repondre(TOK.C1(), 'R1', PDF(), 'CNI recto-verso.pdf');
    expect(res.status).toBe(201);
    expect(res.body.data.request).toEqual({ id: 'R1', status: 'COMPLETED' });
    const r = mockRows.documentRequest.R1;
    expect(r).toEqual(expect.objectContaining({ status: 'COMPLETED', responseNotes: 'Voici la pièce', responseDocumentId: res.body.data.document.id }));
    expect(r.responseDate).toBeInstanceOf(Date);
    expect(mockRows.document[r.responseDocumentId]).toEqual(expect.objectContaining({ folderId: 'F1', uploadedByClientAccessId: 'A1' }));
    expect(Object.values(mockRows.timelineEvent).map((e) => e.type)).toContain('extranet_reponse_demande');
  });
  test('demande déjà traitée → 409 clair ; seconde réponse → 409', async () => {
    expect((await repondre(TOK.C1(), 'R1done', PDF(), 'a.pdf')).status).toBe(409);
    expect((await repondre(TOK.C1(), 'R1', PDF(), 'a.pdf')).status).toBe(201);
    const again = await repondre(TOK.C1(), 'R1', PDF(), 'b.pdf');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('REQUEST_NOT_PENDING');
    expect(clientDocs()).toHaveLength(1);
  });
  test('réponse avec un .exe renommé → 415, la demande reste EN ATTENTE', async () => {
    expect((await repondre(TOK.C1(), 'R1', EXE, 'cni.pdf')).status).toBe(415);
    expect(mockRows.documentRequest.R1.status).toBe('PENDING');
  });
  test('liste des demandes du dossier : celles du dossier seulement ; autre dossier → 404', async () => {
    const res = await request(app).get('/api/extranet/me/folders/F1/requests').set('Authorization', `Bearer ${TOK.C1()}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r) => r.id).sort()).toEqual(['R1', 'R1done']);
    expect((await request(app).get('/api/extranet/me/folders/F2/requests').set('Authorization', `Bearer ${TOK.C1()}`)).status).toBe(404);
    expect((await request(app).get('/api/extranet/me/folders/F1b/requests').set('Authorization', `Bearer ${TOK.C1()}`)).status).toBe(404);
  });
  test('pièces transmises : liste du client + limites (taille, quota, utilisés aujourd\'hui)', async () => {
    await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf');
    const res = await request(app).get('/api/extranet/me/folders/F1/uploads').set('Authorization', `Bearer ${TOK.C1()}`);
    expect(res.status).toBe(200);
    expect(res.body.data.uploads).toHaveLength(1);
    expect(res.body.data.limits).toEqual({ maxMb: 20, dailyQuota: 30, usedToday: 1 });
  });
});

describe('EXT-2 · alerte au cabinet (D9)', () => {
  test('cloche : créateur du dossier + administrateurs ACTIFS du cabinet, personne d\'autre', async () => {
    await deposer(TOK.C1(), 'F1', PDF(), 'Relevé bancaire.pdf');
    const notifs = Object.values(mockRows.notification);
    expect(notifs.map((n) => n.userId).sort()).toEqual(['U1', 'U2']); // pas U3 (inactif), U4 (assistante), U9 (autre cabinet)
    expect(notifs.every((n) => n.tenantId === 'T1' && n.type === 'DOCUMENT_UPLOADED' && n.link === '/dossiers/F1')).toBe(true);
    expect(notifs[0].message).toContain('Anne Lefèvre');
    expect(notifs[0].message).toContain('Relevé bancaire.pdf');
  });
  test('créateur = administrateur : une seule alerte pour lui (pas de doublon)', async () => {
    await deposer(TOK.C1(), 'F1c', PDF(), 'a.pdf'); // F1c créé par U2 (ADMIN)
    expect(Object.values(mockRows.notification).map((n) => n.userId)).toEqual(['U2']);
  });
  test('envoi NON configuré : e-mail journalisé « non envoyé », rien ne part, le dépôt réussit', async () => {
    const res = await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf');
    expect(res.status).toBe(201);
    const logs = Object.values(mockRows.emailLog);
    expect(logs).toHaveLength(2);
    expect(logs.every((l) => l.status === 'DISABLED' && l.template === 'extranet-alerte-depot')).toBe(true);
    expect(logs.map((l) => l.to).sort()).toEqual(['admin@un.exemple.invalid', 'avocat@un.exemple.invalid']);
    expect(mockSmtp.sent).toHaveLength(0);
    expect(Object.values(mockRows.notification).every((n) => n.emailSent !== true)).toBe(true);
  });
  test('envoi configuré : un e-mail par destinataire, modèle « alerte de dépôt », notification marquée envoyée', async () => {
    Object.assign(process.env, { EMAIL_SENDING_ENABLED: 'true', EMAIL_SMTP_HOST: 'smtp-relay.gmail.com', EMAIL_FROM_ADDRESS: 'notifications@un.exemple.invalid' });
    await repondre(TOK.C1(), 'R1', PDF(), 'CNI.pdf');
    expect(mockSmtp.sent.map((m) => m.to).sort()).toEqual(['admin@un.exemple.invalid', 'avocat@un.exemple.invalid']);
    expect(mockSmtp.sent[0].subject).toContain('Anne Lefèvre a déposé 1 pièce');
    expect(mockSmtp.sent[0].text).toContain('« Pièce d\'identité »');
    expect(Object.values(mockRows.notification).every((n) => n.type === 'DOCUMENT_REQUEST_FULFILLED' && n.emailSent === true)).toBe(true);
  });
  test('préférence « e-mails documents » désactivée : cloche oui, e-mail non', async () => {
    mockRows.notificationPreference.P1 = { id: 'P1', userId: 'U1', emailDocuments: false };
    await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf');
    expect(Object.values(mockRows.notification)).toHaveLength(2);
    expect(Object.values(mockRows.emailLog).map((l) => l.to)).toEqual(['admin@un.exemple.invalid']);
  });
  test('alerte en échec (base des notifications indisponible) : le dépôt RÉUSSIT quand même', async () => {
    const orig = mockPrisma.notification.create;
    mockPrisma.notification.create = async () => { throw new Error('panne'); };
    try {
      const res = await deposer(TOK.C1(), 'F1', PDF(), 'a.pdf');
      expect(res.status).toBe(201);
      expect(clientDocs()).toHaveLength(1);
    } finally { mockPrisma.notification.create = orig; }
  });
});
