# HRMS correction round (26 Dec 2026)

Branch V31-ats-hrms, uncommitted. Nobody commits, stashes, resets or touches package-lock.json. Other agents work in this
tree at the same time: edit only the files your part owns; if you need a change elsewhere, report it.

House rules: services parse input (validate() discards its parse), no z.coerce, audits hold ids/codes/field names only, additive
migrations only (none is expected here), `runInBackground` for floating promises, 44px touch targets, "Try again" not "Retry",
no nested ternaries or nested template literals, complexity under 15, plain British-English wording. File header comments
explain why. Never trigger email on the dev box (port 4000/5173 is the user's running app: do not stop or restart it, do not
write to its database). Run targeted tests, tsc for your workspace and nothing more; the full suites run once at the end.

## What the user asked
1. Probation, exits (exit encashment) and celebrations leave "Attendance & Leave" and belong to People (HR), in Workspace
   settings and in the app pages.
2. The Attendance & Leave and People (HR) settings tabs must look and work like the other settings tabs: SectionBoard plus
   folding SettingsSection (components/settings/settings-sections.tsx; see AISettingsTab, SsoSettingsCard). No side menus.
3. Every AI switch lives in the AI tab, under "Capabilities & autonomy", redesigned like the Email templates page: summary
   figures, search, area chips with counts, status filter, sort, grouped cards, usage figures.
4. All HRMS email templates are in Email templates, well grouped, with analytics, and every body uses the shared email layout.
5. "HR settings" leaves the sidebar; HR settings are changed in Workspace settings only.
6. Module settings are changed by the super admin only, always. Day-to-day HR work stays permission and relation based.

## Contract between parts A and C
`GET /settings/ai/autonomy` keeps its shape and each capability gains:
- `area`: "tickets" | "planning" | "changes" | "engineering" | "writing" | "reports" | "identity" | "attendance" | "people" | "hiring"
- `reads: string | null` (one sentence: what it reads and what it never reads; HR texts move from HrAiSettings.tsx FEATURES)
- `control: { source: "ai" | "hrms" | "attendance"; key: string } | null` (null = no switch), with
  `enabled: boolean` and `lockedReason: string | null` (plan or module off: the switch is shown disabled with this text)
- `options: Array<{ key: string; label: string; hint: string; enabled: boolean }>` (only attendance_insights: self, manager, org)
- `usage: { calls30d: number; failures30d: number; costUsd30d: number; lastUsedAt: string | null }` (from AIUsageLog by feature
  id, one grouped query)
`PATCH /settings/ai/capabilities/:capability/switch` body `{ enabled: boolean, option?: string }`, super admin only, audited,
returns the changed capability entry. It writes to the store the switch already lives in (GlobalAISettings,
HrmsSettings.aiFeatures, GlobalAttendanceSettings); no data moves, so nothing changes state on upgrade.
Turning on: refused with the existing plan/module errors. Turning OFF must always work.

## Part A: server (Opus)
Owns apps/api/src except mail-templates.ts and template-store.service.ts; packages/shared/src; apps/api/tests for these.
- The contract above. All 21 HrAiFeature values map to a registry capability; a test fails when a new one has none.
- `requireHrSettings` in middleware/hr-access.ts: active role SUPER_ADMIN and the hr:config key. Use it on the WRITE routes of
  module settings only: /hr/settings, number-series, approval-chains (PUT and test), ai-features, hiring settings,
  interview-offer settings, joining settings, performance settings, help settings and committee, asset settings and types,
  expense settings, exit-work settings, pay settings (and any sibling found). Reads stay as they are. Everything operational
  that uses hr:config stays: document types, policies, templates, retention, positions, cycles, calibration, candidate
  merge/erase, access log, reassigning a step. Messages: "Only a super admin can change HR settings."
