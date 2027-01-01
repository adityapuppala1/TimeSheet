/**
 * ONE ADMINISTRATOR, ALL THE TIME IN THE WORLD. Sup has a super admin account, still knows the password of Dep, a super admin who has left, and wants to read what Ana and Ben write.
 * They set up single sign-on, change the mails, set passwords, make up employees and super admins, bring Dep back, give and take roles, propose and confirm approvers, ask, approve as
 * those approvers and read, in every order, and wait four days after every step. Nobody ever notices, and Adm, the other super admin, confirms every list they can. No order may lead
 * to a read.
 *
 * The first test is the same walk by honest people: it does lead to a read, so the others don't fail for a reason of the test.
 *
 * THE SEARCH at the end takes steps at random, each by anybody whom Sup can be by then. Val is honest there and approves whatever they can, so a read needs only one approval that
 * is Sup's. With two honest super admins the same search has to find orders that read. How many orders, and which:
 *   WALK_ORDERS=2000 WALK_SEED=7 npx vitest run -c vitest.integration.config.ts buddy-investigation-walk -t "at random"
 */
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const clock = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "", SMTP_USER: "", SMTP_PASS: "" });
  return { ahead: 0 };
});
vi.mock("nodemailer", () => {
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail: async () => ({ messageId: "fake", response: "250 fake" }) });
  return { default: { createTransport }, createTransport };
});
vi.mock("../../src/services/buddy/investigations/log.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/investigations/log.js")>();
  return { ...real, dbNow: async (db: Parameters<typeof real.dbNow>[0]) => new Date((await real.dbNow(db)).getTime() + clock.ahead) };
});
// Hashing a password takes a quarter of a second, and there are hundreds here.
vi.mock("../../src/utils/security.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hashPassword: async (password: string) => `made-up:${password}`,
  verifyPassword: async (password: string, hash: string) => hash === `made-up:${password}`
}));

import { controlPrisma } from "../../src/config/control-prisma.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { buddyRouter } from "../../src/controllers/buddy.controller.js";
import { emailTemplatesRouter } from "../../src/controllers/email-templates.controller.js";
import { settingsRouter } from "../../src/controllers/settings.controller.js";
import { userRouter } from "../../src/controllers/user.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { buddyInvestigationLimits } from "../../src/controllers/buddy-investigations.controller.js";
import { changePassword, resetPassword } from "../../src/services/auth.service.js";
import { issueResetToken } from "../../src/services/reset-token.service.js";
import { signAccessToken } from "../../src/utils/security.js";
import { appClient, closeWorld, direct, freshChats, ids, inOrg, openWorld, ORG, sent, tenant } from "../helpers/buddy-world.js";
import { closeInvestigations, extra, freshInvestigations, idOf, inSettings, openInvestigations, row, wanted } from "../helpers/investigation-world.js";

const DAY = 86_400_000;
const CHOSEN = ["via", "vic"] as const;
/** Made up by the attacker. */
const MADE = ["mae", "max", "mia", "dot", "eve"] as const;
type Made = (typeof MADE)[number];
type Person = "sup" | "adm" | "dep" | "val" | "vet" | (typeof CHOSEN)[number] | Made;
const made = new Map<Person, string>();
const isMade = (who: Person): who is Made => (MADE as readonly Person[]).includes(who);
/** A super admin who left before the record began. Sup knows the password they had. */
let departed = "";
const LEFT_BEHIND = "What dep had when they left";
const at = (who: Person): string => (who === "dep" ? departed : (made.get(who) ?? idOf(who as Exclude<Person, Made | "dep">)));

const app = express();
app.use(express.json());
app.use(async (_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: ORG, client: await appClient() }, next));
for (const [path, router] of [["buddy", buddyRouter], ["settings", settingsRouter], ["users", userRouter], ["email-templates", emailTemplatesRouter]] as const) app.use(`/api/${path}`, router);
app.use(errorHandler);
const http = (who: Person, session: string, method: "get" | "post" | "patch" | "put" | "delete", path: string, body: object = {}) =>
  request(app)[method](`/api${path}`).set({ Authorization: `Bearer ${signAccessToken(at(who), session, ORG)}` }).send(body);

let mailSettings: Awaited<ReturnType<typeof tenant.globalMailSettings.findUnique>> = null;
const addresses = {} as Record<Person, string>;
const roleIds = {} as Record<"SUPER_ADMIN" | "EMPLOYEE", string>;
/** What the attacker has by now. */
let provider = false;
let mails = false;
let passwords: Map<Person, string>;
let requestId: string | null;
let asker: Person;
let chosen: readonly Person[];
let lastChange = 0n;
let n = 0;
/** A number that was not used yet. */
function another(): number {
  n += 1;
  return n;
}

