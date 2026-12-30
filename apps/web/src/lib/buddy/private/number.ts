/**
 * WHAT: the two numbers that people compare: the security number of two people, and the number of a device that joins. 60 digits, in twelve
 * groups of five.
 *
 * Each half is a SHA-256 of its own over a label, the workspace, the person and the key. NEVER one hash over both halves: a cheating server
 * could then look for two false keys that give the right number together.
 *
 * USE: `securityNumber` with the keys of `Olm.ownKey()` and `Olm.contact()`, `deviceNumber` with what `Olm.joining()` gives. Hand the same
 * keys back when the person presses "They match", so that nothing else can be meant than what was on the screen.
 */
import type { DeviceKeys } from "./olm";
import { sha256, utf8 } from "./webcrypto";

const IDENTITY = "timesphere-private-identity-v1";
const DEVICE = "timesphere-private-device-v1";

async function half(...parts: string[]): Promise<string[]> {
  // As a JSON list, so that no two different lists of parts give the same bytes.
  const hash = await sha256(utf8(JSON.stringify(parts)));
  return Array.from({ length: 6 }, (_, group) => {
    const value = hash.subarray(group * 5, group * 5 + 5).reduce((sum, byte) => sum * 256 + byte, 0);
    return String(value % 100_000).padStart(5, "0");
  });
}

/** The same on every device of both people, whoever asks. It doesn't change when a device is added. */
export async function securityNumber(workspace: string, people: [{ person: string; key: string }, { person: string; key: string }]): Promise<string> {
  const inOrder = [...people].sort((a, b) => (a.person < b.person ? -1 : 1));
  const halves = await Promise.all(inOrder.map(({ person, key }) => half(IDENTITY, workspace, person, key)));
  return halves.flat().join(" ");
}

/** The same on the main device and on the one that joins. */
export async function deviceNumber(workspace: string, person: string, joining: { identityKey: string; device: string; keys: DeviceKeys }): Promise<string> {
  const { identityKey, device, keys } = joining;
  const halves = await Promise.all([half(IDENTITY, workspace, person, identityKey), half(DEVICE, workspace, person, device, keys.curve25519, keys.ed25519)]);
  return halves.flat().join(" ");
}
