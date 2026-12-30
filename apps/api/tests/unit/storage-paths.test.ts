/**
 * Tests for the storage path layer.
 *
 * These cover exactly the two things that fail SILENTLY in production if they're wrong: the
 * containment check that decides whether a caller-supplied name may address a file (get it wrong
 * and `/uploads/../../../etc/passwd` is served, with no error anywhere), and the directory
 * validator the admin UI trusts to say "this path will work" (get it wrong and uploads start
 * failing at 3am with an EPERM nobody was watching for).
 *
 * The layout defaults are asserted too, because backward compatibility is the whole contract:
 * existing installs have files on disk and rows in the database pointing at today's paths.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The root is a CHILD of a per-run temp dir, so the HR tree's default (a sibling of the root,
// <dirname(root)>/hr-private) lands inside that temp dir too and is removed with it, instead of a
// shared, never-cleaned os.tmpdir()/hr-private.
const tempBase = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-storage-"));
const tempRoot = path.join(tempBase, "uploads");
// Set BEFORE the import: config/env.ts parses process.env at module load and storage-paths.ts
// resolves its four directories once, at load, from that.
process.env.UPLOAD_DIR = tempRoot;
process.env.STORAGE_HR_DIR = ""; // empty, not deleted: dotenv would refill a deleted var from a developer's .env
// An invented org id (control-plane UUID shape) for the HR tree cases below.
const ORG = "00000000-0000-4000-8000-000000000001";

const {
  avatarsDir,
  brandingDir,
  buddyFilesDir,
  describeStorageLayout,
  documentReadDirs,
  ensureStorageDirectories,
  documentsDir,
  faceDir,
  hrDirProblem,
  hrDocumentsDir,
  isInsideNonPublicSubtree,
  probeDirectory,
  resolveWithin,
  stagingDir,
  storageRoot,
  uploadsPathIsPrivate,
  validateDirectory
} = await import("../../src/config/storage-paths.js");

beforeAll(() => {
  fs.mkdirSync(tempRoot, { recursive: true });
});
afterAll(async () => {
  await fsp.rm(tempBase, { recursive: true, force: true });
});

describe("default layout (backward compatibility)", () => {
  it("reproduces today's paths when only UPLOAD_DIR is set", () => {
    // The promise made to every existing install: set nothing new, nothing moves.
    expect(storageRoot()).toBe(path.resolve(tempRoot));
    expect(documentsDir()).toBe(path.resolve(tempRoot));
    expect(avatarsDir()).toBe(path.join(path.resolve(tempRoot), "avatars"));
    expect(faceDir()).toBe(path.join(path.resolve(tempRoot), "face"));
  });

  it("has no legacy fallback directory while documents live in the root", () => {
    expect(documentReadDirs()).toEqual([path.resolve(tempRoot)]);
    expect(describeStorageLayout().documentFallbacks).toEqual([]);
  });

  it("reports every subtree as absolute in the admin layout", () => {
    const layout = describeStorageLayout();
    for (const probe of [layout.root, layout.documents, layout.avatars, layout.face]) {
      expect(path.isAbsolute(probe.path)).toBe(true);
    }
    expect(layout.configuredBy.root).toBe("UPLOAD_DIR");
    expect(layout.configuredBy.documents).toBeNull();
  });
});

describe("resolveWithin — containment", () => {
  const base = path.join(path.resolve(tempRoot), "docs");

  it("accepts a plain name and a nested relative path", () => {
    expect(resolveWithin(base, "report.pdf")).toBe(path.join(base, "report.pdf"));
    expect(resolveWithin(base, "org-1/user-2/avatar.png")).toBe(path.join(base, "org-1", "user-2", "avatar.png"));
  });

  it("refuses every shape of escape", () => {
    for (const attempt of [
      "../secret.txt",
      "../../etc/passwd",
      "a/../../b",
      "a/b/../../../c",
      "./../../x",
      // Already-decoded traversal — the caller decodes before asking us, so this is the shape
      // that actually arrives from a URL like /uploads/%2e%2e%2f%2e%2e%2fetc%2fpasswd.
      "../../../../etc/passwd"
    ]) {
      expect(resolveWithin(base, attempt), attempt).toBeNull();
    }
  });

  it("refuses an absolute path, which would otherwise ignore the base entirely", () => {
    // path.join would happily produce base+absolute nonsense; path.resolve DISCARDS the base when
    // the second argument is absolute, which is precisely why the relative-path check exists.
    expect(resolveWithin(base, "/etc/passwd")).toBeNull();
    expect(resolveWithin(base, "C:\\Windows\\System32\\drivers\\etc\\hosts")).toBeNull();
  });

  it("refuses Windows-shaped absolute paths on every platform, not just on Windows", () => {
    /**
     * THE ANSWER MUST NOT DEPEND ON THE OPERATING SYSTEM. `path.isAbsolute` is platform-specific:
     * every string below is absolute on Windows and an ordinary relative filename on Linux, where a
     * backslash carries no meaning. Before the explicit check in `resolveWithin`, the case above
     * passed here and failed in CI — the assertion had simply never run on Linux, because the unit
     * step sat behind an earlier failing gate in the same job.
     *
     * Containment was never lost (these resolved to a silly name INSIDE the base, not outside it),
     * so this is about one storage key having one meaning wherever the API is deployed.
     */
    for (const attempt of [
      "C:\\Windows\\System32\\drivers\\etc\\hosts",
      "C:/Windows/System32/drivers/etc/hosts",
      // eslint-disable-next-line sonarjs/publicly-writable-directories -- an attack string resolveWithin must refuse; nothing is written there
      "c:\\temp\\evil.png",
      "C:evil.png", // drive-relative: no separator, still drive-qualified
      "\\Windows\\System32\\config\\SAM", // root-relative on Windows
      "\\\\attacker-host\\share\\payload.exe" // UNC
    ]) {
      expect(resolveWithin(base, attempt), attempt).toBeNull();
    }
  });

  it("refuses empty input, the base itself, and NUL truncation", () => {
    expect(resolveWithin(base, "")).toBeNull();
    expect(resolveWithin(base, ".")).toBeNull();
    expect(resolveWithin(base, "ok.txt\0.png")).toBeNull();
  });
});

