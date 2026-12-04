import { useState, useEffect, useCallback, useRef, useContext } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useToast } from '../../contexts/ToastContext';
import { AuthContext } from '../../contexts/AuthContext';
import ConfirmModal from '../../components/common/ConfirmModal';
import api from '../../services/api';
import {
  getFolderDocuments,
  getFolderSignatures,
  getFolderTimeline,
  uploadFolderDocument,
  toggleDocExtranet,
  patchFolderStatus,
  updateFolder,
  addDocCategory,
  generateFromTemplate,
  checkTemplateDuplicate,
} from '../../services/foldersApi';
import FolderPersons from '../../components/folders/FolderPersons';
import DocumentRequests from '../../components/folders/DocumentRequests';
import DocumentPreview from '../../components/documents/DocumentPreview';
import TemplateSelectModal from '../../components/templates/TemplateSelectModal';
import MissingFieldsModal from '../../components/templates/MissingFieldsModal';
import DuplicateAlert from '../../components/templates/DuplicateAlert';
import SignatureModal from '../../components/documents/SignatureModal';
import RegisteredMailModal from '../../components/documents/RegisteredMailModal';
import './FolderDetailPage.css';
import { toDatetimeLocalParis, formatAudienceParis } from '../../utils/audience';

// GO-LIVE-6 mineur — libellé lisible pour la valeur brute d'enum (« refere » → « Référé »).
const NATURE_LABELS = {
  refere: 'Référé', cession: 'Cession', bail: 'Bail', recouvrement: 'Recouvrement',
  divorce: 'Divorce', succession: 'Succession', licenciement: 'Licenciement',
  injonction: 'Injonction de payer', assignation: 'Assignation',
};
const natureLabel = (n) => NATURE_LABELS[n] || (n ? n.charAt(0).toUpperCase() + n.slice(1).replace(/[_-]/g, ' ') : n);

// GO-LIVE-6 M6 (post-contre-recette) — catégories PRÉDÉFINIES toujours proposées à l'upload,
// même pour un dossier sans catégorie (créé hors wizard). Le back crée à la volée si besoin.
const PREDEFINED_DOC_CATEGORIES = ['Actes de procédure', 'Conclusions', 'Correspondances', 'Pièces', 'Décisions'];

/* ── Constants ── */
const statusLabels = {
  OPEN: 'Ouvert', IN_PROGRESS: 'En cours', PENDING: 'En attente',
  CLOSED: 'Ferme', ARCHIVED: 'Archive',
};
const statusColors = {
  OPEN: 'fdp-badge-green', IN_PROGRESS: 'fdp-badge-blue',
  PENDING: 'fdp-badge-yellow', CLOSED: 'fdp-badge-gray',
  ARCHIVED: 'fdp-badge-purple',
};
const typeLabels = {
  LITIGATION: 'Contentieux', CONTRACT: 'Contrat', BUSINESS: 'Droit des affaires',
  FAMILY: 'Droit de la famille', REAL_ESTATE: 'Immobilier', LABOR: 'Droit du travail',
  INTELLECTUAL: 'Propriete intellectuelle', ADMINISTRATIVE: 'Administratif',
  CRIMINAL: 'Penal', OTHER: 'Autre',
};
const docStatusLabels = {
  DRAFT: 'Brouillon', PENDING_SIGNATURE: 'En attente', SIGNED: 'Signe',
  SENT: 'Envoye', ARCHIVED: 'Archive', FINAL: 'Final',
};
const docStatusColors = {
  DRAFT: 'fdp-badge-gray', PENDING_SIGNATURE: 'fdp-badge-yellow',
  SIGNED: 'fdp-badge-green', SENT: 'fdp-badge-blue',
  ARCHIVED: 'fdp-badge-purple', FINAL: 'fdp-badge-green',
};
const sigStatutLabels = {
  brouillon: 'Brouillon', envoye: 'Envoye', partiellement_signe: 'Partiellement signe',
  signe: 'Signe', expire: 'Expire', annule: 'Annule',
};
const sigStatutColors = {
  brouillon: 'fdp-badge-gray', envoye: 'fdp-badge-blue',
  partiellement_signe: 'fdp-badge-yellow', signe: 'fdp-badge-green',
  expire: 'fdp-badge-red', annule: 'fdp-badge-red',
};

const TABS = [
  { id: 'info', label: 'Informations', icon: 'info' },
  { id: 'persons', label: 'Personnes', icon: 'users' },
  { id: 'documents', label: 'Documents', icon: 'docs' },
  { id: 'signatures', label: 'Signatures', icon: 'sign' },
  { id: 'requests', label: 'Demandes', icon: 'inbox' }, // EXT-2 — pièces demandées au client
  { id: 'timeline', label: 'Historique', icon: 'clock' },
];

