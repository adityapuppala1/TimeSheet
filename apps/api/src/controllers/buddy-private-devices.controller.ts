/**
 * Private chat, devices and keys, and whom one may write to. Mounted behind the door (buddy-private.controller.ts).
 *
 *   POST   /devices                set up here, or ask to join
 *   DELETE /devices/:id            remove, or refuse one that waits
 *   POST   /devices/:id/approve    the main device's signature for a new one
 *   POST   /devices/here/share     the server's half of the storage key, for this browser alone
 *   POST   /start-again            remove everything, and set up here
 *   POST   /keys/upload, /keys/query, /keys/claim, /keys/identity, /keys/signatures    what the library sends
 *   GET    /events/:userId         changes of keys, of yourself or a contact
 *   GET    /people                 for the picker
 *
 * WHILE IT IS STOPPED what is on a device can still be read. So taking a device away, the share, giving and asking for keys, and the events go on (privateReader).
 */
import { Router } from "express";
import { answerPrivate, privateReader, privateWriter } from "../middleware/buddy-private-door.js";
import { buddyAllowance } from "../middleware/buddy-live-allowance.js";
import { addDevice, approveDevice, removeDevice, startAgain } from "../services/buddy/private/devices.js";
import { listEvents } from "../services/buddy/private/events.js";
import { claimKeys, giveIdentity, queryKeys, signIdentity, uploadKeys } from "../services/buddy/private/keys.js";
import { listPrivatePeople } from "../services/buddy/private/people.js";
import { giveShare } from "../services/buddy/private/share.js";

export const buddyPrivateDevicesRouter = Router();
export const buddyPrivateLimits = { look: buddyAllowance("buddy-private-look", 60) };
/** The library wants an object, also when there is nothing to say. */
const DONE = {};

buddyPrivateDevicesRouter.post("/devices", async (req, res) => answerPrivate(res, await addDevice(privateWriter(res), req.body ?? {}), 201));
buddyPrivateDevicesRouter.post("/start-again", async (req, res) => answerPrivate(res, await startAgain(privateWriter(res), req.body ?? {}), 201));
buddyPrivateDevicesRouter.post("/devices/here/share", async (req, res) => answerPrivate(res, await giveShare(privateReader(res), req.body ?? {})));
buddyPrivateDevicesRouter.post("/devices/:id/approve", async (req, res) => {
  await approveDevice(privateWriter(res), String(req.params.id), req.body ?? {});
  answerPrivate(res, DONE);
});
buddyPrivateDevicesRouter.delete("/devices/:id", async (req, res) => {
  await removeDevice(privateReader(res), String(req.params.id));
  res.status(204).end();
});

buddyPrivateDevicesRouter.post("/keys/upload", async (req, res) => answerPrivate(res, await uploadKeys(privateReader(res), req.body ?? {})));
buddyPrivateDevicesRouter.post("/keys/query", async (req, res) => answerPrivate(res, await queryKeys(privateReader(res), req.body ?? {})));
buddyPrivateDevicesRouter.post("/keys/claim", async (req, res) => answerPrivate(res, await claimKeys(privateWriter(res), req.body ?? {})));
buddyPrivateDevicesRouter.post("/keys/identity", async (req, res) => {
  await giveIdentity(privateWriter(res), req.body ?? {});
  answerPrivate(res, DONE);
});
buddyPrivateDevicesRouter.post("/keys/signatures", async (req, res) => {
  await signIdentity(privateWriter(res), req.body ?? {});
  answerPrivate(res, DONE);
});

buddyPrivateDevicesRouter.get("/events/:userId", buddyPrivateLimits.look, async (req, res) => answerPrivate(res, await listEvents(privateReader(res), String(req.params.userId).slice(0, 191))));
buddyPrivateDevicesRouter.get("/people", buddyPrivateLimits.look, async (req, res) => answerPrivate(res, await listPrivatePeople(privateWriter(res), req.query)));