describe("isInsideNonPublicSubtree", () => {
  it("claims the face tree and anything under it", () => {
    expect(isInsideNonPublicSubtree(faceDir())).toBe(true);
    expect(isInsideNonPublicSubtree(path.join(faceDir(), "org-1", "user-2", "reference-1.jpg"))).toBe(true);
  });

  it("leaves documents and avatars alone", () => {
    expect(isInsideNonPublicSubtree(path.join(documentsDir(), "report.pdf"))).toBe(false);
    expect(isInsideNonPublicSubtree(path.join(avatarsDir(), "u1", "avatar.png"))).toBe(false);
    // A sibling whose name merely starts with the same characters must not be captured — the
    // classic prefix-matching bug that a string startsWith() check would have.
    expect(isInsideNonPublicSubtree(`${faceDir()}-archive/x.jpg`)).toBe(false);
  });

  it("isInsideNonPublicSubtree claims the HR tree and anything under it", () => {
    expect(isInsideNonPublicSubtree(hrDocumentsDir())).toBe(true);
    expect(isInsideNonPublicSubtree(path.join(hrDocumentsDir(), ORG, "doc-1.bin"))).toBe(true);
    // Same prefix trap as the face tree: a sibling named hr-private-old is not the HR tree.
    expect(isInsideNonPublicSubtree(`${hrDocumentsDir()}-old/x.bin`)).toBe(false);
  });
});

