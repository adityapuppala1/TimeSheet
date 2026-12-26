/**
 * HRMS phase 3a (plan 3a Task 4, D7, D9, D10, D11): services/hr-documents/document-access.ts, the pure
 * access matrix. Table-driven over the viewer set: the owner; HR (view, manage, documents:sensitive);
 * HR without documents:sensitive; HR_ADMIN; ADMIN with no hr:*; a manager. Invented ids only.
 */
import { describe, expect, it } from "vitest";
import {
  hrDocumentCan,
  hrDocumentListWhere,
  hrDocumentVisibility,
  isHrDocumentSubject,
  type HrDocAccessDoc,
  type HrDocAccessViewer,
  type HrDocumentVia
} from "../../src/services/hr-documents/document-access.js";
import { permissionsOf } from "../helpers/hr-change-world.js";

const viewer = (id: string, permissions: string[]): HrDocAccessViewer => ({ id, permissions });

const OWNER = viewer("asha", permissionsOf("EMPLOYEE"));
const HR = viewer("hal", permissionsOf("HR"));
const HR_NO_SENSITIVE = viewer("hugo", ["hr:view", "hr:manage"]);
const HR_VIEW_ONLY = viewer("hope", ["hr:view"]);
const HR_ADMIN = viewer("hana", permissionsOf("HR_ADMIN"));
const ADMIN = viewer("adam", permissionsOf("ADMIN"));
const MANAGER = viewer("mona", permissionsOf("MANAGER"));

const ORDINARY = { sensitive: false, category: "EDUCATION" } as const;
const RESTRICTED = { sensitive: true, category: "IDENTITY" } as const;
const MEDICAL = { sensitive: true, category: "MEDICAL" } as const;

/** Every can.* flag false. */
const NONE = {
  download: false,
  verify: false,
  reject: false,
  delete: false,
  requestPurge: false,
  newVersion: false,
  history: false,
  restoreVersion: false,
  undelete: false,
  requestReplace: false,
  requestRemoval: false
};

function doc(over: Partial<HrDocAccessDoc> = {}): HrDocAccessDoc {
  return { userId: "asha", uploadedById: "asha", status: "PENDING", deleted: false, purged: false, purgePending: false, type: ORDINARY, ...over };
}

