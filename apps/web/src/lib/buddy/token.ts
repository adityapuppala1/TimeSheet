/** The person a token was issued to, to notice that another one has signed in on this browser. */
export function tokenSubject(token: string | null): string | null {
  try {
    const payload = JSON.parse(atob(token!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: string };
    return payload.sub ?? null;
  } catch {
    return null;
  }
}
