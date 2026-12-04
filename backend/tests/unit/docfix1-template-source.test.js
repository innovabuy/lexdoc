// DOC-FIX-1 B4 — chargement du modèle commun /generate et /force (fin du 500 « objectKey before initialization »).
jest.mock('../../src/config/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }));
jest.mock('../../src/services/storage.service', () => ({ downloadFile: jest.fn() }));
jest.mock('fs', () => ({ ...jest.requireActual('fs'), existsSync: jest.fn(), readFileSync: jest.fn() }));

const fs = require('fs');
const storage = require('../../src/services/storage.service');
const logger = require('../../src/config/logger');
const { loadTemplateSource, templateObjectKey } = require('../../src/services/template-source');

describe('loadTemplateSource', () => {
  it('MinIO OK → contenu MinIO, pas de log P0', async () => {
    storage.downloadFile.mockResolvedValue(Buffer.from('minio'));
    await expect(loadTemplateSource({ name: 'T', sourceFileUrl: 'pragmavox/a.docx' })).resolves.toEqual(Buffer.from('minio'));
    expect(storage.downloadFile).toHaveBeenCalledWith('pragmavox/a.docx');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('absent de MinIO → fallback local + log ERROR « [TEMPLATE P0] » (et non une ReferenceError)', async () => {
    storage.downloadFile.mockRejectedValue(new Error('NoSuchKey'));
    fs.existsSync.mockReturnValue(true);
    fs.readFileSync.mockReturnValue(Buffer.from('local'));
    await expect(loadTemplateSource({ name: 'Mise en demeure de payer', sourceFileUrl: 'mise-en-demeure.docx' })).resolves.toEqual(Buffer.from('local'));
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[TEMPLATE P0]'), expect.objectContaining({ src: 'mise-en-demeure.docx', template: 'Mise en demeure de payer' }));
  });

  it('ni MinIO ni fichier local → 400 « Template source file not found »', async () => {
    storage.downloadFile.mockRejectedValue(new Error('NoSuchKey'));
    fs.existsSync.mockReturnValue(false);
    await expect(loadTemplateSource({ name: 'X', sourceFileUrl: 'x.docx' })).rejects.toMatchObject({ message: 'Template source file not found' });
  });

  it('sans fichier source → 400 ; URL complète → clé « dossier/fichier »', async () => {
    await expect(loadTemplateSource({ name: 'X' })).rejects.toMatchObject({ message: 'Template has no source file (.docx)' });
    expect(templateObjectKey('http://minio:9000/bucket/pragmavox/a.docx')).toBe('pragmavox/a.docx');
  });
});
