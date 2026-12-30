/**
 * Loaded into the API before anything else (`node --import`), only by run.mjs. It changes nothing that the server says or stores. It
 *  - writes down every text that the server seals itself, before it is sealed: in the database such a text could not be found,
 *  - lets no connection leave this computer, and writes down each one that was tried,
 *  - runs `mysqldump` inside the database's container, because the product's backup needs it and this computer may not have it.
 */
import childProcess from "node:child_process";
import crypto from "node:crypto";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { join } from "node:path";

const { WHOLE_EVIDENCE: evidence, WHOLE_CONTAINER: container, WHOLE_PLANT_LOG: plant } = process.env;
const note = (name, line) => appendFileSync(join(evidence, name), `${JSON.stringify(line)}\n`);

const cipherOf = crypto.createCipheriv;
crypto.createCipheriv = (algorithm, ...rest) => {
  const cipher = cipherOf(algorithm, ...rest);
  const update = cipher.update;
  cipher.update = function (data, encoding, ...more) {
    note("server-sealed.jsonl", { algorithm, text: Buffer.from(data, typeof data === "string" ? (encoding ?? "utf8") : undefined).toString("base64") });
    return update.call(this, data, encoding, ...more);
  };
  return cipher;
};

const HOME = /^(127\.\d+\.\d+\.\d+|localhost|::1|::ffff:127\.\d+\.\d+\.\d+)$/i;
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...given) {
  const first = Array.isArray(given[0]) ? given[0][0] : given[0];
  const local = typeof first === "object" ? first.path : typeof first === "string" && Number.isNaN(Number(first));
  const host = typeof first === "object" ? (first.host ?? "localhost") : typeof given[1] === "string" ? given[1] : "localhost";
  if (local || HOME.test(host)) return connect.apply(this, given);
  note("connections.jsonl", { host });
  process.nextTick(() => this.destroy(new Error(`Not from a test: ${host}`)));
  return this;
};

const { spawn } = childProcess;
childProcess.spawn = (file, args, options) => {
  if (file !== "mysqldump") return spawn(file, args, options);
  const inside = (args ?? []).map((one, n) => (args[n - 1] === "--host" ? "127.0.0.1" : args[n - 1] === "--port" ? "3306" : one));
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- a test on a developer's own computer; where Docker lies differs from one to the next
  return spawn("docker", ["exec", "-e", "MYSQL_PWD", container, "mysqldump", ...inside], options);
};
syncBuiltinESMExports();

if (plant) {
  // Each of these has to be found by the search, or it doesn't see what the server prints and where it connects to.
  console.log(`planted: ${plant}`);
  net.connect({ host: `${plant}.invalid`, port: 443 }).on("error", () => {});
}
