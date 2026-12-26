/**
 * WHAT: "What protects your data." (`#security`): six fact cards, each with the plan it comes on, then the
 * existing "From a report to a client-verifiable receipt" six-step strip (`WORKFLOW` in Landing.tsx), and a
 * closing line about running it in your own cloud.
 *
 * NO BADGES, NO CERTIFICATIONS. Every sentence below was checked against the code on 2026-12-23; the file
 * that backs each one is named beside it. Where a plan is named it is READ from `PLAN_TIER_LIMITS`, never
 * typed, so a change to an entitlement changes this page.
 *
 * WHAT WAS DROPPED, ON PURPOSE. The approved mock said the audit log was "tamper-evident" and that an edited
 * or removed entry "shows up as a break in the log". There is no hash chain or signature on the tenant
 * `AuditLog` (prisma/schema.prisma: plain rows; `services/hr-retention/audit-scrub.ts` and
 * `access-log-retention.ts` also edit and delete rows on a retention schedule), so the card states what the
 * log DOES record and nothing about tamper-evidence.
 *
 * The cards, and what backs each:
 *  - database per organization: DeploymentDialog row "Where the database sits" (a per-workspace database on
 *    all three models, "architectural, not a plan feature").
 *  - audit log: `AuditLog` columns actorType (USER / SYSTEM / AGENT / INTEGRATION), before / after, ipAddress;
 *    PricingDialog lists it on all three plans.
 *  - sign-in: `allowedSsoProviders` per tier; `services/mfa.service.ts` (TOTP, recovery codes, a workspace
 *    switch to require it for password sign-ins; SSO sign-ins are the identity provider's own business);
 *    `settings.controller.ts` (`requireSsoOnly`, allowed once an SSO sign-in has succeeded).
 *  - roles: `roles` in packages/shared (seven), permissions re-read on every request (docs/ARCHITECTURE.md,
 *    `requireAuth`).
 *  - AI on your key: `aiMonthlyBudgetCeilingUsd` per tier (a hard ceiling clamped over the workspace's own
 *    budget); `GlobalAISettings` master switch and per-capability toggles (ai.service.ts).
 *  - backups: `backupFrequency` (a ceiling, not a setting), `maxBackupDestinations`, `backupPitrEnabled`; the
 *    pre-deletion snapshot is on every plan (shared/index.ts, "Managed backups").
 */
import { PLAN_TIER_LIMITS, roles, type PlanTier } from "@timesheet/shared";
import type { LucideIcon } from "lucide-react";
import { Cloud, DatabaseBackup, FileClock, KeyRound, Layers, LockKeyhole, Users } from "lucide-react";
import { Button } from "../../ui/button";
import { Reveal } from "../Reveal";
import "./landing.css";
import { SectionHead } from "./SectionHead";

const TIERS: PlanTier[] = ["STARTER", "TEAM", "ENTERPRISE"];

export interface WorkflowStep {
  icon: LucideIcon;
  title: string;
  body: string;
}

interface Fact {
  icon: LucideIcon;
  title: string;
  body: string;
  plan: string;
}

const SSO_LABEL = { GOOGLE: "Google", MICROSOFT: "Microsoft", SAML: "SAML", LDAP: "LDAP" } as const;

