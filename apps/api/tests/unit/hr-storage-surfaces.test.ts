/**
 * HRMS phase 3a, Task 2 (spec C8, Review Focus 5): the private HR documents tree must reach every
 * place a deployment is configured. A container that never hears of STORAGE_HR_DIR still writes
 * HR files, just into its ephemeral layer (lost on the next `up --build`) unless the default path
 * sits on a named volume. These read the sources, like hr-key-ring-surfaces.test.ts.
 *
 * Assertions compare whole trimmed lines rather than multi-line regexes: exact, and free of the
 * backtracking patterns the lint ratchet counts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8");
const linesOf = (src: string): string[] => src.split("\n").map((line) => line.trim());
const hasLine = (src: string, line: string): boolean => linesOf(src).includes(line);

const COMPOSE_FILES = ["docker-compose.yml", "docker-compose.external-db.yml"];

/** Every "- <name>:/<path>" list entry (service volume mounts), from one compose file. */
function composeMounts(src: string): Array<{ source: string; target: string }> {
  return linesOf(src)
    .filter((line) => line.startsWith("- ") && line.includes(":/"))
    .map((line) => {
      const [source, target] = line.slice(2).split(":");
      return { source, target };
    });
}

/** The top-level `volumes:` block's declared names, from one compose file. */
function declaredVolumes(src: string): string[] {
  const raw = src.split("\n").map((line) => line.trimEnd());
  const start = raw.indexOf("volumes:");
  if (start < 0) return [];
  const names: string[] = [];
  for (const line of raw.slice(start + 1)) {
    if (line !== "" && !line.startsWith("  ")) break;
    if (line.startsWith("  ") && line.endsWith(":")) names.push(line.trim().slice(0, -1));
  }
  return names;
}

