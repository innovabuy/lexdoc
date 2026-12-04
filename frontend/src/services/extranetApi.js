import api from './api';

const getAuthHeaders = () => {
  const token = localStorage.getItem('extranet_token');
  return { Authorization: `Bearer ${token}` };
};

const authed = {
  get: (url) => api.get(url, { headers: getAuthHeaders() }),
  post: (url, data) => api.post(url, data, { headers: getAuthHeaders() }),
  patch: (url, data) => api.patch(url, data, { headers: getAuthHeaders() }),
  put: (url, data) => api.put(url, data, { headers: getAuthHeaders() }),
  delete: (url) => api.delete(url, { headers: getAuthHeaders() }),
};

// Auth
export const verifyToken = (token) => api.get(`/extranet/verify-token/${token}`);
export const login = (email, password) => api.post('/extranet/login', { email, password });
export const activate = (token, password) => api.post('/extranet/activate', { token, password });

// Profile
export const getProfile = () => authed.get('/extranet/me/profile');
export const getCompleteness = () => authed.get('/extranet/me/profile/completeness');
export const saveStep = (step, data) => authed.patch(`/extranet/me/profile/step/${step}`, data);
export const submitProfile = () => authed.post('/extranet/me/profile/submit');

// Folders & Documents
export const getFolders = () => authed.get('/extranet/me/folders');
export const getFolderDocuments = (folderId) => authed.get(`/extranet/me/folders/${folderId}/documents`);
// EXT-1 — le fichier est servi (déchiffré) par le serveur : on le reçoit en blob, jamais via un lien MinIO.
// mode : 'download' (pièce jointe) ou 'view' (aperçu PDF / image).
export const fetchDocumentFile = (docId, mode = 'download') =>
  api.get(`/extranet/me/documents/${docId}/${mode === 'view' ? 'view' : 'download'}`, { headers: getAuthHeaders(), responseType: 'blob' });

// EXT-1 — mot de passe
export const forgotPassword = (email) => api.post('/extranet/forgot-password', { email });
export const resetPassword = (token, password) => api.post('/extranet/reset-password', { token, password });
export const changePassword = (currentPassword, newPassword) => authed.post('/extranet/me/change-password', { currentPassword, newPassword });

// Me
export const getMe = () => authed.get('/extranet/me');

// Formulaire paramétrable (client form)
export const getClientForm = () => authed.get('/extranet/client-form');
export const saveClientForm = (body) => authed.post('/extranet/client-form', body);

// Form-token (no JWT, token-based)
export const verifyFormToken = (token) => api.get(`/extranet/form/verify/${token}`);
export const getFormProfile = (token) => api.get(`/extranet/form/${token}/profile`);
export const getFormCompleteness = (token) => api.get(`/extranet/form/${token}/completeness`);
export const saveFormStep = (token, step, data) => api.patch(`/extranet/form/${token}/step/${step}`, data);
export const submitFormProfile = (token) => api.post(`/extranet/form/${token}/submit`);

// EXT-2 — Le client transmet des pièces (dépôt libre ou réponse à une demande du cabinet).
const uploadForm = (url, file, notes, onProgress) => {
  const fd = new FormData();
  fd.append('file', file);
  if (notes) fd.append('notes', notes);
  return api.post(url, fd, {
    headers: { ...getAuthHeaders(), 'Content-Type': 'multipart/form-data' }, // sinon axios convertit le FormData en JSON
    onUploadProgress: onProgress ? (e) => e.total && onProgress(Math.round((e.loaded * 100) / e.total)) : undefined,
  });
};
export const getFolderRequests = (folderId) => authed.get(`/extranet/me/folders/${folderId}/requests`);
export const getFolderUploads = (folderId) => authed.get(`/extranet/me/folders/${folderId}/uploads`);
export const uploadFolderDocument = (folderId, file, notes, onProgress) => uploadForm(`/extranet/me/folders/${folderId}/documents`, file, notes, onProgress);
export const respondToRequest = (requestId, file, notes, onProgress) => uploadForm(`/extranet/me/document-requests/${requestId}/respond`, file, notes, onProgress);

// EXT-3 — Tableau de bord, liste filtrée et fiche document (périmètre du client uniquement, calculé par le serveur).
export const getDashboard = () => authed.get('/extranet/me/dashboard');
export const getDocuments = (params) => api.get('/extranet/me/documents', { headers: getAuthHeaders(), params });
export const getDocument = (id) => authed.get(`/extranet/me/documents/${id}`);
