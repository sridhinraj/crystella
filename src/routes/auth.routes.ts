import { Router } from 'express';
import { register, login, getMe, updateFcmToken, updateProfile, socialLogin, googleLogin } from '../controllers/auth.controller';
import { authenticateToken } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';

const router = Router();
const authLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  message: 'Too many authentication attempts. Please try again in a minute.',
});

router.post('/register', authLimiter, register);
router.post('/login', authLimiter, login);
router.post('/social', authLimiter, socialLogin);
router.post('/google', authLimiter, googleLogin);
router.get('/me', authenticateToken, getMe);
router.put('/profile', authenticateToken, updateProfile);
router.post('/fcm-token', authenticateToken, updateFcmToken);

export default router;