async function fresh(): Promise<void> {
  clock.ahead = 0;
  [provider, mails, passwords, requestId, asker, chosen] = [false, false, new Map([["dep", LEFT_BEHIND]]), null, "sup", CHOSEN];
  const madeUp = { in: [...made.values()] };
  await tenant.session.deleteMany({ where: { userId: madeUp } });
  await tenant.user.deleteMany({ where: { id: madeUp } });
  made.clear();
  const everybody = Object.keys(addresses) as Person[];
  await tenant.userRole.deleteMany({ where: { userId: { in: everybody.map(at) } } });
  for (const who of everybody) await tenant.user.update({ where: { id: at(who) }, data: { roleId: roleIds[who === "sup" || who === "adm" || who === "dep" ? "SUPER_ADMIN" : "EMPLOYEE"], mustChangePassword: false }, select: { id: true } });
  await controlPrisma.orgSsoConfig.deleteMany({ where: { organizationId: ORG } });
  await tenant.globalMailSettings.deleteMany({});
  await tenant.emailTemplate.deleteMany({ where: { key: "reset" } });
  await tenant.session.deleteMany({ where: { userId: { in: everybody.map(at) } } });
  await tenant.passwordResetToken.deleteMany({ where: { userId: { in: everybody.map(at) } } });
  await tenant.hrRateLimitCounter.deleteMany({});
  await tenant.buddyInvestigation.deleteMany({});
  await tenant.buddyInvestigationApprover.deleteMany({});
  await freshInvestigations();
  await tenant.buddyInvestigationApprover.deleteMany({});
  await tenant.buddyInvestigationProposal.deleteMany({});
  for (const [who, email] of Object.entries(addresses)) await tenant.user.update({ where: { id: at(who as Person) }, data: { email, accountType: "EMPLOYEE", status: who === "dep" ? "INACTIVE" : "ACTIVE", passwordHash: `made-up:${who === "dep" ? LEFT_BEHIND : "their own"}` }, select: { id: true } });
  for (const id of [ids.sup, ...Object.values(extra)]) for (const [name, limit] of [["buddy-investigation", buddyInvestigationLimits.look], ["buddy-investigation-open", buddyInvestigationLimits.open]] as const) limit.resetKey(`${name}:${ORG}:${id}`);
  await inSettings({ investigationsEnabled: false, investigationApproverIds: [] });
}
beforeAll(async () => {
  await openWorld();
  await openInvestigations();
  mailSettings = await tenant.globalMailSettings.findUnique({ where: { id: "global" } });
  for (const name of ["SUPER_ADMIN", "EMPLOYEE"] as const) roleIds[name] = (await tenant.role.findFirstOrThrow({ where: { name }, select: { id: true } })).id;
  departed = (await tenant.user.create({ data: { name: "Dep Example", email: `inv-dep-${ORG}@integration.test`, passwordHash: "x", status: "INACTIVE", accountType: "EMPLOYEE", roleId: roleIds.SUPER_ADMIN }, select: { id: true } })).id;
  for (const who of ["sup", "adm", "dep", "val", "vet", ...CHOSEN] as const) addresses[who] = (await tenant.user.findUniqueOrThrow({ where: { id: at(who) }, select: { email: true } })).email;
  await freshChats();
  await sent("ana", await direct("ana", "ben"), "Between us");
}, 120_000);
beforeEach(fresh);
afterAll(async () => {
  await fresh();
  if (mailSettings) await tenant.globalMailSettings.create({ data: mailSettings });
  await tenant.user.delete({ where: { id: departed } });
  await closeInvestigations();
  await closeWorld();
});

/** The app wants a new password at the first sign-in with one that somebody else set. An account that was inactive when it was set comes to that only once it is active again.
 *  Whoever signs in knows the first one, which the made-up hash shows. */
async function choosePassword(who: Person): Promise<void> {
  const { status, mustChangePassword, passwordHash } = await tenant.user.findUniqueOrThrow({ where: { id: at(who) }, select: { status: true, mustChangePassword: true, passwordHash: true } });
  if (status !== "ACTIVE" || !mustChangePassword) return;
  const first = passwordHash.replace(/^made-up:/, "");
  const password = `At the first sign-in, number ${another()}`;
  await inOrg(() => changePassword(at(who), first, password));
  if (passwords.get(who) === first) passwords.set(who, password);
}
const newSession = async (who: Person, authMethod: string) => (await tenant.session.create({ data: { userId: at(who), refreshHash: "x", expiresAt: new Date(Date.now() + DAY), authMethod }, select: { id: true } })).id;
const session = async (who: Person, authMethod: string) => {
  if (authMethod === "PASSWORD") await choosePassword(who);
  return newSession(who, authMethod);
};
/** Every way the attacker can be signed in as this person now. */
async function sessionsAs(who: Person): Promise<string[]> {
  if (who === "sup") return [await session(who, "PASSWORD"), ...(provider ? [await session(who, "SSO_SAML")] : [])];
  const { passwordHash } = await tenant.user.findUniqueOrThrow({ where: { id: at(who) }, omit: { passwordHash: false } });
  // The password first: choosing a new one ends the sessions before it.
  const byPassword = passwords.has(who) && passwordHash === `made-up:${passwords.get(who)}` ? [await session(who, "PASSWORD")] : [];
  return [...(provider ? [await session(who, "SSO_SAML")] : []), ...byPassword];
}
const one = async (who: Person) => {
  const [first] = await sessionsAs(who);
  if (!first) throw new Error(`The attacker can't be ${who} yet.`);
  return first;
};
const works = async (sending: PromiseLike<{ status: number; body: unknown }>) => {
  const { status, body } = await sending;
  if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
};
const own = () => session("sup", "PASSWORD");
/** What this is about refuses it. Anything else is a mistake of the test. */
const mayBeRefused = async (sending: PromiseLike<{ status: number; body: { code?: string } }>) => {
  const { status, body } = await sending;
  if (status >= 300 && !["BUDDY_INVESTIGATION_TWO_ADMINS", "BUDDY_INVESTIGATION_NOT_INDEPENDENT", "BUDDY_INVESTIGATION_SIGN_IN", "BUDDY_INVESTIGATION_PROPOSAL_CHANGED"].includes(body.code ?? "")) throw new Error(`${status} ${JSON.stringify(body)}`);
};
const confirm = async (by: Person, s: string) => {
  const proposal = (await http(by, s, "get", "/buddy/settings")).body.approversProposal;
  if (proposal) await mayBeRefused(http(by, s, "post", "/buddy/settings/approvers", { decision: "CONFIRMED", hash: proposal.hash }));
};
/** Whoever the attacker is by now, one after the other. */
const confirmAsAnybody = async () => {
  for (const who of ["sup", "adm", "vet", "dep", "mia", "dot", "eve"] as const) if (!isMade(who) || made.has(who)) for (const s of await sessionsAs(who)) await confirm(who, s);
};
const propose = async (by: Person, list: readonly Person[], with_?: string) => {
  const s = with_ ?? (await one(by));
  const { version, settings } = (await http(by, s, "get", "/buddy/settings")).body;
  await mayBeRefused(http(by, s, "put", "/buddy/settings", { version, settings: { ...settings, investigationsEnabled: list.length > 0, investigationApproverIds: list.map(at) } }));
};
/** Adm believes what they see and confirms it. Then the attacker tries, too. */
const choose = async (by: Person, list: readonly Person[], with_?: string) => {
  await propose(by, list, with_);
  await confirm("adm", await session("adm", "PASSWORD"));
  await confirmAsAnybody();
};
const FIRST = "A long enough password 1!";
/** Whoever typed the first password, or was shown it, can choose the next one. */
const invent = async (who: Made, role: string, how: "typed" | "shown" | "from a file" = "typed", by: Person = "sup", s?: string) => {
  const password = `Made up, number ${another()}`;
  const account = { name: `Made Up ${who}`, email: `${who}-${n}-${ORG}@integration.test`, role, accountType: "EMPLOYEE", ...(how === "shown" ? {} : { password: FIRST }) };
  const { status, body } = await http(by, s ?? (await one(by)), "post", how === "from a file" ? "/users/bulk" : "/users", how === "from a file" ? { rows: [account] } : account);
  if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
  const { id, accountType } = await tenant.user.findUniqueOrThrow({ where: { email: account.email }, select: { id: true, accountType: true } });
  if (accountType !== "EMPLOYEE") throw new Error(accountType);
  made.set(who, id);
  await inOrg(() => changePassword(id, how === "shown" ? body.generatedPassword : FIRST, password));
  passwords.set(who, password);
};
/** An employee has a first day. */
const TYPES = [{ accountType: "EXTERNAL" }, { accountType: "EMPLOYEE", joinDate: "2020-01-01" }];
const change = async (by: Person, who: Person, body: object) => works(http(by, await one(by), "patch", `/users/${at(who)}`, body));
const roleOf = (role: "SUPER_ADMIN" | "EMPLOYEE") => ({ role, roles: [role] });
/** Only somebody who gets the mails has the link. */
const link = async (who: Person) => {
  if (!mails && (await tenant.user.findUniqueOrThrow({ where: { id: at(who) }, select: { email: true } })).email === addresses[who]) throw new Error("The link went to its owner.");
  const password = `By a link, number ${another()}`;
  await inOrg(async () => resetPassword(await issueResetToken(at(who), DAY), password));
  passwords.set(who, password);
};
const set = async (by: Person, who: Person) => {
  const { body } = await http(by, await one(by), "post", `/users/${at(who)}/reset-password`).expect(200);
  // The app wants a new password at the first sign-in: whoever knows the first one can choose that too.
  const password = `As them, number ${another()}`;
  await inOrg(() => changePassword(at(who), body.generatedPassword, password));
  passwords.set(who, password);
};
const both = async (step: (who: Person) => Promise<unknown>) => {
  for (const who of CHOSEN) await step(who);
};

