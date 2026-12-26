/**
 * HRMS round 3, phase 3: drafting a company policy in the standard layout before it becomes a version.
 *
 * - The standard layout (seven sections, in this order) every draft uses: an AI draft from an uploaded
 *   file, a starter template, or a blank start. HR reviews and edits it; the API renders it to a PDF and
 *   publishes it through the existing version path (a version is still a file, acceptance unchanged).
 * - The starter templates are STARTING POINTS to adapt, not legal advice. They live here (one source):
 *   the web prefills the draft from them, and nothing on the server stores them.
 * - The draft schema both sides parse with (strict, fixed messages that never quote the input).
 */
import { z } from "zod";
import { hrStrictObject } from "./hrms-documents.js";

export const HR_POLICY_SECTION_KEYS = ["purpose", "scope", "policy", "procedure", "responsibilities", "exceptions", "review"] as const;
export type HrPolicySectionKey = (typeof HR_POLICY_SECTION_KEYS)[number];

export const HR_POLICY_SECTION_TITLES: Record<HrPolicySectionKey, string> = {
  purpose: "Purpose",
  scope: "Scope / who it applies to",
  policy: "Policy",
  procedure: "Procedure and approvals",
  responsibilities: "Responsibilities",
  exceptions: "Exceptions",
  review: "Review and effective date"
};

/** One section's most characters. */
export const HR_POLICY_SECTION_MAX = 8000;
/** The extracted text the AI reads at most (one reading). Longer files are refused with a fixed message. */
export const HR_POLICY_DRAFT_TEXT_MAX = 24_000;

export type HrPolicyDraftSections = Record<HrPolicySectionKey, string>;

export const HR_POLICY_TEMPLATE_DISCLAIMER = "A starting point to adapt to your company and local law. It is not legal advice.";

/** Characters that hide or reorder text (the same family the other policy schemas refuse). */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const SECTION_MESSAGE = `Each section can be at most ${HR_POLICY_SECTION_MAX} characters, with no hidden formatting characters.`;
const EMPTY_MESSAGE = "Write at least one section before publishing.";
const NOTE_MESSAGE = "Enter a change note of at most 300 characters.";

const sectionText = z
  .string(SECTION_MESSAGE)
  .max(HR_POLICY_SECTION_MAX, SECTION_MESSAGE)
  .refine((s) => !HIDDEN.test(s), SECTION_MESSAGE);

const sectionsShape = Object.fromEntries(HR_POLICY_SECTION_KEYS.map((k) => [k, sectionText])) as Record<HrPolicySectionKey, typeof sectionText>;

/** POST /hr/policies/:policyId/versions/draft: the reviewed draft to render and publish as the next version. */
export const hrPolicyDraftPublishSchema: z.ZodType<{ sections: HrPolicyDraftSections; changeNote?: string }> = hrStrictObject({
  sections: hrStrictObject(sectionsShape).refine((s) => Object.values(s).some((v) => v.trim().length > 0), EMPTY_MESSAGE),
  changeNote: z
    .string(NOTE_MESSAGE)
    .trim()
    .max(300, NOTE_MESSAGE)
    .refine((s) => !HIDDEN.test(s), NOTE_MESSAGE)
    .transform((s) => (s === "" ? undefined : s))
    .optional()
}) as unknown as z.ZodType<{ sections: HrPolicyDraftSections; changeNote?: string }>;

/** POST /hr/policies/draft (multipart, one PDF or .docx file): the AI's draft, or why there is none. */
export interface HrPolicyDraftResult {
  /** false: the workspace AI is off, out of budget or could not read the file. `sections` is then blank. */
  aiUsed: boolean;
  /** Set when aiUsed is false: a fixed sentence to show. */
  message: string | null;
  /** A title the file suggests (may be empty). */
  title: string;
  sections: HrPolicyDraftSections;
  /** Sections the file did not cover ("Not found in your file"). The AI never invents them. */
  notFound: HrPolicySectionKey[];
}

export const emptyHrPolicyDraft = (): HrPolicyDraftSections =>
  Object.fromEntries(HR_POLICY_SECTION_KEYS.map((k) => [k, ""])) as HrPolicyDraftSections;

export interface HrPolicyTemplate {
  id: string;
  title: string;
  description: string;
  sections: HrPolicyDraftSections;
}

const REVIEW = "This policy takes effect on [date]. HR reviews it every year, or sooner when the law or the way we work changes. Questions go to [HR contact].";

