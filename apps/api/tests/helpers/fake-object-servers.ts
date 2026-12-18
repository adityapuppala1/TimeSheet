/**
 * In-process HTTP servers that speak just enough of the S3 REST API (path-style) and the Azure Blob REST
 * API for the REAL `@aws-sdk/client-s3` and `@azure/storage-blob` clients to run against them: put (with
 * the create-only precondition), get, delete and paged list, plus the service's own error codes for a
 * missing object, a missing bucket/container and an existing object. Signatures are not verified, only
 * that one was sent. No MinIO, Azurite or Docker is needed (none is available on the build host), so
 * these prove the request shapes and error mapping, not the real services.
 *
 * Switches a test can flip: `conditionalPut` answers every `If-None-Match: *` put with that status
 * and code (a store without conditional writes, or S3's 409 race); a key in `hang` is never
 * answered; a key in `stall` sends its headers and half its body, then nothing.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeServer {
  url: string;
  objects: Map<string, Buffer>;
  /** The sha256 user metadata each put carried, by key. */
  metadata: Map<string, string>;
  requests: Array<{ method: string; path: string; auth: string }>;
  conditionalPut: { status: number; code: string } | null;
  hang: Set<string>;
  stall: Set<string>;
  close(): Promise<void>;
}

/** Headers, then half the body, then silence (the socket stays open). */
function stallBody(res: http.ServerResponse, headers: http.OutgoingHttpHeaders, data: Buffer): void {
  res.writeHead(200, headers);
  res.write(data.subarray(0, Math.floor(data.length / 2)));
}

const xml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function body(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function listen(handler: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<void>, prefixPath: string): Promise<FakeServer & { server: http.Server }> {
  const state = {
    objects: new Map<string, Buffer>(),
    metadata: new Map<string, string>(),
    requests: [] as FakeServer["requests"],
    conditionalPut: null as FakeServer["conditionalPut"],
    hang: new Set<string>(),
    stall: new Set<string>()
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    state.requests.push({ method: req.method ?? "", path: url.pathname, auth: String(req.headers.authorization ?? "") });
    handler(req, res, url).catch(() => {
      res.statusCode = 500;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const fake = Object.assign(state, {
    server,
    url: `http://127.0.0.1:${port}${prefixPath}`,
    close: () =>
      new Promise<void>((resolve) => {
        // A hung or stalled request would otherwise keep close() waiting forever.
        server.closeAllConnections();
        server.close(() => resolve());
      })
  });
  return fake;
}

/* ------------------------------------------------------------------------------------------ */
/* S3                                                                                          */
/* ------------------------------------------------------------------------------------------ */

const LIST_PAGE = 2;

function s3Error(res: http.ServerResponse, status: number, code: string): void {
  res.writeHead(status, { "content-type": "application/xml" });
  res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message><RequestId>1</RequestId></Error>`);
}

/** Path-style: /<bucket>/<key>. Only `bucket` exists. Lists in pages of two to exercise continuation tokens. */
export async function startFakeS3(bucket: string): Promise<FakeServer> {
  const fake = await listen(async (req, res, url) => {
    const [, bucketName, ...rest] = url.pathname.split("/");
    const key = rest.map(decodeURIComponent).join("/");
    if (bucketName !== bucket) return s3Error(res, 404, "NoSuchBucket");
    if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256")) return s3Error(res, 403, "AccessDenied");
    const objects = fake.objects;
    if (fake.hang.has(key)) return;
    if (req.method === "PUT") {
      const data = await body(req);
      if (req.headers["if-none-match"] === "*" && fake.conditionalPut) return s3Error(res, fake.conditionalPut.status, fake.conditionalPut.code);
      if (req.headers["if-none-match"] === "*" && objects.has(key)) return s3Error(res, 412, "PreconditionFailed");
      objects.set(key, data);
      const sha = req.headers["x-amz-meta-sha256"];
      if (typeof sha === "string") fake.metadata.set(key, sha);
      else fake.metadata.delete(key);
      res.writeHead(200, { etag: '"e"' });
      return void res.end();
    }
    if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = Number(url.searchParams.get("continuation-token") ?? 0);
      const page = all.slice(start, start + LIST_PAGE);
      const truncated = start + LIST_PAGE < all.length;
      res.writeHead(200, { "content-type": "application/xml" });
      return void res.end(
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><Prefix>${xml(prefix)}</Prefix><KeyCount>${page.length}</KeyCount><IsTruncated>${truncated}</IsTruncated>` +
          (truncated ? `<NextContinuationToken>${start + LIST_PAGE}</NextContinuationToken>` : "") +
          page.map((k) => `<Contents><Key>${xml(k)}</Key><LastModified>2026-12-01T00:00:00.000Z</LastModified><ETag>"e"</ETag><Size>${objects.get(k)!.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`).join("") +
          "</ListBucketResult>"
      );
    }
    if (req.method === "HEAD") {
      const data = objects.get(key);
      // S3 answers a HEAD for a missing key with a bare 404 (no body, so no error code).
      if (!data) {
        res.writeHead(404);
        return void res.end();
      }
      const sha = fake.metadata.get(key);
      res.writeHead(200, { "content-length": String(data.length), etag: '"e"', "last-modified": new Date().toUTCString(), ...(sha ? { "x-amz-meta-sha256": sha } : {}) });
      return void res.end();
    }
    if (req.method === "GET") {
      const data = objects.get(key);
      if (!data) return s3Error(res, 404, "NoSuchKey");
      const headers = { "content-length": String(data.length), "content-type": "application/octet-stream", etag: '"e"', "last-modified": new Date().toUTCString() };
      if (fake.stall.has(key)) return stallBody(res, headers, data);
      res.writeHead(200, headers);
      return void res.end(data);
    }
    if (req.method === "DELETE") {
      objects.delete(key);
      fake.metadata.delete(key);
      res.writeHead(204);
      return void res.end();
    }
    s3Error(res, 405, "MethodNotAllowed");
  }, "");
  return fake;
}

