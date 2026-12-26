/**
 * The text of published policies, kept as sections (programme phase 7 D30). Read once per version: by the hourly HR job while a helper that
 * needs it is on, or when somebody asks first. The file is parsed in the résumé reader's worker, with its limits. A scan has no text and is
 * remembered as such; a file that could not be fetched is tried again.
 */
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { readHrDocumentFile } from "../hr-documents/document-store.js";
import { policyAppliesTo } from "../hr-policy-library/policy-audience.js";
import { readHrResumeLines } from "../hr-resume-text.js";
import type { HrPolicySource } from "../hr-support-prompts.js";
import { toPolicySections, type PolicySection } from "./policy-text.js";

interface CurrentPolicy {
  policyId: string;
  title: string;
  versionId: string;
}

/** Published and not archived. The privacy notice is not among them: it is text shown elsewhere, and answers nothing about rules. */
async function currentPolicies() {
  const rows = await prisma.hrCompanyPolicy.findMany({ where: { kind: "POLICY", archivedAt: null, currentVersionId: { not: null } }, select: { id: true, kind: true, title: true, currentVersionId: true, scopeEmploymentTypes: true, scopeSiteIds: true } });
  return rows.flatMap((p) => (p.currentVersionId === null ? [] : [{ ...p, policyId: p.id, versionId: p.currentVersionId }]));
}

/** The policies that apply to one person now, by the policy library's own rule. */
async function policiesFor(personId: string): Promise<CurrentPolicy[]> {
  const person = await prisma.user.findUnique({ where: { id: personId }, select: { id: true, employmentType: true, siteId: true } });
  if (!person) return [];
  return (await currentPolicies()).filter((p) => policyAppliesTo(p, person));
}

async function sectionsOfFile(documentId: string): Promise<PolicySection[]> {
  const file = await prisma.hrDocument.findUnique({ where: { id: documentId }, select: { id: true, storageKey: true, dataKeyEnc: true, sha256: true } });
  if (!file?.storageKey || !file.dataKeyEnc || !file.sha256) return [];
  const bytes = await readHrDocumentFile({ id: file.id, storageKey: file.storageKey, dataKeyEnc: file.dataKeyEnc, sha256: file.sha256 });
  try {
    return toPolicySections(await readHrResumeLines(bytes));
  } catch (error) {
    // No text in it: a scan, a picture, or too large to read.
    if (error instanceof AppError && error.code === "HR_RESUME_UNREADABLE") return [];
    throw error;
  } finally {
    bytes.fill(0);
  }
}

async function readVersion({ policyId, versionId }: CurrentPolicy): Promise<void> {
  const version = await prisma.hrCompanyPolicyVersion.findUnique({ where: { id: versionId }, select: { documentId: true } });
  const sections = version?.documentId ? await sectionsOfFile(version.documentId) : [];
  try {
    await prisma.$transaction(async (tx) => {
      // The key first: a second reader of the same version stops here.
      await tx.hrPolicyText.create({ data: { versionId, status: sections.length > 0 ? "READY" : "NO_TEXT" }, select: { versionId: true } });
      await tx.hrPolicySection.createMany({ data: sections.map((s, i) => ({ policyId, versionId, seq: i + 1, heading: s.heading, page: s.page, text: s.text })) });
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
}

/** Reads up to `most` versions that nobody has read yet. Never throws: a file that cannot be read now waits. */
async function readMissing(policies: readonly CurrentPolicy[], most: number): Promise<number> {
  const known = new Set((await prisma.hrPolicyText.findMany({ where: { versionId: { in: policies.map((p) => p.versionId) } }, select: { versionId: true } })).map((t) => t.versionId));
  let read = 0;
  await forEachInOrder(policies.filter((p) => !known.has(p.versionId)).slice(0, most), async (policy) => {
    try {
      await readVersion(policy);
      read += 1;
    } catch (error) {
      console.error(`[hr-support-ai] a policy could not be read: ${errorCodeOf(error)}`);
    }
  });
  return read;
}

const READ_AT_ONCE = 3;
const READ_BY_JOB = 20;

/** For the hourly HR job. */
export const readNewPolicies = async (): Promise<number> => readMissing(await currentPolicies(), READ_BY_JOB);

/** Every section of the policies that apply to this person. */
export async function policySourcesFor(personId: string): Promise<HrPolicySource[]> {
  const policies = await policiesFor(personId);
  if (policies.length === 0) return [];
  await readMissing(policies, READ_AT_ONCE);
  const versionIds = policies.map((p) => p.versionId);
  const [sections, versions] = await Promise.all([
    prisma.hrPolicySection.findMany({ where: { versionId: { in: versionIds } }, orderBy: [{ policyId: "asc" }, { seq: "asc" }], select: { policyId: true, versionId: true, heading: true, page: true, text: true } }),
    prisma.hrCompanyPolicyVersion.findMany({ where: { id: { in: versionIds } }, select: { id: true, number: true } })
  ]);
  return sections.map((s) => ({ ...s, policyTitle: policies.find((p) => p.versionId === s.versionId)?.title ?? "", version: versions.find((v) => v.id === s.versionId)?.number ?? 0 }));
}
