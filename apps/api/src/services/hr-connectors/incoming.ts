/**
 * A message of a connected service: "something changed with this item". Its signature is checked over the bytes as they arrived, it is
 * taken once, and nothing in it is believed: the item is asked for at the service again, with our own key (outbox.ts, FETCH). So a message
 * can never carry a result, a file or a person in.
 *
 * EVERY REFUSAL IS THE SAME 404: no such workspace, module off, nothing connected, a wrong or old signature. The log says once an hour
 * that messages were refused.
 */
import type { HrServiceKind } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { openHrConnection } from "./connections.js";
import { hrServiceNotFound } from "./core.js";
import { sha256, type HrServiceMessage } from "./provider.js";
import { queueHrServiceTx } from "./queue.js";

const HOUR_MS = 3_600_000;

async function refuse(kind: HrServiceKind, now: Date): Promise<never> {
  const deliveryKey = `refused:${kind}:${Math.floor(now.getTime() / HOUR_MS)}`;
  await prisma.hrServiceEvent.createMany({ data: [{ kind, direction: "IN", action: "MESSAGE", outcome: "REFUSED", deliveryKey, at: now }], skipDuplicates: true });
  throw hrServiceNotFound();
}

/** The id of the item to ask about, or null when there is nothing to do: a repeat, or something we never sent. */
export async function takeHrServiceMessage(kind: HrServiceKind, message: Pick<HrServiceMessage, "headers" | "raw">, now: Date = new Date()): Promise<string | null> {
  if (!(await isHrmsModuleOn("connectors"))) throw hrServiceNotFound();
  const connection = await openHrConnection(kind);
  if (!connection) throw hrServiceNotFound();
  const { provider, webhookSecret } = connection;
  const said = webhookSecret === "" ? null : provider.verify({ ...message, secret: webhookSecret, now });
  if (!said) return refuse(kind, now);
  const row = await prisma.hrServiceRequest.findFirst({ where: { kind, provider: provider.id, externalId: said.externalId }, select: { id: true, kind: true, status: true } });
  const deliveryKey = `in:${kind}:${sha256([provider.id, said.deliveryId].join(":"))}`;
  return hrOrgTransaction(async (tx) => {
    // The message and the call it asks for are kept together, so a repeat of a message that was lost half way is not dropped.
    const { count } = await tx.hrServiceEvent.createMany({ data: [{ kind, requestId: row?.id ?? null, direction: "IN", action: "MESSAGE", outcome: "OK", deliveryKey, at: now }], skipDuplicates: true });
    if (count === 0 || row?.status !== "OPEN") return null;
    await queueHrServiceTx(tx, row, "FETCH", `message-${deliveryKey.slice(-32)}`, now);
    return row.id;
  });
}
