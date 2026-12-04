// DOC-FIX-1 B1 / D1-bis — dates et heures des documents en HEURE DE PARIS, indépendantes du fuseau du processus.
const L = require('../../src/utils/legal-format');

const ORIGINAL_TZ = process.env.TZ;
afterAll(() => { process.env.TZ = ORIGINAL_TZ; });

describe('parseAudienceParis + heure/date en lettres', () => {
  it('09:30 en décembre → « neuf heures trente » (UTC+1)', () => {
    const d = L.parseAudienceParis('2026-12-15T09:30');
    expect(d.toISOString()).toBe('2026-12-15T08:30:00.000Z');
    expect(L.frenchHourInWords(d)).toBe('neuf heures trente');
    expect(L.frenchDateInWords(d)).toBe('le quinze décembre deux mille vingt-six');
  });

  it('14:00 en juillet → « quatorze heures » (UTC+2)', () => {
    const d = L.parseAudienceParis('2027-07-15T14:00');
    expect(d.toISOString()).toBe('2027-07-15T12:00:00.000Z');
    expect(L.frenchHourInWords(d)).toBe('quatorze heures');
  });

  it('00:30 heure de Paris → bonne date (pas la veille), y compris en jj/mm/aaaa', () => {
    const d = L.parseAudienceParis('2026-12-05T00:30');
    expect(d.toISOString()).toBe('2026-12-04T23:30:00.000Z'); // la veille en UTC…
    expect(L.frenchDateInWords(d)).toBe('le cinq décembre deux mille vingt-six'); // …le 5 à Paris
    expect(L.formatDateFr(d)).toBe('05/12/2026');
  });

  it('jour du passage à l\'heure d\'été (28/03/2027) : 10:00 → UTC+2, « dix heures »', () => {
    const d = L.parseAudienceParis('2027-03-28T10:00');
    expect(d.toISOString()).toBe('2027-03-28T08:00:00.000Z');
    expect(L.frenchHourInWords(d)).toBe('dix heures');
    expect(L.frenchDateInWords(d)).toBe('le vingt-huit mars deux mille vingt-sept');
  });

  it('jour du passage à l\'heure d\'hiver (31/10/2027) : 10:00 → UTC+1, « dix heures »', () => {
    const d = L.parseAudienceParis('2027-10-31T10:00');
    expect(d.toISOString()).toBe('2027-10-31T09:00:00.000Z');
    expect(L.frenchHourInWords(d)).toBe('dix heures');
  });

  it('02:30 le 28/03/2027 (heure INEXISTANTE) → erreur explicite, jamais de valeur déplacée', () => {
    expect(() => L.parseAudienceParis('2027-03-28T02:30')).toThrow(/inexistante/);
  });

  it('02:30 le 31/10/2027 (heure AMBIGUË) → 1re occurrence (heure d\'été), imprimée « deux heures trente »', () => {
    const d = L.parseAudienceParis('2027-10-31T02:30');
    expect(d.toISOString()).toBe('2027-10-31T00:30:00.000Z');
    expect(L.frenchHourInWords(d)).toBe('deux heures trente');
    expect(L.frenchDateInWords(d)).toBe('le trente et un octobre deux mille vingt-sept');
  });

  it('date seule « AAAA-MM-JJ » → 00:00:00.000 UTC, date juste, heure VIDE (jamais « zéro heures »)', () => {
    const d = L.parseAudienceParis('2027-02-15');
    expect(d.toISOString()).toBe('2027-02-15T00:00:00.000Z');
    expect(L.isDateOnly(d)).toBe(true);
    expect(L.frenchHourInWords(d)).toBe('');
    expect(L.frenchDateInWords(d)).toBe('le quinze février deux mille vingt-sept');
    expect(L.formatDateFr(d)).toBe('15/02/2027');
  });

  it('ISO avec fuseau explicite conservé ; vide → null ; saisies invalides → erreur', () => {
    expect(L.parseAudienceParis('2027-02-15T09:30:00+01:00').toISOString()).toBe('2027-02-15T08:30:00.000Z');
    expect(L.parseAudienceParis('')).toBeNull();
    expect(L.parseAudienceParis(null)).toBeNull();
    for (const bad of ['2027-02-30', '2027-13-01T10:00', '2027-02-15T25:00', 'demain', '15/02/2027']) {
      expect(() => L.parseAudienceParis(bad)).toThrow();
    }
  });

  it('le 1er du mois → « premier » / « 1er »', () => {
    const d = L.parseAudienceParis('2027-01-01T14:00');
    expect(L.frenchDateInWords(d)).toBe('le premier janvier deux mille vingt-sept');
    expect(L.formatDateLongFr(d)).toBe('1er janvier 2027');
  });
});

describe('indépendance vis-à-vis de la variable TZ du processus', () => {
  const instant = new Date('2026-12-04T23:30:00.000Z'); // 05/12 00:30 à Paris
  for (const tz of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
    it(`TZ=${tz} : mêmes résultats`, () => {
      process.env.TZ = tz;
      expect(L.formatDateFr(instant)).toBe('05/12/2026');
      expect(L.formatDateLongFr(instant)).toBe('5 décembre 2026');
      expect(L.frenchHourInWords(instant)).toBe('zéro heures trente');
      expect(L.yearParis(new Date('2026-12-31T23:30:00Z'))).toBe(2027);
      expect(L.parseAudienceParis('2027-02-15T09:30').toISOString()).toBe('2027-02-15T08:30:00.000Z');
    });
  }
});

describe('formatDateLongFr : accents des mois', () => {
  it('février, août, décembre accentués', () => {
    expect(L.formatDateLongFr(new Date('2027-02-10T12:00Z'))).toBe('10 février 2027');
    expect(L.formatDateLongFr(new Date('2027-08-10T12:00Z'))).toBe('10 août 2027');
    expect(L.formatDateLongFr(new Date('2026-12-10T12:00Z'))).toBe('10 décembre 2026');
    expect(L.formatDateLongFr(null)).toBe('');
  });
});

describe('toDatetimeLocalParis / toIsoDateParis', () => {
  it('instant → valeur datetime-local en heure de Paris ; date seule → vide', () => {
    expect(L.toDatetimeLocalParis(new Date('2027-07-15T12:00:00Z'))).toBe('2027-07-15T14:00');
    expect(L.toDatetimeLocalParis(new Date('2027-02-15T00:00:00Z'))).toBe('');
    expect(L.toIsoDateParis(new Date('2026-12-04T23:30:00Z'))).toBe('2026-12-05');
  });
});
