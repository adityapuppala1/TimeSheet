#!/usr/bin/env node
/**
 * What must be right before an app goes to a store: npm run check:store. No network, no changes. It reads the source, the merged manifest of the last release build
 * and the release and tester APKs, if there are any. What it looks for, in words: README.md, "Check before an upload".
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { storeNumber, version } from "./version.mjs";

const root = path.resolve(import.meta.dirname, "..");
const LOWEST_TARGET = 36;
/** Open to other apps on purpose: the icon's screen, and AndroidX's receiver, which asks for a permission only the phone's own tools have. */
const MAY_BE_EXPORTED = { "app.timesphere.mobile.MainActivity": null, "androidx.profileinstaller.ProfileInstallReceiver": "android.permission.DUMP" };
const COMPONENTS = ["activity", "activity-alias", "service", "receiver", "provider"];

/** developer.apple.com, NSPrivacyAccessedAPIType: the functions, and the reasons an app may give for each kind. */
const APPLE_WANTS_A_REASON = {
  FileTimestamp: [/\b(creationDate|modificationDate|fileModificationDate|contentModificationDate(Key)?|creationDateKey)\b|\b(f?getattrlist(at|bulk)?|[fl]?stat|fstatat)\(/, ["DDA9.1", "C617.1", "3B52.1"]],
  SystemBootTime: [/\bsystemUptime\b|\bmach_absolute_time\b/, ["35F9.1", "8FFB.1", "3D61.1"]],
  DiskSpace: [/\bvolume(AvailableCapacity|TotalCapacity)\w*|\bsystem(Free)?Size\b|\bf?statv?fs\(/, ["85F4.1", "E174.1", "7D9E.1", "B728.1"]],
  ActiveKeyboards: [/\bactiveInputModes\b/, ["3EC4.1", "54BD.1"]],
  UserDefaults: [/\bUserDefaults\b/, ["CA92.1", "1C8F.1", "AC6B.1"]]
};

const SECRETS = [
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[\w-]{35}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36}/,
  /\bgithub_pat_\w{40}/,
  /\bxox[abeprs]-[\w-]{10}/,
  /\b[sr]k_live_\w{16}/,
  /\bsk-(?:ant|proj)-[\w-]{20}/,
  /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10}/
];
/** In source only: a built app is full of such words. */
const PASSWORD = /(?:password|passwd|secret|api_?key|access_?token)["']?\s*[:=(]?\s*["'][^"'\s]{8,}["']/i;
const SIGNING_FILE = /\.(jks|keystore|p12|pfx|p8|pem|mobileprovision)$|^\.env|^(keystore|key|signing)\.properties$/i;
const NOT_TEXT = /\.(png|webp|woff2|jar|ico|jpg)$/i;
const NOT_OURS = new Set(["node_modules", "build", ".gradle", ".git", "DerivedData", "capacitor-cordova-android-plugins"]);

const problems = [];
const left = [];
const problem = (where, what) => problems.push(`${where}: ${what}`);
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const lineOf = (text, at) => text.slice(0, at).split("\n").length;
/** Keeps the line numbers. "://" is no comment. */
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (all) => all.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/.*$/gm, "$1");
const withoutXmlComments = (text) => text.replace(/<!--[\s\S]*?-->/g, "");

function* filesIn(folder) {
  for (const one of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
    const name = path.posix.join(folder, one.name);
    if (one.isDirectory()) {
      if (!NOT_OURS.has(one.name)) yield* filesIn(name);
    } else yield name;
  }
}
const files = [...filesIn(".")];

/* ---------- One manifest, whether text or out of an APK: [{tag, attributes}] ---------- */

