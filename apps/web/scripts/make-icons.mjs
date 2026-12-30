#!/usr/bin/env node
/**
 * Makes the icons of the installed app from public/favicon.svg. Run it by hand when the mark changes, and commit what it writes:
 *   npm run icons -w apps/web
 *
 *   icon-192, icon-512       as the favicon, with its round corners
 *   icon-maskable-512        full to the edge: the phone cuts its own shape, and keeps only the middle 80 percent
 *   icon-apple-180           full to the edge, without transparency: an iPhone rounds the corners itself and paints transparent parts black
 *   badge-96                 white on nothing: Android shows only its outline, in the status bar
 */
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const at = (name) => path.resolve(import.meta.dirname, "../public", name);
const svg = await fs.readFile(at("favicon.svg"), "utf8");
const size = 64;
if (!svg.includes(`viewBox="0 0 ${size} ${size}"`)) throw new Error("favicon.svg is not 64 by 64 any more: look at what this script cuts out of it.");

const square = svg.replace(/rx="[\d.]+"/, 'rx="0"');
if (square === svg) throw new Error("favicon.svg has no rounded tile any more.");
const mark = /<text[\s\S]*<\/text>/.exec(svg)?.[0];
if (!mark) throw new Error("The letter was not found in favicon.svg.");

const draw = (source, pixels) => sharp(Buffer.from(source), { density: (72 * pixels) / size }).resize(pixels, pixels).png({ compressionLevel: 9 });
await fs.mkdir(at("icons"), { recursive: true });
await draw(svg, 192).toFile(at("icons/icon-192.png"));
await draw(svg, 512).toFile(at("icons/icon-512.png"));
await draw(square, 512).toFile(at("icons/icon-maskable-512.png"));
await draw(square, 180).flatten({ background: "#0F9AA8" }).toFile(at("icons/icon-apple-180.png"));
await draw(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">${mark}</svg>`, 96).toFile(at("icons/badge-96.png"));
console.log("[icons] written to public/icons");