/* ── Helpers ── */
function formatSize(bytes) {
  const n = Number(bytes);
  if (n === 0) return '-';
  if (n < 1024) return n + ' o';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' Ko';
  return (n / 1048576).toFixed(2) + ' Mo';
}
function formatDate(d) {
  if (!d) return '-';
  return new Date(d).toLocaleDateString('fr-FR');
}
function formatDateTime(d) {
  if (!d) return '-';
  return new Date(d).toLocaleDateString('fr-FR', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}
function relativeTime(d) {
  if (!d) return '';
  const now = new Date();
  const date = new Date(d);
  const mins = Math.floor((now - date) / 60000);
  if (mins < 1) return "A l'instant";
  if (mins < 60) return `Il y a ${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Il y a ${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `Il y a ${days}j`;
  return formatDate(d);
}
function getDocIcon(mimeType) {
  if (!mimeType) return 'doc';
  if (mimeType.includes('pdf')) return 'pdf';
  if (mimeType.includes('word') || mimeType.includes('document')) return 'word';
  if (mimeType.includes('sheet') || mimeType.includes('excel')) return 'excel';
  if (mimeType.includes('image')) return 'image';
  return 'doc';
}
function getClientName(client) {
  if (!client) return '';
  if (client.companyName) return client.companyName;
  return `${client.firstName || ''} ${client.lastName || ''}`.trim();
}

/* ── Main Component ── */
export default function FolderDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { success, error: showError } = useToast();
  // GO-LIVE-6 M4 — le destructif (suppression) est réservé à l'ADMIN (cf. C5). On CACHE
  // le bouton pour un non-ADMIN (pas un bouton qui renverrait 403).
  const { user } = useContext(AuthContext);
  const isAdmin = user?.role === 'ADMIN';
  const [confirm, setConfirm] = useState(null); // { title, message, confirmLabel, danger, loading, onConfirm }

  const [folder, setFolder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('info');

  // Documents
  const [docData, setDocData] = useState({ categories: [], uncategorized: [] });
  const [docsLoading, setDocsLoading] = useState(false);
  const [expandedCats, setExpandedCats] = useState({});
  const [showUpload, setShowUpload] = useState(false);
  const [previewDoc, setPreviewDoc] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);

  // Signatures
  const [signatures, setSignatures] = useState([]);
  const [sigsLoading, setSigsLoading] = useState(false);

  // Timeline
  const [timeline, setTimeline] = useState([]);
  const [timelineLoading, setTimelineLoading] = useState(false);

  // Inline edit
  const [editField, setEditField] = useState(null);
  const [editValue, setEditValue] = useState('');

  // Status dropdown
  const [showStatusMenu, setShowStatusMenu] = useState(false);

  // New category
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');

  // Template generation flow
  const [showTemplateSelect, setShowTemplateSelect] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState(null);
  const [missingFields, setMissingFields] = useState(null);
  const [duplicateInfo, setDuplicateInfo] = useState(null);
  const [templateGenerating, setTemplateGenerating] = useState(false);

  // Edit metadata modal
  const [editMetaDoc, setEditMetaDoc] = useState(null);

  // Signature / Registered mail modals
  const [signatureDoc, setSignatureDoc] = useState(null);
  const [registeredMailDoc, setRegisteredMailDoc] = useState(null);
  const [registeredMailType, setRegisteredMailType] = useState('LRAR');

  /* ── Fetch folder ── */
  const fetchFolder = useCallback(async () => {
    try {
      setLoading(true);
      const { data } = await api.get(`/folders/${id}`);
      if (data.success) {
        setFolder(data.data);
      } else {
        navigate('/dossiers');
      }
    } catch {
      navigate('/dossiers');
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => { fetchFolder(); }, [fetchFolder]);

  /* ── Tab data loading ── */
  const fetchDocs = useCallback(async () => {
    setDocsLoading(true);
    try {
      const d = await getFolderDocuments(id);
      setDocData(d || { categories: [], uncategorized: [] });
      // expand categories with documents by default, collapse empty ones
      const exp = {};
      (d?.categories || []).forEach(c => { exp[c.id] = (c.documents?.length || 0) > 0; });
      exp['__uncategorized'] = true;
      setExpandedCats(exp);
    } catch { /* ignore */ }
    setDocsLoading(false);
  }, [id]);

  const fetchSigs = useCallback(async () => {
    setSigsLoading(true);
    try { setSignatures(await getFolderSignatures(id)); } catch { /* ignore */ }
    setSigsLoading(false);
  }, [id]);

  const fetchTimeline = useCallback(async () => {
    setTimelineLoading(true);
    try { setTimeline(await getFolderTimeline(id)); } catch { /* ignore */ }
    setTimelineLoading(false);
  }, [id]);

  useEffect(() => {
    if (activeTab === 'documents') fetchDocs();
    if (activeTab === 'signatures') fetchSigs();
    if (activeTab === 'timeline') fetchTimeline();
  }, [activeTab, fetchDocs, fetchSigs, fetchTimeline]);

  /* ── Actions ── */
  const handleStatusChange = async (newStatus) => {
    try {
      await patchFolderStatus(id, newStatus);
      setFolder(f => ({ ...f, status: newStatus }));
      success(`Statut mis a jour : ${statusLabels[newStatus]}`);
    } catch (e) {
      showError(e.response?.data?.message || 'Erreur');
    }
    setShowStatusMenu(false);
  };

  const handleInlineEdit = async (field) => {
    if (editValue === folder[field]) { setEditField(null); return; }
    // DOC-FIX-1 D1-bis — date d'audience : comparée/affichée en heure de Paris, valeur relue depuis le serveur.
    if (field === 'dateAudience' && editValue === toDatetimeLocalParis(folder.dateAudience)) { setEditField(null); return; }
    try {
      const saved = await updateFolder(id, { [field]: editValue });
      const value = field === 'dateAudience' ? (saved?.dateAudience ?? null) : editValue;
      setFolder(f => ({ ...f, [field]: value }));
      success('Modifié');
    } catch (e) {
      showError(e.response?.data?.message || e.response?.data?.error?.message || 'Erreur de mise à jour');
    }
    setEditField(null);
  };

  const handleToggleExtranet = async (docId, current) => {
    try {
      await toggleDocExtranet(docId, !current);
      fetchDocs();
    } catch {
      showError('Erreur');
    }
  };

  const handleDuplicate = async (doc) => {
    try {
      await api.post(`/documents/${doc.id}/duplicate`);
      success('Document duplique avec succes');
      fetchDocs();
    } catch (e) {
      showError(e.response?.data?.message || 'Erreur lors de la duplication');
    }
  };

  const handleDownload = async (docId) => {
    try {
      const response = await api.get(`/documents/${docId}/download`, { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      // EXT-1 (B) — nom d'origine exact : filename* (RFC 5987, UTF-8) en priorité, sinon le repli ASCII.
      const disposition = response.headers['content-disposition'] || '';
      const star = disposition.match(/filename\*=UTF-8''([^;]+)/i);
      const plain = disposition.match(/filename="([^"]*)"/i);
      let filename = 'document';
      try { filename = star ? decodeURIComponent(star[1]) : (plain ? plain[1] : 'document'); } catch { filename = plain ? plain[1] : 'document'; }
      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      showError('Erreur de telechargement');
    }
    setContextMenu(null);
  };

  // GO-LIVE-6 M4 — suppression de document (ADMIN). Confirmation applicative.
  const handleDeleteDocument = (doc) => {
    setConfirm({
      title: 'Supprimer le document',
      message: `« ${doc.name} » sera déplacé dans la corbeille.\nCette action reste réversible depuis la corbeille.`,
      confirmLabel: 'Supprimer',
      danger: true,
      onConfirm: async () => {
        setConfirm((c) => ({ ...c, loading: true }));
        try {
          await api.delete(`/documents/${doc.id}`);
          success('Document supprimé');
          setConfirm(null);
          fetchDocs();
        } catch (e) {
          showError(e.response?.data?.error?.message || 'Suppression impossible');
          setConfirm(null);
        }
      },
    });
  };

  // GO-LIVE-6 M4 — suppression de dossier (ADMIN). C2 : bloqué s'il a des documents,
  // sauf force=true → on explique et on propose la cascade explicitement.
  const doDeleteFolder = async (force) => {
    setConfirm((c) => ({ ...c, loading: true }));
    try {
      await api.delete(`/folders/${id}${force ? '?force=true' : ''}`);
      success('Dossier supprimé');
      setConfirm(null);
      navigate('/dossiers');
    } catch (e) {
      const msg = e.response?.data?.error?.message || '';
      const code = e.response?.data?.error?.code;
      // C2 : le dossier a des documents → proposer la cascade explicite (détecté par CODE, pas par texte)
      if (e.response?.status === 400 && (code === 'FOLDER_NOT_EMPTY' || /document/i.test(msg))) {
        setConfirm({
          title: 'Ce dossier contient des documents',
          message: `${msg}\n\nSupprimer le dossier ET tous ses documents ? Cette action est irréversible pour le dossier.`,
          confirmLabel: 'Tout supprimer',
          danger: true,
          onConfirm: () => doDeleteFolder(true),
        });
      } else {
        showError(msg || 'Suppression impossible');
        setConfirm(null);
      }
    }
  };
  const handleDeleteFolder = () => {
    setConfirm({
      title: 'Supprimer le dossier',
      message: `Le dossier « ${folder?.title || ''} » sera supprimé.`,
      confirmLabel: 'Supprimer',
      danger: true,
      onConfirm: () => doDeleteFolder(false),
    });
  };

  const handleAddCategory = async () => {
    if (!newCatName.trim()) return;
    try {
      await addDocCategory(id, newCatName.trim());
      setNewCatName('');
      setShowNewCat(false);
      fetchDocs();
      success('Catégorie ajoutée');
    } catch (e) {
      showError(e.response?.data?.message || 'Erreur');
    }
  };

  /* ── Template generation flow ── */
  const handleTemplateSelect = async (template) => {
    setShowTemplateSelect(false);
    setSelectedTemplate(template);

    // 1. Check duplicate
    try {
      const dup = await checkTemplateDuplicate(id, template.id);
      if (dup.exists) {
        setDuplicateInfo(dup.existingDocument);
        return;
      }
    } catch { /* ignore */ }

    // 2. Try generate → may return missing_fields
    await startGeneration(template);
  };

  const handleDuplicateContinue = async () => {
    setDuplicateInfo(null);
    if (selectedTemplate) {
      await startGeneration(selectedTemplate);
    }
  };

  // DOC-FIX-2 B — un refus serveur s'affiche avec son TEXTE EXACT (toast long + dans le formulaire s'il est ouvert).
  const refusMessage = (e) => e.response?.data?.error?.message || 'Erreur de generation';

  const startGeneration = async (template, additionalData = null) => {
    setTemplateGenerating(true);
    try {
      const result = await generateFromTemplate(template.id, id, { additionalData });
      if (result.status === 'missing_fields') {
        setMissingFields({ fields: result.fields, templateName: result.templateName, seq: Date.now() });
      } else if (result.status === 'created') {
        success(`Document "${result.document.name}" genere avec succes`);
        setMissingFields(null);
        setSelectedTemplate(null);
        fetchDocs();
      }
    } catch (e) {
      showError(refusMessage(e), 15000);
    }
    setTemplateGenerating(false);
  };

  const handleMissingFieldsSubmit = async (additionalData) => {
    if (!selectedTemplate) return;
    setTemplateGenerating(true);
    try {
      const result = await generateFromTemplate(selectedTemplate.id, id, { additionalData });
      if (result.status === 'created') {
        success(`Document "${result.document.name}" genere avec succes`);
        setMissingFields(null);
        setSelectedTemplate(null);
        fetchDocs();
      } else if (result.status === 'missing_fields') {
        // GO-LIVE-6 C0 — refus jamais silencieux : on nomme EXPLICITEMENT les champs
        // obligatoires manquants, puis on ré-ouvre le formulaire pour les compléter.
        const manquants = (result.fields || [])
          .filter((f) => f.required)
          .map((f) => f.label || f.key);
        showError(
          `Impossible de générer : champ(s) obligatoire(s) manquant(s) — ${manquants.join(', ')}.`
        );
        setMissingFields({ fields: result.fields, templateName: result.templateName, seq: Date.now() });
      }
    } catch (e) {
      const msg = refusMessage(e);
      showError(msg, 15000);
      setMissingFields((prev) => (prev ? { ...prev, error: msg } : prev));
    }
    setTemplateGenerating(false);
  };


  // Count total docs
  const totalDocs = (docData.categories || []).reduce((s, c) => s + (c.documents?.length || 0), 0) + (docData.uncategorized?.length || 0);

  /* ── Render ── */
  if (loading) {
    return (
      <div className="fdp-loading">
        <div className="fdp-spinner" />
      </div>
    );
  }

  if (!folder) {
    return (
      <div className="fdp-not-found">
        <h2>Dossier non trouve</h2>
        <Link to="/dossiers" className="fdp-link">Retour aux dossiers</Link>
      </div>
    );
  }

  return (
    <div className="fdp-container">
      {/* Breadcrumb */}
      <nav className="fdp-breadcrumb">
        <Link to="/dossiers">Dossiers</Link>
        <span className="fdp-breadcrumb-sep">/</span>
        <span>{folder.reference}</span>
      </nav>

      {/* Header */}
      <div className="fdp-header">
        <div className="fdp-header-left">
          <div className="fdp-header-icon" style={{ backgroundColor: folder.color || '#3B82F6' }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/>
            </svg>
          </div>
          <div className="fdp-header-info">
            <h1 className="fdp-title">{folder.title}</h1>
            <div className="fdp-meta">
              <span className="fdp-ref">Ref: {folder.reference}</span>
              <div className="fdp-status-wrap" style={{ position: 'relative' }}>
                <button
                  className={`fdp-badge ${statusColors[folder.status]}`}
                  onClick={() => setShowStatusMenu(!showStatusMenu)}
                  title="Changer le statut"
                >
                  {statusLabels[folder.status] || folder.status}
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginLeft: 4 }}>
                    <path d="M6 9l6 6 6-6"/>
                  </svg>
                </button>
                {showStatusMenu && (
                  <div className="fdp-dropdown">
                    {Object.entries(statusLabels).map(([key, label]) => (
                      <button
                        key={key}
                        className={`fdp-dropdown-item ${folder.status === key ? 'active' : ''}`}
                        onClick={() => handleStatusChange(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <span className="fdp-type-badge">{typeLabels[folder.type] || folder.type}</span>
              {folder.client && (
                <Link to={`/clients/${folder.client.id}`} className="fdp-client-link">
                  {getClientName(folder.client)}
                </Link>
              )}
            </div>
          </div>
        </div>
        <div className="fdp-header-actions">
          <button onClick={() => navigate('/dossiers')} className="fdp-btn fdp-btn-secondary">
            Retour
          </button>
          {/* GO-LIVE-6 M4 — suppression du dossier, visible pour l'ADMIN uniquement */}
          {isAdmin && (
            <button onClick={handleDeleteFolder} className="fdp-btn fdp-btn-secondary" style={{ color: '#dc2626', borderColor: '#fecaca' }}>
              Supprimer le dossier
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="fdp-tabs-container">
        <nav className="fdp-tabs">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`fdp-tab ${activeTab === tab.id ? 'active' : ''}`}
            >
              <TabIcon name={tab.icon} />
              <span>{tab.label}</span>
              {tab.id === 'documents' && totalDocs > 0 && (
                <span className="fdp-tab-count">{totalDocs}</span>
              )}
              {tab.id === 'persons' && folder.persons?.length > 0 && (
                <span className="fdp-tab-count">{folder.persons.length}</span>
              )}
              {tab.id === 'signatures' && signatures.length > 0 && (
                <span className="fdp-tab-count">{signatures.length}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="fdp-tab-content">
          {/* ─── INFO TAB ─── */}
          {activeTab === 'info' && (
            <InfoTab
              folder={folder}
              editField={editField}
              editValue={editValue}
              setEditField={setEditField}
              setEditValue={setEditValue}
              handleInlineEdit={handleInlineEdit}
            />
          )}

          {/* ─── PERSONS TAB ─── */}
          {activeTab === 'persons' && (
            <FolderPersons folderId={id} />
          )}

          {/* ─── DOCUMENTS TAB ─── */}
          {activeTab === 'documents' && (
            <DocumentsTab
              docData={docData}
              loading={docsLoading}
              expandedCats={expandedCats}
              setExpandedCats={setExpandedCats}
              onToggleExtranet={handleToggleExtranet}
              onDownload={handleDownload}
              onPreview={(doc) => setPreviewDoc(doc)}
              onUpload={() => setShowUpload(true)}
              onCreateFromTemplate={() => setShowTemplateSelect(true)}
              onSendForSignature={(doc) => setSignatureDoc(doc)}
              onSendRegistered={(doc, type) => { setRegisteredMailDoc(doc); setRegisteredMailType(type || 'LRAR'); }}
              onDuplicate={handleDuplicate}
              onEditMeta={(doc) => setEditMetaDoc(doc)}
              onDelete={handleDeleteDocument}
              isAdmin={isAdmin}
              contextMenu={contextMenu}
              setContextMenu={setContextMenu}
              showNewCat={showNewCat}
              setShowNewCat={setShowNewCat}
              newCatName={newCatName}
              setNewCatName={setNewCatName}
              onAddCategory={handleAddCategory}
            />
          )}

          {/* ─── SIGNATURES TAB ─── */}
          {activeTab === 'signatures' && (
            <SignaturesTab signatures={signatures} loading={sigsLoading} onRefreshSigs={fetchSigs} />
          )}

          {/* ─── DEMANDES DE DOCUMENTS (EXT-2) ─── */}
          {activeTab === 'requests' && (
            <DocumentRequests folderId={id} />
          )}

          {/* ─── TIMELINE TAB ─── */}
          {activeTab === 'timeline' && (
            <TimelineTab events={timeline} loading={timelineLoading} onRefresh={fetchTimeline} />
          )}
        </div>
      </div>

      {/* Upload Modal */}
      {showUpload && (
        <UploadModal
          folderId={id}
          categories={docData.categories || []}
          onClose={() => setShowUpload(false)}
          onSuccess={() => { setShowUpload(false); fetchDocs(); success('Document televerse'); }}
          onError={(msg) => showError(msg)}
        />
      )}

      {/* Edit Metadata Modal */}
      {editMetaDoc && (
        <EditMetadataModal
          doc={editMetaDoc}
          onClose={() => setEditMetaDoc(null)}
          onSave={async (data) => {
            try {
              await api.put(`/documents/${editMetaDoc.id}`, data);
              success('Document modifie');
              setEditMetaDoc(null);
              fetchDocs();
            } catch (e) {
              showError(e.response?.data?.message || 'Erreur de mise a jour');
            }
          }}
        />
      )}

      {/* Preview Modal */}
      {previewDoc && (
        <DocumentPreview document={previewDoc} onClose={() => setPreviewDoc(null)} />
      )}

      {/* Template Select Modal */}
      {showTemplateSelect && (
        <TemplateSelectModal
          onSelect={handleTemplateSelect}
          onClose={() => setShowTemplateSelect(false)}
          folderType={folder.type}
        />
      )}

      {/* Missing Fields Modal */}
      {missingFields && (
        <MissingFieldsModal
          key={missingFields.seq}
          serverError={missingFields.error}
          fields={missingFields.fields}
          templateName={missingFields.templateName}
          onSubmit={handleMissingFieldsSubmit}
          onClose={() => { setMissingFields(null); setSelectedTemplate(null); }}
          loading={templateGenerating}
        />
      )}

      {/* Duplicate Alert */}
      {duplicateInfo && (
        <DuplicateAlert
          existingDocument={duplicateInfo}
          onContinue={handleDuplicateContinue}
          onCancel={() => { setDuplicateInfo(null); setSelectedTemplate(null); }}
        />
      )}

      {/* Signature Modal */}
      {signatureDoc && (
        <SignatureModal
          document={signatureDoc}
          folderPersons={folder.persons || []}
          onClose={() => setSignatureDoc(null)}
          onSuccess={() => {
            setSignatureDoc(null);
            success('Document envoye a la signature');
            fetchDocs();
            if (activeTab === 'signatures') fetchSigs();
          }}
          onError={(msg) => showError(msg)}
        />
      )}

      {/* Registered Mail Modal */}
      {registeredMailDoc && (
        <RegisteredMailModal
          document={registeredMailDoc}
          folderPersons={folder.persons || []}
          type={registeredMailType}
          onClose={() => setRegisteredMailDoc(null)}
          onSuccess={() => {
            setRegisteredMailDoc(null);
            success('Courrier recommande envoye');
            fetchDocs();
          }}
          onError={(msg) => showError(msg)}
        />
      )}

      {/* GO-LIVE-6 M4 — confirmation de suppression (document / dossier) */}
      <ConfirmModal
        open={!!confirm}
        title={confirm?.title}
        message={confirm?.message}
        confirmLabel={confirm?.confirmLabel}
        danger={confirm?.danger}
        loading={confirm?.loading}
        onConfirm={confirm?.onConfirm}
        onCancel={() => setConfirm(null)}
      />

      {/* Click away for context menu / status menu */}
      {(contextMenu || showStatusMenu) && (
        <div className="fdp-overlay" onClick={() => { setContextMenu(null); setShowStatusMenu(false); }} />
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════
   Tab Icon
   ══════════════════════════════════════════════════════ */
function TabIcon({ name }) {
  const icons = {
    info: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>,
    users: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>,
    docs: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>,
    sign: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>,
    inbox: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.45-6.89A2 2 0 0016.76 4H7.24a2 2 0 00-1.79 1.11z"/></svg>,
    clock: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>,
  };
  return <span className="fdp-tab-icon">{icons[name] || null}</span>;
}

/* ══════════════════════════════════════════════════════
   INFO TAB
   ══════════════════════════════════════════════════════ */
function InfoTab({ folder, editField, editValue, setEditField, setEditValue, handleInlineEdit }) {
  const startEdit = (field, val) => {
    setEditField(field);
    setEditValue(field === 'dateAudience' ? toDatetimeLocalParis(val) : (val || ''));
  };

  const renderField = (label, field, value, display) => (
    <div className="fdp-info-field">
      <span className="fdp-info-label">{label}</span>
      {editField === field ? (
        <div className="fdp-inline-edit">
          {field === 'description' ? (
            <textarea
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={() => handleInlineEdit(field)}
              onKeyDown={(e) => { if (e.key === 'Escape') setEditField(null); }}
              autoFocus
              rows={3}
              className="fdp-inline-input"
            />
          ) : (
            <input
              type={field === 'dateAudience' ? 'datetime-local' : field.includes('date') || field.includes('Date') ? 'date' : 'text'}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={() => handleInlineEdit(field)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleInlineEdit(field);
                if (e.key === 'Escape') setEditField(null);
              }}
              autoFocus
              className="fdp-inline-input"
            />
          )}
        </div>
      ) : (
        <span
          className="fdp-info-value fdp-editable"
          onClick={() => startEdit(field, value)}
          title="Cliquer pour modifier"
        >
          {(display !== undefined ? display : value) || <span className="fdp-placeholder">Cliquer pour ajouter</span>}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="fdp-edit-icon">
            <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </span>
      )}
    </div>
  );

  return (
    <div className="fdp-info-grid">
      <div className="fdp-info-section">
        <h3 className="fdp-section-title">Informations du dossier</h3>
        <div className="fdp-info-fields">
          <div className="fdp-info-field">
            <span className="fdp-info-label">Reference</span>
            <span className="fdp-info-value">{folder.reference}</span>
          </div>
          <div className="fdp-info-field">
            <span className="fdp-info-label">Type</span>
            <span className="fdp-info-value">{typeLabels[folder.type] || folder.type}</span>
          </div>
          {renderField('Titre', 'title', folder.title)}
          {renderField('Description', 'description', folder.description)}
          <div className="fdp-info-field">
            <span className="fdp-info-label">Ouverture</span>
            <span className="fdp-info-value">{formatDate(folder.openedAt || folder.createdAt)}</span>
          </div>
          {folder.dateEcheance && (
            <div className="fdp-info-field">
              <span className="fdp-info-label">Echeance</span>
              <span className="fdp-info-value">{formatDate(folder.dateEcheance)}</span>
            </div>
          )}
          {folder.closedAt && (
            <div className="fdp-info-field">
              <span className="fdp-info-label">Fermeture</span>
              <span className="fdp-info-value">{formatDate(folder.closedAt)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Judicial fields */}
      {folder.type === 'LITIGATION' && (
        <div className="fdp-info-section">
          <h3 className="fdp-section-title">Informations judiciaires</h3>
          <div className="fdp-info-fields">
            {renderField('Juridiction', 'juridiction', folder.juridiction)}
            {renderField('N. RG', 'numeroRG', folder.numeroRG)}
            {renderField('Chambre', 'chambre', folder.chambre)}
            {/* DOC-FIX-1 D1-bis — date ET heure d'audience modifiables (heure de Paris), tracées en chronologie */}
            {renderField("Date et heure d'audience", 'dateAudience', folder.dateAudience, formatAudienceParis(folder.dateAudience))}
          </div>
        </div>
      )}

      {/* GO-LIVE-6 (post-contre-recette) — nature affichée pour TOUS les types (via natureLabel),
          pas seulement CONTRACT : un référé (LITIGATION) montre « Référé » sur sa page détail. */}
      {folder.nature && (
        <div className="fdp-info-section">
          <h3 className="fdp-section-title">Informations juridiques</h3>
          <div className="fdp-info-fields">
            <div className="fdp-info-field">
              <span className="fdp-info-label">Nature</span>
              <span className="fdp-info-value">{natureLabel(folder.nature)}</span>
            </div>
          </div>
        </div>
      )}

      {/* Client */}
      <div className="fdp-info-section">
        <h3 className="fdp-section-title">Client</h3>
        {folder.client ? (
          <div className="fdp-info-fields">
            <div className="fdp-info-field">
              <span className="fdp-info-label">Nom</span>
              <Link to={`/clients/${folder.client.id}`} className="fdp-info-value fdp-link">
                {getClientName(folder.client)}
              </Link>
            </div>
            {folder.client.email && (
              <div className="fdp-info-field">
                <span className="fdp-info-label">Email</span>
                <span className="fdp-info-value">{folder.client.email}</span>
              </div>
            )}
            {folder.client.phone && (
              <div className="fdp-info-field">
                <span className="fdp-info-label">Telephone</span>
                <span className="fdp-info-value">{folder.client.phone}</span>
              </div>
            )}
            {folder.client.type && (
              <div className="fdp-info-field">
                <span className="fdp-info-label">Type</span>
                <span className="fdp-info-value">{folder.client.type === 'INDIVIDUAL' ? 'Personne physique' : 'Personne morale'}</span>
              </div>
            )}
          </div>
        ) : (
          <p className="fdp-empty-text">Aucun client associe</p>
        )}
      </div>

      {/* Created by */}
      {folder.createdBy && (
        <div className="fdp-info-section">
          <h3 className="fdp-section-title">Creation</h3>
          <div className="fdp-info-fields">
            <div className="fdp-info-field">
              <span className="fdp-info-label">Cree par</span>
              <span className="fdp-info-value">{folder.createdBy.firstName} {folder.createdBy.lastName}</span>
            </div>
            <div className="fdp-info-field">
              <span className="fdp-info-label">Date</span>
              <span className="fdp-info-value">{formatDateTime(folder.createdAt)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════
   DOCUMENTS TAB
   ══════════════════════════════════════════════════════ */
function DocumentsTab({
  docData, loading, expandedCats, setExpandedCats,
  onToggleExtranet, onDownload, onPreview, onUpload, onCreateFromTemplate,
  onSendForSignature, onSendRegistered, onDuplicate, onEditMeta, onDelete, isAdmin,
  contextMenu, setContextMenu,
  showNewCat, setShowNewCat, newCatName, setNewCatName, onAddCategory,
}) {
  const toggleCat = (catId) => {
    setExpandedCats(prev => ({ ...prev, [catId]: !prev[catId] }));
  };

  if (loading) {
    return <div className="fdp-tab-loading"><div className="fdp-spinner" /></div>;
  }

  const allCategories = docData.categories || [];
  const uncategorized = docData.uncategorized || [];
  const hasDocs = allCategories.some(c => c.documents?.length > 0) || uncategorized.length > 0;

  return (
    <div className="fdp-docs">
      {/* Toolbar */}
      <div className="fdp-docs-toolbar">
        <h3 className="fdp-section-title-inline">Documents du dossier</h3>
        <div className="fdp-docs-actions">
          <button onClick={() => setShowNewCat(true)} className="fdp-btn fdp-btn-ghost">
            + Catégorie
          </button>
          <button onClick={onCreateFromTemplate} className="fdp-btn fdp-btn-secondary">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/>
            </svg>
            Depuis un template
          </button>
          <button onClick={onUpload} className="fdp-btn fdp-btn-primary">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            Importer
          </button>
        </div>
      </div>

      {/* New category inline form */}
      {showNewCat && (
        <div className="fdp-new-cat">
          <input
            type="text"
            value={newCatName}
            onChange={(e) => setNewCatName(e.target.value)}
            placeholder="Nom de la categorie..."
            className="fdp-input"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') onAddCategory();
              if (e.key === 'Escape') { setShowNewCat(false); setNewCatName(''); }
            }}
          />
          <button onClick={onAddCategory} className="fdp-btn fdp-btn-primary fdp-btn-sm">Ajouter</button>
          <button onClick={() => { setShowNewCat(false); setNewCatName(''); }} className="fdp-btn fdp-btn-ghost fdp-btn-sm">Annuler</button>
        </div>
      )}

      {!hasDocs && allCategories.length === 0 ? (
        <div className="fdp-empty-state">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/>
          </svg>
          <h4>Aucun document</h4>
          <p>Téléversez votre premier document ou créez-en un depuis un template</p>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
            <button onClick={onCreateFromTemplate} className="fdp-btn fdp-btn-secondary">
              Créer depuis un template
            </button>
            <button onClick={onUpload} className="fdp-btn fdp-btn-primary">Importer un document</button>
          </div>
        </div>
      ) : (
        <div className="fdp-doc-tree fdp-tree">
          {/* Catégories */}
          {allCategories.map((cat, catIdx) => {
            const isLast = catIdx === allCategories.length - 1 && uncategorized.length === 0;
            const isExpanded = expandedCats[cat.id];
            const docCount = cat.documents?.length || 0;
            return (
              <div key={cat.id} className={`fdp-doc-category fdp-tree-node ${isLast ? 'fdp-tree-node--last' : ''}`}>
                <div className="fdp-cat-header-wrap">
                  <span className="fdp-tree-connector">
                    <span className="fdp-tree-line-h" />
                  </span>
                  <button className="fdp-cat-header" onClick={() => toggleCat(cat.id)}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                      className={`fdp-chevron ${isExpanded ? 'fdp-chevron--open' : ''}`}>
                      <polyline points="9 18 15 12 9 6"/>
                    </svg>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="#F59E0B" stroke="#F59E0B" strokeWidth="1">
                      <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/>
                    </svg>
                    <span className="fdp-cat-name">{cat.name}</span>
                    <span className="fdp-cat-count">{docCount}</span>
                  </button>
                  <button onClick={onUpload} className="fdp-cat-add-btn" title="Ajouter un document">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                  </button>
                </div>
                {isExpanded && (
                  <div className="fdp-doc-list fdp-tree-children">
                    {docCount > 0 ? (
                      cat.documents.map((doc, docIdx) => (
                        <div key={doc.id} className={`fdp-tree-node ${docIdx === docCount - 1 ? 'fdp-tree-node--last' : ''}`}>
                          <span className="fdp-tree-connector"><span className="fdp-tree-line-h" /></span>
                          <DocumentRow
                            doc={doc}
                            onPreview={onPreview}
                            onDownload={onDownload}
                            onToggleExtranet={onToggleExtranet}
                            onSendForSignature={onSendForSignature}
                            onSendRegistered={onSendRegistered}
                            onDuplicate={onDuplicate}
                            onEditMeta={onEditMeta}
                            onDelete={onDelete}
                            isAdmin={isAdmin}
                            contextMenu={contextMenu}
                            setContextMenu={setContextMenu}
                          />
                        </div>
                      ))
                    ) : (
                      <div className="fdp-tree-node fdp-tree-node--last">
                        <span className="fdp-tree-connector"><span className="fdp-tree-line-h" /></span>
                        <div className="fdp-empty-cat-drop" onClick={onUpload}>
                          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="1.5">
                            <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
                          </svg>
                          <span>Glissez des fichiers ici ou cliquez pour uploader</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* Uncategorized */}
          {uncategorized.length > 0 && (
            <div className="fdp-doc-category fdp-tree-node fdp-tree-node--last">
              <div className="fdp-cat-header-wrap">
                <span className="fdp-tree-connector"><span className="fdp-tree-line-h" /></span>
                <button className="fdp-cat-header" onClick={() => toggleCat('__uncategorized')}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                    className={`fdp-chevron ${expandedCats['__uncategorized'] ? 'fdp-chevron--open' : ''}`}>
                    <polyline points="9 18 15 12 9 6"/>
                  </svg>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="#9CA3AF" stroke="#9CA3AF" strokeWidth="1">
                    <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/>
                  </svg>
                  <span className="fdp-cat-name">Non classé</span>
                  <span className="fdp-cat-count">{uncategorized.length}</span>
                </button>
              </div>
              {expandedCats['__uncategorized'] && (
                <div className="fdp-doc-list fdp-tree-children">
                  {uncategorized.map((doc, docIdx) => (
                    <div key={doc.id} className={`fdp-tree-node ${docIdx === uncategorized.length - 1 ? 'fdp-tree-node--last' : ''}`}>
                      <span className="fdp-tree-connector"><span className="fdp-tree-line-h" /></span>
                      <DocumentRow
                        doc={doc}
                        onPreview={onPreview}
                        onDownload={onDownload}
                        onToggleExtranet={onToggleExtranet}
                        onSendForSignature={onSendForSignature}
                        onSendRegistered={onSendRegistered}
                        onDuplicate={onDuplicate}
                        onEditMeta={onEditMeta}
                        onDelete={onDelete}
                        isAdmin={isAdmin}
                        contextMenu={contextMenu}
                        setContextMenu={setContextMenu}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Document Row ── */
function DocumentRow({ doc, onPreview, onDownload, onToggleExtranet, onSendForSignature, onSendRegistered, onDuplicate, onEditMeta, onDelete, isAdmin, contextMenu, setContextMenu }) {
  const iconType = getDocIcon(doc.mimeType);
  const iconColors = {
    pdf: '#EF4444', word: '#2563EB', excel: '#16A34A', image: '#8B5CF6', doc: '#6B7280',
  };
  const [showMenu, setShowMenu] = useState(false);

  return (
    <div className="fdp-doc-row">
      <div className="fdp-doc-icon" style={{ color: iconColors[iconType] }}>
        <DocTypeIcon type={iconType} />
      </div>
      <div className="fdp-doc-info">
        <span className="fdp-doc-name">{doc.name}</span>
        <span className="fdp-doc-meta">
          {formatSize(doc.size)} · {relativeTime(doc.createdAt)}
          {doc.uploadedByClientAccessId
            ? ' · déposé par le client'
            : doc.createdBy && ` · ${doc.createdBy.firstName || ''} ${doc.createdBy.lastName || ''}`}
        </span>
      </div>
      <div className="fdp-doc-badges">
        <span className={`fdp-badge fdp-badge-sm ${docStatusColors[doc.status] || 'fdp-badge-gray'} ${doc.status === 'PENDING_SIGNATURE' ? 'fdp-badge-pulse' : ''}`}>
          {docStatusLabels[doc.status] || doc.status}
        </span>
        {doc.uploadedByClientAccessId && (
          <span className="fdp-badge fdp-badge-sm fdp-badge-blue" title="Pièce transmise par le client depuis son espace">
            Client
          </span>
        )}
        {doc.visibleExtranet && (
          <span className="fdp-badge fdp-badge-sm fdp-badge-teal" title="Visible sur l'extranet">
            Extranet
          </span>
        )}
      </div>
      <div className="fdp-doc-actions">
        <button onClick={() => onPreview(doc)} className="fdp-icon-btn" title="Prévisualiser">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
        <button onClick={() => onDownload(doc.id)} className="fdp-icon-btn" title="Télécharger">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        </button>
        <button
          onClick={() => onToggleExtranet(doc.id, doc.visibleExtranet)}
          className={`fdp-icon-btn ${doc.visibleExtranet ? 'fdp-icon-btn-active' : ''}`}
          title={doc.visibleExtranet ? 'Masquer de l\'extranet' : 'Rendre visible sur l\'extranet'}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>
        </button>

        {/* Context menu (three dots) */}
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => setShowMenu(!showMenu)}
            className="fdp-icon-btn"
            title="Plus d'actions"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>
          </button>
          {showMenu && (
            <>
              <div className="fdp-ctx-menu">
                <button className="fdp-ctx-item" onClick={() => { setShowMenu(false); onDuplicate(doc); }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                  Dupliquer
                </button>
                <button className="fdp-ctx-item" onClick={() => { setShowMenu(false); onEditMeta(doc); }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                  Modifier
                </button>
                <button className="fdp-ctx-item" onClick={() => { setShowMenu(false); onSendForSignature(doc); }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
                  Envoyer a la signature
                </button>
                <button className="fdp-ctx-item" onClick={() => { setShowMenu(false); onSendRegistered(doc, 'LRAR'); }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
                  Envoyer en LRAR
                </button>
                <button className="fdp-ctx-item" onClick={() => { setShowMenu(false); onSendRegistered(doc, 'LR'); }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
                  Envoyer en LR simple
                </button>
                {/* GO-LIVE-6 M4 — suppression visible pour l'ADMIN uniquement */}
                {isAdmin && (
                  <button className="fdp-ctx-item" style={{ color: '#dc2626' }} onClick={() => { setShowMenu(false); onDelete(doc); }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                    Supprimer
                  </button>
                )}
              </div>
              <div className="fdp-ctx-backdrop" onClick={() => setShowMenu(false)} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function DocTypeIcon({ type }) {
  if (type === 'pdf') return <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6z"/></svg>;
  if (type === 'word') return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>;
  if (type === 'excel') return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/><line x1="10" y1="9" x2="10" y2="21"/></svg>;
  if (type === 'image') return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>;
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>;
}

/* ══════════════════════════════════════════════════════
   SIGNATURES TAB
   ══════════════════════════════════════════════════════ */
function SignaturesTab({ signatures, loading, onRefreshSigs }) {
  if (loading) return <div className="fdp-tab-loading"><div className="fdp-spinner" /></div>;

  if (!signatures || signatures.length === 0) {
    return (
      <div className="fdp-empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="1.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
        <h4>Aucune demande de signature</h4>
        <p>Les signatures demandees sur les documents de ce dossier apparaitront ici</p>
      </div>
    );
  }

  const handleResend = async (sigId) => {
    try {
      await api.post(`/signatures/${sigId}/resend`);
      if (onRefreshSigs) onRefreshSigs();
    } catch { /* ignore */ }
  };

  const handleCancel = async (sigId) => {
    try {
      await api.delete(`/signatures/${sigId}`);
      if (onRefreshSigs) onRefreshSigs();
    } catch { /* ignore */ }
  };

  return (
    <div className="fdp-sigs">
      <h3 className="fdp-section-title-inline">Demandes de signature</h3>
      <div className="fdp-sig-list">
        {signatures.map(sig => (
          <div key={sig.id} className="fdp-sig-card">
            <div className="fdp-sig-header">
              <div className="fdp-sig-doc">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                <span>{sig.document?.name || 'Document'}</span>
              </div>
              <div className="fdp-sig-header-right">
                <span className={`fdp-badge fdp-badge-sm ${sigStatutColors[sig.statut] || 'fdp-badge-gray'}`}>
                  {sigStatutLabels[sig.statut] || sig.statut}
                </span>
                <div className="fdp-sig-actions">
                  {(sig.statut === 'envoye' || sig.statut === 'partiellement_signe') && (
                    <button onClick={() => handleResend(sig.id)} className="fdp-icon-btn" title="Relancer">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
                    </button>
                  )}
                  {(sig.statut === 'envoye' || sig.statut === 'partiellement_signe') && (
                    <button onClick={() => handleCancel(sig.id)} className="fdp-icon-btn fdp-icon-btn-danger" title="Annuler">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className="fdp-sig-details">
              <div className="fdp-sig-field">
                <span className="fdp-sig-label">Ordre</span>
                <span>{sig.ordreSignature === 'sequentiel' ? 'Sequentiel' : 'Parallele'}</span>
              </div>
              {sig.dateExpiration && (
                <div className="fdp-sig-field">
                  <span className="fdp-sig-label">Expiration</span>
                  <span>{formatDate(sig.dateExpiration)}</span>
                </div>
              )}
              <div className="fdp-sig-field">
                <span className="fdp-sig-label">Creee le</span>
                <span>{formatDateTime(sig.createdAt)}</span>
              </div>
              {sig.sentAt && (
                <div className="fdp-sig-field">
                  <span className="fdp-sig-label">Envoyee le</span>
                  <span>{formatDateTime(sig.sentAt)}</span>
                </div>
              )}
              {sig.completedAt && (
                <div className="fdp-sig-field">
                  <span className="fdp-sig-label">Completee le</span>
                  <span>{formatDateTime(sig.completedAt)}</span>
                </div>
              )}
            </div>
            {/* Signataires */}
            {sig.signataires && Array.isArray(sig.signataires) && sig.signataires.length > 0 && (
              <div className="fdp-sig-signataires">
                <span className="fdp-sig-label">Signataires :</span>
                <div className="fdp-sig-avatars">
                  {sig.signataires.map((s, i) => (
                    <div key={i} className="fdp-sig-avatar" title={`${s.nom || s.email} — ${s.status || 'en attente'}`}>
                      <span className="fdp-sig-avatar-letter">{(s.nom || s.email || '?')[0].toUpperCase()}</span>
                      {s.status === 'signed' || s.status === 'signe' ? (
                        <span className="fdp-sig-check">&#10003;</span>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════
   TIMELINE TAB
   ══════════════════════════════════════════════════════ */
function TimelineTab({ events, loading, onRefresh }) {
  const [typeFilter, setTypeFilter] = useState('');

  const typeColors = {
    dossier_cree: '#10B981', dossier_modifie: '#059669', dossier_statut: '#F59E0B',
    dossier_cloture: '#6B7280', dossier_archive: '#6B7280', dossier_reouvert: '#10B981',
    document_cree: '#3B82F6', document_modifie: '#6366F1', document_supprime: '#EF4444',
    document_signe: '#10B981', document_genere: '#8B5CF6',
    personne_ajoutée: '#8B5CF6', personne_supprimee: '#EF4444',
    echeance_creee: '#F59E0B', echeance_terminee: '#10B981',
    email_envoye: '#F59E0B', signature_demandee: '#3B82F6',
    lrar_envoye: '#EF4444', ar_recu: '#10B981',
    extranet_invitation: '#06B6D4', extranet_relance: '#06B6D4', extranet_relance_auto: '#06B6D4',
    extranet_consulte: '#06B6D4', extranet_profile_step: '#06B6D4', extranet_profile_submitted: '#06B6D4',
    formulaire_envoye: '#F59E0B',
    // EXT-1
    extranet_invitation_echec: '#EF4444', extranet_relance_echec: '#EF4444', extranet_active: '#10B981',
    extranet_document_partage: '#06B6D4', extranet_document_retire: '#6B7280', extranet_partage_email: '#06B6D4', extranet_depot_client: '#2563EB', extranet_reponse_demande: '#16A34A',
    extranet_document_consulte: '#06B6D4', extranet_document_telecharge: '#06B6D4',
  };

  const typeIconSvg = (type) => {
    const color = typeColors[type] || '#9CA3AF';
    const icons = {
      dossier_cree: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>,
      document_cree: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>,
      document_supprime: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/></svg>,
      document_modifie: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>,
      document_signe: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>,
      personne_ajoutée: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><path d="M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg>,
      personne_supprimee: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><path d="M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="23" y1="11" x2="17" y2="11"/></svg>,
      echeance_creee: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>,
      echeance_terminee: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><polyline points="9 14 11 16 15 12"/></svg>,
      signature_demandee: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>,
      lrar_envoye: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>,
      extranet_invitation: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>,
    };
    // Map similar types to same icon
    const aliasMap = {
      dossier_modifie: 'dossier_cree', dossier_statut: 'dossier_cree',
      dossier_cloture: 'dossier_cree', dossier_archive: 'dossier_cree', dossier_reouvert: 'dossier_cree',
      document_genere: 'document_cree',
      email_envoye: 'lrar_envoye', formulaire_envoye: 'lrar_envoye',
      ar_recu: 'document_signe',
      extranet_relance: 'extranet_invitation', extranet_relance_auto: 'extranet_invitation',
      extranet_consulte: 'extranet_invitation', extranet_profile_step: 'extranet_invitation',
      extranet_profile_submitted: 'extranet_invitation',
      extranet_invitation_echec: 'extranet_invitation', extranet_relance_echec: 'extranet_invitation',
      extranet_active: 'document_signe', extranet_document_partage: 'extranet_invitation', extranet_document_retire: 'extranet_invitation',
      extranet_partage_email: 'lrar_envoye', extranet_depot_client: 'document_cree', extranet_reponse_demande: 'document_cree', extranet_document_consulte: 'extranet_invitation', extranet_document_telecharge: 'extranet_invitation',
    };
    return icons[type] || icons[aliasMap[type]] || <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="2"><circle cx="12" cy="12" r="10"/></svg>;
  };

  if (loading) return <div className="fdp-tab-loading"><div className="fdp-spinner" /></div>;

  if (!events || events.length === 0) {
    return (
      <div className="fdp-empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        <h4>Aucun evenement</h4>
        <p>L'historique des actions sur ce dossier apparaitra ici</p>
      </div>
    );
  }

  // Collect unique types for filter
  const uniqueTypes = [...new Set(events.map(e => e.type))];
  const filtered = typeFilter ? events.filter(e => e.type === typeFilter) : events;

  // Group by date
  const grouped = {};
  filtered.forEach(evt => {
    const key = new Date(evt.createdAt).toLocaleDateString('fr-FR', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    });
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(evt);
  });

  return (
    <div className="fdp-timeline">
      <div className="fdp-timeline-header">
        <h3 className="fdp-section-title-inline">Historique</h3>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            value={typeFilter}
            onChange={e => setTypeFilter(e.target.value)}
            className="fdp-input"
            style={{ fontSize: '0.8rem', padding: '4px 8px', minWidth: 160 }}
          >
            <option value="">Tous les types ({events.length})</option>
            {uniqueTypes.map(t => (
              <option key={t} value={t}>{events[0] && events.find(e => e.type === t)?.typeLabel || t} ({events.filter(e => e.type === t).length})</option>
            ))}
          </select>
          <button onClick={onRefresh} className="fdp-btn fdp-btn-ghost fdp-btn-sm">Actualiser</button>
        </div>
      </div>

      <div className="fdp-timeline-body">
        {Object.entries(grouped).map(([date, evts]) => (
          <div key={date} className="fdp-timeline-group">
            <div className="fdp-timeline-date">{date}</div>
            {evts.map(evt => (
              <div key={evt.id} className="fdp-timeline-item">
                <div className="fdp-timeline-dot" style={{ backgroundColor: typeColors[evt.type] || '#9CA3AF' }}>
                  {typeIconSvg(evt.type)}
                </div>
                <div className="fdp-timeline-content">
                  <p className="fdp-timeline-desc">{evt.description}</p>
                  <div className="fdp-timeline-meta">
                    {evt.userName && <span className="fdp-timeline-user">{evt.userName}</span>}
                    <span className="fdp-timeline-time">{relativeTime(evt.createdAt)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════
   EDIT METADATA MODAL
   ══════════════════════════════════════════════════════ */
function EditMetadataModal({ doc, onClose, onSave }) {
  const [name, setName] = useState(doc.name || '');
  const [type, setType] = useState(doc.type || 'OTHER');
  const [description, setDescription] = useState(doc.description || '');
  const [tagsText, setTagsText] = useState((doc.tags || []).join(', '));
  const [saving, setSaving] = useState(false);

  const docTypes = [
    { value: 'COURRIER', label: 'Courrier' },
    { value: 'CONTRAT', label: 'Contrat' },
    { value: 'CONCLUSIONS', label: 'Conclusions' },
    { value: 'PIECE', label: 'Piece' },
    { value: 'ACTE', label: 'Acte' },
    { value: 'FACTURE', label: 'Facture' },
    { value: 'OTHER', label: 'Autre' },
  ];

  const handleSubmit = async () => {
    setSaving(true);
    const tagsArray = tagsText.split(',').map(t => t.trim()).filter(Boolean);
    await onSave({ name, type, description, tags: tagsArray.join(',') });
    setSaving(false);
  };

  return (
    <div className="fdp-modal-overlay" onClick={onClose}>
      <div className="fdp-modal" onClick={(e) => e.stopPropagation()}>
        <div className="fdp-modal-header">
          <h2>Modifier le document</h2>
          <button onClick={onClose} className="fdp-modal-close">&times;</button>
        </div>
        <div className="fdp-modal-body">
          <div className="fdp-upload-fields">
            <div className="fdp-field">
              <label>Nom</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="fdp-input"
                autoFocus
              />
            </div>
            <div className="fdp-field">
              <label>Type</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="fdp-input"
              >
                {docTypes.map(dt => (
                  <option key={dt.value} value={dt.value}>{dt.label}</option>
                ))}
              </select>
            </div>
            <div className="fdp-field">
              <label>Description</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="fdp-input"
                rows={3}
              />
            </div>
            <div className="fdp-field">
              <label>Tags (separes par des virgules)</label>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="tag1, tag2, tag3"
                className="fdp-input"
              />
            </div>
          </div>
        </div>
        <div className="fdp-modal-footer">
          <button onClick={onClose} className="fdp-btn fdp-btn-secondary">Annuler</button>
          <button
            onClick={handleSubmit}
            disabled={saving || !name.trim()}
            className="fdp-btn fdp-btn-primary"
          >
            {saving ? 'Enregistrement...' : 'Enregistrer'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════
   UPLOAD MODAL
   ══════════════════════════════════════════════════════ */
function UploadModal({ folderId, categories, onClose, onSuccess, onError }) {
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [uploadCategory, setUploadCategory] = useState('');
  const fileInputRef = useRef(null);

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) setFiles(dropped);
  };

  const handleFileSelect = (e) => {
    const selected = Array.from(e.target.files);
    if (selected.length > 0) setFiles(selected);
  };

  const handleUpload = async () => {
    if (files.length === 0) return;
    setUploading(true);
    try {
      for (const file of files) {
        await uploadFolderDocument(folderId, file, {
          name: uploadName || file.name,
          category: uploadCategory || undefined,
        });
      }
      onSuccess();
    } catch (e) {
      onError(e.response?.data?.message || 'Erreur lors du televersement');
    }
    setUploading(false);
  };

  return (
    <div className="fdp-modal-overlay" onClick={onClose}>
      <div className="fdp-modal" onClick={(e) => e.stopPropagation()}>
        <div className="fdp-modal-header">
          <h2>Importer un document</h2>
          <button onClick={onClose} className="fdp-modal-close">&times;</button>
        </div>
        <div className="fdp-modal-body">
          {/* Drop zone */}
          <div
            className={`fdp-dropzone ${dragOver ? 'fdp-dropzone-active' : ''} ${files.length > 0 ? 'fdp-dropzone-has-file' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={handleFileSelect}
              style={{ display: 'none' }}
            />
            {files.length === 0 ? (
              <>
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="1.5">
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
                </svg>
                <p className="fdp-dropzone-text">Glissez-deposez vos fichiers ici</p>
                <p className="fdp-dropzone-sub">ou cliquez pour selectionner (50 Mo max)</p>
              </>
            ) : (
              <div className="fdp-file-list">
                {files.map((f, i) => (
                  <div key={i} className="fdp-file-item">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                    <span>{f.name}</span>
                    <span className="fdp-file-size">{formatSize(f.size)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Options */}
          <div className="fdp-upload-fields">
            <div className="fdp-field">
              <label>Nom du document</label>
              <input
                type="text"
                value={uploadName}
                onChange={(e) => setUploadName(e.target.value)}
                placeholder="Laisser vide pour le nom du fichier"
                className="fdp-input"
              />
            </div>
            <div className="fdp-field">
              <label>Catégorie</label>
              <select
                value={uploadCategory}
                onChange={(e) => setUploadCategory(e.target.value)}
                className="fdp-input"
              >
                <option value="">Non classé</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
                {/* Prédéfinies non déjà présentes (valeur = nom → le back les crée à la volée) */}
                {PREDEFINED_DOC_CATEGORIES
                  .filter(name => !categories.some(c => c.name === name))
                  .map(name => (
                    <option key={name} value={name}>{name}</option>
                  ))}
              </select>
            </div>
          </div>
        </div>
        <div className="fdp-modal-footer">
          <button onClick={onClose} className="fdp-btn fdp-btn-secondary">Annuler</button>
          <button
            onClick={handleUpload}
            disabled={uploading || files.length === 0}
            className="fdp-btn fdp-btn-primary"
          >
            {uploading ? 'Envoi en cours...' : `Importer ${files.length > 0 ? `(${files.length})` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
