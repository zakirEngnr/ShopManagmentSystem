import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { login, me, changeEmail, changePassword, logout } from '../controllers/auth.controller.js';
import { requireAuth } from '../middleware/auth.js';

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: { message: 'Too many login attempts. Try again later.' } },
});

const credentialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: { message: 'Too many credential change attempts. Try again later.' },
  },
});

const logoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: { message: 'Too many logout attempts. Try again later.' },
  },
});

const router = Router();

router.post('/login', loginLimiter, login);
router.get('/me', requireAuth, me);
router.post('/email', requireAuth, credentialLimiter, changeEmail);
router.post('/password', requireAuth, credentialLimiter, changePassword);
router.post('/logout', requireAuth, logoutLimiter, logout);

export default router;
