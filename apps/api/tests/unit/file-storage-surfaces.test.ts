/**
 * Storage phase C's settings must reach every place a deployment is configured (a variable set only in a
 * host .env does not exist inside a container), with the credentials kept out of values.yaml and the
 * configmap. Reads the sources, like backup-files-surfaces.test.ts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8");
const lines = (src: string) => src.split("\n").map((line) => line.trim());

const ALL = [
  "STORAGE_DRIVER",
  "STORAGE_S3_BUCKET",
  "STORAGE_S3_REGION",
  "STORAGE_S3_ENDPOINT",
  "STORAGE_S3_FORCE_PATH_STYLE",
  "STORAGE_S3_ACCESS_KEY_ID",
  "STORAGE_S3_SECRET_ACCESS_KEY",
  "STORAGE_AZURE_CONTAINER",
  "STORAGE_AZURE_CONNECTION_STRING",
  "STORAGE_AZURE_ACCOUNT_NAME",
  "STORAGE_AZURE_ACCOUNT_KEY",
  "STORAGE_AZURE_ENDPOINT"
];
const SECRETS = ["STORAGE_S3_ACCESS_KEY_ID", "STORAGE_S3_SECRET_ACCESS_KEY", "STORAGE_AZURE_CONNECTION_STRING", "STORAGE_AZURE_ACCOUNT_KEY"];

describe("STORAGE_DRIVER and its settings on every deployment surface", () => {
  it("both compose files forward every variable, local by default", () => {
    for (const file of ["docker-compose.yml", "docker-compose.external-db.yml"]) {
      const src = lines(read(file));
      expect(src, file).toContain("STORAGE_DRIVER: ${STORAGE_DRIVER:-local}");
      for (const name of ALL.filter((n) => n !== "STORAGE_DRIVER" && n !== "STORAGE_S3_FORCE_PATH_STYLE")) expect(src, `${file} ${name}`).toContain(`${name}: \${${name}:-}`);
      expect(src, file).toContain("STORAGE_S3_FORCE_PATH_STYLE: ${STORAGE_S3_FORCE_PATH_STYLE:-false}");
    }
  });

  it("Helm: non-secrets in the configmap from values.yaml, credentials only in the Secret example", () => {
    const configmap = read("deploy/helm/timesphere/templates/configmap.yaml");
    expect(lines(configmap)).toContain('STORAGE_DRIVER: {{ .Values.env.storageDriver | default "local" | quote }}');
    for (const name of ALL.filter((n) => !SECRETS.includes(n))) expect(configmap, name).toContain(`${name}:`);
    for (const name of SECRETS) expect(configmap, name).not.toMatch(new RegExp(`^\\s*${name}:`, "m"));
    expect(lines(read("deploy/helm/timesphere/values.yaml"))).toContain('storageDriver: "local"');
    const secrets = read("deploy/helm/timesphere/secrets.example.yaml");
    for (const name of SECRETS) expect(secrets, name).toContain(`${name}: ""`);
  });

  it("env.ts and .env.example declare them, local by default", () => {
    const envTs = read("apps/api/src/config/env.ts");
    for (const name of ALL) expect(envTs, name).toContain(`${name}:`);
    const example = lines(read(".env.example"));
    expect(example).toContain('STORAGE_DRIVER="local"');
    for (const name of ALL.filter((n) => n !== "STORAGE_DRIVER" && n !== "STORAGE_S3_FORCE_PATH_STYLE")) expect(example, name).toContain(`${name}=""`);
  });

  it("DEPLOYMENT.md documents the variables, the migration and what stays local", () => {
    const doc = read("docs/DEPLOYMENT.md");
    expect(doc).toContain("### Storing files in S3 or Azure Blob");
    for (const name of ["STORAGE_DRIVER", "STORAGE_S3_BUCKET", "STORAGE_AZURE_CONTAINER", "STORAGE_AZURE_CONNECTION_STRING"]) expect(doc, name).toContain(`\`${name}\``);
    expect(doc).toContain("npm run storage:migrate -w apps/api -- --apply");
    expect(doc).toContain("FILE_STORAGE_UNAVAILABLE");
    expect(doc).toMatch(/Face images and uploads in\s+progress always stay on the host's disk/);
  });
});
