/**
 * `node tests/private/whole/run.mjs`: the whole of Private chat, attacked (README.md). Needs Docker. It starts a database, a mail server, a push service and the product's own server, all
 * on this computer, lets made-up people use Private chat in three browsers, and searches everything that is left. Nothing leaves this computer. Then the same search with what was
 * planted counted as a find: each place has to fail.
 *
 *   --project=firefox   one turn instead of three (firefox: Asha's first device is in Firefox; the others are used as well)
 *   --search            only the search, in what the last run left in ../test-results/whole
 *   --no-build          the pages of the last run
 *   --open              starts everything and waits, to look around by hand or to run story.spec.ts alone
 *   --no-lies           without the last part
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { buildApp, buildPages } from "../build.mjs";
import { front } from "./front.mjs";
import { mailSink, pushSink } from "./sinks.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../../../../..");
const api = resolve(root, "apps/api");
const evidence = resolve(here, "../test-results/whole");
const [DB, PORT, MAIL, PUSH, FRONT, NAME] = [34390, 34391, 34392, 34393, 34394, "timesphere-private-whole"];
const given = process.argv.slice(2);
const only = given.find((one) => one.startsWith("--project="))?.split("=")[1];
const turns = only ? [only] : ["chromium", "firefox", "webkit"];
/** Of the demo people of prisma/seed.ts. */
// eslint-disable-next-line sonarjs/no-hardcoded-passwords -- public, of made-up people, on a database that this script makes and throws away
const PASSWORD = "Admin@12345";
const secret = () => randomBytes(32).toString("hex");
const DB_PASSWORD = secret();
const base = `mysql://root:${DB_PASSWORD}@127.0.0.1:${DB}`;
const OPERATOR = `Op-${randomBytes(12).toString("hex")}-A1`;
const storage = resolve(evidence, "storage/uploads");
const env = {
  ...process.env,
  NODE_ENV: "development",
  APP_ENV: "",
  API_PORT: String(PORT),
  DATABASE_URL: `${base}/whole_tenant`,
  CONTROL_DATABASE_URL: `${base}/whole_control`,
  JWT_ACCESS_SECRET: secret(),
  JWT_REFRESH_SECRET: secret(),
  PLATFORM_ADMIN_JWT_SECRET: secret(),
  PLATFORM_ADMIN_BOOTSTRAP_PASSWORD: OPERATOR,
  ENCRYPTION_KEY: secret(),
  HR_DATA_KEYS: `v1:${secret()}`,
  BUDDY_DATA_KEYS: `v1:${secret()}`,
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: String(MAIL),
  SMTP_USER: "",
  SMTP_PASS: "",
  SMTP_SECURE: "false",
  WEB_PUSH_PRIVATE_KEY: secret(),
  WEB_PUSH_CONTACT: "mailto:operator@timesheet.local",
  WEB_PUSH_TEST_ORIGIN: `http://127.0.0.1:${PUSH}`,
  STORAGE_ROOT: storage,
  STORAGE_HR_DIR: resolve(evidence, "storage/hr"),
  STORAGE_BUDDY_DIR: resolve(evidence, "storage/buddy"),
  BUDDY_PRIVATE_TRIAL: `default:${new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)}`
};
const node = (file, args, cwd = api, more = {}) => execFileSync(process.execPath, [resolve(root, "node_modules", file), ...args], { cwd, env: { ...env, ...more }, stdio: "inherit" });
/** true: it passed. Not waited for in the way of `node`: the recorder and the sinks live in this process. */
const passes = (args, more) =>
  new Promise((done) => {
    const run = spawn(process.execPath, [resolve(root, "node_modules/@playwright/test/cli.js"), "test", ...args], { cwd: resolve(here, ".."), env: { ...env, PRIVATE_RUN: "whole-one", PRIVATE_REAL_PASSWORD: PASSWORD, ...more }, stdio: "inherit" });
    run.on("close", (code) => done(code === 0));
  });