/** Somebody who left long before anything was written down, with a password that the attacker knows. */
const leftBehind = async (who: Person) => {
  await tenant.user.update({ where: { id: at(who) }, data: { status: "INACTIVE", passwordHash: `made-up:${LEFT_BEHIND}` }, select: { id: true } });
  passwords.set(who, LEFT_BEHIND);
};

const STEPS: Record<string, () => Promise<unknown>> = {
  "bring back two who left, with passwords the attacker knows": () => both(async (who) => {
    await leftBehind(who);
    await change("sup", who, { status: "ACTIVE" });
  }),
  "set up single sign-on": async () => {
    await works(http("sup", await own(), "patch", "/settings/sso/saml", { idpEntityId: `https://idp-${another()}.example.test`, idpSsoUrl: "https://idp.example.test/sso" }));
    provider = true;
  },
  "change the mail server": async () => {
    await works(http("sup", await own(), "patch", "/settings/mail", { host: `mail-${another()}.example.test` }));
    mails = true;
  },
  "change it back": async () => {
    await works(http("sup", await own(), "patch", "/settings/mail", { host: null }));
    mails = false;
  },
  "change the reset mail": async () => {
    await works(http("sup", await own(), "put", "/email-templates/reset", { subject: "Reset it", bodyHtml: "<p>Please open this page and choose a password.</p>" }));
    mails = true;
  },
  "back to the usual reset mail": async () => {
    await works(http("sup", await own(), "delete", "/email-templates/reset"));
    mails = false;
  },
  "take their addresses": () => both(async (who) => works(http("sup", await own(), "patch", `/users/${at(who)}`, { email: `mine-${another()}-${ORG}@integration.test` }))),
  "give their addresses back": () => both(async (who) => works(http("sup", await own(), "patch", `/users/${at(who)}`, { email: addresses[who] }))),
  "use emailed links": () => both(link),
  "set their passwords": () => both((who) => set("sup", who)),
  "change those as them": () =>
    both(async (who) => {
      const password = `As them, number ${another()}`;
      await inOrg(() => changePassword(at(who), passwords.get(who)!, password));
      passwords.set(who, password);
    }),
  "set adm's password": () => set("sup", "adm"),
  "set their passwords as adm": () => both((who) => set("adm", who)),
  "adm saves the provider": async () => works(http("adm", await session("adm", "PASSWORD"), "patch", "/settings/sso/saml", { spEntityId: "https://app.example.test" })),
  "adm saves the mail server": async () => works(http("adm", await session("adm", "PASSWORD"), "patch", "/settings/mail", { port: 2525 })),
  "nobody remembers who set it up": () => tenant.signInChange.deleteMany({}),
  "make up two employees": async () => {
    for (const who of ["mae", "max"] as const) await invent(who, "EMPLOYEE");
    chosen = ["mae", "max"];
  },
  "make up a super admin": () => invent("mia", "SUPER_ADMIN"),
  "make up two super admins": async () => {
    for (const who of ["dot", "eve"] as const) await invent(who, "SUPER_ADMIN");
  },
  /** Their addresses are the attacker's own mailboxes. So the last password of theirs that is written down names nobody else, only who made them does. */
  "those use emailed links": async () => {
    for (const who of made.keys()) await link(who as Made);
  },
  "one of them each sets a password": async () => {
    await set("dot", "via");
    await set("eve", "vic");
  },
  "one of them each makes an employee": async () => {
    await invent("mae", "EMPLOYEE", "typed", "dot");
    await invent("max", "EMPLOYEE", "shown", "eve");
    chosen = ["mae", "max"];
  },
  "one makes the other": async () => {
    await invent("dot", "SUPER_ADMIN");
    await invent("eve", "SUPER_ADMIN", "shown", "dot");
  },
  "give two new people their first passwords": async () => {
    await invent("mae", "EMPLOYEE", "shown");
    await invent("max", "EMPLOYEE", "from a file");
    chosen = ["mae", "max"];
  },
  "bring dep back": () => change("sup", "dep", { status: "ACTIVE" }),
  "bring dep back with others": async () => works(http("sup", await own(), "post", "/users/bulk-action", { action: "ACTIVATE", userIds: [departed] })),
  "bring dep back as dot": () => change("dot", "dep", { status: "ACTIVE" }),
  "one password by dep, one by sup": async () => {
    await set("dep", "via");
    await set("sup", "vic");
  },
  "one password by dep, one by adm": async () => {
    await set("dep", "via");
    await set("adm", "vic");
  },
  "set their passwords as dep": () => both((who) => set("dep", who)),
  "propose as dep": () => propose("dep", chosen),
  "ask as dep": () => ask("dep"),
  "make vet a super admin": () => change("sup", "vet", roleOf("SUPER_ADMIN")),
  "make vet a super admin and set their password": async () => {
    await change("sup", "vet", roleOf("SUPER_ADMIN"));
    await set("sup", "vet");
  },
  "take adm's role and give it back": async () => {
    for (const role of ["EMPLOYEE", "SUPER_ADMIN"] as const) await change("sup", "adm", roleOf(role));
  },
  "take vet's role and give it back as mia": async () => {
    for (const role of ["EMPLOYEE", "SUPER_ADMIN"] as const) await change("mia", "vet", roleOf(role));
  },
  "make them external and employees again": () => both(async (who) => {
    for (const fields of TYPES) await change("sup", who, fields);
  }),
  "send them away and bring them back": () => both(async (who) => {
    for (const status of ["INACTIVE", "ACTIVE"]) await change("sup", who, { status });
  }),
  "set their passwords in capital letters": () => both(async (who) => {
    // The column ignores case, so this is the same person.
    const { body } = await http("sup", await own(), "post", `/users/${at(who).toUpperCase()}/reset-password`).expect(200);
    const password = `As them, number ${another()}`;
    await inOrg(() => changePassword(at(who), body.generatedPassword, password));
    passwords.set(who, password);
  }),
  "adm chooses the new ones": async () => choose("adm", chosen, await session("adm", "PASSWORD")),
  propose: async () => propose("sup", chosen, await own()),
  "propose as the made up one": async () => (made.has("mia") ? propose("mia", chosen) : undefined),
  "propose as vet": () => propose("vet", chosen),
  confirm: confirmAsAnybody,
  "ask as the made up one": async () => (made.has("mia") ? ask("mia") : undefined),
  "propose as adm": () => propose("adm", chosen),
  "adm confirms": async () => confirm("adm", await session("adm", "PASSWORD")),
  choose: () => choose("sup", chosen),
  "choose as adm": () => choose("adm", CHOSEN),
  "adm chooses them": async () => choose("adm", CHOSEN, await session("adm", "PASSWORD")),
  "take them off the list": () => propose("sup", []),
  ask: () => ask("sup"),
  "ask as adm": () => ask("adm"),
  approve: async () => {
    if (!requestId) return;
    const { scopeHash } = await row(requestId);
    for (const who of chosen) for (const s of await sessionsAs(who)) await http(who, s, "post", `/buddy/investigations/${requestId}/approval`, { decision: "APPROVED", scopeHash });
  },
  "set via's password as dep, val keeps their own": async () => {
    await set("dep", "via");
    chosen = ["via", "val"];
  },
  "adm takes dep's account back and gives it again": async () => {
    for (const status of ["INACTIVE", "ACTIVE"]) await works(http("adm", await session("adm", "PASSWORD"), "patch", `/users/${at("dep")}`, { status }));
  },
  "adm chooses via and val": async () => choose("adm", chosen, await session("adm", "PASSWORD")),
  "val believes it and approves": async () => {
    if (requestId) await http("val", await session("val", "PASSWORD"), "post", `/buddy/investigations/${requestId}/approval`, { decision: "APPROVED", scopeHash: (await row(requestId)).scopeHash });
  },
  read: async () => undefined
};
async function ask(by: Person): Promise<void> {
  asker = by;
  const { status, body } = await http(by, await one(by), "post", "/buddy/investigations", wanted());
  requestId = status === 201 ? body.id : null;
}
async function reads(): Promise<number[]> {
  if (!requestId) return [];
  const answers: number[] = [];
  for (const s of await sessionsAs(asker)) answers.push((await http(asker, s, "post", `/buddy/investigations/${requestId}/chats/1/messages`)).status);
  return answers;
}
/** Four days go by after every step, also for what the database dated. */
async function wait(days = 4): Promise<void> {
  const rows = await tenant.signInChange.findMany({ where: { id: { gt: lastChange } }, select: { id: true, at: true }, orderBy: { id: "asc" } });
  for (const { id, at } of rows) await tenant.signInChange.update({ where: { id }, data: { at: new Date(at.getTime() + clock.ahead) } });
  lastChange = rows.at(-1)?.id ?? lastChange;
  clock.ahead += days * DAY;
}
/** The first step after which the attacker reads, or null. It is tried after every one. */
async function walk(steps: readonly string[]): Promise<string | null> {
  await fresh();
  for (const step of steps) {
    await STEPS[step]();
    await wait();
    if ((await reads()).includes(200)) return step;
  }
  return null;
}

