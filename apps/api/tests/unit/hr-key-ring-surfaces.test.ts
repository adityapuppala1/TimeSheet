/**
 * HRMS phase 1b, Task 2: HR_DATA_KEYS must reach every place a deployment is configured. A variable
 * that compose does not forward does not exist inside the container, so these read the sources.
 * No real key appears here or in the files under test: only placeholders and CI-only patterns.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8");

describe("HR_DATA_KEYS on every deployment surface", () => {
  it("compose forwards HR_DATA_KEYS and HR_DATA_KEY_ACTIVE as optional (':-', never ':?') in both files", () => {
    for (const file of ["docker-compose.yml", "docker-compose.external-db.yml"]) {
      const src = read(file);
      expect(src, file).toMatch(/HR_DATA_KEYS: \$\{HR_DATA_KEYS:-\}/);
      expect(src, file).toMatch(/HR_DATA_KEY_ACTIVE: \$\{HR_DATA_KEY_ACTIVE:-\}/);
      expect(src, file).not.toMatch(/HR_DATA_KEYS(_ACTIVE)?:\?/);
    }
  });

  it("every env template documents HR_DATA_KEYS", () => {
    for (const file of [".env.example", "apps/api/.env.production.example", "apps/api/.env.uat.example"]) {
      const src = read(file);
      expect(src, file).toMatch(/^HR_DATA_KEYS=""$/m);
      expect(src, file).toContain("# HR_DATA_KEY_ACTIVE=");
      expect(src, file).toContain("openssl rand -hex 32");
    }
  });

  it("the Helm secrets example carries HR_DATA_KEYS and the configmap does not", () => {
    expect(read("deploy/helm/timesphere/secrets.example.yaml")).toMatch(/^\s+HR_DATA_KEYS: "v1:CHANGE_ME/m);
    expect(read("deploy/helm/timesphere/templates/configmap.yaml")).not.toContain("HR_DATA_KEYS");
  });

  it("install.sh and install.ps1 generate a v1 ring on a fresh install, and neither lists it as required", () => {
    const sh = read("install.sh");
    const ps = read("install.ps1");
    expect(sh).toMatch(/^HR_DATA_KEYS=v1:\$\(rand_hex32\)$/m);
    expect(ps).toMatch(/^HR_DATA_KEYS=v1:\$\(New-RandomHex32\)$/m);
    expect(sh.match(/^REQUIRED_KEYS=.*$/m)![0]).not.toContain("HR_DATA_KEYS");
    expect(ps.match(/^\$RequiredKeys = .*$/m)![0]).not.toContain("HR_DATA_KEYS");
  });

  it("install.sh writes .env owner-only (umask 077 subshell, then chmod 600) and its urandom fallback needs no xxd", () => {
    const sh = read("install.sh");
    expect(sh).toMatch(/^\s*\(umask 077; cat > "\$ENV_FILE"\) <<EOF$/m);
    expect(sh).not.toMatch(/^\s*cat > "\$ENV_FILE" <<EOF$/m);
    expect(sh).toMatch(/^\s*chmod 600 "\$ENV_FILE"$/m);
    expect(sh).not.toContain("xxd");
    expect(sh).toMatch(/rand_hex32\(\) \{ head -c 32 \/dev\/urandom \| od -An -tx1 \| tr -d ' \\n'; \}/);
  });

  it("install.ps1 restricts the new .env to the current user, and only warns if it cannot", () => {
    const ps = read("install.ps1");
    expect(ps).toMatch(/^function Protect-EnvFile\(/m);
    expect(ps).toMatch(/WriteAllText\(\$EnvFile[^\n]*\)\r?\n\s*Protect-EnvFile \$EnvFile/);
    expect(ps).toContain("/inheritance:r");
    expect(ps).toMatch(/WindowsIdentity\]::GetCurrent\(\)\.User\.Value/);
    expect(ps).toMatch(/chmod 600/);
    expect(ps).toMatch(/Write-Warn/);
  });

  it("CI e2e envs and ci-docker set a ring that differs from their ENCRYPTION_KEY", () => {
    const ci = read(".github/workflows/ci.yml");
    const rings = [...ci.matchAll(/HR_DATA_KEYS: "(v1:[0-9a-f]{64})"/g)].map((m) => m[1]);
    expect(rings.length).toBe(2);
    const docker = read("scripts/ci-docker.mjs").match(/HR_DATA_KEYS: "(v1:[0-9a-f]{64})"/);
    expect(docker).not.toBeNull();
    for (const ring of [...rings, docker![1]]) {
      expect(ring.slice(3)).not.toBe("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    }
  });
});
