/**
 * Private chat: one file imports the library, at one exact version, and uses only the calls that were looked at
 * (docs/superpowers/plans/2026-12-29-buddy-chat-private.md, section 3). A new call here needs a look at what it does, and a line in the plan.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const WEB = path.resolve(import.meta.dirname, "../..");
const ROOT = path.resolve(WEB, "../..");
const FOLDER = path.join(WEB, "src/lib/buddy/private");
const OLM = path.join(FOLDER, "olm.ts");
const PACKAGE = "@matrix-org/matrix-sdk-crypto-wasm";

const CALLS = [
  "Device.encryptToDeviceEvent",
  "Device.verify",
  "OlmMachine.bootstrapCrossSigning",
  "OlmMachine.close",
  "OlmMachine.getDevice",
  "OlmMachine.getIdentity",
  "OlmMachine.getMissingSessions",
  "OlmMachine.getUserDevices",
  "OlmMachine.identityKeys",
  "OlmMachine.initFromStore",
  "OlmMachine.markRequestAsSent",
  "OlmMachine.outgoingRequests",
  "OlmMachine.queryKeysForUsers",
  "OlmMachine.receiveSyncChanges",
  "OlmMachine.roomKeyForwardingEnabled",
  "OlmMachine.roomKeyRequestsEnabled",
  "OlmMachine.updateTrackedUsers",
  "OtherUserIdentity.pinCurrentMasterKey",
  // Of the person's own identity only. The same call on somebody else's identity is not on this list.
  "OwnUserIdentity.verify",
  "StoreHandle.openWithKey"
];
/** Values, and reading what a call gave back. */
const READS = [
  "CollectStrategy.identityBasedStrategy",
  "CrossSigningBootstrapRequests.uploadKeysRequest",
  "CrossSigningBootstrapRequests.uploadSignaturesRequest",
  "CrossSigningBootstrapRequests.uploadSigningKeysRequest",
  "Curve25519PublicKey.toBase64",
  "DecryptedToDeviceEvent.encryptionInfo",
  "DecryptedToDeviceEvent.rawEvent",
  "Device.curve25519Key",
  "Device.deviceId",
  "Device.ed25519Key",
  "Device.isCrossSignedByOwner",
  "DeviceId.toString",
  "Ed25519PublicKey.toBase64",
  "IdentityKeys.curve25519",
  "IdentityKeys.ed25519",
  "OtherUserIdentity.hasVerificationViolation",
  "OtherUserIdentity.identityNeedsUserApproval",
  "OtherUserIdentity.masterKey",
  "OwnUserIdentity.hasVerificationViolation",
  "OwnUserIdentity.masterKey",
  "OwnUserIdentity.selfSigningKey",
  "OwnUserIdentity.userSigningKey",
  "ProcessedToDeviceEventType.Decrypted",
  "RequestType.KeysClaim",
  "RequestType.KeysQuery",
  "RequestType.KeysUpload",
  "SignatureUploadRequest.body",
  "ToDeviceEncryptionInfo.sender",
  "ToDeviceEncryptionInfo.senderCurve25519Key",
  "ToDeviceEncryptionInfo.senderDevice",
  "TrustRequirement.CrossSigned",
  "UploadSigningKeysRequest.body",
  "UserDevices.devices",
  "UserId.toString",
  ...["DecryptedToDeviceEvent", "InvalidToDeviceEvent", "PlainTextToDeviceEvent", "UTDToDeviceEvent"].map((event) => `${event}.type`)
];

