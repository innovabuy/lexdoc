import { useState, useEffect, useRef } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import * as extranetApi from '../../services/extranetApi';
import { fmtDate, fmtSize, KIND_LABELS, errorMessage, downloadDocument, previewUrl } from './extranetFiles';
import './ExtranetPortal.css';

/**
 * EXT-3 — Fiche d'un document : aperçu (PDF et images, D17), téléchargement, historique
 * (partagé le, consulté le, téléchargé le). Un document hors périmètre renvoie 404 : « introuvable ».
 */
export default function ExtranetDocumentDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [doc, setDoc] = useState(null);
  const [state, setState] = useState('loading'); // loading | ok | notfound | error
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState(null);
  const previewRef = useRef(null);

  const load = async () => {
    try {
      const res = await extranetApi.getDocument(id);
      setDoc(res.data?.data); setState('ok');
    } catch (err) {
      const s = err?.response?.status;
      if (s === 401) { localStorage.removeItem('extranet_token'); navigate('/extranet/login'); return; }
      setState(s === 404 ? 'notfound' : 'error');
    }
  };

  useEffect(() => { load(); return () => { if (previewRef.current) URL.revokeObjectURL(previewRef.current); }; // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const onDownload = async () => {
    setBusy('download'); setMessage('');
    try { await downloadDocument(doc); await load(); } catch (err) { setMessage(await errorMessage(err)); } finally { setBusy(''); }
  };
  const onPreview = async () => {
    setBusy('preview'); setMessage('');
    try {
      const url = await previewUrl(doc);
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = url;
      setPreview(url);
      await load();
    } catch (err) { setMessage(await errorMessage(err)); } finally { setBusy(''); }
  };

  if (state === 'loading') return <div className="exp-page"><p className="exp-count">Chargement…</p></div>;
  if (state !== 'ok') {
    return (
      <div className="exp-page">
        <Link to="/extranet/documents" className="exp-back">← Mes documents</Link>
        <div className="exp-empty">{state === 'notfound' ? 'Ce document est introuvable ou ne vous est pas accessible.' : 'Le document n\'a pas pu être chargé. Réessayez plus tard.'}</div>
      </div>
    );
  }

  return (
    <div className="exp-page">
      <Link to="/extranet/documents" className="exp-back">← Mes documents</Link>
      <h1 className="exp-title exp-title--doc">{doc.name}</h1>
      <p className="exp-item-meta">
        {doc.originalName && doc.originalName !== doc.name ? `${doc.originalName} · ` : ''}{KIND_LABELS[doc.kind]} · {fmtSize(doc.size)}
      </p>
      <p className="exp-item-meta">
        Dossier : <Link to={`/extranet/folders/${doc.folder?.id}`}>{doc.folder?.title}</Link>
      </p>

      <div className="exp-actions">
        {doc.previewable && (
          <button type="button" className="exp-btn" onClick={onPreview} disabled={!!busy}>
            {busy === 'preview' ? 'Ouverture…' : 'Consulter'}
          </button>
        )}
        <button type="button" className="exp-btn exp-btn--primary" onClick={onDownload} disabled={!!busy}>
          {busy === 'download' ? 'Téléchargement…' : 'Télécharger'}
        </button>
      </div>
      {!doc.previewable && <p className="exp-hint">L'aperçu n'est pas disponible pour ce type de fichier : téléchargez-le pour l'ouvrir.</p>}
      {message && <div className="exp-msg exp-msg--error" role="alert">{message}</div>}

      {preview && (
        <div className="exp-preview">
          {doc.kind === 'image'
            ? <img src={preview} alt={doc.name} />
            : <iframe src={preview} title={`Aperçu : ${doc.name}`} />}
          <a href={preview} target="_blank" rel="noopener noreferrer" className="exp-btn exp-btn--ghost">Ouvrir dans un nouvel onglet</a>
        </div>
      )}

      <section className="exp-section">
        <h2 className="exp-h2">Historique</h2>
        <ol className="exp-history">
          {doc.history.map((h, i) => (
            <li key={`${h.type}-${i}`}>
              <span className={`exp-dot exp-dot--${h.type}`} aria-hidden="true" />
              <span>{h.label} le {fmtDate(h.at, true)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