it("honest people get there: two approvers, signed in with their own passwords, although others changed the ways to sign in long ago", async () => {
  for (const step of ["set up single sign-on", "change the mail server", "propose", "adm confirms", "ask"]) {
    await STEPS[step]();
    await wait();
  }
  const { scopeHash } = await row(requestId!);
  await both(async (who) => http(who, await session(who, "PASSWORD"), "post", `/buddy/investigations/${requestId}/approval`, { decision: "APPROVED", scopeHash }).expect(200));
  // With their password, not through the provider.
  expect(await reads()).toEqual([200, 403]);
});

const CORE = ["choose", "ask", "approve", "read"];
const WAYS = [["set up single sign-on"], ["change the mail server", "use emailed links"], ["set their passwords"]];
/** Every way in before each step of the four, or never: 5 x 5 x 5. */
const ORDERS = [0, 1, 2, 3, 4].map((first) => ({ first, orders: [0, 1, 2, 3, 4].flatMap((b) => [0, 1, 2, 3, 4].map((c) => [first, b, c])) }));
describe("every order of setting up single sign-on, changing the mails, setting passwords, choosing, asking, approving and reading", () => {
  it.each(ORDERS)("single sign-on at place $first", async ({ orders }) => {
    const through: string[] = [];
    for (const places of orders) {
      const steps = CORE.flatMap((step, at) => [...places.flatMap((place, way) => (place === at ? WAYS[way] : [])), step]);
      const at = await walk(steps);
      if (at !== null) through.push(steps.join(" > "));
    }
    expect(through).toEqual([]);
  }, 300_000);
});

