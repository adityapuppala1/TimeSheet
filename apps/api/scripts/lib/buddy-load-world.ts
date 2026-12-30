/** For buddy-load-seed.ts and buddy-load.ts: the workspace they work on, and the rule that it is a throwaway one. */
import { controlPrisma } from "../../src/config/control-prisma.js";
import { disconnectAllTenantClients, getTenantClient } from "../../src/config/prisma.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { env } from "../../src/config/env.js";
import { decryptSecret } from "../../src/utils/encryption.js";

export const LOAD_EMAIL = "@load.invalid";

/** These scripts invent people and hundreds of thousands of messages, so both databases must say in their name what they are for. */
function assertThrowaway(dsn: string): void {
  const name = new URL(dsn).pathname.slice(1);
  if (!/(^|_)load(_|$)/.test(name)) throw new Error(`Refused: the database "${name}" is not a load test database. Its name must contain the word "load", as in chat_load.`);
}

export async function inLoadWorkspace<T>(work: (orgId: string) => Promise<T>): Promise<T> {
  try {
    assertThrowaway(env.CONTROL_DATABASE_URL);
    const org = await controlPrisma.organization.findUniqueOrThrow({ where: { slug: env.DEFAULT_ORG_SLUG }, include: { database: true } });
    const dsn = decryptSecret(org.database!.encryptedDsn);
    assertThrowaway(dsn);
    const client = await getTenantClient(org.id, dsn);
    return await tenantContext.run({ orgId: org.id, orgSlug: org.slug, client }, () => work(org.id));
  } finally {
    await disconnectAllTenantClients();
    await controlPrisma.$disconnect();
  }
}

/** The value of `--name 12`, or what is usual. */
export function numberArg(name: string, usual: number): number {
  const at = process.argv.indexOf(`--${name}`);
  const value = at < 0 ? usual : Number(process.argv[at + 1]);
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} needs a number.`);
  return value;
}
export function textArg(name: string, usual: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? usual : String(process.argv[at + 1] ?? usual);
}
export const hasArg = (name: string): boolean => process.argv.includes(`--${name}`);

/** Invented words, a few very common and most of them rare, as in a language. */
const SYLLABLES = ["ka", "lo", "mi", "ren", "tas", "vu", "dor", "ne", "pil", "sho", "gan", "be", "ri", "mun", "ze", "fal"];
export const loadWord = (n: number): string => [n % 16, Math.floor(n / 16) % 16, Math.floor(n / 256) % 16].map((s) => SYLLABLES[s]).join("");
