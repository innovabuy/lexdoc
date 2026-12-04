// DOC-FIX-1 D1-bis — folder.dateAudience seule source ; traçabilité en chronologie.
jest.mock('../../src/config/database', () => ({}));
const A = require('../../src/services/audience.service');

const TPL_HEURE = { variables: [{ key: 'dossier.date_audience', required: true }, { key: 'dossier.heure_audience', required: false }] };
const TPL_SANS_HEURE = { variables: [{ key: 'dossier.date_audience', required: true }] };

describe('resolveAudience', () => {
  it('saisie du formulaire (clé à point) prioritaire, interprétée en heure de Paris', () => {
    const r = A.resolveAudience({ dateAudience: null }, { 'dossier.date_audience': '2027-02-15T09:30' });
    expect(r.fromInput).toBe(true);
    expect(r.date.toISOString()).toBe('2027-02-15T08:30:00.000Z');
  });
  it('objet imbriqué accepté ; sinon date du dossier ; saisie vide = date du dossier', () => {
    expect(A.resolveAudience({}, { dossier: { date_audience: '2027-07-15T14:00' } }).date.toISOString()).toBe('2027-07-15T12:00:00.000Z');
    const f = { dateAudience: new Date('2027-03-01T08:00:00Z') };
    expect(A.resolveAudience(f, {})).toEqual({ date: f.dateAudience, fromInput: false });
    expect(A.resolveAudience(f, { 'dossier.date_audience': '  ' }).fromInput).toBe(false);
    expect(A.resolveAudience({ dateAudience: null }, null)).toEqual({ date: null, fromInput: false });
  });
  it('heure inexistante → 400 BadRequestError (message français)', () => {
    expect(() => A.resolveAudience({}, { 'dossier.date_audience': '2027-03-28T02:30' })).toThrow(/inexistante/);
    try { A.resolveAudience({}, { 'dossier.date_audience': '2027-03-28T02:30' }); } catch (e) { expect(e.statusCode || e.status).toBe(400); }
  });
});

describe('audienceTimeMissing', () => {
  const dateSeule = new Date('2027-02-15T00:00:00.000Z');
  it('modèle avec heure + date sans heure → redemandée (requis, date préremplie)', () => {
    expect(A.audienceTimeMissing(TPL_HEURE, dateSeule)).toEqual(expect.objectContaining({ key: 'dossier.date_audience', required: true, currentValue: '2027-02-15' }));
  });
  it('pas redemandée si heure connue, si le modèle n\'imprime pas l\'heure, ou sans date', () => {
    expect(A.audienceTimeMissing(TPL_HEURE, new Date('2027-02-15T08:30:00Z'))).toBeNull();
    expect(A.audienceTimeMissing(TPL_SANS_HEURE, dateSeule)).toBeNull();
    expect(A.audienceTimeMissing(TPL_HEURE, null)).toBeNull();
  });
});

describe('persistAudienceChange — chronologie', () => {
  const mkDb = () => ({ folder: { update: jest.fn().mockResolvedValue({}) }, timelineEvent: { create: jest.fn().mockResolvedValue({}) } });

  it('modification → mise à jour du dossier + événement (ancienne, nouvelle, utilisateur, date, origine)', async () => {
    const db = mkDb();
    const before = new Date('2027-02-15T00:00:00.000Z');
    const after = new Date('2027-02-15T08:30:00.000Z');
    const changed = await A.persistAudienceChange(db, { folder: { id: 'f1', dateAudience: before }, newDate: after, userId: 'u1', origin: 'generation' });
    expect(changed).toBe(true);
    expect(db.folder.update).toHaveBeenCalledWith({ where: { id: 'f1' }, data: { dateAudience: after } });
    const ev = db.timelineEvent.create.mock.calls[0][0].data;
    expect(ev).toEqual(expect.objectContaining({ folderId: 'f1', type: 'audience_modifiee', userId: 'u1' }));
    expect(ev.metadata).toEqual(expect.objectContaining({
      ancienneValeur: '2027-02-15T00:00:00.000Z', nouvelleValeur: '2027-02-15T08:30:00.000Z', origine: 'generation', utilisateurId: 'u1',
    }));
    expect(typeof ev.metadata.date).toBe('string');
    expect(ev.description).toMatch(/15\/02\/2027 \(sans heure\) → 15\/02\/2027 à neuf heures trente/);
  });

  it('valeur inchangée → aucune écriture, aucun événement', async () => {
    const db = mkDb();
    const d = new Date('2027-02-15T08:30:00.000Z');
    expect(await A.persistAudienceChange(db, { folder: { id: 'f1', dateAudience: new Date(d) }, newDate: d, userId: 'u1', origin: 'fiche' })).toBe(false);
    expect(db.folder.update).not.toHaveBeenCalled();
    expect(db.timelineEvent.create).not.toHaveBeenCalled();
  });

  it('effacement (null) tracé avec nouvelle valeur null', async () => {
    const db = mkDb();
    await A.persistAudienceChange(db, { folder: { id: 'f1', dateAudience: new Date('2027-02-15T08:30:00Z') }, newDate: null, userId: 'u2', origin: 'fiche' });
    expect(db.timelineEvent.create.mock.calls[0][0].data.metadata.nouvelleValeur).toBeNull();
  });
});
