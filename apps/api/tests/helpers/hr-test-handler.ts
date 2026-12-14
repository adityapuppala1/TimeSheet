/**
 * The TEST-ONLY maker-checker handler (plan 1b decision D1). Phase 1b ships no production handler:
 * every real kind belongs to a later phase. Unit and integration tests register this one, and reset
 * the registry afterwards (resetHrChangeHandlersForTests). It must never be imported from src/.
 *
 * Kind PROFILE_SENSITIVE, module "core", sensitive. Payload `{ field: "designation" | "department",
 * value }`. readBefore reads the user's current value, apply writes the new one and records the call
 * in `applyCalls` (so a test can prove a change applied exactly once).
 */
import { z } from "zod";
import type { HrChangeHandler } from "../../src/services/hr-change/registry.js";
import { maskLast4 } from "../../src/services/hr-change/registry.js";

export type TestPayload = { field: "designation" | "department"; value: string };

export const applyCalls: Array<{ requestId: string; subjectUserId: string; checkerId: string; payload: TestPayload }> = [];

const LABELS: Record<string, string> = { designation: "Designation", department: "Department" };

export function makeTestHandler(overrides: Partial<HrChangeHandler<TestPayload>> = {}): HrChangeHandler<TestPayload> {
  return {
    kind: "PROFILE_SENSITIVE",
    module: "core",
    sensitive: true,
    payloadSchema: z.object({ field: z.enum(["designation", "department"]), value: z.string().trim().min(1).max(120) }).strict(),
    field: (payload) => payload.field,
    fieldLabel: (field) => LABELS[field] ?? field,
    async readBefore(tx, subjectUserId, payload) {
      const user = await tx.user.findUnique({ where: { id: subjectUserId }, select: { designation: true, department: true } });
      const value = user?.[payload.field];
      return typeof value === "string" ? value : null;
    },
    after: (payload) => payload.value,
    mask: maskLast4,
    async apply(ctx) {
      applyCalls.push({ requestId: ctx.requestId, subjectUserId: ctx.subjectUserId, checkerId: ctx.checkerId, payload: ctx.payload });
      await ctx.tx.user.update({ where: { id: ctx.subjectUserId }, data: { [ctx.payload.field]: ctx.payload.value } });
    },
    ...overrides
  };
}

export const TEST_HANDLER = makeTestHandler();