// HRMS phase 3a, Task 2 (spec C8): the private HR documents tree.
describe("the HR documents tree", () => {
  it("hrDocumentsDir defaults to a sibling of the storage root named hr-private, outside the root", () => {
    const root = storageRoot();
    expect(hrDocumentsDir()).toBe(path.join(path.dirname(root), "hr-private"));
    const relative = path.relative(root, hrDocumentsDir());
    expect(relative.startsWith("..")).toBe(true);
    for (const served of [...documentReadDirs(), avatarsDir()]) {
      expect(hrDirProblem(hrDocumentsDir(), [served], [])).toBeNull();
    }
  });

  it("hrDirProblem refuses the root itself, a dir inside the root, inside a relocated documents dir, inside avatars, and equal to face/staging/branding", () => {
    const base = path.resolve(tempRoot, "layout");
    const root = path.join(base, "uploads");
    const relocatedDocs = path.join(base, "nas", "docs");
    const avatars = path.join(base, "avatars");
    const face = path.join(base, "secure", "face");
    const staging = path.join(root, "incoming");
    const branding = path.join(root, "branding");
    const publicDirs = [root, relocatedDocs, root, avatars];
    const privateSiblings = [face, staging, branding];

    const clashes: Array<[string, string]> = [
      [root, root],
      [path.join(root, "hr"), root],
      [path.join(relocatedDocs, "hr"), relocatedDocs],
      [relocatedDocs, relocatedDocs],
      [path.join(avatars, "hr"), avatars]
    ];
    for (const [hr, servedBy] of clashes) {
      const problem = hrDirProblem(hr, publicDirs, privateSiblings);
      expect(problem, hr).not.toBeNull();
      expect(problem).toContain("STORAGE_HR_DIR");
      expect(problem).toContain(servedBy);
      expect(problem).toContain("/uploads");
    }
    for (const sibling of [face, staging, branding]) {
      const problem = hrDirProblem(sibling, [], privateSiblings);
      expect(problem, sibling).not.toBeNull();
      expect(problem).toContain("STORAGE_HR_DIR");
    }
  });

  it("hrDirProblem refuses nesting in BOTH directions: an HR tree that contains a served dir, or sits inside / contains face, staging or branding", () => {
    const base = path.resolve(tempRoot, "layout");
    const root = path.join(base, "uploads");
    const avatars = path.join(base, "avatars");
    const face = path.join(base, "secure", "face");
    const staging = path.join(root, "incoming");
    const branding = path.join(root, "branding");
    const privateSiblings = [face, staging, branding];

    // HR CONTAINING a served dir: the whole /uploads tree would sit inside the private tree.
    for (const [hr, served] of [
      [base, root],
      [base, avatars]
    ] as const) {
      const problem = hrDirProblem(hr, [served], []);
      expect(problem, `${hr} contains ${served}`).not.toBeNull();
      expect(problem).toContain(`STORAGE_HR_DIR (${hr}) contains ${served}, which /uploads serves.`);
    }

    // HR inside, or containing, another private tree (not only equal to it).
    const nested: Array<[string, string, string]> = [
      [path.join(face, "hr"), face, "is inside"],
      [path.join(base, "secure"), face, "contains"],
      [path.join(staging, "hr"), staging, "is inside"],
      [path.join(branding, "hr"), branding, "is inside"]
    ];
    for (const [hr, sibling, where] of nested) {
      const problem = hrDirProblem(hr, [], privateSiblings);
      expect(problem, hr).not.toBeNull();
      expect(problem).toContain(`STORAGE_HR_DIR (${hr}) ${where} ${sibling}, which holds other private files`);
    }
  });

  it.runIf(process.platform === "win32")("hrDirProblem treats a differently-cased path as the same directory on Windows", () => {
    // NTFS is case-insensitive, so C:\X\FACE and C:\x\face are one directory; a `===` would miss it.
    const face = path.resolve(tempRoot, "layout", "secure", "face");
    const problem = hrDirProblem(face.toUpperCase(), [], [face]);
    expect(problem).not.toBeNull();
    expect(problem).toContain("is the same directory as");
  });

  it("hrDirProblem follows symlinks: an HR dir that is, or sits under, a link into a served tree is refused", () => {
    const base = path.resolve(tempRoot, "linked");
    const served = path.join(base, "served");
    fs.mkdirSync(served, { recursive: true });
    const link = path.join(base, "looks-private");
    // A junction needs no privilege on Windows; elsewhere it is an ordinary directory symlink.
    fs.symlinkSync(served, link, process.platform === "win32" ? "junction" : "dir");
    try {
      // The link itself (exists), and a not-yet-created dir under it.
      expect(hrDirProblem(link, [served], [])).toContain("is the same directory as");
      expect(hrDirProblem(path.join(link, "hr"), [served], [])).toContain("is inside");
      // The message names the path as configured, not its target.
      expect(hrDirProblem(link, [served], [])).toContain(`STORAGE_HR_DIR (${link})`);
    } finally {
      fs.rmSync(link, { recursive: false, force: true });
    }
  });

  it("hrDirProblem accepts a sibling and an unrelated absolute dir", () => {
    const base = path.resolve(tempRoot, "layout");
    const root = path.join(base, "uploads");
    const publicDirs = [root, path.join(root, "avatars")];
    const privateSiblings = [path.join(root, "face"), path.join(root, "incoming"), path.join(root, "branding")];
    expect(hrDirProblem(path.join(base, "hr-private"), publicDirs, privateSiblings)).toBeNull();
    expect(hrDirProblem(path.join(base, "uploads-hr"), publicDirs, privateSiblings)).toBeNull();
    expect(hrDirProblem(path.resolve(tempRoot, "elsewhere", "hr"), publicDirs, privateSiblings)).toBeNull();
  });

  it("isInsideNonPublicSubtree still claims every other private tree", () => {
    for (const dir of [faceDir(), stagingDir(), brandingDir()]) {
      expect(isInsideNonPublicSubtree(path.join(dir, "x"))).toBe(true);
    }
  });
});

