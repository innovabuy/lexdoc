// DOC-FIX-1 B2a — adresse postale complète (rue, CP, ville), sans doublon.
const { formatAdresse, formatPartieAdverse } = require('../../src/utils/legal-format');

describe('formatAdresse', () => {
  it('adresse complète : rue + complément + CP ville', () => {
    expect(formatAdresse({ address: '12 rue Jeanne-d’Arc', addressLine2: 'Bâtiment B', postalCode: '45000', city: 'Orléans' }))
      .toBe('12 rue Jeanne-d’Arc, Bâtiment B, 45000 Orléans');
  });
  it('sans complément', () => {
    expect(formatAdresse({ address: '3 avenue de Paris', postalCode: '45000', city: 'Orléans' })).toBe('3 avenue de Paris, 45000 Orléans');
  });
  it('code postal déjà saisi dans le champ adresse → pas de doublon', () => {
    expect(formatAdresse({ address: '14 rue des Halles, 45000 Orléans', postalCode: '45000', city: 'Orléans' })).toBe('14 rue des Halles, 45000 Orléans');
    expect(formatAdresse({ address: '14 rue des Halles, 45000 Orléans' })).toBe('14 rue des Halles, 45000 Orléans');
  });
  it('sans CP, ville déjà en fin d\'adresse (accents/casse ignorés) → pas de doublon', () => {
    expect(formatAdresse({ address: '5 rue Royale ORLEANS', city: 'Orléans' })).toBe('5 rue Royale ORLEANS');
  });
  it('« avenue de Paris » à Paris : la ville est bien ajoutée', () => {
    expect(formatAdresse({ address: '3 avenue de Paris', postalCode: '75008', city: 'Paris' })).toBe('3 avenue de Paris, 75008 Paris');
  });
  it('ville seule ou CP seul', () => {
    expect(formatAdresse({ address: '1 place X', city: 'Tours' })).toBe('1 place X, Tours');
    expect(formatAdresse({ address: '1 place X', postalCode: '37000' })).toBe('1 place X, 37000');
  });
  it('adresse multi-lignes conservée', () => {
    expect(formatAdresse({ address: '12 rue A\nRésidence B', postalCode: '45000', city: 'Orléans' })).toBe('12 rue A\nRésidence B, 45000 Orléans');
  });
  it('tout vide → chaîne vide ; sans argument → chaîne vide', () => {
    expect(formatAdresse({})).toBe('');
    expect(formatAdresse()).toBe('');
    expect(formatAdresse({ address: null, postalCode: '', city: '  ' })).toBe('');
  });
});

describe('formatPartieAdverse.adresse', () => {
  it('imprime désormais CP et ville', () => {
    const a = formatPartieAdverse({ type: 'MORALE', company: 'X', address: '3 avenue de Paris', postalCode: '45000', city: 'Orléans' });
    expect(a.adresse).toBe('3 avenue de Paris, 45000 Orléans');
  });
});
