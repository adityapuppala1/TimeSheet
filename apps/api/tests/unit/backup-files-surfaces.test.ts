/**
 * Storage phase A's two settings must reach every place a deployment is configured: a variable set
 * only in a host .env does not exist inside a container. And the restore-by-hand procedure must be
 * written down, because an archive nobody knows how to unpack is not a backup. These read the sources,
 * like hr-storage-surfaces.test.ts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8");
const lines = (src: string) => src.split("\n").map((line) => line.trim());

describe("BACKUP_INCLUDE_FILES and BACKUP_FILES_MAX_MB on every deployment surface", () => {
  it("both compose files forward them with the env.ts defaults", () => {
    for (const file of ["docker-compose.yml", "docker-compose.external-db.yml"]) {
      const src = lines(read(file));
      expect(src, file).toContain("BACKUP_INCLUDE_FILES: ${BACKUP_INCLUDE_FILES:-true}");
      expect(src, file).toContain("BACKUP_FILES_MAX_MB: ${BACKUP_FILES_MAX_MB:-5120}");
    }
  });

  it("Helm carries both from values.yaml into the configmap", () => {
    const configmap = lines(read("deploy/helm/timesphere/templates/configmap.yaml"));
    expect(configmap).toContain("BACKUP_INCLUDE_FILES: {{ .Values.env.backupIncludeFiles | toString | quote }}");
    expect(configmap).toContain("BACKUP_FILES_MAX_MB: {{ .Values.env.backupFilesMaxMb | toString | quote }}");
    const values = lines(read("deploy/helm/timesphere/values.yaml"));
    expect(values).toContain('backupIncludeFiles: "true"');
    expect(values).toContain('backupFilesMaxMb: "5120"');
  });

  it("env.ts and .env.example declare them", () => {
    const envTs = read("apps/api/src/config/env.ts");
    expect(envTs).toContain("BACKUP_INCLUDE_FILES: z.preprocess(");
    expect(envTs).toContain("BACKUP_FILES_MAX_MB: z.preprocess(");
    const example = lines(read(".env.example"));
    expect(example).toContain('BACKUP_INCLUDE_FILES="true"');
    expect(example).toContain('BACKUP_FILES_MAX_MB="5120"');
  });

  it("DEPLOYMENT.md documents both variables and how to restore by hand", () => {
    const doc = read("docs/DEPLOYMENT.md");
    expect(doc).toContain("| `BACKUP_INCLUDE_FILES` |");
    expect(doc).toContain("| `BACKUP_FILES_MAX_MB` |");
    expect(doc).toContain("### Restoring a managed backup by hand");
    expect(doc).toContain(".files.tar.gz");
    expect(doc).toContain("HR_DATA_KEYS");
  });
});
