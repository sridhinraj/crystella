import { Router } from 'express';
import {
  generateCode,
  joinWithCode,
  getPairingStatus,
  getWidgetStatus,
  updateDates,
  simulatePartnerJoin,
  unpair,
} from '../controllers/pairing.controller';
import { authenticateToken } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';

const router = Router();
const joinLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  message: 'Too many pairing code attempts. Please wait a minute before trying again.',
});

router.post('/generate-code', authenticateToken, generateCode);
router.post('/join', authenticateToken, joinLimiter, joinWithCode);
router.post('/simulate-partner', authenticateToken, simulatePartnerJoin);
router.post('/unpair', authenticateToken, unpair);
router.get('/status', authenticateToken, getPairingStatus);
router.get('/widget-status', authenticateToken, getWidgetStatus);
router.patch('/dates', authenticateToken, updateDates);

export default router;
