/**
 * EXT-3 (point 12) — Tableau de bord, liste filtrée et fiche document de l'espace client.
 *
 * RÈGLE : tout est calculé dans le périmètre SECU-1, et uniquement là :
 *   document partagé (visibleExtranet), non supprimé, d'un dossier de CE client dans CE cabinet,
 *   dossier non supprimé et ouvert à l'extranet (au moins un accès activé).
 * Les compteurs, filtres et la recherche partent TOUS de `documentScope()` : un document non partagé, d'un autre
 * client ou d'un autre cabinet n'est jamais compté, filtré ni trouvé. Un dossier hors périmètre → 404.
 *
 * Historique d'un document (sans migration) :
 *   - partagé le  : documents.extranetSharedAt (EXT-1), à défaut la date de création ;
 *   - consulté le / téléchargé le : événements extranet_document_consulte / extranet_document_telecharge (EXT-1).
 */
const prisma = require('../config/database');
const extranetCfg = require('../config/extranet');
const { NotFoundError, BadRequestError } = require('../utils/errors');
const { startOfParisDay } = require('./extranet-deposit.service');

const VIEW_TYPES = ['extranet_document_consulte', 'extranet_document_telecharge'];
const ACTIVE_STATUSES = ['OPEN', 'IN_PROGRESS', 'PENDING'];

/** Familles de fichiers proposées au client (filtre « type »), déduites du type MIME. */
const KINDS = {
  pdf: { label: 'PDF', where: { mimeType: 'application/pdf' } },
  image: { label: 'Images', where: { mimeType: { startsWith: 'image/' } } },
  word: {
    label: 'Documents texte (Word, OpenDocument)',
    where: { mimeType: { in: ['application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.oasis.opendocument.text'] } },
  },
};
const kindOf = (mime) => {
  if (mime === 'application/pdf') return 'pdf';
  if (mime && mime.startsWith('image/')) return 'image';
  if (KINDS.word.where.mimeType.in.includes(mime)) return 'word';
  return 'other';
};

const folderScope = ({ tenantId, clientId }) => ({ tenantId, clientId, deletedAt: null, clientAccesses: { some: { isActivated: true } } });
const documentScope = (identity) => ({ tenantId: identity.tenantId, visibleExtranet: true, deletedAt: null, folder: folderScope(identity) });

const DOC_SELECT = {
  id: true, name: true, originalName: true, mimeType: true, size: true, createdAt: true, extranetSharedAt: true, status: true,
  folder: { select: { id: true, reference: true, title: true } },
};

