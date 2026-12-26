/** Everything a joiner's page and HR's view of it are built from, read once (programme phase 5 D8 to D10). */
import type { Prisma } from "@prisma/client";
import type { HrDocumentMime, HrDocumentStatus, HrJoinerRules, HrPhotoHint, HrPortalStep } from "@timesheet/shared";
import { policyAppliesTo } from "../hr-policy-library/policy-audience.js";
import type { HrPreJoinerRow } from "../hr-pre-joiners/pre-joiner-lock.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { openHrJoinerData, type HrJoinerData } from "./secrets.js";
import { HR_JOINER_TYPE_WHERE, hrJoinerRulesOf, type HrJoiningSettings } from "./settings.js";
import { hrPortalStepsOf, type HrAskedAgain } from "./steps.js";

type Tx = Prisma.TransactionClient;

export interface HrJoinerFile {
  id: string;
  typeId: string;
  mime: HrDocumentMime;
  status: HrDocumentStatus;
  rejectReason: string | null;
  sentAt: Date;
  hints: HrPhotoHint[];
}
export interface HrJoinerAskedDocument {
  typeId: string;
  code: string | null;
  title: string;
  category: string;
  sensitive: boolean;
  notice: string | null;
  required: boolean;
  needsExpiry: boolean;
  maskedCopyOnly: boolean;
  file: HrJoinerFile | null;
}
export interface HrJoinerPolicy {
  policyId: string;
  versionId: string;
  title: string;
  body: string | null;
  documentId: string | null;
  openedAt: Date | null;
  acceptedAt: Date | null;
}
export interface HrJoinerState {
  joiner: HrPreJoinerRow;
  rules: HrJoinerRules;
  data: HrJoinerData;
  documents: HrJoinerAskedDocument[];
  policies: HrJoinerPolicy[];
  steps: HrPortalStep[];
}

const DOCUMENT = { id: true, typeId: true, mime: true, status: true, rejectReason: true, createdAt: true } as const;

/** Both the plain hints and those of AI, in the order of the contract. */
export async function hrPhotoHintsByDocument(db: Tx, documentIds: readonly string[]): Promise<Map<string, HrPhotoHint[]>> {
  const rows = await db.hrDocumentHint.findMany({ where: { documentId: { in: [...documentIds] } }, select: { documentId: true, photo: true, ai: true } });
  return new Map(rows.map((r) => [r.documentId, [...new Set([...(r.photo as HrPhotoHint[]), ...((r.ai as HrPhotoHint[] | null) ?? [])])]]));
}

/** The present files of a joiner, by type. */
async function filesOf(db: Tx, preJoinerId: string): Promise<Map<string, HrJoinerFile>> {
  const rows = await db.hrDocument.findMany({ where: { preJoinerId, userId: null, isCurrent: true, deletedAt: null, purgedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: DOCUMENT });
  const hints = await hrPhotoHintsByDocument(db, rows.map((r) => r.id));
  return new Map(rows.map(({ createdAt, ...r }) => [r.typeId, { ...r, mime: r.mime as HrDocumentMime, status: r.status as HrDocumentStatus, sentAt: createdAt, hints: hints.get(r.id) ?? [] }]));
}

export async function hrJoinerDocuments(db: Tx, preJoinerId: string, rules: HrJoinerRules): Promise<HrJoinerAskedDocument[]> {
  if (rules.documents.length === 0) return [];
  const [types, files] = await Promise.all([db.hrDocumentType.findMany({ where: { AND: [HR_JOINER_TYPE_WHERE, { id: { in: rules.documents.map((d) => d.typeId) } }] } }), filesOf(db, preJoinerId)]);
  return rules.documents.flatMap(({ typeId, required }) => {
    const type = types.find((t) => t.id === typeId);
    if (!type) return [];
    const { code, name, category, sensitive, uploadNotice, hasExpiry, maskedCopyOnly } = type;
    return [{ typeId, code, title: name, category, sensitive, notice: uploadNotice, required, needsExpiry: hasExpiry, maskedCopyOnly, file: files.get(typeId) ?? null }];
  });
}

/** The privacy notice first, then the current policies that will apply to them (D10). */
export async function hrJoinerPolicies(db: Tx, joiner: Pick<HrPreJoinerRow, "id" | "employmentType" | "siteId">): Promise<HrJoinerPolicy[]> {
  const all = await db.hrCompanyPolicy.findMany({
    where: { archivedAt: null, currentVersionId: { not: null } },
    orderBy: [{ title: "asc" }, { id: "asc" }],
    select: { id: true, kind: true, title: true, currentVersionId: true, scopeEmploymentTypes: true, scopeSiteIds: true }
  });
  const person = { id: joiner.id, employmentType: joiner.employmentType, siteId: joiner.siteId };
  const mine = all.filter((p) => policyAppliesTo(p, person)).sort((a, b) => Number(b.kind === "PRIVACY_NOTICE") - Number(a.kind === "PRIVACY_NOTICE"));
  const versionIds = mine.flatMap((p) => p.currentVersionId ?? []);
  const [versions, reads] = await Promise.all([
    db.hrCompanyPolicyVersion.findMany({ where: { id: { in: versionIds } }, select: { id: true, body: true, documentId: true } }),
    db.hrJoinerPolicyRead.findMany({ where: { preJoinerId: joiner.id, versionId: { in: versionIds } } })
  ]);
  return mine.flatMap((policy) => {
    const version = versions.find((v) => v.id === policy.currentVersionId);
    if (!version) return [];
    const read = reads.find((r) => r.versionId === version.id);
    return [{ policyId: policy.id, versionId: version.id, title: policy.title, body: version.body, documentId: version.documentId, openedAt: read?.openedAt ?? null, acceptedAt: read?.acceptedAt ?? null }];
  });
}

/** What the joiner was asked for: their own copy, or the settings before a link was made. */
export async function hrRulesOfJoiner(db: Tx, joiner: Pick<HrPreJoinerRow, "id" | "employmentType">, settings: HrJoiningSettings) {
  const portal = await db.hrJoinerPortal.findUnique({ where: { preJoinerId: joiner.id } });
  return { portal, rules: portal ? (portal.rules as unknown as HrJoinerRules) : hrJoinerRulesOf(settings, joiner.employmentType) };
}

export async function loadHrJoinerState(db: Tx, joiner: HrPreJoinerRow, settings: HrJoiningSettings): Promise<HrJoinerState> {
  const [{ portal, rules }, row, documentsOn] = [await hrRulesOfJoiner(db, joiner, settings), await db.hrJoinerDetails.findUnique({ where: { preJoinerId: joiner.id }, select: { preJoinerId: true, dataEnc: true, updatedAt: true } }), await isHrmsModuleOn("documents")];
  const data = row ? openHrJoinerData(row) : {};
  const documents = documentsOn ? await hrJoinerDocuments(db, joiner.id, rules) : [];
  const policies = documentsOn && settings.askPolicies ? await hrJoinerPolicies(db, joiner) : [];
  const accepted = policies.flatMap((p) => p.acceptedAt ?? []);
  const steps = hrPortalStepsOf({
    acceptedAt: joiner.acceptedAt,
    rules,
    data,
    again: (portal?.again as HrAskedAgain | null) ?? {},
    savedAt: row?.updatedAt ?? null,
    documents,
    policies: { asked: policies.length, accepted: accepted.length, lastAt: accepted.length > 0 ? new Date(Math.max(...accepted.map((d) => d.getTime()))) : null }
  });
  return { joiner, rules, data, documents, policies, steps };
}

