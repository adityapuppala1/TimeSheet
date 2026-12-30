/**
 * The server's half of the key that opens what a device stored in its browser. Alone it opens nothing. It is sealed with the workspace's key, and gone for good
 * once the device is removed: what is stored there stays shut.
 *
 * WHO GETS IT: a living session of this person, signed in with "Remember me", in the browser the device was set up in, for a device that waits or is active. Asked
 * again at every opening, and also while Private chat is stopped, because what is on a device can still be read then.
 *
 * THE ONLY FILE THAT READS THE COLUMN (tests/unit/buddy-private.test.ts).
 */
import { buddyPrivateShareSchema, type BuddyPrivateShare } from "@timesheet/shared";
import { BuddyKey, openPrivateShare, sealPrivateShare } from "../../../utils/buddy-crypto.js";
import type { BuddyPrivateCaller } from "../gate.js";
import type { BuddyDb } from "../tx.js";
import { onThisDevice } from "./rows.js";

type Owner = Pick<BuddyPrivateCaller, "id" | "orgId" | "workspaceKey">;

/** As the browser gets it: base64 without "=". */
const asText = (share: BuddyKey): string => BuddyKey.bytesOf(share).toString("base64").replaceAll("=", "");

/** For a new device: the half, and as it is stored. */
export function makeShare(me: Owner, deviceId: string): { share: string; sealed: string } {
  const half = BuddyKey.random();
  return { share: asText(half), sealed: sealPrivateShare(half, { orgId: me.orgId, userId: me.id, deviceId }, me.workspaceKey) };
}

/** Of a device whose row is locked and that is not removed. */
export async function readShare(tx: BuddyDb, me: Owner, deviceId: string): Promise<BuddyPrivateShare> {
  const { shareEnc } = await tx.buddyPrivateDevice.findUniqueOrThrow({ where: { id: deviceId }, select: { shareEnc: true } });
  if (shareEnc === null) throw new Error("A device of Private chat has no share.");
  return { deviceId, share: asText(openPrivateShare(shareEnc, { orgId: me.orgId, userId: me.id, deviceId }, me.workspaceKey)) };
}

/** POST /devices/here/share. This is what "opened" means in the list of devices. */
export function giveShare(me: BuddyPrivateCaller, body: unknown): Promise<BuddyPrivateShare> {
  buddyPrivateShareSchema.parse(body);
  return onThisDevice(
    me,
    async ({ tx, device }) => {
      const share = await readShare(tx, me, device.id);
      await tx.buddyPrivateDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date() }, select: { id: true } });
      return share;
    },
    true
  );
}
