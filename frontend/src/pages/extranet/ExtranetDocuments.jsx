import { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import * as extranetApi from '../../services/extranetApi';
import { fmtDate, fmtSize, KIND_LABELS, KIND_ICONS } from './extranetFiles';
import './ExtranetPortal.css';

/**
 * EXT-3 — Tous les documents mis à disposition par le cabinet : filtres (dossier, type, date de partage,
 * « non consultés ») et recherche par nom. Le filtrage est fait par le serveur, dans le seul périmètre du client.
 * Les filtres sont dans l'adresse (?folderId=…&unopened=1…) : les tuiles du tableau de bord y renvoient.
 */
const FILTER_KEYS = ['q', 'folderId', 'type', 'from', 'to', 'unopened'];

export default function ExtranetDocuments() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [data, setData] = useState({ documents: [], total: 0, folders: [], types: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(params.get('q') || '');
  const [filtersOpen, setFiltersOpen] = useState(false); // téléphone : filtres repliés sous la recherche
  const debounce = useRef(null);

  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || '']));
  const filterKey = FILTER_KEYS.map((k) => params.get(k) || '').join('|');

  const load = useCallback(async (pageToLoad) => {
    setLoading(true); setError('');
    try {
      const query = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== ''));
      const res = await extranetApi.getDocuments({ ...query, page: pageToLoad, pageSize: 20 });
      const d = res.data?.data || {};
      setData((prev) => ({ ...d, documents: pageToLoad > 1 ? [...prev.documents, ...(d.documents || [])] : (d.documents || []) }));
      setPage(pageToLoad);
    } catch (err) {
      if (err?.response?.status === 401) { localStorage.removeItem('extranet_token'); navigate('/extranet/login'); return; }
      if (err?.response?.status === 404) { setParams({}); return; }
      setError(err?.response?.data?.error?.message || 'La liste n\'a pas pu être chargée. Réessayez plus tard.');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  useEffect(() => { load(1); }, [load]);

  const setFilter = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };
  const onSearch = (value) => {
    setSearch(value);
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => setFilter('q', value.trim()), 350);
  };
  const reset = () => { setSearch(''); setParams({}, { replace: true }); };
  const active = FILTER_KEYS.some((k) => filters[k]);

  return (
    <div className="exp-page">
      <h1 className="exp-title">Mes documents</h1>

      <div className={`exp-filters ${filtersOpen ? 'exp-filters--open' : ''}`} role="search">
        <label className="exp-field exp-field--wide">
          <span>Rechercher par nom</span>
          <input type="search" value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Ex. : acte, facture…" maxLength={100} />
        </label>
        <button type="button" className="exp-btn exp-btn--ghost exp-filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>
          {filtersOpen ? 'Masquer les filtres' : `Filtres${['folderId', 'type', 'from', 'to', 'unopened'].filter((k) => filters[k]).length ? ` (${['folderId', 'type', 'from', 'to', 'unopened'].filter((k) => filters[k]).length})` : ''}`}
        </button>
        <label className="exp-field exp-filter-more">
          <span>Dossier</span>
          <select value={filters.folderId} onChange={(e) => setFilter('folderId', e.target.value)}>
            <option value="">Tous les dossiers</option>
            {data.folders.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
          </select>
        </label>
        <label className="exp-field exp-filter-more">
          <span>Type</span>
          <select value={filters.type} onChange={(e) => setFilter('type', e.target.value)}>
            <option value="">Tous les types</option>
            {data.types.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        <label className="exp-field exp-filter-more">
          <span>Partagé depuis le</span>
          <input type="date" value={filters.from} onChange={(e) => setFilter('from', e.target.value)} />
        </label>
        <label className="exp-field exp-filter-more">
          <span>Jusqu'au</span>
          <input type="date" value={filters.to} onChange={(e) => setFilter('to', e.target.value)} />
        </label>
        <label className="exp-check exp-filter-more">
          <input type="checkbox" checked={filters.unopened === '1'} onChange={(e) => setFilter('unopened', e.target.checked ? '1' : '')} />
          <span>Non consultés seulement</span>
        </label>
        {active && <button type="button" className="exp-btn exp-btn--ghost" onClick={reset}>Effacer les filtres</button>}
      </div>

      <p className="exp-count" aria-live="polite">
        {loading && page === 1 ? 'Chargement…' : `${data.total} document${data.total > 1 ? 's' : ''}`}
      </p>
      {error && <div className="exp-msg exp-msg--error" role="alert">{error}</div>}

      {!loading && data.documents.length === 0 && !error && (
        <div className="exp-empty">{active ? 'Aucun document ne correspond à ces critères.' : 'Aucun document ne vous a encore été transmis.'}</div>
      )}

      <ul className="exp-list">
        {data.documents.map((d) => (
          <li key={d.id}>
            <Link to={`/extranet/documents/${d.id}`} className="exp-item">
              <span className="exp-item-icon" aria-hidden="true">{KIND_ICONS[d.kind]}</span>
              <span className="exp-item-body">
                <span className="exp-item-name">{d.name}</span>
                <span className="exp-item-meta">
                  {d.folder?.title} · {KIND_LABELS[d.kind]} · {fmtSize(d.size)} · partagé le {fmtDate(d.sharedAt)}
                </span>
              </span>
              {!d.opened && <span className="exp-badge">Nouveau</span>}
            </Link>
          </li>
        ))}
      </ul>

      {data.documents.length < data.total && (
        <button type="button" className="exp-btn exp-btn--ghost exp-more" onClick={() => load(page + 1)} disabled={loading}>
          {loading ? 'Chargement…' : 'Afficher plus'}
        </button>
      )}
    </div>
  );
}