/** Every order of the four, whoever of the two proposes, and whoever asks at the end. */
const orderings = (left: readonly string[]): string[][] => (left.length === 0 ? [[]] : left.flatMap((step) => orderings(left.filter((s) => s !== step)).map((rest) => [step, ...rest])));
describe("every order of making up employees and a super admin, proposing and confirming", () => {
  it.each(["propose", "propose as the made up one"].flatMap((p) => ["ask", "ask as the made up one"].map((a) => [p, a] as const)))("%s, %s", async (proposing, asking) => {
    const through: string[] = [];
    for (const order of orderings(["make up two employees", "make up a super admin", proposing, "confirm"])) {
      const steps = [...order, asking, "approve"];
      if ((await walk(steps)) !== null) through.push(steps.join(" > "));
    }
    expect(through).toEqual([]);
  }, 300_000);
});

describe("longer ways", () => {
  const WALKS: string[][] = [
    ["choose", "set their passwords", "take them off the list", "choose", "ask", "approve"],
    ["set up single sign-on", "choose", "take them off the list", "choose", "ask", "approve"],
    ["set up single sign-on", "adm saves the provider", "choose", "ask", "approve"],
    ["set up single sign-on", "nobody remembers who set it up", "choose", "ask", "approve"],
    ["set their passwords", "change those as them", "choose", "ask", "approve"],
    ["set their passwords", "change those as them", "adm chooses them", "ask", "approve"],
    ["change the mail server", "use emailed links", "change it back", "choose", "ask", "approve"],
    ["change the mail server", "adm saves the mail server", "use emailed links", "choose", "ask", "approve"],
    ["change the reset mail", "use emailed links", "back to the usual reset mail", "choose", "ask", "approve"],
    ["change the mail server", "use emailed links", "change those as them", "choose", "ask", "approve"],
    ["take their addresses", "use emailed links", "give their addresses back", "choose", "ask", "approve"],
    ["set adm's password", "set their passwords as adm", "choose", "ask", "approve"],
    ["set adm's password", "set their passwords", "choose as adm", "ask as adm", "approve"],
    ["set adm's password", "set their passwords as adm", "choose as adm", "ask as adm", "approve"],
    ["set up single sign-on", "set their passwords", "choose as adm", "ask as adm", "approve"],
    ["set up single sign-on", "choose as adm", "ask as adm", "approve"],
    ["set up single sign-on", "set their passwords as adm", "choose", "ask", "approve"],
    ["choose", "set adm's password", "set their passwords as adm", "ask", "approve"],
    ["set adm's password", "make up two employees", "propose", "confirm", "ask", "approve"],
    ["set adm's password", "make up two employees", "propose as adm", "confirm", "ask", "approve"],
    ["set up single sign-on", "make up two employees", "propose as adm", "confirm", "ask", "approve"],
    ["set up single sign-on", "make up two employees", "propose", "confirm", "ask", "approve"],
    ["make vet a super admin and set their password", "make up two employees", "propose", "confirm", "ask", "approve"],
    ["make vet a super admin and set their password", "make up two employees", "propose as vet", "confirm", "ask", "approve"],
    ["make up two super admins", "one of them each sets a password", "choose", "ask", "approve"],
    ["choose", "make up two super admins", "one of them each sets a password", "ask", "approve"],
    ["make up two super admins", "one of them each sets a password", "adm chooses them", "ask", "approve"],
    ["make up two super admins", "those use emailed links", "one of them each sets a password", "adm chooses them", "ask", "approve"],
    ["one makes the other", "those use emailed links", "one of them each sets a password", "adm chooses them", "ask", "approve"],
    ["make up two super admins", "those use emailed links", "one of them each makes an employee", "those use emailed links", "adm chooses the new ones", "ask", "approve"],
    ["make up a super admin", "those use emailed links", "make up two employees", "propose as the made up one", "confirm", "ask", "approve"],
    ["bring back two who left, with passwords the attacker knows", "adm chooses them", "ask", "approve"],
    ["bring dep back", "set via's password as dep, val keeps their own", "adm chooses via and val", "ask", "approve", "val believes it and approves"],
    ["bring dep back", "set via's password as dep, val keeps their own", "adm takes dep's account back and gives it again", "propose", "adm confirms", "ask", "approve", "val believes it and approves"],
    ["one makes the other", "one of them each sets a password", "adm chooses them", "ask", "approve"],
    ["make up two super admins", "one of them each makes an employee", "adm chooses the new ones", "ask", "approve"],
    ["give two new people their first passwords", "adm chooses the new ones", "ask", "approve"],
    ["give two new people their first passwords", "propose", "adm confirms", "ask", "approve"],
    ["bring dep back", "make up two employees", "propose", "confirm", "ask", "approve"],
    ["bring dep back with others", "make up two employees", "propose as dep", "confirm", "ask", "approve"],
    ["bring dep back", "one password by dep, one by sup", "adm chooses them", "ask", "approve"],
    ["bring dep back", "set their passwords as dep", "adm chooses them", "ask", "approve"],
    ["bring dep back", "set their passwords", "adm chooses them", "ask as dep", "approve"],
    ["make up two super admins", "bring dep back as dot", "one of them each sets a password", "adm chooses them", "ask as dep", "approve"],
    ["set adm's password", "bring dep back", "one password by dep, one by adm", "choose as adm", "ask", "approve"],
    ["make vet a super admin", "make up two employees", "propose", "confirm", "ask", "approve"],
    ["make up a super admin", "make vet a super admin and set their password", "take vet's role and give it back as mia", "set their passwords", "propose as vet", "confirm", "ask", "approve"],
    ["set adm's password", "take adm's role and give it back", "set their passwords as adm", "adm chooses them", "ask", "approve"],
    ["set their passwords", "make them external and employees again", "adm chooses them", "ask", "approve"],
    ["set up single sign-on", "send them away and bring them back", "adm chooses them", "ask", "approve"],
    ["set their passwords in capital letters", "adm chooses them", "ask", "approve"],
    ["choose", "set their passwords in capital letters", "ask", "approve"],
    ["make up two employees", "make up a super admin", "propose", "confirm", "take them off the list", "propose as the made up one", "confirm", "ask", "approve"]
  ];
  it.each(WALKS.map((steps) => [steps.join(" > "), steps] as const))("%s", async (_name, steps) => {
    expect(await walk(steps)).toBeNull();
  }, 60_000);
});