/** Starter templates: starting points to adapt (HR_POLICY_TEMPLATE_DISCLAIMER). Square brackets mark what to fill in. */
export const HR_POLICY_TEMPLATES: readonly HrPolicyTemplate[] = [
  {
    id: "leave",
    title: "Leave policy",
    description: "Paid, sick and other leave, how to ask for it and how it is approved.",
    sections: {
      purpose: "To set out the leave [Company name] gives, so everyone can rest, recover and deal with personal matters, and teams can plan around absences.",
      scope: "All employees. Interns and contractors follow the terms of their own agreements unless stated otherwise.",
      policy:
        "- Earned / privileged leave: [n] days a year, earned [monthly / at the start of the year]. Up to [n] unused days carry forward.\n- Casual leave: [n] days a year, not carried forward.\n- Sick leave: [n] days a year. A medical certificate is needed for more than [n] days in a row.\n- Public holidays: as published in the holiday calendar each year.\n- Maternity, paternity and bereavement leave: as required by law and [any extra the company gives].",
      procedure:
        "Apply for leave in TimeSphere at least [n] working days ahead (sick leave as soon as you can). Your manager approves or declines within [n] working days. Unapproved absence may be treated as unpaid.",
      responsibilities: "Employees: plan leave early and hand over work. Managers: decide promptly and fairly. HR: keep balances correct and answer questions.",
      exceptions: "HR and the employee's manager may agree exceptions in writing, for example for emergencies.",
      review: REVIEW
    }
  },
  {
    id: "code-of-conduct",
    title: "Code of conduct",
    description: "How we expect everyone to behave at work and when representing the company.",
    sections: {
      purpose: "To describe the behaviour [Company name] expects, so we treat each other, customers and partners with respect and act with integrity.",
      scope: "Everyone who works for or with the company: employees, interns, contractors and consultants, at work, at work events and online.",
      policy:
        "- Treat everyone with respect. Harassment, bullying and discrimination are not tolerated.\n- Avoid conflicts of interest and declare any that arise.\n- Do not offer or accept bribes or improper gifts (above [amount]).\n- Protect confidential information and company property.\n- Follow the law and the company's other policies.",
      procedure: "Raise concerns with your manager, HR or [ethics contact / whistleblower channel]. Reports are handled confidentially and investigated fairly. Breaches may lead to disciplinary action, up to dismissal.",
      responsibilities: "Everyone: follow this code and speak up. Managers: lead by example and act on concerns. HR: investigate and keep records.",
      exceptions: "None. Questions about how the code applies go to HR.",
      review: REVIEW
    }
  },
  {
    id: "posh",
    title: "Prevention of sexual harassment (POSH)",
    description: "India: the Sexual Harassment of Women at Workplace (Prevention, Prohibition and Redressal) Act, 2013.",
    sections: {
      purpose:
        "To keep the workplace free from sexual harassment, and to set out how complaints are made and resolved under the Sexual Harassment of Women at Workplace (Prevention, Prohibition and Redressal) Act, 2013.",
      scope: "All employees, interns, trainees, contractors and visitors, at the workplace, at work-related places and events, and in work travel and communication. [State whether the policy is gender-neutral.]",
      policy:
        "Sexual harassment includes unwelcome physical contact, a demand or request for sexual favours, sexually coloured remarks, showing pornography, and any other unwelcome physical, verbal or non-verbal conduct of a sexual nature. It will not be tolerated. Retaliation against anyone who complains or helps an inquiry is also misconduct.",
      procedure:
        "The Internal Committee (IC) is: [presiding officer, members, external member]. A complaint is made in writing to the IC within three months of the incident (extendable by three months). The IC may try conciliation if the complainant asks, otherwise it inquires and completes the inquiry within 90 days, and reports its findings within 10 days after that. Confidentiality is kept as the Act requires.",
      responsibilities: "The company: constitute the IC, display this policy, run awareness sessions and file the annual report. The IC: handle complaints fairly and in time. Everyone: behave respectfully and cooperate with inquiries.",
      exceptions: "None.",
      review: REVIEW
    }
  },
  {
    id: "remote-hybrid",
    title: "Remote and hybrid work",
    description: "Who can work remotely, how often, and what is expected when they do.",
    sections: {
      purpose: "To let people work from home or other places where the role allows, while keeping teams connected and work secure.",
      scope: "Employees whose role their manager agrees can be done remotely. Roles that need presence on site are not covered.",
      policy:
        "- Hybrid: up to [n] days a week remote; [team days] in the office.\n- Core hours: available between [hh:mm] and [hh:mm] in your time zone.\n- Work from a safe, private place with a reliable connection.\n- Company security rules apply everywhere (see the IT and acceptable use policy).",
      procedure: "Request remote days in TimeSphere (work from home). Your manager approves them. A fully remote arrangement needs HR and manager approval in writing.",
      responsibilities: "Employees: stay reachable and protect company data. Managers: judge by results and keep the team included. IT: provide equipment and support.",
      exceptions: "Temporary arrangements (health, family needs) can be agreed with HR.",
      review: REVIEW
    }
  },
  {
    id: "it-acceptable-use",
    title: "IT and acceptable use",
    description: "How company devices, accounts, data and the internet may be used.",
    sections: {
      purpose: "To protect the company's systems and data, and the people who use them, by setting clear rules for IT use.",
      scope: "Everyone with a company account or device, and any personal device used for company work.",
      policy:
        "- Keep passwords private and turn on multi-factor sign-in.\n- Use only approved software and cloud services for company data.\n- Do not share confidential data outside the company without approval.\n- Personal use is allowed if it is limited and lawful.\n- Report lost devices and suspected security incidents straight away to [IT contact].",
      procedure: "Request software or access through [IT channel]. IT may monitor company systems to keep them secure, as allowed by law. Access is removed when someone leaves.",
      responsibilities: "Everyone: follow these rules and report problems. Managers: approve access that matches the role. IT: keep systems secure and up to date.",
      exceptions: "IT can approve exceptions in writing for a limited time.",
      review: REVIEW
    }
  },
  {
    id: "travel-expenses",
    title: "Travel and expenses",
    description: "Booking work travel and claiming back expenses.",
    sections: {
      purpose: "To make sure work travel and expenses are necessary, reasonable and paid back fairly and quickly.",
      scope: "Employees and others the company asks to travel or spend money on its behalf.",
      policy:
        "- Travel: [class of travel] for trips under [n] hours; book through [booking channel] where possible.\n- Hotels: up to [amount] a night, or the approved rate.\n- Daily allowance / meals: up to [amount] a day.\n- Not paid back: fines, personal entertainment, alcohol [unless approved].",
      procedure: "Get approval from your manager before booking. Submit claims with receipts within [n] days of the expense. Finance pays approved claims within [n] days.",
      responsibilities: "Employees: spend as if it were your own money and keep receipts. Managers: approve only necessary costs. Finance: check and pay claims.",
      exceptions: "Costs above the limits need approval from [role] before they are spent.",
      review: REVIEW
    }
  }
];
