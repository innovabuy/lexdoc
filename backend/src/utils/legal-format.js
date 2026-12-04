/**
 * GO-LIVE-1.B — Helpers de formatage juridique, purs et sans I/O.
 * Extraits de template-engine.service.js pour être testables isolément
 * (pas de Prisma / MinIO / Docxtemplater chargés).
 */

/**
 * Formate un nombre en montant français : "2 500,00 €"
 */
function formatMontantEur(n) {
  if (n == null || isNaN(n)) return '';
  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

/**
 * Mappe une FolderPerson (rôle PARTIE_ADVERSE) vers l'objet exposé dans la boucle
 * {#parties_adverses}. Additif : conserve exactement les clés existantes (nom, prenom, adresse,
 * email, telephone, avocat_*) — pour un adversaire PHYSIQUE, les champs PM sont des chaînes vides
 * et ne polluent donc pas le rendu (zéro régression). `capital` est stocké en CENTIMES → /100 au formatage.
 * @param {object} p       FolderPerson (partie adverse)
 * @param {object} [avocat] FolderPerson liée (rôle AVOCAT_ADVERSE) ou undefined
 */
function formatPartieAdverse(p, avocat) {
  return {
    type: p.type || 'PHYSIQUE',
    nom: p.lastName || '',
    prenom: p.firstName || '',
    adresse: formatAdresse(p), // DOC-FIX-1 B2a — rue + CP + ville (était p.address seul)
    email: p.email || '',
    telephone: p.phone || '',
    // Personne morale (vides si physique)
    raison_sociale: p.company || '',
    forme_sociale: p.formeSociale || '',
    capital: (p.capital != null && !isNaN(Number(p.capital))) ? formatMontantEur(Number(p.capital) / 100) : '',
    ville_immatriculation: p.villeImmatriculation || '',
    numero_immatriculation: p.numeroImmatriculation || '',
    // Avocat adverse
    avocat_nom: avocat ? `${avocat.firstName || ''} ${avocat.lastName || ''}`.trim() : '',
    avocat_cabinet: avocat?.cabinet || '',
    avocat_barreau: avocat?.barreau || '',
    avocat_email: avocat?.email || '',
  };
}

/**
 * GO-LIVE-1.C — Assainit un capital client saisi en String LIBRE (dette Q21) pour l'AFFICHAGE.
 * Retire € / euro(s) / espaces parasites afin que les templates puissent ajouter « euros » sans doublon
 * (« 100 000 € » → « 100 000 » → template « ... 100 000 euros »). NE résout PAS Q21 (colonne reste String).
 * null / '' → '' (le template affichera « au capital de  euros » — artefact mineur si un PM n'a pas de capital).
 */
function normalizeCapital(s) {
  if (s == null) return '';
  return String(s)
    .replace(/€/g, '')
    .replace(/\beuros?\b/gi, '')
    .replace(/[\s  ]+/g, ' ')
    .trim();
}

/**
 * GO-LIVE-1.C.1 — Construit la section singulière `data.adversaire` depuis le tableau
 * `parties_adverses` (déjà formaté par formatPartieAdverse). Prend le 1er PARTIE_ADVERSE.
 * Aucun adversaire → chaînes vides + booléens `false` (jamais d'exception).
 * est_morale / est_physique sont de VRAIS booléens (exploitables par {#adversaire_est_morale}).
 */
function buildAdversaireSingulier(partiesAdverses) {
  const a = (partiesAdverses && partiesAdverses[0]) || null;
  return {
    denomination: a ? (a.type === 'MORALE' ? (a.raison_sociale || '') : `${a.prenom || ''} ${a.nom || ''}`.trim()) : '',
    raison_sociale: a ? (a.raison_sociale || '') : '',
    nom: a ? (a.nom || '') : '',
    prenom: a ? (a.prenom || '') : '',
    forme_sociale: a ? (a.forme_sociale || '') : '',
    capital: a ? (a.capital || '') : '',
    adresse: a ? (a.adresse || '') : '',
    adresse_mail: a ? (a.email || '') : '',
    ville_immatriculation: a ? (a.ville_immatriculation || '') : '',
    numero_immatriculation: a ? (a.numero_immatriculation || '') : '',
    est_morale: a ? a.type === 'MORALE' : false,
    est_physique: a ? a.type === 'PHYSIQUE' : false,
  };
}

/**
 * Convertit un entier (0..9999) en toutes lettres françaises.
 * Couvre années, jours, heures, minutes. Orthographe traditionnelle ("vingt et un", "soixante et onze").
 */
function numberToFrenchWords(n) {
  n = Math.floor(Math.abs(Number(n)));
  if (isNaN(n)) return '';
  if (n === 0) return 'zéro';
  const units = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf',
    'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
  const tens = ['', 'dix', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];

  function under100(x) {
    if (x < 20) return units[x];
    const t = Math.floor(x / 10);
    const u = x % 10;
    const base = tens[t];
    if (t === 7 || t === 9) {
      // 70-79 = soixante + (dix..dix-neuf) ; 90-99 = quatre-vingt + (dix..dix-neuf)
      if (t === 7 && u === 1) return `${base} et ${units[11]}`; // soixante et onze
      return `${base}-${units[10 + u]}`;
    }
    if (u === 0) return t === 8 ? 'quatre-vingts' : base; // 80 → quatre-vingts
    if (u === 1 && t !== 8) return `${base} et ${units[1]}`; // vingt et un ... soixante et un
    return `${base}-${units[u]}`; // quatre-vingt-un (t=8, pas de "et")
  }

  function under1000(x) {
    if (x < 100) return under100(x);
    const h = Math.floor(x / 100);
    const r = x % 100;
    const hundred = h === 1 ? 'cent' : `${units[h]} cent`;
    if (r === 0) return h > 1 ? `${hundred}s` : hundred; // deux cents
    return `${hundred} ${under100(r)}`;
  }

  const th = Math.floor(n / 1000);
  const rest = n % 1000;
  let result = '';
  if (th > 0) result = th === 1 ? 'mille' : `${under1000(th)} mille`;
  if (rest > 0) result = result ? `${result} ${under1000(rest)}` : under1000(rest);
  return result.trim();
}

// ============================================================================
// DOC-FIX-1 B1 — DATES ET HEURES EN HEURE DE PARIS, indépendantes du fuseau du processus.
// Le serveur tourne en Etc/UTC (et la variable TZ peut changer) : AUCUNE fonction de
// formatage de document ne doit utiliser getHours/getDate/toLocaleDateString sans timeZone.
// Tout passe par partsParis() (Intl.DateTimeFormat, timeZone 'Europe/Paris'), qui applique
// automatiquement l'heure d'été/d'hiver, y compris les jours de changement d'heure.
// ============================================================================
const TZ_PARIS = 'Europe/Paris';
const MOIS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const PARIS_FMT = new Intl.DateTimeFormat('fr-FR', {
  timeZone: TZ_PARIS, year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
});

/** Composantes calendaires d'un instant en heure de Paris : { y, mo, d, h, mi } (mo de 1 à 12), ou null. */
function partsParis(date) {
  if (date == null || date === '') return null;
  const dt = date instanceof Date ? date : new Date(date);
  if (isNaN(dt.getTime())) return null;
  const p = {};
  for (const x of PARIS_FMT.formatToParts(dt)) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute };
}

