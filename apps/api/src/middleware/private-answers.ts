import type { RequestHandler } from "express";

/**
 * What the API answers belongs to the person who asked: no proxy on the way may keep it, and the browser asks again each time
 * (with the ETag, so an unchanged answer stays cheap). A route that wants something stricter, or a public picture, sets its own
 * header after this one.
 */
export const privateAnswers: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-cache");
  next();
};
