import { createPrismaClient } from '../src/db/prismaClientFactory.js';

const prisma = createPrismaClient('file:./shop.db');

const tables = await prisma.$queryRaw`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`;
console.log('Tables in shop.db:');
for (const t of tables) console.log(' -', t.name);

await prisma.$disconnect();
