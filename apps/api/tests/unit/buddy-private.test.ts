/**
 * Private chat, the switch and the walls around it: when it may run (services/buddy/private/mode.ts), what a server refuses at start
 * (config/buddy-private-trial.ts, production-secrets.ts), and what this part of the code may not touch. Over HTTP and with a database:
 * tests/integration/buddy-private.integration.test.ts.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BUDDY_DEFAULT_SETTINGS, BUDDY_LIMITS, BUDDY_NOT_READY, BUDDY_PRIVATE_REVIEW, BUDDY_PRIVATE_TRIAL_LIMITS, effectiveBuddySettings, type BuddyPlan } from "@timesheet/shared";
import { mayTryPrivateChat, parsePrivateTrial, privateChatPossible, privateTrialProblem } from "../../src/config/buddy-private-trial.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";
import { privateTrialInProduction } from "../../src/config/production-secrets.js";
import { privateModeOf, privateRoomLock, privateRoomOf, type PrivatePersonFacts, type PrivateRoom, type PrivateRoomFacts } from "../../src/services/buddy/private/mode.js";
import { redactUrlForLog } from "../../src/utils/log-redact.js";

const API = path.resolve(import.meta.dirname, "..", "..");
const REVIEW = { by: "A named team", date: "2027-06-01", commit: "abcdef1", libraryMajor: 19 };
/** A trial that runs. Each test changes one thing. */
const facts = (over: Partial<PrivateRoomFacts> = {}): PrivateRoomFacts => ({ review: null, notReady: true, nodeEnv: "development", appEnv: undefined, trial: "acme:2027-03-31", slug: "acme", today: "2027-03-01", ...over });
/** What a live server may also say. */
const LIVE_WORDS = ["Production", "PRODUCTION", "production ", "prod", "staging", "live", "Development", "development ", ""];
const people = (count: number) => () => Promise.resolve(count);
const room = async (over: Partial<PrivateRoomFacts> = {}, count = 5) => {
  const { mode, closed } = await privateRoomOf(facts(over), people(count));
  return closed === null ? mode : `${mode} ${closed}`;
};

describe("what the server allows a workspace", () => {
  it("nothing without the review and without a trial", async () => {
    expect(await room({ trial: undefined })).toBe("OFF NOT_REVIEWED");
    expect(await room({ trial: "" })).toBe("OFF NOT_REVIEWED");
    expect(await room({ trial: "acme" })).toBe("OFF NOT_REVIEWED");
  });
  it("a trial for the workspace that is named, and for no other", async () => {
    expect(await room()).toBe("TRIAL");
    for (const slug of ["other", "acme-2", "Acme", ""]) expect(await room({ slug }), slug).toBe("OFF NOT_REVIEWED");
  });
  it("up to and with its last day, and not on the day after", async () => {
    expect(await room({ today: "2027-03-31" })).toBe("TRIAL");
    expect(await room({ today: "2027-04-01" })).toBe("OFF TRIAL_ENDED");
  });
  it("not for a day more than 90 days ahead, also when the server was not started again", async () => {
    expect(await room({ today: "2026-12-31" })).toBe("TRIAL");
    expect(await room({ today: "2026-12-30" })).toBe("OFF NOT_REVIEWED");
  });
  it("up to 25 people; the 26th closes it", async () => {
    expect(await room({}, BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax)).toBe("TRIAL");
    expect(await room({}, BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax + 1)).toBe("OFF TRIAL_FULL");
  });
  it("never a trial on a live server", async () => {
    expect(await room({ nodeEnv: "production" })).toBe("OFF NOT_REVIEWED");
    for (const nodeEnv of LIVE_WORDS) expect(await room({ nodeEnv }), nodeEnv).toBe("OFF NOT_REVIEWED");
    expect(await room({ appEnv: "Production " })).toBe("OFF NOT_REVIEWED");
    expect(await room({ nodeEnv: "test", appEnv: "uat" })).toBe("TRIAL");
  });
  it("after the review: on everywhere, without a trial and without a limit, until a release pulls it back", async () => {
    expect(await room({ review: REVIEW, notReady: false, nodeEnv: "production", trial: undefined }, 9_000)).toBe("ON");
    expect(await room({ review: REVIEW, notReady: false })).toBe("ON");
    expect(await room({ review: REVIEW, notReady: true, nodeEnv: "production" })).toBe("OFF PULLED_BACK");
    // A trial can't get past that either.
    expect(await room({ review: REVIEW, notReady: true })).toBe("OFF PULLED_BACK");
  });
  it("counts people only when everything else allows a trial", async () => {
    const count = vi.fn(people(1));
    for (const over of [{ trial: undefined }, { slug: "other" }, { nodeEnv: "production" }, { today: "2027-04-01" }, { review: REVIEW, notReady: false }]) await privateRoomOf(facts(over), count);
    expect(count).not.toHaveBeenCalled();
  });
  it("a count that fails closes it", async () => {
    await expect(privateRoomOf(facts(), () => Promise.reject(new Error("database down")))).rejects.toThrow("database down");
  });
  it("as this release is: not reviewed, and still marked as not ready", () => {
    expect(BUDDY_PRIVATE_REVIEW === null).toBe(BUDDY_NOT_READY.privateChats !== undefined);
  });
});

