// Checks that the database is migrated: pgvector is enabled and every table exists.
// Usage: npm run db:check
import { loadConfig } from "../config.ts";
import { createPrismaClient } from "../db/client.ts";

const EXPECTED_TABLES = [
  "raw_posts",
  "products",
  "stores",
  "listings",
  "users",
  "conversations",
  "messages",
  "searches",
];

const config = loadConfig();
const prisma = createPrismaClient(config.DATABASE_URL);

try {
  const ext = await prisma.$queryRaw<{ extversion: string }[]>`
    SELECT extversion FROM pg_extension WHERE extname = 'vector'`;
  const tables = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`;

  const present = new Set(tables.map((t) => t.table_name));
  const missing = EXPECTED_TABLES.filter((t) => !present.has(t));

  console.log(`pgvector: ${ext[0] ? `enabled (v${ext[0].extversion})` : "MISSING"}`);
  console.log(`tables:   ${EXPECTED_TABLES.length - missing.length}/${EXPECTED_TABLES.length} present`);
  if (missing.length > 0) console.log(`missing:  ${missing.join(", ")}`);

  process.exitCode = ext[0] && missing.length === 0 ? 0 : 1;
} finally {
  await prisma.$disconnect();
}
