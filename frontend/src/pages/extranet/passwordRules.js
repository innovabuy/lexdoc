// EXT-1 — règles du mot de passe client (identiques au serveur).
export function passwordProblem(password) {
  if (!password || password.length < 12) return 'Le mot de passe doit contenir au moins 12 caractères';
  if (!/[A-Z]/.test(password)) return 'Le mot de passe doit contenir au moins une majuscule';
  if (!/[a-z]/.test(password)) return 'Le mot de passe doit contenir au moins une minuscule';
  if (!/[0-9]/.test(password)) return 'Le mot de passe doit contenir au moins un chiffre';
  return null;
}
export const PASSWORD_HINT = '12 caractères au moins, avec une majuscule, une minuscule et un chiffre.';