const OPEN: PrivateRoom = { mode: "TRIAL", closed: null, trial: { slug: "acme", until: "2027-03-31" } };
const closedRoom = (closed: NonNullable<PrivateRoom["closed"]>): PrivateRoom => ({ mode: "OFF", closed, trial: null });

describe("what is left of it for one person", () => {
  const person = async (over: Partial<PrivatePersonFacts>, device: boolean) => {
    const { mode, reason } = await privateModeOf({ room: OPEN, inPlan: true, switchedOn: true, refused: false, ...over }, () => Promise.resolve(device));
    return reason === null ? mode : `${mode} ${reason}`;
  };
  it("runs when all of them say yes", async () => {
    expect(await person({}, false)).toBe("TRIAL");
    expect(await person({ room: { mode: "ON", closed: null, trial: null } }, false)).toBe("ON");
  });
  it.each([
    ["the switch is off", { switchedOn: false }, "SETTING"],
    ["the plan ended", { inPlan: false }, "PLAN"],
    ["the trial ended", { room: closedRoom("TRIAL_ENDED") }, "TRIAL_ENDED"],
    ["the server has no trial any more", { room: closedRoom("NOT_REVIEWED") }, "TRIAL_ENDED"],
    ["there are too many people", { room: closedRoom("TRIAL_FULL") }, "TRIAL_FULL"],
    ["a release pulled it back", { room: closedRoom("PULLED_BACK") }, "PULLED_BACK"]
  ] as [string, Partial<PrivatePersonFacts>, string][])("%s: whoever has a device goes on reading, for everybody else there is nothing", async (_why, over, reason) => {
    expect(await person(over, true)).toBe(`STOPPED ${reason}`);
    expect(await person(over, false)).toBe("OFF");
  });
  it("a role or an account that is refused gets nothing, also with a device", async () => {
    for (const over of [{}, { switchedOn: false }, { inPlan: false }, { room: closedRoom("TRIAL_ENDED") }]) expect(await person({ ...over, refused: true }, true)).toBe("OFF");
  });
});

