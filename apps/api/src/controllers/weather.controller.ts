/**
 * The weather on Home, mounted at /api/weather.
 *
 *   POST /           { latitude, longitude } of my device, or {} for a rough place from my internet address. Answers the weather, or 204
 *   GET  /settings, PUT /settings   super admins: the switch
 *
 * POST although it only reads: a position in the address would stand in every access log on the way.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { hrRateLimitKey } from "../middleware/hr-shared-rate-limit.js";
import { saveWeatherSettings, viewWeatherSettings } from "../services/weather/settings.js";
import { weatherFor } from "../services/weather/weather.service.js";

export const weatherRouter = Router();
weatherRouter.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
weatherRouter.use(requireAuth);

/** For one person, per copy of the server. New places have a stricter limit of their own (weather.service.ts). */
export const weatherLimit = rateLimit({
  windowMs: 10 * 60_000,
  limit: 40,
  standardHeaders: true,
  keyGenerator: hrRateLimitKey("weather"),
  handler: (_req, _res, next) => next(new AppError(429, "Too many tries. Wait a few minutes and try again.", { code: "WEATHER_TOO_MANY" }))
});

weatherRouter.post("/", weatherLimit, async (req, res) => {
  const weather = await weatherFor(req.user!.id, req.body, req.ip, req.headers);
  if (weather) res.json(weather);
  else res.status(204).end();
});

weatherRouter.get("/settings", requireSuperAdmin, async (_req, res) => {
  res.json(await viewWeatherSettings());
});
weatherRouter.put("/settings", requireSuperAdmin, async (req, res) => {
  res.json(await saveWeatherSettings({ id: req.user!.id, ip: req.ip }, req.body));
});
