/**
 * WHAT: the one way a stored file's stream reaches an HTTP response (storage phase C): the `/uploads`
 * remote handler and the logo route.
 *
 * WHY NOT `.pipe(res)`: when the client goes away, `pipe` only unpipes. The source stays open, and for a
 * remote driver that source holds an SDK socket, so enough aborted downloads drain the pool (S3's
 * default is 50) and every workspace's file I/O then waits. `pipeline` destroys every stream in the
 * chain (the source, the gunzip step, the response) when any of them closes early or fails.
 *
 * A failure after the headers can only cut the connection, which `pipeline` does. The log line carries
 * the error code only, never the message (an SDK message can carry a bucket or a key); a client that
 * simply went away is not logged.
 */
import type { ServerResponse } from "node:http";
import { pipeline, type Readable } from "node:stream";
import zlib from "node:zlib";
import { errorCodeOf } from "../../utils/error-code.js";

export function streamToResponse(source: Readable, res: ServerResponse, opts: { gunzip?: boolean } = {}): void {
  const done = (error: NodeJS.ErrnoException | null) => {
    if (!error || error.code === "ERR_STREAM_PREMATURE_CLOSE") return;
    console.error(`[file-store] streaming a file failed: ${errorCodeOf(error)}`);
  };
  if (opts.gunzip) pipeline(source, zlib.createGunzip(), res, done);
  else pipeline(source, res, done);
}