describe("no plan, exception or setting opens it", () => {
  const plan: BuddyPlan = { chat: true, groups: true, files: true, ai: true, investigations: true, private: true, maxGroupSize: BUDDY_LIMITS.groupPeopleMax, maxFileMb: BUDDY_LIMITS.fileMbMax, storageMb: 1 };
  const stored = { ...BUDDY_DEFAULT_SETTINGS, enabled: true, privateChats: true };
  it("it is off until somebody chooses otherwise", () => {
    expect(BUDDY_DEFAULT_SETTINGS.privateChats).toBe(false);
  });
  it("a stored yes counts only where the server allows it, and the plan has it", () => {
    expect(effectiveBuddySettings(stored, plan).privateChats).toBe(false);
    expect(effectiveBuddySettings(stored, plan, "OFF").privateChats).toBe(false);
    expect(effectiveBuddySettings(stored, plan, "STOPPED").privateChats).toBe(false);
    expect(effectiveBuddySettings(stored, plan, "TRIAL").privateChats).toBe(true);
    expect(effectiveBuddySettings(stored, { ...plan, private: false }, "TRIAL").privateChats).toBe(false);
    // Marked as not ready: ON does not get past it, whoever says so.
    expect(effectiveBuddySettings(stored, plan, "ON").privateChats).toBe(BUDDY_NOT_READY.privateChats === undefined);
  });
  it("the switch is locked with a plain reason unless the server allows it", () => {
    expect(privateRoomLock(OPEN)).toBeNull();
    expect(privateRoomLock(closedRoom("NOT_REVIEWED"))).toEqual({ by: "LATER", reason: "Private chat is not available yet." });
    expect(privateRoomLock(closedRoom("TRIAL_ENDED"))).toEqual({ by: "LATER", reason: "The trial of Private chat has ended." });
    expect(privateRoomLock(closedRoom("TRIAL_FULL"))!.reason).toContain("25 active employees");
    expect(privateRoomLock(closedRoom("PULLED_BACK"))!.by).toBe("LATER");
  });
});

