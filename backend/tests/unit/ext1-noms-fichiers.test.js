/**
 * EXT-1 (décision B) — Noms de fichiers : dépôt cabinet, puis téléchargement cabinet et client.
 *  - la clé de stockage (MinIO) ne contient JAMAIS le nom d'origine : identifiant unique + extension ASCII ;
 *  - aucune métadonnée S3 non ASCII (cause du SignatureDoesNotMatch) ;
 *  - le nom d'origine est conservé tel quel en base, y compris s'il arrive en latin1 (busboy) ;
 *  - au téléchargement : Content-Disposition avec repli ASCII + filename* (RFC 5987) ;
 *  - documents chiffrés ET non chiffrés.
 */
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const mockStore = { objects: {}, puts: [] };
const mockRows = { document: {}, folder: {}, clientAccess: {}, client: {}, tenant: {}, auditLog: {}, timelineEvent: {}, clientAccessLog: {} };
let mockSeq = 0;
function mockFind(table, where) {
  return Object.values(mockRows[table]).find((r) => Object.entries(where || {}).every(([k, v]) => {
    if (k === 'folder') { const f = mockRows.folder[r.folderId]; return f && Object.entries(v).every(([fk, fv]) => (fk === 'clientAccesses' ? Object.values(mockRows.clientAccess).some((a) => a.folderId === f.id && a.isActivated) : (f[fk] ?? null) === fv)); }
    return (r[k] ?? null) === v;
  }));
}
const mockModel = (t) => ({
  findFirst: async ({ where }) => { const r = mockFind(t, where); return r ? { ...r } : null; },
  findUnique: async ({ where, include }) => {
    const r = mockRows[t][where.id];
    if (!r) return null;
    if (include && include.folder) {
      const f = mockRows.folder[r.folderId];
      return { ...r, folder: { ...f, client: mockRows.client[f.clientId], tenant: mockRows.tenant[f.tenantId] } };
    }
    return { ...r };
  },
  create: async ({ data }) => { mockSeq += 1; const row = { id: `${t}-${mockSeq}`, createdAt: new Date(), ...data }; mockRows[t][row.id] = row; return { ...row }; },
  update: async ({ where, data }) => Object.assign(mockRows[t][where.id], data),
});
const mockPrisma = {
  document: mockModel('document'), folder: mockModel('folder'), clientAccess: mockModel('clientAccess'), auditLog: mockModel('auditLog'),
  timelineEvent: mockModel('timelineEvent'), clientAccessLog: mockModel('clientAccessLog'),
  // UPDATE documents SET checksum = <checksum> || '|' || <iv> || '|' || <authTag> WHERE id = <id>
  $executeRaw: async (strings, checksum, iv, authTag, id) => { mockRows.document[id].checksum = `${checksum}|${iv}|${authTag}`; return 1; },
};
jest.mock('../../src/config/database', () => mockPrisma);
jest.mock('../../src/config/minio', () => ({
  putObject: async (bucket, key, data, size, meta) => {
    // Le vrai MinIO échoue (SignatureDoesNotMatch) si une métadonnée n'est pas ASCII : on le reproduit.
    for (const v of Object.values(meta || {})) if (!/^[\x20-\x7e]*$/.test(String(v))) { const e = new Error('SignatureDoesNotMatch'); e.code = 'SignatureDoesNotMatch'; throw e; }
    mockStore.puts.push({ key, meta }); mockStore.objects[key] = Buffer.from(data); return {};
  },
  getObject: async (bucket, key) => {
    if (!(key in mockStore.objects)) { const e = new Error('NoSuchKey'); e.code = 'NoSuchKey'; throw e; }
    return require('stream').Readable.from([mockStore.objects[key]]);
  },
}));
jest.mock('../../src/services/notification.service', () => ({}));
jest.mock('../../src/services/html-to-pdf.service', () => ({}));

process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
const SECRET = process.env.JWT_SECRET;
const documentController = require('../../src/controllers/document.controller');
const extranetRouter = require('../../src/routes/extranet.routes');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { decodeUploadName, contentDisposition, buildObjectKey } = require('../../src/utils/storage-names');
const storageService = require('../../src/services/storage.service');

const app = express();
app.use(express.json());
const cabinet = express.Router();
cabinet.use((req, res, next) => { req.user = { id: 'U1', role: 'ADMIN' }; req.tenant = { id: 'T1' }; next(); });
cabinet.post('/documents', multer({ storage: multer.memoryStorage() }).single('file'), documentController.create);
cabinet.get('/documents/:id/download', documentController.download);
app.use('/api', (req, res, next) => (req.path.startsWith('/extranet') ? next() : cabinet(req, res, next)));
app.use('/api/extranet', extranetRouter);
app.use(errorHandler);