/** Every member of a class or enum of the library that olm.ts touches, as TypeScript sees it: another name or a detour doesn't hide it. */
function membersUsed(file: string) {
  const { config } = ts.readConfigFile(path.join(WEB, "tsconfig.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, WEB);
  const program = ts.createProgram([file], options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file)!;
  const used = new Set<string>();
  const loose: string[] = [];
  const ofLibrary = (symbol: ts.Symbol | undefined) => {
    for (const declaration of symbol?.declarations ?? []) {
      const { parent } = declaration;
      if (declaration.getSourceFile().fileName.includes("matrix-sdk-crypto-wasm") && (ts.isClassDeclaration(parent) || ts.isEnumDeclaration(parent))) used.add(`${parent.name!.text}.${symbol!.name}`);
    }
  };
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) loose.push(node.parent.getText());
    if (ts.isPropertyAccessExpression(node)) ofLibrary(checker.getSymbolAtLocation(node.name));
    // machine["name"] and enum[value]: only reading the name of a request type is allowed.
    if (ts.isElementAccessExpression(node)) {
      ofLibrary(checker.getSymbolAtLocation(node.argumentExpression));
      const type = checker.typeToString(checker.getTypeAtLocation(node.expression));
      if (/Machine|Identity|Device\b|StoreHandle/.test(type)) loose.push(node.getText());
    }
    // const { member } = something of the library
    if (ts.isObjectBindingPattern(node)) {
      const type = checker.getTypeAtLocation(node);
      const from = node.parent.initializer ? checker.getTypeAtLocation(node.parent.initializer as ts.Expression) : type;
      for (const element of node.elements) ofLibrary(from.getProperty((element.propertyName ?? element.name).getText()));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { used: [...used].sort((a, b) => a.localeCompare(b)), loose, text: source.text };
}

describe("the library of Private chat", () => {
  let seen: ReturnType<typeof membersUsed>;
  beforeAll(() => {
    seen = membersUsed(OLM);
  }, 60_000);

  it("only olm.ts imports it, and only when it is asked for", () => {
    const files = readdirSync(path.join(WEB, "src"), { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name));
    const users = files.filter((name) => readFileSync(path.join(WEB, "src", name), "utf8").replaceAll(/\/\*[\s\S]*?\*\//g, "").includes("matrix-org"));
    expect(users.map((name) => name.replaceAll("\\", "/"))).toEqual(["lib/buddy/private/olm.ts"]);
    const imports = [...seen.text.matchAll(/^.*from "@matrix-org.*$/gm)].map(([line]) => line);
    expect(imports).toHaveLength(1);
    expect(imports[0]).toMatch(/^import type /);
  });

  it("at one exact version, in the manifest and in the lock file", () => {
    const read = (file: string) => JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));
    expect(read("apps/web/package.json").dependencies[PACKAGE]).toBe("19.3.1");
    const locked = read("package-lock.json").packages;
    expect(locked[`node_modules/${PACKAGE}`]).toMatchObject({ version: "19.3.1", integrity: "sha512-642AbUqe8QNccsorXyrylCKIRKQaN70KTEO8Gtgs787Y4ESu40bYNwld6JwTy/yHXEO/b1ErFbziz7naoJ5d3g==" });
    expect(locked["apps/web"].dependencies[PACKAGE]).toBe("19.3.1");
  });

  it("uses the allowed calls and no other", () => {
    expect(seen.used).toEqual([...CALLS, ...READS].sort((a, b) => a.localeCompare(b)));
  });

  it("hides nothing from this test: no `any`, no member by a calculated name", () => {
    expect(seen.loose).toEqual([]);
  });

  it("is told what it may: signed devices only, both ways, no key requests, no log", () => {
    expect(seen.text).toContain("machine.roomKeyRequestsEnabled = false;");
    expect(seen.text).toContain("machine.roomKeyForwardingEnabled = false;");
    expect(seen.text).toContain("CollectStrategy.identityBasedStrategy()");
    expect(seen.text).toContain("new DecryptionSettings(TrustRequirement.CrossSigned)");
    expect(seen.text.match(/getUserDevices\(.*, 0\)/g)).toHaveLength(1);
    expect(seen.text.match(/\bgetUserDevices\(/g)).toHaveLength(1);
    expect(seen.text).toMatch(/openWithKey\(.*, quiet\)/);
    expect(seen.text).toMatch(/initFromStore\(.*, quiet\)/);
  });
});

describe("what the pages may load", () => {
  it("the policy of the page is the one Private chat was built for", () => {
    const template = readFileSync(path.join(WEB, "nginx.conf.template"), "utf8");
    const policies = [...template.matchAll(/add_header Content-Security-Policy "([^"]*)"/g)].map(([, policy]) => policy);
    expect(policies).toContain(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${CSP_IMG_SRC}; font-src 'self' data:; connect-src 'self' ${CSP_CONNECT_SRC}; worker-src 'self' blob:; media-src 'self' blob: ${CSP_CONNECT_SRC}; frame-src 'self' blob: https://www.youtube-nocookie.com ${LEARNING_SCORM_ORIGIN}; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    );
  });
});
