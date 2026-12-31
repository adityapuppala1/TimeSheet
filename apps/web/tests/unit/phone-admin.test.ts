/** The small rules of the admin pages in the phone design. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AttendanceLeaveSummary } from "../../src/components/AttendanceLeaveSummary";
import { useBulkQuestion } from "../../src/components/UserBulkToolbar";
import { MoveButtons, AskFirst } from "../../src/components/phone/admin/DashboardBits";
import { PhoneAudit } from "../../src/components/phone/admin/PhoneAudit";
import { ReportPart } from "../../src/components/phone/admin/PhoneReports";
import { PhoneUsers } from "../../src/components/phone/admin/PhoneUsers";
import { EMPTY_FILTERS } from "../../src/components/UserBulkToolbar";
import { attendanceApi } from "../../src/services/attendance-api";
import { roleWord, seenWord } from "../../src/components/phone/admin/user-words";

const frame = vi.hoisted(() => ({ phone: true }));
vi.mock("../../src/lib/phone-look", async (load) => ({ ...(await load<object>()), usePhoneFrame: () => frame.phone }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function render(node: ReactNode): HTMLElement {
  const box = document.createElement("div");
  act(() => createRoot(box).render(node));
  return box;
}
const press = (box: HTMLElement, name: string) => act(() => [...box.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!.click());

const ANNA = { id: "u1", name: "Anna Example", email: "anna@example.com", status: "ACTIVE", role: { id: "r1", name: "EMPLOYEE" }, heldRoles: ["EMPLOYEE"], designation: null, department: null, online: false, lastSeenAt: null, avatarUrl: null, accountType: "EMPLOYEE", faceVerificationRequired: false, manager: null };
const OPEN_LOCKS = { edit: false, resendWelcome: false, toggleStatus: false, resetPassword: false, signOut: false, remove: false, reason: null };
const nothing = () => undefined;

/** The people page with its state above it, as the Users page holds it. */
function People({ rows, loading = false, failed = false, setOpen, toggleStatus = nothing }: { rows: unknown[]; loading?: boolean; failed?: boolean; setOpen: (id: string | null) => void; toggleStatus?: () => void }) {
  const props = {
    ui: { open: "u1", setOpen, filtering: false, setFiltering: nothing, selecting: false, setSelecting: nothing },
    filters: EMPTY_FILTERS, onFilters: nothing, roles: [], designations: [], rows, total: rows.length, loading, failed, onRetry: nothing,
    page: 1, pageSize: 25, onPage: nothing, onPageSize: nothing, selected: new Set<string>(), allMatching: false, onToggle: nothing, onToggleAll: nothing, onClearSelection: nothing,
    bulkBar: null, exporting: false, onExport: nothing, onInvite: nothing, onBulkUpload: nothing,
    locksFor: () => OPEN_LOCKS, timesFor: () => ({ seen: "x", first: "x", last: "x" }), relative: () => "x",
    actions: { edit: nothing, resendWelcome: nothing, resending: () => false, toggleStatus, resetPassword: nothing, signOut: nothing, remove: nothing }
  };
  return createElement(PhoneUsers, props as unknown as Parameters<typeof PhoneUsers>[0]);
}

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
async function attendance() {
  const client = new QueryClient();
  const box = render(createElement(QueryClientProvider, { client }, createElement(AttendanceLeaveSummary)));
  await settle();
  return box;
}

