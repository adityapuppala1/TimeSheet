/**
 * Pins the plan-tier limits that the pricing table sells against the values the platform enforces.
 *
 * WHY THIS TEST EXISTS: the marketing comparison table used to restate these numbers from memory,
 * and it drifted in the way that costs money rather than the way that's merely untidy — it
 * advertised face verification on TEAM while the control-plane seed grants it to ENTERPRISE only,
 * and that feature FAILS CLOSED. A customer buying Team partly for that row would have had their
 * admin's attempt to switch it on refused.
 *
 * The structural fix is `PLAN_TIER_LIMITS` in @timesheet/shared: the seed writes it into
 * PlanTierLimit and `PricingDialog.tsx` renders from it, so a table cell and the limit it describes
 * cannot disagree. This test is the second line of defence — it pins the VALUES, so changing what
 * a tier includes is a deliberate act with a failing test attached, not a silent edit.
 *
 * A failure here is not a bug in the code. It means someone changed what a plan includes, and the
 * question to answer is whether the pricing page, the docs, and any signed contracts agree.
 */
import { describe, expect, it } from "vitest";
import { formatMinorUnits, PLAN_TIER_LIMITS, PLAN_TIER_LIST_PRICES, PLAN_TIER_SUB_MODULE_DENIES, planTierPriceLabel, planTiers, UNLIMITED_PLAN_ITEMS, UNLIMITED_SEATS } from "@timesheet/shared";

