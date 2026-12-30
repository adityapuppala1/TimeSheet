/**
 * The made-up server: it stores public keys and passes on messages it can't open, in memory.
 * `malice` holds what a malicious server would do; every hook may change what goes out.
 */
export type Json = Record<string, any>;
export type Item = { id: number; from: string; other: string; commitment: string; copy: Json };
type DeviceRow = { keys: Json; oneTime: Map<string, Json>; fallback: Map<string, Json>; share: string; inbox: Item[] };
type PersonRow = { master?: Json; selfSigning?: Json; userSigning?: Json; devices: Map<string, DeviceRow> };

/** As the library names a person. */
export const AT = (person: string) => (person.startsWith("@") ? person : `@${person}:w1`);

export class PostOffice {
  people = new Map<string, PersonRow>();
  private last = 0;
  /** Everything a browser ever sent, to search it for plain text. */
  seen: string[] = [];
  requests: { who: string; path: string }[] = [];
  malice: {
    /** `asked`: the people the question names. */
    query?: (answer: Json, asker: string, asked: string[]) => void;
    claim?: (answer: Json, asker: string) => void;
    /** Answers this path with an error, before anything is done. */
    fail?: string;
  } = {};

  person(name: string) {
    const user = AT(name);
    let row = this.people.get(user);
    if (!row) {
      row = { devices: new Map() };
      this.people.set(user, row);
    }
    return row;
  }

  device(person: string, device: string) {
    const devices = this.person(person).devices;
    let row = devices.get(device);
    if (!row) {
      row = { keys: {}, oneTime: new Map(), fallback: new Map(), share: "", inbox: [] };
      devices.set(device, row);
    }
    return row;
  }

  handle(path: string, person: string, device: string, body: Json): Json {
    this.seen.push(JSON.stringify(body));
    this.requests.push({ who: `${person}/${device}`, path });
    if (this.malice.fail === path) throw new Error("as asked");
    const me = this.device(person, device);
    switch (path) {
      case "/share":
        me.share ||= Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
        return { share: me.share };
      case "/keys/upload":
        if (body.device_keys) me.keys = body.device_keys;
        for (const [id, key] of Object.entries(body.one_time_keys ?? {})) me.oneTime.set(id, key as Json);
        if (body.fallback_keys && Object.keys(body.fallback_keys).length) me.fallback = new Map(Object.entries(body.fallback_keys));
        return { one_time_key_counts: { signed_curve25519: me.oneTime.size } };
      case "/keys/identity": {
        const row = this.person(person);
        row.master = body.keys.master_key;
        row.selfSigning = body.keys.self_signing_key;
        row.userSigning = body.keys.user_signing_key;
        this.sign(body.signatures);
        return {};
      }
      case "/keys/signatures":
        this.sign(body);
        return {};
      case "/keys/query":
        return this.query(AT(person), body);
      case "/keys/claim":
        return this.claim(AT(person), body);
      case "/send":
        for (const { person: to, device: id, copy } of body.copies) this.put(to, id, person, copy, body.commitment, to === person ? body.chat : person);
        return {};
      // What the library would send by itself if it were let: only the attacker's page asks for this.
      case "/to-device":
        for (const [to, copies] of Object.entries(body.messages as Json)) for (const [id, copy] of Object.entries(copies as Json)) this.put(to.slice(1, -3), id, person, copy as Json);
        return {};
      case "/inbox":
        return { items: structuredClone(me.inbox), left: { oneTime: me.oneTime.size, fallbackUnused: me.fallback.size > 0 } };
      case "/inbox/received":
        me.inbox = me.inbox.filter((item) => !body.ids.includes(item.id));
        return {};
      default:
        throw new Error(`no route ${path}`);
    }
  }

  put(to: string, device: string, from: string, copy: Json, commitment = "", other = from) {
    this.device(to, device).inbox.push({ id: ++this.last, from, other, commitment, copy });
  }

  private sign(body: Json) {
    for (const [user, targets] of Object.entries(body))
      for (const [id, signed] of Object.entries(targets as Json)) {
        const row = this.person(user);
        const found = row.devices.get(id)?.keys ?? [row.master, row.selfSigning].find((key) => key && Object.values(key.keys).includes(id));
        if (!found) continue;
        found.signatures ??= {};
        for (const [signer, signatures] of Object.entries((signed as Json).signatures as Json)) found.signatures[signer] = { ...found.signatures[signer], ...(signatures as Json) };
      }
  }

  private query(asker: string, body: Json) {
    const answer: Json = { device_keys: {}, master_keys: {}, self_signing_keys: {}, user_signing_keys: {}, failures: {} };
    const asked = Object.keys(body.device_keys);
    for (const user of asked) {
      const row = this.person(user);
      answer.device_keys[user] = Object.fromEntries([...row.devices].filter(([, held]) => held.keys.keys).map(([id, held]) => [id, held.keys]));
      if (row.master) {
        answer.master_keys[user] = row.master;
        answer.self_signing_keys[user] = row.selfSigning;
      }
      if (row.userSigning && user === asker) answer.user_signing_keys[user] = row.userSigning;
    }
    const copy = structuredClone(answer);
    this.malice.query?.(copy, asker, asked);
    return copy;
  }

  private claim(asker: string, body: Json) {
    const answer: Json = { one_time_keys: {}, failures: {} };
    for (const [user, devices] of Object.entries(body.one_time_keys as Json))
      for (const id of Object.keys(devices as Json)) {
        const row = this.person(user).devices.get(id);
        const [keyId, key] = row?.oneTime.entries().next().value ?? row?.fallback.entries().next().value ?? [];
        if (!row || !keyId) continue;
        row.oneTime.delete(keyId);
        answer.one_time_keys[user] = { ...answer.one_time_keys[user], [id]: { [keyId]: key } };
      }
    const copy = structuredClone(answer);
    this.malice.claim?.(copy, asker);
    return copy;
  }
}
