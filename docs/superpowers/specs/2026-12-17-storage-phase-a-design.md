# Storage, Phase A: files in backups, and a disk warning

## Problem

Managed backups (`apps/api/src/services/backup.service.ts`) are a `mysqldump` only. Uploaded files and
HR documents are in no backup. After a disk loss the rows come back and the files they point at are
gone. Nothing warns an operator that the disk is filling.

## Scope

1. A files archive next to each database dump.
2. Retention and test restore treat the dump and its archive as one backup.
3. A disk-space reading and warning in the platform console.

Out of scope: quotas (B), S3/Azure for live files (C), bring-your-own bucket (D), one-click restore.

## Design

**Archive.** After the dump is stored, `runBackup` builds `<dump key without .sql>.files.tar.gz` and
`put`s it through the same adapter. It holds `manifest.json` (path, bytes, sha256 per file) plus:

- HR documents: `<hr dir>/<orgId>/`, as-is (already encrypted). Never decrypted; `HR_DATA_KEYS` is never included.
- Ticket/timesheet/email-intake attachments, including legacy locations from `documentReadDirs()`.
- Avatars of this workspace's users, and the workspace logo.
- **Not** face imagery: it is unencrypted and destinations can be third-party drives. The manifest says so.

**Tenant isolation is the main risk.** Directories are shared by all workspaces, so membership is proved
per file: an org-id path segment equal to the workspace id, or a row in that workspace's own database
referencing the file. Never sweep a shared directory. Never follow symlinks. Exclude `incoming/`.

**Failure.** The dump is the primary artefact. If the archive fails or is over the cap, the run stays
SUCCEEDED, `metadata.files` records `{ status: "FAILED" | "TOO_LARGE", reason }`, and the failure alert
says the database is safe and the files are not. On success `metadata.files` records
`{ status, objectKey, bytes, checksum, count, missing }`. No migration.

**Settings.** `BACKUP_INCLUDE_FILES` (default true), `BACKUP_FILES_MAX_MB` (default 5120), in env schema,
compose and Helm. Stream to a temp file; nothing held in memory.

**Retention.** Pruning a run removes the archive and the dump. If either delete fails the run is retried
next sweep; `metadata.files` must survive until the archive is gone.

**Test restore.** If the run has an archive: download, compare checksum, extract into a temp dir (reject
absolute paths, `..`, links), verify every manifest hash, delete the temp dir. A run with no archive
passes and says files were not covered.

**Disk warning.** A platform-admin-only endpoint returns free/total bytes (`fs.statfs`) for the temp dir
and each storage tree, de-duplicated by volume. The console's backups view shows a meter per volume:
amber under 15% free, red under 5%.

## Tests

- Two workspaces with files in the same shared directories: each archive contains only its own.
- Outward symlink skipped. Face files absent. File missing on disk counted, not fatal.
- Archive failure and over-cap leave the run SUCCEEDED with the alert sent.
- Retention deletes both objects; a failed archive delete keeps the run for retry.
- Test restore fails on a tampered archive and on a traversal entry.
- Disk endpoint refuses non-platform callers.

## Restoring by hand

Documented in `docs/DEPLOYMENT.md`: import the `.sql`, extract the archive into the matching
directories, restore `HR_DATA_KEYS` from the operator's own copy.
