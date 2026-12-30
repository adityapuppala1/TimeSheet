/**
 * WHAT: the two remote adapters live files can use (storage phase C): an S3-compatible bucket and an
 * Azure Blob container, behind one four-verb interface. Keys arrive whole (object-key.ts built them);
 * nothing here decides what a key may be.
 *
 * Same SDKs as the backup destinations (backup-destination.service.ts), loaded the same lazy way, so
 * an install on the local driver never loads either.
 *
 * NOT-FOUND IS NARROW. `open` answers null only for a definite missing object (S3 NoSuchKey, Azure
 * BlobNotFound). A missing bucket or container, refused credentials or a network failure is thrown:
 * the caller's fallback to local disk must never hide a misconfigured store.
 *
 * Errors are thrown raw from here; file-store.ts turns them into one fixed 503 and logs the code only,
 * because an SDK message can carry the bucket, the key or the endpoint.
 *
 * CREATE-ONLY IS `If-None-Match: *`. An object that is already there is ObjectExistsError (S3 412, or
 * 409 ConditionalRequestConflict when two conditional writes race; Azure 409/412). A store that does
 * not implement the header (some S3-compatible gateways answer 501 NotImplemented) is
 * ConditionalWriteUnsupportedError, so the console's "Test connection" can say so plainly.
 *
 * TIMEOUTS. Every request has a bound, so a store that stops answering frees its socket instead of
 * draining the SDK's pool (S3's default is 50) until every workspace's file I/O waits behind it:
 *  - connect: the TCP/TLS handshake;
 *  - response: until the response headers (for a put, the upload included);
 *  - idle: a body that stops arriving mid-download.
 * S3 takes all three in its request handler. Azure's client has no socket options, so a per-call
 * deadline covers connect + response, and the download body is wrapped in an idle guard.
 */
import { pipeline, Readable, Transform } from "node:stream";
import type { AzureFileStorageConfig, S3FileStorageConfig } from "../../config/file-storage-config.js";

export interface RemoteObjectInfo {
  key: string;
  bytes: number;
  modifiedAt: Date;
}

export interface PutOptions {
  contentType?: string;
  /** Refuse to replace an existing object (ObjectExistsError). */
  createOnly?: boolean;
  /** Recorded on the object as user metadata, so a later check needs no download (storage:migrate). */
  sha256?: string;
}

/** Bytes `from` up to and including `to`. */
export interface ByteRange {
  from: number;
  to: number;
}

export interface RemoteObjectStore {
  readonly driver: "s3" | "azure";
  /** All-or-nothing on both services. */
  put(key: string, body: Buffer, opts?: PutOptions): Promise<void>;
  /** null only when the object does not exist. `range`: only these bytes; the reader still counts what arrives. */
  open(key: string, range?: ByteRange): Promise<{ stream: Readable; bytes: number | null } | null>;
  /** Size and the sha256 a put recorded (null when it recorded none), without the body; null when absent. */
  head(key: string): Promise<{ bytes: number; sha256: string | null } | null>;
  /** Already gone is success. */
  remove(key: string): Promise<void>;
  list(prefix: string): Promise<RemoteObjectInfo[]>;
}

/** A createOnly put found an object already there. */
export class ObjectExistsError extends Error {
  readonly code = "OBJECT_EXISTS";
  constructor() {
    super("An object already exists under that key.");
    this.name = "ObjectExistsError";
  }
}

/** A createOnly put reached a store that does not implement `If-None-Match` (a 501). Nothing was written. */
export class ConditionalWriteUnsupportedError extends Error {
  readonly code = "CONDITIONAL_WRITE_UNSUPPORTED";
  constructor() {
    super("The store does not support conditional writes.");
    this.name = "ConditionalWriteUnsupportedError";
  }
}

export interface RemoteStoreTimeouts {
  connectMs: number;
  responseMs: number;
  idleMs: number;
}

/** Generous enough for a large upload on a slow link; short enough that a dead store frees its sockets. */
export const DEFAULT_REMOTE_TIMEOUTS: RemoteStoreTimeouts = { connectMs: 10_000, responseMs: 120_000, idleMs: 60_000 };

