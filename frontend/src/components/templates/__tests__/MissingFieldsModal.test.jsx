// GO-LIVE-6 M2 — la génération ne doit plus être un no-op muet : si un champ requis
// manque, on liste les champs manquants (message) et on les surligne ; sinon on soumet.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MissingFieldsModal from '../MissingFieldsModal';

const fields = [
  { key: 'dossier.montant_article_700', label: 'Montant article 700', required: true, currentValue: '' },
  { key: 'dossier.tribunal_ville', label: 'Ville du tribunal', required: true, currentValue: 'Angers' },
  { key: 'dossier.heure_audience', label: 'Heure', required: false, currentValue: '' },
];

describe('MissingFieldsModal (M2 — feedback au lieu de no-op)', () => {
  it('affiche un message listant les champs manquants au clic, sans soumettre', () => {
    const onSubmit = vi.fn();
    render(<MissingFieldsModal fields={fields} templateName="Assignation" onSubmit={onSubmit} onClose={() => {}} loading={false} />);
    fireEvent.click(screen.getByText('Compléter et générer'));
    expect(onSubmit).not.toHaveBeenCalled();
    // le message-résumé liste le champ manquant (et pas le champ déjà rempli)
    expect(screen.getByText(/manquant\(s\).*Montant article 700/i)).toBeInTheDocument();
    expect(screen.queryByText(/manquant\(s\).*Ville du tribunal/i)).not.toBeInTheDocument();
  });

  it('soumet quand tous les champs requis sont remplis', () => {
    const onSubmit = vi.fn();
    render(<MissingFieldsModal fields={fields} templateName="Assignation" onSubmit={onSubmit} onClose={() => {}} loading={false} />);
    fireEvent.change(screen.getByPlaceholderText('Montant article 700'), { target: { value: '2500' } });
    fireEvent.click(screen.getByText('Compléter et générer'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ 'dossier.montant_article_700': '2500' }));
  });

  it('le bouton n\'est plus désactivé par la validation (cliquable pour obtenir le feedback)', () => {
    render(<MissingFieldsModal fields={fields} templateName="X" onSubmit={() => {}} onClose={() => {}} loading={false} />);
    expect(screen.getByText('Compléter et générer')).not.toBeDisabled();
  });
});

// DOC-FIX-2 B — choix du destinataire (liste) et message de refus EXACT du serveur.
describe('MissingFieldsModal (DOC-FIX-2 — destinataire et refus)', () => {
  const dest = {
    key: 'destinataire.adversaire_id', label: 'Destinataire de la mise en demeure', type: 'select', required: true, currentValue: '',
    help: 'Le dossier compte 2 parties adverses. Une mise en demeure s\'adresse à un seul destinataire : générez une lettre par partie adverse.',
    options: [{ value: 'P1', label: 'Menuiseries du Loiret' }, { value: 'P2', label: 'Charpentes de Tours' }],
  };

  it('affiche une liste avec les parties adverses et transmet l\'identifiant choisi', () => {
    const onSubmit = vi.fn();
    render(<MissingFieldsModal fields={[dest]} templateName="MED" onSubmit={onSubmit} onClose={() => {}} loading={false} />);
    const select = screen.getByLabelText('Destinataire de la mise en demeure');
    expect(select.tagName).toBe('SELECT');
    expect(screen.getByText(dest.help)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Charpentes de Tours' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Compléter et générer'));
    expect(onSubmit).not.toHaveBeenCalled(); // choix obligatoire
    fireEvent.change(select, { target: { value: 'P2' } });
    fireEvent.click(screen.getByText('Compléter et générer'));
    expect(onSubmit).toHaveBeenCalledWith({ 'destinataire.adversaire_id': 'P2' });
  });

  it('destinataire déjà choisi : liste verrouillée, valeur transmise', () => {
    const onSubmit = vi.fn();
    render(<MissingFieldsModal fields={[{ ...dest, required: false, locked: true, currentValue: 'P1' }]} templateName="MED" onSubmit={onSubmit} onClose={() => {}} loading={false} />);
    expect(screen.getByLabelText('Destinataire de la mise en demeure')).toBeDisabled();
    fireEvent.click(screen.getByText('Compléter et générer'));
    expect(onSubmit).toHaveBeenCalledWith({ 'destinataire.adversaire_id': 'P1' });
  });

  it('affiche le texte EXACT du refus serveur dans le formulaire', () => {
    const msg = 'Ce modèle s\'adresse à une société : le destinataire choisi est une personne physique. Aucun document n\'a été généré.';
    render(<MissingFieldsModal fields={[dest]} templateName="MED" onSubmit={() => {}} onClose={() => {}} loading={false} serverError={msg} />);
    expect(screen.getByRole('alert')).toHaveTextContent(msg);
  });
});
