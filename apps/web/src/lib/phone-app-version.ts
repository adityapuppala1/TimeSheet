/**
 * Which phone app this is. The app adds "TimeSphereApp/9.0.1 (9000100; 2027-01-01T03:06Z)" to the browser's name (mobile/, WorkspaceActivity and
 * WorkspaceViewController). Apps from before 2027 send the version alone, an iPhone no time.
 */
export interface PhoneAppVersion {
  version: string;
  build: string | null;
  builtAt: string | null;
}

export function phoneAppVersion(userAgent: string): PhoneAppVersion | null {
  const found = /\bTimeSphereApp\/(\d+(?:\.\d+)*)(?: \((\d+)(?:; ([\dT:Z-]+))?\))?/.exec(userAgent);
  return found ? { version: found[1]!, build: found[2] ?? null, builtAt: found[3] ?? null } : null;
}

/** Below zero: a is older than b. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((one) => one.split(".").map((part) => Number.parseInt(part, 10) || 0)) as [number[], number[]];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** App and workspace are made from one version number, so an older app is one that was not updated. */
export function versionVerdict(app: string, workspace: string): string {
  const difference = compareVersions(app, workspace);
  if (difference < 0) return `Older than this workspace (${workspace}). Update the app.`;
  return difference > 0 ? `Newer than this workspace (${workspace}).` : "Same version as this workspace.";
}
