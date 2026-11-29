import { createPrismaClient } from '../src/db/prismaClientFactory.js';
const prisma = createPrismaClient('file:./shop.db');

const users = await prisma.user.findMany();
console.log('Users in DB:', users.length);
users.forEach(u => console.log(`- ${u.email} | isActive: ${u.isActive} | role: ${u.role}`));

await prisma.$disconnect();
