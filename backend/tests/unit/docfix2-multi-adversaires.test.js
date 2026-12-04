/**
 * DOC-FIX-2 B — Garde-fou « plusieurs parties adverses ».
 * Fonctions pures, route POST /templates/generate (base simulée) et rendu réel du modèle MED Pragma Vox.
 */
jest.mock('../../src/config/database', () => ({
  template: { findFirst: jest.fn(), update: jest.fn() },
  folder: { findFirst: jest.fn() },
  folderPerson: { findMany: jest.fn() },
  client: { findFirst: jest.fn() },
  avocatLegalInfo: { findUnique: jest.fn() },
  document: { create: jest.fn() },
  timelineEvent: { create: jest.fn() },
  auditLog: { create: jest.fn() },
}));
jest.mock('../../src/services/storage.service', () => ({
  uploadFile: jest.fn(async (buf, key) => ({ checksum: 'x', bucket: 'b', objectKey: key })),
  generatePresignedUrl: jest.fn(),
  downloadFile: jest.fn(),
}));
jest.mock('../../src/middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'U1', role: 'ADMIN' }; req.tenant = { id: 'T1' }; next(); },
  requireRole: () => (_req, _res, next) => next(),
}));
const mockSources = {};
jest.mock('../../src/services/template-source', () => ({
  loadTemplateSource: jest.fn(async (t) => mockSources[t.id]),
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const PizZip = require('pizzip');
const prisma = require('../../src/config/database');
const engine = require('../../src/services/template-engine.service');
const { buildAdversaireSingulier, formatPartieAdverse } = require('../../src/utils/legal-format');
const guard = require('../../src/services/adversaire-guard');
const router = require('../../src/routes/template.routes');
const { errorHandler } = require('../../src/middleware/errorHandler');

const TPL_DIR = path.join(__dirname, '../../templates/pragmavox');
const MED_FILE = 'pragmavox/mise_en_demeure_personne_morale.template.docx';
const ASSIGN_FILE = 'pragmavox/assignation_refere_commerce.template.docx';
const LM_FILE = 'pragmavox/lettre_mission_constitution.template.docx';

const TPL = {
  MED: { id: 'TMED', tenantId: 'T1', name: 'Pragmavox - Mise en demeure personne morale', category: 'courriers', sourceFileUrl: MED_FILE,
    variables: [{ key: 'adversaire.denomination', label: 'Dénomination', required: true }, { key: 'adversaire.adresse', label: 'Adresse', required: true }, { key: 'adversaire.adresse_mail', label: 'Email', required: false }] },
  ASSIGN: { id: 'TASS', tenantId: 'T1', name: 'Pragmavox - Assignation en référé (Tribunal de commerce)', category: 'actes_procedure', sourceFileUrl: ASSIGN_FILE,
    variables: [{ key: 'adversaire.denomination', label: 'Dénomination', required: false }] },
  LM: { id: 'TLM', tenantId: 'T1', name: 'Pragmavox - Lettre de mission constitution', category: 'droit_societes', sourceFileUrl: LM_FILE, variables: [] },
  GEN: { id: 'TGEN', tenantId: 'T1', name: 'Assignation au fond - Tribunal de commerce', category: 'actes_procedure', sourceFileUrl: 'assignation-au-fond-tribunal-de-commerce.docx', variables: [] },
};
mockSources.TMED = fs.readFileSync(path.join(TPL_DIR, 'mise_en_demeure_personne_morale.template.docx'));
mockSources.TLM = fs.readFileSync(path.join(TPL_DIR, 'lettre_mission_constitution.template.docx'));
mockSources.TGEN = fs.readFileSync(path.join(__dirname, '../../templates/assignation-au-fond-tribunal-de-commerce.docx'));

const PM = { id: 'P-PM', role: 'PARTIE_ADVERSE', type: 'MORALE', company: 'Menuiseries du Loiret', formeSociale: 'SAS', capital: 1000000,
  address: '3 rue des Lilas', postalCode: '45000', city: 'Orléans', email: 'contact@menuiseries.invalid', villeImmatriculation: 'Orléans', numeroImmatriculation: '123456789', ordre: 0, createdAt: new Date('2026-01-01') };
const PM2 = { ...PM, id: 'P-PM2', company: 'Charpentes de Tours', address: '8 quai Sud', postalCode: '37000', city: 'Tours', email: 'compta@charpentes.invalid', createdAt: new Date('2026-01-02') };
const PP = { id: 'P-PP', role: 'PARTIE_ADVERSE', type: 'PHYSIQUE', firstName: 'Jean', lastName: 'Dupont', address: '1 place Nette', postalCode: '49000', city: 'Angers', email: 'jean@dupont.invalid', ordre: 0, createdAt: new Date('2026-01-03') };
const fmt = (p) => ({ id: p.id, ...formatPartieAdverse(p) });

function folderWith(persons) {
  return { id: 'F1', tenantId: 'T1', title: 'Dossier', reference: 'R1', clientId: null, client: { type: 'COMPANY', companyName: 'Client SAS' },
    tenant: { name: 'Cabinet' }, createdBy: {}, persons };
}
const app = express();
app.use(express.json());
app.use('/api/templates', router);
app.use(errorHandler);
const gen = (body) => request(app).post('/api/templates/generate').send(body);

function setup(tplKey, persons) {
  // la config jest réinitialise les implémentations entre les tests (resetMocks) : on les repose ici
  require('../../src/services/template-source').loadTemplateSource.mockImplementation(async (t) => mockSources[t.id]);
  require('../../src/services/storage.service').uploadFile.mockImplementation(async (buf, key) => ({ checksum: 'x', bucket: 'b', objectKey: key }));
  prisma.template.findFirst.mockResolvedValue(TPL[tplKey]);
  prisma.folder.findFirst.mockResolvedValue(folderWith(persons));
  prisma.folderPerson.findMany.mockResolvedValue([]);
  prisma.client.findFirst.mockResolvedValue(null);
  prisma.avocatLegalInfo.findUnique.mockResolvedValue(null);
  prisma.document.create.mockImplementation(async ({ data }) => ({ id: 'D1', ...data }));
  prisma.template.update.mockResolvedValue({});
  prisma.timelineEvent.create.mockResolvedValue({});
  prisma.auditLog.create.mockResolvedValue({});
}
const docText = () => {
  const buf = require('../../src/services/storage.service').uploadFile.mock.calls.slice(-1)[0][0];
  return new PizZip(buf).file('word/document.xml').asText().replace(/<[^>]+>/g, '');
};
beforeEach(() => jest.clearAllMocks());

const MSG_MULTI = 'Ce modèle ne gère pas encore plusieurs défendeurs : le dossier compte 2 parties adverses '
  + '(Menuiseries du Loiret ; Jean Dupont). Aucun document n\'a été généré. Pour l\'instant, cet acte ne peut viser qu\'une seule partie adverse.';

describe('DOC-FIX-2 — resolveAdversaire (règles)', () => {
  test('1. 0 ou 1 partie adverse : partie unique retenue, aucun champ, aucun suffixe', () => {
    expect(guard.resolveAdversaire(TPL.MED, [fmt(PM)], null)).toEqual({ action: 'use', partie: fmt(PM), field: null, suffixeTitre: '' });
    expect(guard.resolveAdversaire(TPL.ASSIGN, [], null)).toEqual({ action: 'use', partie: null, field: null, suffixeTitre: '' });
  });
  test('2. assignation + 2 parties : 400 MULTI_DEFENDEURS_NON_GERE, message exact', () => {
    let err;
    try { guard.resolveAdversaire(TPL.ASSIGN, [fmt(PM), fmt(PP)], null); } catch (e) { err = e; }
    expect(err.statusCode).toBe(400);
    expect(err.code).toBe('MULTI_DEFENDEURS_NON_GERE');
    expect(err.message).toBe(MSG_MULTI);
  });
  test('2b. le choix d\'un destinataire ne contourne pas le refus de l\'assignation', () => {
    expect(() => guard.resolveAdversaire(TPL.ASSIGN, [fmt(PM), fmt(PP)], 'P-PM')).toThrow(MSG_MULTI);
  });
  test('3. MED + 2 parties sans choix : champ liste obligatoire, 2 options dans l\'ordre', () => {
    const r = guard.resolveAdversaire(TPL.MED, [fmt(PM), fmt(PM2)], null);
    expect(r.action).toBe('choose');
    expect(r.field).toMatchObject({ key: 'destinataire.adversaire_id', type: 'select', required: true, label: 'Destinataire de la mise en demeure',
      help: 'Le dossier compte 2 parties adverses. Une mise en demeure s\'adresse à un seul destinataire : générez une lettre par partie adverse.' });
    expect(r.field.options).toEqual([{ value: 'P-PM', label: 'Menuiseries du Loiret' }, { value: 'P-PM2', label: 'Charpentes de Tours' }]);
  });
  test('4. MED + choix de la 2e partie : c\'est elle qui est retenue, suffixe de titre', () => {
    const r = guard.resolveAdversaire(TPL.MED, [fmt(PM), fmt(PM2)], 'P-PM2');
    expect(r.partie.raison_sociale).toBe('Charpentes de Tours');
    expect(r.suffixeTitre).toBe(' – Charpentes de Tours');
    expect(r.field).toMatchObject({ locked: true, required: false, currentValue: 'P-PM2' });
  });
  test('5. destinataire étranger au dossier : 400 DESTINATAIRE_INVALIDE', () => {
    for (const parties of [[fmt(PM), fmt(PM2)], [fmt(PM)], []]) {
      expect(() => guard.resolveAdversaire(TPL.MED, parties, 'AUTRE-DOSSIER'))
        .toThrow('Le destinataire choisi n\'est pas une partie adverse de ce dossier.');
    }
  });
  test('6. lettre de mission et modèle générique : inchangés, même avec 2 parties', () => {
    expect(guard.resolveAdversaire(TPL.LM, [fmt(PM), fmt(PP)], null)).toEqual({ action: 'unchanged' });
    expect(guard.resolveAdversaire(TPL.GEN, [fmt(PM), fmt(PP)], null)).toEqual({ action: 'unchanged' });
  });
  test('C1 (retrait). MED : destinataire choisi personne physique → retenu, aucun refus', () => {
    const r = guard.resolveAdversaire(TPL.MED, [fmt(PM), fmt(PP)], 'P-PP');
    expect(r.action).toBe('use');
    expect(r.partie.nom).toBe('Dupont');
    expect(r.suffixeTitre).toBe(' – Jean Dupont');
  });
  test('C1b (retrait). MED : partie adverse UNIQUE personne physique → retenue, aucun refus', () => {
    expect(guard.resolveAdversaire(TPL.MED, [fmt(PP)], null)).toMatchObject({ action: 'use', partie: { nom: 'Dupont' }, suffixeTitre: '' });
  });
  test('extractChosenId : lit le champ du formulaire et le retire de additionalData', () => {
    const body = { additionalData: { 'destinataire.adversaire_id': 'P-PM2', 'dossier.x': 'y' } };
    expect(guard.extractChosenId(body)).toEqual({ chosenId: 'P-PM2', additionalData: { 'dossier.x': 'y' } });
    expect(body.additionalData['destinataire.adversaire_id']).toBe('P-PM2'); // corps d'origine non muté
    expect(guard.extractChosenId({ adversaireId: 'P-PM', additionalData: null })).toEqual({ chosenId: 'P-PM', additionalData: null });
  });
  test('les modèles Pragma Vox concernés déclarent bien une variable adversaire.* (le garde-fou s\'y applique)', () => {
    const seed = ['pragmavox_assignation.sql', 'pragmavox_template.sql']
      .map((f) => fs.readFileSync(path.join(__dirname, '../../prisma/seeds', f), 'utf8')).join('\n');
    expect(seed).toMatch(/"key":\s*"adversaire\.denomination"/);
    expect(guard.usesAdversaire(TPL.ASSIGN) && guard.usesAdversaire(TPL.MED)).toBe(true);
  });
});

describe('DOC-FIX-2 — tri déterministe des personnes (7)', () => {
  test('7. collectData : ordre, puis date de création (personnes reçues dans le désordre)', async () => {
    const late = { ...PM, id: 'P-LATE', company: 'Tardive SA', createdAt: new Date('2026-03-01') };
    const first = { ...PM2, id: 'P-FIRST', company: 'Première SA', ordre: -1, createdAt: new Date('2026-05-01') };
    prisma.folder.findFirst.mockResolvedValue(folderWith([late, PM, first]));
    prisma.avocatLegalInfo.findUnique.mockResolvedValue(null);
    const data = await engine.collectData('F1', 'T1');
    expect(data.parties_adverses.map((p) => p.id)).toEqual(['P-FIRST', 'P-PM', 'P-LATE']);
    expect(data.adversaire.raison_sociale).toBe('Première SA');
    expect(prisma.folder.findFirst.mock.calls[0][0].include.persons).toEqual({ orderBy: [{ ordre: 'asc' }, { createdAt: 'asc' }] });
  });
});

describe('DOC-FIX-2 — route POST /templates/generate', () => {
  test('assignation + 2 parties : 400, code et message exacts, aucun document', async () => {
    setup('ASSIGN', [PM, PP]);
    const r = await gen({ templateId: 'TASS', folderId: 'F1' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'MULTI_DEFENDEURS_NON_GERE', message: MSG_MULTI });
    expect(prisma.document.create).not.toHaveBeenCalled();
  });
  test('MED + 2 parties sans choix : missing_fields avec le champ liste seul, aucun document', async () => {
    setup('MED', [PM, PM2]);
    const r = await gen({ templateId: 'TMED', folderId: 'F1' });
    expect(r.status).toBe(200);
    expect(r.body.data.status).toBe('missing_fields');
    expect(r.body.data.requiredMissing).toEqual(['destinataire.adversaire_id']);
    expect(r.body.data.fields.map((f) => f.key)).toEqual(['destinataire.adversaire_id']);
    expect(prisma.document.create).not.toHaveBeenCalled();
  });
  test('MED + choix de la 2e : document généré pour ELLE seule, titre avec le destinataire', async () => {
    setup('MED', [PM, PM2]);
    const r = await gen({ templateId: 'TMED', folderId: 'F1', additionalData: { 'destinataire.adversaire_id': 'P-PM2' } });
    expect(r.status).toBe(201);
    expect(r.body.data.status).toBe('created');
    const t = docText();
    expect(t).toContain('Charpentes de Tours');
    expect(t).toContain('8 quai Sud');
    expect(t).toContain('compta@charpentes.invalid');
    expect(t).not.toContain('Menuiseries du Loiret');
    expect(t).not.toContain('3 rue des Lilas');
    expect(t).not.toContain('destinataire');
    expect(prisma.document.create.mock.calls[0][0].data.name).toBe('Pragmavox - Mise en demeure personne morale - Client SAS – Charpentes de Tours');
  });
  test('MED + choix d\'une personne physique : lettre générée pour elle seule (aucun refus)', async () => {
    setup('MED', [PM, PP]);
    const r = await gen({ templateId: 'TMED', folderId: 'F1', adversaireId: 'P-PP' });
    expect(r.status).toBe(201);
    const t = docText();
    expect(t).toContain('Jean Dupont');
    expect(t).toContain('1 place Nette');
    expect(t).not.toContain('Menuiseries du Loiret');
    expect(prisma.document.create.mock.calls[0][0].data.name).toBe('Pragmavox - Mise en demeure personne morale - Client SAS – Jean Dupont');
  });
  test('MED + 1 seule partie, personne physique : généré comme avant', async () => {
    setup('MED', [PP]);
    const r = await gen({ templateId: 'TMED', folderId: 'F1' });
    expect(r.status).toBe(201);
    expect(docText()).toContain('Jean Dupont');
  });
  test('MED + identifiant d\'un autre dossier : 400 DESTINATAIRE_INVALIDE', async () => {
    setup('MED', [PM, PM2]);
    const r = await gen({ templateId: 'TMED', folderId: 'F1', adversaireId: 'P-AILLEURS' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'DESTINATAIRE_INVALIDE', message: guard.MSG_DESTINATAIRE_INVALIDE });
  });
  test('MED + 1 partie : généré comme avant, titre inchangé', async () => {
    setup('MED', [PM]);
    const r = await gen({ templateId: 'TMED', folderId: 'F1' });
    expect(r.body.data.status).toBe('created');
    expect(docText()).toContain('Menuiseries du Loiret');
    expect(prisma.document.create.mock.calls[0][0].data.name).toBe('Pragmavox - Mise en demeure personne morale - Client SAS');
  });
  test.each(['LM', 'GEN'])('%s + 2 parties : généré comme avant', async (k) => {
    setup(k, [PM, PP]);
    const r = await gen({ templateId: TPL[k].id, folderId: 'F1' });
    expect(r.status).toBe(201);
    expect(r.body.data.status).toBe('created');
  });
});

describe('DOC-FIX-2 — rendu du modèle MED avec l\'adversaire retenu', () => {
  test('la 2e partie retenue est imprimée, jamais la 1re', () => {
    const tpl = mockSources.TMED;
    const out = engine.generateDocument(tpl, { adversaire: buildAdversaireSingulier([fmt(PM2)]) });
    const t = new PizZip(out).file('word/document.xml').asText().replace(/<[^>]+>/g, '');
    expect(t).toContain('Charpentes de Tours');
    expect(t).not.toContain('Menuiseries');
  });
});

// DOC-FIX-2 — garde-fou CLIENTE : « Mise en demeure personne morale » réservée à une cliente SOCIÉTÉ (règle positive).
describe('DOC-FIX-2 — garde-fou cliente société (CLIENTE_NON_SOCIETE)', () => {
  const MSG = 'Ce modèle est rédigé pour une cliente société (« Je suis saisi des intérêts de la société … ») : la cliente de ce dossier n\'en est pas une. Aucun document n\'a été généré.';
  test('cliente société : autorisée', () => {
    expect(() => guard.checkCliente(TPL.MED, 'COMPANY')).not.toThrow();
  });
  test.each([['personne physique', 'INDIVIDUAL'], ['association', 'ASSOCIATION'], ['type inconnu / futur', 'FONDATION'], ['type absent', undefined]])(
    'cliente %s : refus 400 CLIENTE_NON_SOCIETE, message exact', (_l, type) => {
      let err;
      try { guard.checkCliente(TPL.MED, type); } catch (e) { err = e; }
      expect(err && err.statusCode).toBe(400);
      expect(err.code).toBe('CLIENTE_NON_SOCIETE');
      expect(err.message).toBe(MSG);
    });
  test.each(['ASSIGN', 'LM', 'GEN'])('%s : aucun contrôle du type de cliente', (k) => {
    expect(() => guard.checkCliente(TPL[k], 'INDIVIDUAL')).not.toThrow();
  });
  test('route : MED + cliente personne physique → 400 AVANT tout formulaire, aucun document', async () => {
    setup('MED', [PM]);
    prisma.folder.findFirst.mockResolvedValue({ ...folderWith([PM]), client: { type: 'INDIVIDUAL', firstName: 'Camille', lastName: 'Martin' } });
    const r = await gen({ templateId: 'TMED', folderId: 'F1' }); // aucun champ fourni : le formulaire serait sinon demandé
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'CLIENTE_NON_SOCIETE', message: MSG });
    expect(prisma.document.create).not.toHaveBeenCalled();
  });
  test('route : MED + cliente association → 400', async () => {
    setup('MED', [PM]);
    prisma.folder.findFirst.mockResolvedValue({ ...folderWith([PM]), client: { type: 'ASSOCIATION', companyName: 'Asso' } });
    const r = await gen({ templateId: 'TMED', folderId: 'F1' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('CLIENTE_NON_SOCIETE');
  });
  test('route : assignation + cliente personne physique → pas de refus cliente', async () => {
    setup('ASSIGN', [PM]);
    prisma.folder.findFirst.mockResolvedValue({ ...folderWith([PM]), client: { type: 'INDIVIDUAL', firstName: 'Camille', lastName: 'Martin' } });
    const r = await gen({ templateId: 'TASS', folderId: 'F1' });
    expect(r.body.error?.code).not.toBe('CLIENTE_NON_SOCIETE');
  });
});