describe("hrDocumentVisibility", () => {
  it("the owner via self sees own restricted and MEDICAL documents open; via hr the owner has no shortcut", () => {
    for (const type of [ORDINARY, RESTRICTED, MEDICAL]) {
      expect(hrDocumentVisibility(OWNER, doc({ type }), "self")).toBe("open");
      // The owner's id as the database might return it in another case still matches (sameUserId).
      expect(hrDocumentVisibility(viewer("ASHA", []), doc({ type }), "self")).toBe("open");
      // No hr:view: via hr the owner gets nothing, not even their own.
      expect(hrDocumentVisibility(OWNER, doc({ type }), "hr")).toBe("hidden");
    }
    // An HR holder's own MEDICAL document, via hr, follows their keys: without the key it is hidden.
    expect(hrDocumentVisibility(HR_NO_SENSITIVE, doc({ userId: "hugo", uploadedById: "hugo", type: MEDICAL }), "hr")).toBe("hidden");
    expect(hrDocumentVisibility(HR_NO_SENSITIVE, doc({ userId: "hugo", uploadedById: "hugo", type: MEDICAL }), "self")).toBe("open");
  });

  it("hr:view without hr:documents:sensitive: MEDICAL is hidden, other restricted is locked, ordinary is open", () => {
    for (const v of [HR_NO_SENSITIVE, HR_VIEW_ONLY]) {
      expect(hrDocumentVisibility(v, doc({ type: MEDICAL }), "hr")).toBe("hidden");
      expect(hrDocumentVisibility(v, doc({ type: RESTRICTED }), "hr")).toBe("locked");
      expect(hrDocumentVisibility(v, doc({ type: ORDINARY }), "hr")).toBe("open");
    }
    for (const v of [HR, HR_ADMIN]) {
      for (const type of [ORDINARY, RESTRICTED, MEDICAL]) expect(hrDocumentVisibility(v, doc({ type }), "hr")).toBe("open");
    }
    // The documents key alone, without hr:view, opens nothing.
    expect(hrDocumentVisibility(viewer("solo", ["hr:documents:sensitive"]), doc(), "hr")).toBe("hidden");
  });

  it("ADMIN and a manager see nothing via hr (hidden), and nobody's documents via self but their own", () => {
    for (const v of [ADMIN, MANAGER]) {
      for (const type of [ORDINARY, RESTRICTED, MEDICAL]) {
        expect(hrDocumentVisibility(v, doc({ type }), "hr")).toBe("hidden");
        expect(hrDocumentVisibility(v, doc({ type }), "self")).toBe("hidden");
        expect(hrDocumentVisibility(v, doc({ type, userId: v.id, uploadedById: v.id }), "self")).toBe("open");
      }
    }
    // HR via self sees only their own too.
    expect(hrDocumentVisibility(HR, doc(), "self")).toBe("hidden");
  });

  it("purged is hidden for everyone; deleted is open only via hr (for the purge request) and never downloadable", () => {
    const viewers: Array<[HrDocAccessViewer, HrDocumentVia]> = [
      [OWNER, "self"],
      [HR, "hr"],
      [HR_ADMIN, "hr"],
      [HR_NO_SENSITIVE, "hr"]
    ];
    for (const [v, via] of viewers) {
      expect(hrDocumentVisibility(v, doc({ purged: true, deleted: true }), via)).toBe("hidden");
      expect(hrDocumentCan(v, doc({ purged: true, deleted: true }), via, true)).toEqual(NONE);
    }
    expect(hrDocumentVisibility(OWNER, doc({ deleted: true }), "self")).toBe("hidden");
    expect(hrDocumentVisibility(HR, doc({ deleted: true }), "hr")).toBe("open");
    const can = hrDocumentCan(HR, doc({ deleted: true }), "hr", true);
    expect(can.download).toBe(false);
    expect(can.delete).toBe(false);
    expect(can.verify).toBe(false);
    expect(can.requestPurge).toBe(true);
    // Open and not deleted: downloadable, by the owner and by HR.
    expect(hrDocumentCan(OWNER, doc(), "self", true).download).toBe(true);
    expect(hrDocumentCan(HR, doc({ type: MEDICAL }), "hr", true).download).toBe(true);
    // Locked: listed, never downloadable.
    expect(hrDocumentCan(HR_NO_SENSITIVE, doc({ type: RESTRICTED }), "hr", true).download).toBe(false);
  });
});

