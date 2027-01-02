/**
 * "Decide from notifications": a push that says who asks for what, and whose button approves it.
 *
 * THE BUTTON HAS NO SIGN-IN. The service worker holds no token, so it sends a secret that came inside the push: 32 random bytes, made for one request,
 * one person and one device right before that push is sent. Only its SHA-256 is stored (PushApproval), so neither a copy of the database nor a log can approve
 * anything, and as it is found by that hash, how long a wrong one takes says nothing about a right one. No cookie is read, so there is nothing that another
 * site could borrow.
 *
 * USED ONCE: the row is deleted before anything else is looked at, and only who deleted it goes on. Two taps, or a replay, find nothing. Two devices have a
 * secret each; then the decision service lets one of them through.
 *
 * IT GIVES NO RIGHT OF ITS OWN. Whatever a push must ask before it is sent (who.ts) and a person before they decide (requests.ts) is asked again at
 * that moment: the switches, the session the device had then, the account, a closed workspace, the module, whose turn it is, what the request says
 * now. So it ends with a sign-out, a removed device, a switch, a change or a decision, even where nobody deleted the row.
 *
 * EVERY REFUSAL IS THE SAME ANSWER. Whoever holds the phone learns from the app why, after unlocking it.
 */
import { createHash, randomBytes } from "node:crypto";
import { PUSH_LIMITS, pushApproveSchema, pushRequestKinds, type PushApproveAnswer, type PushRequestKind } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext, tenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { isMaintenanceActive } from "../maintenance.service.js";
import type { PushRequest } from "./hook.js";
import { pushKeys } from "./keys.js";
import { waitingRequest } from "./requests.js";
import { mayDecideFromPush } from "./settings.js";
import { devicesNow, type PushDeviceRow } from "./who.js";
import { requestWords, type PushWords } from "./words.js";

const hashOf = (secret: string): string => createHash("sha256").update(secret).digest("hex");

/** One push holds one: a second try for the same request ends the secret of the first. */
async function makeSecret(device: PushDeviceRow, { kind, id }: PushRequest, requestHash: string, now: Date): Promise<string> {
  const secret = randomBytes(32).toString("base64url");
  const data = { secretHash: hashOf(secret), userId: device.userId, sessionId: device.sessionId, requestHash, createdAt: now, expiresAt: new Date(now.getTime() + PUSH_LIMITS.approveHours * 3_600_000) };
  await prisma.pushApproval.upsert({ where: { deviceId_kind_requestId: { deviceId: device.id, kind, requestId: id } }, create: { ...data, deviceId: device.id, kind, requestId: id }, update: data, select: { id: true } });
  return secret;
}

/** null: this person is told as always, that there is news. Also when anything here fails. */
export async function newsOfRequest(device: PushDeviceRow, request: PushRequest, noticeId: string, now = new Date()): Promise<PushWords | null> {
  try {
    if (!(await mayDecideFromPush(device.userId))) return null;
    const waiting = await waitingRequest(request.kind, request.id, device.userId);
    if (!waiting) return null;
    return requestWords(waiting, noticeId, waiting.clear ? await makeSecret(device, request, waiting.hash, now) : null);
  } catch (error) {
    if (!(error instanceof AppError)) console.warn(`[push] a request is told without its words: ${errorCodeOf(error)}`);
    return null;
  }
}

const notApproved = () => new AppError(409, "This could not be approved from here. Open it in the app.", { code: "PUSH_NOT_APPROVED" });

const ROW = { id: true, userId: true, deviceId: true, sessionId: true, kind: true, requestId: true, requestHash: true, expiresAt: true } satisfies Prisma.PushApprovalSelect;

/** Takes the secret out of use, whatever comes after. null: there is none, or somebody else was first. */
async function claim(secret: string) {
  const row = await prisma.pushApproval.findUnique({ where: { secretHash: hashOf(secret) }, select: ROW });
  if (!row || (await prisma.pushApproval.deleteMany({ where: { id: row.id, secretHash: hashOf(secret) } })).count !== 1) return null;
  return row;
}

async function approveNow(body: unknown, now: Date): Promise<void> {
  const asked = pushApproveSchema.safeParse(body);
  const row = asked.success && pushKeys() ? await claim(asked.data.secret) : null;
  const kind = pushRequestKinds.find((k) => k === row?.kind);
  if (!row || !kind || row.deviceId !== asked.data!.device || row.expiresAt <= now) throw notApproved();
  if (await closedFor(row.userId)) throw notApproved();
  const [device] = await devicesNow({ deviceId: row.deviceId }, now);
  // The same device after another sign-in, also of the same person, is not the one it was made for.
  if (device?.userId !== row.userId || device.sessionId !== row.sessionId || !(await mayDecideFromPush(row.userId))) throw notApproved();
  await runAs(row, kind);
  // The other devices of this person, and other people who were asked as well. Decided is decided, so a failure here is not one of the approval.
  await prisma.pushApproval.deleteMany({ where: { kind, requestId: row.requestId } }).catch(() => undefined);
}

async function runAs(row: { userId: string; deviceId: string; sessionId: string; requestId: string; requestHash: string }, kind: PushRequestKind): Promise<void> {
  const device = await prisma.pushDevice.findUnique({ where: { id: row.deviceId }, select: { name: true } });
  const by = { userId: row.userId, label: `notification: ${device?.name ?? "a device"}`.slice(0, 120) };
  await tenantContext.run({ ...requireTenantContext(), session: { userId: row.userId, id: row.sessionId }, pressed: by }, async () => {
    const waiting = await waitingRequest(kind, row.requestId, row.userId);
    if (!waiting?.clear || waiting.hash !== row.requestHash) throw notApproved();
    await waiting.approve();
  });
}

/** As middleware/auth.ts: a closed workspace is open to its super admins only. */
async function closedFor(userId: string): Promise<boolean> {
  if (!(await isMaintenanceActive())) return false;
  return (await prisma.user.findUnique({ where: { id: userId }, select: { role: { select: { name: true } } } }))?.role.name !== "SUPER_ADMIN";
}

export async function approveFromPush(body: unknown, now = new Date()): Promise<PushApproveAnswer> {
  try {
    await approveNow(body, now);
    return { result: "APPROVED" };
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) throw notApproved();
    // Not "refused": it may have been decided before something failed. The code only, as the rest could name the person or the request.
    console.error(`[push] an approval from a notification failed: ${errorCodeOf(error)}`);
    throw new AppError(500, "Something went wrong. Open the request in the app to see whether it is approved.", { code: "PUSH_APPROVE_FAILED" });
  }
}
