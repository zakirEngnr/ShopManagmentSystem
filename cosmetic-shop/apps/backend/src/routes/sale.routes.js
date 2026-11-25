import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as saleController from '../controllers/sale.controller.js';
import * as saleReturnController from '../controllers/saleReturn.controller.js';

const router = Router();

router.post('/', requireAuth, saleController.create);
router.post('/:id/returns', requireAuth, saleReturnController.create);
router.get('/:id/returns', requireAuth, saleReturnController.getForSale);

export default router;
