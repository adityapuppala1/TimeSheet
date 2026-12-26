/** HRMS programme phase 3: the pure rules behind the hiring screens. Invented data only. */
import { describe, expect, it } from "vitest";
import { nav, isVisible } from "../../src/components/Sidebar";
import { assignableRoles, roleRefusalReason } from "../../src/utils/user-admin";
import { accentScope, contrast, DARK_SURFACE, LIGHT_SURFACE, readableOn, textOn } from "../../src/lib/careers-accent";
import {
  experienceRange,
  candidateCsvHeader,
  candidateCsvRows,
  candidateCsvSample,
  careersError,
  EMPTY_APPLY,
  hiringMenus,
  moveItem,
  moveOnBoard,
  parseApply,
  resumeProblem,
  withResumeFill,
  EMPTY_PERSON
} from "../../src/lib/hr-hiring";

const access = (over: Record<string, unknown> = {}) => ({ hiring: true, positions: true, canRaise: false, seesAll: false, hasAny: false, waiting: 0, recruits: false, jobs: false, refer: false, ...over });

describe("hiring menu", () => {
  it("gives a plain recruiter every hiring page and no People admin page", () => {
    const menus = hiringMenus(access({ recruits: true }));
    expect(menus).toEqual({ requisitions: true, dashboard: true, jobs: true, refer: false });
    const state = { entitled: true, enabled: true, hiringMenu: true, hiringDashboard: true, hiringJobs: true, hiringRefer: true };
    const user = { id: "r", role: "RECRUITER", permissions: ["hr:hiring"] } as never;
    const shown = nav.filter((i) => isVisible(i, user, undefined, false, false, false, state));
    expect(shown.filter((i) => i.section === "Hiring").map((i) => i.label)).toEqual(["Dashboard", "Requisitions", "Jobs", "Candidates", "Interviews", "Refer someone"]);
    expect(shown.filter((i) => i.section === "People" || i.section === "HR admin")).toEqual([]);
  });

  it("gives a hiring manager jobs and candidates but no dashboard, and everyone else only referring", () => {
    expect(hiringMenus(access({ jobs: true }))).toEqual({ requisitions: false, dashboard: false, jobs: true, refer: false });
    expect(hiringMenus(access({ refer: true }))).toEqual({ requisitions: false, dashboard: false, jobs: false, refer: true });
    expect(hiringMenus(access({ hiring: false, recruits: true, refer: true }))).toEqual({ requisitions: false, dashboard: false, jobs: false, refer: false });
  });
});

const card = (id: string, stageId: string, appliedAt: string) => ({ id, candidateId: `c-${id}`, name: id, headline: null, experienceYears: null, noticeDays: null, stageId, status: "ACTIVE" as const, source: { id: "ADDED", name: "Added by hand" }, appliedAt, stageDays: 9, waiting: true, possibleDuplicate: false });
const stage = (id: string, kind: "APPLIED" | "SCREENING" | "HIRED") => ({ id, name: id, kind, replyDays: null });