describe("hrDocumentCan", () => {
  it("verify/reject are false for the uploader, for the subject, when not PENDING, when deleted, and when the module is off (Review Focus 3)", () => {
    // The baseline: someone else's PENDING upload, HR with every key.
    const base = doc({ userId: "asha", uploadedById: "asha" });
    expect(hrDocumentCan(HR, base, "hr", true)).toMatchObject({ verify: true, reject: true });

    const refused: Array<[string, HrDocAccessViewer, HrDocAccessDoc, HrDocumentVia, boolean]> = [
      ["the uploader", HR, doc({ uploadedById: "hal" }), "hr", true],
      ["the uploader (another case)", HR, doc({ uploadedById: "HAL" }), "hr", true],
      ["the subject", HR, doc({ userId: "hal", uploadedById: "hana" }), "hr", true],
      ["not PENDING (VERIFIED)", HR, doc({ status: "VERIFIED" }), "hr", true],
      ["not PENDING (REJECTED)", HR, doc({ status: "REJECTED" }), "hr", true],
      ["not PENDING (NOT_REQUIRED)", HR, doc({ status: "NOT_REQUIRED" }), "hr", true],
      ["deleted", HR, doc({ deleted: true }), "hr", true],
      ["module off", HR, doc(), "hr", false],
      ["via self", HR, doc({ userId: "hal", uploadedById: "hana" }), "self", true],
      ["no hr:manage", HR_VIEW_ONLY, doc(), "hr", true],
      ["locked (restricted without the key)", HR_NO_SENSITIVE, doc({ type: RESTRICTED }), "hr", true],
      ["hidden (MEDICAL without the key)", HR_NO_SENSITIVE, doc({ type: MEDICAL }), "hr", true],
      ["ADMIN", ADMIN, doc(), "hr", true],
      ["the owner", OWNER, doc({ uploadedById: "hal" }), "self", true]
    ];
    for (const [label, v, d, via, moduleOn] of refused) {
      const can = hrDocumentCan(v, d, via, moduleOn);
      expect({ label, verify: can.verify, reject: can.reject }).toEqual({ label, verify: false, reject: false });
    }
    // With the key, a restricted and a MEDICAL document can be decided.
    expect(hrDocumentCan(HR, doc({ type: MEDICAL }), "hr", true).verify).toBe(true);
    expect(hrDocumentCan(HR_NO_SENSITIVE, doc(), "hr", true).verify).toBe(true);
  });

  it("delete (round 3): never the owner; hr:manage may delete an open, current one; works with the module off", () => {
    for (const status of ["PENDING", "REJECTED", "NOT_REQUIRED", "VERIFIED"] as const) {
      expect(hrDocumentCan(OWNER, doc({ status }), "self", true).delete).toBe(false);
      expect(hrDocumentCan(OWNER, doc({ status }), "self", false).delete).toBe(false);
    }
    // Someone else's document via self: never.
    expect(hrDocumentCan(OTHER(), doc(), "self", true).delete).toBe(false);

    expect(hrDocumentCan(HR, doc({ status: "VERIFIED" }), "hr", true).delete).toBe(true);
    expect(hrDocumentCan(HR, doc({ status: "VERIFIED" }), "hr", false).delete).toBe(true);
    expect(hrDocumentCan(HR, doc({ type: MEDICAL }), "hr", false).delete).toBe(true);
    expect(hrDocumentCan(HR, doc({ deleted: true }), "hr", true).delete).toBe(false);
    expect(hrDocumentCan(HR, doc({ current: false }), "hr", true).delete).toBe(false);
    expect(hrDocumentCan(HR_VIEW_ONLY, doc(), "hr", true).delete).toBe(false);
    expect(hrDocumentCan(HR_NO_SENSITIVE, doc({ type: RESTRICTED }), "hr", true).delete).toBe(false);
    expect(hrDocumentCan(HR_NO_SENSITIVE, doc(), "hr", true).delete).toBe(true);
    expect(hrDocumentCan(ADMIN, doc(), "hr", true).delete).toBe(false);
    // An HR holder's own document: no delete, via hr or via self.
    expect(hrDocumentCan(HR, doc({ userId: "hal", uploadedById: "hana" }), "hr", true).delete).toBe(false);
    expect(hrDocumentCan(HR, doc({ userId: "HAL", uploadedById: "hal" }), "hr", true).delete).toBe(false);
    expect(hrDocumentCan(HR, doc({ userId: "hal", uploadedById: "hal" }), "self", true).delete).toBe(false);
  });

  it("HR document changes R4: the owner asks for a replacement or a removal unless the document is rejected; HR and everyone else never do", () => {
    const type = { ...ORDINARY, employeeCanUpload: true };
    for (const status of ["PENDING", "VERIFIED", "NOT_REQUIRED"] as const) {
      expect(hrDocumentCan(OWNER, doc({ status, type }), "self", true), status).toMatchObject({ newVersion: false, requestReplace: true, requestRemoval: true });
    }
    expect(hrDocumentCan(OWNER, doc({ status: "REJECTED", type }), "self", true)).toMatchObject({ newVersion: true, requestReplace: false, requestRemoval: false });
    const none = { newVersion: false, requestReplace: false, requestRemoval: false };
    // A change already waits; the type is HR's to upload; the module is off; an older or deleted version.
    for (const status of ["VERIFIED", "REJECTED"] as const) expect(hrDocumentCan(OWNER, doc({ status, type, changePending: true }), "self", true)).toMatchObject(none);
    expect(hrDocumentCan(OWNER, doc({ status: "VERIFIED" }), "self", true)).toMatchObject(none);
    expect(hrDocumentCan(OWNER, doc({ status: "VERIFIED", type }), "self", false)).toMatchObject(none);
    expect(hrDocumentCan(OWNER, doc({ status: "VERIFIED", type, current: false }), "self", true)).toMatchObject(none);
    expect(hrDocumentCan(OWNER, doc({ status: "VERIFIED", type, deleted: true }), "self", true)).toMatchObject(none);
    // HR acts directly; a waiting change does not stop them.
    expect(hrDocumentCan(HR, doc({ status: "VERIFIED", type, changePending: true }), "hr", true)).toMatchObject({ newVersion: true, delete: true, requestReplace: false, requestRemoval: false });
  });

  it("HR document changes R6: a proposal opens for its owner and for HR who decide or manage documents, and allows nothing but opening", () => {
    const type = { ...ORDINARY, employeeCanUpload: true };
    const proposal = doc({ proposal: true, current: false, type });
    expect(hrDocumentVisibility(OWNER, proposal, "self")).toBe("open");
    expect(hrDocumentCan(OWNER, proposal, "self", true)).toEqual({ ...NONE, download: true });
    for (const v of [HR, HR_ADMIN]) expect(hrDocumentCan(v, proposal, "hr", true)).toEqual({ ...NONE, download: true });
    // Reading people is not enough, nor is being somebody else.
    expect(hrDocumentVisibility(HR_VIEW_ONLY, proposal, "hr")).toBe("hidden");
    for (const v of [OTHER(), ADMIN]) for (const via of ["self", "hr"] as const) expect(hrDocumentVisibility(v, proposal, via)).toBe("hidden");
    // Never listed as locked: a restricted type without the documents key is hidden.
    for (const t of [RESTRICTED, MEDICAL]) expect(hrDocumentVisibility(HR_NO_SENSITIVE, doc({ proposal: true, current: false, type: t }), "hr")).toBe("hidden");
    // Shredded: nothing opens.
    expect(hrDocumentCan(OWNER, { ...proposal, purged: true }, "self", true)).toEqual(NONE);
  });

  it("versions (round 3): the owner may add a new version of a REJECTED document (type allows it) and open only the current one; history, restore and undelete are hr:manage only", () => {
    const own = doc({ status: "REJECTED", type: { ...ORDINARY, employeeCanUpload: true } });
    const mine = hrDocumentCan(OWNER, own, "self", true);
    expect(mine).toMatchObject({ download: true, newVersion: true, delete: false, history: false, restoreVersion: false, undelete: false });
    // The type does not let employees upload; the module is off; an older version.
    expect(hrDocumentCan(OWNER, doc({ status: "REJECTED" }), "self", true).newVersion).toBe(false);
    expect(hrDocumentCan(OWNER, own, "self", false).newVersion).toBe(false);
    expect(hrDocumentCan(OWNER, { ...own, current: false }, "self", true)).toEqual(NONE);
    // Not rejected: the owner asks HR instead (the next test).
    expect(hrDocumentCan(OWNER, { ...own, status: "PENDING" }, "self", true).newVersion).toBe(false);
    // Another employee: nothing at all, via self or via hr.
    expect(hrDocumentCan(OTHER(), own, "self", true)).toEqual(NONE);
    expect(hrDocumentCan(OTHER(), own, "hr", true)).toEqual(NONE);

    // HR with hr:manage: history, restore, new version; an older version opens and does nothing else.
    expect(hrDocumentCan(HR, doc(), "hr", true)).toMatchObject({ newVersion: true, history: true, restoreVersion: true, undelete: false });
    expect(hrDocumentCan(HR, doc({ current: false }), "hr", true)).toMatchObject({ download: true, verify: false, delete: false, requestPurge: false, newVersion: false, restoreVersion: false });
    expect(hrDocumentCan(HR, doc({ deleted: true }), "hr", true)).toMatchObject({ undelete: true, newVersion: false, restoreVersion: false, history: true });
    // hr:view only: no history, no older version, no undelete.
    expect(hrDocumentCan(HR_VIEW_ONLY, doc(), "hr", true)).toMatchObject({ history: false, newVersion: false, restoreVersion: false });
    expect(hrDocumentCan(HR_VIEW_ONLY, doc({ current: false }), "hr", true).download).toBe(false);
    expect(hrDocumentCan(HR_VIEW_ONLY, doc({ deleted: true }), "hr", true).undelete).toBe(false);
    // Locked and hidden types stay as they were: nothing.
    expect(hrDocumentCan(HR_NO_SENSITIVE, doc({ type: RESTRICTED }), "hr", true)).toEqual(NONE);
    expect(hrDocumentCan(HR_NO_SENSITIVE, doc({ type: MEDICAL }), "hr", true)).toEqual(NONE);
    // An HR holder's own document: no new version, restore or undelete via hr.
    expect(hrDocumentCan(HR, doc({ userId: "hal", uploadedById: "hana" }), "hr", true)).toMatchObject({ newVersion: false, restoreVersion: false });
    expect(hrDocumentCan(HR, doc({ userId: "hal", deleted: true }), "hr", true).undelete).toBe(false);
  });

  it("hr:config alone (no hr:view) sees nothing via hr and can do nothing there", () => {
    const configOnly = viewer("cleo", ["hr:config"]);
    for (const type of [ORDINARY, RESTRICTED, MEDICAL]) {
      expect(hrDocumentVisibility(configOnly, doc({ type }), "hr")).toBe("hidden");
      expect(hrDocumentCan(configOnly, doc({ type }), "hr", true)).toEqual(NONE);
    }
  });

  it("requestPurge is false for the subject, when a purge is pending, for a locked document, and with the module off", () => {
    expect(hrDocumentCan(HR, doc(), "hr", true).requestPurge).toBe(true);
    expect(hrDocumentCan(HR, doc({ uploadedById: "hal" }), "hr", true).requestPurge).toBe(true);
    expect(hrDocumentCan(HR, doc({ userId: "hal", uploadedById: "hal" }), "hr", true).requestPurge).toBe(false);
    expect(hrDocumentCan(HR, doc({ userId: "HAL", uploadedById: "hal" }), "hr", true).requestPurge).toBe(false);
    expect(hrDocumentCan(HR, doc({ purgePending: true }), "hr", true).requestPurge).toBe(false);
    expect(hrDocumentCan(HR_NO_SENSITIVE, doc({ type: RESTRICTED }), "hr", true).requestPurge).toBe(false);
    expect(hrDocumentCan(HR_NO_SENSITIVE, doc({ type: MEDICAL }), "hr", true).requestPurge).toBe(false);
    expect(hrDocumentCan(HR, doc(), "hr", false).requestPurge).toBe(false);
    expect(hrDocumentCan(HR_VIEW_ONLY, doc(), "hr", true).requestPurge).toBe(false);
    expect(hrDocumentCan(OWNER, doc(), "self", true).requestPurge).toBe(false);
    expect(hrDocumentCan(ADMIN, doc(), "hr", true).requestPurge).toBe(false);
  });

  it("hrDocumentListWhere excludes the given MEDICAL type ids exactly when hr:documents:sensitive is missing, and is {} for an empty id list", () => {
    const ids = ["type-med-1", "type-med-2"];
    expect(hrDocumentListWhere(HR_NO_SENSITIVE, ids)).toEqual({ typeId: { notIn: ids } });
    expect(hrDocumentListWhere(HR_VIEW_ONLY, ids)).toEqual({ typeId: { notIn: ids } });
    expect(hrDocumentListWhere(ADMIN, ids)).toEqual({ typeId: { notIn: ids } });
    expect(hrDocumentListWhere(HR, ids)).toEqual({});
    expect(hrDocumentListWhere(HR_ADMIN, ids)).toEqual({});
    expect(hrDocumentListWhere(HR_NO_SENSITIVE, [])).toEqual({});
    // A copy, never the caller's array (a later push by the caller cannot widen or narrow it).
    const where = hrDocumentListWhere(HR_NO_SENSITIVE, ids) as { typeId: { notIn: string[] } };
    expect(where.typeId.notIn).not.toBe(ids);
  });
});