/**
 * RÈGLE « DATE SANS HEURE » (DOC-FIX-1, validée) : une valeur stockée à EXACTEMENT
 * 00:00:00.000 UTC est une date saisie SANS heure (ancien <input type="date">, ou date seule
 * « AAAA-MM-JJ »). On n'en imprime pas d'heure. Conséquence assumée : une audience réellement
 * fixée à 01:00 (hiver) ou 02:00 (été) heure de Paris serait imprimée sans heure — cas jugé
 * impossible en pratique.
 */
function isDateOnly(date) {
  if (date == null || date === '') return false;
  const dt = date instanceof Date ? date : new Date(date);
  return !isNaN(dt.getTime()) && dt.toISOString().endsWith('T00:00:00.000Z');
}

/** « jj/mm/aaaa » en heure de Paris (remplace toLocaleDateString('fr-FR')). '' si invalide. */
function formatDateFr(date) {
  const p = partsParis(date);
  if (!p) return '';
  return `${String(p.d).padStart(2, '0')}/${String(p.mo).padStart(2, '0')}/${p.y}`;
}

/** « 1er décembre 2026 », « 4 décembre 2026 » (accents, « 1er ») en heure de Paris. */
function formatDateLongFr(date) {
  const p = partsParis(date);
  if (!p) return '';
  return `${p.d === 1 ? '1er' : p.d} ${MOIS_FR[p.mo - 1]} ${p.y}`;
}

