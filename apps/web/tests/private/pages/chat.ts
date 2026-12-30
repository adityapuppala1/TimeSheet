/**
 * The smallest engine around the product's files, for the tests: set up, join, send, receive. The real one is step 6 of the plan
 * (lib/buddy/private/engine.ts). `/send` and `/inbox` here belong to the made-up server and are no routes of the product.
 */
import "./no-functions";
import type { BuddyPrivateBody, BuddyPrivateSealed } from "@timesheet/shared";
import { packEnvelope, readEnvelope } from "../../../src/lib/buddy/private/envelope";
import { deviceNumber, securityNumber } from "../../../src/lib/buddy/private/number";
import { forgetLibraryStore, Olm, type Joining, type KeysLeft, type PrivateDevice, type Received } from "../../../src/lib/buddy/private/olm";
import { takeTab, type Tab } from "../../../src/lib/buddy/private/tab";
import { storeName, Vault, type VaultChange } from "../../../src/lib/buddy/private/vault";
import * as webcrypto from "../../../src/lib/buddy/private/webcrypto";

export interface Settings {
  workspace: string;
  me: string;
  device: string;
  force?: boolean;
  /** false: as at every later opening, when the store has to be there. */
  create?: boolean;
}
interface Item {
  id: number;
  from: string;
  /** The other person of the chat the server put it into. */
  other: string;
  commitment: string;
  copy: unknown;
}
export interface Kept {
  id: string;
  chat: string;
  from: string;
  device: string;
  text: string;
  n: number;
}

export class TestChat {
  problems: string[] = [];
  held: string[] = [];
  lost = false;
  /** What `receive` handed out. */
  given: string[] = [];
  /** Runs between opening a message and saving it. */
  beforeSaving?: () => Promise<void>;
  private counters = new Map<string, { n: number; hash: string | null }>();

  private constructor(
    private readonly settings: Settings,
    readonly olm: Olm,
    readonly vault: Vault,
    private readonly post: (path: string, body: unknown) => Promise<unknown>,
    private readonly tab: Tab
  ) {}

  static async open(settings: Settings) {
    const { workspace, me, device } = settings;
    const name = `${storeName(workspace, me)}-${device}`;
    let chat: TestChat | undefined;
    const tab = await takeTab(name, { force: settings.force, onLost: () => chat?.drop() });
    if (!tab) throw new Error("OTHER_TAB");
    const post = async (path: string, body: unknown): Promise<unknown> => {
      const answer = await fetch(`/api${path}`, { method: "POST", headers: { "content-type": "application/json", "x-user": me, "x-device": device }, body: JSON.stringify(body) });
      if (!answer.ok) throw new Error(`HTTP_${answer.status}`);
      return answer.json();
    };
    try {
      const { share } = (await post("/share", {})) as { share: string };
      const { vault, libraryKey } = await Vault.open(name, webcrypto.fromBase64(share), { create: settings.create ?? true });
      const olm = await Olm.open({
        workspace,
        me,
        device,
        storeName: name,
        storeKey: libraryKey,
        vault,
        holdsTab: tab.held,
        routes: {
          upload: (body) => post("/keys/upload", body),
          query: (body) => post("/keys/query", body),
          claim: (body) => post("/keys/claim", body),
          identity: (body) => post("/keys/identity", body),
          approve: (_device, body) => post("/keys/signatures", body),
          signatures: (body) => post("/keys/signatures", body)
        }
      });
      libraryKey.fill(0);
      chat = new TestChat(settings, olm, vault, post, tab);
    } catch (error) {
      tab.release();
      throw error;
    }
    // The next honest answer lets a stopped device go on, so a false one doesn't keep it from opening.
    await chat.olm.upkeep().catch((error: Error) => chat.problems.push(error.message));
    return chat;
  }

  drop() {
    this.lost = true;
    this.olm.close();
    this.vault.close();
  }
  close() {
    this.drop();
    this.tab.release();
  }
  async forget() {
    this.close();
    const name = `${storeName(this.settings.workspace, this.settings.me)}-${this.settings.device}`;
    await Promise.all([Vault.forget(name), forgetLibraryStore(name)]);
  }

  get refused() {
    return this.olm.refused;
  }
  get stopped() {
    return this.olm.stopped;
  }
  get keys() {
    return this.olm.deviceKeys;
  }

