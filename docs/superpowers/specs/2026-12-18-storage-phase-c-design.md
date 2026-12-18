# Storage, Phase C: live files in S3 or Azure Blob

## Problem

Every uploaded file lives on the API host's disk. A host with no shared volume cannot run two replicas,
and a lost disk loses every file the last backup did not hold.

## Scope

1. A platform-level driver: `STORAGE_DRIVER=local|s3|azure`, configured by env only.
2. Attachments (ticket, timesheet, leave, email intake, Requirements Studio), avatars, the logo and HR
   documents go to the bucket. Reads fall back to local disk, so switching never 404s an old file.
3. `npm run storage:migrate -w apps/api` copies existing local files up (dry run by default).
4. Backups (A) and the meter (B) read through the driver. The console shows the driver and tests it.

Out of scope: tenant-owned buckets and credentials (D), moving face imagery, deleting local files.

## Design

**Zero change by default.** Unset, blank or `local` = today's code paths, paths and tests. The remote
code is only reached when `remoteFileStore()` returns a store, which it does only for `s3` or `azure`.

**Settings (env only).** `STORAGE_S3_BUCKET`, `STORAGE_S3_REGION` (default us-east-1),
`STORAGE_S3_ENDPOINT` + `STORAGE_S3_FORCE_PATH_STYLE` for MinIO/R2/B2, `STORAGE_S3_ACCESS_KEY_ID` +
`STORAGE_S3_SECRET_ACCESS_KEY` (unset = the SDK's own chain, e.g. an instance role).
`STORAGE_AZURE_CONTAINER` with `STORAGE_AZURE_CONNECTION_STRING`, or `STORAGE_AZURE_ACCOUNT_NAME` +
`STORAGE_AZURE_ACCOUNT_KEY` (+ optional `STORAGE_AZURE_ENDPOINT`). The API refuses to boot when the
chosen driver lacks its bucket/container or Azure credentials. Same SDKs as backup destinations
(`@aws-sdk/client-s3`, `@azure/storage-blob`); no new dependency. Credentials go in the Helm Secret.

**One bucket, one prefix per workspace.** Key = `<orgId>/<area>/<relative>`, area one of `documents`,
`avatars`, `branding`, `hr`. `objectKeyFor` is the only producer: org id must be a UUID, the area from
the list, each segment non-empty, not `.`/`..`, no `/`, `\`, NUL or control character, at most 1024
bytes in all; `hr` only accepts `<uuid>.bin`, only `avatars` may have two segments (`<userId>/<file>`).
The org id comes from the tenant context or, on `/uploads`, the signed grant; never from input. The
connection test writes under `_probe/`, which no workspace can name (not a UUID).

**Stays local, always.** Face imagery (biometric, stored unencrypted) and `incoming/` (multer staging,
unscanned bytes) never leave the host, whatever the driver.

**HR documents.** Sealed exactly as now; only the ciphertext blob is uploaded (`<orgId>/hr/<id>.bin`,
create-only). The wrapped key stays on the row; `HR_DATA_KEYS` never leaves the process. Reads check
the object size before buffering, then decrypt and verify as today.

**Create-only = `If-None-Match: *`.** An existing object is `ObjectExistsError` (S3 412, or 409
`ConditionalRequestConflict` when two conditional writes race; Azure 409/412). A store that does not
implement the header (501 `NotImplemented`, some S3-compatible gateways) is
`ConditionalWriteUnsupportedError`. HR writes alone retry once without the header (the name is a
fresh UUID, so nothing can be replaced); the connection test fails with a plain message; the migration
reports each file as failed. DEPLOYMENT.md states the requirement.

**Serving.** Still through the API behind the private-subtree guard and the signed-grant gate. With a
remote driver one handler sits after the gate: it streams the object (gunzipping a `.gz` twin, forcing
download for documents, inline for avatars) or calls `next()` on not-found so the local mounts answer.
The body goes out through `stream.pipeline` (`streamToResponse`), never `.pipe(res)`, here and on the
logo route: a client that aborts must destroy the store's stream, or its SDK socket never returns to
the pool (S3's holds 50) and every workspace's file I/O hangs behind it.
Never a public or presigned URL. Flat legacy names and avatars carry no org segment, so they are looked
up under the grant's org. The logo route and the Requirements Studio viewer read the driver, then disk.

**Writes and deletes.** A write goes only to the driver; the row is inserted after the object is stored
(a put is all-or-nothing on both services), and a failed put releases the quota hold and creates no
row. A delete removes the object and any local copy. The orphaned-leave sweep lists both.

**Failure.** Any remote error becomes 503 `FILE_STORAGE_UNAVAILABLE`, "File storage is unavailable
right now. Try again in a few minutes." Logs carry the operation, area and error code only: never a
bucket, key, endpoint or credential. Only a definite not-found falls back to disk (NoSuchKey,
BlobNotFound); a missing bucket or refused credential is an error.

**Timeouts.** Every store request is bounded: 10 s to connect, 120 s to the response headers (an
upload included), 60 s of silence mid-body. S3 takes them in its request handler
(`connectionTimeout`, `requestTimeout` with `throwOnRequestTimeout`, `socketTimeout`); Azure's client
has no socket options, so each call gets an abort deadline (connect + response; per page for a list)
and a download body an idle guard that does not count time spent waiting on a slow reader.

**Backups and meter.** `collectWorkspaceFiles` lists `<orgId>/` once (the prefix is the membership
proof), maps objects onto the same archive paths as disk (`documents/<orgId>/…`, `avatars/…`,
`branding/…`, `hr/<orgId>/…`), and claims them so a local copy of the same file is neither archived
twice nor counted twice. Avatars and the logo are still taken only when a row names them; the meter
still counts only what live rows reach. Remote files are downloaded to a temp file for the archive.

**Migration.** `storage:migrate` (pattern of `hr:rekey`): every workspace with a database; phase A's
collector proves membership on disk; each file is copied create-only, read back and compared on size
and sha256. Already there and equal = skipped (resumable); there but different = conflict, never
overwritten. A copy that fails verification is removed from the bucket so reads fall back to disk. It
never deletes a local file. Exit 0 all copied, 1 failure/conflict, 2 bad argument, 3 dry run with work.
Each workspace is listed once: absent and different-size are decided from the list; a matching size
is checked against the sha256 recorded as object metadata on every copy (one HEAD), so re-runs and dry
runs download nothing already copied (an object without that metadata is downloaded and hashed). After
each put the disk file is `lstat`ed again; if it vanished, the new object is removed and the file is
reported as skipped (`vanished`).

**Console.** The backups view gains a File storage card: the driver's label and "Test connection",
which writes, reads back and deletes `_probe/<random>`; the answer names the failing step and error code.

## Tests

- Key builder: traversal, other org, `_probe/`, bad areas and names all refused.
- Each call site with a fake store: write goes remote; read falls back on not-found; 503 on error.
- `/uploads`: remote hit, gz twin, fallback to disk, grant org used for flat and avatar names.
- HR: only ciphertext uploaded, oversize refused, round trip decrypts.
- Collector: remote + local copy counted once; another org's prefix never listed.
- Migration: dry run writes nothing; apply verifies; second run idempotent and download-free; a
  different size is a conflict unopened; a file deleted mid-copy is removed again; failures by code only.
- An aborted download destroys the store's stream (plain and gunzip, and through the real app).
- Error paths (guard, connection test, migration) never echo an SDK message.
- Wire level (integration): the real AWS and Azure SDKs against in-process fakes (no MinIO, Azurite or
  Docker on the build host), proving request shapes and the not-found mapping, HEAD + sha256 metadata,
  501 → `ConditionalWriteUnsupportedError`, S3 409 → `ObjectExistsError`, and that a hung response
  or a stalled body times out. Real services unproven.
