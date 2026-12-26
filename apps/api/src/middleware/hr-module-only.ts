/** 403 HRMS_MODULE_* on every route of a router while its module is not in the plan or switched off, its settings included. */
import type { RequestHandler } from "express";
import type { HrmsModule } from "@timesheet/shared";
import { assertHrmsModuleEnabled } from "../services/hrms-settings.service.js";

export const hrModuleOnly =
  (module: HrmsModule): RequestHandler =>
  async (_req, _res, next) => {
    try {
      await assertHrmsModuleEnabled(module);
      next();
    } catch (error) {
      next(error);
    }
  };