describe("plan tier limits", () => {
  it("matches the tiers the pricing table sells", () => {
    // Written out in full rather than looped: this is a contract, and a reviewer should be able to
    // read what each tier promises without resolving indirection.
    expect(PLAN_TIER_LIMITS).toEqual({
      STARTER: {
        seatLimit: 10,
        aiMonthlyBudgetCeilingUsd: 0,
        allowedSsoProviders: ["GOOGLE"],
        allowedChatPlatforms: [],
        faceVerificationEnabled: false,
        ganttEnabled: false,
        resourceMgmtEnabled: false,
        approvalsEnabled: false,
        proofingEnabled: false,
        customWorkflowsEnabled: false,
        aiPmCopilotEnabled: false,
        maxPortfolios: 0,
        maxRequestForms: 0,
        maxBlueprints: 0,
        maxCustomFields: 0,
        maxDashboards: 0,
        goalsEnabled: false,
        maxGoals: 0,
        changeManagementEnabled: false,
        maxChangePolicies: 0,
        attendanceEnabled: false,
        leaveManagementEnabled: false,
        hrPoliciesEnabled: false,
        attendanceIntegrationsEnabled: false,
        attendanceAiInsightsEnabled: false,
        practiceUpdateEnabled: false,
        // HRMS (8.x): none on Starter, every module fails closed.
        hrmsCoreEnabled: false,
        hrmsDocumentsEnabled: false,
        hrmsOnboardingEnabled: false,
        hrmsOffboardingEnabled: false,
        hrmsPayrollEnabled: false,
        hrmsPositionsEnabled: false,
        hrmsHiringEnabled: false,
        hrmsPerformanceEnabled: false,
        hrmsPerformanceAdvancedEnabled: false,
        hrmsHelpdeskEnabled: false,
        hrmsExpensesEnabled: false,
        hrmsAssetsEnabled: false,
        hrmsPayEnabled: false,
        hrmsAnnouncementsEnabled: false,
        hrmsSurveysEnabled: false,
        hrmsTrainingEnabled: false,
        hrmsBenefitsEnabled: false,
        hrmsLearningEnabled: false,
        hrmsSalaryEnabled: false,
        hrmsConnectorsEnabled: false,
        maxOpenJobs: 0,
        hrDocumentStorageMb: 0,
        buddyChatEnabled: false,
        buddyGroupsEnabled: false,
        buddyFilesEnabled: false,
        buddyAiEnabled: false,
        buddyInvestigationsEnabled: false,
        buddyPrivateEnabled: false,
        buddyMaxGroupSize: 0,
        buddyMaxFileMb: 0,
        buddyStorageMb: 0,
        // Managed backups (3.14.0). Starter gets none — deliberately, because a backup has a real
        // recurring per-workspace cost that scales with cadence. The pre-deletion snapshot the
        // retention programme takes is separate and applies on every plan.
        backupFrequency: "NONE",
        maxBackupDestinations: 0,
        backupPitrEnabled: false,
        storageLimitMb: 1024
      },
      TEAM: {
        seatLimit: UNLIMITED_SEATS,
        aiMonthlyBudgetCeilingUsd: 200,
        allowedSsoProviders: ["GOOGLE", "MICROSOFT"],
        allowedChatPlatforms: ["SLACK", "TELEGRAM"],
        faceVerificationEnabled: false,
        ganttEnabled: true,
        resourceMgmtEnabled: false,
        approvalsEnabled: true,
        proofingEnabled: true,
        customWorkflowsEnabled: false,
        aiPmCopilotEnabled: false,
        maxPortfolios: 1,
        maxRequestForms: 5,
        maxBlueprints: 5,
        maxCustomFields: 10,
        maxDashboards: 3,
        // Goals are an everyday alignment surface, not an enterprise luxury: Team gets them with a
        // ceiling, because the measured sources read data the tier already holds.
        goalsEnabled: true,
        maxGoals: 25,
        changeManagementEnabled: true,
        maxChangePolicies: 5,
        attendanceEnabled: true,
        leaveManagementEnabled: false,
        hrPoliciesEnabled: false,
        attendanceIntegrationsEnabled: false,
        attendanceAiInsightsEnabled: false,
        practiceUpdateEnabled: true,
        // HRMS (8.x): Team gets the core, documents and onboarding; exits and payroll are Enterprise.
        hrmsCoreEnabled: true,
        hrmsDocumentsEnabled: true,
        hrmsOnboardingEnabled: true,
        hrmsOffboardingEnabled: false,
        hrmsPayrollEnabled: false,
        hrmsPositionsEnabled: false,
        hrmsHiringEnabled: true,
        hrmsPerformanceEnabled: true,
        hrmsPerformanceAdvancedEnabled: false,
        hrmsHelpdeskEnabled: true,
        hrmsExpensesEnabled: false,
        hrmsAssetsEnabled: true,
        hrmsPayEnabled: false,
        hrmsAnnouncementsEnabled: true,
        hrmsSurveysEnabled: false,
        hrmsTrainingEnabled: false,
        hrmsBenefitsEnabled: false,
        hrmsLearningEnabled: false,
        hrmsSalaryEnabled: false,
        hrmsConnectorsEnabled: false,
        maxOpenJobs: 5,
        hrDocumentStorageMb: 2048,
        buddyChatEnabled: true,
        buddyGroupsEnabled: true,
        buddyFilesEnabled: true,
        buddyAiEnabled: true,
        buddyInvestigationsEnabled: false,
        buddyPrivateEnabled: true,
        buddyMaxGroupSize: 200,
        buddyMaxFileMb: 100,
        buddyStorageMb: 10240,
        // Weekly, one destination, no test restores — the honest floor for a paying team, bounding
        // the worst case at seven days of work for one dump and one upload a week.
        backupFrequency: "WEEKLY",
        maxBackupDestinations: 1,
        backupPitrEnabled: false,
        storageLimitMb: 25600
      },
      ENTERPRISE: {
        seatLimit: UNLIMITED_SEATS,
        aiMonthlyBudgetCeilingUsd: 5000,
        allowedSsoProviders: ["GOOGLE", "MICROSOFT", "SAML", "LDAP"],
        allowedChatPlatforms: ["SLACK", "MICROSOFT_TEAMS", "GOOGLE_CHAT", "TELEGRAM"],
        faceVerificationEnabled: true,
        ganttEnabled: true,
        resourceMgmtEnabled: true,
        approvalsEnabled: true,
        proofingEnabled: true,
        customWorkflowsEnabled: true,
        aiPmCopilotEnabled: true,
        maxPortfolios: UNLIMITED_PLAN_ITEMS,
        maxRequestForms: UNLIMITED_PLAN_ITEMS,
        maxBlueprints: UNLIMITED_PLAN_ITEMS,
        maxCustomFields: UNLIMITED_PLAN_ITEMS,
        maxDashboards: UNLIMITED_PLAN_ITEMS,
        goalsEnabled: true,
        maxGoals: UNLIMITED_PLAN_ITEMS,
        changeManagementEnabled: true,
        maxChangePolicies: UNLIMITED_PLAN_ITEMS,
        attendanceEnabled: true,
        leaveManagementEnabled: true,
        hrPoliciesEnabled: true,
        attendanceIntegrationsEnabled: true,
        attendanceAiInsightsEnabled: true,
        practiceUpdateEnabled: true,
        hrmsCoreEnabled: true,
        hrmsDocumentsEnabled: true,
        hrmsOnboardingEnabled: true,
        hrmsOffboardingEnabled: true,
        hrmsPayrollEnabled: true,
        hrmsPositionsEnabled: true,
        hrmsHiringEnabled: true,
        hrmsPerformanceEnabled: true,
        hrmsPerformanceAdvancedEnabled: true,
        hrmsHelpdeskEnabled: true,
        hrmsExpensesEnabled: true,
        hrmsAssetsEnabled: true,
        hrmsPayEnabled: true,
        hrmsAnnouncementsEnabled: true,
        hrmsSurveysEnabled: true,
        hrmsTrainingEnabled: true,
        hrmsBenefitsEnabled: true,
        hrmsLearningEnabled: true,
        hrmsSalaryEnabled: false,
        hrmsConnectorsEnabled: true,
        maxOpenJobs: UNLIMITED_PLAN_ITEMS,
        hrDocumentStorageMb: 20480,
        buddyChatEnabled: true,
        buddyGroupsEnabled: true,
        buddyFilesEnabled: true,
        buddyAiEnabled: true,
        buddyInvestigationsEnabled: true,
        buddyPrivateEnabled: true,
        buddyMaxGroupSize: 1000,
        buddyMaxFileMb: 250,
        buddyStorageMb: 102400,
        // Daily and dedicated, several destinations, and the expensive half — test restores and
        // PITR. HOURLY exists in the model and is deliberately NOT granted by the tier: it
        // multiplies egress and storage by twenty-four and is a per-contract conversation.
        backupFrequency: "DAILY",
        maxBackupDestinations: 5,
        backupPitrEnabled: true,
        storageLimitMb: 256000
      }
    });
  });

  it("keeps every planning capability off on Starter, because they all fail closed", () => {
    // Same argument as the face-verification row above, applied to the whole V6 planning layer:
    // plan-limits.service.ts refuses each of these without the entitlement, so advertising one on
    // a tier that doesn't have it is a promise the product actively declines to keep.
    const starter = PLAN_TIER_LIMITS.STARTER;
    expect(starter.ganttEnabled).toBe(false);
    expect(starter.resourceMgmtEnabled).toBe(false);
    expect(starter.approvalsEnabled).toBe(false);
    expect(starter.proofingEnabled).toBe(false);
    expect(starter.customWorkflowsEnabled).toBe(false);
    expect(starter.aiPmCopilotEnabled).toBe(false);
    expect(starter.attendanceEnabled).toBe(false);
    expect(starter.leaveManagementEnabled).toBe(false);
  });

  it("gates the AI PM copilot behind a non-zero AI budget", () => {
    // The copilot spends real money through the same meter every other AI feature uses. A tier
    // that offered it with a zero ceiling would show the buttons and then refuse every click at
    // preflight — worse than not offering it, because the customer has already been sold it.
    for (const tier of planTiers) {
      if (PLAN_TIER_LIMITS[tier].aiPmCopilotEnabled) {
        expect(PLAN_TIER_LIMITS[tier].aiMonthlyBudgetCeilingUsd, `${tier} AI ceiling`).toBeGreaterThan(0);
      }
    }
  });

  it("keeps face verification Enterprise-only, because it fails closed", () => {
    // The specific row that was wrong on the pricing page. Enabling, enrolling and verifying all
    // return 403 without the entitlement, so advertising it on a lower tier is not an
    // over-generous description — it is a promise the product actively refuses to keep.
    expect(PLAN_TIER_LIMITS.STARTER.faceVerificationEnabled).toBe(false);
    expect(PLAN_TIER_LIMITS.TEAM.faceVerificationEnabled).toBe(false);
    expect(PLAN_TIER_LIMITS.ENTERPRISE.faceVerificationEnabled).toBe(true);
  });

  it("gives Starter a zero AI ceiling, which is what makes AI unavailable there", () => {
    // An explicit 0 is a real cap, not "unlimited" (see assertWithinBudget). This is the mechanism
    // behind every "AI: not included" cell in the Starter column — if it ever became null the
    // pricing table would be wrong in the expensive direction.
    expect(PLAN_TIER_LIMITS.STARTER.aiMonthlyBudgetCeilingUsd).toBe(0);
    expect(PLAN_TIER_LIMITS.TEAM.aiMonthlyBudgetCeilingUsd).toBeGreaterThan(0);
  });

  it("only ever widens entitlements as the tier goes up", () => {
    // A cheaper tier must never include something a dearer one lacks — that's incoherent to sell
    // and usually means a typo. Checked as a property so it holds for limits added later too.
    const order = [...planTiers];
    for (let i = 1; i < order.length; i++) {
      const lower = PLAN_TIER_LIMITS[order[i - 1]];
      const higher = PLAN_TIER_LIMITS[order[i]];

      expect(higher.seatLimit, `${order[i]} seats`).toBeGreaterThanOrEqual(lower.seatLimit);
      expect(higher.aiMonthlyBudgetCeilingUsd, `${order[i]} AI ceiling`).toBeGreaterThanOrEqual(lower.aiMonthlyBudgetCeilingUsd);
      for (const provider of lower.allowedSsoProviders) {
        expect(higher.allowedSsoProviders, `${order[i]} SSO`).toContain(provider);
      }
      for (const platform of lower.allowedChatPlatforms) {
        expect(higher.allowedChatPlatforms, `${order[i]} chat`).toContain(platform);
      }
      if (lower.faceVerificationEnabled) expect(higher.faceVerificationEnabled).toBe(true);

      // The V6 planning entitlements, checked the same way. Enumerated rather than derived from
      // Object.keys so that adding a boolean/number to PlanTierLimits without listing it here
      // shows up as a deliberate omission at review, not as silently-unchecked surface.
      for (const capability of [
        "ganttEnabled",
        "resourceMgmtEnabled",
        "approvalsEnabled",
        "proofingEnabled",
        "customWorkflowsEnabled",
        "aiPmCopilotEnabled",
        "attendanceEnabled",
        "leaveManagementEnabled",
        "attendanceIntegrationsEnabled",
        "attendanceAiInsightsEnabled",
        "hrPoliciesEnabled",
        "hrmsCoreEnabled",
        "hrmsDocumentsEnabled",
        "hrmsOnboardingEnabled",
        "hrmsOffboardingEnabled",
        "hrmsPayrollEnabled",
        "hrmsPerformanceEnabled",
        "hrmsPerformanceAdvancedEnabled",
        "hrmsHelpdeskEnabled",
        "hrmsExpensesEnabled",
        "hrmsAssetsEnabled",
        "hrmsPayEnabled",
        "hrmsAnnouncementsEnabled",
        "hrmsSurveysEnabled",
        "hrmsTrainingEnabled",
        "hrmsBenefitsEnabled",
        "hrmsLearningEnabled",
        "hrmsSalaryEnabled",
        "hrmsConnectorsEnabled",
        "buddyChatEnabled",
        "buddyGroupsEnabled",
        "buddyFilesEnabled",
        "buddyAiEnabled",
        "buddyInvestigationsEnabled",
        "buddyPrivateEnabled"
      ] as const) {
        if (lower[capability]) expect(higher[capability], `${order[i]} ${capability}`).toBe(true);
      }
      for (const quota of [
        "maxPortfolios",
        "maxRequestForms",
        "maxBlueprints",
        "maxCustomFields",
        "maxDashboards",
        "maxOpenJobs",
        "hrDocumentStorageMb",
        "storageLimitMb",
        "buddyMaxGroupSize",
        "buddyMaxFileMb",
        "buddyStorageMb"
      ] as const) {
        expect(higher[quota], `${order[i]} ${quota}`).toBeGreaterThanOrEqual(lower[quota]);
      }
    }
  });
});

