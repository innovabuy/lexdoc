// FORCE-DEL — la route POST /templates/generate/force est supprimée ; /templates/generate reste le seul chemin.
jest.mock('../../src/config/database', () => ({}));
jest.mock('../../src/services/storage.service', () => ({}));
const fs = require('fs');
const path = require('path');
const router = require('../../src/routes/template.routes');

const routes = router.stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);

describe('FORCE-DEL — routes de génération', () => {
  test('POST /generate/force n\'est plus déclarée', () => {
    expect(routes).not.toContain('POST /generate/force');
    expect(routes.some((r) => r.includes('force'))).toBe(false);
  });
  test('POST /generate reste déclarée', () => {
    expect(routes).toContain('POST /generate');
  });
  test('plus aucune réécriture de la fiche client depuis la génération (clientUpdates)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/routes/template.routes.js'), 'utf8');
    expect(src).not.toMatch(/clientUpdates/);
    expect(src).not.toMatch(/_forceGenerate/);
  });
});