describe("uploadsPathIsPrivate (C8: the /uploads guard resolves against every served directory)", () => {
  it("uploadsPathIsPrivate refuses ../hr-private/<org>/<id>.bin and an encoded %2e%2e form resolved from a relocated documents dir", async () => {
    // Root mode first: ../hr-private from the storage root lands in the default HR tree.
    expect(uploadsPathIsPrivate(`../hr-private/${ORG}/doc-1.bin`)).toBe(true);
    expect(uploadsPathIsPrivate(decodeURIComponent(`%2e%2e/hr-private/${ORG}/doc-1.bin`))).toBe(true);
    expect(uploadsPathIsPrivate(`face/${ORG}/user-1/reference-1.jpg`)).toBe(true);

    // Relocated documents dir two levels below the HR tree's parent, while the root sits one
    // level below it: ../../hr-private reaches the HR tree ONLY when resolved from the documents
    // dir. Defence in depth: the static mount refuses a climb itself, so the leak a root-only
    // check really missed is the plain-path, nested-tree case pinned in the next test.
    const base = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-storage-reloc-"));
    const saved = { root: process.env.STORAGE_ROOT, docs: process.env.STORAGE_DOCUMENTS_DIR, hr: process.env.STORAGE_HR_DIR };
    try {
      process.env.STORAGE_ROOT = path.join(base, "root");
      process.env.STORAGE_DOCUMENTS_DIR = path.join(base, "nas", "docs");
      process.env.STORAGE_HR_DIR = ""; // empty, not deleted: dotenv would refill a deleted var from a developer's .env
      vi.resetModules();
      const relocated = await import("../../src/config/storage-paths.js");
      expect(relocated.hrDocumentsDir()).toBe(path.join(base, "hr-private"));
      const attempt = `../../hr-private/${ORG}/doc-1.bin`;
      // From the root this climbs out of `base` entirely, so the HR tree is reached only via the documents dir.
      expect(relocated.isInsideNonPublicSubtree(path.resolve(relocated.storageRoot(), attempt))).toBe(false);
      expect(relocated.uploadsPathIsPrivate(attempt)).toBe(true);
      expect(relocated.uploadsPathIsPrivate(decodeURIComponent(`%2e%2e/%2e%2e/hr-private/${ORG}/doc-1.bin`))).toBe(true);
      expect(relocated.uploadsPathIsPrivate(`${ORG}/report.pdf`)).toBe(false);
    } finally {
      restoreEnv("STORAGE_ROOT", saved.root);
      restoreEnv("STORAGE_DOCUMENTS_DIR", saved.docs);
      restoreEnv("STORAGE_HR_DIR", saved.hr);
      vi.resetModules();
      await fsp.rm(base, { recursive: true, force: true });
    }
  });

  it("refuses a plain path into a face tree nested inside a relocated documents dir, which a root-only check missed", async () => {
    // THE LEAK the per-base resolution closes. STORAGE_FACE_DIR sits inside a relocated
    // STORAGE_DOCUMENTS_DIR, so the documents mount serves /uploads/face/... straight out of the face
    // tree: no climb, no encoding, just the obvious URL. Resolved against the storage root it names a
    // non-existent root/face/..., which is why the pre-C8 guard (root only) waved it through.
    await withLayout({ STORAGE_ROOT: "root", STORAGE_DOCUMENTS_DIR: "nas/docs", STORAGE_FACE_DIR: "nas/docs/face" }, (mod) => {
      const plain = `face/${ORG}/user-1/reference-1.jpg`;
      expect(mod.isInsideNonPublicSubtree(path.resolve(mod.storageRoot(), plain))).toBe(false); // the old check
      expect(mod.uploadsPathIsPrivate(plain)).toBe(true);
      expect(mod.uploadsPathIsPrivate(`${ORG}/report.pdf`)).toBe(false);
    });
  });

  it("resolves avatars/... against the avatars dir too, matching the mount's case-insensitive prefix", async () => {
    // The avatars mount is rooted at avatarsDir(); a face tree configured inside it is reached via
    // /uploads/avatars/face/... and only the avatars-resolved candidate sees that. Express matches
    // mount paths case-insensitively, so /uploads/AVATARS/face/... is served by the same mount and
    // must be recognised the same way.
    await withLayout({ STORAGE_ROOT: "root", STORAGE_AVATARS_DIR: "avs", STORAGE_FACE_DIR: "avs/face" }, (mod) => {
      for (const prefix of ["avatars", "AVATARS", "Avatars"]) {
        const attempt = `${prefix}/face/${ORG}/user-1/reference-1.jpg`;
        expect(mod.isInsideNonPublicSubtree(path.resolve(mod.storageRoot(), attempt)), attempt).toBe(false);
        expect(mod.uploadsPathIsPrivate(attempt), attempt).toBe(true);
      }
      expect(mod.uploadsPathIsPrivate("AVATARS/user-1/avatar.png")).toBe(false);
    });
  });

  it("uploadsPathIsPrivate leaves an ordinary <org>/<file> document alone", () => {
    expect(uploadsPathIsPrivate(`${ORG}/1700000000000-report.pdf`)).toBe(false);
    expect(uploadsPathIsPrivate("1700000000000-legacy.pdf")).toBe(false);
    expect(uploadsPathIsPrivate("avatars/user-1/avatar.png")).toBe(false);
  });

  it("refuses NUL-bearing and absolute paths that point into the HR tree", () => {
    expect(uploadsPathIsPrivate(`${ORG}/x.pdf\0`)).toBe(true);
    expect(uploadsPathIsPrivate(path.join(hrDocumentsDir(), ORG, "doc-1.bin"))).toBe(true);
  });
});

