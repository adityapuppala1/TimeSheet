/**
 * WHAT: HRMS round 3, phase 3: a reviewed policy draft becomes the policy's next version.
 *
 *   publishHrPolicyDraftVersion  POST /hr/policies/:policyId/versions/draft   JSON { sections, changeNote? }
 *
 * hr:config and the documents module (403 HR_POLICY_FORBIDDEN). The draft (@timesheet/shared hrms-policy-drafts.ts) is
 * rendered to a PDF (pdfkit, the house style) and handed to the existing publishHrPolicyVersion: the same pipeline, scanner,
 * quota, audit and acceptance tracking as an uploaded file. Nothing AI is imported here (plan 3b D18); the AI draft is
 * services/company-policy-draft.service.ts, which reads only the uploaded file.
 */
import PDFDocument from "pdfkit";
import { HR_POLICY_SECTION_KEYS, HR_POLICY_SECTION_TITLES, hrPolicyDraftPublishSchema, permissions, type HrPolicyDetailView, type HrPolicyDraftSections } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import type { HrActor } from "../hr-change/registry.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { BOLD, DOCUMENT_GEOMETRY, INK, createPdfKit } from "../pdf-kit.js";
import { getHrPolicy, publishHrPolicyVersion } from "./policy.service.js";
import { pdfTurn } from "../../utils/pdf-turn.js";

const writeForbidden = () => new AppError(403, "You can't change HR policies.", { code: "HR_POLICY_FORBIDDEN" });

async function gate(actor: HrActor): Promise<void> {
  if (!actor.permissions.includes(permissions.HR_CONFIG)) throw writeForbidden();
  await assertHrmsModuleEnabled("documents");
}

const kit = createPdfKit(DOCUMENT_GEOMETRY);

/** The reviewed draft as a PDF in the house style. Empty sections are left out. `compress: false` only for tests. */
export function renderHrPolicyDraftPdf(title: string, sections: HrPolicyDraftSections, opts: { compress?: boolean } = {}): Promise<Buffer> {
  return pdfTurn(() => new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, bufferPages: true, compress: opts.compress ?? true, info: { Title: title, Author: "TimeSphere" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.font(BOLD).fontSize(18).fillColor(INK).text(title, DOCUMENT_GEOMETRY.left, DOCUMENT_GEOMETRY.top, { width: kit.width });
    doc.moveDown(0.3);
    for (const key of HR_POLICY_SECTION_KEYS) {
      const body = sections[key].trim();
      if (!body) continue;
      kit.sectionHeading(doc, HR_POLICY_SECTION_TITLES[key]);
      const lines = body.split("\n");
      let bullets: string[] = [];
      const flush = () => {
        if (bullets.length) kit.bulletList(doc, bullets);
        bullets = [];
      };
      for (const line of lines) {
        const t = line.trim();
        if (t.startsWith("- ")) bullets.push(t.slice(2));
        else {
          flush();
          if (t) kit.paragraph(doc, t);
        }
      }
      flush();
    }
    kit.decoratePages(doc, { headerText: title, footer: (page, total) => [{ left: "TimeSphere", right: `Page ${page} of ${total}` }] });
    doc.end();
  }));
}

/** The reviewed draft becomes the policy's next version through the existing publish (scanner, quota, audit, acceptance). */
export async function publishHrPolicyDraftVersion(actor: HrActor, policyId: string, body: unknown): Promise<HrPolicyDetailView> {
  await gate(actor);
  const { sections, changeNote } = hrPolicyDraftPublishSchema.parse(body);
  // The title for the PDF; unknown ids are the usual 404 (publish re-checks kind and archive under its lock).
  const { title } = await getHrPolicy(actor, policyId);
  const pdf = await renderHrPolicyDraftPdf(title, sections);
  return publishHrPolicyVersion(actor, policyId, { buffer: pdf, originalName: "policy.pdf", fields: changeNote ? { changeNote } : {} });
}