  makeIdentity() {
    return this.olm.makeIdentity();
  }
  refresh(...people: string[]) {
    return this.olm.fetchKeys(people);
  }
  contact(person: string) {
    return this.olm.contact(person);
  }
  devices(person: string) {
    return this.olm.devices(person);
  }
  joining(device: string) {
    return this.olm.joining(device);
  }
  approve(compared: Joining) {
    return this.olm.approveDevice(compared);
  }
  acceptIdentity(compared: Joining) {
    return this.olm.acceptIdentity(compared);
  }
  accept(person: string, key: string) {
    return this.olm.accept(person, key);
  }
  matches(person: string, key: string) {
    return this.olm.matches(person, key);
  }
  differs(person: string, key: string) {
    return this.olm.differs(person, key);
  }
  messages() {
    return this.vault.all<Kept>("message");
  }

  async securityNumber(other: string) {
    const { workspace, me } = this.settings;
    return securityNumber(workspace, [
      { person: me, key: (await this.olm.ownKey())! },
      { person: other, key: (await this.olm.contact(other))!.key }
    ]);
  }
  async deviceNumber(device: string) {
    return deviceNumber(this.settings.workspace, this.settings.me, (await this.olm.joining(device))!);
  }

  /** `devices`: those of both people as the server names them. */
  async send(to: string, text: string, devices: PrivateDevice[], kind: "TEXT" | "SESSION" = "TEXT") {
    const { workspace, me, device } = this.settings;
    await this.olm.fetchKeys([to]);
    const last = this.counters.get(to) ?? { n: 0, hash: null };
    const common = { v: 1 as const, workspace, from: me, fromDevice: device, to, id: crypto.randomUUID(), n: last.n + 1, prev: last.hash, seen: {}, at: new Date().toISOString() };
    const body: BuddyPrivateBody = kind === "TEXT" ? { ...common, kind, text } : { ...common, kind };
    const { content, commitment, hash } = await packEnvelope(body);
    const copies = await this.olm.seal(devices, content);
    if (body.kind === "TEXT") await this.keep(body, to);
    this.counters.set(to, { n: common.n, hash });
    await this.olm.mustHold();
    await this.post("/send", { chat: to, commitment, copies });
    return common.id;
  }

  /** Every round starts from the oldest copy, also after held ones. */
  async receive() {
    const waiting = async () => {
      const { items, left } = (await this.post("/inbox", {})) as { items: Item[]; left: KeysLeft };
      this.held = [];
      return { copies: items, left };
    };
    await this.olm.receive(waiting, async (item, opened) => {
      this.given.push(opened.is);
      if (opened.is === "HELD") {
        this.held.push(opened.why);
        return;
      }
      if (this.beforeSaving) await this.beforeSaving();
      const problem = await this.save(item, opened);
      if (problem) this.problems.push(problem);
      await this.post("/inbox/received", { ids: [item.id] });
    });
  }

  private async save(item: Item, opened: Exclude<Received, { is: "HELD" }>): Promise<string | undefined> {
    if (opened.is === "SAVED") return undefined;
    const receipt = opened.receipt ? [opened.receipt] : [];
    if (opened.is === "LOST") {
      await this.vault.write(receipt);
      return opened.why;
    }
    const { workspace, me } = this.settings;
    const read = await readEnvelope(opened.content, { workspace, me, other: item.other, sender: opened.sender, commitment: item.commitment });
    if (!read.ok) return read.why;
    if (read.message.kind !== "TEXT") return undefined;
    if (await this.vault.read("message", read.message.id)) return "SHOWN_BEFORE";
    await this.keep(read.message, item.other, receipt);
    return undefined;
  }
  private keep(body: BuddyPrivateBody & { kind: "TEXT" }, chat: string, more: VaultChange[] = []) {
    const kept: Kept = { id: body.id, chat, from: body.from, device: body.fromDevice, text: body.text, n: body.n };
    return this.vault.write([{ kind: "message", id: body.id, value: kept }, ...more]);
  }
}

/** For the known answers and for made-up envelopes. */
export const parts = { webcrypto, packEnvelope, readEnvelope, securityNumber, deviceNumber, Vault };
export type { BuddyPrivateSealed };
