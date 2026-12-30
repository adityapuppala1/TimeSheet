import { createHash } from "node:crypto";
import { ASHA, BEN, expect, join, test } from "./help.ts";

/** Written a second time, with Node's own hash, from the words of the plan. */
const half = (...parts: string[]) => {
  const hash = createHash("sha256").update(JSON.stringify(parts)).digest();
  return Array.from({ length: 6 }, (_, i) => String(hash.readUIntBE(i * 5, 5) % 100_000).padStart(5, "0"));
};

test("the security number: the same for both, on every device, and the same after a device was added", async ({ seat, site }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.do("refresh", BEN);
  await ben.do("refresh", ASHA);
  const number = await asha.do("securityNumber", BEN);
  expect(number).toMatch(/^(\d{5} ){11}\d{5}$/);
  expect(await ben.do("securityNumber", ASHA)).toBe(number);
  const key = (person: string) => String(Object.values(site.office.person(person).master!.keys)[0]);
  expect(number).toBe([ASHA, BEN].flatMap((person) => half("timesphere-private-identity-v1", "w1", person, key(person))).join(" "));
  const phone = await seat(ASHA, "A2", { identity: false });
  await join(asha, phone); // compares the number of the new device on both
  await phone.do("refresh", BEN);
  expect(await phone.do("securityNumber", BEN)).toBe(number);
  await ben.do("refresh", ASHA);
  expect(await ben.do("securityNumber", ASHA)).toBe(number);
  expect(await asha.do("securityNumber", BEN)).toBe(number);
});

test("the number of a new device shows a swapped device key", async ({ seat, attacker, site }) => {
  const asha = await seat(ASHA, "A1");
  const phone = await seat(ASHA, "A2", { identity: false });
  await attacker(ASHA, "OTHER", { identity: false });
  const other = structuredClone(site.office.device(ASHA, "OTHER").keys);
  await phone.do("refresh");
  await asha.do("refresh");
  expect(await asha.do("deviceNumber", "A2")).toBe(await phone.do("deviceNumber", "A2"));
  // The person compared one device; the server offers another one in between.
  const compared = await asha.do("joining", "A2");
  await expect(asha.do("approve", { ...compared, device: "OTHER" })).rejects.toThrow("DEVICE_CHANGED");
  site.office.malice.query = (answer) => { if (answer.device_keys[`@${ASHA}:w1`]) answer.device_keys[`@${ASHA}:w1`].A2 = other; };
  await asha.do("refresh");
  const seen = await asha.do("joining", "A2");
  expect(seen === null || seen.keys.ed25519 === compared.keys.ed25519).toBe(true); // keys under another name, or changed ones, are not taken over
  // A server that shows false keys from the start: the numbers differ.
  await seat(ASHA, "A3", { identity: false });
  const real = await asha.do("joining", "A3");
  expect(real).toBeNull();
});
