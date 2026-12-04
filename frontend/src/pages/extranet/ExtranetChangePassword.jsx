import { useState } from 'react';
import { changePassword } from '../../services/extranetApi';
import { passwordProblem, PASSWORD_HINT } from './passwordRules';
import './ExtranetAuth.css';

// EXT-1 — changement de mot de passe par le client connecté. Les sessions ouvertes ailleurs sont fermées ;
// celle-ci reçoit un nouveau jeton.
export default function ExtranetChangePassword() {
  const [current, setCurrent] = useState('');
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
      const res = await changePassword(current, password);
      const token = res.data?.data?.token;
      if (token) localStorage.setItem('extranet_token', token);
      setDone(true);
      setCurrent(''); setPassword(''); setConfirm('');
    } catch (err) {
      setError(err.response?.data?.error?.message || 'Le mot de passe n\'a pas pu être modifié.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="exa-card" style={{ margin: '24px auto', maxWidth: 480 }}>
      <h1 className="exa-title">Changer mon mot de passe</h1>
      {done ? (
        <>
          <p className="exa-subtitle" role="status">
            Votre mot de passe a été modifié. Les autres appareils connectés à votre espace devront se reconnecter.
          </p>
          <p className="exa-footer-text">
            <a href="/extranet/dashboard" onClick={(e) => { e.preventDefault(); window.location.assign('/extranet/dashboard'); }}>Retour à mes dossiers</a>
          </p>
        </>
      ) : (
        <>
          <p className="exa-subtitle">{PASSWORD_HINT}</p>
          {error && <div className="exa-error">{error}</div>}
          <form onSubmit={handleSubmit} className="exa-form">
            <div className="exa-field">
              <label className="exa-label" htmlFor="cp-current">Mot de passe actuel</label>
              <input id="cp-current" type="password" className="exa-input" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" />
            </div>
            <div className="exa-field">
              <label className="exa-label" htmlFor="cp-new">Nouveau mot de passe</label>
              <input id="cp-new" type="password" className="exa-input" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
            </div>
            <div className="exa-field">
              <label className="exa-label" htmlFor="cp-new2">Confirmation</label>
              <input id="cp-new2" type="password" className="exa-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
            </div>
            <button type="submit" className="exa-btn-primary" disabled={loading}>
              {loading ? 'Enregistrement...' : 'Enregistrer'}
            </button>
          </form>
        </>
      )}
    </div>
  );
}