/** Année (nombre) en heure de Paris. */
function yearParis(date) {
  const p = partsParis(date);
  return p ? p.y : null;
}

/**
 * Date en toutes lettres pour l'assignation, ex: "le douze juillet deux mille vingt-six".
 * Le 1er du mois → "premier". Calendrier de PARIS (00:30 heure de Paris = bon jour, pas la veille).
 */
function frenchDateInWords(date) {
  const p = partsParis(date);
  if (!p) return '';
  const dayWord = p.d === 1 ? 'premier' : numberToFrenchWords(p.d);
  return `le ${dayWord} ${MOIS_FR[p.mo - 1]} ${numberToFrenchWords(p.y)}`;
}

/**
 * Heure en toutes lettres, ex: "quatorze heures trente", "une heure", "dix heures" — heure de PARIS.
 * Date sans heure (cf. isDateOnly) → '' : on n'imprime JAMAIS « zéro heures » pour une date seule.
 */
function frenchHourInWords(date) {
  if (isDateOnly(date)) return '';
  const p = partsParis(date);
  if (!p) return '';
  const { h, mi: m } = p;
  const hWord = h === 0 ? 'zéro' : (h === 1 ? 'une' : numberToFrenchWords(h));
  const hLabel = h === 1 ? 'heure' : 'heures';
  let s = `${hWord} ${hLabel}`;
  if (m > 0) s += ` ${numberToFrenchWords(m)}`;
  return s;
}

/** Décalage de Paris par rapport à UTC (en minutes) à l'instant t (ms). */
function parisOffsetMinutes(t) {
  const p = partsParis(new Date(t));
  return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(t / 60000) * 60000) / 60000);
}

/**
 * DOC-FIX-1 D1-bis — Interprète une saisie de date d'audience et renvoie un instant (Date).
 *  - Date, ou chaîne ISO AVEC fuseau (« Z », « +01:00 ») → instant tel quel ;
 *  - « AAAA-MM-JJ » (date seule) → 00:00:00.000 UTC (convention « date sans heure », cf. isDateOnly) ;
 *  - « AAAA-MM-JJTHH:mm[:ss] » SANS fuseau (input datetime-local) → heure MURALE DE PARIS.
 * Jours de changement d'heure — RÈGLE :
 *  - heure INEXISTANTE (ex. 02:30 le 28/03/2027, l'horloge saute de 02:00 à 03:00) → erreur
 *    explicite (on ne déplace pas silencieusement l'heure d'un acte) ;
 *  - heure AMBIGUË (ex. 02:30 le 31/10/2027, vécue deux fois) → la PREMIÈRE occurrence (heure
 *    d'été, UTC+2). L'heure imprimée reste « deux heures trente » dans les deux cas.
 * Vide / null → null. Saisie invalide → Error (message en français), jamais de valeur absurde.
 */
