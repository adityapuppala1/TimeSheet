/** The phone design's frame: menus never offer more than the sidebar, five places for everybody, and movement knows its direction. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { roles } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { nav } from "../../src/components/Sidebar";
import { comesFrom } from "../../src/components/phone/PhonePage";
import { activeTab, createItems, phoneTabs } from "../../src/lib/phone-nav";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const ALL = new Set(nav.map((item) => item.to));
const labels = (role: string, open: ReadonlySet<string> = ALL) => phoneTabs(role, open).map((t) => t.label);
const without = (...gone: string[]) => new Set([...ALL].filter((to) => !gone.some((g) => to === g || to.startsWith(`${g}/`))));

describe("the five places", () => {
  it("are those of the plan", () => {
    expect(labels("EMPLOYEE")).toEqual(["Home", "Time", "Work", "Chat", "Me"]);
    expect(labels("MANAGER")).toEqual(["Home", "Team", "Work", "Chat", "Me"]);
    expect(labels("HR")).toEqual(["Home", "People", "Requests", "Chat", "Me"]);
    expect(labels("SUPER_ADMIN")).toEqual(["Home", "Admin", "People", "Chat", "Me"]);
  });

  it("never lead anywhere the sidebar does not, for any role and any one module gone", () => {
    for (const role of roles) {
      for (const gone of ["", "/app/chat", "/app/attendance", "/app/tickets", "/app/my-work", "/app/people", "/app/team", "/app/settings", "/app/hiring"]) {
        const open = gone ? without(gone) : ALL;
        const tabs = phoneTabs(role, open);
        for (const tab of tabs.slice(0, -1)) expect(open.has(tab.to), `${role} without ${gone}: ${tab.to}`).toBe(true);
        expect(new Set(tabs.map((t) => t.to)).size).toBe(tabs.length);
        expect(new Set(tabs.map((t) => t.label)).size).toBe(tabs.length);
        expect(tabs, `${role} without ${gone}`).toHaveLength(5);
      }
    }
  });

  it("hold with next to nothing allowed, and with a role nobody knows", () => {
    expect(labels("EMPLOYEE", new Set(["/app"]))).toEqual(["Home", "Me"]);
    expect(labels("SOMETHING_NEW")).toEqual(labels("EMPLOYEE"));
  });

  it("put the next allowed page where a module is off", () => {
    expect(labels("EMPLOYEE", without("/app/chat"))).toEqual(["Home", "Time", "Work", "Team", "Me"]);
    expect(phoneTabs("EMPLOYEE", without("/app/attendance"))[1]).toMatchObject({ label: "Time", to: "/app/timesheet" });
  });

  it("know where you are", () => {
    const tabs = phoneTabs("SUPER_ADMIN", ALL);
    const at = (path: string) => activeTab(tabs, path)?.label ?? null;
    expect([at("/app"), at("/app/"), at("/app/people/exits/4"), at("/app/chat/12"), at("/app/profile"), at("/app/pages"), at("/app/goals")]).toEqual(["Home", "Home", "People", "Chat", "Me", "Me", null]);
    const hr = phoneTabs("HR", ALL);
    expect([activeTab(hr, "/app/people/approvals")?.label, activeTab(hr, "/app/people/exits")?.label]).toEqual(["Requests", "People"]);
  });
});

it("Create offers only what the person may open", () => {
  expect(createItems(new Set(["/app", "/app/timesheet"])).map((i) => i.label)).toEqual(["Log time"]);
  expect(createItems(new Set(["/app"]))).toEqual([]);
  expect(createItems(new Set(["/app/expenses"])).map((i) => i.to)).toEqual(["/app/expenses/new", "/app/expenses/new?scan=1"]);
});

it("a page comes from where it lies", () => {
  expect(comesFrom("POP", "/app/people/4", "/app/people")).toBe(-1);
  expect(comesFrom("PUSH", "/app/people", "/app/people/4")).toBe(1);
  expect(comesFrom("PUSH", "/app/me", "/app/my-pay")).toBe(1);
  expect(comesFrom("PUSH", "/app", "/app/people")).toBe(0);
});

describe("on a computer", () => {
  const css = read("../../src/phone-frame.css").replace(/\/\*[\s\S]*?\*\//g, "");
  it("there is no rule of the frame outside of the small screens", () => {
    let depth = 0;
    let rule = "";
    const outside: string[] = [];
    for (const c of css) {
      if (c === "{") {
        if (depth === 0) outside.push(rule.trim());
        depth += 1;
        rule = "";
      } else if (c === "}") {
        depth -= 1;
        rule = "";
      } else rule += c;
    }
    expect(outside.length).toBeGreaterThan(3);
    for (const head of outside) expect(head).toMatch(/^@keyframes phone-|^@media screen and .*max-width: (1023|639)\.98px/);
  });
});