describe("the variable of a trial", () => {
  const TODAY = "2027-03-01";
  it("absent, or a workspace and a day up to 90 days ahead", () => {
    expect(privateTrialProblem(undefined, TODAY)).toBeNull();
    expect(privateTrialProblem("acme:2027-05-30", TODAY)).toBeNull();
    // So that a server can be started again after its trial.
    expect(privateTrialProblem("acme:2027-02-01", TODAY)).toBeNull();
    expect(parsePrivateTrial(" acme-2:2027-05-30 ")).toEqual({ slug: "acme-2", until: "2027-05-30" });
  });
  it.each(["acme", "acme:", ":2027-05-30", "acme:2027-02-30", "acme:2027-13-01", "acme:30-05-2027", "acme:forever", "*:2027-05-30", "Acme:2027-05-30", "a b:2027-05-30", "acme:2027-05-30,other:2027-05-30", "true", "1"])("%s stops the server", (raw) => {
    expect(privateTrialProblem(raw, TODAY)).toContain("<workspace>:<last day>");
    expect(parsePrivateTrial(raw)).toBeNull();
  });
  it("91 days ahead stops the server", () => {
    expect(privateTrialProblem("acme:2027-05-31", TODAY)).toContain("at most 90 days ahead");
  });
  it("together with production it is refused", () => {
    expect(privateTrialInProduction({ NODE_ENV: "production", BUDDY_PRIVATE_TRIAL: "acme:2027-05-30" })).toContain("NODE_ENV=production");
    expect(privateTrialInProduction({ NODE_ENV: "production", BUDDY_PRIVATE_TRIAL: undefined })).toBeNull();
    expect(privateTrialInProduction({ NODE_ENV: "development", BUDDY_PRIVATE_TRIAL: "acme:2027-05-30" })).toBeNull();
  });
  it("and with everything that is not exactly development or test, and with the settings of a live server; without the variable nothing changes", () => {
    for (const NODE_ENV of LIVE_WORDS) {
      expect(mayTryPrivateChat({ NODE_ENV }), NODE_ENV).toBe(false);
      expect(privateTrialInProduction({ NODE_ENV, BUDDY_PRIVATE_TRIAL: "acme:2027-05-30" }), NODE_ENV).toContain(`NODE_ENV=${NODE_ENV}`);
      expect(privateTrialInProduction({ NODE_ENV }), NODE_ENV).toBeNull();
    }
    for (const APP_ENV of ["production", "Production", " PRODUCTION "]) {
      expect(mayTryPrivateChat({ NODE_ENV: "development", APP_ENV }), APP_ENV).toBe(false);
      expect(privateTrialInProduction({ NODE_ENV: "development", APP_ENV, BUDDY_PRIVATE_TRIAL: "acme:2027-05-30" })).toContain(`APP_ENV=${APP_ENV}`);
      expect(privateTrialInProduction({ NODE_ENV: "development", APP_ENV })).toBeNull();
    }
    for (const APP_ENV of [undefined, "", "uat"]) for (const NODE_ENV of ["development", "test"]) expect(mayTryPrivateChat({ NODE_ENV, APP_ENV })).toBe(true);
  });

  /** The real entry of the server. As a live one it has a weak secret, on purpose: if a check of the trial were gone, the next one would end it. Under another name nothing would, so
   *  it is killed after a while. There is nothing behind the database's address. */
  const boot = (over: Record<string, string>) =>
    new Promise<{ code: number | null; said: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { cwd: API, env: { ...process.env, NODE_ENV: "production", JWT_ACCESS_SECRET: "a".repeat(40), API_PORT: "0", DATABASE_URL: "mysql://nobody@127.0.0.1:1/none", CONTROL_DATABASE_URL: "mysql://nobody@127.0.0.1:1/none", ...over } });
      let said = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (part: Buffer) => (said += part.toString()));
      const late = setTimeout(() => child.kill("SIGKILL"), 90_000);
      child.on("close", (code) => {
        clearTimeout(late);
        resolve({ code, said });
      });
    });
  it("a live server does not start with a trial, and any server does not start with a wrong one", { timeout: 100_000 }, async () => {
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const [live, plain, wrong, other] = await Promise.all([boot({ BUDDY_PRIVATE_TRIAL: `acme:${soon}` }), boot({}), boot({ BUDDY_PRIVATE_TRIAL: "acme:forever" }), boot({ NODE_ENV: "Production", BUDDY_PRIVATE_TRIAL: `acme:${soon}` })]);
    expect(other.code).toBe(1);
    expect(other.said).toContain("FATAL: BUDDY_PRIVATE_TRIAL is set together with NODE_ENV=Production");
    expect(live.code).toBe(1);
    expect(live.said).toContain("FATAL: BUDDY_PRIVATE_TRIAL is set together with NODE_ENV=production");
    // Without it, the same server gets past this check and stops at the weak secret.
    expect(plain.code).toBe(1);
    expect(plain.said).toContain("FATAL: JWT_ACCESS_SECRET");
    expect(plain.said).not.toContain("BUDDY_PRIVATE_TRIAL");
    expect(wrong.code).toBe(1);
    expect(wrong.said).toContain("BUDDY_PRIVATE_TRIAL must be");
  });

  it("only the example for developers names it, and nothing sets it", () => {
    const root = path.resolve(API, "..", "..");
    expect(readFileSync(path.join(root, ".env.example"), "utf8")).toMatch(/^# BUDDY_PRIVATE_TRIAL=""/m);
    for (const file of ["docker-compose.yml", "docker-compose.external-db.yml", "docker-compose.https.yml", "deploy/helm/timesphere/values.yaml", "deploy/helm/timesphere/secrets.example.yaml", "deploy/helm/timesphere/templates/configmap.yaml", "apps/api/.env.production.example", "apps/api/.env.uat.example", "install.sh", "install.ps1"]) {
      expect(readFileSync(path.join(root, file), "utf8"), file).not.toContain("BUDDY_PRIVATE_TRIAL");
    }
  });
});

/* ---------- The walls ---------- */

