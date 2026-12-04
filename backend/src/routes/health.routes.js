const express = require('express');
const router = express.Router();
const healthController = require('../controllers/health.controller');
const { authenticate, requireRole } = require('../middleware/auth');

router.get('/', healthController.getHealth);
router.get('/db', healthController.getDatabaseHealth);
// SECU-1 — détail technique (environnement, mémoire, comptages) : administrateur authentifié uniquement.
router.get('/detailed', authenticate, requireRole('ADMIN'), healthController.getDetailedHealth);

module.exports = router;
