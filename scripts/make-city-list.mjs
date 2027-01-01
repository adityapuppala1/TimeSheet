/**
 * Makes apps/api/src/services/weather/city-list.ts, the list the weather takes a city's name from, out of GeoNames' cities15000.
 * GeoNames is CC BY 4.0 (https://www.geonames.org): the app and the docs name it.
 *
 *   1. download https://download.geonames.org/export/dump/cities15000.zip and .../admin1CodesASCII.txt (the regions) into an empty folder
 *   2. node scripts/make-city-list.mjs <that folder>/cities15000.zip <that folder>/admin1CodesASCII.txt
 *
 * The download is read as data only: nothing is unpacked to disk, and a name keeps no sign that could end the text it stands in.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("../apps/api/src/services/weather/city-list.ts", import.meta.url));
/** Parts of a city, and places that are no longer there. */
const LEFT_OUT = new Set(["PPLX", "PPLH", "PPLQ", "PPLW", "STLMT"]);

const plainName = (name) => name.replace(/[^\p{L}\p{M}\p{N} .,'’()-]/gu, "").trim().slice(0, 60);

/** The one file of a plain zip. */
function unzipped(zip, wanted) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("Not a zip file.");
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const [method, size] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20)];
    const [nameLength, extraLength, commentLength] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
    const local = zip.readUInt32LE(at + 42);
    if (zip.toString("utf8", at + 46, at + 46 + nameLength) === wanted) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      return method === 0 ? data : inflateRawSync(data, { maxOutputLength: 64 * 1024 * 1024 });
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`${wanted} is not in the zip.`);
}

function lineOf(row) {
  const cells = row.split("\t");
  const [name, latitude, longitude, code, country, population] = [cells[1], Number(cells[4]), Number(cells[5]), cells[7], cells[8], Number(cells[14])];
  if (!name || LEFT_OUT.has(code) || !/^[A-Z]{2}$/.test(country ?? "")) return null;
  if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && population >= 0)) return null;
  const plain = plainName(name);
  const region = /^[A-Za-z0-9]{1,8}$/.test(cells[10] ?? "") ? cells[10] : "";
  return plain ? `${plain}|${country}|${latitude.toFixed(2)}|${longitude.toFixed(2)}|${Math.round(population / 1000)}|${region}` : null;
}

const [source, regionSource] = process.argv.slice(2);
if (!source || !regionSource) throw new Error("Give the paths of cities15000.zip and admin1CodesASCII.txt.");
const lines = unzipped(readFileSync(source), "cities15000.txt").toString("utf8").split("\n").flatMap((row) => lineOf(row) ?? []);
if (lines.length < 10_000) throw new Error(`Only ${lines.length} cities: is this the right file?`);
/** Only the regions a city of the list lies in. */
const used = new Set(lines.map((line) => { const cells = line.split("|"); return `${cells[1]}.${cells[5]}`; }));
const regions = readFileSync(regionSource, "utf8").split("\n").flatMap((row) => {
  const [code, name] = row.split("\t");
  const plain = plainName(name ?? "");
  return used.has(code) && plain ? [`${code}|${plain}`] : [];
});
const head = "/** Made by scripts/make-city-list.mjs from GeoNames cities15000 (https://www.geonames.org), CC BY 4.0. Do not edit. */\n";
writeFileSync(OUT, `${head}/** One city on each line: name|country|latitude|longitude|thousands of people|region. */\nexport const CITY_LIST = \`\n${lines.join("\n")}\n\`;\n\n/** country.region|name */\nexport const REGION_LIST = \`\n${regions.join("\n")}\n\`;\n`);
console.log(`${lines.length} cities written to ${OUT}`);