const PDF = (tag) => Buffer.from(`%PDF-1.4\n% ${tag} ${crypto.randomBytes(16).toString('hex')}\n%%EOF\n`, 'latin1');
const binary = (r, cb) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c))); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const clientToken = () => jwt.sign({ accessId: 'A1', folderId: 'F1', clientId: 'C1', tenantId: 'T1', email: 'c@exemple.invalid', type: 'client', pv: 0 }, SECRET, { expiresIn: '1h' });

beforeEach(() => {
  for (const t of Object.keys(mockRows)) mockRows[t] = {};
  mockStore.objects = {}; mockStore.puts = [];
  mockRows.tenant.T1 = { id: 'T1', name: 'Cabinet' };
  mockRows.client.C1 = { id: 'C1' };
  mockRows.folder.F1 = { id: 'F1', tenantId: 'T1', clientId: 'C1', deletedAt: null };
  mockRows.clientAccess.A1 = { id: 'A1', folderId: 'F1', email: 'c@exemple.invalid', isActivated: true, passwordVersion: 0 };
});

/** Dépôt comme le fait un NAVIGATEUR : en-tête filename="…" en UTF-8 brut (busboy le lit en latin1). */
async function deposer(name, content) {
  const res = await request(app).post('/api/documents').field('folderId', 'F1').attach('file', content, { filename: name, contentType: 'application/pdf' });
  return res;
}

const NOMS = [
  ['accents', 'Acte de vente signé – Mme Lefèvre.pdf'],
  ['espaces', 'conclusions   finales  v2.pdf'],
  ['apostrophes typographiques', 'Lettre à l’adversaire « urgent ».pdf'],
  ['n°', 'Pièce n° 12 – bordereau.pdf'],
  ['emoji', 'Photo 📎 constat 😀.pdf'],
  ['200 caractères', `${'Très-long-nom-é'.repeat(13).slice(0, 196)}.pdf`],
  ['tentative ../../', '../../../etc/passwd é.pdf', 'passwd é.pdf'], // le chemin est retiré à la réception (busboy)
];

describe('EXT-1 (B) · dépôt cabinet : clé de stockage sans nom d\'origine, nom exact en base', () => {
  test.each(NOMS)('%s', async (_, name, stored = name) => {
    const content = PDF(_);
    const res = await deposer(name, content);
    expect(res.status).toBe(201);
    const doc = Object.values(mockRows.document)[0];
    expect(doc.originalName).toBe(stored.normalize('NFC'));
    expect(doc.originalName).not.toMatch(/[\\/]/);
    expect(doc.objectKey).toMatch(/^T1\/documents\/\d{13}-[0-9a-f]{16}\.pdf$/);
    expect(doc.filename).toMatch(/^\d{13}-[0-9a-f]{16}\.pdf$/);
    expect(doc.objectKey).not.toMatch(/\.\.|\s/);
    expect(Object.values(mockStore.puts[0].meta).every((v) => /^[\x20-\x7e]*$/.test(v))).toBe(true);
    expect(JSON.stringify(mockStore.puts[0].meta)).not.toContain('etc');
    expect(doc.isEncrypted).toBe(true);
    expect(doc.checksum.split('|')).toHaveLength(3);

    // Téléchargement CABINET : contenu identique, nom d'origine
    const cab = await request(app).get(`/api/documents/${doc.id}/download`).buffer(true).parse(binary);
    expect(cab.status).toBe(200);
    expect(sha(cab.body)).toBe(sha(content));
    expect(cab.headers['content-disposition']).toBe(contentDisposition('attachment', stored));
    // Téléchargement CLIENT (document partagé)
    mockRows.document[doc.id].visibleExtranet = true; mockRows.document[doc.id].deletedAt = null;
    const cli = await request(app).get(`/api/extranet/me/documents/${doc.id}/download`).set('Authorization', `Bearer ${clientToken()}`).buffer(true).parse(binary);
    expect(cli.status).toBe(200);
    expect(sha(cli.body)).toBe(sha(content));
    expect(cli.headers['content-disposition']).toBe(contentDisposition('attachment', stored));
    // Le nom exact se relit depuis filename* (RFC 5987)
    const star = cli.headers['content-disposition'].match(/filename\*=UTF-8''(.+)$/)[1];
    expect(decodeURIComponent(star)).toBe(stored.normalize('NFC'));
    // Le repli ASCII ne contient ni guillemet, ni barre oblique, ni caractère non ASCII
    expect(cli.headers['content-disposition'].match(/filename="([^"]*)"/)[1]).toMatch(/^[\x20-\x7e]+$/);
  });

  test('même nom déposé deux fois → deux clés distinctes, aucun écrasement', async () => {
    const a = PDF('a'); const b = PDF('b');
    await deposer('Acte signé.pdf', a);
    await deposer('Acte signé.pdf', b);
    const docs = Object.values(mockRows.document);
    expect(docs).toHaveLength(2);
    expect(docs[0].objectKey).not.toBe(docs[1].objectKey);
    expect(docs.map((d) => d.originalName)).toEqual(['Acte signé.pdf', 'Acte signé.pdf']);
    const d0 = await request(app).get(`/api/documents/${docs[0].id}/download`).buffer(true).parse(binary);
    const d1 = await request(app).get(`/api/documents/${docs[1].id}/download`).buffer(true).parse(binary);
    expect([sha(d0.body), sha(d1.body)]).toEqual([sha(a), sha(b)]);
  });

  test('nom déjà correct en UTF-8 (filename*) conservé tel quel', () => {
    expect(decodeUploadName('déjà correct.pdf')).toBe('déjà correct.pdf');
    expect(decodeUploadName('😀 ok.pdf')).toBe('😀 ok.pdf');
    expect(decodeUploadName(Buffer.from('n° 3 – l’acte.pdf', 'utf8').toString('latin1'))).toBe('n° 3 – l’acte.pdf');
  });
  test('extension exotique ou absente : clé sans extension, jamais le nom', () => {
    expect(buildObjectKey('T1', 'documents', 'sans extension')).toMatch(/^T1\/documents\/\d{13}-[0-9a-f]{16}$/);
    expect(buildObjectKey('T1', 'documents', 'x.p df')).toMatch(/^T1\/documents\/\d{13}-[0-9a-f]{16}$/);
    expect(() => buildObjectKey('../T2', 'documents', 'a.pdf')).toThrow();
  });
  test('métadonnées S3 : toute valeur non ASCII est encodée (filet de sécurité)', () => {
    const { safeMetadata } = require('../../src/services/storage.service');
    expect(safeMetadata({ a: 'signé', b: 'ok', c: undefined })).toEqual({ a: 'sign%C3%A9', b: 'ok' });
  });
});