afterEach(() => {
  frame.phone = true;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("phone admin", () => {
  it("closes a person's sheet before the account is switched on or off", () => {
    const order: string[] = [];
    render(createElement(People, { rows: [ANNA], setOpen: (id) => order.push(`open ${id}`), toggleStatus: () => order.push("toggle") }));
    press(document.body, "Deactivate");
    expect(order).toEqual(["open null", "toggle"]);
  });

  it("forgets the open person once a read list no longer holds them, and not before", () => {
    const setOpen = vi.fn();
    render(createElement(People, { rows: [], loading: true, setOpen }));
    render(createElement(People, { rows: [], failed: true, setOpen }));
    render(createElement(People, { rows: [ANNA], setOpen }));
    expect(setOpen).not.toHaveBeenCalled();
    render(createElement(People, { rows: [], setOpen }));
    expect(setOpen).toHaveBeenCalledWith(null);
  });

  it("keeps the question to many while they are selected, and nothing of it after", () => {
    let question!: ReturnType<typeof useBulkQuestion>;
    let select!: (on: boolean) => void;
    function Page() {
      const [active, setActive] = useState(true);
      select = setActive;
      question = useBulkQuestion(active);
      return null;
    }
    render(createElement(Page));
    act(() => { question.setConfirming("DELETE"); question.setTyped("3"); question.setPassword("half typed"); });
    expect([question.confirming, question.typed, question.password]).toEqual(["DELETE", "3", "half typed"]);
    act(() => select(false));
    expect([question.confirming, question.typed, question.password]).toEqual([null, "", ""]);
  });

  it("shows of an audit entry only what the desktop shows", () => {
    const row = { id: "a1", action: "user.updated", entity: "User", entityId: "u1", createdAt: "2026-12-30T10:00:00.000Z", actor: null, metadata: { phoneNumber: "000-made-up" } };
    const ui = { search: "", setSearch: nothing, shown: 30, setShown: nothing, open: "a1", setOpen: nothing, filtering: false, setFiltering: nothing };
    render(createElement(PhoneAudit, { ui, rows: [row], loading: false, failed: false, onRetry: nothing, action: "all", entity: "all", actions: [], entities: [], onAction: nothing, onEntity: nothing } as unknown as Parameters<typeof PhoneAudit>[0]));
    expect(document.body.textContent).toContain("Entity ID");
    expect(document.body.textContent).not.toContain("000-made-up");
  });

  it("says on a phone why there is no attendance report, and stays away on the desktop", async () => {
    const read = vi.spyOn(attendanceApi, "dayGrid").mockResolvedValue({ enabled: false } as never);
    expect((await attendance()).textContent).toContain("not available");
    read.mockRejectedValue(new Error("down"));
    const failed = await attendance();
    expect(failed.querySelector('[role="alert"]')).not.toBeNull();
    press(failed, "Retry");
    await settle();
    expect(read).toHaveBeenCalledTimes(3);
    frame.phone = false;
    expect((await attendance()).innerHTML).toBe("");
  });

  it("names roles as Roles & access does", () => {
    expect(roleWord("HR_ADMIN")).toBe("HR Admin");
    expect(roleWord("APPROVED")).toBe("Approved");
  });

  it("says offline when a person was never seen", () => {
    expect(seenWord({ online: false, lastSeenAt: null }, () => "x")).toBe("offline");
    expect(seenWord({ online: true, lastSeenAt: null }, () => "x")).toBe("online now");
  });

  it("shows one report on a phone and all of them on the desktop", () => {
    const part = (phone: boolean, text: string) => createElement(ReportPart, { phone, id: "status", open: "tickets" }, text);
    expect(render(createElement("div", null, part(true, "not opened"), part(false, "shown one"))).textContent).toBe("shown one");
  });

  it("puts a tile one place up", () => {
    const onMove = vi.fn();
    press(render(createElement(MoveButtons<string>, { index: 1, list: ["a", "b"], onMove })), "Move tile 2 up");
    expect(onMove).toHaveBeenCalledWith(["b", "a"]);
  });

  it("asks on a phone before removing, and not on the desktop", () => {
    const onYes = vi.fn();
    const bin = (label: string) => (go: () => void) => createElement("button", { type: "button", onClick: go }, label);
    const box = render(createElement("div", null, createElement(AskFirst, { phone: true, title: "Remove it?", onYes, children: bin("phone bin") }), createElement(AskFirst, { phone: false, title: "Remove it?", onYes, children: bin("desk bin") })));
    press(box, "phone bin");
    expect(onYes).not.toHaveBeenCalled();
    press(box, "desk bin");
    expect(onYes).toHaveBeenCalledTimes(1);
  });
});
