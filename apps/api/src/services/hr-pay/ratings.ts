/** The published rating and the promotion suggestion beside a line (programme phase 8 D20): only what this reader may see in Performance. */
import type { HrPerfReviewContent } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { loadRecords, visibleTo } from "../hr-performance/records.js";
import { isPublished } from "../hr-performance/rules.js";
import { getHrPerfSettings } from "../hr-performance/settings.js";
import type { HrPayActor } from "./access.js";

export async function readRatings(actor: HrPayActor, cycleId: string | null, userIds: readonly string[]): Promise<Map<string, { rating: string | null; promotion: boolean | null }>> {
  if (cycleId === null || userIds.length === 0) return new Map();
  const [records, settings] = await Promise.all([loadRecords(prisma, { cycleId, userId: { in: [...userIds] } }), getHrPerfSettings()]);
  const seen = records.flatMap((record) => {
    const visible = visibleTo(actor, record, settings.hrReadsPublished);
    return visible && isPublished(record.facts.state) ? [{ record, visible }] : [];
  });
  const rated = seen.filter((s) => s.visible.finalRating).map((s) => s.record.entry.id);
  const suggested = seen.filter((s) => s.visible.promotion).map((s) => s.record.entry.id);
  const [entries, reviews] = await Promise.all([
    prisma.hrPerfEntry.findMany({ where: { id: { in: rated } }, select: { id: true, finalRating: true } }),
    prisma.hrPerfReview.findMany({ where: { entryId: { in: suggested }, kind: "MANAGER", status: "SUBMITTED" }, select: { entryId: true, content: true } })
  ]);
  const ratingOf = new Map(entries.map((e) => [e.id, e.finalRating]));
  const promotionOf = new Map(reviews.map((r) => [r.entryId, (r.content as HrPerfReviewContent | null)?.promotion.suggested ?? null]));
  return new Map(
    seen.map(({ record }) => {
      const final = ratingOf.get(record.entry.id) ?? null;
      const label = final === null ? null : (record.cycle.scale?.levels[final - 1]?.label ?? String(final));
      return [record.entry.userId, { rating: label, promotion: promotionOf.get(record.entry.id) ?? null }];
    })
  );
}
