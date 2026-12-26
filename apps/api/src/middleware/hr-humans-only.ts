/** People only (programme phase 2 D3): an AI agent account can neither read nor act here, whatever its role grants. */
import type { RequestHandler } from "express";
import { prisma } from "../config/prisma.js";
import { AppError } from "./error.js";

export const hrHumansOnly: RequestHandler = async (req, _res, next) => {
  try {
    const human = await prisma.user.count({ where: { id: req.user?.id ?? "", isAgent: false, deletedAt: null } });
    next(human > 0 ? undefined : new AppError(403, "Forbidden"));
  } catch (error) {
    next(error);
  }
};
