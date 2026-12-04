import * as extranetApi from '../../services/extranetApi';

/** EXT-3 — Outils communs aux pages documents de l'espace client. */

export const fmtDate = (d, withTime = false) => (d
  ? new Date(d).toLocaleString('fr-FR', withTime
    ? { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: '2-digit', year: 'numeric' })
  : '');

export const fmtSize = (n) => {
  if (n == null) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} Ko`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;
};

export const KIND_LABELS = { pdf: 'PDF', image: 'Image', word: 'Document texte', other: 'Fichier' };
export const KIND_ICONS = { pdf: '📄', image: '🖼️', word: '📃', other: '📎' };

/** Message lisible depuis une erreur axios (y compris un corps en blob). */
export async function errorMessage(err, fallback = 'Le document n\'a pas pu être récupéré. Réessayez plus tard.') {
  const data = err?.response?.data;
  try {
    if (data instanceof Blob) {
      const body = JSON.parse(await data.text());
      return body?.error?.message || fallback;
    }
  } catch { /* corps illisible */ }
  return data?.error?.message || fallback;
}

/** Télécharge le document (déchiffré par le serveur) sous son nom d'origine. */
export async function downloadDocument(doc) {
  const res = await extranetApi.fetchDocumentFile(doc.id, 'download');
  const url = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = doc.originalName || doc.name || 'document';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Récupère l'aperçu (PDF, JPEG, PNG) : renvoie une adresse blob locale à libérer avec URL.revokeObjectURL. */
export async function previewUrl(doc) {
  const res = await extranetApi.fetchDocumentFile(doc.id, 'view');
  return URL.createObjectURL(new Blob([res.data], { type: doc.mimeType }));
}
