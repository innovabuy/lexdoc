/**
 * SECU-1 — paramètre `state` du flux OAuth DocuSign.
 *
 * Avant : state = identifiant du cabinet EN CLAIR, repris tel quel par le retour public
 * /callback → n'importe qui pouvait rattacher un compte DocuSign à n'importe quel cabinet.
 *
 * Maintenant : state = jeton signé (HS256, clé DÉDIÉE dérivée du secret serveur), valable
 * 10 minutes, lié au cabinet ET à l'administrateur qui a lancé la connexion. Au retour, on
 * vérifie signature, durée, usage (`purpose`) puis, en base, que l'utilisateur existe, est
 * actif, ADMIN, et appartient bien à ce cabinet. Sinon : refus, sans appel à DocuSign.
 * (Usage unique du nonce : reporté au lot DocuSign — décision Jeff, pas de migration ici.)
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');

const PURPOSE = 'docusign-oauth';
const STATE_TTL = '10m';

function stateKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET manquant : impossible de signer le paramètre state OAuth');
  // Clé dérivée : un jeton de session (signé avec JWT_SECRET) n'est jamais un state valide, et inversement.
  return crypto.createHmac('sha256', secret).update('lexdoc:docusign-oauth-state:v1').digest();
}

function createState({ tenantId, userId }) {
  if (!tenantId || !userId) throw new Error('createState : tenantId et userId requis');
  return jwt.sign(
    { tid: tenantId, uid: userId, purpose: PURPOSE, nonce: crypto.randomBytes(16).toString('hex') },
    stateKey(),
    { algorithm: 'HS256', expiresIn: STATE_TTL },
  );
}

class InvalidStateError extends Error {
  constructor(reason) {
    super(`state OAuth refusé : ${reason}`);
    this.name = 'InvalidStateError';
    this.reason = reason;
  }
}

/** @returns {Promise<string>} tenantId lié au state. @throws InvalidStateError */
async function verifyState(state) {
  if (!state || typeof state !== 'string') throw new InvalidStateError('absent');
  let payload;
  try {
    payload = jwt.verify(state, stateKey(), { algorithms: ['HS256'] });
  } catch (e) {
    throw new InvalidStateError(e.name === 'TokenExpiredError' ? 'expiré' : 'signature invalide');
  }
  if (payload.purpose !== PURPOSE || !payload.tid || !payload.uid) throw new InvalidStateError('usage invalide');
  const user = await prisma.user.findUnique({
    where: { id: payload.uid },
    select: { id: true, tenantId: true, role: true, isActive: true },
  });
  if (!user || !user.isActive) throw new InvalidStateError('utilisateur inconnu ou inactif');
  if (user.tenantId !== payload.tid) throw new InvalidStateError('cabinet incohérent');
  if (user.role !== 'ADMIN') throw new InvalidStateError('utilisateur non administrateur');
  return payload.tid;
}

module.exports = { createState, verifyState, InvalidStateError, PURPOSE, STATE_TTL };
