/**
 * What makes the web app installable, for the workspace of this hostname: the manifest, and icons made from its logo.
 *
 * PUBLIC, like the logo and the name on the sign-in page: a browser asks for a manifest without signing in. So it says nothing else about the workspace,
 * also not which modules it has.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { APP_SHORT_NAME_CHARS } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { brandingDir } from "../config/storage-paths.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { appName } from "./app-name.js";
import { remoteFileStore } from "./file-store/file-store.js";

const THEME = "#0F9AA8";
const BACKGROUND = "#ffffff";

/** `part`: how much of the width the logo may take. Phones cut maskable icons to a circle of 80 percent, and Apple rounds the corners. */
const ICONS = {
  "192": { size: 192, part: 0.84 },
  "512": { size: 512, part: 0.84 },
  "maskable-512": { size: 512, part: 0.56 },
  "apple-180": { size: 180, part: 0.76 }
} as const;
export type AppIcon = keyof typeof ICONS;
export const isAppIcon = (value: string): value is AppIcon => Object.hasOwn(ICONS, value);

/** The name under the icon. Cut at a word where one ends early enough. */
export function shortNameOf(name: string): string {
  if (name.length <= APP_SHORT_NAME_CHARS) return name;
  const words = name.slice(0, APP_SHORT_NAME_CHARS + 1).split(/\s+/);
  const whole = words.length > 1 ? words.slice(0, -1).join(" ") : "";
  return whole.length >= 3 ? whole : name.slice(0, APP_SHORT_NAME_CHARS).trim();
}

const readLogo = () => prisma.workspaceBranding.findUnique({ where: { id: "global" }, select: { logoFile: true, updatedAt: true } });

export async function buildManifest(): Promise<Record<string, unknown>> {
  const [name, logo] = await Promise.all([appName(), readLogo()]);
  const address = (kind: AppIcon) => (logo?.logoFile ? `/api/app/icon/${kind}?v=${logo.updatedAt.getTime()}` : `/icons/icon-${kind}.png`);
  const icon = (kind: AppIcon, purpose: "any" | "maskable") => ({ src: address(kind), sizes: `${ICONS[kind].size}x${ICONS[kind].size}`, type: "image/png", purpose });
  const shortcut = (title: string, url: string) => ({ name: title, url, icons: [icon("192", "any")] });
  return {
    id: "/app",
    name,
    short_name: shortNameOf(name),
    description: "Timesheets, projects, tickets and people in one place.",
    start_url: "/app",
    scope: "/",
    display: "standalone",
    background_color: BACKGROUND,
    theme_color: THEME,
    lang: "en",
    categories: ["business", "productivity"],
    icons: [icon("192", "any"), icon("512", "any"), icon("maskable-512", "maskable")],
    shortcuts: [shortcut("My work", "/app/my-work"), shortcut("Timesheet", "/app/timesheet"), shortcut("Inbox", "/app/inbox")]
  };
}

async function logoBytes(file: string): Promise<Buffer | null> {
  // As in branding.controller.ts: the workspace's own part of the store first, then the disk.
  const name = path.basename(file);
  const opened = await remoteFileStore()?.open(requireTenantContext().orgId, "branding", name);
  if (opened) {
    const pieces: Buffer[] = [];
    for await (const piece of opened.stream) pieces.push(Buffer.from(piece as Uint8Array));
    return Buffer.concat(pieces);
  }
  return fs.readFile(path.join(brandingDir(), name)).catch(() => null);
}

export async function drawIcon(logo: Buffer, kind: AppIcon): Promise<Buffer> {
  const { size, part } = ICONS[kind];
  const inside = Math.round(size * part);
  const drawn = await sharp(logo).resize({ width: inside, height: inside, fit: "inside" }).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: BACKGROUND } }).composite([{ input: drawn, gravity: "centre" }]).png({ compressionLevel: 9 }).toBuffer();
}

/** The workspace's logo as a square icon. Drawn once for each logo: a few small pictures, kept in memory. */
const drawn = new Map<string, Promise<Buffer>>();
const MOST_DRAWN = 40;
export async function appIcon(kind: AppIcon): Promise<Buffer> {
  const logo = await readLogo();
  const bytes = async (): Promise<Buffer> => {
    const file = logo?.logoFile ? await logoBytes(logo.logoFile) : null;
    if (!file) throw new AppError(404, "No workspace logo is set.");
    return drawIcon(file, kind);
  };
  const key = createHash("sha256").update(`${requireTenantContext().orgId} ${logo?.logoFile} ${kind}`).digest("hex");
  const before = drawn.get(key);
  if (before) return before;
  const picture = bytes();
  drawn.set(key, picture);
  if (drawn.size > MOST_DRAWN) drawn.delete(drawn.keys().next().value!);
  picture.catch(() => drawn.delete(key));
  return picture;
}
