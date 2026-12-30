/**
 * `node tests/private/break-controls.mjs [words]`: breaks each control once in the source, builds, and expects the named test to fail. A control
 * whose test still passes is not tested. The source is put back every time. In Chromium only; not while something else uses these files.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildPages } from "./build.mjs";

const here = import.meta.dirname;
const web = resolve(here, "../..");
const L = "src/lib/buddy/private";
const OLM = `${L}/olm.ts`;
const UNIT = "unit";
const breaks = [
  ["1 wall: requests to devices may leave", OLM, "      default:\n        this.refused", "      case RequestType.ToDevice:\n        answer = await routes.signatures(body);\n        break;\n      default:\n        this.refused", "asks for the signing keys"],
  ["2 a refused request is not marked as sent", OLM, "    if (!request.id) return;", "    if (!request.id || request.type >= 3) return;", "asks for the signing keys"],
  ["3 own keys are not checked", OLM, "this.ownKeysFalse = ![own.main, own.selfSigning, own.userSigning].every((key, at) => isOnly(given[at], key));", "this.ownKeysFalse = false;", "nine kinds of false answers"],
  ["4 only the main key is checked", OLM, "[own.main, own.selfSigning, own.userSigning].every(", "[own.main].every(", "nine kinds of false answers"],
  ["5 missing own keys are let through", OLM, "if (nothing && !own.sent) return;", "if (nothing) return;", "nine kinds of false answers"],
  ["6 a second key beside the right one is let through", OLM, "return entries.length === 1 && entries[0][0]", "return entries.length > 0 && entries[0][0]", "nine kinds of false answers"],
  ["7 own keys that nobody asked for are not checked", OLM, "if (nothing && !Object.hasOwn(asked.device_keys ?? {}, me) && !answer.device_keys?.[me]) return;", "if (!Object.hasOwn(asked.device_keys ?? {}, me)) return;", "nobody asked for"],
  ["8 the library gets the answer before the check", OLM, "        answer = await routes.query(body);\n", "        answer = await routes.query(body);\n        if (request.id) await this.machine.markRequestAsSent(request.id, request.type, JSON.stringify(answer));\n", "nine kinds of false answers"],
  ["9 a stopped device goes on sealing", OLM, 'if (this.ownKeysFalse) throw new PrivateProblem("OWN_KEYS");\n    const { own }', "const { own }", "nine kinds of false answers"],
  ["10 the pin is not checked", OLM, 'if (check === "CHANGED") throw', 'if (check === "DIFFERS" && check !== check) throw', "the pin alone stops it"],
  ["11 the library's warnings are not read", OLM, 'if (isFlagged(identity)) throw', "if (false) throw", "after comparing, only comparing"],
  ["12 'They don't match' does not stop", OLM, 'if (check === "DIFFERS") throw', "if (false) throw", "they don't match"],
  ["13 no look at the sender before opening", OLM, "if (!sender?.isCrossSignedByOwner()) return", "if (sender && !sender.isCrossSignedByOwner()) return", "a swapped sender is held", [["device = sender.deviceId.toString();", 'device = sender?.deviceId.toString() ?? "";']]],
  ["14 the keys of the senders are not fetched first", OLM, "if (copies.length) await this.fetchKeys(", "if (false) await this.fetchKeys(", "both ways, reload"],
  ["15 our own look at the signature, sealing", OLM, "if (!device?.isCrossSignedByOwner()) throw", "if (!device) throw", "has not signed gets nothing"],
  ["16 opens from unsigned devices", OLM, "TrustRequirement.CrossSigned)", "TrustRequirement.Untrusted)", "has not signed gets nothing"],
  ["17 seals for all devices", OLM, "this.lib.CollectStrategy.identityBasedStrategy()", "this.lib.CollectStrategy.allDevices()", "has not signed gets nothing"],
  ["18 one bad device, and the others still get theirs", OLM, "      for (const target of targets) await this.signedDevice(target);\n", "", "has not signed gets nothing"],
  ["19 key requests stay on", OLM, "    machine.roomKeyRequestsEnabled = false;\n", "", "key requests and forwarding are off"],
  ["20 forwarding stays on", OLM, "    machine.roomKeyForwardingEnabled = false;\n", "", "key requests and forwarding are off"],
  ["21 anything is given to the library", OLM, "  return checked.success ? checked.data : null;", "  return checked.success ? checked.data : ((given ?? {}) as BuddyPrivateCopy);", "never reaches the library", [["=== copy.sender_key);", "=== copy.sender_key || true);"]]],
  ["22 every type of event is shown", OLM, "if (inner.type !== EVENT_TYPE || !proven)", "if (!proven)", "an encrypted verification event"],
  ["23 approving does not compare the keys", OLM, "if (!device || !sameKeys(keysOf(device), compared.keys))", "if (!device)", "the number of a new device"],
  ["24 joining does not compare the identity", OLM, "|| masterKeyOf(identity) !== compared.identityKey) throw", ") throw", "joins only with the keys"],
  ["25 any key can be accepted", OLM, "|| isOwn(identity) || masterKeyOf(identity) !== key) throw", "|| isOwn(identity)) throw", "until the person decides"],
  ["26 a second try makes another identity", OLM, "bootstrapCrossSigning(!before)", "bootstrapCrossSigning(true)", "lost its answer"],
  ["27 closing leaves the queue running", OLM, "    await this.mustHold();\n    try {\n      return await work();\n    } finally {\n      await this.mustHold();\n    }", "    return work();", "once closed"],
  ["28 whoever compared may go on without comparing", `${L}/pins.ts`, "if (pin?.comparedAt || pin?.differedAt) throw", "if (pin?.differedAt) throw", "after comparing, only comparing"],
  ["29 ... or after 'They don't match'", `${L}/pins.ts`, "if (pin?.comparedAt || pin?.differedAt) throw", "if (pin?.comparedAt) throw", "they don't match"],
  ["30 the commitment is not checked", `${L}/envelope.ts`, "if (!(await commitmentFits(sealed, expected.commitment))) return", "if (false) return", "an envelope that doesn't fit"],
  ["31 workspace, sender, device and chat are not compared", `${L}/envelope.ts`, "if (!belongsHere(head.data, expected)) return", "if (false) return", "an envelope that doesn't fit"],
  ["32 no padding", `${L}/envelope.ts`, 'content.pad = " ".repeat(size - length);', "", "the length on the wire"],
  ["33 fields nobody knows are taken", "../../packages/shared/src/buddy-private-envelope.ts", 'z.strictObject({ ...common, kind: z.literal("TEXT")', 'z.object({ ...common, kind: z.literal("TEXT")', "an envelope that doesn't fit"],
  ["34 the store key ignores the server's half", `${L}/vault.ts`, "const secret = held ?? (await newSecret());", "const secret = held ?? (await newSecret());\n      share = new Uint8Array(32);", "open only with both halves"],
  ["35 a wrong half is not noticed", `${L}/vault.ts`, 'if (ok !== CHECK.value) throw new PrivateProblem("WRONG_SHARE");', "", "open only with both halves"],
  ["36 a row is not bound to its place", `${L}/vault.ts`, "openBytes(this.sealKey, iv, utf8(JSON.stringify([kind, name]))", "openBytes(this.sealKey, iv, utf8(\"\")", "a row that was changed, moved", [["sealBytes(this.sealKey, iv, utf8(JSON.stringify([kind, name]))", "sealBytes(this.sealKey, iv, utf8(\"\")"]]],
  ["37 names in the clear", `${L}/vault.ts`, "return toBase64(await hmac(this.nameKey, utf8(JSON.stringify([kind, id]))));", "return id;", "ours names nobody"],
  ["38 a lost store is replaced by an empty one", `${L}/vault.ts`, "options.create ?? false);", "true);", "cleared browser data"],
  ["39 a failed write leaves half of it", `${L}/vault.ts`, "      transaction.abort();\n      await done.catch", "      await done.catch", "several changes are one"],
  ["40 the secret half can be exported", `${L}/webcrypto.ts`, 'crypto.subtle.importKey("raw", bytes, "HKDF", false,', 'crypto.subtle.importKey("raw", bytes, "HKDF", true,', "can't be exported"],
  ["41 the lock is always given", `${L}/tab.ts`, "        resolve(null);\n        return undefined;", "        resolve(() => undefined);\n        return undefined;", "the second waits"],
  ["42 the number has no workspace and person in it", `${L}/number.ts`, "JSON.stringify(parts)", "JSON.stringify([parts.at(-1)])", "the security number: the same"],
  ["43 the message is confirmed although it was not saved", OLM, "        await done(copy, received);", "        void done(copy, received);", "a crash between opening and saving"],
  ["44 the library is loaded with the page", "tests/private/pages/main.ts", 'import type { Settings } from "./chat";', 'import type { Settings } from "./chat";\nimport { Olm } from "../../../src/lib/buddy/private/olm";\nimport * as all from "@matrix-org/matrix-sdk-crypto-wasm";\nObject.assign(window, { Olm, all });', "nothing is loaded before the button"],
  ["45 the app loads the library at the start", "src/main.tsx", null, 'import * as everything from "@matrix-org/matrix-sdk-crypto-wasm";\nObject.assign(window, { everything });\n', "in no file that the app loads", [], "app"],
  ["46 another file imports the library", `${L}/number.ts`, null, 'import "@matrix-org/matrix-sdk-crypto-wasm";\n', "only olm.ts imports it", [], UNIT],
  ["47 a call that nobody looked at", OLM, "  close() {\n", "  close() {\n    this.machine.exportRoomKeys(() => true);\n", "uses the allowed calls", [], UNIT],
  ["48 another person's identity is verified", OLM, "if (identity.identityNeedsUserApproval()) await identity.pinCurrentMasterKey();", "await identity.verify();\n      if (identity.identityNeedsUserApproval()) await identity.pinCurrentMasterKey();", "uses the allowed calls", [], UNIT],
  ["49 a call behind `any`", OLM, "  close() {\n", "  close() {\n    (this.machine as any).exportCrossSigningKeys();\n", "hides nothing", [], UNIT],
  ["50 the policy of the page is changed", "nginx.conf.template", "script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'", "the policy of the page", [], UNIT],
  ["51 another version", "package.json", '"@matrix-org/matrix-sdk-crypto-wasm": "19.3.1"', '"@matrix-org/matrix-sdk-crypto-wasm": "^19.3.1"', "at one exact version", [], UNIT],
  ["52 work that ended after the end still gives something out", OLM, "    } finally {\n      await this.mustHold();\n    }", "    } finally {\n      // nothing\n    }", "closed in the middle"],
  ["53 a text is handed out after the end", OLM, "        this.mustBeOpen();\n        await done(", "        await done(", "closed in the middle", [["    } finally {\n      await this.mustHold();\n    }", "    } finally {\n      // nothing\n    }"]]],
  ["54 the browser is not asked for the lock", OLM, "if (!this.closed && !(await this.settings.holdsTab())) this.close();", "", "a frozen tab"],
  ["55 a tab believes itself", `${L}/tab.ts`, "return mine && now !== undefined && now === me;", "return mine;", "a frozen tab"],
  ["56 rounds run beside each other", OLM, "this.rounds.then(async () => {", "Promise.resolve().then(async () => {", "two rounds at once"],
  ["57 a missing row counts as nothing written down", `${L}/trust.ts`, 'if (!row) throw new PrivateProblem("DAMAGED");', "if (!row) return { pins: [] };", "rows taken out"],
  ["58 the keys of the device are not compared", OLM, "else if (!sameKeys(device, keys)) throw", "else if (!keys) throw", "library's store alone is gone"],
  ["59 the server may add to a copy", "../../packages/shared/src/buddy-private-envelope.ts", 'z.strictObject({\n  algorithm: z.literal("m.olm', 'z.looseObject({\n  algorithm: z.literal("m.olm', "only exactly a sealed copy"],
  ["60 more than one entry in a copy", "../../packages/shared/src/buddy-private-envelope.ts", ".refine((entries) => Object.keys(entries).length === 1)", ".refine((entries) => Object.keys(entries).length > 0)", "only exactly a sealed copy"],
  ["61 a copy has no largest size", "../../packages/shared/src/buddy-private-envelope.ts", ".max(BUDDY_PRIVATE_ENVELOPE.copyBodyMax)", "", "only exactly a sealed copy"],
  ["62 'They don't match' waits in the queue", OLM, "return this.whileHeld(() => this.pins.differs(", "return this.one(() => this.pins.differs(", "counts at once"],
  ["63 a copy goes out although somebody said it meanwhile", OLM, "for (const person of new Set(targets.map((one) => one.person))) await this.mayUse(person);", "", "counts at once"],
  ["64 a saved copy is not recognised", OLM, 'if (await this.settings.vault.read(receipt.kind, receipt.id)) return { is: "SAVED" };', "", "saved, but the server"],
  ["65 a name may stand twice in a body", `${L}/envelope.ts`, "&& JSON.stringify(parsed) !== sealed.body) return", "&& !parsed) return", "says a name twice"],
  ["66 a library that didn't load has no code", OLM, '  } catch {\n    throw new PrivateProblem("NOT_LOADED");\n  }', "  } catch (error) {\n    throw error;\n  }", "doesn't load"],
  ["67 an older decision undoes a later 'They don't match'", OLM, 'if (this.differed.get(person) !== before) throw new PrivateProblem("NUMBERS_DIFFER", { person });', "", "an older 'matches'"],
  ["68 'They don't match' is not counted", OLM, "    this.differed.set(person, (this.differed.get(person) ?? 0) + 1);\n", "", "an older 'matches'"],
  ["69 an older 'Go on without comparing' is not asked", `${L}/pins.ts`, "    return this.write(person, (pin) => {\n      mayStill();\n      if (", "    return this.write(person, (pin) => {\n      if (", "an older 'accept'"],
  ["70 trust is written over whatever is there", `${L}/trust.ts`, "value: after, seen }", "value: after }", "froze after it read the row"],
  ["71 a row is written although it was changed", `${L}/vault.ts`, "if (isStill(now.result, seen)) {", "if (now) {", "froze after it read the row"],
  ["72 no question for the lock between reading and writing", `${L}/trust.ts`, "    await this.mustHold();\n", "", "froze before it read the row"],
  ["73 a change that came too late is dropped", `${L}/trust.ts`, "if (error instanceof RowChanged) return false;", "if (error instanceof RowChanged) return true;", "reads again"],
  ["74 a changed row stops only its own change", `${L}/vault.ts`, "          transaction.abort();\n        };", "        };", "a change that names what was read"],
  ["75 a spoilt store of the library has no code", OLM, '    } catch {\n      // Our own store has opened with the same two halves, so it isn\'t the key: the library\'s store is spoilt.\n      throw new PrivateProblem("DAMAGED");\n    }', "    } catch (error) {\n      throw error;\n    }", "has the code DAMAGED"],
  ["76 a page asks for its name after it got the lock", `${L}/tab.ts`, "      mine = true;\n", "      mine = true;\n      const late = holder(name);\n", "froze as it got the lock", [["        const now = await holder(name);\n        return mine && now !== undefined && now === me;", "        const now = await holder(name);\n        return mine && now !== undefined && now === (await late);"]]],
  ["77 rows are numbered without looking: a message twice", `${L}/order.ts`, 'if (!gap) return { is: "KNOWN", row,', 'if (!gap) return { is: "LATE", row,', "writes what it likes"],
  ["78 the id alone says that a message was here", `${L}/rows.ts`, "name(one.other, one.from, one.device, one.id),", 'one.is === "TEXT" ? name(one.id) : name(one.other, one.from, one.device, one.id),', "writes what it likes", [['message: (one: Pick<KeptMessage, "other" | "from" | "device" | "id">)', 'message: (one: Pick<KeptMessage, "other" | "from" | "device" | "id"> & { is?: string })']]],
  ["80 the server's chat is believed", `${L}/receiving.ts`, "const read = await readEnvelope(received.content, { workspace: s.workspace, me: s.me, other, sender,", "const read = await readEnvelope(received.content, { workspace: s.workspace, me: s.me, other: sender.person, sender,", "a wrong chat"],
  ["81 the last look before the request is missing", `${L}/sending.ts`, "      await this.mayLeave(item);\n      await this.s.olm.mustHold();\n", "", "a refused token"],
  ["82 the last look is made once, not before a second try", `${L}/api.ts`, "      return read(await once(method, path, data, before));\n    } catch (error) {\n      throw isOfRequest", "      return read(await once(method, path, data));\n    } catch (error) {\n      throw isOfRequest", "a refused token"],
  ["83 'They don't match' doesn't stop what is finished", `${L}/sending.ts`, 'if (this.differed.has(item.other)) throw new PrivateProblem("NUMBERS_DIFFER");', "", "on its way out", [["      if (!item.rowSaysLeft) throw new Error(\"stopped meanwhile\");\n", ""]]],
  ["84 a changed identity goes on by itself", `${L}/sending.ts`, "if (!item || queue.why || this.s.ended) {", "if (!item || this.s.ended) {", "a changed identity while", [["if (item.key !== contact.key) throw new Stop(\"IDENTITY_CHANGED\");", "item.key = contact.key;"]]],
  ["85 devices of a third person are left out, not refused", `${L}/sending.ts`, 'if (named.some((one) => one.person !== me && one.person !== other)) throw new Stop("UNCONFIRMED_DEVICE");', "named.splice(0, named.length, ...named.filter((one) => one.person === me || one.person === other));", "did not sign"],
  ["86 a list that always changes is followed for ever", `${L}/sending.ts`, "if (!changed || lists === LISTS) throw error;", "if (!changed) throw error;", "not followed for ever"],
  ["87 a finished request isn't written down", `${L}/sending.ts`, "hash: packed?.hash ?? out!.hash, open, waits", "hash: packed?.hash ?? out!.hash, open: null, waits", "the tab ends before"],
  ["88 a repair each time", `${L}/receiving.ts`, "due = !(held && now - (held as RepairRow).at < HOUR_MS);", "due = Boolean(held) || !held;", "repaired once an hour"],
  ["89 a silent copy is answered with another silent one", `${L}/receiving.ts`, 'if (received.why === "NOT_OPENED" && !item.silent)', 'if (received.why === "NOT_OPENED")', "repaired once an hour"],
  ["90 confirmed before it is saved", `${L}/receiving.ts`, "if (received.is !== \"SAVED\") await this.save(copy, received, news);\n        ready.push(copy.item.id);", "ready.push(copy.item.id);\n        await this.confirm(ready);\n        if (received.is !== \"SAVED\") await this.save(copy, received, news);", "database stays broken"],
  ["91 what is held is confirmed", `${L}/receiving.ts`, "          waiting.push({ ...copy, why: received.why });\n          return;", "          waiting.push({ ...copy, why: received.why });\n          ready.push(copy.item.id);\n          return;", "a changed identity while"],
  ["92 a copy after a held one is opened in the same round", OLM, 'if (received.is === "HELD") held.set(deviceOf(copy), received);', "", "60 copies wait"],
  ["93 a list that doesn't go on is read for ever", `${L}/receiving.ts`, "const goesOn = isId(last) && (!after || BigInt(last!) > BigInt(after));", "const goesOn = isId(last);", "a list that never ends", [["const PAGES = 60;", "const PAGES = 1e9;"]]],
  ["94 a broken item stops its page", `${L}/receiving.ts`, "page.items.filter(isItem);\n      if", "page.items;\n      if", "a list that never ends"],
  ["95 no time limit", `${L}/api.ts`, "return await Promise.race([work(cut.signal), late]);", "late.catch(() => undefined);\n    return await work(new AbortController().signal);", "over after the limit", [], "tests/unit/buddy-private-api.test.ts"],
  ["96 the client sends it again by itself", `${L}/api.ts`, "signal, _retry: true }", "signal }", "asks right before each try", [], "tests/unit/buddy-private-api.test.ts"],
  ["97 sent as whoever is signed in", `${L}/api.ts`, "if (tokenSubject(currentAccessToken()) !== me) throw new PrivateRefusal(OTHER_PERSON);", "", "never as another person", [], "tests/unit/buddy-private-api.test.ts"],
  ["98 the client's own error goes on", `${L}/api.ts`, "      throw isOfRequest(error) ? refusalOf(error) : error;", "      throw error;", "nothing of what was sent", [["if (refusal.status !== 401) throw refusal;", "if (refusal.status !== 401) throw error;"]], "tests/unit/buddy-private-api.test.ts"],
  ["99 signing out drops it only after the server's answer", "src/lib/sign-out.ts", '  dropAtOnce();\n  // Also', "  // Also", "in the same step", [["  steps.clearLocal();", "  dropAtOnce();\n  steps.clearLocal();"]], "tests/unit/sign-out.test.ts"],
  ["100 the ended session keeps it", "src/components/SessionEndedDialog.tsx", "dropAtOnce();", "", "clears every loaded answer", [], "tests/unit/session-ended-clears-cache.test.ts"],
  ["101 the dot loads the engine", `${L}/unread.ts`, null, 'import "./engine";\n', "loads the engine with it", [], "tests/unit/buddy-private-dot.test.ts"],
  ["102 a joining device makes an identity on the server's word", `${L}/engine.ts`, "if (!note.joining) {", "if (!get().server?.hasIdentity) {", "makes no identity"],
  ["103 a store that is gone is made anew", `${L}/engine.ts`, "{ create: Boolean(device.make), device: device.id }", "{ create: true }", "browser's data is gone", [['if (note?.id !== device.id) throw new PrivateProblem("NO_STORE");', 'if (note && note.id !== device.id) throw new PrivateProblem("NO_STORE");'], ["await begun(session, alive, note);", "await begun(session, alive, note ?? { id: device.id, joining: false });"]]],
  ["104 a fault of the database is not tried again", `${L}/rows.ts`, "const TRIES = 3;", "const TRIES = 1;", "database fails once"],
  ["105 the gate opens it again after signing out", "src/components/buddy/private/PrivateGate.tsx", "  }, [userId]);", "  }, [userId, phase]);", "doesn't open it again", [], "tests/unit/buddy-private-gate.test.ts"],
  ["106 somebody without devices has removed them", `${L}/receiving.ts`, 'answer.devices.length ? ["REMOVED", "STARTED_AGAIN"] : ["STARTED_AGAIN"]', '["REMOVED", "STARTED_AGAIN"]', "looks like one without devices"],
  ["79 anybody may delete", `${L}/receiving.ts`, "one.from === message.from && one.id === message.deletes", "one.id === message.deletes", "deletes what somebody else wrote"],
  ["107 the server's list says whose chat it is", `${L}/session.ts`, "const person = owner?.person ?? `former-${view.id}`;", "const person = view.person.id;", "a number that the server gives"],
  ["108 the person of a call is not looked at", `${L}/engine.ts`, "if (viewOf(chatId).person.id !== userId || session.unlisted.has(chatId)) throw", "if (session.unlisted.has(chatId)) throw", "a call for another person"],
  ["109 the chat that was opened may be anybody's", `${L}/session.ts`, "if (view.person.id !== person || (this.personOf(view.id) ?? person) !== person) throw", "if (false) throw", "the answer has to be the chat of the person"],
  ["110 another name is not said", `${L}/session.ts`, "contact && nameBefore && nameBefore !== view.person.name", "contact && nameBefore && !contact", "another name for the same chat"],
  ["111 a refusal frees the number", `${L}/sending.ts`, "if (!item.maybeSent) return { out: { ...out, open: null, n:", "if (body) return { out: { ...out, open: null, n:", "delivered, and refused all the same"],
  ["112 what was given up is not said", `${L}/sending.ts`, "const gaveUp = out?.gaveUp?.length ? { gaveUp: out.gaveUp } : {};", "const gaveUp = {};", "an honest refusal, given up"],
  ["113 what was given up is shown when it comes", `${L}/receiving.ts`, "const gaveItUp = (row as InRow | undefined)?.gaveUp?.includes(n) ?? false;", "const gaveItUp = false;", "comes late has no text"],
  ["114 another text under a known number is dropped without a word", `${L}/receiving.ts`, "    if (isStrange) {", "    if (isStrange && !s) {", "the same number or id for another text"],
  ["115 a finished request goes to a device that is gone", `${L}/sending.ts`, "if (!item.written || !(await this.stillFits(item))) await", "if (!item.written) await", "a device that was removed since", [["      await this.mayLeave(item);\n      await this.s.olm.mustHold();\n", "      await this.s.olm.mustHold();\n"]]],
  ["116 a finished request goes to an identity that was refused", `${L}/sending.ts`, "if (!item.written || !(await this.stillFits(item))) await", "if (!item.written) await", "a finished request for an identity", [["      await this.mayLeave(item);\n      await this.s.olm.mustHold();\n", "      await this.s.olm.mustHold();\n"]]],
  ["117 a reload forgets that it was stopped", `${L}/sending.ts`, "? { ...out.open, why, left: item.maybeSent } : out.open;", "? { ...out.open, left: item.maybeSent } : out.open;", "refused, and the server would take it by now", [["{ ...changed.out, why: queue.why }", "changed.out"]]],
  ["118 discarding one sends the next", `${L}/sending.ts`, "if (!queue.items.some(isShown)) queue.why = null;", "queue.why = null;", "discarding the first one", [["if (item.key !== contact.key) throw new Stop(\"IDENTITY_CHANGED\");", "item.key = contact.key;"]]],
  ["119 'They don't match' leaves the queue going", `${L}/sending.ts`, "if (queue) this.stop(queue, \"NUMBERS_DIFFER\");", "", "a finished request for an identity"],
  ["120 a set-up goes on for whoever has signed in since", `${L}/engine.ts`, "const isSame = () => me === user && useAuthStore.getState().user?.id === user;", "const isSame = () => true;", "in the middle of the set-up|has set up meanwhile"],
  ["121 a late removal ends the session of another person", `${L}/engine.ts`, "  if (!alive()) return;\n  if (id === server.hereId) {", "  if (id === server.hereId) {", "comes after another person has signed in"],
  ["122 what is being opened stays open after signing out", `${L}/engine.ts`, "for (const close of closing) close();", "", "the half of the key is on its way"],
  ["125 no time limit for the library", `${L}/olm.ts`, "return await Promise.race([loading, late]);", "late.catch(() => undefined);\n    return await loading;", "the library never comes"],
  ["127 only the first page of what was removed", `${L}/receiving.ts`, "removedAfter = page.removedNext ?? undefined;", "removedAfter = undefined;", "removed by the workspace: a line"],
  ["128 the messages of somebody who was erased are not found", `${L}/session.ts`, "JSON.stringify([this.personOf(chatId), messageId])", "JSON.stringify([this.chats.find((chat) => chat.id === chatId && chat.person.active)?.person.id, messageId])", "the other person was erased"],
  ["129 old messages stay when it is opened", `${L}/engine.ts`, "  await ask(alive, session.clearOld(state));\n", "", "keeps messages for a number of days"],
  ["130 old messages stay while it is open", `${L}/receiving.ts`, "      .then(() => this.s.daily())\n", "", "older ones go once a day"],
  ["131 a new message counts as read after the old ones went", `${L}/session.ts`, "      this.last = Math.max(this.last, row.got);\n    } else", "    } else", "keeps messages for a number of days"],
  ["132 the stores of a removed device stay", `${L}/engine.ts`, "const removed = device !== null && !state.devices.some((one) => one.id === device);", "const removed = false;", "while this browser was closed"],
  ["134 copies without a chat are not said", `${L}/receiving.ts`, "          strays = true;\n", "", "for a chat that nobody knows"],
  ["135 a round without an end", `${L}/receiving.ts`, "const PAGES = 60;", "const PAGES = 600;", "pages without end"],
  ["136 a line for each strange copy", `${L}/receiving.ts`, "const last = one.is === \"STRANGE\" ?", "const last = one.is === \"LOST\" ?", "pages without end"],
  ["138 a screen that throws stops what goes on", `${L}/session.ts`, "    } catch {\n      // The next one draws everything again.\n    }", "    } finally {\n      // nothing\n    }", "a screen that throws"],
  ["139 more people in one request than it may have", `${L}/engine.ts`, "const atOnce = BUDDY_PRIVATE_LIMITS.libraryPeopleMax - 1;", "const atOnce = 1e9;", "more than 250 chats"],
  ["141 one's own full device counts as theirs", `${L}/sending.ts`, "const theirs = leftOut.filter(({ person }) => person === item.other).length;", "const theirs = leftOut.length;", "takes no more is not counted"],
  ["123 an answer of any form is taken", `${L}/answers.ts`, "    if (!read.success) throw new PrivateRefusal(NO_ANSWER);\n    return read.data as T;", "    return (read.success ? read.data : given) as T;", "of another form is no answer", [], "tests/unit/buddy-private-api.test.ts"],
  ["124 any wait is taken", `${L}/refusal.ts`, "Math.min(Math.max(seconds * 1000, WAIT_MS.min), WAIT_MS.max)", "seconds * 1000", "has a limit in both directions", [], "tests/unit/buddy-private-api.test.ts"],
  ["126 earlier messages are not said", `${L}/order.ts`, "      if (first) lines.push(first);\n", "", "one line says that there are earlier ones", [], "tests/unit/buddy-private-order.test.ts"],
  ["133 what crossed is not said", `${L}/order.ts`, "if (message.seen && one) line.crossed", "if (message.seen && one && !line) line.crossed", "says what its writer had", [], "tests/unit/buddy-private-order.test.ts"],
  ["140 what was given up seems to be missing", `${L}/order.ts`, "filter((gap) => !gap.before && isOpen(gap, row))", "filter((gap) => !gap.before)", "gave up is not missing", [], "tests/unit/buddy-private-order.test.ts"],
  ["137 a number that nobody keeps stays in the menu", `${L}/unread.ts`, "if (count !== null || counting)", "if (count !== null)", "doesn't count any more", [], "tests/unit/buddy-private-dot.test.ts"],
  ["142 an answer for somebody who has signed out", `${L}/unread.ts`, "state.me.id === me && isStill(me)", "state.me.id === me", "after somebody else has signed in", [], "tests/unit/buddy-private-dot.test.ts"],
  ["143 a full browser is tried again and again", `${L}/sending.ts`, 'error.name === "QuotaExceededError"', "false", "no space left in this browser"],
  ["144 'check again' believes what it had", `${L}/engine.ts`, "    await session.olm.fetchKeys([]);\n  } catch (error) {", "    await Promise.resolve();\n  } catch (error) {", "a false key of one's own: stopped"],
  ["145 the id at the server is not held against the one in the text", `${L}/receiving.ts`, " && (read.ok ? read.message : read.head).id === item.messageId) {", ") {", "one id in the text and another"],
  ["146 a text that waits is in memory alone", `${L}/sending.ts`, "if (isShown(item)) this.note(queue, item).catch(() => undefined);", "", "after each single writing|several that wait", [["    if (!item.noted) await this.note(queue, item);\n", ""], [" && (!isShown(item) || Boolean(out?.waits?.some(({ id }) => id === item.id)))", ""], ["      if (!item.written) await this.note(queue, item);\n", ""]]],
  ["147 it is written down only after the keys were asked for", `${L}/sending.ts`, "if (isShown(item)) this.note(queue, item).catch(() => undefined);", "", "a reload while the server is silent", [["    if (!item.noted) await this.note(queue, item);\n    await s.olm.fetchKeys([other]);\n", "    await s.olm.fetchKeys([other]);\n    if (!item.noted) await this.note(queue, item);\n"]]],
  ["148 a text that got its number goes on waiting as well: sent twice", `${L}/sending.ts`, "open, waits: without(out, item) } };", "open } };", "a reload while the server is silent"],
  ["149 a discarded text stays in the store", `${L}/sending.ts`, "{ out: { ...out, waits: without(out, item) } }", "{ out }", "several that wait"],
  ["150 a reload forgets why a text that waits was stopped", `${L}/sending.ts`, "{ ...changed.out, why: queue.why }", "changed.out", "stopped before it had a number"],
  ["151 a text that waits forgets to whom it was written", `${L}/sending.ts`, "      item.key ??= await this.s.olm.pinned(other);\n", "", "written before the keys were known again"],
  ["152 back online only sends", `${L}/engine.ts`, "    now?.sending.hurry();\n    quietly(changed());\n", "    now?.sending.hurry();\n", "back online"],
  ["153 nobody to send to stops at once", `${L}/sending.ts`, "const AWAY = [2_000, 4_000, 8_000, 15_000];", "const AWAY: number[] = [];", "has no device for a moment|comes back with the same identity"],
  ["154 a changed identity behind 'nobody to send to' is not said", `${L}/sending.ts`, "const why = this.whyNow(queue);", "const { why } = queue;\n    if (!queue) this.whyNow(queue);", "no device for long"],
  ["155 one-time keys for ever", OLM, "const FALSE_COUNTS = 3;", "const FALSE_COUNTS = 1e9;", "doesn't make keys for ever"],
  ["156 what was typed meanwhile goes with what was sent", "src/components/buddy/private/StartAgain.tsx", "now === value ? \"\" : now", "now !== null ? \"\" : now", "typed while the first request ran", [], "tests/unit/buddy-private-screens.test.ts"],
  ["157 a password stands in the field for a code", "src/components/buddy/private/StartAgain.tsx", "turnsToCode || now === value", "now === value", "never shown in the field for a code", [], "tests/unit/buddy-private-screens.test.ts"],
  ["158 two ways into the chats at once", `${L}/engine.ts`, "const mine = session.entering.then(() => ", "const mine = Promise.resolve().then(() => ", "at the same moment"],
  ["159 a number that never left is lost", `${L}/sending.ts`, "open: null, n: body.n - 1, hash: body.prev }", "open: null }", "one that never left gives its number back"],
  ["160 it leaves while the row says that it never did", `${L}/sending.ts`, "      if (!item.rowSaysLeft) await this.noteLeaving(queue, item);\n", "", "is made good before the message leaves|nothing leaves", [["      if (!item.rowSaysLeft) throw new Error(\"stopped meanwhile\");\n", ""]]]
];

const node = (file, args, cwd) => spawnSync(process.execPath, [resolve(web, "../../node_modules", file), ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
const wanted = process.argv.slice(2).join(" ");
let bad = 0;
for (const [name, file, from, to, test, more = [], how] of breaks) {
  if (wanted && !new RegExp(wanted).test(name)) continue;
  const place = resolve(web, file);
  const before = readFileSync(place, "utf8");
  const crlf = before.includes("\r\n");
  let changed = before.replaceAll("\r\n", "\n");
  const missing = [];
  for (const [a, b] of from === null ? [] : [[from, to], ...more]) {
    if (changed.split(a).length !== 2) missing.push(a);
    changed = changed.replace(a, () => b);
  }
  if (from === null) changed = to + changed;
  let result;
  if (missing.length) result = `the place was not found once: ${missing[0]}`;
  else
    try {
      writeFileSync(place, crlf ? changed.replaceAll("\n", "\r\n") : changed);
      if (how === UNIT || how?.startsWith("tests/unit/")) {
        const { stdout } = node("vitest/vitest.mjs", ["run", "--config", "vitest.config.ts", how === UNIT ? "tests/unit/buddy-private-library.test.ts" : how, "-t", test], web);
        result = / failed/.test(stdout) ? "seen" : "NOT SEEN";
      } else {
        if (file.includes("shared")) node("typescript/bin/tsc", ["-p", "../../packages/shared/tsconfig.json"], web);
        if (how === "app") (await import("./build.mjs")).build();
        else buildPages();
        const { stdout } = node("@playwright/test/cli.js", ["test", "--project=chromium", "--reporter=line", "-g", test], here);
        result = /\d+ failed/.test(stdout) ? "seen" : /\d+ passed/.test(stdout) ? "NOT SEEN" : `UNCLEAR ${stdout.slice(-300)}`;
      }
    } catch (error) {
      result = `UNCLEAR ${String(error.stderr || error).slice(0, 300)}`;
    } finally {
      writeFileSync(place, before);
    }
  if (result !== "seen") bad++;
  console.log(`${result === "seen" ? "ok" : "!!"} ${name} -> ${result} (${test})`);
}
node("typescript/bin/tsc", ["-p", "../../packages/shared/tsconfig.json"], web);
(await import("./build.mjs")).build();
process.exitCode = bad ? 1 : 0;
