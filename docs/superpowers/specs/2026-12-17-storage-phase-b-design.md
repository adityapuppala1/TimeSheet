# Storage, Phase B: a per-workspace storage limit

## Problem

Nothing bounds how much a workspace uploads. HR documents have their own quota (`hrDocumentStorageMb`);
attachments, avatars and the logo have none, and nobody is told the disk is filling until it is full.

## Scope

1. A plan entitlement `storageLimitMb`: Starter 1024, Team 25600, Enterprise 256000 (1, 25, 250 GB).
2. A usage meter per workspace that is not a disk walk per request.
3. 80% and 95% warnings to workspace admins; new user uploads refused at 100%.
4. A usage bar in Settings and a usage column in the platform console.

Out of scope: overage billing, S3/Azure, version bump and changelog.

## Design

**Entitlement.** `storageLimitMb` lands where every quota does: `PLAN_TIER_LIMITS`, the `PlanTierLimit`
model, `PlanningQuota`, `OVERRIDABLE_FEATURES` (`"quota"`), the console's `quotaKeys` and `PLAN_QUOTAS`.
Trials and per-workspace overrides resolve through `plan-limits.service.ts` like every other quota. Fresh
installs get the values from the seed's spread; upgrades from the migration's guarded UPDATEs (all three
tiers, each guarded on the column still being 0). 0 means no new user uploads at all (fails closed).
`hrDocumentStorageMb` stays a sub-limit: an HR upload must fit both, and HR bytes count in the total.

**Counted.** What the workspace can still reach, measured by phase A's `collectWorkspaceFiles` over
`readCountedFileRefs`. In `<documents>/<orgId>/` only the files a LIVE row names: a timesheet or ticket
attachment (email intake's included) whose timesheet or ticket is not deleted, a leave document, a
Requirements Studio source file. Plus legacy flat files named by live rows, sealed HR documents, avatars and
the logo. Never face imagery, never `incoming/`. A file no row reaches (a deleted attachment, the earlier
files of a multi-file upload that then failed) stays on disk and in backups, but no longer counts. Backups
are unchanged: they still take the whole org directory. Nothing here deletes a file.

**Meter.** One control row per workspace, `OrgStorageUsage`: `usedBytes` (the running total), `scannedBytes`
and a `breakdown` from the last walk, `scannedAt`, `warnedLevel`. Sizes are DOUBLE, not BIGINT, so they stay
plain JSON numbers. A walk runs in a
worker every 6 hours, in the background when a request finds the row older than 6 hours, on demand from
Settings ("Recount now"), and synchronously once for a workspace that has never been measured. A walk
sets `usedBytes = walked + (usedBytes now - usedBytes at its start)`, so uploads held during it are kept
(counted twice at worst, which fails closed). Deletes are not decremented: deleting an attachment, a ticket
or a timesheet entry schedules a recount 15 seconds after the last such delete in that workspace
(`scheduleWorkspaceRecount`, debounced per workspace and process), which frees the space. A release that
lands while a walk runs can leave the total a little low until the next walk; that is accepted.

**Concurrency.** An upload holds its bytes with one conditional UPDATE: `usedBytes += n WHERE
usedBytes <= limit - n`. InnoDB's row lock serialises parallel holds, so they cannot overshoot.
The hold is settled to the stored size after compression, or released when the write fails. One process
runs one walk per workspace at a time; across replicas a walk's write is conditional on `scannedAt` still
being what the walk read at its start (NULL on the first count), so when two walks overlap only the first to
finish is kept and the other is discarded instead of counting the files twice.

**Fails open.** Only a full workspace refuses an upload. When the meter cannot be read, measured or updated
(control database down, a first walk that fails), the upload is allowed with nothing held, the failure is
logged and a background recount is scheduled. A first walk that failed is not retried inside later
requests; the scheduled recount measures the workspace.

**Refusal.** 409 `STORAGE_LIMIT_REACHED`, "This workspace has used all of its file storage…". Applies to
attachments (`processUpload`), Requirements Studio imports, avatars and HR uploads. Reads, downloads and
deletes never consult the meter. The logo replace is recorded but never refused; face captures are neither.

**Inbound email.** The message is never lost: the ticket or comment is created, and an attachment that
does not fit is skipped and logged by ticket id (the same path a malware refusal takes).

**Warnings.** To the workspace's super admins at 80% and 95%, in-app (bell, category `storage.warning`)
and by email. The email is the `storage.warning` template (registry, default, sample and description in
`template-store.service.ts`, grouped under Billing on the Email templates screen, no seeded row), sent like
the billing mail: one transactional message to the super admins through the workspace's own SMTP, not
toggle-gated (a plan limit, not activity) and never to the audit BCC. No new preference column.
`warnedLevel` is raised with a conditional UPDATE, so each crossing notifies (bell and email) once however
many uploads race over it; a walk that finds usage lower re-arms it. Neither leg can fail an upload.

**UI.** Settings > Storage & logs gains a usage bar with a breakdown (attachments, HR documents, avatars,
logo), amber from 80%, red at 100%. The console's Organizations table gains a Storage column, the pricing
dialog a derived File storage row, and Help two articles. No env vars.

## Tests

- Migration agrees with `PLAN_TIER_LIMITS`; every UPDATE guarded; parity and claims tests extended.
- Holds: refused past the limit, 20 parallel holds never exceed it (integration, real control DB).
- Walk: breakdown by tree; bytes held while it runs are kept; only files a live row names count (an
  orphan from a failed multi-file upload does not); two overlapping walks keep one total, first count
  included; a burst of deletes recounts once.
- Holds fail open on anything but a full workspace, and a failed first walk is not retried per request.
- Warnings: one notice and one email per crossing under races; re-armed after a lower walk; tests mock
  the mail (no SMTP).
- Each guarded write path refuses at 100%; logo and inbound email do not.