describe("boot refusal (Review Focus 5)", () => {
  it("a STORAGE_HR_DIR inside the storage root refuses to load, naming the variable and why", async () => {
    const saved = process.env.STORAGE_HR_DIR;
    try {
      process.env.STORAGE_HR_DIR = path.join(path.resolve(tempRoot), "hr");
      vi.resetModules();
      await expect(import("../../src/config/storage-paths.js")).rejects.toThrow(/STORAGE_HR_DIR .*\/uploads serves/);
    } finally {
      restoreEnv("STORAGE_HR_DIR", saved);
      vi.resetModules();
    }
  });

  it("a STORAGE_HR_DIR equal to the face tree refuses to load", async () => {
    const saved = process.env.STORAGE_HR_DIR;
    try {
      process.env.STORAGE_HR_DIR = faceDir();
      vi.resetModules();
      await expect(import("../../src/config/storage-paths.js")).rejects.toThrow(/STORAGE_HR_DIR/);
    } finally {
      restoreEnv("STORAGE_HR_DIR", saved);
      vi.resetModules();
    }
  });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

type StorageModule = typeof import("../../src/config/storage-paths.js");
const LAYOUT_VARS = ["STORAGE_ROOT", "STORAGE_DOCUMENTS_DIR", "STORAGE_AVATARS_DIR", "STORAGE_FACE_DIR", "STORAGE_HR_DIR"] as const;

/**
 * Loads a fresh storage-paths module under a layout given RELATIVE to a new temp dir (unset
 * variables are cleared, so the HR tree takes its default), runs `check`, then restores the env and
 * removes the temp dir.
 */
async function withLayout(layout: Partial<Record<(typeof LAYOUT_VARS)[number], string>>, check: (mod: StorageModule) => void): Promise<void> {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-storage-layout-"));
  const saved = Object.fromEntries(LAYOUT_VARS.map((name) => [name, process.env[name]]));
  try {
    for (const name of LAYOUT_VARS) {
      const relative = layout[name];
      if (relative === undefined) process.env[name] = "";
      else process.env[name] = path.join(base, relative);
    }
    vi.resetModules();
    check(await import("../../src/config/storage-paths.js"));
  } finally {
    for (const name of LAYOUT_VARS) restoreEnv(name, saved[name]);
    vi.resetModules();
    await fsp.rm(base, { recursive: true, force: true });
  }
}

describe("validateDirectory", () => {
  it("accepts an existing, writable, absolute directory", () => {
    const result = validateDirectory(tempRoot);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.path).toBe(path.resolve(tempRoot));
  });

  it("rejects a relative path and explains why", () => {
    const result = validateDirectory("uploads");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/absolute/i);
  });

  it("rejects traversal even when the resulting directory exists", () => {
    // Built by string concatenation, not path.join — join normalises the climb away, and the
    // input here comes from a text box, where it arrives exactly as typed.
    fs.mkdirSync(path.join(tempRoot, "sub"), { recursive: true });
    const withClimb = `${path.resolve(tempRoot)}${path.sep}sub${path.sep}..`;
    const result = validateDirectory(withClimb);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("..");
  });

  it("rejects empty, whitespace-only, non-string and NUL-bearing input", () => {
    for (const bad of ["", "   ", "\t\n", null, undefined, 42, {}]) {
      expect(validateDirectory(bad as unknown).ok, String(bad)).toBe(false);
    }
    expect(validateDirectory(`${path.resolve(tempRoot)}\0/etc`).ok).toBe(false);
  });

  it("rejects a path that does not exist rather than creating it", () => {
    const missing = path.join(path.resolve(tempRoot), "definitely-not-created-by-this-test");
    const result = validateDirectory(missing);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/does not exist/i);
    // The point: validating must not have side effects on the filesystem.
    expect(fs.existsSync(missing)).toBe(false);
  });

  it("rejects an existing FILE masquerading as a directory", () => {
    const file = path.join(tempRoot, "not-a-directory.txt");
    fs.writeFileSync(file, "x");
    const result = validateDirectory(file);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/not a directory/i);
  });

  it("leaves no probe file behind after a successful check", () => {
    const probeDir = path.join(tempRoot, "probe-cleanup");
    fs.mkdirSync(probeDir, { recursive: true });
    expect(validateDirectory(probeDir).ok).toBe(true);
    expect(fs.readdirSync(probeDir)).toEqual([]);
  });
});

