/**
 * WHAT: whose key this device has seen, and which ones were compared. The server hands out all keys, so it could hand out a wrong one, and the
 * library alone writes to a changed identity without a word. The pins are what every key is held against, before each copy that is sealed or opened.
 *
 * USE: only `Olm` does (`contact`, `accept`, `matches`, `differs`), because it knows at that moment which key the library holds. "Compared" is
 * said on this device only, and comes from here alone, never from the library or the server.
 */
import { PrivateProblem } from "./problem";
import type { Trust } from "./trust";

export interface Pin {
  /** The person's public identity key. */
  identityKey: string;
  /** When this device wrote it down. */
  since: string;
  /** What the person was called when it was written down, or compared. Another name later is said: the number of a chat and its name come from the server. */
  name?: string;
  /** When somebody pressed "They match" here. */
  comparedAt?: string;
  /** When somebody pressed "They don't match". Nothing goes in or out until numbers were compared and match. */
  differedAt?: string;
}
export type PinCheck = "FIRST" | "SAME" | "CHANGED" | "DIFFERS";

const now = () => new Date().toISOString();

export function checkPin(pin: Pin | undefined, key: string): PinCheck {
  if (!pin) return "FIRST";
  if (pin.differedAt) return "DIFFERS";
  return pin.identityKey === key ? "SAME" : "CHANGED";
}

export class Pins {
  constructor(
    private readonly trust: Trust,
    /** As the person is called on the screen now. */
    private readonly nameOf: (person: string) => string | undefined = () => undefined
  ) {}

  async of(person: string): Promise<Pin | undefined> {
    return pinIn((await this.trust.read()).pins, person);
  }

  /** What the pin says about this key. First contact writes it down. */
  async meet(person: string, key: string): Promise<PinCheck> {
    const check = checkPin(await this.of(person), key);
    if (check !== "FIRST") return check;
    // "They don't match" doesn't wait for the queue of `Olm`, so a pin may have come in the meantime. It is never written over.
    await this.write(person, (pin) => pin ?? this.pinOf(person, key));
    return checkPin(await this.of(person), key);
  }

  /** "They match". `mayStill` is asked at the moment of writing, and throws when somebody said "They don't match" since (olm.ts). */
  matches(person: string, key: string, mayStill: () => void): Promise<void> {
    return this.write(person, (pin) => {
      mayStill();
      return { ...this.pinOf(person, key), ...(pin?.identityKey === key ? { since: pin.since } : {}), comparedAt: now() };
    });
  }

  /** "They don't match" */
  differs(person: string, key: string): Promise<void> {
    return this.write(person, (pin) => ({ ...(pin ?? this.pinOf(person, key)), differedAt: now() }));
  }

  /** "Go on without comparing", also about another name. Not for whoever has compared before, nor after "They don't match". `mayStill`: as above. */
  accept(person: string, key: string, mayStill: () => void): Promise<void> {
    return this.write(person, (pin) => {
      mayStill();
      if (pin?.comparedAt || pin?.differedAt) throw new PrivateProblem("MUST_COMPARE", { person });
      return { ...this.pinOf(person, key), ...(pin?.identityKey === key ? { since: pin.since } : {}) };
    });
  }
  private pinOf(person: string, key: string): Pin {
    const name = this.nameOf(person);
    return { identityKey: key, since: now(), ...(name ? { name } : {}) };
  }

  private write(person: string, next: (pin: Pin | undefined) => Pin): Promise<void> {
    return this.trust.change((row) => {
      const before = pinIn(row.pins, person);
      const after = next(before);
      return after === before ? row : { ...row, pins: [...row.pins.filter(([one]) => one !== person), [person, after]] };
    });
  }
}

const pinIn = (pins: [string, Pin][], person: string) => pins.find(([one]) => one === person)?.[1];