describe('EXT-1 (B) · documents NON chiffrés et documents existants', () => {
  test('document non chiffré (ex. acte généré) : téléchargement cabinet et client, nom d\'origine', async () => {
    const content = Buffer.from('PK\u0003\u0004 docx factice');
    mockStore.objects['T1/documents/1784000000000-assignation-dupont.docx'] = content; // clé à l'ancien format (sanitizeFilename)
    mockRows.document.DG = { id: 'DG', folderId: 'F1', tenantId: 'T1', name: 'Assignation – M. Dupont', originalName: 'Assignation – M. Dupont.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', isEncrypted: false, checksum: 'x', objectKey: 'T1/documents/1784000000000-assignation-dupont.docx', deletedAt: null, visibleExtranet: true };
    const cab = await request(app).get('/api/documents/DG/download').buffer(true).parse(binary);
    const cli = await request(app).get('/api/extranet/me/documents/DG/download').set('Authorization', `Bearer ${clientToken()}`).buffer(true).parse(binary);
    for (const r of [cab, cli]) {
      expect(r.status).toBe(200);
      expect(sha(r.body)).toBe(sha(content));
      expect(r.headers['content-disposition']).toBe('attachment; filename="Assignation _ M. Dupont.docx"; filename*=UTF-8\'\'Assignation%20%E2%80%93%20M.%20Dupont.docx');
    }
  });
  test('document chiffré EXISTANT (clé à l\'ancien format, nom accentué) : toujours lisible', async () => {
    const content = PDF('ancien');
    const enc = storageService.encrypt(content);
    mockStore.objects['T1/documents/1784000000000-rapport-dexpertise.pdf'] = enc.encryptedData;
    mockRows.document.DO = { id: 'DO', folderId: 'F1', tenantId: 'T1', name: 'Rapport', originalName: 'Rapport d’expertise.pdf', mimeType: 'application/pdf', isEncrypted: true, checksum: `c|${enc.iv}|${enc.authTag}`, objectKey: 'T1/documents/1784000000000-rapport-dexpertise.pdf', deletedAt: null, visibleExtranet: true };
    const cab = await request(app).get('/api/documents/DO/download').buffer(true).parse(binary);
    expect(sha(cab.body)).toBe(sha(content));
    expect(cab.headers['content-disposition']).toContain("filename*=UTF-8''Rapport%20d%E2%80%99expertise.pdf");
  });
});
