/** The people and joiners an asset is with, as the reader may know them (programme phase 5 D23): a last working day that has not passed is never shown. */
import type { Prisma } from "@prisma/client";
import type { HrAssetHolder } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrAssetInvalid } from "./settings.js";
import { z } from "zod";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
type Holding = { userId: string | null; preJoinerId: string | null };

const dayAndMonth = (date: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long" }).format(date);

type HolderUser = { status: string; deletedAt: Date | null; lastWorkingDate: Date | null };
/** Their account is closed, or their last working day has passed. */
export const hasLeftHr = (user: HolderUser, today: Date) => user.deletedAt !== null || user.status === "INACTIVE" || (user.lastWorkingDate !== null && user.lastWorkingDate < today);

/** How many issued assets are with somebody hasLeftHr() is true for, or with an account that is gone: the same rule, counted in one read. */
export async function countAssetsWithLeavers(db: Tx): Promise<number> {
  const today = hrToday().toISOString().slice(0, 10);
  const [row] = await db.$queryRaw<Array<{ n: bigint }>>`
    SELECT COUNT(*) AS n FROM \`HrAssetIssue\` i LEFT JOIN \`User\` u ON u.id = i.userId
    WHERE i.openKey IS NOT NULL AND (u.id IS NULL OR u.deletedAt IS NOT NULL OR u.status = 'INACTIVE' OR u.lastWorkingDate < ${today})`;
  return Number(row.n);
}

export interface HrHolders {
  of: (holding: Holding) => HrAssetHolder | null;
  left: (userId: string) => boolean;
}

export async function loadHrAssetHolders(db: Tx, holdings: readonly Holding[]): Promise<HrHolders> {
  const today = hrToday();
  const userIds = [...new Set(holdings.flatMap((h) => h.userId ?? []))];
  const joinerIds = [...new Set(holdings.flatMap((h) => h.preJoinerId ?? []))];
  const [users, joiners] = await Promise.all([
    userIds.length === 0 ? [] : db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, avatarUrl: true, department: true, status: true, deletedAt: true, lastWorkingDate: true } }),
    joinerIds.length === 0 ? [] : db.hrPreJoiner.findMany({ where: { id: { in: joinerIds } }, select: { id: true, name: true, plannedJoinDate: true } })
  ]);
  const userOf = new Map(users.map((u) => [u.id, u]));
  const joinerOf = new Map(joiners.map((j) => [j.id, j]));

  const ofUser = (id: string): HrAssetHolder => {
    const user = userOf.get(id);
    // A row nobody has any more: the asset still shows as out.
    if (!user) return { person: { id, name: "Former user", avatarUrl: null, active: false }, preJoinerId: null, name: "Former user", detail: "Left" };
    const left = hasLeftHr(user, today);
    const leftOn = user.lastWorkingDate !== null && user.lastWorkingDate < today ? `Left ${dayAndMonth(user.lastWorkingDate)}` : "Left";
    return { person: { id, name: user.name, avatarUrl: user.avatarUrl, active: !left }, preJoinerId: null, name: user.name, detail: left ? leftOn : (user.department ?? "") };
  };
  return {
    of: ({ userId, preJoinerId }) => {
      if (userId !== null) return ofUser(userId);
      if (preJoinerId === null) return null;
      const joiner = joinerOf.get(preJoinerId);
      return { person: null, preJoinerId, name: joiner?.name ?? "Former joiner", detail: joiner ? `Joins ${dayAndMonth(joiner.plannedJoinDate)}` : "" };
    },
    left: (userId) => {
      const user = userOf.get(userId);
      return !user || hasLeftHr(user, today);
    }
  };
}

const search = z.strictObject({ q: z.string().trim().max(100) });
const HOLDERS_SHOWN = 10;

/** To choose a holder: active employees and accepted joiners, by name. */
export async function searchHrAssetHolders(query: unknown): Promise<{ items: Array<{ userId: string | null; preJoinerId: string | null; name: string; detail: string }> }> {
  const { q } = search.parse(query);
  if (q.length < 2) throw hrAssetInvalid("Type at least 2 characters.");
  const [users, joiners] = await Promise.all([
    prisma.user.findMany({ where: { AND: [ACTIVE_EMPLOYEE_WHERE, { OR: [{ name: { contains: q } }, { employeeCode: { startsWith: q } }] }] }, orderBy: [{ name: "asc" }, { id: "asc" }], take: HOLDERS_SHOWN, select: { id: true, name: true, department: true } }),
    prisma.hrPreJoiner.findMany({ where: { status: "ACCEPTED", erasedAt: null, name: { contains: q } }, orderBy: [{ name: "asc" }, { id: "asc" }], take: HOLDERS_SHOWN, select: { id: true, name: true, plannedJoinDate: true } })
  ]);
  const items = [
    ...users.map((u) => ({ userId: u.id, preJoinerId: null, name: u.name, detail: u.department ?? "" })),
    ...joiners.map((j) => ({ userId: null, preJoinerId: j.id, name: j.name, detail: `Joins ${dayAndMonth(j.plannedJoinDate)}` }))
  ];
  return { items: items.sort((a, b) => a.name.localeCompare(b.name)).slice(0, HOLDERS_SHOWN) };
}
