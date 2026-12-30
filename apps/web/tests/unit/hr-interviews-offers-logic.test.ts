/** HRMS programme phase 4: menu entries, board badges, offer steps and checks, and the forms' rules. Invented data only. */
import { describe, expect, it } from "vitest";
import type { HrCardStep, HrInterviewView, HrOfferView } from "@timesheet/shared";
import { isVisible, nav } from "../../src/components/Sidebar";
import { cardStepBadge, instantDay, instantShortDay, openedWhen, parseMeeting, parseScoreSubmit, reminders, zonedInput, type MeetingDraft, type ScoreDraft } from "../../src/lib/hr-interviews";
import { letterTextRefusal, liveChecks, offerSteps, parseOffer, type OfferDraft } from "../../src/lib/hr-offers";

const now = new Date("2026-12-21T06:00:00.000Z");
const interview = (over: Record<string, unknown> = {}) =>
  ({ id: "i1", applicationId: "a1", candidateName: "Asha Sample", round: { id: "team", name: "Team" }, state: "UPCOMING", startsAt: "2026-12-22T09:30:00.000Z", endsAt: "2026-12-22T10:15:00.000Z", timeZone: "Asia/Kolkata", interviewers: [{ person: { id: "p1", name: "Dev Test" }, feedback: "WAITING", submittedAt: null }], can: { remind: false }, ...over }) as unknown as HrInterviewView;

describe("menu", () => {
  const user = { id: "e", role: "EMPLOYEE", permissions: [] } as never;
  const labels = (state: Record<string, boolean>) => nav.filter((i) => i.section === "Hiring" && isVisible(i, user, undefined, false, false, false, { entitled: true, enabled: true, ...state })).map((i) => i.label);

  it("gives an interviewer only My interviews, and Offers only with offer access", () => {
    expect(labels({ myInterviews: true })).toEqual(["My interviews"]);
    expect(labels({ offers: true })).toEqual(["Offers"]);
    expect(labels({ hiringJobs: true })).toEqual(["Jobs", "Candidates", "Interviews"]);
  });
});

describe("card badges and reminders", () => {
  const rounds = [{ name: "Skills" }, { name: "Team" }];
  const step = (kind: string, over: Record<string, unknown> = {}) => ({ kind, at: null, round: null, timeZone: null, ...over }) as HrCardStep;

  it("words each next step, numbering the round where the plan is known", () => {
    const meeting = step("INTERVIEW", { at: "2026-12-22T09:30:00.000Z", round: "Team", timeZone: "Asia/Kolkata" });
    expect(cardStepBadge(meeting, rounds, now)).toEqual({ text: "Round 2 Tue", warning: false });
    expect(cardStepBadge(meeting, [], now)).toEqual({ text: "Team Tue", warning: false });
    expect(cardStepBadge(step("FEEDBACK_DUE"), rounds, now)).toEqual({ text: "Feedback due", warning: true });
    expect(cardStepBadge(step("OFFER_SENT", { at: "2026-12-22" }), rounds, now)).toEqual({ text: "Expires tomorrow", warning: true });
    expect(cardStepBadge(step("OFFER_SENT", { at: "2026-12-30" }), rounds, now)).toEqual({ text: "Offer sent", warning: false });
    expect(cardStepBadge(step("OFFER_PREPARING"), rounds, now)).toEqual({ text: "Offer being prepared", warning: false });
    expect(cardStepBadge(null, rounds, now)).toBeNull();
  });

  it("says when an offer link was opened", () => {
    expect(openedWhen("2026-12-21T05:00:00.000Z", now)).toBe("today");
    expect(openedWhen("2026-12-17T06:00:00.000Z", now)).toBe("on Thursday");
    expect(openedWhen("2026-12-01T06:00:00.000Z", now)).toBe("on 1 December");
  });

  it("puts a letter the PDF cannot print beside its field and says to write INR", () => {
    const refused = (what: string) => letterTextRefusal(`The letter can only show letters of the Latin alphabet. Change this: ${what}.`);
    expect(refused("the names of the pay lines").field).toBe("pay.lines");
    expect(refused("the letter").field).toBe("letter");
    expect(refused("the grade").field).toBeNull();
    expect(refused("the letter").text).toContain("write INR instead");
  });

  it("reminds only where the server allows it", () => {
    const owing = [{ person: { id: "p1", name: "Dev Test" }, feedback: "OVERDUE", submittedAt: null }];
    expect(reminders([interview({ interviewers: owing })])).toEqual([]);
    expect(reminders([interview({ interviewers: owing, can: { remind: true } })])).toHaveLength(1);
  });
});

