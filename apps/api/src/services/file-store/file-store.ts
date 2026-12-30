/**
 * WHAT: the live-file store the call sites talk to (storage phase C,
 * docs/superpowers/specs/2026-12-18-storage-phase-c-design.md). `remoteFileStore()` is null on the
 * local driver (the default), and every call site keeps its own disk code for that case, untouched.
 * With STORAGE_DRIVER=s3 or azure it returns one `WorkspaceFiles` for the process.
 *
 * WHAT IT ADDS OVER THE ADAPTERS:
 *  - Keys: every method takes (orgId, area, relative) and builds the key with object-key.ts, so no
 *    call site can address another workspace's prefix.
 *  - Failure: any store error becomes 503 FILE_STORAGE_UNAVAILABLE with a fixed message, and the log
 *    line carries the operation, the area and the error code only: never a bucket, a key, an
 *    endpoint or a credential (an SDK message can hold all four).
 *  - Size: `read` refuses an object over `maxBytes` before buffering it.
 *
 * WHAT NEVER COMES HERE: face imagery and the multer staging area (`incoming/`). Biometric imagery is
 * stored unencrypted and staged bytes are not yet scanned; both stay on this host's disk.
 */
import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import { env } from "../../config/env.js";
import { fileStorageConfigOf, fileStorageLabel, type FileStorageConfig, type FileStorageDriver } from "../../config/file-storage-config.js";
import { documentsDir, probeDirectory } from "../../config/storage-paths.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { objectKeyFor, orgPrefix, parseObjectKey, probeObjectKey, type FileArea } from "./object-key.js";
import { ConditionalWriteUnsupportedError, createAzureStore, createS3Store, ObjectExistsError, type ByteRange, type PutOptions, type RemoteObjectStore } from "./remote-stores.js";

export { ConditionalWriteUnsupportedError, ObjectExistsError, type PutOptions, type RemoteObjectStore } from "./remote-stores.js";
export type { FileArea } from "./object-key.js";

export const FILE_STORAGE_UNAVAILABLE = "FILE_STORAGE_UNAVAILABLE";

export const fileStorageUnavailable = () =>
  new AppError(503, "File storage is unavailable right now. Try again in a few minutes.", { code: FILE_STORAGE_UNAVAILABLE });

/** True for the 503 above, whoever threw it. */
export const isFileStorageUnavailable = (error: unknown): boolean => error instanceof AppError && error.code === FILE_STORAGE_UNAVAILABLE;

/** `read` found an object larger than the caller allows; nothing was buffered. */
export class ObjectTooLargeError extends Error {
  readonly code = "OBJECT_TOO_LARGE";
  constructor() {
    super("The stored object is larger than allowed.");
    this.name = "ObjectTooLargeError";
  }
}

export interface WorkspaceObject {
  area: FileArea;
  relative: string;
  bytes: number;
  modifiedAt: Date;
}

/** Runs one store call; anything but our own typed refusals becomes the fixed 503, logged by code only. */
async function guard<T>(op: string, area: FileArea | "probe", fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AppError || error instanceof ObjectExistsError || error instanceof ObjectTooLargeError || error instanceof ConditionalWriteUnsupportedError) throw error;
    const status = (error as { $metadata?: { httpStatusCode?: number }; statusCode?: number })?.$metadata?.httpStatusCode ?? (error as { statusCode?: number })?.statusCode;
    const statusSuffix = status ? ` ${status}` : "";
    console.error(`[file-store] ${op} (${area}) failed: ${errorCodeOf(error)}${statusSuffix}`);
    throw fileStorageUnavailable();
  }
}

