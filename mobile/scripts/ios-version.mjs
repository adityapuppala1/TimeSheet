#!/usr/bin/env node
/** Writes the product's version (VERSION at the top of the repository) into the Xcode project. Run it before each iPhone build. Android reads the file itself. */
import fs from "node:fs";
import path from "node:path";

const version = fs.readFileSync(path.resolve(import.meta.dirname, "../../VERSION"), "utf8").trim();
const [major, minor, patch] = version.split(".").map(Number);
const build = major * 10000 + minor * 100 + patch;
if (!Number.isInteger(build)) throw new Error(`VERSION is not like 9.0.1: ${version}`);
const project = path.resolve(import.meta.dirname, "../ios/App/App.xcodeproj/project.pbxproj");
const text = fs.readFileSync(project, "utf8");
fs.writeFileSync(project, text.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`).replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${build};`));
console.log(`[ios] version ${version}, build ${build}`);
