// DOC-FIX-1 D5 / D1-bis / B2b — folder.controller : liste blanche de PUT /folders/:id,
// date d'audience tracée, code postal / ville conservés par le wizard.
const mockPrisma = {
  folder: { findFirst: jest.fn(), update: jest.fn() },
  auditLog: { create: jest.fn() },
  timelineEvent: { create: jest.fn() },
  $transaction: jest.fn(),
};
jest.mock('../../src/config/database', () => mockPrisma);
jest.mock('../../src/config/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }));

const ctrl = require('../../src/controllers/folder.controller');

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const mkReq = (body, id = 'f1') => ({
  params: { id }, body, tenant: { id: 't1' }, user: { id: 'u1' }, ip: '127.0.0.1', get: () => 'jest',
});

describe('PUT /folders/:id (update) — liste blanche', () => {
  beforeEach(() => {
    mockPrisma.folder.findFirst.mockResolvedValue({ id: 'f1', tenantId: 't1', dateAudience: null });
    mockPrisma.folder.update.mockImplementation(async ({ data }) => ({ id: 'f1', ...data }));
    mockPrisma.auditLog.create.mockResolvedValue({});
    mockPrisma.timelineEvent.create.mockResolvedValue({});
  });

  it('enregistre juridiction, numeroRG et chambre (relue dans les données écrites)', async () => {
    const next = jest.fn();
    await ctrl.update(mkReq({ juridiction: 'TC Orléans', numeroRG: ' 27/00123 ', chambre: '1re chambre' }), mkRes(), next);
    expect(next).not.toHaveBeenCalled();
    const { data } = mockPrisma.folder.update.mock.calls[0][0];
    expect(data).toEqual(expect.objectContaining({ juridiction: 'TC Orléans', numeroRG: '27/00123', chambre: '1re chambre' }));
  });

  it('scoping tenant inchangé : la recherche du dossier porte sur id ET tenantId', async () => {
    await ctrl.update(mkReq({ chambre: 'X' }), mkRes(), jest.fn());
    expect(mockPrisma.folder.findFirst).toHaveBeenCalledWith({ where: { id: 'f1', tenantId: 't1' } });
  });

  it('un champ NON autorisé envoyé dans le corps est ignoré (tenantId, clientId, reference, dateEcheance…)', async () => {
    await ctrl.update(mkReq({ chambre: 'X', tenantId: 'autre-tenant', clientId: 'c-pirate', reference: 'DOS-9999', dateEcheance: '2030-01-01', createdById: 'u9' }), mkRes(), jest.fn());
    const { data } = mockPrisma.folder.update.mock.calls[0][0];
    for (const k of ['tenantId', 'clientId', 'reference', 'dateEcheance', 'createdById']) expect(data).not.toHaveProperty(k);
  });

  it('chaîne vide → null (effacement) ; champ absent → non modifié (undefined)', async () => {
    await ctrl.update(mkReq({ juridiction: '' }), mkRes(), jest.fn());
    const { data } = mockPrisma.folder.update.mock.calls[0][0];
    expect(data.juridiction).toBeNull();
    expect(data.numeroRG).toBeUndefined();
  });

  it('dateAudience (datetime-local) → heure de Paris + événement de chronologie origine « fiche »', async () => {
    await ctrl.update(mkReq({ dateAudience: '2027-02-15T09:30' }), mkRes(), jest.fn());
    expect(mockPrisma.folder.update).toHaveBeenCalledWith({ where: { id: 'f1' }, data: { dateAudience: new Date('2027-02-15T08:30:00.000Z') } });
    const ev = mockPrisma.timelineEvent.create.mock.calls[0][0].data;
    expect(ev).toEqual(expect.objectContaining({ folderId: 'f1', type: 'audience_modifiee', userId: 'u1' }));
    expect(ev.metadata).toEqual(expect.objectContaining({ ancienneValeur: null, nouvelleValeur: '2027-02-15T08:30:00.000Z', origine: 'fiche', utilisateurId: 'u1' }));
  });

  it('dateAudience inexistante (02:30 le 28/03/2027) → 400, rien écrit', async () => {
    const next = jest.fn();
    await ctrl.update(mkReq({ dateAudience: '2027-03-28T02:30' }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/inexistante/) }));
    expect(mockPrisma.folder.update).not.toHaveBeenCalled();
    expect(mockPrisma.timelineEvent.create).not.toHaveBeenCalled();
  });
});

describe('POST /folders/wizard — parties : code postal et ville conservés', () => {
  it('folderPerson.create reçoit postalCode et city ; dateAudience interprétée en heure de Paris', async () => {
    const calls = { folderPerson: [], folder: [] };
    const tx = new Proxy({}, {
      get: (_, model) => new Proxy({}, {
        get: (__, method) => jest.fn(async (args = {}) => {
          if (calls[model]) calls[model].push({ method, args });
          if (method === 'count') return 0;
          if (method === 'findMany') return [];
          if (model === 'client' && method === 'findFirst') return { id: 'c1', lastName: 'Client', email: 'c@x.invalid' };
          if (method === 'findFirst') return null;
          return { id: `${String(model)}-1`, ...(args.data || {}) };
        }),
      }),
    });
    mockPrisma.$transaction.mockImplementation(async (fn) => fn(tx));
    mockPrisma.auditLog.create.mockResolvedValue({});
    const next = jest.fn();
    await ctrl.createWizard({
      body: {
        client: { id: 'c1' }, type: 'judiciaire', nature: 'refere',
        infos: { titre: 'Dossier test', dateAudience: '2027-02-15T09:30' },
        parties: [{ role: 'PARTIE_ADVERSE', type: 'MORALE', company: 'Adverse SAS', lastName: '', address: '3 avenue de Paris', postalCode: ' 45000 ', city: 'Orléans' }],
      },
      tenant: { id: 't1' }, user: { id: 'u1' }, ip: '127.0.0.1', get: () => 'jest',
    }, mkRes(), next);
    expect(next).not.toHaveBeenCalled();
    const adverse = calls.folderPerson.find((c) => c.method === 'create' && c.args.data.role === 'PARTIE_ADVERSE');
    expect(adverse.args.data).toEqual(expect.objectContaining({ address: '3 avenue de Paris', postalCode: '45000', city: 'Orléans' }));
    const folderCreate = calls.folder.find((c) => c.method === 'create');
    expect(folderCreate.args.data.dateAudience.toISOString()).toBe('2027-02-15T08:30:00.000Z');
  });
});
