#!/usr/bin/env node
/**
 * Writes the product's version (VERSION at the top of the repository) into the Xcode project. Run it before each iPhone build. Android reads the file itself.
 * For a second upload of the same version: npm run ios:version -- 1, or MOBILE_BUILD_NUMBER=1.
 */
import fs from "node:fs";
import path from "node:path";
import { storeNumber, version } from "./version.mjs";

const build = storeNumber(Number(process.argv[2] ?? (process.env.MOBILE_BUILD_NUMBER || 0)));
const project = path.resolve(import.meta.dirname, "../ios/App/App.xcodeproj/project.pbxproj");
const text = fs.readFileSync(project, "utf8");
fs.writeFileSync(project, text.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`).replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${build};`));
console.log(`[ios] version ${version}, build ${build}`);