function fromText(xml) {
  return [...withoutXmlComments(xml).matchAll(/<([a-z][\w-]*)\b([^>]*)>/g)].map(([, tag, rest]) => ({
    tag,
    is: Object.fromEntries([...rest.matchAll(/(?:android:)?([\w]+)\s*=\s*"([^"]*)"/g)].map(([, name, value]) => [name, value]))
  }));
}

function fromTree(tree) {
  return tree.split(/^\s*E: /m).slice(1).map((part) => ({
    tag: part.match(/^[\w-]+/)[0],
    is: Object.fromEntries([...part.matchAll(/^\s*A: (?:\S+:)?(\w+)(?:\(0x[0-9a-f]+\))?=(?:"([^"]*)"|(\S+))/gm)].map(([, name, text, value]) => [name, text ?? value]))
  }));
}

function checkManifest(where, elements, built) {
  const application = elements.find((one) => one.tag === "application")?.is ?? {};
  if (application.debuggable && application.debuggable !== "false") problem(where, "can be debugged");
  if (application.testOnly && application.testOnly !== "false") problem(where, "is only for tests, a store refuses it");
  if (application.usesCleartextTraffic && application.usesCleartextTraffic !== "false") problem(where, "allows unencrypted connections");
  if (!application.networkSecurityConfig) problem(where, "has no networkSecurityConfig");
  if (application.allowBackup !== "false") problem(where, "allows backups (allowBackup)");
  if (!application.dataExtractionRules) problem(where, "has no dataExtractionRules, so Android 12 and newer may copy its data to another phone");
  for (const { is } of elements.filter((one) => one.tag === "uses-permission" && /\.(SCHEDULE|USE)_EXACT_ALARM$/.test(one.is.name))) problem(where, `${is.name}: Google allows it only for clocks and calendars`);
  for (const { tag, is } of elements.filter((one) => COMPONENTS.includes(one.tag))) {
    if (is.exported !== "true") continue;
    const name = is.name.startsWith(".") ? `app.timesphere.mobile${is.name}` : is.name;
    if (!(name in MAY_BE_EXPORTED)) problem(where, `${tag} ${name} is open to other apps`);
    else if (MAY_BE_EXPORTED[name] && is.permission !== MAY_BE_EXPORTED[name]) problem(where, `${tag} ${name} is open without the permission ${MAY_BE_EXPORTED[name]}`);
  }
  if (!built) return;
  const target = Number(elements.find((one) => one.tag === "uses-sdk")?.is.targetSdkVersion);
  if (!(target >= LOWEST_TARGET)) problem(where, `target SDK is ${target}, not ${LOWEST_TARGET} or more`);
  const { versionCode, versionName } = elements.find((one) => one.tag === "manifest")?.is ?? {};
  checkVersion(where, versionName, Number(versionCode), "build it again");
}

function checkVersion(where, name, code, advice) {
  if (name !== version) problem(where, `version is ${name}, VERSION says ${version}: ${advice}`);
  else if (!(code >= storeNumber(0) && code <= storeNumber(99))) problem(where, `store number is ${code}, not ${storeNumber(0)} to ${storeNumber(99)}: ${advice}`);
}

function checkNetwork(where, elements) {
  if (!elements.some((one) => one.tag === "base-config" && one.is.cleartextTrafficPermitted === "false")) problem(where, "does not forbid unencrypted connections");
  if (elements.some((one) => one.is.cleartextTrafficPermitted === "true")) problem(where, "allows unencrypted connections");
  if (elements.some((one) => one.tag === "debug-overrides" || (one.tag === "certificates" && one.is.src !== "system"))) problem(where, "takes certificates other than the phone's own");
}

/* ---------- Android, the source ---------- */

const release = files.filter((file) => /^android\/app\/src\/(?!debug\/|test\/|androidTest\/)/.test(file));
for (const file of release) {
  if (file.endsWith("/AndroidManifest.xml")) checkManifest(file, fromText(read(file)), false);
  if (file.endsWith("/network_security_config.xml")) checkNetwork(file, fromText(read(file)));
  if (file.endsWith(".java")) {
    const bad = /\.proceed\s*\(|\bX509TrustManager\b|\bsetHostnameVerifier\b|\baddJavascriptInterface\b|\bFLAG_MUTABLE\b/.exec(withoutComments(read(file)));
    if (bad) problem(file, `${bad[0]} does not belong in a release`);
  }
}
const gradle = withoutComments(read("android/app/build.gradle"));
if (/\bdebuggable\s*=?\s*\(?\s*true/.test(gradle)) problem("android/app/build.gradle", "debuggable true");
const target = Number(/targetSdkVersion\s*=\s*(\d+)/.exec(read("android/variables.gradle"))?.[1]);
if (!(target >= LOWEST_TARGET)) problem("android/variables.gradle", `target SDK is ${target}, not ${LOWEST_TARGET} or more`);

/* ---------- Android, what was built ---------- */

const merged = "android/app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml";
if (fs.existsSync(path.join(root, merged))) checkManifest(merged, fromText(read(merged)), true);
else left.push("the merged manifest: no release build here");

function aapt2() {
  const tools = path.join(process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? "", "build-tools");
  if (!path.isAbsolute(tools) || !fs.existsSync(tools)) return null;
  const newest = fs.readdirSync(tools).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
  const tool = path.join(tools, newest ?? "", process.platform === "win32" ? "aapt2.exe" : "aapt2");
  return fs.existsSync(tool) ? tool : null;
}

/** The parts of a zip, unpacked. */
function* unzip(file) {
  const zip = fs.readFileSync(file);
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error(`${file} is not an APK`);
  let at = zip.readUInt32LE(end + 16);
  for (let count = zip.readUInt16LE(end + 10); count > 0; count--) {
    const packed = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + packed);
    yield { name: zip.toString("utf8", at + 46, at + 46 + nameLength), data: zip.readUInt16LE(at + 10) === 0 ? data : zlib.inflateRawSync(data) };
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
}

const tool = aapt2();
let apks = 0;
for (const kind of ["release", "forTesters"]) {
  const folder = `android/app/build/outputs/apk/${kind}`;
  if (!fs.existsSync(path.join(root, folder))) continue;
  for (const name of fs.readdirSync(path.join(root, folder)).filter((one) => one.endsWith(".apk"))) {
    apks++;
    const where = `${folder}/${name}`;
    const file = path.join(root, where);
    for (const part of unzip(file)) {
      if (SIGNING_FILE.test(path.posix.basename(part.name))) problem(where, `has ${part.name} in it`);
      if (NOT_TEXT.test(part.name)) continue;
      const text = part.data.toString("latin1");
      for (const secret of SECRETS) if (secret.test(text)) problem(where, `${part.name} has something like a key in it (${secret.source.slice(0, 24)})`);
    }
    if (!tool) {
      left.push(`the manifest in ${where}: set ANDROID_HOME`);
      continue;
    }
    const dump = (...what) => execFileSync(tool, ["dump", ...what, file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    checkManifest(where, fromTree(dump("xmltree", "--file", "AndroidManifest.xml")), true);
    // The build gives files in res/ short names.
    const config = /xml\/network_security_config\s[^\n]*\n\s*\(\) \(file\) (\S+)/.exec(dump("resources"))?.[1];
    if (config) checkNetwork(where, fromTree(dump("xmltree", "--file", config)));
    else problem(where, "its network_security_config was not found");
  }
}
if (apks === 0) left.push("the APK: none is built");

/* ---------- iPhone ---------- */

const project = "ios/App/App.xcodeproj/project.pbxproj";
const xcode = read(project);
const names = [...xcode.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((one) => one[1]);
const numbers = [...xcode.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)].map((one) => Number(one[1]));
if (names.length === 0 || names.length !== numbers.length) problem(project, "has no version");
names.forEach((name, i) => checkVersion(project, name, numbers[i], "npm run ios:version"));
if (/NSAllows(ArbitraryLoads\w*|LocalNetworking)|NSExceptionAllowsInsecureHTTPLoads/.test(withoutXmlComments(read("ios/App/App/Info.plist")))) problem("ios/App/App/Info.plist", "allows unencrypted connections");

const privacyFile = "ios/App/App/PrivacyInfo.xcprivacy";
const privacy = withoutXmlComments(read(privacyFile));
const reasons = Object.fromEntries(
  [...privacy.matchAll(/<string>NSPrivacyAccessedAPICategory(\w+)<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/g)].map(([, kind, list]) => [kind, [...list.matchAll(/<string>([^<]+)</g)].map((one) => one[1])])
);
for (const [kind, [used, allowed]] of Object.entries(APPLE_WANTS_A_REASON)) {
  for (const file of files.filter((one) => one.endsWith(".swift") && !one.includes("/Tests/"))) {
    const text = withoutComments(read(file));
    const found = used.exec(text);
    if (found && !reasons[kind]?.length) problem(`${file}:${lineOf(text, found.index)}`, `${found[0]} needs NSPrivacyAccessedAPICategory${kind} in ${privacyFile}`);
  }
  for (const reason of reasons[kind] ?? []) if (!allowed.includes(reason)) problem(privacyFile, `${reason} is no reason an app can give for ${kind}`);
}
if (!/<key>NSPrivacyTracking<\/key>\s*<false\/>/.test(privacy)) problem(privacyFile, "does not say that nobody is tracked");
const collected = new Set([...privacy.matchAll(/<string>NSPrivacyCollectedDataType(?!Purpose)(\w+)</g)].map((one) => one[1]));
const row = /^\|[^|]*\|[^|]*\|((?:\s*`\w+`,?)+)\s*\|\s*$/gm;
const listed = new Set([...read("store/listing.md").matchAll(row)].flatMap((one) => [...one[1].matchAll(/\w+/g)].map((name) => name[0])));
if (collected.size === 0) problem(privacyFile, "names no collected data");
for (const one of collected) if (!listed.has(one)) problem("store/listing.md", `${one} is in ${privacyFile} but not in the table for Apple`);
for (const one of listed) if (!collected.has(one)) problem(privacyFile, `${one} is in the table for Apple in store/listing.md but not here`);

/* ---------- Secrets ---------- */

for (const file of files) {
  if (SIGNING_FILE.test(path.posix.basename(file))) problem(file, "a signing or secrets file does not belong here");
  if (NOT_TEXT.test(file)) continue;
  const text = read(file);
  for (const secret of [...SECRETS, PASSWORD]) {
    const found = secret.exec(text);
    // Never the text itself: it would end up in a log.
    if (found) problem(`${file}:${lineOf(text, found.index)}`, "looks like a password or a key");
  }
}

for (const one of left) console.log(`[store] not checked, ${one}`);
for (const one of problems) console.error(`[store] ${one}`);
console.log(problems.length === 0 ? `[store] nothing found, version ${version}, ${apks} APK(s)` : `[store] ${problems.length} to correct`);
process.exitCode = problems.length === 0 ? 0 : 1;
