import { createPrismaClient } from '../src/db/prismaClientFactory.js';
const p = createPrismaClient('file:./shop.db');
p.product.findMany().then(r => { console.log(r.length + ' products'); r.forEach(prod => console.log(' -', prod.sku, prod.name))}).finally(() => p.$disconnect());
