import { useState, useEffect, useContext } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ExtranetAuthContext } from '../../contexts/ExtranetAuthContext';
import * as extranetApi from '../../services/extranetApi';
import { fmtDate, KIND_ICONS } from './extranetFiles';
import './ExtranetDashboard.css';
import './ExtranetPortal.css';

/**
 * EXT-3 — Tableau de bord du client : documents partagés, nouveaux depuis la dernière visite, dossiers actifs,
 * demandes en attente ; derniers documents ; demandes du cabinet ; dossiers. Chiffres calculés par le serveur,
 * dans le seul périmètre du client.
 */
const FOLDER_TYPES = {
  LITIGATION: 'Contentieux', CONTRACT: 'Contrats', BUSINESS: 'Affaires', FAMILY: 'Famille', REAL_ESTATE: 'Immobilier',
  LABOR: 'Travail', INTELLECTUAL: 'PI', ADMINISTRATIVE: 'Administratif', CRIMINAL: 'Pénal', OTHER: 'Divers',
};

export default function ExtranetDashboard() {
  const { access } = useContext(ExtranetAuthContext);
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    extranetApi.getDashboard()
      .then((res) => setData(res.data?.data || null))
      .catch((err) => {
        if (err?.response?.status === 401) { localStorage.removeItem('extranet_token'); navigate('/extranet/login'); return; }
        setError(true);
      });
  }, [navigate]);

  const clientName = access?.client
    ? `${access.client.firstName || ''} ${access.client.lastName || ''}`.trim() || access.client.companyName
    : '';

  if (error) return <div className="exp-page"><div className="exp-msg exp-msg--error" role="alert">Votre espace n'a pas pu être chargé. Réessayez plus tard.</div></div>;
  if (!data) {
    return (
      <div className="exd-loading">
        <div className="exd-spinner" />
        <p>Chargement de votre espace…</p>
      </div>
    );
  }

  const c = data.counts;
  const tiles = [
    { label: 'Documents partagés', value: c.sharedDocuments, to: '/extranet/documents' },
    { label: data.lastVisitAt ? 'Nouveaux depuis votre dernière visite' : 'Nouveaux documents', value: c.newSinceLastVisit, to: data.lastVisitAt ? `/extranet/documents?from=${new Date(data.lastVisitAt).toISOString().slice(0, 10)}` : '/extranet/documents' },
    { label: 'Dossiers actifs', value: c.activeFolders, to: '#dossiers' },
    { label: 'Demandes en attente', value: c.pendingRequests, to: '#demandes', alert: c.pendingRequests > 0 },
  ];

  return (
    <div className="exp-page">
      <h1 className="exp-title">Bienvenue{clientName ? `, ${clientName}` : ''}</h1>
      {data.lastVisitAt && <p className="exp-hint">Dernière visite le {fmtDate(data.lastVisitAt, true)}</p>}

      <div className="exp-tiles">
        {tiles.map((t) => (
          t.to.startsWith('#')
            ? <a key={t.label} href={t.to} className={`exp-tile ${t.alert ? 'exp-tile--alert' : ''}`}><span className="exp-tile-value">{t.value}</span><span className="exp-tile-label">{t.label}</span></a>
            : <Link key={t.label} to={t.to} className="exp-tile"><span className="exp-tile-value">{t.value}</span><span className="exp-tile-label">{t.label}</span></Link>
        ))}
      </div>
      {c.unopened > 0 && (
        <p className="exp-hint"><Link to="/extranet/documents?unopened=1" className="exp-inline-link">{c.unopened} document{c.unopened > 1 ? 's' : ''} pas encore consulté{c.unopened > 1 ? 's' : ''}</Link></p>
      )}

      <section className="exp-section" id="demandes">
        <h2 className="exp-h2">Pièces demandées par le cabinet</h2>
        {data.pendingRequests.length === 0
          ? <p className="exp-hint">Aucune demande en attente.</p>
          : (
            <ul className="exp-list">
              {data.pendingRequests.map((r) => (
                <li key={r.id}>
                  <Link to={`/extranet/folders/${r.folder.id}`} className="exp-item">
                    <span className="exp-item-icon" aria-hidden="true">{'📥'}</span>
                    <span className="exp-item-body">
                      <span className="exp-item-name">{r.title}</span>
                      <span className="exp-item-meta">{r.folder.title}{r.dueDate ? ` · avant le ${fmtDate(r.dueDate)}` : ''}</span>
                    </span>
                    <span className="exp-badge">Répondre</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className="exp-section">
        <h2 className="exp-h2">Derniers documents</h2>
        {data.recentDocuments.length === 0
          ? <p className="exp-hint">Aucun document ne vous a encore été transmis.</p>
          : (
            <ul className="exp-list">
              {data.recentDocuments.map((d) => (
                <li key={d.id}>
                  <Link to={`/extranet/documents/${d.id}`} className="exp-item">
                    <span className="exp-item-icon" aria-hidden="true">{KIND_ICONS[d.kind]}</span>
                    <span className="exp-item-body">
                      <span className="exp-item-name">{d.name}</span>
                      <span className="exp-item-meta">{d.folder?.title} · partagé le {fmtDate(d.sharedAt)}</span>
                    </span>
                    {!d.opened && <span className="exp-badge">Nouveau</span>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        {c.sharedDocuments > data.recentDocuments.length && <Link to="/extranet/documents" className="exp-btn exp-btn--ghost exp-more">Voir tous les documents</Link>}
      </section>

      <section className="exp-section" id="dossiers">
        <h2 className="exp-h2">Mes dossiers</h2>
        {data.folders.length === 0
          ? <p className="exp-hint">Votre cabinet vous donnera accès à vos dossiers lorsqu'ils seront prêts.</p>
          : (
            <ul className="exp-list">
              {data.folders.map((f) => (
                <li key={f.id}>
                  <Link to={`/extranet/folders/${f.id}`} className="exp-item">
                    <span className="exp-item-icon" aria-hidden="true">{'📁'}</span>
                    <span className="exp-item-body">
                      <span className="exp-item-name">{f.title}</span>
                      <span className="exp-item-meta">{FOLDER_TYPES[f.type] || f.type}{f.status === 'CLOSED' || f.status === 'ARCHIVED' ? ' · clos' : ''} · mis à jour le {fmtDate(f.updatedAt)}</span>
                    </span>
                    <span className="exp-chevron" aria-hidden="true">›</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </section>
    </div>
  );
}