describe("STORAGE_HR_DIR on every deployment surface", () => {
  it("both compose files forward STORAGE_HR_DIR defaulting to /app/hr-private and mount a named volume exactly there", () => {
    for (const file of COMPOSE_FILES) {
      const src = read(file);
      expect(hasLine(src, "STORAGE_HR_DIR: ${STORAGE_HR_DIR:-/app/hr-private}"), file).toBe(true);
      const hrMount = composeMounts(src).find((mount) => mount.target === "/app/hr-private");
      expect(hrMount, file).toBeDefined();
      expect(hrMount!.source, file).toBe("api-hr-private");
      expect(declaredVolumes(src), file).toContain("api-hr-private");
      expect(src, file).toContain("# HR documents: encrypted, never under /uploads; back this volume up with the database");
    }
  });

  it("the compose HR volume is not under /app/uploads", () => {
    for (const file of COMPOSE_FILES) {
      const src = read(file);
      const uploads = composeMounts(src).find((mount) => mount.target === "/app/uploads");
      expect(uploads, file).toBeDefined();
      const hr = composeMounts(src).find((mount) => mount.source === "api-hr-private")!;
      expect(hr.target.startsWith("/app/uploads/"), file).toBe(false);
      expect(hr.target, file).not.toBe("/app/uploads");
      // Two volumes, not one: a folder of api-uploads would be reachable by a future /uploads mount.
      expect(hr.source, file).not.toBe(uploads!.source);
      // The env default and the mount must agree, or the default writes into the ephemeral layer.
      expect(src, file).toContain(`\${STORAGE_HR_DIR:-${hr.target}}`);
    }
  });

  it("Helm: configmap carries STORAGE_HR_DIR, a second PVC exists, and the deployment mounts it at storage.hrDir", () => {
    const values = read("deploy/helm/timesphere/values.yaml");
    const valueLines = values.split("\n").map((line) => line.trimEnd());
    const storageAt = valueLines.indexOf("storage:");
    expect(storageAt).toBeGreaterThan(-1);
    const storageBlock = valueLines.slice(storageAt + 1, valueLines.findIndex((line, i) => i > storageAt && line !== "" && !line.startsWith(" ")));
    expect(storageBlock).toContain('  hrDir: "/app/hr-private"');
    expect(valueLines).toContain("  hrVolumeSize: 5Gi");

    // Same fallback as the deployment's mountPath below, so an emptied storage.hrDir can never point
    // the env var somewhere other than where the HR PVC is mounted.
    expect(hasLine(read("deploy/helm/timesphere/templates/configmap.yaml"), 'STORAGE_HR_DIR: {{ .hrDir | default "/app/hr-private" | quote }}')).toBe(true);

    const pvc = read("deploy/helm/timesphere/templates/api-pvc.yaml");
    expect(hasLine(pvc, 'name: {{ include "timesphere.fullname" . }}-api-hr-private')).toBe(true);
    expect(hasLine(pvc, "storage: {{ .Values.api.hrVolumeSize }}")).toBe(true);
    const hrClaim = linesOf(pvc.slice(pvc.indexOf("-api-hr-private")));
    expect(hrClaim.slice(0, hrClaim.indexOf("storage: {{ .Values.api.hrVolumeSize }}"))).toContain("- ReadWriteOnce");
    // Unconditional: HR documents must persist whatever else the chart turns off.
    const beforeClaim = pvc.slice(0, pvc.indexOf("-api-hr-private"));
    expect(beforeClaim).not.toContain("{{- if");
    expect(beforeClaim).not.toContain("{{ if");

    const deployment = linesOf(read("deploy/helm/timesphere/templates/api-deployment.yaml"));
    const mountAt = deployment.indexOf("- name: hr-private");
    expect(mountAt).toBeGreaterThan(-1);
    expect(deployment[mountAt + 1]).toBe('mountPath: {{ .Values.storage.hrDir | default "/app/hr-private" }}');
    const volumeAt = deployment.indexOf("- name: hr-private", mountAt + 1);
    expect(volumeAt).toBeGreaterThan(mountAt);
    expect(deployment[volumeAt + 1]).toBe("persistentVolumeClaim:");
    expect(deployment[volumeAt + 2]).toBe('claimName: {{ include "timesphere.fullname" . }}-api-hr-private');
  });

  it("the Dockerfile creates /app/hr-private owned by app with mode 700", () => {
    const dockerfile = read("apps/api/Dockerfile");
    expect(dockerfile).toContain("mkdir -p /app/uploads/avatars /app/hr-private");
    expect(dockerfile).toContain("chown -R app:app /app/uploads /app/hr-private");
    expect(dockerfile).toContain("chmod 700 /app/hr-private");
    // Created before the image drops to the unprivileged user, or the chown cannot run.
    expect(dockerfile.indexOf("chmod 700 /app/hr-private")).toBeLessThan(dockerfile.lastIndexOf("USER app"));
  });

  it("every env template documents STORAGE_HR_DIR", () => {
    for (const file of [".env.example", "apps/api/.env.production.example", "apps/api/.env.uat.example"]) {
      const src = read(file);
      expect(hasLine(src, 'STORAGE_HR_DIR=""'), file).toBe(true);
      expect(src, file).toContain("hr-private");
      expect(src, file).toContain("must NOT be inside STORAGE_ROOT");
    }
  });

  it(".gitignore and .dockerignore exclude hr-private", () => {
    const gitignore = read(".gitignore");
    expect(hasLine(gitignore, "hr-private/")).toBe(true);
    expect(hasLine(gitignore, "apps/api/hr-private/")).toBe(true);
    expect(hasLine(read(".dockerignore"), "apps/api/hr-private")).toBe(true);
  });

  it("env.ts declares STORAGE_HR_DIR as an absolute directory", () => {
    expect(hasLine(read("apps/api/src/config/env.ts"), 'STORAGE_HR_DIR: absoluteDirectory("STORAGE_HR_DIR"),')).toBe(true);
  });

  it("DEPLOYMENT.md documents the variable and the HR tree backup rule", () => {
    const doc = read("docs/DEPLOYMENT.md");
    expect(doc).toContain("| `STORAGE_HR_DIR` |");
    expect(doc).toContain("### HR documents tree");
    expect(doc).toContain("HR_DATA_KEYS");
    expect(doc).toContain("Back up the volume WITH the database");
  });
});
