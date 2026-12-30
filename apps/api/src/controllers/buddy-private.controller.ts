/**
 * Private chat, /api/buddy/private (services/buddy/private/): the door that every route behind it goes through, and what a browser asks first.
 *
 *   GET /state               mode and reason, own devices, whether this browser is one, whether something waits
 *
 * Devices and keys are in buddy-private-devices.controller.ts, chats and messages in buddy-private-messages.controller.ts, reports in
 * buddy-private-reports.controller.ts. All of them are mounted here, behind the door (middleware/buddy-private-door.ts), so none can forget it.
 */
import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { answerPrivate, privateDoor, privateReader } from "../middleware/buddy-private-door.js";
import { getPrivateState } from "../services/buddy/private/state.js";
import { buddyPrivateDevicesRouter } from "./buddy-private-devices.controller.js";
import { buddyPrivateMessagesRouter } from "./buddy-private-messages.controller.js";
import { buddyPrivateReportsRouter } from "./buddy-private-reports.controller.js";

export const buddyPrivateRouter = Router();
buddyPrivateRouter.use(requireAuth, privateDoor);

buddyPrivateRouter.get("/state", async (_req, res) => answerPrivate(res, await getPrivateState(privateReader(res))));

buddyPrivateRouter.use(buddyPrivateDevicesRouter);
buddyPrivateRouter.use(buddyPrivateMessagesRouter);
buddyPrivateRouter.use(buddyPrivateReportsRouter);