function parseAudienceParis(input) {
  if (input == null || input === '') return null;
  if (input instanceof Date) {
    if (isNaN(input.getTime())) throw new Error("Date d'audience invalide");
    return input;
  }
  const s = String(input).trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) throw new Error("Date d'audience invalide");
    return dt;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(s);
  if (m) {
    const [y, mo, d, h, mi] = [+m[1], +m[2], +m[3], +m[4], +m[5]];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) throw new Error("Date d'audience invalide");
    const wall = Date.UTC(y, mo - 1, d, h, mi);
    if (new Date(wall).getUTCDate() !== d) throw new Error("Date d'audience invalide");
    // Paris est en UTC+1 (hiver) ou UTC+2 (été) : on garde les candidats cohérents.
    const candidates = [60, 120].map((off) => wall - off * 60000).filter((t) => parisOffsetMinutes(t) === (wall - t) / 60000);
    if (!candidates.length) {
      throw new Error(`Heure d'audience inexistante le ${String(d).padStart(2, '0')}/${String(mo).padStart(2, '0')}/${y} (passage à l'heure d'été) : saisissez une autre heure`);
    }
    return new Date(Math.min(...candidates));
  }
  // ISO complet avec fuseau explicite
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) {
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) return dt;
  }
  throw new Error("Date d'audience invalide");
}

/** Valeur pour un <input type="datetime-local"> (heure de Paris) ; date seule → '' (heure à saisir). */
function toDatetimeLocalParis(date) {
  if (isDateOnly(date)) return '';
  const p = partsParis(date);
  if (!p) return '';
  const z = (n) => String(n).padStart(2, '0');
  return `${p.y}-${z(p.mo)}-${z(p.d)}T${z(p.h)}:${z(p.mi)}`;
}

/** « AAAA-MM-JJ » du jour calendaire (heure de Paris). */
function toIsoDateParis(date) {
  const p = partsParis(date);
  if (!p) return '';
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

// ============================================================================
// DOC-FIX-1 B2a — ADRESSE POSTALE COMPLÈTE : rue (+ complément), puis « CP Ville ».
// Pas de doublon : si le code postal figure déjà dans la rue (saisie libre « …, 45000 Orléans »),
// ou, à défaut de code postal, si la rue SE TERMINE déjà par la ville, on n'ajoute rien.
// On ne teste PAS « la ville apparaît quelque part » : « 3 avenue de Paris » à Paris doit garder la ville.
// ============================================================================
function formatAdresse({ address, addressLine2, postalCode, city } = {}) {
  const rue = [address, addressLine2].map((x) => (x == null ? '' : String(x).trim())).filter(Boolean).join(', ');
  const cp = postalCode == null ? '' : String(postalCode).trim();
  const ville = city == null ? '' : String(city).trim();
  const sansAccent = (x) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const dejaLa = (cp && rue.includes(cp)) || (!cp && ville && sansAccent(rue).endsWith(sansAccent(ville)));
  const localite = dejaLa ? '' : [cp, ville].filter(Boolean).join(' ');
  return [rue, localite].filter(Boolean).join(', ');
}

module.exports = {
  formatMontantEur,
  formatPartieAdverse,
  buildAdversaireSingulier,
  normalizeCapital,
  numberToFrenchWords,
  frenchDateInWords,
  frenchHourInWords,
  pmIdentityMissing,
  // DOC-FIX-1
  TZ_PARIS,
  partsParis,
  isDateOnly,
  formatDateFr,
  formatDateLongFr,
  yearParis,
  parseAudienceParis,
  toDatetimeLocalParis,
  toIsoDateParis,
  formatAdresse,
};

// GO-LIVE-6 — liste les champs d'identité d'une PERSONNE MORALE manquants dans l'ordre
// où ils apparaissent dans l'acte : forme sociale, capital social, siège, n° d'immatriculation.
// (art. 648 CPC pour l'assignation ; capital ajouté pour ne pas rendre « au capital de ⟨vide⟩ ».)
// Pur, testable ; le siège est passé directement (client → colonne `siege`, personne
// adverse → colonne `address`). capital : String (client, ex. "10000") ou Int centimes (adverse).
function pmIdentityMissing({ formeSociale, capital, siege, numeroImmatriculation } = {}) {
  const missing = [];
  if (!formeSociale || !String(formeSociale).trim()) missing.push('forme sociale');
  if (!capital || !String(capital).trim()) missing.push('capital social');
  if (!siege || !String(siege).trim()) missing.push('siège');
  if (!numeroImmatriculation || !String(numeroImmatriculation).trim()) missing.push('n° RCS');
  return missing;
}
