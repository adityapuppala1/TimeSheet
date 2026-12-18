/**
 * An in-memory RemoteObjectStore (services/file-store/remote-stores.ts) for unit tests: keys are
 * stored exactly as given, so a test can assert the precise key a call site produced. `failWith`
 * makes every call throw an SDK-shaped error, to prove callers turn it into the fixed 503.
 * `conditionalWrites = false` answers a create-only put the way the adapters do for a store that
 * refuses `If-None-Match` (a 501).
 */
import { Readable } from "node:stream";
import { ConditionalWriteUnsupportedError, ObjectExistsError, type RemoteObjectStore } from "../../src/services/file-store/remote-stores.js";

export interface FakeObjectStore extends RemoteObjectStore {
  objects: Map<string, { body: Buffer; contentType?: string; sha256?: string; modifiedAt: Date }>;
  calls: string[];
  /** Every call throws this until set back to null. */
  failWith: Error | null;
  /** false: a create-only put throws ConditionalWriteUnsupportedError, like a store that answers 501. */
  conditionalWrites: boolean;
}

/** An error shaped like an AWS SDK one, carrying a bucket name and key the 503 must never echo. */
export function sdkError(name = "AccessDenied", status = 403): Error {
  return Object.assign(new Error(`Access Denied for bucket secret-bucket-name key 11111111/documents/x`), { name, $metadata: { httpStatusCode: status } });
}

export function fakeObjectStore(driver: "s3" | "azure" = "s3"): FakeObjectStore {
  const objects: FakeObjectStore["objects"] = new Map();
  const store: FakeObjectStore = {
    driver,
    objects,
    calls: [],
    failWith: null,
    conditionalWrites: true,
    async put(key, body, opts = {}) {
      store.calls.push(`put ${key}`);
      if (store.failWith) throw store.failWith;
      if (opts.createOnly && !store.conditionalWrites) throw new ConditionalWriteUnsupportedError();
      if (opts.createOnly && objects.has(key)) throw new ObjectExistsError();
      objects.set(key, { body: Buffer.from(body), contentType: opts.contentType, sha256: opts.sha256, modifiedAt: new Date() });
    },
    async open(key) {
      store.calls.push(`open ${key}`);
      if (store.failWith) throw store.failWith;
      const hit = objects.get(key);
      return hit ? { stream: Readable.from([hit.body]), bytes: hit.body.length } : null;
    },
    async head(key) {
      store.calls.push(`head ${key}`);
      if (store.failWith) throw store.failWith;
      const hit = objects.get(key);
      return hit ? { bytes: hit.body.length, sha256: hit.sha256 ?? null } : null;
    },
    async remove(key) {
      store.calls.push(`remove ${key}`);
      if (store.failWith) throw store.failWith;
      objects.delete(key);
    },
    async list(prefix) {
      store.calls.push(`list ${prefix}`);
      if (store.failWith) throw store.failWith;
      return [...objects.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, bytes: value.body.length, modifiedAt: value.modifiedAt }));
    }
  };
  return store;
}