// eslint-disable-next-line sonarjs/no-os-command-from-path -- a test on a developer's own computer; where Docker lies differs from one to the next
const docker = (args, more = {}) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...more });
const inside = (args, file) => docker(["exec", "-e", `MYSQL_PWD=${DB_PASSWORD}`, NAME, ...args], file ? { stdio: ["ignore", openSync(file, "w"), "inherit"] } : {});
const sql = (words) => inside(["mysql", "-h127.0.0.1", "-uroot", "-e", words]);
const until = async (what, times = 90) => {
  for (let at = 0; ; at++) {
    try {
      return await what();
    } catch (error) {
      if (at === times) throw error;
      await new Promise((done) => setTimeout(done, 1000));
    }
  }
};
const call = async (method, path, body, token, more = {}) => {
  const answer = await fetch(`http://127.0.0.1:${FRONT}/api${path}`, { method, headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }), ...more }, body: body && JSON.stringify(body) });
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${text}`);
  return text ? JSON.parse(text) : null;
};

/** Everybody gets notices with names and at any hour, an administrator writes an email, and the planted person writes in the ordinary chat. */
async function prepare() {
  const { BUDDY_DEFAULT_SETTINGS } = await import("@timesheet/shared");
  const { newMark, noteSecret } = await import("./evidence.ts");
  const { cast, PLANTED } = await import("./cast.ts");
  const enter = async (email) => (await call("POST", "/auth/login", { email, password: PASSWORD, rememberMe: true })).accessToken;
  const admin = await enter("superadmin@timesheet.local");
  await call("PUT", "/buddy/settings", { version: 0, settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true, privateChats: true } }, admin);
  await call("PUT", "/push/settings", { enabled: true }, admin);
  const words = `<p>Something planted in an email, ${newMark("plant: an email", "PLANT")}, with enough words around it.</p>`;
  await call("PUT", "/email-templates/reset", { subject: "Planted", bodyHtml: words }, admin);
  await call("POST", "/email-templates/reset/test", { to: "sink@timesheet.local" }, admin);
  const planted = await enter(PLANTED);
  const { createECDH } = await import("node:crypto");
  for (const turn of turns) {
    for (const { email } of Object.values(cast(turn))) {
      const token = await enter(email);
      const keys = { p256dh: createECDH("prime256v1").generateKeys("base64url"), auth: randomBytes(16).toString("base64url") };
      await call("POST", "/push/devices", { endpoint: `http://127.0.0.1:${PUSH}/${randomBytes(16).toString("hex")}`, keys }, token);
      await call("PUT", "/push/choices", { showNames: true, outsideHours: "SEND" }, token);
      const { id } = await call("GET", "/auth/me", undefined, token);
      const chat = await call("POST", "/buddy/chats/direct", { userId: id }, planted);
      await call("POST", `/buddy/chats/${chat.id}/messages`, { clientId: crypto.randomUUID(), html: `<p>${newMark(`plant: an ordinary chat message to ${email}`, "PLANT")}</p>` }, planted);
    }
  }
  // A planted key as well, as base64: the search for keys has to find it on the wire.
  const key = randomBytes(32);
  noteSecret({ what: "half", hex: key.toString("hex"), seat: "plant" });
  const { id } = await call("GET", "/auth/me", undefined, admin);
  const chat = await call("POST", "/buddy/chats/direct", { userId: id }, planted);
  await call("POST", `/buddy/chats/${chat.id}/messages`, { clientId: crypto.randomUUID(), html: `<p>${key.toString("base64")}</p>` }, planted);
  mkdirSync(storage, { recursive: true });
  writeFileSync(resolve(storage, "planted.bin"), gzipSync(newMark("plant: a file of the server", "PLANT")));
}

/** Everything that is left at the server. */
async function collect() {
  const { accessToken } = await call("POST", "/platform-admin/auth/login", { email: "platform-admin@timesphere.local", password: OPERATOR });
  const { id } = await call("POST", "/platform-admin/backups/destinations", { name: "Here", kind: "LOCAL", config: { directory: resolve(evidence, "backup") } }, accessToken);
  const orgId = sql("SELECT id FROM whole_control.Organization WHERE slug = 'default'").trim().split("\n").at(-1);
  await call("POST", `/platform-admin/backups/run/${orgId}`, { destinationId: id }, accessToken, { "x-platform-reason": encodeURIComponent("The search of the tests needs a backup") });
  node("tsx/dist/cli.mjs", [resolve(here, "unseal.ts")]);
  // As text, and once more with every binary column in hex, as the usual ways to look at a dump.
  inside(["mysqldump", "-h127.0.0.1", "-uroot", "--routines", "--triggers", "--default-character-set=utf8mb4", "--databases", "whole_tenant", "whole_control"], resolve(evidence, "dump.sql"));
  inside(["mysqldump", "-h127.0.0.1", "-uroot", "--hex-blob", "--databases", "whole_tenant", "whole_control"], resolve(evidence, "dump-hex.sql"));
  // The files of the database itself: rows that were deleted lie there for a while, and the log of its changes.
  sql("FLUSH TABLES");
  inside(["sh", "-c", "cd /var/lib/mysql && tar cf - --exclude=mysql.sock --exclude=everything.log . || true"], resolve(evidence, "database-files.tar"));
  inside(["cat", "/var/lib/mysql/everything.log"], resolve(evidence, "database-statements.log"));
  writeFileSync(resolve(evidence, "database-output.log"), docker(["logs", NAME]));
}

