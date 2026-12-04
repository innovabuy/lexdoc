import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { resetPassword } from '../../services/extranetApi';
import { passwordProblem, PASSWORD_HINT } from './passwordRules';
import './ExtranetAuth.css';

// EXT-1 — choix d'un nouveau mot de passe depuis le lien reçu par e-mail (usage unique, 30 minutes).
export default function ExtranetResetPassword() {
  const { token } = useParams();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (password !== confirm) { setError('Les deux mots de passe ne sont pas identiques'); return; }
    const problem = passwordProblem(password);
    if (problem) { setError(problem); return; }
    setLoading(true);
    try {
      await resetPassword(token, password);
      setDone(true);
    } catch (err) {
      setError(err.response?.data?.error?.message || 'Lien invalide ou expiré : faites une nouvelle demande.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="exa-page">
      <div className="exa-card">
        <div className="exa-logo">
          <span className="exa-logo-icon">&#x1F537;</span>
          <span className="exa-logo-text">Espace client sécurisé</span>
        </div>
        <h1 className="exa-title">Nouveau mot de passe</h1>
        {done ? (
          <>
            <p className="exa-subtitle" role="status">Votre mot de passe a été modifié. Vous pouvez vous connecter.</p>
            <p className="exa-footer-text"><Link to="/extranet/login">Se connecter</Link></p>
          </>
        ) : (
          <>
            <p className="exa-subtitle">{PASSWORD_HINT}</p>
            {error && <div className="exa-error">{error}</div>}
            <form onSubmit={handleSubmit} className="exa-form">
              <div className="exa-field">
                <label className="exa-label" htmlFor="reset-pw">Nouveau mot de passe</label>
                <input id="reset-pw" type="password" className="exa-input" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
              </div>
              <div className="exa-field">
                <label className="exa-label" htmlFor="reset-pw2">Confirmation</label>
                <input id="reset-pw2" type="password" className="exa-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
              </div>
              <button type="submit" className="exa-btn-primary" disabled={loading}>
                {loading ? 'Enregistrement...' : 'Enregistrer'}
              </button>
            </form>
            <p className="exa-footer-text"><Link to="/extranet/forgot-password">Demander un nouveau lien</Link></p>
          </>
        )}
      </div>
    </div>
  );
}
