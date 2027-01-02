/** The variables of the installable app on every surface a deployment is configured on, and that the server really starts the sending. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HELP_ARTICLES } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8").replace(/\r\n/g, "\n");

describe("the push key and the switch of the service worker", () => {
  it.each(["docker-compose.yml", "docker-compose.external-db.yml"])("%s forwards them, optional", (file) => {
    for (const line of ["WEB_PUSH_PRIVATE_KEY: ${WEB_PUSH_PRIVATE_KEY:-}", "WEB_PUSH_CONTACT: ${WEB_PUSH_CONTACT:-}", "SERVICE_WORKER_ENABLED: ${SERVICE_WORKER_ENABLED:-true}"]) expect(read(file)).toContain(line);
  });
  it.each([".env.example", "apps/api/.env.production.example", "apps/api/.env.uat.example"])("%s explains them and holds no key", (file) => {
    expect(read(file)).toMatch(/^WEB_PUSH_PRIVATE_KEY=""$/m);
    expect(read(file)).toMatch(/^SERVICE_WORKER_ENABLED=true$/m);
  });
  it("Helm names the key as a secret, never in the config map, and sets the rest", () => {
    const map = read("deploy/helm/timesphere/templates/configmap.yaml");
    expect(read("deploy/helm/timesphere/secrets.example.yaml")).toMatch(/^\s+WEB_PUSH_PRIVATE_KEY: "CHANGE_ME/m);
    expect(map).not.toMatch(/WEB_PUSH_PRIVATE_KEY:/);
    for (const name of ["WEB_PUSH_CONTACT:", "SERVICE_WORKER_ENABLED:"]) expect(map).toContain(name);
    expect(read("deploy/helm/timesphere/values.yaml")).toMatch(/^installableApp:\n[\s\S]*?^ {2}pushContact: ""$[\s\S]*?^ {2}serviceWorker: true$/m);
  });
  it("a new install gets its own key, and an update does not require one", () => {
    expect(read("install.sh")).toMatch(/^WEB_PUSH_PRIVATE_KEY=\$\(rand_hex32\)$/m);
    expect(read("install.ps1")).toMatch(/^WEB_PUSH_PRIVATE_KEY=\$\(New-RandomHex32\)$/m);
    expect(read("install.sh").match(/^REQUIRED_KEYS=.*$/m)![0]).not.toContain("WEB_PUSH");
    expect(read("install.ps1").match(/^\$RequiredKeys = .*$/m)![0]).not.toContain("WEB_PUSH");
  });
  it("the place for tests is offered nowhere: it is no setting", () => {
    for (const file of ["docker-compose.yml", "docker-compose.external-db.yml", ".env.example", "docs/DEPLOYMENT.md", "deploy/helm/timesphere/values.yaml"]) expect(read(file), file).not.toContain("WEB_PUSH_TEST_ORIGIN");
  });
  it("the guides name the services a firewall must let through", () => {
    for (const host of ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"]) expect(read("docs/DEPLOYMENT.md")).toContain(host);
  });
});

it("the help says when notifications stop by themselves", () => {
  const { notes } = HELP_ARTICLES.find((a) => a.id === "device-notifications")!;
  expect(notes).toContain("Without Remember me they can't be switched on");
  expect(notes).toContain("notifications then stop that long after you last used the app");
});

it("the server sends what is told, cleans at night, and never reads an address by accident", () => {
  const server = read("apps/api/src/server.ts");
  expect(server).toContain("setPushListener(sendNews)");
  expect(server).toMatch(/startPushClean\w*\(/);
  expect(TENANT_CLIENT_OMIT).toMatchObject({ pushDevice: { addressEnc: true }, pushApproval: { secretHash: true } });
});

it.each([
  ["20270301100000_web_push", ["PushSettings", "PushPersonChoice", "PushDevice"]],
  ["20270422100000_push_decisions", ["PushSettings", "PushPersonChoice", "PushApproval"]],
  ["20270423100000_company_news", ["PushSettings", "PushPersonChoice", "CompanyNewsSent"]]
])("the migration %s can run twice and touches only its own tables", (name, tables) => {
  const sql = read(`apps/api/prisma/migrations/${name}/migration.sql`);
  expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), name)).toBe(true);
  expect([...new Set([...sql.matchAll(/(?:CREATE|ALTER) TABLE (?:IF NOT EXISTS )?`(\w+)`/g)].map((m) => m[1]))].sort()).toEqual([...tables].sort());
});
it("deciding from notifications is off for everybody, and the workspace may forbid it", () => {
  const sql = read("apps/api/prisma/migrations/20270422100000_push_decisions/migration.sql");
  expect(sql).toContain("`decide` BOOLEAN NOT NULL DEFAULT false");
  expect(sql).toContain("`decideAllowed` BOOLEAN NOT NULL DEFAULT true");
});