/** Reads a stream into memory, refusing past `maxBytes`. */
async function collect(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > maxBytes) {
      stream.destroy();
      throw new ObjectTooLargeError();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

export class WorkspaceFiles {
  constructor(readonly store: RemoteObjectStore) {}

  get driver(): "s3" | "azure" {
    return this.store.driver;
  }

  /**
   * Stores the whole object or nothing. `createOnly` never replaces one (ObjectExistsError); on a
   * store without conditional writes it is ConditionalWriteUnsupportedError and nothing is written.
   */
  async put(orgId: string, area: FileArea, relative: string, body: Buffer, opts: PutOptions = {}): Promise<void> {
    const key = objectKeyFor(orgId, area, relative);
    await guard("put", area, () => this.store.put(key, body, opts));
  }

  /** The object as a stream, or null when it does not exist (the caller then falls back to disk). */
  async open(orgId: string, area: FileArea, relative: string, range?: ByteRange): Promise<{ stream: Readable; bytes: number | null } | null> {
    const key = objectKeyFor(orgId, area, relative);
    return guard("open", area, () => this.store.open(key, range));
  }

  /** Size and recorded sha256 without the body, or null when it does not exist. */
  async head(orgId: string, area: FileArea, relative: string): Promise<{ bytes: number; sha256: string | null } | null> {
    const key = objectKeyFor(orgId, area, relative);
    return guard("head", area, () => this.store.head(key));
  }

  /** The whole object, or null when it does not exist. ObjectTooLargeError past `maxBytes`, before or while reading. */
  async read(orgId: string, area: FileArea, relative: string, maxBytes = Number.POSITIVE_INFINITY): Promise<Buffer | null> {
    const key = objectKeyFor(orgId, area, relative);
    return guard("read", area, async () => {
      const opened = await this.store.open(key);
      if (!opened) return null;
      if (opened.bytes !== null && opened.bytes > maxBytes) {
        opened.stream.destroy();
        throw new ObjectTooLargeError();
      }
      return collect(opened.stream, maxBytes);
    });
  }

  /** Already gone is success. */
  async remove(orgId: string, area: FileArea, relative: string): Promise<void> {
    const key = objectKeyFor(orgId, area, relative);
    await guard("remove", area, () => this.store.remove(key));
  }

  /** Every valid object under this workspace's prefix (optionally one area). Keys that are not this org's own shape are ignored. */
  async list(orgId: string, area?: FileArea): Promise<WorkspaceObject[]> {
    const prefix = area ? `${orgPrefix(orgId)}${area}/` : orgPrefix(orgId);
    const listed = await guard("list", area ?? "documents", () => this.store.list(prefix));
    const out: WorkspaceObject[] = [];
    for (const item of listed) {
      const parsed = parseObjectKey(orgId, item.key);
      if (parsed && (!area || parsed.area === area)) out.push({ ...parsed, bytes: item.bytes, modifiedAt: item.modifiedAt });
    }
    return out;
  }
}

/* ------------------------------------------------------------------------------------------ */
/* The process's store                                                                        */
/* ------------------------------------------------------------------------------------------ */

const config: FileStorageConfig = fileStorageConfigOf(env);

let resolved: WorkspaceFiles | null | undefined;
let override: WorkspaceFiles | null | undefined;

function storeFor(cfg: FileStorageConfig): WorkspaceFiles | null {
  if (cfg.driver === "s3") return new WorkspaceFiles(createS3Store(cfg));
  if (cfg.driver === "azure") return new WorkspaceFiles(createAzureStore(cfg));
  return null;
}

/** The remote store for live files, or null on the local driver (the default: today's disk code runs). */
export function remoteFileStore(): WorkspaceFiles | null {
  if (override !== undefined) return override;
  if (resolved === undefined) resolved = storeFor(config);
  return resolved;
}

/** NODE_ENV=test only: a store (a fake, or a real adapter at a test server), null for local, undefined to restore env. */
export function setRemoteFileStoreForTests(store: RemoteObjectStore | null | undefined): void {
  if (env.NODE_ENV !== "test") throw new Error("setRemoteFileStoreForTests is for tests only.");
  override = store === undefined ? undefined : store && new WorkspaceFiles(store);
}

export function activeStorageDriver(): FileStorageDriver {
  const store = remoteFileStore();
  return store ? store.driver : "local";
}

/** What the console shows: the driver and a label, never the bucket, endpoint or credentials. */
export function describeFileStorage(): { driver: FileStorageDriver; label: string } {
  const driver = activeStorageDriver();
  // A test override can differ from env; the env config only describes the driver it configures.
  const label = config.driver === driver ? fileStorageLabel(config) : DRIVER_LABELS[driver];
  return { driver, label };
}

const DRIVER_LABELS: Record<FileStorageDriver, string> = {
  local: "This server's disk",
  s3: "S3-compatible bucket",
  azure: "Azure Blob Storage container"
};

/**
 * The console's "Test connection": write, read back and delete one probe object under `_probe/`
 * (no workspace can name that prefix). The answer names the step that failed and the error code,
 * nothing else. On the local driver it probes the documents directory with a real write instead.
 */
export async function testFileStorage(): Promise<{ ok: boolean; driver: FileStorageDriver; message: string }> {
  const store = remoteFileStore();
  if (!store) {
    const probe = probeDirectory(documentsDir());
    return probe.writable
      ? { ok: true, driver: "local", message: "Files are stored on this server's disk, and the documents directory is writable." }
      : { ok: false, driver: "local", message: `The documents directory is not writable: ${probe.problem ?? "unknown problem"}` };
  }
  const key = probeObjectKey(randomBytes(12).toString("hex"));
  const body = Buffer.from(`timesphere storage probe ${new Date().toISOString()}`, "utf8");
  let step = "write";
  try {
    await store.store.put(key, body, { contentType: "text/plain", createOnly: true });
    step = "read back";
    const opened = await store.store.open(key);
    if (!opened) return { ok: false, driver: store.driver, message: "Wrote the test object, but it could not be read back." };
    const echoed = await collect(opened.stream, body.length + 1024);
    if (!echoed.equals(body)) return { ok: false, driver: store.driver, message: "Wrote the test object, but it read back different." };
    step = "delete";
    await store.store.remove(key);
    return { ok: true, driver: store.driver, message: "Wrote, read back and deleted a test object." };
  } catch (error) {
    // The code only, here and in the answer: an SDK message can carry the bucket, the key or the endpoint.
    console.error(`[file-store] connection test failed at ${step}: ${errorCodeOf(error)}`);
    if (error instanceof ConditionalWriteUnsupportedError) {
      return {
        ok: false,
        driver: store.driver,
        message: "The store does not support conditional writes (If-None-Match), which TimeSphere needs to never overwrite a file. Use a store or gateway version that does."
      };
    }
    return { ok: false, driver: store.driver, message: `Could not ${step} the test object (${errorCodeOf(error)}).` };
  } finally {
    if (step === "read back") await store.store.remove(key).catch(() => undefined);
  }
}
