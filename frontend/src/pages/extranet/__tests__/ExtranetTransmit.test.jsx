import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import ExtranetTransmit from '../ExtranetTransmit';
import * as api from '../../../services/extranetApi';

vi.mock('../../../services/extranetApi', () => ({
  getFolderRequests: vi.fn(),
  getFolderUploads: vi.fn(),
  uploadFolderDocument: vi.fn(),
  respondToRequest: vi.fn(),
}));

const pick = (file) => fireEvent.change(screen.getByTestId('ext-transmit-input'), { target: { files: [file] } });
const fileOf = (name, size) => { const f = new File(['%PDF-1.4'], name, { type: 'application/pdf' }); Object.defineProperty(f, 'size', { value: size }); return f; };

describe('EXT-2 · ExtranetTransmit (le client transmet des pièces)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getFolderRequests.mockResolvedValue({ data: { data: [
      { id: 'R1', title: 'Pièce d\'identité', description: 'Recto-verso', status: 'PENDING', dueDate: '2026-12-20T00:00:00Z' },
      { id: 'R0', title: 'Ancienne demande', status: 'COMPLETED' },
    ] } });
    api.getFolderUploads.mockResolvedValue({ data: { data: { uploads: [{ id: 'D1', originalName: 'Avis d’imposition.pdf', size: 2048, createdAt: '2026-12-04T10:00:00Z' }], limits: { maxMb: 20, dailyQuota: 30, usedToday: 1 } } } });
  });

  it('affiche les demandes en attente, le dépôt libre et les pièces transmises', async () => {
    render(<ExtranetTransmit folderId="F1" onAuthError={vi.fn()} />);
    expect(await screen.findByText('Pièce d\'identité')).toBeInTheDocument();
    expect(screen.getByText('Répondre')).toBeInTheDocument();
    expect(screen.getByText('Choisir un fichier ou prendre une photo')).toBeInTheDocument();
    expect(screen.getByText('Avis d’imposition.pdf')).toBeInTheDocument();
    expect(screen.getByText(/Demandes satisfaites : Ancienne demande/)).toBeInTheDocument();
  });

  it('fichier trop gros : refusé avant l\'envoi, message clair', async () => {
    render(<ExtranetTransmit folderId="F1" onAuthError={vi.fn()} />);
    fireEvent.click(await screen.findByText('Choisir un fichier ou prendre une photo'));
    pick(fileOf('gros.pdf', 60 * 1024 * 1024));
    expect(await screen.findByRole('alert')).toHaveTextContent('20 Mo au maximum');
    expect(api.uploadFolderDocument).not.toHaveBeenCalled();
  });

  it('extension non acceptée (.exe) : refusée avant l\'envoi', async () => {
    render(<ExtranetTransmit folderId="F1" onAuthError={vi.fn()} />);
    fireEvent.click(await screen.findByText('Choisir un fichier ou prendre une photo'));
    pick(fileOf('setup.exe', 100));
    expect(await screen.findByRole('alert')).toHaveTextContent('n\'est pas accepté');
    expect(api.uploadFolderDocument).not.toHaveBeenCalled();
  });

  it('réponse à une demande : appel de la bonne route, message de succès', async () => {
    api.respondToRequest.mockResolvedValue({ data: { success: true } });
    render(<ExtranetTransmit folderId="F1" onAuthError={vi.fn()} />);
    fireEvent.click(await screen.findByText('Répondre'));
    pick(fileOf('cni.pdf', 1000));
    await waitFor(() => expect(api.respondToRequest).toHaveBeenCalledWith('R1', expect.any(File), '', expect.any(Function)));
    expect(await screen.findByRole('status')).toHaveTextContent('« cni.pdf » a bien été transmis au cabinet.');
  });

  it('refus du serveur (.exe renommé, quota…) : le message du serveur est affiché', async () => {
    api.uploadFolderDocument.mockRejectedValue({ response: { status: 415, data: { error: { message: 'Ce type de fichier n\'est pas accepté. Formats acceptés : PDF…' } } } });
    render(<ExtranetTransmit folderId="F1" onAuthError={vi.fn()} />);
    fireEvent.click(await screen.findByText('Choisir un fichier ou prendre une photo'));
    pick(fileOf('facture.pdf', 1000));
    expect(await screen.findByRole('alert')).toHaveTextContent('Formats acceptés : PDF…');
  });

  it('413 renvoyé par le serveur web (page HTML) : message clair malgré tout', async () => {
    api.uploadFolderDocument.mockRejectedValue({ response: { status: 413, data: '<html>413</html>' } });
    render(<ExtranetTransmit folderId="F1" onAuthError={vi.fn()} />);
    fireEvent.click(await screen.findByText('Choisir un fichier ou prendre une photo'));
    pick(fileOf('a.pdf', 1000));
    expect(await screen.findByRole('alert')).toHaveTextContent('Fichier trop volumineux : 20 Mo au maximum par fichier.');
  });

  it('session expirée (401) : retour à la connexion', async () => {
    const onAuthError = vi.fn();
    api.uploadFolderDocument.mockRejectedValue({ response: { status: 401, data: {} } });
    render(<ExtranetTransmit folderId="F1" onAuthError={onAuthError} />);
    fireEvent.click(await screen.findByText('Choisir un fichier ou prendre une photo'));
    pick(fileOf('a.pdf', 1000));
    await waitFor(() => expect(onAuthError).toHaveBeenCalled());
  });

  it('quota du jour atteint : boutons désactivés, explication', async () => {
    api.getFolderUploads.mockResolvedValue({ data: { data: { uploads: [], limits: { maxMb: 20, dailyQuota: 30, usedToday: 30 } } } });
    render(<ExtranetTransmit folderId="F1" onAuthError={vi.fn()} />);
    expect(await screen.findByText(/limite de 30 fichiers/)).toBeInTheDocument();
    expect(screen.getByText('Choisir un fichier ou prendre une photo').closest('button')).toBeDisabled();
    expect(screen.getByText('Répondre').closest('button')).toBeDisabled();
  });
});