const SRC = path.join(API, "src");
const BUDDY = path.join(SRC, "services", "buddy");
const PRIVATE = path.join(BUDDY, "private");
const tsIn = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts")).map((file) => path.join(dir, file));
const within = (file: string, dir: string) => file === dir || file.startsWith(dir + path.sep);
/** What a file imports from this project, static or not, as absolute paths. */
const importsOf = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.[^"']+)["']/g)].map((m) => path.resolve(path.dirname(file), m[1].replace(/\.js$/, ".ts")));
/** Parts that read, keep or show the text of a message. */
const AWAY = ["files", "ai", "search", "cards"].map((dir) => path.join(BUDDY, dir));
const ownFiles = [...tsIn(PRIVATE), ...readdirSync(path.join(SRC, "controllers")).filter((file) => file.startsWith("buddy-private")).map((file) => path.join(SRC, "controllers", file)), path.join(SRC, "middleware", "buddy-private-door.ts")];
const names = (files: string[]) => files.map((file) => path.relative(SRC, file));

describe("the walls around Private chat", () => {
  it("the test looks at real files", () => {
    for (const dir of AWAY) expect(existsSync(dir), dir).toBe(true);
    expect(ownFiles.length).toBeGreaterThanOrEqual(7);
    for (const file of ownFiles) for (const found of importsOf(file)) expect(existsSync(found), `${file} -> ${found}`).toBe(true);
  });
  it("nothing of it imports files, AI, search or cards", () => {
    const over = ownFiles.flatMap((file) => importsOf(file).filter((to) => AWAY.some((dir) => within(to, dir)) || /[\\/]services[\\/]ai[-.]/.test(to)).map((to) => names([file, to]).join(" -> ")));
    expect(over).toEqual([]);
  });
  it("and none of those imports anything of it, nor names its tables", () => {
    const away = [...AWAY.flatMap(tsIn), ...readdirSync(path.join(SRC, "services")).filter((file) => /^ai[-.].*\.ts$/.test(file)).map((file) => path.join(SRC, "services", file))];
    expect(away.length).toBeGreaterThan(30);
    expect(names(away.filter((file) => importsOf(file).some((to) => ownFiles.includes(to) || within(to, PRIVATE))))).toEqual([]);
    expect(names(away.filter((file) => /buddyPrivate|BuddyPrivate/.test(readFileSync(file, "utf8"))))).toEqual([]);
  });
  it("no table of it leads to a stored file or to a person's row", () => {
    const schema = readFileSync(path.join(API, "prisma", "schema.prisma"), "utf8").replaceAll("\r\n", "\n");
    const models = [...schema.matchAll(/^model (\w+) \{\n([\s\S]*?)\n\}/gm)].map((m) => ({ name: m[1], relations: [...m[2].matchAll(/^ {2}\w+ +([A-Z]\w+)(?:\[\]|\?)?(?: |$)/gm)].map((r) => r[1]).filter((type) => schema.includes(`\nmodel ${type} {`)) }));
    const own = models.filter((model) => model.name.startsWith("BuddyPrivate"));
    expect(own).toHaveLength(7);
    for (const { name, relations } of own) for (const to of relations) expect(to, name).toMatch(/^BuddyPrivate/);
    for (const { name, relations } of models.filter((model) => !own.includes(model))) expect(relations.filter((to) => to.startsWith("BuddyPrivate")), name).toEqual([]);
    // The test sees relations at all.
    expect(own.flatMap((model) => model.relations)).toContain("BuddyPrivateDevice");
  });
});

describe("what never comes out by accident", () => {
  it("the client leaves out the storage key's half and the sealed copies", () => {
    expect(TENANT_CLIENT_OMIT.buddyPrivateDevice).toEqual({ shareEnc: true });
    expect(TENANT_CLIENT_OMIT.buddyPrivateItem).toEqual({ copyEnc: true });
  });
  it("only the part that gives the share out names it", () => {
    const inCode = tsIn(SRC).filter((file) => !within(file, path.join(SRC, "generated")) && file !== path.join(SRC, "config", "prisma.ts"));
    // Clearing it happens beside the rest of the devices; reading it in one file only.
    expect(names(inCode.filter((file) => !within(file, PRIVATE) && /\bshareEnc\b/.test(readFileSync(file, "utf8"))))).toEqual([]);
    expect(names(inCode.filter((file) => file !== path.join(PRIVATE, "share.ts") && /\bshareEnc: true\b/.test(readFileSync(file, "utf8"))))).toEqual([]);
  });
  it("a log line names no person, chat or device", () => {
    const id = "9d1c2b3a-1111-4222-8333-000000000001";
    for (const [url, line] of [
      ["/api/buddy/private/state", "/api/buddy/private/state"],
      ["/api/buddy/private/devices", "/api/buddy/private/devices"],
      [`/api/buddy/private/devices/${id}`, "/api/buddy/private/devices/:id"],
      [`/api/buddy/private/devices/${id}/approve`, "/api/buddy/private/devices/:id/approve"],
      ["/api/buddy/private/devices/here/share", "/api/buddy/private/devices/here/share"],
      ["/api/buddy/private/start-again", "/api/buddy/private/start-again"],
      ...["upload", "query", "claim", "identity", "signatures"].map((what) => [`/api/buddy/private/keys/${what}`, `/api/buddy/private/keys/${what}`]),
      ["/api/buddy/private/people?q=asha", "/api/buddy/private/people?q=[redacted]"],
      ["/api/buddy/private/chats/17/messages", "/api/buddy/private/chats/:id/messages"],
      ["/api/buddy/private/inbox?after=88", "/api/buddy/private/inbox?after=[redacted]"],
      ["/api/buddy/private/inbox/received", "/api/buddy/private/inbox/received"],
      ["/api/buddy/private/events/seed-user-asha", "/api/buddy/private/events/:id"],
      ["/api/buddy/private/reports", "/api/buddy/private/reports"]
    ]) expect(redactUrlForLog(url)).toBe(line);
  });
});

it("the nightly job does its part first, in every workspace, also where Buddy Chat is off", () => {
  const worker = readFileSync(path.join(SRC, "workers", "buddy-nightly.worker.ts"), "utf8");
  expect(worker.indexOf("await runPrivateNight();")).toBeGreaterThan(0);
  expect(worker.indexOf("await runPrivateNight();")).toBeLessThan(worker.indexOf("await runBuddyNight("));
});

it("a request is read up to its own limit, by a parser that comes before the general one", () => {
  const app = readFileSync(path.join(SRC, "app.ts"), "utf8");
  const own = app.indexOf('app.use("/api/buddy/private", express.json({ limit: BUDDY_PRIVATE_LIMITS.bodyMaxBytes }));');
  expect(own).toBeGreaterThan(0);
  expect(own).toBeLessThan(app.indexOf('app.use(express.json({ limit: "2mb" }));'));
});

describe("whether a password reset has private chat devices to speak of", () => {
  const trial = { NODE_ENV: "development", BUDDY_PRIVATE_TRIAL: "acme:2027-03-31" };

  it("only for the workspace a trial names, also after its last day, and for everybody once reviewed", () => {
    expect(privateChatPossible("acme", trial, false)).toBe(true);
    expect(privateChatPossible("acme", { ...trial, BUDDY_PRIVATE_TRIAL: "acme:2020-01-01" }, false)).toBe(true);
    expect(privateChatPossible("globex", trial, false)).toBe(false);
    expect(privateChatPossible("acme", { ...trial, NODE_ENV: "production" }, false)).toBe(false);
    expect(privateChatPossible("acme", { ...trial, NODE_ENV: "Production" }, false)).toBe(false);
    expect(privateChatPossible("acme", { ...trial, APP_ENV: "production" }, false)).toBe(false);
    expect(privateChatPossible("acme", { NODE_ENV: "development" }, false)).toBe(false);
    expect(privateChatPossible("globex", { NODE_ENV: "production" }, true)).toBe(true);
  });
});
