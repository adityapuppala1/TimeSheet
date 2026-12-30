/**
 * `node tests/private/real.mjs [--project=firefox]`: the engine through the real server. Needs Docker. It starts a database of its own, fills it with
 * the demo people, starts the API on it as a trial of Private chat, runs real.spec.ts and real-report.spec.ts, and takes everything away again. No mail server is set, so
 * nothing is sent. Not part of `npm run test:private`, whose server is a made-up one that lies.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { buildApp, buildPages } from "./build.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../../../..");
const api = resolve(root, "apps/api");
const [DB, PORT, NAME] = [34190, 34191, "timesphere-private-real"];
/** Of the demo people of prisma/seed.ts. */
// eslint-disable-next-line sonarjs/no-hardcoded-passwords -- public, of made-up people, on a database that this script makes and throws away
const PASSWORD = "Admin@12345";
const secret = () => randomBytes(32).toString("hex");
const DB_PASSWORD = secret();
const base = `mysql://root:${DB_PASSWORD}@127.0.0.1:${DB}`;
const env = {
  ...process.env,
  NODE_ENV: "development",
  APP_ENV: "",
  API_PORT: String(PORT),
  DATABASE_URL: `${base}/real_tenant`,
  CONTROL_DATABASE_URL: `${base}/real_control`,
  JWT_ACCESS_SECRET: secret(),
  JWT_REFRESH_SECRET: secret(),
  PLATFORM_ADMIN_JWT_SECRET: secret(),
  ENCRYPTION_KEY: secret(),
  HR_DATA_KEYS: `v1:${secret()}`,
  BUDDY_DATA_KEYS: `v1:${secret()}`,
  SMTP_HOST: "",
  BUDDY_PRIVATE_TRIAL: `default:${new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)}`
};
const run = (file, args, cwd = api, more = {}) => execFileSync(process.execPath, [resolve(root, "node_modules", file), ...args], { cwd, env: { ...env, ...more }, stdio: "inherit" });
// eslint-disable-next-line sonarjs/no-os-command-from-path -- a test on a developer's own computer; where Docker lies differs from one to the next
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const sql = (words) => docker("exec", NAME, "mysql", "-h127.0.0.1", "-uroot", `-p${DB_PASSWORD}`, "-e", words);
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

let server;
mkdirSync(resolve(here, "test-results"), { recursive: true });
try {
  docker("run", "-d", "--rm", "--name", NAME, "-p", `127.0.0.1:${DB}:3306`, "--tmpfs", "/var/lib/mysql:size=2g", "-e", `MYSQL_ROOT_PASSWORD=${DB_PASSWORD}`, "mysql:8.4", "--skip-log-bin");
  await until(() => sql("CREATE DATABASE IF NOT EXISTS real_tenant; CREATE DATABASE IF NOT EXISTS real_control"));
  for (const schema of ["prisma/schema.prisma", "prisma/control/schema.prisma"]) run("prisma/build/index.js", ["migrate", "deploy", `--schema=${schema}`]);
  for (const seed of ["prisma/seed.ts", "prisma/control/seed.ts"]) run("tsx/dist/cli.mjs", [seed]);
  run("tsx/dist/cli.mjs", [resolve(here, "real-people.ts")]);
  const { BUDDY_DEFAULT_SETTINGS } = await import("@timesheet/shared");
  const log = createWriteStream(resolve(here, "test-results/real-api.log"));
  server = spawn(process.execPath, [resolve(root, "node_modules/tsx/dist/cli.mjs"), "src/server.ts"], { cwd: api, env });
  for (const stream of [server.stdout, server.stderr]) stream.pipe(log, { end: false });
  await until(() => fetch(`http://127.0.0.1:${PORT}/api/buddy/status`));
  // Switched on as the administrator does it.
  const call = async (method, path, body, token) => {
    const answer = await fetch(`http://127.0.0.1:${PORT}/api${path}`, { method, headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
    if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
    return answer.json();
  };
  const { accessToken } = await call("POST", "/auth/login", { email: "superadmin@timesheet.local", password: PASSWORD });
  await call("PUT", "/buddy/settings", { version: 0, settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true, privateChats: true } }, accessToken);
  // Beside the other pages: those may be in use.
  buildPages("real");
  buildApp("real-app");
  const project = process.argv.find((one) => one.startsWith("--project=")) ?? "--project=chromium";
  run("@playwright/test/cli.js", ["test", "real.spec.ts", "real-report.spec.ts", project], here, { PRIVATE_REAL_API: `http://127.0.0.1:${PORT}`, PRIVATE_REAL_PASSWORD: PASSWORD, PRIVATE_RUN: "real" });
} catch (error) {
  console.error(String(error.stderr || error));
  process.exitCode = 1;
} finally {
  if (server?.pid && server.exitCode === null) {
    if (process.platform === "win32") execFileSync(resolve(process.env.SystemRoot ?? "C:/Windows", "System32/taskkill.exe"), ["/pid", String(server.pid), "/t", "/f"], { stdio: "ignore" });
    else server.kill();
  }
  try {
    docker("rm", "-f", NAME);
  } catch {
    // It never started.
  }
  process.exit();
}
