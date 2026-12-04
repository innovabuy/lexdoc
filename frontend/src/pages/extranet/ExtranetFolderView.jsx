import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import * as extranetApi from '../../services/extranetApi';
import ExtranetTransmit from './ExtranetTransmit';
import './ExtranetFolderView.css';

export default function ExtranetFolderView() {
  const { folderId } = useParams();
  const navigate = useNavigate();
  const [documents, setDocuments] = useState([]);
  const [folderTitle, setFolderTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(null);
  const [clientEmail, setClientEmail] = useState('');

  useEffect(() => {
    loadDocuments();
    extranetApi.getMe().then((res) => {
      const me = res.data?.data || res.data;
      if (me?.email) setClientEmail(me.email);
    }).catch(() => {});
  }, [folderId]);

  const loadDocuments = async () => {
    setLoading(true);
    try {
      // Get folder info from the folders list
      const foldersRes = await extranetApi.getFolders();
      const folders = foldersRes.data?.data || foldersRes.data || [];
      const folder = folders.find((f) => f.id === folderId);
      if (folder) setFolderTitle(folder.title);

      const docsRes = await extranetApi.getFolderDocuments(folderId);
      const docs = docsRes.data?.data || docsRes.data || [];
      setDocuments(Array.isArray(docs) ? docs : []);
    } catch {
      // Folder not found or no access
    } finally {
      setLoading(false);
    }
  };

  // EXT-2 — session expirée pendant un dépôt : retour à la connexion.
  const onAuthError = useCallback(() => {
    localStorage.removeItem('extranet_token');
    navigate('/extranet/login');
  }, [navigate]);

  // EXT-1 — types consultables dans le navigateur (D17) ; les autres sont téléchargés.
  const PREVIEWABLE = ['application/pdf', 'image/jpeg', 'image/png'];
  const canPreview = (doc) => PREVIEWABLE.includes(doc.mimeType);

  const errorMessage = async (err) => {
    if (err?.response?.status === 401) {
      localStorage.removeItem('extranet_token');
      navigate('/extranet/login');
      return null;
    }
    try {
      const body = JSON.parse(await err.response.data.text());
      return body?.error?.message || 'Le document n\'a pas pu être récupéré. Réessayez plus tard.';
    } catch {
      return 'Le document n\'a pas pu être récupéré. Réessayez plus tard.';
    }
  };

  const handleDownload = async (doc) => {
    setDownloading(doc.id);
    try {
      const res = await extranetApi.fetchDocumentFile(doc.id, 'download');
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.originalName || doc.name || 'document';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      const msg = await errorMessage(err);
      if (msg) alert(msg);
    } finally {
      setDownloading(null);
    }
  };

  const handlePreview = async (doc) => {
    // Fenêtre ouverte AVANT l'appel réseau : sinon le navigateur la bloque comme fenêtre surgissante.
    const win = window.open('', '_blank');
    setDownloading(doc.id);
    try {
      const res = await extranetApi.fetchDocumentFile(doc.id, 'view');
      const url = URL.createObjectURL(new Blob([res.data], { type: doc.mimeType }));
      if (win) win.location.href = url; else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 300000);
    } catch (err) {
      if (win) win.close();
      const msg = await errorMessage(err);
      if (msg) alert(msg);
    } finally {
      setDownloading(null);
    }
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    return new Date(dateStr).toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  };

  const statusLabel = (status) => {
    const labels = {
      DRAFT: 'Brouillon',
      PENDING_REVIEW: 'En révision',
      PENDING_SIGNATURE: 'En signature',
      SIGNED: 'Signé',
      SENT: 'Envoyé',
      ARCHIVED: 'Archivé',
      CANCELLED: 'Annulé',
    };
    return labels[status] || status;
  };

  const statusClass = (status) => {
    if (status === 'SIGNED') return 'exf-status--success';
    if (status === 'PENDING_SIGNATURE') return 'exf-status--warning';
    if (status === 'CANCELLED') return 'exf-status--danger';
    return '';
  };

  const fileIcon = (mimeType) => {
    if (mimeType?.includes('pdf')) return '\uD83D\uDCC4';
    if (mimeType?.includes('word') || mimeType?.includes('document')) return '\uD83D\uDCC3';
    if (mimeType?.includes('image')) return '\uD83D\uDDBC\uFE0F';
    return '\uD83D\uDCC4';
  };

  if (loading) {
    return (
      <div className="exf-loading">
        <div className="exf-spinner" />
        <p>Chargement des documents...</p>
      </div>
    );
  }

  return (
    <div className="exf-container">
      <button className="exf-back" onClick={() => navigate('/extranet/dashboard')}>
        &#x2190; Retour aux dossiers
      </button>

      <h1 className="exf-title">{folderTitle || 'Dossier'}</h1>

      <ExtranetTransmit folderId={folderId} onAuthError={onAuthError} />

      <h2 className="ext-transmit-h2">Documents mis à disposition par le cabinet</h2>

      {documents.length === 0 ? (
        <div className="exf-empty">
          <p>Aucun document disponible dans ce dossier pour le moment.</p>
        </div>
      ) : (
        <div className="exf-list">
          {documents.map((doc) => (
            <div key={doc.id} className="exf-row">
              <span className="exf-row-icon">{fileIcon(doc.mimeType)}</span>
              <div className="exf-row-info">
                <span className="exf-row-name">{doc.name}</span>
                <span className={`exf-status ${statusClass(doc.status)}`}>
                  {statusLabel(doc.status)}
                </span>
              </div>
              <span className="exf-row-date">{formatDate(doc.createdAt)}</span>
              {canPreview(doc) && (
                <button
                  className="exf-download-btn"
                  onClick={() => handlePreview(doc)}
                  disabled={downloading === doc.id}
                >
                  Consulter
                </button>
              )}
              <button
                className="exf-download-btn"
                onClick={() => handleDownload(doc)}
                disabled={downloading === doc.id}
              >
                {downloading === doc.id ? '...' : 'Télécharger'}
              </button>
              {doc.status === 'PENDING_SIGNATURE' && (() => {
                const sig = doc.signatures?.find(
                  (s) => s.status === 'PENDING' && s.signerEmail === clientEmail && s.signatureUrl
                );
                return sig ? (
                  <button
                    className="exf-sign-btn"
                    onClick={() => window.open(sig.signatureUrl, '_blank')}
                  >
                    Signer
                  </button>
                ) : null;
              })()}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