describe("ensureStorageDirectories and the HR tree's mode", () => {
  function withPlatform(platform: NodeJS.Platform, run: () => void): void {
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...original, value: platform });
    try {
      run();
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  }

  it("tightens an existing, looser HR tree to owner-only on POSIX", () => {
    const stat = vi.spyOn(fs, "statSync").mockReturnValue({ mode: 0o40755 } as fs.Stats);
    const chmod = vi.spyOn(fs, "chmodSync").mockImplementation(() => undefined);
    try {
      withPlatform("linux", () => expect(ensureStorageDirectories()).toEqual([]));
      expect(chmod).toHaveBeenCalledWith(hrDocumentsDir(), 0o700);
    } finally {
      stat.mockRestore();
      chmod.mockRestore();
    }
  });

  it("leaves an already owner-only HR tree alone, and never chmods on Windows", () => {
    const stat = vi.spyOn(fs, "statSync").mockReturnValue({ mode: 0o40700 } as fs.Stats);
    const chmod = vi.spyOn(fs, "chmodSync").mockImplementation(() => undefined);
    try {
      withPlatform("linux", () => ensureStorageDirectories());
      expect(chmod).not.toHaveBeenCalled();
      stat.mockReturnValue({ mode: 0o40777 } as fs.Stats);
      withPlatform("win32", () => ensureStorageDirectories());
      expect(chmod).not.toHaveBeenCalled();
    } finally {
      stat.mockRestore();
      chmod.mockRestore();
    }
  });

  it("reports, never throws, when the mode cannot be tightened", () => {
    const stat = vi.spyOn(fs, "statSync").mockReturnValue({ mode: 0o40755 } as fs.Stats);
    const chmod = vi.spyOn(fs, "chmodSync").mockImplementation(() => {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    });
    try {
      let failures: string[] = [];
      withPlatform("linux", () => {
        failures = ensureStorageDirectories();
      });
      expect(failures).toHaveLength(2);
      expect(failures[0]).toContain(hrDocumentsDir());
      expect(failures[1]).toContain(buddyFilesDir());
      for (const failure of failures) expect(failure).toContain("700");
    } finally {
      stat.mockRestore();
      chmod.mockRestore();
    }
  });

  it.skipIf(process.platform === "win32")("really restricts a group-readable (0750) HR tree to 0700 (POSIX filesystem)", () => {
    fs.mkdirSync(hrDocumentsDir(), { recursive: true });
    fs.chmodSync(hrDocumentsDir(), 0o750);
    ensureStorageDirectories();
    expect(fs.statSync(hrDocumentsDir()).mode & 0o777).toBe(0o700);
  });
});

describe("probeDirectory", () => {
  it("reports a missing directory without throwing", () => {
    const probe = probeDirectory(path.join(path.resolve(tempRoot), "nope"));
    expect(probe.exists).toBe(false);
    expect(probe.writable).toBe(false);
    expect(probe.problem).toBeTruthy();
  });

  it("reports a healthy directory with no problem", () => {
    const probe = probeDirectory(tempRoot);
    expect(probe.exists).toBe(true);
    expect(probe.writable).toBe(true);
    expect(probe.problem).toBeNull();
  });
});
