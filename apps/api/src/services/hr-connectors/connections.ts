/**
 * The connected service of each kind: its keys sealed with the HR key ring and never answered, a test, a log without personal data.
 * A super admin connects, changes and disconnects; an HR Admin reads the state and the log (the routes decide).
 */
import { randomBytes } from "node:crypto";
import {
  canChangeHrReachSettings,
  HR_SERVICE_ERRORS,
  HR_SERVICE_PATHS,
  hrServiceConnectSchema,
  hrServiceDisconnectSchema,
  hrServiceKinds,
  hrServiceStepSchema,
  type HrServiceConnectionView,
  type HrServiceErrorCode,
  type HrServiceKind,
  type HrServiceLeft,
  type HrServiceLogRow,
  type HrServiceSetup,
  type HrServiceSetupSaved
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { auditTx } from "../audit.service.js";
import { hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrKeysReady, openHrText, sealHrText } from "../hr-support/seal.js";
import { tenantBaseUrl } from "../workspace-directory.service.js";
import { addHrServiceEvent, HR_SERVICE_CONNECTION, hrServiceChanged, hrServiceInvalid, hrServiceNotFound, type HrServiceActor, type Tx } from "./core.js";
import { hrCandidateNotice } from "./first-contact.js";
import { askAgainTx, hrServiceLeftovers, leaveBehindTx, markHrLeftoverDone, settleAccountTx } from "./leftovers.js";
import { HrServiceFailure, type HrServiceProvider, type HrServiceValues } from "./provider.js";
import { HR_SERVICE_VENDORS, hrServiceProvider, hrServiceProviders } from "./registry.js";

const OPEN = { in: ["WAITING", "OPEN"] };
const textsOf = (value: unknown): HrServiceValues => Object.fromEntries(Object.entries((value ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
const newSecret = () => randomBytes(32).toString("base64url");

/* ---------- For the calls and the messages ---------- */

export interface OpenHrConnection {
  provider: HrServiceProvider;
  values: HrServiceValues;
  webhookSecret: string;
}
/** null: nothing is connected, or this server no longer offers it. */
export async function openHrConnection(kind: HrServiceKind): Promise<OpenHrConnection | null> {
  const row = await prisma.hrServiceConnection.findUnique({ where: { id: kind }, omit: { secretsEnc: false, webhookSecretEnc: false } });
  const provider = row && hrServiceProvider(kind, row.provider);
  if (!row || !provider) return null;
  const secrets = JSON.parse(openHrText(HR_SERVICE_CONNECTION, kind, "secrets", row.secretsEnc) ?? "{}") as HrServiceValues;
  return { provider, values: { ...textsOf(row.config), ...secrets }, webhookSecret: openHrText(HR_SERVICE_CONNECTION, kind, "webhookSecret", row.webhookSecretEnc) ?? "" };
}
/** The same without opening a key: what a panel needs to know. */
export async function connectedHrService(kind: HrServiceKind): Promise<{ id: string; name: string; test: boolean } | null> {
  const row = await prisma.hrServiceConnection.findUnique({ where: { id: kind }, select: { provider: true } });
  const provider = row && hrServiceProvider(kind, row.provider);
  return provider ? { id: provider.id, name: provider.name, test: provider.test } : null;
}

/* ---------- What the settings show ---------- */

/** An error code of ours, or null for anything else a row could hold. */
export const errorCodeOfRow = (code: string | null): HrServiceErrorCode | null => (code !== null && Object.hasOwn(HR_SERVICE_ERRORS, code) ? (code as HrServiceErrorCode) : null);
const webhookUrlOf = (kind: HrServiceKind) => `${tenantBaseUrl()}/api/hr-services/webhook/${encodeURIComponent(requireTenantContext().orgSlug)}/${HR_SERVICE_PATHS[kind]}`;

export async function getHrServiceSetup(actor: HrServiceActor): Promise<HrServiceSetup> {
  const rows = await prisma.hrServiceConnection.findMany({ omit: { secretsEnc: false } });
  const people = await loadHrOrgPeople(prisma, rows.map((r) => r.connectedById));
  const kinds = [];
  for (const kind of hrServiceKinds) {
    const row = rows.find((r) => r.id === kind);
    kinds.push({
      kind,
      connection: row ? await viewOf(kind, row, people) : null,
      providers: hrServiceProviders(kind).map(({ id, name, fields }) => ({ id, name, fields })),
      vendors: HR_SERVICE_VENDORS[kind]
    });
  }
  const noticeMissing = rows.some((r) => r.id === "JOB_BOARD") && (await hrCandidateNotice()) === null;
  return { kinds, left: await hrServiceLeftovers(), noticeMissing, can: { change: canChangeHrReachSettings(actor) } };
}

/** What is still to be deleted at a service: also while the module is off, because it is still there. */
export const getHrServiceLeft = async (): Promise<HrServiceLeft> => ({ left: await hrServiceLeftovers() });

/** Deleted at the service by a person. */
export async function finishHrServiceLeftover(actor: HrServiceActor, id: string): Promise<HrServiceLeft> {
  await markHrLeftoverDone(actor, id);
  return getHrServiceLeft();
}

type ConnectionRow = Awaited<ReturnType<typeof prisma.hrServiceConnection.findMany<{ omit: { secretsEnc: false } }>>>[number];
async function viewOf(kind: HrServiceKind, row: ConnectionRow, people: Awaited<ReturnType<typeof loadHrOrgPeople>>): Promise<HrServiceConnectionView> {
  const provider = hrServiceProvider(kind, row.provider);
  const secrets = provider?.fields.filter((f) => f.secret).map((f) => f.key) ?? [];
  return {
    provider: row.provider,
    name: provider?.name ?? "A service this server no longer offers",
    test: provider?.test ?? false,
    connectedAt: row.connectedAt.toISOString(),
    connectedBy: hrOrgPersonOf(people, row.connectedById),
    testedAt: row.testedAt?.toISOString() ?? null,
    testCode: row.testCode === "OK" ? "OK" : errorCodeOfRow(row.testCode),
    values: textsOf(row.config),
    secretsSet: row.secretsEnc === null ? [] : secrets,
    working: provider !== null,
    open: await prisma.hrServiceRequest.count({ where: { kind, provider: row.provider, status: OPEN } }),
    webhookUrl: webhookUrlOf(kind),
    version: row.version
  };
}

/** Of one kind, the newest first. Codes only: no name, no address, no text of the service. */
export async function getHrServiceLog(kind: HrServiceKind): Promise<HrServiceLogRow[]> {
  const rows = await prisma.hrServiceEvent.findMany({ where: { kind }, orderBy: [{ at: "desc" }, { id: "desc" }], take: 100, select: { id: true, at: true, direction: true, action: true, outcome: true, code: true } });
  return rows.map((r) => ({ ...r, at: r.at.toISOString(), code: errorCodeOfRow(r.code) }) as HrServiceLogRow);
}

/* ---------- Connecting ---------- */

async function lockConnection(tx: Tx, kind: HrServiceKind, seen: number) {
  await tx.$queryRaw`SELECT id FROM \`HrServiceConnection\` WHERE id = ${kind} FOR UPDATE`;
  const row = await tx.hrServiceConnection.findUnique({ where: { id: kind }, omit: { secretsEnc: false } });
  if ((row?.version ?? 0) !== seen) throw hrServiceChanged();
  return row;
}

/** A stored key goes only where it went before: whoever changes the address has to know the key. */
function assertKeyTypedForNewAddress({ fields }: HrServiceProvider, typed: HrServiceValues, stored: HrServiceValues): void {
  const moved = fields.some((f) => f.address && (typed[f.key] ?? "") !== (stored[f.key] ?? ""));
  const missing = moved ? fields.find((f) => f.secret && !typed[f.key] && stored[f.key]) : undefined;
  if (missing) throw hrServiceInvalid(`The address is a new one, so type "${missing.label}" again.`);
}

/** What was typed, by the fields of the service, with a stored secret where one was left empty. */
function splitValues(provider: HrServiceProvider, typed: HrServiceValues, stored: HrServiceValues): { secrets: HrServiceValues; config: HrServiceValues } {
  if (Object.keys(typed).some((key) => !provider.fields.some((f) => f.key === key))) throw hrServiceInvalid("Check the details of the service.");
  assertKeyTypedForNewAddress(provider, typed, stored);
  const [secrets, config]: [HrServiceValues, HrServiceValues] = [{}, {}];
  for (const field of provider.fields) {
    const value = typed[field.key] || (field.secret ? (stored[field.key] ?? "") : "");
    if (field.required && value === "") throw hrServiceInvalid(`Fill in "${field.label}".`);
    if (field.choices && value !== "" && !field.choices.some((c) => c.value === value)) throw hrServiceInvalid(`Choose one of the answers for "${field.label}".`);
    (field.secret ? secrets : config)[field.key] = value;
  }
  return { secrets, config };
}

/** Connects, or changes the details of the connected one. Another service starts with a new signing key, shown once. */
export async function connectHrService(actor: HrServiceActor, kind: HrServiceKind, body: unknown): Promise<HrServiceSetupSaved> {
  const input = hrServiceConnectSchema.parse(body);
  const provider = hrServiceProvider(kind, input.provider);
  if (!provider) throw hrServiceInvalid("This service can't be connected here.");
  assertHrKeysReady();
  const now = new Date();
  const webhookSecret = await hrOrgTransaction(async (tx) => {
    const row = await lockConnection(tx, kind, input.version);
    const same = row?.provider === provider.id;
    if (row && !same) await leaveBehindTx(tx, kind, row.provider, input.leaveBehind === true);
    const stored = same ? { ...textsOf(row.config), ...(JSON.parse(openHrText(HR_SERVICE_CONNECTION, kind, "secrets", row.secretsEnc) ?? "{}") as HrServiceValues) } : {};
    const { secrets, config } = splitValues(provider, input.values, stored);
    if (Object.entries(secrets).some(([key, value]) => value !== stored[key])) await settleAccountTx(tx, kind, provider.id, input.sameAccount);
    const secret = same ? null : newSecret();
    const data = {
      provider: provider.id,
      config,
      secretsEnc: sealHrText(HR_SERVICE_CONNECTION, kind, "secrets", JSON.stringify(secrets)),
      testedAt: null,
      testCode: null,
      ...(secret === null ? {} : { webhookSecretEnc: sealHrText(HR_SERVICE_CONNECTION, kind, "webhookSecret", secret), connectedAt: now, connectedById: actor.id })
    };
    await tx.hrServiceConnection.upsert({ where: { id: kind }, create: { id: kind, connectedAt: now, connectedById: actor.id, ...data }, update: { ...data, version: { increment: 1 } }, select: { id: true } });
    await askAgainTx(tx, kind, provider.id, now);
    await addHrServiceEvent(tx, { kind, direction: "HERE", action: same ? "CHANGED" : "CONNECTED", byId: actor.id });
    const changed = provider.fields.map((f) => f.key).filter((key) => (input.values[key] ?? "") !== "");
    await auditTx(tx, actor.id, same ? "hr.service_changed" : "hr.service_connected", HR_SERVICE_CONNECTION, kind, { kind, provider: provider.id, fields: changed, sameAccount: input.sameAccount ?? null }, ipOf(actor));
    return secret;
  });
  await tryConnection(actor, kind);
  return { setup: await getHrServiceSetup(actor), webhookSecret };
}

/** The answer of the service as a code, kept with the connection. */
async function tryConnection(actor: HrServiceActor, kind: HrServiceKind): Promise<void> {
  const connection = await openHrConnection(kind);
  let code: "OK" | HrServiceErrorCode = "OK";
  if (!connection) code = "DISCONNECTED";
  else {
    try {
      await connection.provider.check(connection.values);
    } catch (error) {
      code = error instanceof HrServiceFailure ? error.code : "FAULT";
    }
  }
  await prisma.hrServiceConnection.updateMany({ where: { id: kind }, data: { testedAt: new Date(), testCode: code } });
  await addHrServiceEvent(prisma, { kind, direction: "OUT", action: "TEST", outcome: code === "OK" ? "OK" : "FAILED", code: code === "OK" ? null : code, byId: actor.id });
}

export async function testHrService(actor: HrServiceActor, kind: HrServiceKind): Promise<HrServiceSetup> {
  if ((await prisma.hrServiceConnection.count({ where: { id: kind } })) === 0) throw hrServiceNotFound();
  await tryConnection(actor, kind);
  return getHrServiceSetup(actor);
}

/** For a signing key that got lost or out. The old one stops at once. */
export async function renewHrServiceSecret(actor: HrServiceActor, kind: HrServiceKind, body: unknown): Promise<HrServiceSetupSaved> {
  const { version } = hrServiceStepSchema.parse(body);
  assertHrKeysReady();
  const webhookSecret = newSecret();
  await hrOrgTransaction(async (tx) => {
    if (!(await lockConnection(tx, kind, version))) throw hrServiceNotFound();
    await tx.hrServiceConnection.update({ where: { id: kind }, data: { webhookSecretEnc: sealHrText(HR_SERVICE_CONNECTION, kind, "webhookSecret", webhookSecret), version: { increment: 1 } }, select: { id: true } });
    await addHrServiceEvent(tx, { kind, direction: "HERE", action: "NEW_SECRET", byId: actor.id });
    await auditTx(tx, actor.id, "hr.service_secret_renewed", HR_SERVICE_CONNECTION, kind, { kind }, ipOf(actor));
  });
  return { setup: await getHrServiceSetup(actor), webhookSecret };
}

/**
 * The keys go. What is still with the service stays on its page and is followed by hand; what had not left is not sent. What it still has
 * to delete is refused first, and with `leaveBehind` stays on the list for a person (leftovers.ts).
 */
export async function disconnectHrService(actor: HrServiceActor, kind: HrServiceKind, body: unknown): Promise<HrServiceSetup> {
  const { version, leaveBehind } = hrServiceDisconnectSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockConnection(tx, kind, version);
    if (!row) throw hrServiceNotFound();
    const left = await leaveBehindTx(tx, kind, row.provider, leaveBehind === true);
    await tx.hrServiceConnection.delete({ where: { id: kind } });
    await tx.hrServiceTask.updateMany({ where: { kind, status: "WAITING" }, data: { status: "FAILED", errorCode: "DISCONNECTED", doneAt: new Date() } });
    await tx.hrServiceRequest.updateMany({ where: { kind, provider: row.provider, status: "WAITING" }, data: { status: "FAILED", errorCode: "DISCONNECTED", openKey: null, version: { increment: 1 } } });
    await addHrServiceEvent(tx, { kind, direction: "HERE", action: "DISCONNECTED", byId: actor.id });
    await auditTx(tx, actor.id, "hr.service_disconnected", HR_SERVICE_CONNECTION, kind, { kind, provider: row.provider, leftToDelete: left }, ipOf(actor));
  });
  return getHrServiceSetup(actor);
}
