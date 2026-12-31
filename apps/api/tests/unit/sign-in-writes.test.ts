/**
 * EVERY WRITE to somebody's password, address, roles, account type, status or deletion, and to every setting that people sign in by, is in the list below: with the rows it writes
 * down (services/sign-in-record.ts) in the same transaction, or with the reason why it needs none. A new one fails here until somebody has thought about it: investigations in Buddy
 * Chat go by that record, and one way that isn't in it lets one administrator be several people.
 *
 * The same for every write to a session, which is what a password is for: who makes one, and who ends them when a password or an account is taken away.
 *
 * It reads the source, not the types. A write through a name made up while the program runs (`db[table]`), or through another name for the table (`const u = tx.user`, `const { user } = tx`),
 * is found as well, and has to be in the list or written plainly.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const API = fileURLToPath(new URL("../../", import.meta.url));
const files = [...(readdirSync(path.join(API, "src"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && !f.startsWith("generated")).map((f) => `src/${f.split(path.sep).join("/")}`), "prisma/seed.ts"];

/** Of an account, only these fields matter. Of the other tables, everything. */
const FIELDS = new Set(["passwordHash", "email", "role", "roleId", "userRoles", "status", "accountType", "deletedAt", "isAgent", "createdAt", "id"]);
const TABLES = new Set(["user", "userRole", "role", "globalMailSettings", "emailTemplate", "orgSsoConfig", "orgAuthMethod", "scimSettings", "apiKey", "mcpCredential", "passwordResetToken", "signInRecord", "signInChange", "session", "deviceKey"]);
const WRITES = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany"]);
const READS = "findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|count|aggregate|groupBy";
/** MySQL takes the words in any case, and the names too where the disk does. `${}`: a name that can't be seen from here. */
const RAW = /\b(?:UPDATE|INTO|FROM|TABLE|JOIN|REPLACE)\s+(?:(?:IGNORE|LOW_PRIORITY|QUICK)\s+)*(?:`?\w+`?\s*\.\s*)?`?((?:User|UserRole|Role|GlobalMailSettings|EmailTemplate|SignInRecord|SignInChange|Session|DeviceKey|PasswordResetToken|McpCredential|ApiKey|ScimSettings|OrgSsoConfig|OrgAuthMethod)(?![\w-])|\$\{)/i;
const CHANGES = /\b(?:UPDATE|INSERT|REPLACE|DELETE|ALTER|DROP|TRUNCATE)\b/i;
/** Outside of a call that runs SQL: a sentence of ours can hold the same words. */
const LOOKS_LIKE_SQL = /\bUPDATE\s[^;]*\sSET\s|\bINSERT\s+(?:IGNORE\s+)?INTO\s|\bREPLACE\s+INTO\s|\bDELETE\s+(?:\w+\s+)?FROM\s|\b(?:ALTER|DROP|TRUNCATE)\s+TABLE\s/i;

interface Write {
  where: string;
  client: string;
  /** The function that was given this client: the callback of the transaction. */
  given: ts.Node | null;
  /** The whole route or function it is in. */
  outer: ts.Node;
}

const isFunction = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);
/** What somebody reading the file would call it. */
function nameOf(fn: ts.Node): string | null {
  if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return fn.name.getText();
  const up = fn.parent;
  if (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up)) return up.name.getText();
  // router.patch("/:id", ..., handler)
  if (ts.isCallExpression(up) && ts.isPropertyAccessExpression(up.expression) && up.arguments[0] && ts.isStringLiteral(up.arguments[0]) && /router$/i.test(up.expression.expression.getText())) return `${up.expression.name.text.toUpperCase()} ${up.arguments[0].text}`;
  return null;
}
function places(node: ts.Node): { name: string; outer: ts.Node } {
  let [name, outer] = ["(file)", node];
  for (let n: ts.Node = node; n.parent; n = n.parent) {
    const found = isFunction(n) ? nameOf(n) : null;
    if (found !== null && found !== "change") [name, outer] = [found, n];
  }
  return { name, outer };
}
/** Does this value hold a field that matters, or something that can't be seen from here? */
function matters(value: ts.Expression | undefined): boolean {
  if (value === undefined) return true;
  if (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) return matters(value.expression);
  if (ts.isConditionalExpression(value)) return matters(value.whenTrue) || matters(value.whenFalse);
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return matters(value.right);
  if (ts.isArrayLiteralExpression(value)) return value.elements.some(matters);
  // It sets one other field and says so in its own file.
  if (ts.isCallExpression(value)) return value.expression.getText() !== "signInResetBy";
  if (!ts.isObjectLiteralExpression(value)) return true;
  return value.properties.some((p) => (ts.isSpreadAssignment(p) ? matters(p.expression) : !p.name || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) || FIELDS.has(p.name.text)));
}
const property = (o: ts.Expression | undefined, name: string): ts.Expression | undefined | null => {
  if (!o || !ts.isObjectLiteralExpression(o) || o.properties.some(ts.isSpreadAssignment)) return undefined;
  const p = o.properties.find((x) => x.name?.getText() === name);
  if (!p) return null;
  return ts.isPropertyAssignment(p) ? p.initializer : undefined;
};
const dataMatters = (arg: ts.Expression | undefined, method: string): boolean => {
  if (method.startsWith("delete")) return true;
  const parts = method === "upsert" ? ["create", "update"] : ["data"];
  // Making an account always matters.
  if (method.startsWith("create") || method === "upsert") return true;
  return parts.some((name) => {
    const value = property(arg, name);
    return value !== null && matters(value);
  });
};

const bare = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) ? bare(n.expression) : n);
/** What this file calls a database, by its name or by what is done with it. */
function clientsIn(text: string): (n: ts.Expression, surely?: boolean) => boolean {
  const used = new Set([...text.matchAll(new RegExp(`\\b(\\w+)\\??\\.(?:\\w+\\??\\.(?:${READS}|${[...WRITES].join("|")})|\\$(?:transaction|executeRaw|queryRaw|extends)\\w*)\\b`, "g"))].map((m) => m[1]));
  // Said of their type, where they are given to a function.
  const typed = new Set<string>();
  for (const m of text.matchAll(/\b(\w+)\??: *(?:Prisma\.TransactionClient|PrismaClient|Db|Tx|BuddyDb)\b/g)) typed.add(m[1]);
  // `this.x` and what is only called with a method of its own are no databases.
  for (const no of ["this", "z", "Math", "Object", "Promise", "Array", "req", "res"]) used.delete(no);
  return (n, surely = false) => {
    const it = bare(n);
    if (ts.isCallExpression(it)) return /(?:prisma|client|tenantdb)\w*\(/i.test(`${it.expression.getText()}(`);
    const name = ts.isIdentifier(it) ? it.text : ts.isPropertyAccessExpression(it) ? it.name.text : "";
    return typed.has(name) || (!surely && used.has(name)) || /^(?:tx|db|trx)$|prisma$|client$/i.test(name);
  };
}

function writesIn(file: string, text = readFileSync(path.join(API, file), "utf8")): Write[] {
  const isClient = clientsIn(text);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Write[] = [];
  const add = (node: ts.Node, what: string, client: string) => {
    let given: ts.Node | null = null;
    for (let n: ts.Node | undefined = node; n && !given; n = n.parent) if (isFunction(n) && n.parameters.some((p) => p.name.getText() === client)) given = n;
    const { name, outer } = places(node);
    found.push({ where: `${file.replace(/^src\//, "")} ${name}: ${what}`, client, given, outer });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && WRITES.has(node.expression.name.text)) {
      const [method, on] = [node.expression.name.text, bare(node.expression.expression)];
      // Another name for a table: `u.update({ where, data })`. What isn't one takes no such object.
      if (ts.isIdentifier(on) && (/Many|upsert/.test(method) || (node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0]) && node.arguments[0].properties.some((p) => /^(where|data|select)$/.test(p.name?.getText() ?? ""))))) add(node, `${on.text}.${method} by another name`, "");
      if (ts.isPropertyAccessExpression(on) && TABLES.has(on.name.text) && (on.name.text !== "user" || dataMatters(node.arguments[0], method))) add(node, `${on.name.text}.${method}`, on.expression.getText());
      if (ts.isElementAccessExpression(on) || /\[/.test(on.getText().replace(/\(.*\)/s, ""))) add(node, `[].${method}`, "");
    }
    // The table itself, taken as a value: `const u = tx.user`, `helper(tx.user)`, `tx.user["update"]`.
    if (ts.isPropertyAccessExpression(node) && TABLES.has(node.name.text) && isClient(node.expression)) {
      let up: ts.Node = node;
      while (ts.isParenthesizedExpression(up.parent) || ts.isAsExpression(up.parent) || ts.isNonNullExpression(up.parent)) up = up.parent;
      if (!ts.isPropertyAccessExpression(up.parent)) add(node, `${node.name.text} as a value`, "");
    }
    // `db[name]` that isn't called at once, and `const { user } = tx`, also in what a function is given.
    if (ts.isElementAccessExpression(node) && isClient(node.expression, true) && !ts.isPropertyAccessExpression(node.parent) && !ts.isNumericLiteral(node.argumentExpression)) add(node, "[] as a value", "");
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isObjectBindingPattern(node.name)) {
      const from = node.initializer ? isClient(node.initializer) : /TransactionClient|PrismaClient/.test(node.type?.getText() ?? "");
      for (const e of from ? node.name.elements : []) {
        const name = (e.propertyName ?? e.name).getText();
        if (e.dotDotDotToken || TABLES.has(name.replace(/^["']|["']$/g, "")) || name.startsWith("[")) add(e, `${name} as a value`, "");
      }
    }
    // A write of another table that reaches an account through it.
    if (ts.isPropertyAssignment(node) && /^(user|userRoles|manager|users)$/.test(node.name.getText()) && ts.isObjectLiteralExpression(node.initializer) && node.initializer.properties.some((p) => /^(create|createMany|update|updateMany|upsert|connectOrCreate|delete|deleteMany)$/.test(p.name?.getText() ?? ""))) {
      let call: ts.Node = node;
      while (call.parent && !ts.isCallExpression(call)) call = call.parent;
      if (!/\.user\.\w+$/.test((call as ts.CallExpression).expression?.getText() ?? "")) add(node, `nested ${node.name.getText()}`, "");
    }
    if ((ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node) || ts.isStringLiteral(node)) && !ts.isImportDeclaration(node.parent)) {
      const sql = node.getText().replaceAll("\\`", "`").replace(/\bFOR\s+UPDATE\b/gi, "").replace(/\bON\s+DUPLICATE\s+KEY\s+UPDATE\b/gi, "SET");
      const table = RAW.exec(sql)?.[1];
      const run = /(?:\$(?:execute|query)Raw(?:Unsafe)?|Prisma\.(?:sql|raw))\b/.test((ts.isTaggedTemplateExpression(node.parent) ? node.parent.tag : ts.isCallExpression(node.parent) ? node.parent.expression : node).getText().slice(0, 200));
      if (table && CHANGES.test(sql) && (run || LOOKS_LIKE_SQL.test(sql))) add(node, `raw ${table}`, "");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
const all = files.flatMap((file) => writesIn(file));

/** The rows it writes down by the same transaction. */
type Listed = readonly string[] | string;
const OWN_PROFILE = "their own profile: name, picture, phone and the like";
const TELLS_NOTHING = "says when it was used or tried, or takes it away; gives nobody a way in";
const ENDS = "ends sessions";
const SCIM = "whoever has this token is the directory: every row it writes names nobody, so nobody it touched is separate from anybody";
const LIST: Record<string, Listed> = {
  // Making an account
  "controllers/scim.controller.ts POST /:orgSlug/v2/Users: user.create": ["CREATED"],
  "controllers/user.controller.ts createImportedUser: user.create": ["CREATED", "PASSWORD"],
  "services/auth.service.ts provisionSsoUser: user.create": ["CREATED"],
  "services/join-request.service.ts approveJoinRequest: user.create": ["CREATED"],
  "services/join-request.service.ts approveJoinRequest: userRole.create": ["CREATED"],
  "services/user-create.service.ts insertUserTx: user.create": ["CREATED", "PASSWORD"],
  "services/agent-identity.ts createAgentIdentity: user.create": "an AI teammate: no password anybody knows, and never an Employee account. Without a row it counts as not separate",
  "prisma/seed.ts seedTenant: user.create": ["CREATED", "PASSWORD"],
  "prisma/seed.ts seedTenant: user.upsert": "accounts for a demo, and system accounts that nobody signs in to. Without a row they count as not separate",
  // Passwords, addresses, roles, types, and coming back
  "controllers/platform-admin.controller.ts POST /organizations/:id/reset-admin-password: user.update": ["PASSWORD"],
  "controllers/scim.controller.ts writeScimStatus: user.update": ["ACTIVE"],
  "controllers/user.controller.ts ACTIVATE: user.update": ["ACTIVE"],
  "controllers/user.controller.ts RESET_PASSWORD: user.update": ["PASSWORD"],
  "controllers/user.controller.ts PATCH /:id: user.update": ["ACTIVE", "EMAIL", "PASSWORD", "ROLE", "TYPE"],
  "controllers/user.controller.ts POST /:id/reset-password: user.update": ["PASSWORD"],
  "services/auth.service.ts resetPassword: user.update": ["RESET_LINK"],
  "services/auth.service.ts resetPassword: passwordResetToken.updateMany": ["RESET_LINK"],
  "services/auth.service.ts changePassword: user.update": "their own, with the present one: whoever set that can do this, so the row of the one who set it goes on counting",
  "services/auth.service.ts switchActiveRole: user.update": "one of the roles they hold already",
  "services/user-create.service.ts replaceHeldRoles: userRole.deleteMany": "whoever calls it writes the row: PATCH /:id and insertUserTx",
  "services/user-create.service.ts replaceHeldRoles: userRole.createMany": "whoever calls it writes the row: PATCH /:id and insertUserTx",
  "prisma/seed.ts seedTenant: userRole.createMany": "the role each account has already, for the accounts of the seed",
  "prisma/seed.ts seedTenant: role.upsert": "the names of the roles",
  // Going: nobody can be somebody who can't sign in. Coming back is written down.
  "controllers/scim.controller.ts DELETE /:orgSlug/v2/Users/:id: user.update": "makes the account inactive",
  "controllers/user.controller.ts DELETE: user.update": "deletes the account. Nothing in the app brings one back",
  "controllers/user.controller.ts DELETE /:id: user.update": "deletes the account. Nothing in the app brings one back",
  "services/agent-profile.service.ts retireProfile: user.update": "an AI teammate goes",
  "services/user-access.service.ts deactivateUserTx: user.update": "makes the account inactive",
  // Other fields, put together elsewhere
  "controllers/auth.controller.ts PATCH /profile: user.update": OWN_PROFILE,
  "services/celebrations.service.ts updateMyCelebrationProfile: user.update": OWN_PROFILE,
  "controllers/resource.controller.ts PATCH /capacity/:userId: user.update": "hours in a week and the like",
  "controllers/user.controller.ts writeImportedUser: user.update": "details of the profile, never the address, a role, the status or the type",
  "services/hr-salary/my-tax.ts applyLines: model.update by another name": "lines of a tax declaration, in hrSalaryClaim or hrSalaryPreviousIncome",
  "services/hr-rekey.service.ts compareAndSwap: raw ${": "the encrypted columns of the HR tables, in new keys. They are listed in config, and none is of an account",
  // Links and tokens
  "services/reset-token.service.ts issueResetToken: passwordResetToken.create": "the link is mailed. Whoever could read the mail is written down when it is used (RESET_LINK)",
  "services/reset-token.service.ts voidOutstandingResetTokens: passwordResetToken.updateMany": TELLS_NOTHING,
  "services/user-access.service.ts (file): passwordResetToken.deleteMany": TELLS_NOTHING,
  "services/user-access.service.ts (file): mcpCredential.updateMany": TELLS_NOTHING,
  "controllers/settings.controller.ts POST /mcp/credentials: mcpCredential.create": "acts as a person, without a session: only a session with a password asks, decides or reads",
  "controllers/settings.controller.ts DELETE /mcp/credentials/:id: mcpCredential.update": TELLS_NOTHING,
  "services/mcp.service.ts resolveMcpPrincipal: mcpCredential.update": TELLS_NOTHING,
  "controllers/settings.controller.ts POST /api-keys: apiKey.create": "opens the public API, which has no accounts, passwords or investigations",
  "controllers/settings.controller.ts DELETE /api-keys/:id: apiKey.update": TELLS_NOTHING,
  "middleware/public-api-auth.ts publicApiAuth: apiKey.update": TELLS_NOTHING,
  "controllers/settings.controller.ts PATCH /scim/enabled: scimSettings.upsert": SCIM,
  "controllers/settings.controller.ts POST /scim/rotate-token: scimSettings.upsert": SCIM,
  "controllers/settings.controller.ts DELETE /scim/token: scimSettings.upsert": SCIM,
  // The mails
  "controllers/settings.controller.ts PATCH /mail: globalMailSettings.upsert": ["MAIL_SERVER"],
  "controllers/settings.controller.ts GET /mail: globalMailSettings.upsert": "an empty row, when there is none",
  "controllers/email-templates.controller.ts PUT /:key: emailTemplate.upsert": ["MAIL_TEXT"],
  "controllers/email-templates.controller.ts DELETE /:key: emailTemplate.deleteMany": ["MAIL_TEXT"],
  "prisma/seed.ts seedTenant: emailTemplate.upsert": "the texts the app comes with",
  // In the control database, so never in one transaction with the record: written down BEFORE the change
  "controllers/settings.controller.ts PATCH /sso/:provider: orgSsoConfig.upsert": ["before SSO_"],
  "controllers/settings.controller.ts PATCH /auth-method: orgAuthMethod.upsert": ["before AUTH_METHOD"],
  "controllers/platform-admin.controller.ts POST /organizations/:id/restore-password-login: orgAuthMethod.upsert": "the platform's way back in: written down after it, because it must work when the workspace's database doesn't. It switches passwords on, which gives nobody another person's",
  "controllers/settings.controller.ts POST /sso/:provider/test-connection: orgSsoConfig.update": TELLS_NOTHING,
  "services/sso.service.ts recordSsoLoginSuccess: orgSsoConfig.updateMany": TELLS_NOTHING,
  "services/retention.service.ts deleteWorkspaceUnderPolicy: orgSsoConfig.deleteMany": "the workspace is deleted",
  // Sessions. One is only made with the account locked and what was proved asked again. Ending one needs no row: it is no way in
  "services/auth.service.ts saveSession: session.create": "in the transaction of establishSession, for what was just proved",
  "services/auth.service.ts saveSession: session.update": "the same way in again from one browser gets the same row, another way in ends it",
  "services/auth.service.ts refresh: session.updateMany": "a new secret for the same session, only while the old one is still its secret and it isn't revoked",
  "middleware/auth.ts requireAuth: session.update": "says when it was last used",
  "services/auth.service.ts changePassword: session.updateMany": "ends the others with the old password, in the same transaction",
  "services/auth.service.ts resetPassword: session.updateMany": "ends all of them with the old password, in the same transaction",
  "controllers/user.controller.ts endSessionsOf: session.updateMany": ENDS,
  "controllers/platform-admin.controller.ts POST /organizations/:id/reset-admin-password: session.updateMany": "ends all of them with the old password, in the same transaction",
  "controllers/user.controller.ts POST /:id/force-logout: session.updateMany": ENDS,
  "controllers/auth.controller.ts POST /logout-all: session.updateMany": ENDS,
  "controllers/auth.controller.ts DELETE /sessions/:id: session.update": ENDS,
  "services/auth.service.ts enforceSessionCap: session.updateMany": ENDS,
  "services/auth.service.ts matchRefreshSecret: session.update": ENDS,
  "services/auth.service.ts refuseIdleSession: session.update": ENDS,
  "services/auth.service.ts refresh: session.update": ENDS,
  "services/auth.service.ts endSessions: session.updateMany": ENDS,
  "services/maintenance.service.ts forceLogoutNonAdmins: session.updateMany": ENDS,
  "services/user-access.service.ts (file): session.updateMany": ENDS,
  // Keys of phones. One stands for the password it was added with, so whoever could know that one is behind it (sign-in-people.ts, behindSession)
  "services/device-keys/keys.ts addDeviceKey: deviceKey.create": "their own, with the present password: whoever set that can do this, so the row of the one who set it goes on counting",
  "services/device-keys/keys.ts addDeviceKey: deviceKey.updateMany": TELLS_NOTHING,
  "services/device-keys/keys.ts removeDeviceKey: deviceKey.updateMany": TELLS_NOTHING,
  "services/device-keys/keys.ts removeForThem: deviceKey.updateMany": TELLS_NOTHING,
  "services/device-keys/keys.ts removeForThem: session.updateMany": ENDS,
  "services/device-keys/sign-in.ts signInWithDeviceKey: deviceKey.updateMany": TELLS_NOTHING,
  "services/device-keys/end.ts endDeviceKeys: deviceKey.updateMany": TELLS_NOTHING,
  "services/device-keys/challenge.ts sweep: deviceKey.deleteMany": "removed long ago",
  "services/user-access.service.ts (file): deviceKey.deleteMany": TELLS_NOTHING,
  "services/platform-backup.service.ts endRestoredDeviceKeys: deviceKey.deleteMany": "after a restore, so that a phone removed since can't come back",
  "services/platform-backup.service.ts restoreSnapshot: raw DeviceKey": "words for the operator, when that did not work",
  // The record itself
  "services/sign-in-record.ts noteSignIn: raw SignInChange": "writes the record"
};
/** More than one of the same name in one place. */
const TIMES: Record<string, number> = { "prisma/seed.ts seedTenant: user.upsert": 7, "services/auth.service.ts saveSession: session.update": 2, "services/auth.service.ts endSessions: session.updateMany": 2, "services/hr-salary/my-tax.ts applyLines: model.update by another name": 2 };

describe("every write to how somebody signs in, or what their account may do", () => {
  it("is in the list, and nothing is in the list that isn't there", () => {
    expect(files.length).toBeGreaterThan(500);
    const count = new Map<string, number>();
    for (const { where } of all) count.set(where, (count.get(where) ?? 0) + 1);
    expect(Object.fromEntries(count)).toEqual(Object.fromEntries(Object.keys(LIST).map((where) => [where, TIMES[where] ?? 1])));
  });
  const recorded = all.flatMap((write) => (Array.isArray(LIST[write.where]) ? [[write.where, write] as const] : []));
  it.each(recorded)("%s: writes it down in the same transaction", (where, { client, given, outer }) => {
    const rows = LIST[where] as readonly string[];
    const text = outer.getText();
    if (rows[0].startsWith("before ")) {
      const [noted, made] = [text.indexOf(`noteSignInChange(req, `), text.search(/org(?:SsoConfig|AuthMethod)\.upsert/)];
      expect(noted).toBeGreaterThan(-1);
      expect(noted).toBeLessThan(made);
      expect(text.slice(noted, made)).toContain(rows[0].slice("before ".length));
      return;
    }
    // Given to the callback by $transaction or whoever holds one, never the client outside of it.
    expect(given, "is not inside a transaction").not.toBeNull();
    const own = given!.getText();
    if (nameOf(given!) === "change") {
      for (const row of rows) expect(text).toMatch(new RegExp(`noteSignInChange\\(req, "${row}", \\{ change \\}\\)`));
      return;
    }
    const noted = [...own.matchAll(new RegExp(`noteSignIn\\(${client}, [^;]*?"([A-Z_]+)", \\{ ofId`, "g"))].map((m) => m[1]);
    expect(noted.sort()).toEqual([...rows]);
  });
  it("whoever changes a password or an address ends the links that were mailed before, in the same transaction", () => {
    const changes = all.filter(({ where }) => where.endsWith(": user.update") && (/ (changePassword|resetPassword): /.test(where) || (Array.isArray(LIST[where]) && LIST[where].some((r) => ["PASSWORD", "EMAIL", "RESET_LINK"].includes(r)))));
    expect(changes.map(({ where }) => where.split(/[ :]/).slice(1, 3).join(" ")).sort()).toEqual(["PATCH /", "POST /", "POST /organizations/", "RESET_PASSWORD ", "changePassword ", "resetPassword "]);
    for (const { where, client, given } of changes) expect(given!.getText(), where).toMatch(new RegExp(`await (?:voidOutstandingResetTokens\\([^;]+, ${client}\\)|voidEarlierLinks\\(${client}, )`));
  });
  it("whoever resets it for somebody else ends their private chat devices, last in the same transaction, and tells it after", () => {
    // By the list above, not by the helper: a new place that sets a password or an address is found although it calls neither.
    const own = / (changePassword|resetPassword): /;
    const resets = all.filter(({ where }) => where.endsWith(": user.update") && !own.test(where) && Array.isArray(LIST[where]) && (LIST[where] as readonly string[]).some((r) => ["PASSWORD", "EMAIL"].includes(r)));
    expect(resets.map(({ where }) => where.split(/[ :]/).slice(1, 3).join(" ")).sort()).toEqual(["PATCH /", "POST /", "POST /organizations/", "RESET_PASSWORD "]);
    for (const { where, client, given, outer } of resets) {
      const body = given!.getText();
      const [locks, ends] = [body.indexOf("signInResetBy("), body.indexOf(`endPrivateAfterReset(${client}, `)];
      expect(locks, where).toBeGreaterThan(-1);
      expect(ends, where).toBeGreaterThan(locks);
      // Nothing is written after it.
      expect(body.slice(ends), where).not.toMatch(/\bawait\b|\btx\.\w+\./);
      expect(outer.getText().indexOf("tellPrivateEnded("), where).toBeGreaterThan(outer.getText().indexOf(`endPrivateAfterReset(${client}, `));
    }
    const calls = (name: string) => files.flatMap((f) => [...readFileSync(path.join(API, f), "utf8").matchAll(new RegExp(`\\b${name}\\(`, "g"))].map(() => f)).sort();
    const four = ["src/controllers/platform-admin.controller.ts", "src/controllers/user.controller.ts", "src/controllers/user.controller.ts", "src/controllers/user.controller.ts"];
    expect(calls("signInResetBy")).toEqual(four);
    expect(calls("endPrivateAfterReset")).toEqual(four);
  });
  it("whoever closes an account ends what it could open, private chat devices included", () => {
    // Not an AI teammate, who has none. deactivateUserTx is given a transaction, and its two callers do it after the commit: buddy-private-ends.integration.test.ts goes through both.
    const closing = all.filter(({ where }) => typeof LIST[where] === "string" && /^(?:makes the account inactive|deletes the account)/.test(LIST[where] as string) && !where.includes("deactivateUserTx"));
    expect(closing).toHaveLength(3);
    for (const { where, outer } of closing) expect(outer.getText(), where).toContain("revokeUserAccess(");
    const callers = files.filter((f) => /\bdeactivateUserTx\(tx, /.test(readFileSync(path.join(API, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/export async function deactivateUserTx/g, "")));
    expect(callers).toEqual(["src/controllers/user.controller.ts", "src/services/hr-offboarding/exit-deactivation.ts"]);
  });
  it("finds a new one, however it is written", () => {
    const see = (code: string) => {
      const source = ts.createSourceFile("x.ts", code, ts.ScriptTarget.Latest, true);
      const call = (source.statements[0] as ts.ExpressionStatement).expression as ts.CallExpression;
      return dataMatters(call.arguments[0], (call.expression as ts.PropertyAccessExpression).name.text);
    };
    for (const code of ['x.user.update({ where, data: { status: "ACTIVE" } })', "x.user.update({ where, data })", "x.user.updateMany({ data: { ...more } })", "x.user.update({ data: { ...(a ? { email } : {}) } })", "x.user.update({ data: { [key]: 1 } })", "x.user.update(all)", "x.user.create({ data: {} })", "x.user.update({ data: { deletedAt: null } })"]) expect(see(code), code).toBe(true);
    for (const code of ["x.user.update({ where, data: { name } })", "x.user.update({ data: { ...(a ? { phone } : {}), ...signInResetBy(a, b) } })"]) expect(see(code), code).toBe(false);
  });
  it.each<[string, string, string]>([
    ["another name", "const u = tx.user; await u.update({ where, data: { passwordHash } });", "user as a value"],
    ["another name, through a cast", "const u = (tx as any).user; u.update({ where, data });", "user as a value"],
    ["its own method by name", 'await prisma.user["update"]({ where, data });', "user as a value"],
    ["given to a helper", "await write(prisma.session, id);", "session as a value"],
    ["taken out of the client", "const { user: people } = prisma; await people.updateMany({ data });", "user as a value"],
    ["taken out of what a function is given", "async function f({ user }: Prisma.TransactionClient) { await user.update({ where, data }); }", "user as a value"],
    ["whatever is left of the client", "const { task, ...rest } = tx;", "rest as a value"],
    ["the method alone", "const { update } = tx.user; await update({ where, data });", "user as a value"],
    ["a name nobody can follow", "await anything.update({ where, data: { passwordHash } });", "anything.update by another name"],
    ["a table by its name", "const table = db[name]; await table.update({ where, data });", "[] as a value"],
    ["the same at once", 'await db["user"].update({ where, data });', "[].update"],
    ["a new session", "await prisma.session.create({ data });", "session.create"],
    ["SQL in small letters", "await tx.$executeRaw`update \\`User\\` set passwordHash = ${h} where id = ${id}`;", "raw User"],
    ["SQL with the name in small letters", "await tx.$executeRaw`insert into session (id) values (${id})`;", "raw session"],
    ["SQL over a join", "await tx.$executeRaw`UPDATE Task t JOIN User u ON u.id = t.ownerId SET u.status = 'ACTIVE'`;", "raw User"],
    ["SQL with the database's name", "await tx.$executeRawUnsafe('delete from `app`.`Session` where userId = ?', id);", "raw Session"],
    ["SQL kept elsewhere", 'const TEXT = "update User set email = ?";', "raw User"],
    ["a table that is put in", "await tx.$executeRaw`UPDATE ${Prisma.raw(table)} SET status = 'ACTIVE'`;", "raw ${"]
  ])("finds %s", (_what, code, found) => {
    expect(writesIn("src/made-up.ts", code).map((w) => w.where.split(": ")[1])).toContain(found);
  });
  it("is not disturbed by what only looks like one", () => {
    const fine = ["const user = await tx.user.findUnique({ where });", 'throw new Error("Update your User settings from the menu");', "await tx.$queryRaw`SELECT id FROM \\`User\\` WHERE id = ${id} FOR UPDATE`;", 'hash.update("x");', "const { user } = req;", "const role = actor.role;", "tx.task.update({ where, data });", "const { task } = tx;"];
    for (const code of fine) expect(writesIn("src/made-up.ts", code), code).toEqual([]);
  });
});

describe("who compares people", () => {
  // Every file is read once: again for each pattern took too long when the whole suite runs.
  const code = new Map<string, string>();
  beforeAll(() => files.forEach((f) => code.set(f, readFileSync(path.join(API, f), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""))), 60_000);
  const having = (pattern: RegExp) => files.filter((f) => pattern.test(code.get(f)!)).sort();
  it("one file, and nobody else takes the record's lists apart", () => {
    expect(having(/\bpeopleOf\b[^;]*sign-in-people\.js/)).toEqual(["src/services/separate-people.ts"]);
    expect(having(/JSON\.parse\([^)]*(?:behind|Behind)/)).toEqual(["src/services/separate-people.ts", "src/services/sign-in-people.ts"]);
    expect(having(/[bB]ehind\.(?:includes|some|every|filter|has)\(|includes\([\w.]*[bB]ehind/)).toEqual([]);
  });
  it("every part of investigations that lets somebody go on asks it", () => {
    const folder = "src/services/buddy/investigations/";
    expect(having(/\bseparatePeople\(/)).toEqual([...["approvers", "ask", "decide", "proposals", "read", "tell", "view"].map((f) => `${folder}${f}.ts`), "src/services/separate-people.ts"]);
  });
});