const statusOf = (error: unknown): number | undefined =>
  (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode ?? (error as { statusCode?: number })?.statusCode;

const nameOf = (error: unknown): string | undefined => (error as { name?: string })?.name;

/** A createOnly put's refusal as one of our two typed errors, or null for any other failure. */
function createOnlyRefusal(error: unknown, exists: { statuses: number[]; codes: string[] }): Error | null {
  const status = statusOf(error);
  if (status === 501 || nameOf(error) === "NotImplemented") return new ConditionalWriteUnsupportedError();
  const code = (error as { code?: unknown })?.code;
  if ((status !== undefined && exists.statuses.includes(status)) || exists.codes.some((c) => c === nameOf(error) || c === code)) return new ObjectExistsError();
  return null;
}

const timeoutError = (what: string) => Object.assign(new Error(`The store did not ${what} in time.`), { name: "TimeoutError", code: "ETIMEDOUT" });

/**
 * Destroys the stream when the store stops sending for `ms` while the reader is still asking for more.
 * Waiting on a slow reader (our buffer is full) is not the store's stall. Destroying the returned
 * stream destroys the source too.
 */
function withIdleTimeout(source: Readable, ms: number): Readable {
  let timer: NodeJS.Timeout | undefined;
  const guard = new Transform({
    transform(chunk, _encoding, done) {
      arm();
      done(null, chunk);
    }
  });
  function arm(): void {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (guard.readableLength >= guard.readableHighWaterMark) arm();
      else guard.destroy(timeoutError("send the rest of the object"));
    }, ms);
    timer.unref();
  }
  guard.on("close", () => clearTimeout(timer));
  arm();
  pipeline(source, guard, () => clearTimeout(timer));
  return guard;
}

/** Runs one Azure call with an abort deadline that ends when the call returns (for a download: at the headers). */
async function withDeadline<T>(ms: number, call: (abortSignal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timeoutError("answer")), ms);
  try {
    return await call(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* S3-compatible                                                                               */
/* ------------------------------------------------------------------------------------------ */

export function createS3Store(config: S3FileStorageConfig, timeouts: RemoteStoreTimeouts = DEFAULT_REMOTE_TIMEOUTS): RemoteObjectStore {
  const sdk = import("@aws-sdk/client-s3");
  const client = sdk.then(
    ({ S3Client }) =>
      new S3Client({
        region: config.region,
        ...(config.endpoint ? { endpoint: config.endpoint } : {}),
        forcePathStyle: config.forcePathStyle,
        ...(config.credentials ? { credentials: config.credentials } : {}),
        // Checksums only where the API requires them: several S3-compatible stores (older MinIO, B2,
        // some gateways) refuse the SDK's default flexible-checksum headers on every PutObject.
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
        // requestTimeout runs until the response headers; socketTimeout is the idle bound, so it also
        // ends a download whose body stops arriving.
        requestHandler: {
          connectionTimeout: timeouts.connectMs,
          requestTimeout: timeouts.responseMs,
          throwOnRequestTimeout: true,
          socketTimeout: timeouts.idleMs
        }
      })
  );

  return {
    driver: "s3",
    async put(key, body, opts = {}) {
      const { PutObjectCommand } = await sdk;
      try {
        await (await client).send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            Body: body,
            ContentLength: body.length,
            ContentType: opts.contentType ?? "application/octet-stream",
            ...(opts.sha256 ? { Metadata: { sha256: opts.sha256 } } : {}),
            ...(opts.createOnly ? { IfNoneMatch: "*" } : {})
          })
        );
      } catch (error) {
        // 409 ConditionalRequestConflict: another conditional write to the key won the race.
        throw (opts.createOnly && createOnlyRefusal(error, { statuses: [412], codes: ["PreconditionFailed", "ConditionalRequestConflict"] })) || error;
      }
    },
    async open(key, range) {
      const { GetObjectCommand } = await sdk;
      try {
        const res = await (await client).send(new GetObjectCommand({ Bucket: config.bucket, Key: key, ...(range ? { Range: `bytes=${range.from}-${range.to}` } : {}) }));
        if (!res.Body) return null;
        return { stream: res.Body as Readable, bytes: typeof res.ContentLength === "number" ? res.ContentLength : null };
      } catch (error) {
        if ((error as Error).name === "NoSuchKey") return null;
        throw error;
      }
    },
    async head(key) {
      const { HeadObjectCommand } = await sdk;
      try {
        const res = await (await client).send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
        return { bytes: res.ContentLength ?? 0, sha256: res.Metadata?.sha256 ?? null };
      } catch (error) {
        // A HEAD has no body, so S3 cannot say which thing is missing: only ever asked for a key a list just returned.
        if (nameOf(error) === "NotFound" || nameOf(error) === "NoSuchKey") return null;
        throw error;
      }
    },
    async remove(key) {
      const { DeleteObjectCommand } = await sdk;
      await (await client).send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    },
    async list(prefix) {
      const { ListObjectsV2Command } = await sdk;
      const out: RemoteObjectInfo[] = [];
      let token: string | undefined;
      do {
        const page = await (await client).send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: prefix, ContinuationToken: token }));
        for (const item of page.Contents ?? []) {
          if (item.Key) out.push({ key: item.Key, bytes: item.Size ?? 0, modifiedAt: item.LastModified ?? new Date(0) });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return out;
    }
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Azure Blob                                                                                  */
/* ------------------------------------------------------------------------------------------ */