async function search() {
  const files = ["whole/scanner.spec.ts", "whole/search.spec.ts"];
  const clean = await passes([...files, "--project=chromium"], { WHOLE_SEARCH: "1" });
  // The same places, and now what was planted there is no longer allowed to be there.
  const report = resolve(evidence, "planted.json");
  await passes(["whole/search.spec.ts", "--project=chromium", "--reporter=json", "--grep-invert", "@always"], { WHOLE_SEARCH: "1", WHOLE_PROVE: "1", PLAYWRIGHT_JSON_OUTPUT_NAME: report });
  const specs = (suite) => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
  const all = existsSync(report) ? JSON.parse(readFileSync(report, "utf8")).suites.flatMap(specs) : [];
  console.log("\nThe search with something planted in each place. Each one has to find it, which is a failed test:");
  // Failed, and because of what was planted.
  const saw = ({ tests }) => tests.some(({ results }) => results.some(({ errors }) => errors.some(({ message }) => /plant: |of plant|\.invalid/.test(message))));
  for (const spec of all) console.log(`  ${saw(spec) ? "found " : "BLIND "} ${spec.title}`);
  return clean && all.length > 0 && all.every(saw);
}

let server;
const open = [];
let good = false;
try {
  if (!given.includes("--search")) {
    rmSync(evidence, { recursive: true, force: true });
    for (const folder of ["mail", "push", "backup", "files"]) mkdirSync(resolve(evidence, folder), { recursive: true });
    node("typescript/bin/tsc", ["-p", resolve(root, "packages/shared/tsconfig.json")]);
    if (!given.includes("--no-build")) {
      buildApp("whole-app");
      buildPages();
    }
    docker(["run", "-d", "--rm", "--name", NAME, "-p", `127.0.0.1:${DB}:3306`, "--tmpfs", "/var/lib/mysql:size=3g", "-e", `MYSQL_ROOT_PASSWORD=${DB_PASSWORD}`, "mysql:8.4", "--general-log=1", "--general-log-file=/var/lib/mysql/everything.log", "--max-allowed-packet=64M"]);
    await until(() => sql("CREATE DATABASE IF NOT EXISTS whole_tenant; CREATE DATABASE IF NOT EXISTS whole_control"));
    for (const schema of ["prisma/schema.prisma", "prisma/control/schema.prisma"]) node("prisma/build/index.js", ["migrate", "deploy", `--schema=${schema}`]);
    for (const seed of ["prisma/seed.ts", "prisma/control/seed.ts"]) node("tsx/dist/cli.mjs", [seed]);
    node("tsx/dist/cli.mjs", [resolve(here, "people.ts")]);
    open.push(await mailSink(MAIL, resolve(evidence, "mail")), await pushSink(PUSH, resolve(evidence, "push")), await front({ port: FRONT, to: PORT, file: resolve(evidence, "wire.jsonl") }));
    const { newMark } = await import("./evidence.ts");
    const log = createWriteStream(resolve(evidence, "server.log"));
    server = spawn(process.execPath, ["--import", "tsx", "--import", new URL("in-server.mjs", import.meta.url).href, "src/server.ts"], { cwd: api, env: { ...env, WHOLE_EVIDENCE: evidence, WHOLE_CONTAINER: NAME, WHOLE_PLANT_LOG: newMark("plant: printed by the server, and an address it connects to", "PLANT") } });
    for (const stream of [server.stdout, server.stderr]) stream.pipe(log, { end: false });
    await until(() => call("GET", "/buddy/status").catch((error) => { if (!/40\d/.test(error.message)) throw error; }));
    await prepare();
    if (given.includes("--open")) {
      console.log(`Ready. WHOLE_FRONT=http://127.0.0.1:${FRONT}. Make the file ${resolve(evidence, "stop")} to end it.`);
      while (!existsSync(resolve(evidence, "stop"))) await new Promise((done) => setTimeout(done, 1000));
      throw new Error("Ended by hand.");
    }
    good = true;
    for (const turn of turns) good = (await passes(["whole/story.spec.ts", `--project=${turn}`], { WHOLE_FRONT: `http://127.0.0.1:${FRONT}` })) && good;
    await collect();
  } else good = true;
  good = (await search()) && good;
  if (!given.includes("--search") && !given.includes("--no-lies")) for (const turn of turns) good = (await passes(["whole/lies.spec.ts", `--project=${turn}`])) && good;
  console.log(good ? "\nThe whole: passed." : "\nThe whole: FAILED.");
} catch (error) {
  console.error(String(error.stderr || error.stack || error));
  good = false;
} finally {
  process.exitCode = good ? 0 : 1;
  if (server?.pid && server.exitCode === null) server.kill();
  for (const close of open) close();
  if (!given.includes("--search")) {
    try {
      docker(["rm", "-f", NAME]);
    } catch {
      // It never started.
    }
  }
  process.exit();
}
