/** Which devices of Private chat count. By itself, because the gate asks too (gate.ts). */
import type { Prisma } from "@prisma/client";
import { BUDDY_PRIVATE_LIMITS } from "@timesheet/shared";

export const waitingSince = (now: Date): Date => new Date(now.getTime() - BUDDY_PRIVATE_LIMITS.waitingHours * 3_600_000);
/** Active ones, and those that wait. One that waited for a day is over, also before the nightly job takes it away. */
export const openDevices = (now = new Date()): Prisma.BuddyPrivateDeviceWhereInput => ({ OR: [{ state: "ACTIVE" }, { state: "WAITING", createdAt: { gt: waitingSince(now) } }] });