describe("board move", () => {
  const board = {
    columns: [
      { stage: stage("applied", "APPLIED"), total: 2, items: [card("b", "applied", "2026-12-02"), card("z", "applied", "2026-12-05")] },
      { stage: stage("screening", "SCREENING"), total: 2, items: [card("a", "screening", "2026-12-01"), card("c", "screening", "2026-12-03")] },
      { stage: stage("hired", "HIRED"), total: 0, items: [] }
    ]
  };

  it("puts the card in order of application and leaves the others as the server sent them", () => {
    const next = moveOnBoard(board, "b", "screening");
    expect(next.columns[0].items.map((i) => i.id)).toEqual(["z"]);
    expect(next.columns[0].total).toBe(1);
    expect(next.columns[1].items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(next.columns[1].items[1]).toMatchObject({ stageId: "screening", stageDays: 0, waiting: false, status: "ACTIVE" });
  });

  it("marks a card hired in the Hired column, and does nothing for an unknown card", () => {
    expect(moveOnBoard(board, "b", "hired").columns[2].items[0].status).toBe("HIRED");
    expect(moveOnBoard(board, "nobody", "hired")).toBe(board);
  });

  it("moves an item one place and never past the ends", () => {
    expect(moveItem([1, 2, 3], 1, -1)).toEqual([2, 1, 3]);
    expect(moveItem([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });
});

describe("apply form", () => {
  const questions = [{ id: "q1", label: "Years with SQL?", type: "NUMBER" as const, required: true, options: [] }];
  const draft = { ...EMPTY_APPLY, name: "Asha Sample", email: "Asha@Example.com", phone: "+91 90000 00001", acceptNotice: true, answers: { q1: "4" } };
  const file = { name: "cv.pdf", size: 100 } as File;
  const hash = "a".repeat(64);

  it("builds what the server takes", () => {
    const { input, errors } = parseApply(draft, questions, hash, "src1", file);
    expect(errors).toEqual({});
    expect(input).toMatchObject({ email: "asha@example.com", answers: { q1: "4" }, source: "src1", keepForOtherJobs: false, experienceYears: null });
  });

  it("asks for the file, the required answer and the notice", () => {
    const { input, errors } = parseApply({ ...draft, answers: {}, acceptNotice: false }, questions, hash, null, null);
    expect(input).toBeNull();
    expect(errors["answers.q1"]).toBe("Answer this question.");
    expect(errors.resume).toBeTruthy();
    expect(errors.acceptNotice).toBeTruthy();
  });

  it("refuses other file types and files over 5 MB", () => {
    expect(resumeProblem({ name: "cv.doc", size: 10 })).toMatch(/PDF or Word/);
    expect(resumeProblem({ name: "cv.pdf", size: 6 * 1024 * 1024 })).toMatch(/5 MB/);
    expect(resumeProblem({ name: "CV.DOCX", size: 10 })).toBeNull();
  });

  it("fills only what was left empty", () => {
    const filled = withResumeFill({ ...EMPTY_PERSON, name: "Typed" }, { name: "Read", email: "r@example.com", phone: "", currentCompany: "", currentTitle: "", experienceYears: 4, location: "" });
    expect(filled).toMatchObject({ name: "Typed", email: "r@example.com", experienceYears: "4" });
  });

  it("has a plain text for each refusal", () => {
    const refuse = (status: number, code?: string) => careersError({ response: { status, data: { code } } }).kind;
    expect(refuse(404)).toBe("gone");
    expect(refuse(409, "HR_CAREERS_NOTICE_CHANGED")).toBe("notice");
    expect(refuse(413)).toBe("large");
    expect(refuse(429)).toBe("busy");
    expect(careersError(new Error("offline")).message).toBe("That did not go through. Try again.");
  });
});

describe("candidate CSV", () => {
  it("reads loose headers, fills every column and offers a sample", () => {
    expect(candidateCsvHeader("Current company")).toBe("currentCompany");
    expect(candidateCsvRows([{ name: " A ", email: "a@example.com" }, { name: "", email: "" }])).toEqual([
      { name: "A", email: "a@example.com", phone: "", currentCompany: "", currentTitle: "", experienceYears: "", noticeDays: "", location: "" }
    ]);
    expect(candidateCsvSample()).toContain("name,email,phone");
  });
});

describe("the recruiter role", () => {
  it("is a super admin's to grant, like the HR roles", () => {
    expect(assignableRoles("SUPER_ADMIN", { hrmsCore: true })).toContain("RECRUITER");
    expect(assignableRoles("ADMIN", { hrmsCore: true })).not.toContain("RECRUITER");
    expect(assignableRoles("SUPER_ADMIN", { hrmsCore: false })).not.toContain("RECRUITER");
    expect(roleRefusalReason("ADMIN", "RECRUITER", { hrmsCore: true })).toBe("Only a super admin can grant RECRUITER");
  });
});

describe("careers colour", () => {
  const colours: string[] = [];
  for (let r = 0; r < 256; r += 51) for (let g = 0; g < 256; g += 51) for (let b = 0; b < 256; b += 51) colours.push(`#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`);

  it("keeps text on the fill, and links on both pages, at 4.5:1 for any colour", () => {
    for (const colour of [...colours, "#777777", "#0e7f8b"]) {
      expect(contrast(colour, textOn(colour)), colour).toBeGreaterThanOrEqual(4.5);
      expect(contrast(readableOn(colour, LIGHT_SURFACE), LIGHT_SURFACE), colour).toBeGreaterThanOrEqual(4.5);
      expect(contrast(readableOn(colour, DARK_SURFACE), DARK_SURFACE), colour).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("leaves a colour that already reads as it is, and ignores what is not a colour", () => {
    expect(readableOn("#0b4f8a", LIGHT_SURFACE)).toBe("#0b4f8a");
    for (const none of [null, undefined, "", "red"]) expect(accentScope(none)).toEqual({ className: "" });
  });
});

describe("experience wording", () => {
  it("says Any experience when nothing is asked for", () => {
    expect(experienceRange(0, null)).toBe("Any experience");
    expect(experienceRange(3, null)).toBe("3 years or more");
    expect(experienceRange(0, 2)).toBe("0 to 2 years");
  });
});