describe("pre-joiner documents (plan 4b D12: the null-owner guard)", () => {
  /** A pre-joiner's document: no user owner. HR ("hal") uploaded it. */
  const joinerDoc = (over: Partial<HrDocAccessDoc> = {}) => doc({ userId: null, uploadedById: "hal", ...over });

  it("a document with no user owner is hidden via self, and isSubject is never true for it (the 4b carry-over)", () => {
    // Every viewer, including one whose id is empty: null never matches anything, and "" never matches "".
    for (const v of [OWNER, HR, HR_ADMIN, ADMIN, MANAGER, viewer("", []), viewer("", permissionsOf("HR"))]) {
      for (const type of [ORDINARY, RESTRICTED, MEDICAL]) {
        expect(hrDocumentVisibility(v, joinerDoc({ type }), "self")).toBe("hidden");
        expect(hrDocumentCan(v, joinerDoc({ type }), "self", true)).toEqual(NONE);
      }
      expect(isHrDocumentSubject(v.id, joinerDoc())).toBe(false);
    }
    // The guard itself: null and "" owners, and an empty viewer id, are never the subject.
    expect(isHrDocumentSubject("", { userId: "" })).toBe(false);
    expect(isHrDocumentSubject("", { userId: null })).toBe(false);
    expect(isHrDocumentSubject("asha", { userId: null })).toBe(false);
    expect(isHrDocumentSubject("ASHA", { userId: "asha" })).toBe(true);
    // An HR holder who is not the uploader may decide it: nobody is its subject, so only the uploader rule (S5) applies.
    expect(hrDocumentCan(HR_ADMIN, joinerDoc(), "hr", true)).toMatchObject({ verify: true, reject: true, delete: true });
    expect(hrDocumentCan(HR, joinerDoc(), "hr", true)).toMatchObject({ verify: false, reject: false, delete: true });
    expect(hrDocumentCan(HR, joinerDoc({ uploadedById: "HAL" }), "hr", true)).toMatchObject({ verify: false, reject: false });
  });

  it("a pre-joiner document follows the 3a visibility table via hr: MEDICAL hidden without hr:documents:sensitive, restricted locked, open otherwise", () => {
    for (const v of [HR_NO_SENSITIVE, HR_VIEW_ONLY]) {
      expect(hrDocumentVisibility(v, joinerDoc({ type: MEDICAL }), "hr")).toBe("hidden");
      expect(hrDocumentVisibility(v, joinerDoc({ type: RESTRICTED }), "hr")).toBe("locked");
      expect(hrDocumentVisibility(v, joinerDoc({ type: ORDINARY }), "hr")).toBe("open");
      expect(hrDocumentCan(v, joinerDoc({ type: RESTRICTED }), "hr", true).download).toBe(false);
    }
    for (const v of [HR, HR_ADMIN]) {
      for (const type of [ORDINARY, RESTRICTED, MEDICAL]) expect(hrDocumentVisibility(v, joinerDoc({ type }), "hr")).toBe("open");
    }
    // No hr:view (ADMIN, a manager, an employee): nothing, whatever the type.
    for (const v of [ADMIN, MANAGER, OWNER]) {
      for (const type of [ORDINARY, RESTRICTED, MEDICAL]) expect(hrDocumentVisibility(v, joinerDoc({ type }), "hr")).toBe("hidden");
    }
    // Purged is hidden; deleted stays open via hr but is never downloadable.
    expect(hrDocumentVisibility(HR, joinerDoc({ purged: true }), "hr")).toBe("hidden");
    expect(hrDocumentCan(HR, joinerDoc({ deleted: true }), "hr", true).download).toBe(false);
  });

  it("requestPurge is false for a pre-joiner document", () => {
    for (const v of [HR, HR_ADMIN, HR_NO_SENSITIVE]) {
      for (const d of [joinerDoc(), joinerDoc({ deleted: true }), joinerDoc({ uploadedById: "zed" })]) {
        expect(hrDocumentCan(v, d, "hr", true).requestPurge).toBe(false);
      }
    }
    // The same document owned by a user is purge-requestable: only the missing owner turns it off.
    expect(hrDocumentCan(HR_ADMIN, doc({ uploadedById: "hal" }), "hr", true).requestPurge).toBe(true);
  });
});

function OTHER(): HrDocAccessViewer {
  return viewer("eve", permissionsOf("EMPLOYEE"));
}
