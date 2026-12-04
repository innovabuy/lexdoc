import { useState, useEffect, useRef, useCallback } from 'react';
import * as extranetApi from '../../services/extranetApi';

/**
 * EXT-2 — Le client transmet des pièces au cabinet : réponse à une demande, ou dépôt libre.
 * Les contrôles font foi côté serveur (type réel, taille, quota) ; ici on prévient seulement plus tôt.
 */
const ACCEPT = '.pdf,.jpg,.jpeg,.png,.heic,.heif,.doc,.docx,.odt,application/pdf,image/jpeg,image/png,image/heic,image/heif';
const EXTS = ['.pdf', '.jpg', '.jpeg', '.png', '.heic', '.heif', '.doc', '.docx', '.odt'];
const FORMATS = 'PDF, JPEG, PNG, photo de téléphone (HEIC), Word, OpenDocument';

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
const fmtSize = (n) => (n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} Ko` : `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`);

export default function ExtranetTransmit({ folderId, onAuthError }) {
  const [requests, setRequests] = useState([]);
  const [uploads, setUploads] = useState([]);
  const [limits, setLimits] = useState({ maxMb: 20, dailyQuota: 30, usedToday: 0 });
  const [busy, setBusy] = useState(null); // 'free' | id de la demande
  const [progress, setProgress] = useState(0);
  const [notes, setNotes] = useState('');
  const [message, setMessage] = useState(null); // { type: 'ok' | 'error', text }
  const [showAll, setShowAll] = useState(false); // EXT-3 : 5 dernières pièces, le reste sur demande
  const inputRef = useRef(null);
  const target = useRef(null);

  const load = useCallback(async () => {
    try {
      const [r, u] = await Promise.all([extranetApi.getFolderRequests(folderId), extranetApi.getFolderUploads(folderId)]);
      setRequests(r.data?.data || []);
      setUploads(u.data?.data?.uploads || []);
      if (u.data?.data?.limits) setLimits(u.data.data.limits);
    } catch (err) {
      if (err?.response?.status === 401) onAuthError();
    }
  }, [folderId, onAuthError]);

  useEffect(() => { load(); }, [load]);

  const choose = (requestId) => {
    target.current = requestId || 'free';
    setMessage(null);
    if (inputRef.current) { inputRef.current.value = ''; inputRef.current.click(); }
  };

  const errorText = (err) => {
    const status = err?.response?.status;
    const apiMsg = err?.response?.data?.error?.message;
    if (status === 401) { onAuthError(); return null; }
    if (apiMsg) return apiMsg;
    if (status === 413) return `Fichier trop volumineux : ${limits.maxMb} Mo au maximum par fichier.`;
    if (!err?.response) return 'La connexion a été interrompue. Vérifiez votre réseau et réessayez.';
    return 'La pièce n\'a pas pu être transmise. Réessayez plus tard ou contactez le cabinet.';
  };

  const onFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    const dest = target.current;
    if (!file || !dest) return;
    const lower = file.name.toLowerCase();
    if (!EXTS.some((x) => lower.endsWith(x))) {
      setMessage({ type: 'error', text: `Ce type de fichier n'est pas accepté. Formats acceptés : ${FORMATS}.` });
      return;
    }
    if (file.size > limits.maxMb * 1024 * 1024) {
      setMessage({ type: 'error', text: `Fichier trop volumineux (${fmtSize(file.size)}) : ${limits.maxMb} Mo au maximum par fichier.` });
      return;
    }
    setBusy(dest); setProgress(0);
    try {
      if (dest === 'free') await extranetApi.uploadFolderDocument(folderId, file, notes.trim(), setProgress);
      else await extranetApi.respondToRequest(dest, file, '', setProgress);
      setMessage({ type: 'ok', text: `« ${file.name} » a bien été transmis au cabinet.` });
      if (dest === 'free') setNotes('');
      await load();
    } catch (err) {
      const text = errorText(err);
      if (text) setMessage({ type: 'error', text });
    } finally {
      setBusy(null); setProgress(0);
    }
  };

  const pending = requests.filter((r) => r.status === 'PENDING');
  const done = requests.filter((r) => r.status === 'COMPLETED');
  const quotaLeft = Math.max(0, limits.dailyQuota - limits.usedToday);

  return (
    <div className="ext-transmit">
      <input ref={inputRef} type="file" accept={ACCEPT} onChange={onFile} style={{ display: 'none' }} data-testid="ext-transmit-input" />

      {message && (
        <div className={`ext-transmit-msg ext-transmit-msg--${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}

      {pending.length > 0 && (
        <section className="ext-transmit-section">
          <h2 className="ext-transmit-h2">Pièces demandées par le cabinet</h2>
          <div className="exf-list">
            {pending.map((r) => (
              <div key={r.id} className="exf-row">
                <div className="exf-row-info">
                  <span className="exf-row-name">{r.title}</span>
                  {r.description && <span className="ext-transmit-desc">{r.description}</span>}
                  {r.dueDate && <span className="ext-transmit-desc">À fournir avant le {fmtDate(r.dueDate)}</span>}
                </div>
                <button className="exf-sign-btn" onClick={() => choose(r.id)} disabled={!!busy || quotaLeft === 0}>
                  {busy === r.id ? `Envoi… ${progress} %` : 'Répondre'}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="ext-transmit-section">
        <h2 className="ext-transmit-h2">Transmettre une pièce au cabinet</h2>
        <p className="ext-transmit-hint">
          Formats acceptés : {FORMATS}. {limits.maxMb} Mo au maximum par fichier. Sur un téléphone, vous pouvez prendre une photo.
        </p>
        <textarea
          className="ext-transmit-notes"
          placeholder="Message pour le cabinet (facultatif)"
          maxLength={2000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
        />
        <button className="exf-sign-btn" onClick={() => choose(null)} disabled={!!busy || quotaLeft === 0}>
          {busy === 'free' ? `Envoi… ${progress} %` : 'Choisir un fichier ou prendre une photo'}
        </button>
        {quotaLeft === 0 && (
          <p className="ext-transmit-hint">Vous avez atteint la limite de {limits.dailyQuota} fichiers transmis aujourd'hui. Vous pourrez en transmettre d'autres demain.</p>
        )}
      </section>

      {(uploads.length > 0 || done.length > 0) && (
        <section className="ext-transmit-section">
          <h2 className="ext-transmit-h2">Pièces que vous avez transmises</h2>
          <div className="exf-list">
            {(showAll ? uploads : uploads.slice(0, 5)).map((u) => (
              <div key={u.id} className="exf-row">
                <div className="exf-row-info">
                  <span className="exf-row-name">{u.originalName}</span>
                  <span className="ext-transmit-desc">{fmtSize(u.size)}</span>
                </div>
                <span className="exf-row-date">{fmtDate(u.createdAt)}</span>
              </div>
            ))}
          </div>
          {uploads.length > 5 && (
            <button type="button" className="exf-download-btn ext-transmit-more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Afficher moins' : `Afficher les ${uploads.length} pièces`}
            </button>
          )}
          {done.length > 0 && (
            <p className="ext-transmit-hint">
              Demandes satisfaites : {done.map((r) => r.title).join(', ')}.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
