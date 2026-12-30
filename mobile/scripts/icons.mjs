#!/usr/bin/env node
/**
 * Makes the icons and start pictures of both apps from the web app's own mark (apps/web/public/favicon.svg). Run it by hand when the mark changes, and
 * commit what it writes:  npm run icons
 *
 * It uses "sharp" of the main project (npm install at the top of the repository), so that this folder needs no picture library of its own.
 */
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const sharp = createRequire(path.join(root, "package.json"))("sharp");
const at = (name) => path.resolve(import.meta.dirname, "..", name);

const svg = await fs.readFile(path.join(root, "apps/web/public/favicon.svg"), "utf8");
const mark = /<text[\s\S]*<\/text>/.exec(svg)?.[0];
const colour = /<rect[^>]*fill="(#[0-9A-Fa-f]{6})"/.exec(svg)?.[1];
if (!mark || !colour || !svg.includes('viewBox="0 0 64 64"')) throw new Error("favicon.svg is not a 64 by 64 tile with a letter any more: look at what this script cuts out of it.");

/** The letter on a tile. `box`: what is seen, in the units of the 64 by 64 tile. `solid`: the colour to the edge, without transparency. */
async function draw(name, pixels, { box = "0 0 64 64", tile = "", solid = false }) {
  const units = Number(box.split(" ")[2]);
  const picture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${tile}${mark}</svg>`;
  await fs.mkdir(path.dirname(at(name)), { recursive: true });
  const image = sharp(Buffer.from(picture), { density: (72 * pixels) / units }).resize(pixels, pixels);
  await (solid ? image.flatten({ background: colour }) : image).png({ compressionLevel: 9 }).toFile(at(name));
}
const rounded = { tile: `<rect width="64" height="64" rx="14" fill="${colour}"/>` };
const circle = { tile: `<circle cx="32" cy="32" r="32" fill="${colour}"/>` };

const res = "android/app/src/main/res";
// Android shows the middle 72 of 108 parts of this one, cut to the shape the phone likes. The colour behind it is @color/brand.
await draw(`${res}/drawable-nodpi/ic_launcher_foreground.png`, 432, { box: "-16 -16 96 96" });
// Android 7 does not know that kind.
for (const [density, pixels] of Object.entries({ mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 })) {
  await draw(`${res}/mipmap-${density}/ic_launcher.png`, pixels, rounded);
  await draw(`${res}/mipmap-${density}/ic_launcher_round.png`, pixels, circle);
}
// iPhone: it rounds the corners itself.
await draw("ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png", 1024, { solid: true });
// Drawn over the whole screen, so the letter has to be small in it.
await draw("ios/App/App/Assets.xcassets/Splash.imageset/splash.png", 2732, { box: "-368 -368 800 800", solid: true });
console.log("[icons] written to android/ and ios/");
