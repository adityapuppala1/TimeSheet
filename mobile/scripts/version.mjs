/** The one version of the product (VERSION at the top of the repository), and the number the stores want. android/app/build.gradle has the same rule. */
import fs from "node:fs";
import path from "node:path";

export const version = fs.readFileSync(path.resolve(import.meta.dirname, "../../VERSION"), "utf8").trim();

/** 9.0.1 becomes 9000100. The last two digits are for a second upload of the same version. */
export function storeNumber(build = 0) {
  const parts = version.split(".").map(Number);
  const [major, minor, patch] = parts;
  if (parts.length !== 3 || !parts.every(Number.isInteger)) throw new Error(`VERSION is not like 9.0.1: ${version}`);
  if ([minor, patch, build].some((one) => !Number.isInteger(one) || one < 0 || one > 99) || major < 0 || major > 2098) {
    throw new Error(`Too large for a store's number: ${version}, build ${build}`);
  }
  return (major * 10000 + minor * 100 + patch) * 100 + build;
}