/** "A, B and C". */
function joinList(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The sign-in methods each plan ADDS to the one below it, e.g. "Starter: Google. Team adds Microsoft." */
function signInByPlan(label: Record<PlanTier, string>): string {
  const seen = new Set<string>();
  return TIERS.map((tier, i) => {
    const added = PLAN_TIER_LIMITS[tier].allowedSsoProviders.filter((p) => !seen.has(p));
    PLAN_TIER_LIMITS[tier].allowedSsoProviders.forEach((p) => seen.add(p));
    const names = joinList(added.map((p) => SSO_LABEL[p]));
    return i === 0 ? `${label[tier]}: ${names}` : `${label[tier]} adds ${names}`;
  }).join("; ");
}

/** The cheapest plan whose entitlement satisfies `has`, as "<Plan> and up" ("Every plan" when the first does). */
function planFrom(label: Record<PlanTier, string>, has: (tier: PlanTier) => boolean): string {
  const tier = TIERS.find(has) ?? "ENTERPRISE";
  return tier === TIERS[0] ? "Every plan" : `${label[tier]} and up`;
}

function buildFacts(label: Record<PlanTier, string>): Fact[] {
  const { TEAM, ENTERPRISE } = PLAN_TIER_LIMITS;
  const cadence = (tier: PlanTier) => PLAN_TIER_LIMITS[tier].backupFrequency.toLowerCase();
  return [
    {
      icon: Layers,
      title: "A database per organization",
      body: "Tickets, timesheets and AI history sit in a dedicated database, not in a shared table filtered by a tenant ID. That holds whether we run it or you do.",
      plan: "Every plan"
    },
    {
      icon: FileClock,
      title: "An audit log of who did what",
      body: "Administrative, approval and AI actions are written with who acted (a person, the app itself, an AI teammate or an integration), what changed, before and after where recorded, and when. A ticket's Activity tab reads the same log.",
      plan: "Every plan"
    },
    {
      icon: LockKeyhole,
      title: "Sign-in your IT team controls",
      body: `Password sign-in, with authenticator-app two-factor your workspace can require, and these single sign-on methods by plan: ${signInByPlan(label)}.`,
      plan: "By plan"
    },
    {
      icon: Users,
      title: "Role-based access",
      body: `${roles.length} roles, from Super Admin to Employee, carry the permissions the server checks. Role and permissions are re-read on every request, so a demotion applies at once.`,
      plan: "Every plan"
    },
    {
      icon: KeyRound,
      title: "AI on your own key",
      body: `Requests go to the provider you choose, on your account. Everything is off until an admin switches it on, and a monthly budget you set is capped by a hard ceiling per plan: $${TEAM.aiMonthlyBudgetCeilingUsd} on ${label.TEAM}, $${ENTERPRISE.aiMonthlyBudgetCeilingUsd.toLocaleString("en-US")} on ${label.ENTERPRISE}.`,
      plan: planFrom(label, (tier) => PLAN_TIER_LIMITS[tier].aiMonthlyBudgetCeilingUsd > 0)
    },
    {
      icon: DatabaseBackup,
      title: "Backups and restore",
      body: `Automatic backups up to ${cadence("TEAM")} on ${label.TEAM} and ${cadence("ENTERPRISE")} on ${label.ENTERPRISE}, to destinations you control (up to ${ENTERPRISE.maxBackupDestinations}), with test restores and point-in-time recovery on ${label.ENTERPRISE}. Every plan keeps a snapshot before a workspace is deleted.`,
      plan: planFrom(label, (tier) => PLAN_TIER_LIMITS[tier].backupFrequency !== "NONE")
    }
  ];
}

export function SecuritySection({
  workflow,
  tierLabel,
  onCompareDeployments
}: {
  /** `WORKFLOW` from Landing.tsx. */
  workflow: WorkflowStep[];
  tierLabel: Record<PlanTier, string>;
  onCompareDeployments: () => void;
}) {
  const facts = buildFacts(tierLabel);
  return (
    <div>
      <Reveal>
        <SectionHead eyebrow="Security" title="What protects your data." lead="No badges. These are the controls in the product today." />
      </Reveal>
      <ul className="mt-10 grid gap-4 md:grid-cols-2 lg:grid-cols-3" data-security-facts>
        {facts.map((fact, index) => (
          <li key={fact.title} className="flex">
            <Reveal delay={(index % 3) * 70} className="flex w-full">
              <article className={`landing-dcard landing-acc-${[1, 3, 2, 5, 4, 6][index]} relative flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-soft`}>
                <span className="landing-dcard-ib mb-3 grid h-11 w-11 place-items-center rounded-xl bg-[hsl(var(--acc)/0.12)] text-[hsl(var(--acc))] ring-1 ring-[hsl(var(--acc)/0.25)]">
                  <fact.icon className="h-5 w-5" aria-hidden />
                </span>
                <h3 className="text-base font-bold leading-snug">{fact.title}</h3>
                <p className="mt-2 text-[15px] leading-6 text-muted-foreground">{fact.body}</p>
                <p className="mt-auto pt-3">
                  <span className="inline-block rounded-full border border-border px-2.5 py-0.5 font-mono text-[11.5px] text-muted-foreground">{fact.plan}</span>
                </p>
                <i aria-hidden className="landing-dcard-ul absolute inset-x-0 bottom-0 h-0.5 bg-[hsl(var(--acc))]" />
              </article>
            </Reveal>
          </li>
        ))}
      </ul>
      <Reveal className="mt-6">
        <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-sm text-muted-foreground">
          <Cloud className="h-4 w-4 text-primary" aria-hidden />
          Need it inside your own network? Enterprise can run in your cloud or on-premises.
          <Button variant="link" size="sm" className="h-auto p-0" onClick={onCompareDeployments}>
            See how
          </Button>
        </p>
      </Reveal>

      <Reveal className="mt-16">
        <SectionHead as="h3" size="sub" eyebrow="How it flows" title="From a report to a client-verifiable receipt" />
      </Reveal>
      <ol className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
        {workflow.map((step, index) => (
          <li key={step.title}>
            <Reveal delay={index * 60} className="h-full">
              <div className="group relative h-full rounded-xl border border-border bg-background p-4 transition hover:border-primary/50 hover:shadow-lg motion-safe:hover:-translate-y-1">
                <span className="absolute -top-3 left-4 grid h-6 w-6 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground transition-transform motion-safe:group-hover:scale-110">
                  {index + 1}
                </span>
                <step.icon className="mt-2 h-5 w-5 text-primary" aria-hidden />
                <p className="mt-2 text-sm font-bold">{step.title}</p>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">{step.body}</p>
              </div>
            </Reveal>
          </li>
        ))}
      </ol>
    </div>
  );
}
