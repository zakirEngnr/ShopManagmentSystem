import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  allocateDiscounts,
  buildSaleReturnPreview,
  fromPaisa,
  toPaisa,
} from '../src/utils/saleReturn.js';

test('allocateDiscounts mirrors the backend integer-paisa allocation', () => {
  assert.deepEqual(allocateDiscounts([2000, 1000], 300), [200, 100]);
  assert.deepEqual(allocateDiscounts([1000, 1000], 1), [1, 0]);
  assert.deepEqual(allocateDiscounts([], 100), []);
});

test('preview shows net unit prices and refunds the exact remaining line amount', () => {
  const sale = {
    discount: 3,
    items: [
      { id: 1, productId: 10, quantity: 2, unitPrice: 10, total: 20, returnedQuantity: 1, product: { name: 'Lipstick' } },
      { id: 2, productId: null, manualName: 'Gift bag', quantity: 1, unitPrice: 10, total: 10, returnedQuantity: 0, product: null },
    ],
  };
  const returns = [
    { id: 9, items: [{ saleItemId: 1, quantity: 1, refundAmount: 9 }] },
  ];

  const preview = buildSaleReturnPreview(sale, returns, { 1: 1, 2: 1 });
  const [lipstick, gift] = preview.lines;

  assert.equal(lipstick.sold, 2);
  assert.equal(lipstick.returned, 1);
  assert.equal(lipstick.remaining, 1);
  assert.equal(lipstick.netLineTotal, 18);
  assert.equal(lipstick.netUnitPrice, 9);
  assert.equal(lipstick.refundAmount, 9, 'the final unit takes the exact remainder after the discount');

  assert.equal(gift.sold, 1);
  assert.equal(gift.remaining, 1);
  assert.equal(gift.netLineTotal, 9);
  assert.equal(gift.refundAmount, 9);

  assert.equal(preview.totalRefund, 18);
  assert.equal(preview.totalRefundPaisa, 1800);
  assert.equal(fromPaisa(toPaisa(9.99)), 9.99);
});

test('preview rounds partial refunds the same way as the backend', () => {
  const sale = {
    discount: 1,
    items: [
      { id: 1, productId: 10, quantity: 3, unitPrice: 10, total: 30, returnedQuantity: 1, product: { name: 'Item' } },
    ],
  };
  const returns = [
    { id: 9, items: [{ saleItemId: 1, quantity: 1, refundAmount: 9.67 }] },
  ];

  const preview = buildSaleReturnPreview(sale, returns, { 1: 1 });
  assert.equal(preview.lines[0].netLineTotal, 29);
  assert.equal(preview.lines[0].refundAmount, 9.66);
  assert.equal(preview.totalRefund, 9.66);
});