async function scopeFolders(identity) {
  return prisma.folder.findMany({
    where: folderScope(identity),
    select: { id: true, reference: true, title: true, status: true, type: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
  });
}

/** Événements consulté / téléchargé des documents donnés (déjà dans le périmètre). */
async function viewEvents(documentIds) {
  if (!documentIds.length) return [];
  return prisma.timelineEvent.findMany({
    where: { documentId: { in: documentIds }, type: { in: VIEW_TYPES } },
    select: { documentId: true, type: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
}

function historyByDoc(events) {
  const map = new Map();
  for (const e of events) {
    const h = map.get(e.documentId) || { firstViewedAt: null, lastViewedAt: null, firstDownloadedAt: null, lastDownloadedAt: null };
    if (e.type === 'extranet_document_consulte') { h.firstViewedAt = h.firstViewedAt || e.createdAt; h.lastViewedAt = e.createdAt; }
    if (e.type === 'extranet_document_telecharge') { h.firstDownloadedAt = h.firstDownloadedAt || e.createdAt; h.lastDownloadedAt = e.createdAt; }
    map.set(e.documentId, h);
  }
  return map;
}

function present(doc, h) {
  const opened = !!(h && (h.firstViewedAt || h.firstDownloadedAt));
  return {
    id: doc.id,
    name: doc.name,
    originalName: doc.originalName,
    mimeType: doc.mimeType,
    kind: kindOf(doc.mimeType),
    size: doc.size != null ? Number(doc.size) : null,
    status: doc.status,
    sharedAt: doc.extranetSharedAt || doc.createdAt,
    folder: doc.folder,
    opened,
    lastViewedAt: h ? h.lastViewedAt : null,
    lastDownloadedAt: h ? h.lastDownloadedAt : null,
    previewable: extranetCfg.previewMimeTypes().includes(doc.mimeType),
  };
}

/** Visite précédente = avant-dernière connexion du client (la dernière est la session en cours). */
async function previousVisit(identity) {
  const logins = await prisma.clientAccessLog.findMany({
    where: { action: 'LOGIN', access: { folder: { tenantId: identity.tenantId, clientId: identity.clientId } } },
    orderBy: { createdAt: 'desc' },
    take: 2,
    select: { createdAt: true },
  });
  return logins.length >= 2 ? logins[1].createdAt : null;
}

/** IDs des documents du périmètre déjà ouverts (consultés ou téléchargés). */
async function openedIds(identity) {
  const ev = await prisma.timelineEvent.findMany({
    where: { type: { in: VIEW_TYPES }, documentId: { not: null }, document: documentScope(identity) },
    select: { documentId: true },
    distinct: ['documentId'],
  });
  return ev.map((e) => e.documentId);
}

const sharedSince = (date) => ({ OR: [{ extranetSharedAt: { gt: date } }, { extranetSharedAt: null, createdAt: { gt: date } }] });

async function dashboard(identity) {
  const scope = documentScope(identity);
  const [folders, lastVisitAt, opened] = await Promise.all([scopeFolders(identity), previousVisit(identity), openedIds(identity)]);
  const [sharedDocuments, newSinceLastVisit, unopened, recent, pending] = await Promise.all([
    prisma.document.count({ where: scope }),
    lastVisitAt ? prisma.document.count({ where: { AND: [scope, sharedSince(lastVisitAt)] } }) : prisma.document.count({ where: scope }),
    prisma.document.count({ where: { AND: [scope, { id: { notIn: opened } }] } }),
    prisma.document.findMany({ where: scope, select: DOC_SELECT, orderBy: [{ extranetSharedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], take: 5 }),
    prisma.documentRequest.findMany({
      where: { tenantId: identity.tenantId, status: 'PENDING', folder: folderScope(identity) },
      select: { id: true, title: true, dueDate: true, createdAt: true, folder: { select: { id: true, reference: true, title: true } } },
      orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
    }),
  ]);
  const hist = historyByDoc(await viewEvents(recent.map((d) => d.id)));
  return {
    counts: {
      sharedDocuments,
      newSinceLastVisit,
      unopened,
      activeFolders: folders.filter((f) => ACTIVE_STATUSES.includes(f.status)).length,
      pendingRequests: pending.length,
    },
    lastVisitAt,
    recentDocuments: recent.map((d) => present(d, hist.get(d.id))),
    pendingRequests: pending.slice(0, 5),
    folders,
  };
}

function parseDate(v, endOfDay) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestError('Date invalide (format attendu : AAAA-MM-JJ).', 'INVALID_DATE');
  const noon = new Date(`${v}T12:00:00Z`);
  if (Number.isNaN(noon.getTime()) || noon.toISOString().slice(0, 10) !== v) throw new BadRequestError('Date invalide (format attendu : AAAA-MM-JJ).', 'INVALID_DATE');
  // Journée entière, heure de Paris (heure d'été comprise).
  const start = startOfParisDay(noon);
  return endOfDay ? new Date(startOfParisDay(new Date(noon.getTime() + 86400000)).getTime() - 1) : start;
}

/**
 * Liste filtrée. Paramètres (tous facultatifs) : folderId, type (pdf|image|word|other), from, to (AAAA-MM-JJ, date de
 * partage), unopened (1 = jamais consultés ni téléchargés), q (recherche dans le nom), page, pageSize (≤ 50).
 */
async function listDocuments(identity, query = {}) {
  const and = [documentScope(identity)];
  const folders = await scopeFolders(identity);
  if (query.folderId) {
    if (typeof query.folderId !== 'string' || !folders.some((f) => f.id === query.folderId)) throw new NotFoundError('Dossier introuvable');
    and.push({ folderId: query.folderId });
  }
  if (query.type) {
    if (query.type === 'other') and.push({ NOT: { OR: Object.values(KINDS).map((k) => k.where) } });
    else if (KINDS[query.type]) and.push(KINDS[query.type].where);
    else throw new BadRequestError('Type de document inconnu.', 'INVALID_TYPE');
  }
  const from = parseDate(query.from, false);
  const to = parseDate(query.to, true);
  if (from || to) {
    const range = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    and.push({ OR: [{ extranetSharedAt: range }, { extranetSharedAt: null, createdAt: range }] });
  }
  if (query.unopened === '1' || query.unopened === 'true') and.push({ id: { notIn: await openedIds(identity) } });
  if (query.q !== undefined && query.q !== '') {
    if (typeof query.q !== 'string' || query.q.length > 100) throw new BadRequestError('Recherche invalide (100 caractères au plus).', 'INVALID_SEARCH');
    const q = query.q.trim();
    if (q) and.push({ OR: [{ name: { contains: q, mode: 'insensitive' } }, { originalName: { contains: q, mode: 'insensitive' } }] });
  }
  const pageSize = Math.min(Math.max(parseInt(query.pageSize, 10) || 20, 1), 50);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const where = { AND: and };
  const [total, docs] = await Promise.all([
    prisma.document.count({ where }),
    prisma.document.findMany({ where, select: DOC_SELECT, orderBy: [{ extranetSharedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  const hist = historyByDoc(await viewEvents(docs.map((d) => d.id)));
  return {
    documents: docs.map((d) => present(d, hist.get(d.id))),
    total,
    page,
    pageSize,
    folders: folders.map((f) => ({ id: f.id, reference: f.reference, title: f.title })),
    types: [...Object.entries(KINDS).map(([k, v]) => ({ id: k, label: v.label })), { id: 'other', label: 'Autres' }],
  };
}

/** Fiche document (périmètre identique ; hors périmètre → 404) avec son historique. */
async function documentDetail(identity, id) {
  if (typeof id !== 'string' || !id) throw new NotFoundError('Document not found');
  const doc = await prisma.document.findFirst({ where: { AND: [documentScope(identity), { id }] }, select: { ...DOC_SELECT, description: true } });
  if (!doc) throw new NotFoundError('Document not found');
  const events = await viewEvents([doc.id]);
  const h = historyByDoc(events).get(doc.id);
  return {
    ...present(doc, h),
    history: [
      { type: 'partage', label: 'Partagé par le cabinet', at: doc.extranetSharedAt || doc.createdAt },
      ...events.map((e) => ({ type: e.type === 'extranet_document_consulte' ? 'consultation' : 'telechargement', label: e.type === 'extranet_document_consulte' ? 'Consulté' : 'Téléchargé', at: e.createdAt })),
    ],
  };
}

module.exports = { dashboard, listDocuments, documentDetail, documentScope, folderScope, kindOf };