- Links in notices: probation goes to /app/people/probation, HR settings links to /app/settings?tab=people&section=... and
  only for super admins (hr-exit-work/named-in.ts, hr-insights/facts.ts, hr-probation/*, probation.service.ts).
- Update docs/API.md for the new and changed routes.

## Part B: settings tabs, pages and menu (Sonnet)
Owns apps/web/src: Sidebar.tsx, App.tsx, command-palette.tsx, pages/WorkspaceSettings.tsx, pages/Attendance.tsx,
pages/People*.tsx, pages/Celebrations.tsx, pages/settings/Attendance*, HrPolicySections, HrmsSettingsCard, LeaveSettingsSections,
components/people/Hr*Settings*, HrSettingsSections, components/exit-work, components/attendance/Probation*, lib/hr-settings-section.ts,
lib/attendance-settings-model.ts, Help entries for these; and their tests. Not AISettingsTab/AIAutonomyCard, not AdminPages.tsx.
- Both settings tabs become a board (tiles grouped under small headings) over folding sections; a section mounts its content
  when first opened and stays mounted. `?tab=...&section=...` opens and scrolls to that section. The attendance staged save bar
  stays. Flatten HrmsSettingsCard so there is no board inside a board.
- Probation, exit encashment and birthdays/anniversaries become People sections, saved through the same attendance settings
  API (same impact confirmation). They must stay reachable when only those are on. Roster, shifts, WFH, leave stay.
- The attendance "Analytics & AI" section keeps the non-AI fields (minimum group, lateness) and is renamed Analytics; its AI
  switches and "AI in People" go away with a one-line link to the AI tab (`/app/settings?tab=ai&section=features`).
- New page /app/people/probation (People menu, "Probation") showing ProbationAdminView in the People page shell, with today's
  visibility rule; /app/attendance/org?view=probation redirects there. Celebrations moves to the People menu section (route
  unchanged). Attendance > Organisation loses Probation.
- "HR settings" leaves the sidebar and the command palette; /app/people/settings redirects to Workspace settings, keeping
  `section`; in-page links to HR settings show for super admins only. HR admins see no dead links.
- Same form pieces as the other tabs: ToggleRow, Label+Input rows, buttons, spacing. One look across all sections.

## Part C: AI capabilities section (Sonnet)
Owns apps/web/src/pages/settings/AIAutonomyCard.tsx, AISettingsTab.tsx, new files under components/ai-settings/, the AI client
types in services/api.ts, deletion of HrAiSettings.tsx once B has unmounted it, and tests. Follows pages/EmailTemplates.tsx.
- Summary tiles (switched on, acting on their own, calls and cost in 30 days, needing attention), the master "act on their own"
  switch, search, area chips with counts, status filter (on, off, acts alone, outside text, failing, never used, locked),
  sort, grouped by area, clear filters. Compact card: title, what it does, switch, usage line; expand for "what it reads",
  the autonomy choice and its ceiling reason. The fixed "AI never does this" list for people data stays, under People.
- Filters live in the URL. Works at 360px, in dark mode, by keyboard, and with reduced motion.

## Part D: email templates (Sonnet)
Owns mail-templates.ts, template-store.service.ts, lib/email-template-categories.ts, pages/EmailTemplates.tsx,
tests for these, email-analytics.service.ts.
- Every key an HRMS service sends is registered, previewable, editable and counted in analytics; a test proves it from the
  code. The two deliberately fixed notices (hr.change_notice, hr.policy_published) stay as they are.
- Groups: split "Leave & HR" into Leave; People & HR; Hiring & candidates; Onboarding & joining; Exits & probation;
  Pay & expenses. Search and filters keep working.
- Every HRMS body goes through the shared shell (heading, paragraph, button, card), light and dark, subject and preheader set,
  no raw or cramped bodies. Placeholders that carry a private link or notice must stay. Never add names, amounts or reasons
  that a template leaves out on purpose.
- Render every HRMS template to HTML with sample data and look at them in a browser at 600px and 360px.
