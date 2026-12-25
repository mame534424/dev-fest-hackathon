import { config as loadEnv } from "dotenv";
import { defineConfig } from "prisma/config";

// Same rule as the npm scripts: apps/api/.env wins over the repo-root .env.
// (dotenv keeps the first value it sees, so the higher-priority file is listed first.)
loadEnv({ path: [".env", "../../.env"], quiet: true });

// The CLI (migrate) uses DIRECT_URL because Supabase's transaction pooler
// does not support migrations. The app itself connects with DATABASE_URL.
// `prisma generate` needs no database, so a missing URL is fine there.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env["DIRECT_URL"] ?? process.env["DATABASE_URL"] ?? "",
  },
});