describe("arranging and feedback", () => {
  const draft: MeetingDraft = { roundId: "team", interviewers: [{ id: "p1", name: "Dev" }], startsAt: "2026-12-22T15:00", timeZone: "Asia/Kolkata", minutes: "45", mode: "VIDEO", link: "", place: "", note: "", tellCandidate: true };

  it("asks for the video link and keeps the clock time of the zone", () => {
    expect(parseMeeting(draft, false).errors.link).toBe("Add the link for the video call.");
    expect(parseMeeting({ ...draft, link: "https://meet.example.com/x" }, true).input).toMatchObject({ allowClash: true, startsAt: "2026-12-22T15:00" });
    expect(zonedInput("2026-12-22T09:30:00.000Z", "Asia/Kolkata")).toBe("2026-12-22T15:00");
  });

  it("refuses a rating without evidence and a submission without a recommendation", () => {
    const score: ScoreDraft = { skills: [{ skill: "SQL", notCovered: false, rating: 4, evidence: "" }], strengths: "", concerns: "", recommendation: null, notes: "rough" };
    const found = parseScoreSubmit(score).errors;
    expect(found["skills.0.evidence"]).toBeTruthy();
    expect(found.recommendation).toBe("Choose your recommendation.");
    const sent = parseScoreSubmit({ ...score, skills: [{ skill: "SQL", notCovered: false, rating: 4, evidence: "Explained the slow join" }], recommendation: "YES" }).input;
    expect(sent).not.toHaveProperty("notes");
  });
});

describe("offers", () => {
  const draft: OfferDraft = {
    letterName: "Asha Sample", designation: "Developer", gradeId: "", joiningDate: "2027-01-11", siteId: "", manager: { id: "m1", name: "Meera" }, employmentType: "FULL_TIME", contractEndsOn: "2027-06-30", expiresOn: "2026-12-30", currency: "INR",
    lines: [{ label: "Basic", amount: "12,00,000", basic: true }, { label: "Allowance", amount: "12,00,000", basic: false }],
    letter: "Dear {{candidateName}}, {{designation}} from {{joiningDate}}, {{totalPay}}, by {{offerExpiryDate}}."
  };

  it("reads amounts with separators and drops an end date from a permanent offer", () => {
    const parsed = parseOffer(draft);
    expect(parsed.errors).toEqual({});
    expect(parsed.input?.pay.lines.map((l) => l.amount)).toEqual([1_200_000, 1_200_000]);
    expect(parsed.input?.contractEndsOn).toBeNull();
    expect(parseOffer({ ...draft, lines: [{ label: "Basic", amount: "10.5", basic: true }] }).errors["pay.lines.0.amount"]).toContain("whole amount");
  });

  it("warns about the basic share and the budget without stopping", () => {
    expect(liveChecks(draft, 50, null)).toEqual([{ kind: "BASIC_SHARE", ok: true, text: "Basic pay is 50% of the total, which meets your setting." }]);
    expect(liveChecks({ ...draft, lines: [{ label: "Basic", amount: "4,00,000", basic: true }, { label: "Allowance", amount: "6,00,000", basic: false }] }, 50, null)[0]).toMatchObject({ ok: false, text: expect.stringContaining("Excluded parts") });
    expect(liveChecks(draft, 60, { currency: "INR", min: 1, max: 2 }).map((c) => c.ok)).toEqual([false, false]);
  });

  it("shows where a sent offer is", () => {
    const view = { status: "SENT", version: 1, approvalNeeded: true, sentAt: "s", answeredAt: null, joiner: null, history: [{ kind: "CREATED", at: "c", version: 1 }, { kind: "APPROVED", at: "a", version: 1 }] } as unknown as HrOfferView;
    expect(offerSteps(view, (x) => x).map((s) => [s.name, s.state, s.note])).toEqual([["Prepared", "done", "c"], ["Approved", "done", "a"], ["Sent", "done", "s"], ["Accepted", "current", "Waiting"], ["Onboarding", "upcoming", ""]]);
  });
});

describe("the day of an instant", () => {
  it("is the reader's day, also just after their midnight", () => {
    expect(instantDay(new Date(2026, 11, 26, 0, 30).toISOString())).toBe("26 Dec 2026");
    expect(instantDay(new Date(2026, 11, 26, 23, 30).toISOString())).toBe("26 Dec 2026");
    expect(instantShortDay(new Date(2026, 11, 26, 0, 30).toISOString())).toBe("26 Dec");
  });
});
