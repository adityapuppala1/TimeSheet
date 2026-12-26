/**
 * The services that can be connected, and the vendors that cannot yet. Adding a vendor is one provider (provider.ts) and one line here,
 * once its agreement and its API papers are there: no vendor's API is guessed.
 */
import type { HrServiceKind, HrServiceVendor } from "@timesheet/shared";
import { env } from "../../config/env.js";
import { tenantContext } from "../../config/tenant-context.js";
import type { HrServiceProvider } from "./provider.js";
import { hrTestProvider } from "./test-provider.js";

/** Never by accident to a customer: only in the workspaces that whoever runs the server names in HR_TEST_CONNECTIONS. */
export function hrTestConnectionsOffered(): boolean {
  const slug = tenantContext.getStore()?.orgSlug;
  return slug !== undefined && env.HR_TEST_CONNECTIONS.includes(slug.toLowerCase());
}

export function hrServiceProviders(kind: HrServiceKind): HrServiceProvider[] {
  return hrTestConnectionsOffered() ? [hrTestProvider(kind)] : [];
}
/** null: this server does not offer it (any more), so nothing is sent and no message is accepted. */
export const hrServiceProvider = (kind: HrServiceKind, id: string): HrServiceProvider | null => hrServiceProviders(kind).find((p) => p.id === id) ?? null;

export const HR_SERVICE_VENDORS: Record<HrServiceKind, HrServiceVendor[]> = {
  JOB_BOARD: [
    { name: "Naukri", about: "Posting through their recruiter account." },
    { name: "LinkedIn", about: "Job posting for partner companies." },
    { name: "Indeed", about: "Sponsored and free postings." },
    { name: "Another job board", about: "Any board that gives its customers an API." }
  ],
  BACKGROUND_CHECK: [
    { name: "AuthBridge", about: "Identity, address, education and earlier jobs, in India." },
    { name: "SpringVerify", about: "Identity, address, education and earlier jobs, in India." },
    { name: "Another company", about: "Any company that gives its customers an API." }
  ],
  E_SIGNATURE: [
    { name: "DocuSign", about: "Signatures by email." },
    { name: "Zoho Sign", about: "Signatures by email, and Aadhaar eSign in India." },
    { name: "Leegality", about: "Aadhaar eSign and stamp paper, in India." },
    { name: "Another service", about: "Any signature service that gives its customers an API." }
  ]
};
