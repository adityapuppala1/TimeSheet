// @vitest-environment jsdom
/** The Sprints page opens what its address names (?project=…&sprint=…), or says that it can't. It never shows another one in its place. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { permissions } from "@timesheet/shared";
import { SprintsPage } from "../../src/pages/Sprints";
import { useAuthStore } from "../../src/store/auth";
import { settle, show, text, tidy } from "./buddy-harness";

const work = vi.hoisted(() => ({}) as Record<"projects" | "sprints" | "burndown", ReturnType<typeof vi.fn>>);
vi.mock("../../src/services/api", async (original) => {
  const real = await original<Record<string, object>>();
  return {
    ...real,
    projectApi: { ...real.projectApi, list: (o?: object) => work.projects(o) },
    sprintApi: { ...real.sprintApi, list: (id: string) => work.sprints(id), burndown: (id: string) => work.burndown(id) }
  };
});
vi.mock("../../src/lib/use-planning", () => ({ usePlanningFeatures: () => ({ features: { sprints: true } }) }));
for (const name of ["projects", "sprints", "burndown"] as const) work[name] = vi.fn();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sprint = (id: string, name: string, status = "PLANNED") => ({ id, projectId: "p", name, goal: null, startDate: "2026-12-01", endDate: "2026-12-14", status, ticketCount: 0, totalPoints: 0 });
const ACTIVE = [{ id: "p1", name: "Website", status: "ACTIVE" }, { id: "p2", name: "App", status: "ACTIVE" }];
const OLD = { id: "p9", name: "Old shop", status: "ARCHIVED" };
const SPRINTS: Record<string, unknown[]> = { p1: [sprint("s1", "Alpha", "ACTIVE"), sprint("s2", "Beta")], p2: [sprint("s3", "Gamma", "ACTIVE")], p9: [sprint("s9", "Last one", "COMPLETED")] };
const open = async (query: string) => {
  await show(createElement(SprintsPage), `/app/sprints${query}`);
  await settle(8);
};
const chosen = () => document.querySelector('[data-sprint-row] [aria-pressed="true"]')?.textContent ?? null;
const project = () => document.querySelector("#sprint-project")!.textContent;
const notice = () => document.querySelector("[data-sprint-notice]")?.textContent ?? "";
const newSprint = () => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("New sprint"));

beforeEach(() => {
  work.projects.mockImplementation(async (o?: { includeArchived?: boolean }) => (o?.includeArchived ? [...ACTIVE, OLD] : ACTIVE));
  work.sprints.mockImplementation(async (id: string) => SPRINTS[id]);
  work.burndown.mockResolvedValue({ totalPoints: 0, ticketCount: 0, points: [] });
  useAuthStore.setState({ user: { id: "u1", role: "ADMIN", permissions: [permissions.PLAN_WRITE], deniedModules: [] } as never });
});
afterEach(() => {
  tidy();
  for (const fn of Object.values(work)) fn.mockReset();
  useAuthStore.setState({ user: null });
});

it("without an address: the first project and its active sprint, and no question about archived projects", async () => {
  await open("");
  expect(project()).toContain("Website");
  expect(chosen()).toContain("Alpha");
  expect(notice()).toBe("");
  expect(work.projects).toHaveBeenCalledTimes(1);
});
it("the project and the sprint of the address", async () => {
  await open("?project=p1&sprint=s2");
  expect(chosen()).toContain("Beta");
  expect(work.burndown).toHaveBeenCalledWith("s2");
  expect(notice()).toBe("");
});
it("a project that is unknown, or lost to this person: says so, and shows no other one", async () => {
  await open("?project=gone&sprint=s1");
  expect(notice()).toContain("This project was not found.");
  expect(project()).toContain("Choose a project");
  expect(work.sprints).not.toHaveBeenCalled();
  expect(work.burndown).not.toHaveBeenCalled();
  expect(text()).not.toContain("No sprints yet");
  expect(newSprint()).toBe(false);
});
it("a sprint that is not in its project: says so, and selects no other one", async () => {
  await open("?project=p1&sprint=gone");
  expect(notice()).toContain("This sprint was not found.");
  expect(chosen()).toBeNull();
  expect(work.burndown).not.toHaveBeenCalled();
  // The others can still be chosen.
  expect(document.querySelectorAll("[data-sprint-row]")).toHaveLength(2);
});
it("a sprint of an archived project is opened, to look at only", async () => {
  await open("?project=p9&sprint=s9");
  expect(project()).toContain("Old shop");
  expect(chosen()).toContain("Last one");
  expect(work.burndown).toHaveBeenCalledWith("s9");
  expect(notice()).toContain("This project is archived.");
  expect(newSprint()).toBe(false);
  expect(document.querySelector('[aria-label="Delete Last one"]')).toBeNull();
});
it("when it can't be asked, says that and not that the project is gone", async () => {
  work.projects.mockImplementation(async (o?: { includeArchived?: boolean }) => (o?.includeArchived ? Promise.reject(new Error("no connection")) : ACTIVE));
  await open("?project=p9&sprint=s9");
  expect(notice()).toContain("could not be loaded");
  expect(work.sprints).not.toHaveBeenCalled();
});
