// DOC-FIX-1 D1-bis — date d'audience côté écran, toujours en HEURE DE PARIS (indépendant du fuseau du poste).
// Règle partagée avec le back (legal-format.js) : une valeur à exactement 00:00:00.000 UTC est une
// date saisie SANS heure → on l'affiche « heure non précisée » et le champ date+heure reste à compléter.
const FMT = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function parts(value) {
  if (!value) return null;
  const d = new Date(value);
  if (isNaN(d.getTime())) return null;
  const p = {};
  FMT.formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  return p;
}

export function isDateOnly(value) {
  if (!value) return false;
  const d = new Date(value);
  return !isNaN(d.getTime()) && d.toISOString().endsWith('T00:00:00.000Z');
}

/** Valeur pour <input type="datetime-local"> en heure de Paris ; date seule → '' (heure à saisir). */
export function toDatetimeLocalParis(value) {
  if (isDateOnly(value)) return '';
  const p = parts(value);
  return p ? `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}` : '';
}

/** « 15/02/2027 à 09:30 » ; date seule → « 15/02/2027 (heure non précisée) » ; vide → ''. */
export function formatAudienceParis(value) {
  const p = parts(value);
  if (!p) return '';
  const date = `${p.day}/${p.month}/${p.year}`;
  return isDateOnly(value) ? `${date} (heure non précisée)` : `${date} à ${p.hour}:${p.minute}`;
}
