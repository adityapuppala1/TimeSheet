/**
 * "Test connection (no real service)": one per kind, so the whole way can be tried without a contract. It answers from here, sends
 * nothing to anybody, and is offered only to the workspaces that HR_TEST_CONNECTIONS names (registry.ts). With an address it also makes a real
 * call there, holding only an id and the step, so that time limits, tries and refusals can be seen.
 */
import type { HrServiceField, HrServiceKind } from "@timesheet/shared";
import { renderHrOfferLetter } from "../hr-offers/letter-pdf.js";
import { callHrService } from "./outbound.js";
import { HrServiceFailure, sha256, verifyHrServiceMessage, type HrIncomingApplication, type HrServiceProvider, type HrServiceState, type HrServiceValues } from "./provider.js";

export const HR_TEST_PROVIDER = "TEST";
const NAME = "Test connection (no real service)";

const ANSWERS: Record<HrServiceKind, Array<{ value: string; label: string }>> = {
  JOB_BOARD: [
    { value: "GOOD", label: "Puts the job online, and one made-up person applies" },
    { value: "LATER", label: "Puts the job online, and nobody applies" }
  ],
  BACKGROUND_CHECK: [
    { value: "GOOD", label: "Finishes with no concerns" },
    { value: "OTHER", label: "Finishes and needs a decision" },
    { value: "LATER", label: "Is still working on it" }
  ],
  E_SIGNATURE: [
    { value: "GOOD", label: "Comes back signed" },
    { value: "OTHER", label: "The person does not sign" },
    { value: "LATER", label: "Is still waiting for the signature" }
  ]
};
const fieldsOf = (kind: HrServiceKind): HrServiceField[] => [
  { key: "key", label: "Key", help: "Any text of 8 characters or more. A real service gives you one.", secret: true, required: true, choices: null },
  { key: "answer", label: "What the test service does", help: "", secret: false, required: true, choices: ANSWERS[kind] },
  { key: "address", label: "Address to call", help: "Optional. Each step is also sent there, without any personal data.", secret: false, required: false, address: true, choices: null }
];

async function call(values: HrServiceValues, step: string, id: string): Promise<void> {
  if ((values.key ?? "").length < 8) throw new HrServiceFailure("KEY_REFUSED", "NO", false);
  if (!values.address) return;
  await callHrService(values.address, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${values.key}`, "idempotency-key": id }, body: JSON.stringify({ step, id }) });
}

const testPdf = (what: string, text: string) => renderHrOfferLetter({ company: "Test connection", code: "TEST", what, pay: null, parts: [{ kind: "TEXT", text, filled: false }] });

const applicantOf = (externalId: string): HrIncomingApplication => ({ id: `${externalId}-1`, name: "Tara Testperson", email: `tara.${externalId.slice(-8).toLowerCase()}@example.com`, phone: "", currentTitle: "Made-up applicant", currentCompany: "Example Ltd", location: "Nowhere" });

const STATES: Record<HrServiceKind, (answer: string, externalId: string) => Promise<HrServiceState>> = {
  JOB_BOARD: async (answer, id) => ({ status: "OPEN", url: `https://jobs.example.com/${id}`, applications: answer === "GOOD" ? [applicantOf(id)] : [] }),
  BACKGROUND_CHECK: async (answer) => {
    if (answer === "LATER") return { status: "OPEN" };
    const result = answer === "GOOD" ? "CLEAR" : "CONCERN";
    return { status: "DONE", result, file: { fileName: "test-report.pdf", bytes: await testPdf("Test report", "This report comes from the test connection. Nobody was checked and it says nothing about anybody.") } };
  },
  E_SIGNATURE: async (answer) => {
    if (answer === "LATER") return { status: "OPEN" };
    if (answer === "OTHER") return { status: "DECLINED" };
    return { status: "DONE", file: { fileName: "test-signed-letter.pdf", bytes: await testPdf("Test letter", "This page stands for a signed letter. It comes from the test connection, and nobody signed anything.") } };
  }
};

export const hrTestProvider = (kind: HrServiceKind): HrServiceProvider => ({
  id: HR_TEST_PROVIDER,
  kind,
  name: NAME,
  test: true,
  fields: fieldsOf(kind),
  repeatSafe: true,
  cancelsByKey: true,
  check: (values) => call(values, "TEST", "test"),
  send: async (values, { action, onceKey, externalId, sentKey }) => {
    // The same key gives the same id, as a service that recognises a repeat would.
    const id = externalId ?? `TEST-${sha256(sentKey ?? onceKey).slice(0, 20)}`;
    await call(values, action, onceKey);
    return { externalId: id, ...(kind === "JOB_BOARD" ? { url: `https://jobs.example.com/${id}` } : {}) };
  },
  state: async (values, externalId) => {
    await call(values, "FETCH", externalId);
    return STATES[kind](values.answer, externalId);
  },
  verify: verifyHrServiceMessage
});
