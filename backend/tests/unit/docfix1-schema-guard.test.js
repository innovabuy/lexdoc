// DOC-FIX-1 B3 — garde-fou : le runtime Prisma 5.8 décode le schéma par atob() (Latin-1).
// Tout @default("…") littéral contenant un caractère NON ASCII serait inséré double-encodé
// (« Française » → « FranÃ§aise »). Les défauts non ASCII doivent être écrits en échappement \uXXXX.
const fs = require('fs');
const path = require('path');

describe('schema.prisma', () => {
  const schema = fs.readFileSync(path.join(__dirname, '../../prisma/schema.prisma'), 'utf8');
  it('aucun @default("…") littéral non ASCII (hors commentaires)', () => {
    const offenders = schema.split('\n')
      .map((line, i) => ({ i: i + 1, code: line.replace(/\/\/.*$/, '') }))
      .filter(({ code }) => /@default\(\s*"[^"]*[^\x00-\x7F][^"]*"\s*\)/.test(code));
    expect(offenders).toEqual([]);
  });
  it('nationalite : défaut « Française » écrit en échappement ASCII', () => {
    expect(schema).toMatch(/nationalite\s+String\?\s+@default\("Fran\\u00e7aise"\)/);
  });
});
