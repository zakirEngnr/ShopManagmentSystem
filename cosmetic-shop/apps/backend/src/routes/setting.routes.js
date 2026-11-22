import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as settingController from '../controllers/setting.controller.js';

const router = Router();

router.get('/timezone', requireAuth, settingController.getTimezone);
router.put('/timezone', requireAuth, settingController.updateTimezone);
router.get('/:key', requireAuth, settingController.get);
router.put('/:key', requireAuth, settingController.update);

export default router;