import { useState } from 'react';
import { Link } from 'react-router-dom';
import { forgotPassword } from '../../services/extranetApi';
import './ExtranetAuth.css';

// EXT-1 — « Mot de passe oublié ». La réponse est la même que l'adresse existe ou non.
export default function ExtranetForgotPassword() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await forgotPassword(email.trim());
      setDone(res.data?.message || 'Si cette adresse correspond à un espace client actif, un e-mail vient d\'être envoyé.');
    } catch {
      setError('La demande n\'a pas pu être envoyée. Réessayez dans quelques minutes.');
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
        <h1 className="exa-title">Mot de passe oublié</h1>
        {done ? (
          <p className="exa-subtitle" role="status">{done}</p>
        ) : (
          <>
            <p className="exa-subtitle">
              Indiquez l&apos;adresse e-mail de votre espace client : vous recevrez un lien pour choisir un nouveau mot de passe.
            </p>
            {error && <div className="exa-error">{error}</div>}
            <form onSubmit={handleSubmit} className="exa-form">
              <div className="exa-field">
                <label className="exa-label" htmlFor="forgot-email">Email</label>
                <input
                  id="forgot-email"
                  type="email"
                  className="exa-input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                />
              </div>
              <button type="submit" className="exa-btn-primary" disabled={loading}>
                {loading ? 'Envoi...' : 'Recevoir le lien'}
              </button>
            </form>
          </>
        )}
        <p className="exa-footer-text">
          <Link to="/extranet/login">Retour à la connexion</Link>
        </p>
      </div>
    </div>
  );
}
