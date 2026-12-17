# HRMS UI/UX upgrade, React Bits style

Asked 2026-12-16. Look and feel only: no behaviour, API, permission or copy-meaning changes, no new dependencies.

## Status

- [x] Stage 1: inventory, shared kit, reference page (`/app/people`), sliding tabs proven on `/app/people/documents`
- [ ] Area A: records and approvals
- [ ] Area B: joining and leaving
- [ ] Area C: governance, payroll, settings
- [ ] Area D: self-service and manager surfaces

## Inventory and rollout areas

Paths are under `apps/web/src`. `people/` means `components/people/`. The four areas do not share files,
so they can run in parallel; `index.css` and `people/ui/` are done and should not need edits.

### A. Records and approvals
- Pages: `pages/People.tsx` (approvals, documents, document types, templates and settings page headers; directory is done), `pages/PeoplePerson.tsx`
- Person page: `people/HrProfileTabs`, `HrSensitiveFieldRow`, `HrProfileChangeDialog`, `HrSubjectChanges`, `HrExportRecordMenu`, `HrSeatHeadroomBanner`
- Approvals: `people/HrApprovalsInbox`, `HrApprovalCard`
- Documents: `people/HrDocumentsTab`, `HrDocumentQueue`, `HrDocumentExpiring`, `HrDocumentTypes`, `HrDocumentStorageMeter`, `HrDocument*Dialog`

### B. Joining and leaving
- Pages: `pages/PeopleOnboarding.tsx`, `pages/PeopleChecklists.tsx`, `pages/PeopleExits.tsx`
- Pre-joiners: `people/HrPreJoinerList`, `HrPreJoinerDetail`, `HrPreJoiner*Dialog`
- Checklists and templates: `people/HrChecklist*`, `HrPersonChecklists`
- Exits: `people/HrExitList`, `HrExitDetail`, `HrExit*Dialog`, `hr-exit-form`

### C. Governance, payroll, settings
- Pages: `pages/PeoplePolicies.tsx`, `pages/PeoplePayroll.tsx`, `pages/PeopleRetention.tsx`, `pages/PeopleAccessLog.tsx`
- Policies (HR side): `people/HrPolicyLibrary`, `HrPolicyPeople`, `HrPolicyDialog`, `HrPolicyVersionDialog`
- Payroll: `people/HrPayroll*`
- Retention: `people/HrRetention*`
- Access log: `people/HrAccessLog`
- Settings: `pages/settings/HrmsSettingsCard.tsx`, `pages/settings/HrPolicySections.tsx`

### D. Self-service and manager
- `pages/MyHrProfile.tsx`, `people/HrPoliciesTab`, `HrPolicyAcceptDialog`, `HrPrivacyNoticeDialog`, `HrDownloadMyDataMenu`
- My work: HR parts of `pages/MyWork.tsx`, `people/HrMyTasksCard`, `HrMyExitCard`, `HrMyPayrollCard`, `HrResignDialog`
- My team: HR parts of `pages/Team.tsx`, `people/HrTeamExitsCard`, `HrProbationReviewsCard`, `HrProbationReviewDialog`
- Also: `components/HrPolicyBanner.tsx`, `components/attendance/HrProbationTerminateDialog.tsx`

## Kit API (`apps/web/src/components/people/ui`)

Built on what the app already had: `PageHeader`, `StatCard`, `EmptyState`, `TabsList`, `.spotlight-card` +
`handleSpotlight`, `.stagger-in` + `staggerStyle`, `useCountUp` + `usePrefersReducedMotion`. CSS is the
"HRMS UI kit" block at the end of `index.css`. Unit tests: `apps/web/tests/unit/hr-ui-kit.test.ts`.

| Export | Use | Notes |
|---|---|---|
| `HrPageHeader` | replaces `PageHeader` | same props; static accent-gradient panel |
| `HrSpotlightCard` | clickable or summary card | gives border, radius, `bg-card`, pointer glow; `asChild` to put it on a `Link`/`button` |
| `HrStatTile` | replaces `StatCard` for KPIs | `value: number \| string \| null`, `masked?: boolean`; counts up whole numbers only, final value in `sr-only`; `masked` prints dots |
| `revealProps(index, className?)` | spread on list items / table rows | staggered fade-up, delay capped, absent under reduced motion |
| `HrTabsList` | replaces `TabsList` | same props; sliding active pill, works with wrapped tabs |
| `HrEmptyState` | replaces `EmptyState` | same props; pass a fitting lucide `icon` |

## How to apply it to a screen

Reference: `pages/People.tsx` (`PeopleDirectoryPage`) and `components/people/HrDirectory.tsx`.

1. Page title: `PageHeader` -> `HrPageHeader`. One per page; not inside dialogs or tabs.
2. Filter/search row: wrap in `rounded-xl border border-border bg-card p-3 shadow-xs`.
3. Table: wrapper gets `rounded-xl border border-border bg-card shadow-xs` (keep `overflow-x-auto`); rows get
   `{...revealProps(i, "transition-colors hover:bg-primary/5 focus-within:bg-primary/5")}`. No spotlight on rows.
4. Mobile/link cards: `<li {...revealProps(i, "min-w-0")}>` around
   `<HrSpotlightCard asChild className="focus-ring pressable ... rounded-xl p-3"><Link/></HrSpotlightCard>`,
   with a trailing `ChevronRight` (`aria-hidden`).
5. Status text in a table: existing `Badge` with a semantic variant; keep the words.
6. Tabs: `TabsList` -> `HrTabsList`, triggers unchanged.
7. Empty: `HrEmptyState` with the same title/description/action plus an icon. Errors stay as they are.
8. KPI numbers: `HrStatTile`. Anything masked, or that can be masked for some viewers (salary, bank, IDs): pass
   `masked` or leave it as plain text. Do not invent new counts from partially loaded lists.
9. Dialogs: no kit work beyond consistent spacing; do not animate form fields.

## Rules

- Theme tokens only (`primary`, `info`, `card`, `border`, ...). No hex, no palette classes.
- No looping animation, no blur, no canvas/rAF scenes (if one is ever needed it goes through `lib/render-loop.ts`).
- Do not put `stagger-in` on an element that contains a `position: fixed` or sticky child (it animates `transform`).
- Keep roles, labels, `aria-*`, `focus-ring`, 44px targets and existing text; tests query them.
- Check 360px and 1280px, light and dark, and reduced motion.

## Gates

From `apps/web`: `npx vitest run`, `npx tsc -b --noEmit`. From the root: `npm run lint:promises`,
`node scripts/lint-ratchet.mjs` (672 warnings / 0 errors), and `npx eslint <changed test files>` (the commit hook
blocks sonarjs errors in tests). Never stage `package-lock.json`.

Live check without touching the dev stack: API with `API_PORT=4100 SMTP_HOST=127.0.0.1 SMTP_PORT=2525` and a local
SMTP sink on 2525 (the dev box otherwise sends real mail), web with
`API_PROXY_TARGET=http://localhost:4100 vite --port 5175 --strictPort`. A "Ready to start your day?" dialog can cover
the page in Playwright; press Escape first.
