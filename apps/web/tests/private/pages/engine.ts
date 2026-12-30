/** The engine as the screens will use it, through its only door, without a screen. Somebody is signed in, and the live connection is played by the test. */
import "./no-functions";
import type { AuthUser, BuddyStatus } from "@timesheet/shared";
import { handleEvent, start } from "../../../src/lib/buddy/engine";
import { useBuddy } from "../../../src/lib/buddy/store";
import { useBuddyShell } from "../../../src/lib/buddy-shell";
import { signOut } from "../../../src/lib/sign-out";
import { api, authApi, setAccessToken } from "../../../src/services/api";
import { useAuthStore } from "../../../src/store/auth";

function signIn(user: string, browser: string) {
  const token = `x.${btoa(JSON.stringify({ sub: user, browser }))}.x`;
  document.cookie = `session=${token}; path=/`;
  setAccessToken(token);
  useAuthStore.setState({ user: { id: user } as AuthUser, hydrated: true });
}
/** Loaded late, as the app does it. */
const load = async () => Object.assign(window, { door: await import("../../../src/lib/buddy/private/index") });

/* At the real server (real.spec.ts) */
async function begin(user: AuthUser) {
  useAuthStore.setState({ user, hydrated: true });
  const { data: status } = await api.get<BuddyStatus>("/buddy/status");
  start({ meId: user.id, status, recheck: async () => status });
  await load();
  return user.id;
}
async function signInForReal(email: string, password: string) {
  const { data } = await api.post<{ accessToken: string; user: AuthUser }>("/auth/login", { email, password, rememberMe: true });
  setAccessToken(data.accessToken);
  return begin(data.user);
}
/** After a reload: the cookie gives a new token. */
async function again() {
  await authApi.refresh();
  return begin((await api.get<AuthUser>("/auth/me")).data);
}
Object.assign(window, { signInForReal, again, signIn, load, signOut, setAccessToken, useAuthStore, useBuddy, useBuddyShell, hear: () => handleEvent({ kind: "private" }) });