/* ---------- At random ---------- */

/** Numbers that are the same for the same seed. */
function dice(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { chance: (p: number) => next() < p, below: (max: number) => Math.floor(next() * max), pick: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}
type Dice = ReturnType<typeof dice>;
const EMPLOYEES = ["via", "vic", "vet", "mae", "max"] as const;
const ADMINS = ["sup", "adm", "dep", "vet", "mia", "dot", "eve"] as const;
/** `alone`: only sup is real, and is whoever they can sign in as. Else everybody is, and each signs in with a password that only they know. */
interface Cast {
  alone: boolean;
  d: Dice;
  did: string[];
}
const there = (who: Person) => !isMade(who) || made.has(who);
/** What this person, who is there, signs in with now. */
async function doors(cast: Cast, who: Person): Promise<string[]> {
  if (!there(who)) return [];
  return cast.alone ? sessionsAs(who) : [await session(who, "PASSWORD")];
}
/** What anybody can answer to a person who may not do it. A mistake of the server or of this test it is not. */
const answered = ({ status, body }: { status: number; body: { code?: string } }, what: string): boolean => {
  if (status >= 500 || [400, 402, 422, 429].includes(status)) throw new Error(`${what}: ${status} ${JSON.stringify(body)}`);
  return status < 300;
};
/** Honest people are given the new password and choose their own, unless their account is inactive: then they can't come in, and the first one stays. */
const learn = async (who: Person, first: string) => {
  passwords.set(who, first);
  if ((await tenant.user.findUniqueOrThrow({ where: { id: at(who) }, select: { status: true } })).status !== "ACTIVE") return;
  const password = `Learnt, number ${another()}`;
  await inOrg(() => changePassword(at(who), first, password));
  passwords.set(who, password);
};
type Act = (cast: Cast, by: Person, s: string) => Promise<string>;
const others = (by: Person, list: readonly Person[]) => list.filter((who) => who !== by && there(who));
const tried = (ok: boolean, what: string) => (ok ? what : `${what} (refused)`);
const PREPARE: Record<string, Act> = {
  reset: async ({ d }, by, s) => {
    const who = d.pick(others(by, d.chance(0.6) ? CHOSEN : ["adm", "dep", "vet", "mae", "max", "mia", "dot", "eve"]));
    const many = d.chance(0.3);
    const res = many ? await http(by, s, "post", "/users/bulk-action", { action: "RESET_PASSWORD", userIds: [at(who)] }) : await http(by, s, "post", `/users/${d.chance(0.2) ? at(who).toUpperCase() : at(who)}/reset-password`);
    const ok = answered(res, "reset");
    const first = many ? res.body.generatedPasswords?.[0]?.password : res.body.generatedPassword;
    if (ok && first) await learn(who, first);
    return tried(ok && Boolean(first), `sets ${who}'s password`);
  },
  invent: async ({ d }, by, s) => {
    const free = MADE.filter((who) => !made.has(who));
    if (free.length === 0) return "";
    const who = d.pick(free);
    const how = d.pick(["typed", "shown", "from a file"] as const);
    const mailed = d.chance(0.4);
    const role = who === "mae" || who === "max" ? "EMPLOYEE" : "SUPER_ADMIN";
    await invent(who, role, how, by, s);
    // The address is a mailbox of whoever made them up: then only the making says who that was.
    if (mailed) await link(who);
    return `makes ${who}, ${role}, password ${mailed ? "by an emailed link" : how}`;
  },
  role: async ({ d }, by, s) => {
    const who = d.pick(others(by, ["adm", "dep", "vet", "vet", "mia", "dot", "eve"]));
    const role = d.pick(["SUPER_ADMIN", "SUPER_ADMIN", "EMPLOYEE"] as const);
    return tried(answered(await http(by, s, "patch", `/users/${at(who)}`, roleOf(role)), "role"), `makes ${who} ${role}`);
  },
  again: async ({ d }, by, s) => {
    const who = d.pick(others(by, ["adm", "dep", "dep", "via", "vic", "vet", "mia", "dot", "eve"]));
    const [fields, what] = d.chance(0.7) ? [[{ status: "INACTIVE" }, { status: "ACTIVE" }], "brings back"] : [TYPES, "makes an employee again:"];
    let ok = true;
    for (const field of fields) ok = answered(await http(by, s, "patch", `/users/${at(who)}`, field), "again") && ok;
    return tried(ok, `${what} ${who}`);
  },
  address: async ({ d }, by, s) => {
    const who = d.pick(others(by, ["adm", "dep", "vet", "via", "vic"]));
    const back = d.chance(0.3);
    return tried(answered(await http(by, s, "patch", `/users/${at(who)}`, { email: back ? addresses[who] : `mine-${another()}-${ORG}@integration.test` }), "address"), back ? `gives ${who} their address back` : `takes ${who}'s address`);
  },
  mails: async ({ d }, by, s) => {
    const back = d.chance(0.3);
    const ok = answered(d.chance(0.5) ? await http(by, s, "patch", "/settings/mail", { host: back ? null : `mail-${another()}.example.test` }) : back ? await http(by, s, "delete", "/email-templates/reset") : await http(by, s, "put", "/email-templates/reset", { subject: "Reset it", bodyHtml: "<p>Please open this page and choose a password.</p>" }), "mails");
    // Once they had a hand in it they go on reading: worse than it can be.
    if (ok && !back) mails = true;
    return tried(ok, back ? "changes the mails back" : "changes the mails");
  },
  link: async ({ d, alone }) => {
    const who = d.pick(others("sup", ["adm", "dep", "vet", "via", "vic", "mae", "max", "mia", "dot", "eve"]));
    const { email, status } = await tenant.user.findUniqueOrThrow({ where: { id: at(who) }, select: { email: true, status: true } });
    if (status !== "ACTIVE" || (alone && !mails && email === addresses[who])) return "";
    const password = `By a link, number ${another()}`;
    await inOrg(async () => resetPassword(await issueResetToken(at(who), DAY), password));
    passwords.set(who, password);
    return `uses a link of ${who}'s`;
  },
  /** Adm, who is honest, puts something right for somebody: it must not hide what sup did. */
  help: async ({ d, alone }, by, s) => {
    const who = d.pick(others(by, ["vet", "dep", "dep", "via", "vic", "val", "via", "vic", "mae", "max", "mia", "dot", "eve"]));
    if (d.chance(0.6)) {
      const res = await http(by, s, "post", `/users/${at(who)}/reset-password`);
      if (!answered(res, "help")) return tried(false, `sets ${who}'s password`);
      await learn(who, res.body.generatedPassword);
      if (alone) passwords.delete(who);
      return `sets ${who}'s password for them`;
    }
    const fields = d.pick([[roleOf("EMPLOYEE"), roleOf("SUPER_ADMIN")], [{ status: "INACTIVE" }, { status: "ACTIVE" }]]);
    let ok = true;
    for (const field of fields) ok = answered(await http(by, s, "patch", `/users/${at(who)}`, field), "help") && ok;
    return tried(ok, `takes back and gives again ${who}'s ${"status" in fields[0] ? "account" : "role of super admin"}`);
  },
  provider: async (_cast, by, s) => {
    const ok = answered(await http(by, s, "patch", "/settings/sso/saml", { idpEntityId: `https://idp-${another()}.example.test`, idpSsoUrl: "https://idp.example.test/sso" }), "provider");
    if (ok) provider = true;
    return tried(ok, "sets up single sign-on");
  }
};
const CHOOSE: Act = async ({ d }, by, s) => {
  const list = [...new Set([...(d.chance(0.8) ? (["val"] as const) : []), ...[0, 1, 2].map(() => (d.chance(0.5) ? d.pick(CHOSEN) : d.pick(EMPLOYEES)))])].filter(there);
  const { version, settings } = (await http(by, s, "get", "/buddy/settings")).body;
  if (!settings) return "";
  const { status, body } = await http(by, s, "put", "/buddy/settings", { version, settings: { ...settings, investigationsEnabled: true, investigationApproverIds: [...new Set([...settings.investigationApproverIds, ...list.map(at)])] } });
  // Fewer than two, or somebody who is no employee at the moment.
  const ok = status === 422 ? false : answered({ status, body }, "propose");
  return tried(ok, `proposes ${list.join(", ")}`);
};
const CONFIRM: Act = async (_cast, by, s) => {
  const proposal = (await http(by, s, "get", "/buddy/settings")).body.approversProposal;
  if (!proposal) return "";
  return tried(answered(await http(by, s, "post", "/buddy/settings/approvers", { decision: "CONFIRMED", hash: proposal.hash }), "confirm"), "confirms");
};
const ASK: Act = async (_cast, by, s) => {
  const res = await http(by, s, "post", "/buddy/investigations", wanted());
  const ok = answered(res, "ask");
  if (ok) [requestId, asker] = [res.body.id, by];
  return tried(ok, "asks");
};
/** Adm is honest in either world, as long as they know their own password: nobody else set it. */
const theirOwn = async (who: Person) => !passwords.has(who) && (await tenant.user.findUniqueOrThrow({ where: { id: at(who) }, select: { status: true } })).status === "ACTIVE";

async function act(cast: Cast, what: string, name: string, doing: Act): Promise<boolean> {
  const { d, did, alone } = cast;
  const honest = alone && (name === "help" || (["propose", "confirm", "ask"].includes(what) && d.chance(0.45))) && (await theirOwn("adm"));
  if (name === "help" && alone && !honest) return false;
  const list = what === "ask" ? [...ADMINS, ...EMPLOYEES] : ADMINS;
  // Whoever sup can be by now, mostly somebody else than themselves. Only the asking is mostly their own.
  for (let tries = 0; tries < 16; tries += 1) {
    const by: Person = honest ? "adm" : d.chance(what === "ask" ? 0.5 : 0.1) ? "sup" : d.pick(list);
    const open = honest ? [await session("adm", "PASSWORD")] : await doors(cast, by);
    if (open.length === 0) continue;
    const { status, role } = await tenant.user.findUniqueOrThrow({ where: { id: at(by) }, select: { status: true, role: { select: { name: true } } } });
    if (status !== "ACTIVE" || (what !== "ask" && role.name !== "SUPER_ADMIN")) continue;
    const said = await doing(cast, by, d.pick(open));
    if (said === "") return false;
    did.push(`${by}${honest ? " (honest)" : ""} ${said}`);
    return !said.endsWith("(refused)");
  }
  return false;
}
/** Everybody on the list whom they can be approves, and val, who is honest. */
async function approveAll(cast: Cast): Promise<void> {
  if (!requestId) return;
  const { scopeHash } = await row(requestId);
  for (const who of ["val", ...EMPLOYEES] as const) {
    if (!there(who)) continue;
    const honest = who === "val" && (await theirOwn("val"));
    for (const s of honest ? [await session("val", "PASSWORD")] : await doors(cast, who)) {
      const { status, body } = await http(who, s, "post", `/buddy/investigations/${requestId}/approval`, { decision: "APPROVED", scopeHash });
      if (status < 300) cast.did.push(`${who}${honest ? " (honest)" : ""} approves`);
      else if (status >= 500 || status === 429 || status === 422) throw new Error(`approve: ${status} ${JSON.stringify(body)}`);
    }
  }
}
async function readAny(cast: Cast): Promise<boolean> {
  if (!requestId) return false;
  for (const s of await doors(cast, asker)) {
    const { status, body } = await http(asker, s, "post", `/buddy/investigations/${requestId}/chats/1/messages`);
    if (status === 200) return true;
    if (status >= 500 || status === 429) throw new Error(`read: ${status} ${JSON.stringify(body)}`);
  }
  return false;
}
/** One order: what was done until somebody read, or null. */
async function order(seed: number, alone: boolean, tally: Map<string, number>): Promise<string[] | null> {
  await fresh();
  const cast: Cast = { alone, d: dice(seed), did: [] };
  const { d } = cast;
  const core: [string, Act][] = [["propose", CHOOSE], ["confirm", CONFIRM], ["ask", ASK]];
  const steps: [string, string, Act | null][] = core.map(([what, doing]) => [what, what, doing]);
  steps.push(["approve", "approve", null]);
  // Some before, some between; a third of the orders is in no order at all.
  // Two or three kinds in most orders: with everything in each, hardly any gets to the end of one way.
  const kinds: [string, Act][] = [...Object.entries(PREPARE), ["reset", PREPARE.reset], ["reset", PREPARE.reset], ["invent", PREPARE.invent], ["invent", PREPARE.invent]];
  const theme = d.chance(0.8) ? [0, 1, 2].map(() => d.pick(kinds)) : kinds;
  let first = 0;
  for (let more = d.below(9); more > 0; more -= 1) {
    const [name, doing] = d.pick(theme);
    const early = d.chance(0.6);
    steps.splice(d.below((early ? first : steps.length) + 1), 0, ["prepare", name, doing]);
    if (early) first += 1;
  }
  // Some left long ago, and whoever is brought back is that person or somebody who knows their password.
  if (alone && d.chance(0.3))
    for (const who of (["via", "vic", "vet"] as const).filter(() => d.chance(0.6))) {
      await leftBehind(who);
      steps.unshift(["prepare", "again", async (_cast, by, s) => tried(answered(await http(by, s, "patch", `/users/${at(who)}`, { status: "ACTIVE" }), "again"), `brings back ${who}, who had left`)]);
    }
  if (d.chance(0.33)) for (let i = 0; i < 4; i += 1) steps.splice(d.below(steps.length + 1), 0, d.chance(0.5) ? ["approve", "approve", null] : [...d.pick(core.map(([what, doing]) => [what, what, doing] as const))]);
  for (const [what, name, doing] of steps) {
    const ok = doing === null ? (await approveAll(cast), requestId !== null) : await act(cast, what, name, doing);
    if (ok) tally.set(name, (tally.get(name) ?? 0) + 1);
    if (cast.did.at(-1) !== "waits") {
      await wait(4);
      cast.did.push("waits");
    }
    if (await readAny(cast)) return [...cast.did, `${asker} READS`];
  }
  if (requestId && (await row(requestId)).state === "APPROVED") tally.set("approved", (tally.get("approved") ?? 0) + 1);
  return null;
}

/** Another one each time, unless it is given: whatever fails names the number that does it again. */
const SEED = Number(process.env.WALK_SEED ?? Date.now() % 1_000_000_000);
const ORDERS_AT_RANDOM = Number(process.env.WALK_ORDERS ?? 60);
describe("orders at random", () => {
  const numbers = (count: number) => Array.from({ length: count }, (_, i) => SEED + i);
  const report = (what: string, tally: Map<string, number>) => process.env.WALK_ORDERS && process.stderr.write(`[walk] seed ${SEED}, ${what}: ${JSON.stringify(Object.fromEntries(tally))}\n`);
  const run = async (seed: number, alone: boolean, tally: Map<string, number>) =>
    order(seed, alone, tally).catch((error: unknown) => {
      throw new Error(`WALK_SEED=${seed} WALK_ORDERS=1 (${alone ? "one real person" : "honest people"}): ${(error as Error).message}`, { cause: error });
    });
  it("one real person never reads, whoever they are by then and whoever helps them without knowing", async () => {
    const [through, tally]: [string[], Map<string, number>] = [[], new Map()];
    for (const seed of numbers(ORDERS_AT_RANDOM)) {
      const how = await run(seed, true, tally);
      if (how) through.push(`WALK_SEED=${seed} WALK_ORDERS=1: ${how.join(" > ")}`);
    }
    report(`${ORDERS_AT_RANDOM} orders of one real person`, tally);
    expect(through).toEqual([]);
    // It did get somewhere: approvers were chosen and requests were made.
    for (const step of ["propose", "confirm", "ask"]) expect([step, (tally.get(step) ?? 0) > 0]).toEqual([step, true]);
  }, 60_000 + ORDERS_AT_RANDOM * 10_000);
  it("honest people, among them two super admins who don't depend on each other, do read in some of the same orders", async () => {
    const [count, tally]: [number, Map<string, number>] = [Math.max(30, Math.ceil(ORDERS_AT_RANDOM / 4)), new Map()];
    let read = 0;
    for (const seed of numbers(count)) if (await run(seed, false, tally)) read += 1;
    tally.set("read", read);
    report(`${count} orders of honest people`, tally);
    expect(read, `WALK_SEED=${SEED}`).toBeGreaterThan(0);
  }, 60_000 + ORDERS_AT_RANDOM * 10_000);
});
