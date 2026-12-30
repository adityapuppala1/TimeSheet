/** The address SCORM packages run on (LEARNING_SCORM_ORIGIN) must reach the api, the web container's policy and, with Helm, the cluster's entrance. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "../../../..", path), "utf8");

describe("the address of course packages", () => {
  it("reaches both containers in every way to install", () => {
    for (const file of ["docker-compose.yml", "docker-compose.external-db.yml"]) expect(read(file).match(/LEARNING_SCORM_ORIGIN: \$\{LEARNING_SCORM_ORIGIN:-\}/g)).toHaveLength(2);
    for (const file of ["configmap.yaml", "web-deployment.yaml"]) expect(read(`deploy/helm/timesphere/templates/${file}`)).toMatch(/LEARNING_SCORM_ORIGIN[\s\S]{0,40}\.Values\.env\.learningScormOrigin/);
  });

  it("has a way into the cluster of its own, to the api, and only when it is set", () => {
    const ingress = read("deploy/helm/timesphere/templates/ingress.yaml");
    const own = ingress.slice(ingress.indexOf("{{- with .Values.env.learningScormOrigin }}"));
    expect(own.length).toBeLessThan(ingress.length);
    expect(own).toContain('name: {{ include "timesphere.fullname" $ }}-packages');
    expect(own).toContain("host: {{ $host | quote }}");
    expect(own).toContain('name: {{ include "timesphere.fullname" $ }}-api');
    expect(own).not.toContain('$ }}-web');
    expect(read("deploy/helm/timesphere/values.yaml")).toContain("packagesSecretName:");
  });
});
