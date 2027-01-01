// @vitest-environment jsdom
/** The head of the dashboard: where the sun or moon stands, the weather with its word, and "Set up the weather" for super admins only. */
import type { AuthUser, LocalWeather } from "@timesheet/shared";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { arcPlace } from "../../src/components/phone/home/sky";
import { WeatherSetupLink, weatherWord } from "../../src/components/phone/weather";
import { useAuthStore } from "../../src/store/auth";

describe("the arc of the day", () => {
  it("runs the sun from six to seven in the evening, and the moon from there to six", () => {
    expect(arcPlace(6)).toEqual({ x: 0, moon: false });
    expect(arcPlace(12.5)).toEqual({ x: 50, moon: false });
    expect(arcPlace(19)).toEqual({ x: 0, moon: true });
    expect(arcPlace(0.5)).toEqual({ x: 50, moon: true });
    expect(arcPlace(5.99).x).toBeCloseTo(99.9, 0);
  });
  it("names the weather", () => {
    expect([weatherWord("rain"), weatherWord("heat")]).toEqual(["Rain", "Very hot"]);
  });
});

describe("set up the weather", () => {
  let root: Root;

  async function draw(user: Partial<AuthUser>, weather: LocalWeather | null = null) {
    useAuthStore.setState({ user: { id: "u1", role: "SUPER_ADMIN", ...user } as AuthUser });
    document.body.innerHTML = "<main></main>";
    root = createRoot(document.querySelector("main")!);
    await act(async () => root.render(h(MemoryRouter, null, h(WeatherSetupLink, { weather }))));
    return document.querySelector("a")?.getAttribute("href") ?? null;
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterEach(() => act(async () => root.unmount()));

  it("leads a super admin to the card while it is off", async () => {
    expect(await draw({ weather: false })).toBe("/app/settings?tab=branding#weather");
  });
  it("is not there while it is on", async () => {
    expect(await draw({ weather: true })).toBeNull();
  });
  it("is never there for anybody else", async () => {
    expect(await draw({ role: "HR_ADMIN", weather: false } as Partial<AuthUser>)).toBeNull();
  });
});