const azureCode = (error: unknown): string | undefined => (error as { code?: string })?.code;

export function createAzureStore(config: AzureFileStorageConfig, timeouts: RemoteStoreTimeouts = DEFAULT_REMOTE_TIMEOUTS): RemoteObjectStore {
  const deadline = timeouts.connectMs + timeouts.responseMs;
  const container = import("@azure/storage-blob").then(({ BlobServiceClient, StorageSharedKeyCredential }) => {
    const service = config.connectionString
      ? BlobServiceClient.fromConnectionString(config.connectionString)
      : new BlobServiceClient(
          config.endpoint ?? `https://${config.accountName}.blob.core.windows.net`,
          new StorageSharedKeyCredential(config.accountName ?? "", config.accountKey ?? "")
        );
    return service.getContainerClient(config.container);
  });

  return {
    driver: "azure",
    async put(key, body, opts = {}) {
      const blob = (await container).getBlockBlobClient(key);
      try {
        await withDeadline(deadline, (abortSignal) =>
          blob.upload(body, body.length, {
            abortSignal,
            blobHTTPHeaders: { blobContentType: opts.contentType ?? "application/octet-stream" },
            ...(opts.sha256 ? { metadata: { sha256: opts.sha256 } } : {}),
            ...(opts.createOnly ? { conditions: { ifNoneMatch: "*" } } : {})
          })
        );
      } catch (error) {
        throw (opts.createOnly && createOnlyRefusal(error, { statuses: [409, 412], codes: ["BlobAlreadyExists"] })) || error;
      }
    },
    async open(key, range) {
      const blob = (await container).getBlockBlobClient(key);
      try {
        const res = await withDeadline(deadline, (abortSignal) => blob.download(range?.from ?? 0, range && range.to - range.from + 1, { abortSignal }));
        if (!res.readableStreamBody) return null;
        return { stream: withIdleTimeout(res.readableStreamBody as Readable, timeouts.idleMs), bytes: typeof res.contentLength === "number" ? res.contentLength : null };
      } catch (error) {
        if (statusOf(error) === 404 && azureCode(error) === "BlobNotFound") return null;
        throw error;
      }
    },
    async head(key) {
      const blob = (await container).getBlockBlobClient(key);
      try {
        const res = await withDeadline(deadline, (abortSignal) => blob.getProperties({ abortSignal }));
        return { bytes: res.contentLength ?? 0, sha256: res.metadata?.sha256 ?? null };
      } catch (error) {
        // A HEAD has no body, but Azure still names the missing thing in x-ms-error-code (the SDK puts it in
        // details.errorCode): a missing container is still an error.
        const code = azureCode(error) ?? (error as { details?: { errorCode?: string } })?.details?.errorCode;
        if (statusOf(error) === 404 && code === "BlobNotFound") return null;
        throw error;
      }
    },
    async remove(key) {
      const blob = (await container).getBlockBlobClient(key);
      await withDeadline(deadline, (abortSignal) => blob.deleteIfExists({ abortSignal }));
    },
    async list(prefix) {
      const client = await container;
      const out: RemoteObjectInfo[] = [];
      let continuationToken: string | undefined;
      // A deadline per page, not per listing: a large workspace may take many pages.
      do {
        const page = await withDeadline(deadline, (abortSignal) => client.listBlobsFlat({ prefix, abortSignal }).byPage({ continuationToken }).next());
        if (page.done) break;
        for (const item of page.value.segment.blobItems) {
          out.push({ key: item.name, bytes: item.properties.contentLength ?? 0, modifiedAt: item.properties.lastModified ?? new Date(0) });
        }
        continuationToken = page.value.continuationToken || undefined;
      } while (continuationToken);
      return out;
    }
  };
}
