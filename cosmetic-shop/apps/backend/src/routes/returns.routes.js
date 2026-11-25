import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as saleReturnController from '../controllers/saleReturn.controller.js';

const router = Router();

router.get('/', requireAuth, saleReturnController.listReturns);

export default router;