/* ------------------------------------------------------------------------------------------ */
/* Azure Blob                                                                                  */
/* ------------------------------------------------------------------------------------------ */

export const AZURE_ACCOUNT = "devstoreaccount1";
/** The Azurite well-known development key: public, not a credential. */
export const AZURE_DEV_KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

function azureError(res: http.ServerResponse, status: number, code: string): void {
  res.writeHead(status, { "content-type": "application/xml", "x-ms-error-code": code, "x-ms-request-id": "1", "x-ms-version": "2025-01-05" });
  res.end(`<?xml version="1.0" encoding="utf-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
}

/** /<account>/<container>/<blob>. Only `container` exists. Lists in pages of two to exercise markers. */
export async function startFakeAzure(container: string): Promise<FakeServer & { connectionString: string }> {
  const fake = await listen(async (req, res, url) => {
    const [, account, containerName, ...rest] = url.pathname.split("/");
    const name = rest.map(decodeURIComponent).join("/");
    if (account !== AZURE_ACCOUNT) return azureError(res, 404, "ResourceNotFound");
    if (containerName !== container) return azureError(res, 404, "ContainerNotFound");
    if (!req.headers.authorization?.startsWith("SharedKey ")) return azureError(res, 403, "AuthenticationFailed");
    const objects = fake.objects;
    const headers = { "x-ms-request-id": "1", "x-ms-version": "2025-01-05", etag: '"0x1"', "last-modified": new Date("2026-12-01T00:00:00Z").toUTCString() };
    if (fake.hang.has(name)) return;
    if (req.method === "PUT") {
      const data = await body(req);
      if (req.headers["if-none-match"] === "*" && fake.conditionalPut) return azureError(res, fake.conditionalPut.status, fake.conditionalPut.code);
      if (req.headers["if-none-match"] === "*" && objects.has(name)) return azureError(res, 409, "BlobAlreadyExists");
      objects.set(name, data);
      const sha = req.headers["x-ms-meta-sha256"];
      if (typeof sha === "string") fake.metadata.set(name, sha);
      else fake.metadata.delete(name);
      res.writeHead(201, headers);
      return void res.end();
    }
    if (req.method === "GET" && url.searchParams.get("comp") === "list") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = Number(url.searchParams.get("marker") || 0);
      const page = all.slice(start, start + LIST_PAGE);
      const next = start + LIST_PAGE < all.length ? String(start + LIST_PAGE) : "";
      res.writeHead(200, { ...headers, "content-type": "application/xml" });
      return void res.end(
        `<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="${fake.url}/" ContainerName="${container}"><Prefix>${xml(prefix)}</Prefix><Blobs>` +
          page
            .map(
              (k) =>
                `<Blob><Name>${xml(k)}</Name><Properties><Last-Modified>${headers["last-modified"]}</Last-Modified><Etag>0x1</Etag><Content-Length>${objects.get(k)!.length}</Content-Length><Content-Type>application/octet-stream</Content-Type><BlobType>BlockBlob</BlobType></Properties></Blob>`
            )
            .join("") +
          `</Blobs><NextMarker>${next}</NextMarker></EnumerationResults>`
      );
    }
    if (req.method === "GET" || req.method === "HEAD") {
      const data = objects.get(name);
      if (!data) return azureError(res, 404, "BlobNotFound");
      const sha = fake.metadata.get(name);
      const blobHeaders = { ...headers, "content-length": String(data.length), "content-type": "application/octet-stream", "x-ms-blob-type": "BlockBlob", ...(sha ? { "x-ms-meta-sha256": sha } : {}) };
      if (req.method === "GET" && fake.stall.has(name)) return stallBody(res, blobHeaders, data);
      res.writeHead(200, blobHeaders);
      return void res.end(req.method === "HEAD" ? undefined : data);
    }
    if (req.method === "DELETE") {
      if (!objects.delete(name)) return azureError(res, 404, "BlobNotFound");
      fake.metadata.delete(name);
      res.writeHead(202, headers);
      return void res.end();
    }
    azureError(res, 405, "UnsupportedHttpVerb");
  }, `/${AZURE_ACCOUNT}`);
  // The same object, not a copy: a test flips `conditionalPut` on what this returns.
  return Object.assign(fake, { connectionString: `DefaultEndpointsProtocol=http;AccountName=${AZURE_ACCOUNT};AccountKey=${AZURE_DEV_KEY};BlobEndpoint=${fake.url};` });
}
