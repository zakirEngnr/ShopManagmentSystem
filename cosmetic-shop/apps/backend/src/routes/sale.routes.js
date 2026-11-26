import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as saleController from '../controllers/sale.controller.js';
import * as saleReturnController from '../controllers/saleReturn.controller.js';

const router = Router();

router.get('/', requireAuth, saleController.list);
router.get('/:id/returns', requireAuth, saleReturnController.getForSale);
router.get('/:id', requireAuth, saleController.detail);
router.post('/', requireAuth, saleController.create);
router.post('/:id/returns', requireAuth, saleReturnController.create);

export default router;