/**
 * The COMMERCIAL half of the same contract (4.2.0).
 *
 * Same argument as the block above, applied to money: the landing page used to type "$8" into a
 * card by hand, and until 4.2.0 there was no price anywhere in the database at all — so when the
 * platform console learned to report MRR there was nothing stopping the page a buyer reads and the
 * figure an operator quotes from being two different numbers.
 *
 * The structural fix is `PLAN_TIER_LIST_PRICES` in @timesheet/shared: `Landing.tsx` renders its
 * price cards from it, `prisma/control/seed.ts` writes it into `PlanTierLimit.listPricePerSeatMinor`
 * on a fresh install, and the 4.2.0 migration seeds the same two values into existing rows. This is
 * the second line of defence — it pins the VALUES, so changing what a seat costs is a deliberate act
 * with a failing test attached.
 *
 * A failure here is not a bug. It means somebody changed the price, and the question to answer is
 * whether the pricing page, the docs, and any signed contracts agree.
 */
describe("plan tier list prices", () => {
  it("matches the prices the landing page advertises", () => {
    expect(PLAN_TIER_LIST_PRICES).toEqual({
      // Free, and a real 0 rather than a null: Starter HAS a price and it is nothing.
      STARTER: { perSeatMinor: 0, currency: "USD" },
      TEAM: { perSeatMinor: 800, currency: "USD" },
      // Deliberately unset. Enterprise is priced per contract and the page says "Custom"; a made-up
      // list price for it would land inside an MRR figure an operator then quotes to somebody.
      ENTERPRISE: { perSeatMinor: null, currency: "USD" }
    });
  });

  it("keeps an unset price DISTINCT from a free one, everywhere it is rendered", () => {
    // The single most expensive confusion available in this feature. `null` means "no list price"
    // and is excluded from every revenue total; `0` means free and is counted. A renderer that
    // collapsed them would report a deployment's largest customers as worth exactly nothing.
    expect(PLAN_TIER_LIST_PRICES.ENTERPRISE.perSeatMinor).toBeNull();
    expect(PLAN_TIER_LIST_PRICES.STARTER.perSeatMinor).toBe(0);
    expect(planTierPriceLabel("ENTERPRISE")).toBe("Custom");
    expect(planTierPriceLabel("STARTER")).toBe("$0");
    expect(planTierPriceLabel("TEAM")).toBe("$8");
  });

  it("formats minor units without inventing precision", () => {
    expect(formatMinorUnits(800)).toBe("$8");
    expect(formatMinorUnits(850)).toBe("$8.50");
    expect(formatMinorUnits(0)).toBe("$0");
    expect(formatMinorUnits(null)).toBe("—");
    expect(formatMinorUnits(null, "USD", "Not set")).toBe("Not set");
  });

  it("leaves no part out of a tier by name, so the price list is the whole promise", () => {
    // A part added here disappears from the pricing texts (apps/web plan-gaps.ts); check the docs and contracts too.
    expect(PLAN_TIER_SUB_MODULE_DENIES).toEqual({ STARTER: [], TEAM: [], ENTERPRISE: [] });
  });

  it("never prices a lower tier above a higher one", () => {
    // Incoherent to sell, and usually a typo. An UNSET price is skipped rather than treated as
    // infinitely large or as zero — Enterprise sits above Team by contract, not by this table.
    const priced = planTiers.filter((tier) => PLAN_TIER_LIST_PRICES[tier].perSeatMinor !== null);
    for (let i = 1; i < priced.length; i++) {
      expect(PLAN_TIER_LIST_PRICES[priced[i]].perSeatMinor!, `${priced[i]} price`).toBeGreaterThanOrEqual(PLAN_TIER_LIST_PRICES[priced[i - 1]].perSeatMinor!);
    }
  });

  it("charges nothing for the tier whose AI ceiling is zero, and something for the one above it", () => {
    // The coherence check between the two contracts in this file: Starter is the free tier AND the
    // one with no AI budget. If one of those changed without the other, this is where it shows.
    expect(PLAN_TIER_LIST_PRICES.STARTER.perSeatMinor).toBe(0);
    expect(PLAN_TIER_LIMITS.STARTER.aiMonthlyBudgetCeilingUsd).toBe(0);
    expect(PLAN_TIER_LIST_PRICES.TEAM.perSeatMinor!).toBeGreaterThan(0);
    expect(PLAN_TIER_LIMITS.TEAM.aiMonthlyBudgetCeilingUsd).toBeGreaterThan(0);
  });

  it("prices every tier in one currency, so a deployment's MRR is a single sum", () => {
    const currencies = new Set(planTiers.map((tier) => PLAN_TIER_LIST_PRICES[tier].currency));
    expect(currencies.size, "mixed currencies make the console's MRR total meaningless").toBe(1);
  });
});
