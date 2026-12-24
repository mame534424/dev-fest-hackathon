import { Router, type RequestHandler } from "express";

export function createMeRouter(auth: RequestHandler): Router {
  const router = Router();

  router.get("/me", auth, (req, res) => {
    // `auth` guarantees req.user; this guard keeps the types honest.
    if (!req.user) return res.status(401).json({ error: "unauthorized" });
    const { id, firstName, language } = req.user;
    res.json({ id, firstName, language });
  });

  return router;
}
