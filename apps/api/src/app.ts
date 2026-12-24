import express, { type Express } from "express";
import { healthRouter } from "./routes/health.ts";

// Builds the Express app without starting a server or touching the database,
// so tests can use it directly with supertest.
export function createApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  app.use(healthRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  return app;
}
