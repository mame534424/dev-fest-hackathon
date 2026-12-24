import "dotenv/config";
import { defineConfig } from "prisma/config";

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
