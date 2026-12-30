/**
 * The dated rules a calculation may use. The caller loads the entries and passes them in; nothing here knows a rate.
 *
 * For every day of the period asked for there must be exactly ONE entry, and it must be approved. Anything else stops the calculation:
 *   no entry            RULE_MISSING, or STATE_NOT_SUPPORTED for a state
 *   not approved        RULE_NOT_APPROVED, also when a draft lies beside an approved entry: somebody thinks the rule is different
 *   two on one day      RULE_OVERLAP
 * A withdrawn entry counts as not there.
 *
 * EXAMPLES. Entries for tests carry `approval.state: "EXAMPLE"`. `openRuleBook`, the only way in for the app, refuses a list that holds
 * one. `openExampleRuleBook` accepts nothing else, and every result worked out with it says `example: true`. A test keeps the
 * example door and the example files out of apps/api/src.
 */
import { z } from "zod";
import { dayAfter, partsOf, type Day } from "./dates.js";
import { PayrollStop } from "./errors.js";
import { ruleName, ruleValueSchemas, type RuleKind, type RuleValues } from "./rule-values.js";

export type RuleApproval = { state: "DRAFT" } | { state: "APPROVED"; approvedBy: string; approvedOn: Day } | { state: "WITHDRAWN" } | { state: "EXAMPLE"; note: "EXAMPLE, not approved" };

export interface RuleEntry<K extends RuleKind = RuleKind> {
  id: string;
  kind: K;
  /** "IN", a state such as "IN-KA", a regime such as "IN/NEW", or "COMPANY". */
  scope: string;
  from: Day;
  /** The last day it is in force. null: until further notice. */
  to: Day | null;
  source: { title: string; reference: string; issuedOn: Day; address: string };
  approval: RuleApproval;
  values: RuleValues<K>;
}
export type AnyRuleEntry = { [K in RuleKind]: RuleEntry<K> }[RuleKind];

export interface RulePart<K extends RuleKind> {
  entry: RuleEntry<K>;
  from: Day;
  to: Day;
}

export interface RuleBook {
  /** true: worked out with example rules. Such a result must never be paid. */
  readonly example: boolean;
  /** The entries in force from the first to the last day, in order, without a gap. */
  parts<K extends RuleKind>(kind: K, scope: string, from: Day, to: Day): Array<RulePart<K>>;
  /** The one entry for the whole period. A rule that changes inside it stops with RULE_CHANGES_MID_MONTH. */
  one<K extends RuleKind>(kind: K, scope: string, from: Day, to: Day): RuleEntry<K>;
}

const text = z.string().trim().min(1);
const frame = z.strictObject({
  id: text,
  kind: z.enum(Object.keys(ruleValueSchemas) as [RuleKind, ...RuleKind[]]),
  scope: text,
  from: text,
  to: text.nullable(),
  source: z.strictObject({ title: text, reference: text, issuedOn: text, address: text }),
  approval: z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("DRAFT") }),
    z.strictObject({ state: z.literal("APPROVED"), approvedBy: text, approvedOn: text }),
    z.strictObject({ state: z.literal("WITHDRAWN") }),
    z.strictObject({ state: z.literal("EXAMPLE"), note: z.literal("EXAMPLE, not approved") })
  ]),
  values: z.unknown()
});

function checked(entry: AnyRuleEntry): AnyRuleEntry {
  const read = frame.safeParse(entry);
  if (!read.success) throw new PayrollStop("RULE_INVALID", `A rule entry is incomplete: ${read.error.issues[0].path.join(".")}.`);
  const { kind, scope, from, to, source, approval } = read.data;
  // By name and first day: whoever reads this never sees the number of an entry.
  const what = `${ruleName(kind, scope)}: the rule from ${from}`;
  for (const day of [from, to ?? from, source.issuedOn, approval.state === "APPROVED" ? approval.approvedOn : from]) partsOf(day);
  if (to !== null && to < from) throw new PayrollStop("RULE_INVALID", `${what} ends before it begins.`);
  const values = ruleValueSchemas[kind].safeParse(read.data.values);
  if (!values.success) {
    const [issue] = values.error.issues;
    throw new PayrollStop("RULE_INVALID", `${what} is not usable: ${issue.path.join(".")}: ${issue.message}`);
  }
  // A copy: a caller that changes its list later can't change a calculation.
  return structuredClone({ ...read.data, values: values.data }) as AnyRuleEntry;
}

const isState = (scope: string) => /^IN-[A-Z]{2}$/.test(scope);

function bookOf(entries: readonly AnyRuleEntry[], example: boolean): RuleBook {
  const all = entries.map(checked);
  if (new Set(all.map((e) => e.id)).size !== all.length) throw new PayrollStop("RULE_INVALID", "Two rule entries have the same number.");
  const usable = example ? "EXAMPLE" : "APPROVED";

  function parts<K extends RuleKind>(kind: K, scope: string, from: Day, to: Day): Array<RulePart<K>> {
    const what = ruleName(kind, scope);
    const near = (all.filter((e) => e.kind === kind && e.scope === scope && e.approval.state !== "WITHDRAWN" && e.from <= to && (e.to === null || e.to >= from)) as unknown as Array<RuleEntry<K>>).sort(
      (a, b) => a.from.localeCompare(b.from) || a.id.localeCompare(b.id)
    );
    const open = near.find((e) => e.approval.state !== usable);
    if (open) throw new PayrollStop("RULE_NOT_APPROVED", `${what}: the rule from ${open.from} is not approved. The owner of the platform has to approve or withdraw it.`);
    const out: Array<RulePart<K>> = [];
    let next = from;
    for (const entry of near) {
      if (entry.from < next && out.length > 0) throw new PayrollStop("RULE_OVERLAP", `${what}: the rules from ${out.at(-1)?.entry.from} and from ${entry.from} are both in force on ${entry.from}.`);
      if (entry.from > next) break;
      const end = entry.to === null || entry.to > to ? to : entry.to;
      out.push({ entry, from: next, to: end });
      next = dayAfter(end);
    }
    if (next <= to) {
      const none = near.length === 0 && isState(scope);
      throw new PayrollStop(none ? "STATE_NOT_SUPPORTED" : "RULE_MISSING", none ? `${what}: this state has no approved rules, so it can't be worked out.` : `${what}: there is no rule for ${next}.`);
    }
    return out;
  }

  return {
    example,
    parts,
    one(kind, scope, from, to) {
      const found = parts(kind, scope, from, to);
      if (found.length > 1) throw new PayrollStop("RULE_CHANGES_MID_MONTH", `${ruleName(kind, scope)} changes on ${found[1].from}, inside the month. How to share the month out needs a decision.`);
      return found[0].entry;
    }
  };
}

/** For the app. */
export function openRuleBook(entries: readonly AnyRuleEntry[]): RuleBook {
  if (entries.some((e) => e.approval.state === "EXAMPLE")) throw new PayrollStop("RULE_EXAMPLE_ONLY", "Example rules can't be used for a real calculation.");
  return bookOf(entries, false);
}

/** For tests and worked examples only. */
export function openExampleRuleBook(entries: readonly AnyRuleEntry[]): RuleBook {
  if (entries.some((e) => e.approval.state === "APPROVED")) throw new PayrollStop("RULE_EXAMPLE_ONLY", "Real rules don't belong among the examples.");
  return bookOf(entries, true);
}
