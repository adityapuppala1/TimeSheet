# Buddy Chat: Private chat

Two colleagues write to each other, and the server stores and passes on only text it can't open. Off by default, and a trial until an outside
team has reviewed it.

- **State:** being built since 2026-12-30, steps 1 to 13. The library was tried on 2026-12-29 (trial record and code: `.superpowers/tracker/private-chat-later/`, not in the repository).
- **Pictures:** `.superpowers/tracker/buddy-chat-mocks/priv-01` to `priv-14` (source `private-chat.html`). Words on screens come from there.
- **Design it belongs to:** `../specs/2026-12-26-buddy-chat-and-next-modules.md` and `../specs/2026-12-26-buddy-chat-architecture.md`. Where they differ (library, own tables), this plan counts.
- **Built on:** the branch that holds everything else up to the migrations `20270320100000` (tenant) and `20270320110000` (control). An installation skips migrations when its newest one is applied already, so new ones need higher numbers.
- **(owner)** marks what the owner decided. Everything else was decided in this plan. "New" marks files that don't exist yet.

Contents: 1 What we promise. 2 When it may run. 3 The library. 4 Devices. 5 Keys of other people. 6 Messages. 7 The rest of Buddy Chat.
8 Reports. 9 Records. 10 Data, routes, limits. 11 Threats and open risks. 12 Build steps. 13 Outside review and real use. 14 Questions for the owner.

---

# 1. What we promise

**The sentence on the screens:** "Private chat is built so that only your devices and the other person's devices can open these messages.
TimeSphere's server passes them on, and gets the text only of a message that somebody reports."

**Always beside it at set-up:**

1. "In a browser, the server also delivers the app itself. Somebody who controls the server could deliver a changed app that reads your
   messages. Private chat protects against people who read the database or the backups, not against that."
2. "Private chat may be used for real only after an independent outside team has reviewed it."
3. "Until you compare security numbers with a person, a server that cheats could read that chat."
4. "Anyone who can use your device while it is unlocked and signed in can read the messages on it."

**On every private screen during the trial:** "Trial. Not reviewed. Don't write anything secret."

**Never on a screen, in the manual or in advertising:** "end-to-end", "secure chat", "nobody can read", "can't be read". A normal chat never gets a
lock; its details say "Protected on the server. Your workspace's rules decide who can read it." Texts call a person "they".

**Not in this phase:** groups, files and voice, edits, reactions, read marks, typing, pins, forwarding, threads, search in private chats, history on
a new device, recovery keys, backup of keys, QR scanning, a public key log, an extra PIN, protection against future quantum computers.

---

# 2. When it may run (owner: never on a live server before the outside review)

The server decides this at every request, in one new file `services/buddy/private/mode.ts`. The browser only shows the answer.

| Mode | When | Effect |
|---|---|---|
| `OFF` | Nothing below is true | No route answers, no setting can be switched on, no byte of the library is loaded |
| `TRIAL` | `BUDDY_PRIVATE_REVIEW` is `null`, and **all** conditions of the next table hold | Works, with the trial line everywhere |
| `STOPPED` | The person has a device, and now the setting is off, the plan ended, the trial ended or is full, or the feature was pulled back | No sending, no new device. What is on a device can still be read, so the share (section 4) is still given |
| `ON` | `BUDDY_PRIVATE_REVIEW` is filled in, the plan and the workspace allow it | Works, without the trial line |

A role or an account that may not use it: closed, no share, nothing deleted.

| Condition for a trial | Why |
|---|---|
| `BUDDY_PRIVATE_TRIAL=<workspace slug>:<last day>` is set, and the day is at most 90 days ahead | One workspace, for a limited time. Any other value stops the server at start |
| `NODE_ENV` is exactly `development` (also when unset) or `test`, and `APP_ENV` is not `production` (`mayTryPrivateChat`, one function for all places). Otherwise, with the variable set, the server refuses to start (`config/production-secrets.ts`) | Live servers run that way. The UAT template does too, so a trial needs a server of its own |
| The workspace has at most 25 active employee accounts | Catches a live server that wrongly runs in development mode: there `NODE_ENV` says nothing |
| Plan, workspace setting and role allow it | As every part of Buddy Chat |

**Who can lift it.** `packages/shared/src/buddy-private.ts` (new) holds `BUDDY_PRIVATE_REVIEW: null | { by, date, commit, libraryMajor }`. Only a release of the
product can fill it: step 14, after the owner's yes and a named review. No super admin, platform admin, plan, override or variable can.
`privateChats` stays in `BUDDY_NOT_READY` until then, and `effectiveBuddySettings` lets it through only for the mode `TRIAL`. A test
fails when the constant is filled without `docs/BUDDY_PRIVATE_REVIEW.md`, or when `libraryMajor` is not the installed major version.

**Limit, in plain words:** this stops a mistake. It doesn't stop whoever runs a server: they can set a new end date, or change the code.

**If a serious fault becomes known:** a small release puts `privateChats` back into `BUDDY_NOT_READY`. That gives `STOPPED`. Servers that don't update are not reached.

---

# 3. The library

**Olm (the double ratchet, one session for each pair of devices) from `@matrix-org/matrix-sdk-crypto-wasm`, exactly 19.3.1**, Apache-2.0, 1.85 MB over
the wire, loaded only when Private chat opens. We write no cipher, key exchange or ratchet. `ts-mls` has no outside review and would leave signed
identities and storage to us; it stays the candidate for groups. Signal's library has a licence that doesn't fit.

**Against it:** four critical holes were fixed on 2026-12-17, all in verification and recovery, which we don't use. It changes often. Olm shortens its message check to
64 bits, which is accepted practice. The audit of 2022 covered its ratchet, not the parts above.

## Way A (owner)

The library can't be kept from acting on verification and secret events that a **signed device** sends *inside* the encryption: it does so while it opens
the message. So the rule is:

> Such events may reach the library. Nothing that the library wants to send to a device by itself ever leaves. We never accept a verification.

| Wall | How |
|---|---|
| 1. `pass()` in `olm.ts` | An allow-list: upload, query and claim of keys leave. Every other request is dropped, noted in `refused`, and marked as sent, so it isn't offered again |
| 2. The server | No route takes a request to a device. There is **no `POST /sessions`**. Copies travel only inside `POST /chats/:chatId/messages`, made by our own code |
| 3. No trust from the library | "Compared" comes from our own record (section 5). `isVerified()` is never read for another person |

**What this doesn't prove:** that a hostile verification event can do no harm inside the library. One made-up sequence was tried. It is open risk 1, and the reviewer's first question.

## Rules

| Rule | Why |
|---|---|
| Only `apps/web/src/lib/buddy/private/olm.ts` imports the library. A test reads the source | One place to review and to replace |
| Allowed calls: `StoreHandle.openWithKey`, `initFromStore`, `identityKeys`, `close`, `outgoingRequests`, `markRequestAsSent`, `updateTrackedUsers`, `queryKeysForUsers`, `getMissingSessions`, `bootstrapCrossSigning`, `getIdentity`, `getDevice`, `getUserDevices(user, 0)`, `encryptToDeviceEvent`, `receiveSyncChanges`, `verify` (own identity and own devices only), `pinCurrentMasterKey` | The same test holds the list |
| `roomKeyRequestsEnabled = false`, `roomKeyForwardingEnabled = false` after **every** start; quiet logger for store and machine | Both are on by default; no key in a console |
| Only events of type `m.room.encrypted` are given to it | Keeps out hostile events in the clear |
| Sending with `CollectStrategy.identityBasedStrategy()`; opening with `new DecryptionSettings(TrustRequirement.CrossSigned)` | Without that last argument it opens from **everybody** |
| `updateTrackedUsers` is followed at once by the query it asks for | Otherwise every `getIdentity` waits a full second |
| One queue for "check, then seal" and for "check, then open" | Nothing changes between check and use |
| WASM from our own address | `'wasm-unsafe-eval'` and `connect-src 'self'` are already in the CSP of `nginx.conf.template`. **No change of the CSP** |

## What the server says about yourself

One false answer about a person's **own** identity makes the library throw the private signing keys away for good. So `olm.ts` keeps the person's own three
public keys (main, self-signing, user-signing), written down at set-up or joining, and compares **every** `/keys/query` answer with them **before** the library
gets it. A key that is wrong or missing: the whole answer is dropped, Private chat stops on this device ("The server gave a security key for you that
isn't yours", priv-14), and the keys stay. An honest answer later lets it go on. Tried in Chromium, Firefox and WebKit with seven kinds of false answers: all were refused, and no key was lost.

---

# 4. Devices

A device is one browser, or one installed app, of one person in one workspace.

| Topic | Decision |
|---|---|
| Set-up | By pressing "Set up on this device" (priv-01). Never by itself. The password or a second-factor code is asked again. An account without either (single sign-on) must have signed in within the last 10 minutes |
| How many | 3 active for each person, and one more that waits. A waiting one ends after 1 day |
| Main device | The first one. It alone holds the keys that sign other devices |
| Joining (priv-05) | The new device shows 60 digits, the main device the same. "They match" is needed on **both**: the main device signs the new one, after checking that its keys are still the ones compared; the new one accepts the identity (`verify`), without which it can't send. Before that it is `WAITING` and gets nothing |
| "They don't match", on either side (owner) | The new device is **refused**: the server removes it, it deletes its stores, the event `REFUSED` is kept, and every open device of the person is told. No "go on anyway" |
| The joining number | Two halves of 30 digits, each a SHA-256 of its own over a JSON list: label, workspace, person, and the identity key (`timesphere-private-identity-v1`) or the device id with both device keys (`timesphere-private-device-v1`). **Never one hash over both**, or a cheating server could search for two that collide |
| History on a new device | None. "New devices start empty." |
| Removing | From any signed-in session of the person (priv-07). The server stops delivering, destroys its half of the storage key and tells the contacts. The browser of the removed device deletes its stores as soon as it hears of it. If it was closed, at the next opening: the id of its device lies there in the clear for that |
| Main device lost | The others go on working. Adding one needs "Start again" |
| "Start again" (priv-12) | Password again. The server removes all devices and the identity in one transaction; then set-up runs as the first time. Every contact is warned |
| Not opened for 90 days | Removed at night. The device list warns from day 60 |
| Several tabs | One tab holds the keys (Web Locks). Another shows "Private chat is open in another tab" and "Use it here" |

## What is on the device

| Topic | Decision |
|---|---|
| Two stores in IndexedDB, by workspace and person | The library's own, opened with a 32-byte key, and ours: messages, receipts of saved copies, events seen, and the row about trust (section 5), sealed one by one with AES-GCM. If the library's store alone is gone, the device's keys no longer fit: `NO_STORE`, before anything leaves |
| Storage key from two halves | A random secret as a WebCrypto key that can't be exported, and a random share from the server. HKDF-SHA256 over both, one label for each store. The server's half alone opens nothing |
| Who gets the share | Only a living session of this person, with `rememberMe` not `false`, in the browser the device was set up in (`Session.deviceId`), for a device that waits or is active. Asked again at every opening |
| When a message comes | Open, save ours together with a hash of the sealed copy, then confirm to the server. A copy whose hash is there is only confirmed again. A crash between the first two loses that message here: "This message couldn't be opened here. Ask for it again." |
| Unsent text | What is typed: in memory only. Once "Send" was pressed it lies in our sealed store, before any key is asked for, with the identity it was written to; it keeps its id and its place, and after a reload it waits as before. When it is sealed it leaves that list in the same writing, and the finished request lies in our sealed store until the server has answered or somebody discards it, also while it is stopped (section 6) |
| Whose chat a number is | Written down the first time, with the person's id. It never changes on this device. If the server names somebody else for a number later, or doesn't list it, the chat can be read and nothing can be sent. Every action of a screen names the number **and** the person that were on it. After a restore from an old backup the server may give a number to another pair: the device then refuses that chat |
| Answers of the server | Each is checked against a schema (`answers.ts`). One of another form, such as a proxy's page, counts as no answer: nothing counts as sent, as deleted or as spoilt |
| Another person signs in while the server answers | Whose requests, stores and session it is, is taken before the first wait, and asked again after every wait. A late answer does nothing |
| **Not sealed** | The internal ids of the people one writes with, in the library's own store. No names. Said on the security panel; gone with "Remove this device" |
| **Left behind** | Chromium keeps older sealed states and deleted sealed messages in its files for a while. Section 11, risk 3 |

## Special cases

| Case | What happens |
|---|---|
| Signed in without "Remember me" | No set-up: "Sign in with Remember me on your own computer to use Private chat." |
| Browser may delete data | `persist()` is asked, but Chromium and WebKit refused it in the trial. So the warning "This browser may delete your messages when it closes" and "Set up anyway". A private window can't be recognised, and nothing is claimed about it |
| Browser data or cookies cleared | The device is lost |
| Safari | May delete data after 7 days without a visit. Set-up says so and offers "Add to Home Screen", which is a device of its own on iPhone |
| Plain `http` in a local network | "This needs a secure (https) address." Normal chats work as before |
| Sign-out, session ended | The tab drops keys and messages from memory in the same step (`lib/sign-out.ts` and the "session ended" dialog). The stores stay sealed until this person signs in here again |
| Another person in the same browser | Other store names, other share. Nothing opens |

---

# 5. Keys of other people

The server hands out all public keys, so it could hand out a wrong one. **The checks are ours:** the library alone writes to a changed identity and opens from it.

For each contact our sealed store keeps `{ identityKey, since, name?, comparedAt?, differedAt? }`, the **pin**. All pins, the person's own three keys and this device's two keys are **one** sealed row, made together with the store. A missing or changed row stops Private chat (`DAMAGED`); it never counts as first contact. Before each copy is sealed and before each one is opened, the key the library
now holds must equal the pin, and `identityNeedsUserApproval()` and `hasVerificationViolation()` must both be false.

| Case | What happens |
|---|---|
| First contact | The key is pinned. "You haven't compared security numbers yet" stays under the name, with "Compare" (priv-02) |
| Security number (priv-03) | 60 digits: 30 from each person's identity key, in the order of the person ids. The same on all devices; it doesn't change when a device is added |
| "They match" | `comparedAt` is written on **this device only**, and the server isn't told. Each device compares for itself |
| "They don't match" | The chat is stopped on this device until numbers were compared and match |
| The identity changed (priv-04) | Sending stops, also all that waits. New messages wait too. Buttons "Compare" and "Go on without comparing"; whoever had compared before gets only "Compare". Going on writes the new pin and calls `pinCurrentMasterKey`. Whoever starts again has no device for a moment: a message is then tried again for half a minute, with all checks each time, before it stops (`NOBODY_TO_SEND_TO`), and once the new identity is seen, that is the reason shown. What was stopped still waits for "Try again": it was written to somebody with another key |
| The name changed | The pin keeps the name that was seen. Another one later is shown beside it (`nameBefore`) until "They match", or "Go on without comparing" where nothing was compared: it can be a new name, and it can be another person |
| "Asha started Private chat again on 27 December" | Shown from the server's list, also at first contact. It helps against an administrator who resets an account, as long as the server is honest |
| A device is added properly | A grey line: "Asha added a device." |
| The server names an active device that its owner didn't sign | Nothing is sent to anybody: "Your message was not sent. The server named a device for Asha that Asha has not confirmed." It gets nothing and can say nothing. There is no button to allow it |
| Your own account | When a device asks to join or somebody starts again as you, also by removing every device first, every open device says "Not you? Tell your administrator." and an email goes out, without chats or names. One goes out as well when the last active device is removed: no other device is left to say it. Nobody can change its words |
| Changes of keys (priv-06) | The list of the server beside what this device saw itself. A difference is shown. Not a public log: a server could show two people different lists. Only comparing finds that |
| Somebody blocked you | Never told. The server shows them as somebody whose devices are gone: no devices, `REMOVED` for each one that was active at that moment, and the live event that goes with it. The browser shows that like any other removal. After an unblock `identityVersion` is **lower** than before, those `REMOVED` are missing, and the same devices with the same keys are back. The engine takes all three without a warning: only another identity key is a change of identity. An empty list with `REMOVED` is no proof that a copy can never be opened |

**Somebody who controls the account but not the devices**

| Who does what | What they get |
|---|---|
| An administrator resets the password (owner: private history is lost) | All private devices of the person are removed in the same transaction. The reset form says so before. The same when an administrator changes the email address or gives a first HR role, which also go through `signInResetBy`. A second factor can only be removed by the person, and that keeps the devices |
| They sign in elsewhere and start again | No old message. Everybody is warned; a contact who goes on without comparing is deceived |
| They use single sign-on, or the person's mailbox and "Forgot password" | The server can't tell them from the person. At the person's own unlocked computer they can read. The manual says so |

---

# 6. Messages

## The envelope

What is sealed for a device is `{ body, opening, pad }`. `body` is the **exact JSON text as a string**, the same for every copy, so nobody has to write it again to check it.

| In `body` | For |
|---|---|
| `v`, `kind`: `TEXT`, `DELETE`, `SESSION` | An unknown one shows "Update TimeSphere to see this message." |
| `workspace`, `from`, `fromDevice`, `to` | Compared with what the library proved and with the chat. The server's chat id is **not** trusted for this |
| `id` | Made by the sender's device. Shown once, whatever arrives again |
| `n`, `prev`, `seen` | Counter of this device in this chat, hash of its message before, and the highest `n` it has from each device of the other person |
| `gaveUp` | Numbers of this device whose message it gave up after a request with it had left: the newest 50, in every message. Left out when there are none |
| `at` | The sender's clock. Over 5 minutes off the server's time, both are shown |
| `text`, `replyTo` | Up to 8,000 characters, plain text; the id of a message, looked up on the reader's device |

- `opening` is exactly 32 random bytes. The server stores the **commitment** `HMAC-SHA256(opening, bytes of body)`, which says nothing about the text and is needed for reports.
- `body` must be exactly what `JSON.stringify` writes of what was read from it (version 1). So no name stands in it twice.
- `pad` fills up to 256, 1,024, 4,096, 16,384 or 65,536 bytes.
- A strict schema is checked on arrival. Text is shown as text, never as HTML. `https` links can be pressed, with `noopener noreferrer`.

## Sending

1. Ask for the current devices of both people. Check own keys (section 3), pin and signatures (section 5).
2. Seal one copy for each device except this one, one after another. The finished request is written down, with the identity it was sealed for, until the server has answered; a second try sends the same bytes.
   **Right before every try,** the first one too, each copy is held against the keys there are now, and the identity against the pin and against the one that was on the screen when the text was written. If a device is gone or new, the same message (same `id`, `n` and commitment) is sealed again; if the identity is another one, it stops.
3. The server compares the devices with its list. Any difference: 409 `BUDDY_PRIVATE_DEVICES`, back to 1 with the same message.
4. In one transaction the server asks block, contact rule, account, mode and limits again, gives the number, stores copies and commitment, and writes the live event last.

**A number is used from the moment a request with it has left,** whatever the server answers: it may have delivered the message and say that it refused it. So `maybeSent` is never taken back, and the next message never gets that number. Whoever discards such a message
says so in the next one (`gaveUp`): the other side then says nothing about a missing message, and takes the text away if it came after all. Only a number that never left is given out again.

**What a liar can do with `gaveUp`:** the server nothing, because it is sealed with the text. It can only hold back the message that says it, and then that one is missing. A sending device speaks for its own numbers alone. It could hide that it left one out, or take one back: both it could do before, by not sending and by `DELETE`.

**Stopped:** a refusal, a changed identity or "They don't match" stops all that waits in the chat. The first one shows why (`STOPPED`), the others stand behind it (`WAITING`). It is written down, so it is still so after a reload. Only "Try again" sends them. A browser without space left stops it at once (`NO_ROOM`), because waiting makes none. Everything that is not on its way at that moment can be discarded, and discarding one sends no other.

## Receiving, in this order

1. Fetch all waiting copies, **oldest first**, page by page. A round ends, saving and confirming included, before the next one asks the server. Every round starts from the oldest one, also after held ones. The library keeps the keys of only **40** skipped
   messages for each session, so the server must deliver in order.
2. Fetch the keys of all senders **before** opening anything.
3. **Check before opening.** The sender the server names must have a device that they signed and whose key equals the `sender_key` of the copy, and the identity must equal the pin. If not: don't open it.
   It stays on the server and is tried in the next round: "A message from Asha is waiting. It can't be opened yet." Without this, a wrong sender name or a missing key would use the message up for good.
4. Open. Compare envelope, sender, device, chat and commitment. Save ours.
5. Confirm with an **explicit list of ids**. Never "everything up to": ids can become visible out of order.

A copy whose sending device was removed or replaced in the meantime can't be opened any more. It is confirmed and shown as "This message couldn't be opened here. Ask for it again."

**A broken session** is repaired by our own empty message of kind `SESSION`, on the normal message route. At most once an hour for a pair of devices, and never as an answer to another `SESSION`.
`SESSION` and `DELETE` carry `silent: true` for the server: no push, no dot. So the server can tell that something without text was sent.

**What the workspace removed** is read from `GET /inbox` page by page, from the place this device keeps, so none is passed over. The text goes, and "Removed by the workspace." stays. The messages are found by chat number and id: of somebody who was erased the server names no person any more.

**Delete for both** is a `DELETE` for one of your own messages: "Deleted here and on Asha's devices once they connect. They may have kept a copy." **Marks:** "Sent" only.

## Attacks on delivery

| Attack | Answer |
|---|---|
| The same thing again | The ratchet opens it once; the same `id` and `n` with the same hash is dropped |
| Another message under a known `id` or `n` | "A message didn't belong here.", never dropped without a word. Several one after another are one line |
| Another chat, person or sender | Doesn't fit: held, or "A message didn't belong here." |
| Another id at the server than in the text | "A message didn't belong here." Otherwise a sender could write a text that no removal and no erase would find on the other person's devices |
| Another order | If `n` goes backwards, the order of `n` counts, with a note. The same note when `seen` proves that a message stands above one its writer had already |
| An answer moved under another question | Each message says by `seen` what its writer had. If the message above it is not among that, a note says that it was written before that one arrived. It says the same when two people wrote at the same time |
| One left out | Gap in `n` or wrong `prev`: "A message from Asha is missing here." More than 100 gaps become one line |
| The first ones left out | The first number from a device is above 1: "There are earlier messages from Asha that this device doesn't have." An honest new device says the same, because it can't tell the two apart, and it is true there too |
| Copies in a chat that nobody knows | They wait, and it is said that something waits (`stray`) |
| Pages without end, "try again in a year" | 60 pages a round, then the next one after a minute. A wait lasts from 1.2 seconds to 5 minutes |
| The last ones left out | Seen only with the next message: "Asha hasn't received your last 2 messages." |
| Different texts to two devices | One commitment for all copies. A copy that doesn't fit is refused |

## What the server can see (screen priv-06, manual)

Who set up Private chat, on how many devices, their names and when they were last open. Who writes with whom, when, how many messages, from which device, and their rough
length. When a device fetched a message, and the network address of every request. That somebody's keys changed, and that somebody blocked somebody. Everything in a
message that somebody reports. **It does not get** the text, what a message replies to, which message was deleted, or whether it was read. It can tell that something without text was sent, such as a deletion.

---

# 7. The rest of Buddy Chat

**The rule: own tables, own routes, own folders.** A private chat is never a row of `BuddyChat`. So no query over chats, now or later, can reach one. `SERVER_READABLE_KINDS`
stays `["DIRECT", "GROUP"]`, and its tests with the kind `PRIVATE` stay as a second wall.

**Text of a private chat must never reach:** a URL, page title or browser history, `localStorage`, the service worker, a notification, React Query, the normal `useBuddy` store, a
log, telemetry, AI, search. It lives in a store of its own (`lib/buddy/private/store.ts`), emptied at sign-out. All answers are `no-store`.

| Part today | In a private chat |
|---|---|
| Text box (`Composer.tsx`: server drafts, mentions, link cards, AI, files) | **Not used.** An own plain `<textarea>` with `spellcheck="false"`, `autocomplete="off"`, `translate="no"`; messages carry `translate="no"` too. Otherwise some browsers send the text to their maker's spelling or translation service. Browser extensions can still read the page |
| Drafts, threads, pins, saves, forward, reactions, edits, mentions, "Make a ticket" | None. The menu has Reply, Copy text, Report or Delete for both (priv-11) |
| Files, pictures, voice (`files/`) | None: "Private chat can't send files. Use a normal chat." The scanner would see only noise. Private bytes must never become a `BuddyBlob`: `files/rescan.ts` passes a doubtful file when nobody has its key |
| Stickers | None. Emoji from the static `EmojiPicker` are plain text |
| Group pictures | None: no groups. Profile pictures of people as everywhere |
| Status, "active now", typing | Never asked for or sent on private screens. `live/presence.ts` gets no private chat |
| Cards for links (`cards/`, `lib/buddy/item-links.ts`) | None. Asking would tell the server the link |
| AI help, "Ask AI", agents, MCP | No button, no route, no access token. `ask-ai-page-context.ts` reads only the path; the private path holds an id and nothing else |
| Search (`services/buddy/search`), "Find a chat by name" | Not searched. The field finds the person's name on the device only. The search page says "Private chats are not searched." |
| Investigations (`services/buddy/investigations`) | Can't name one. The form says "The server doesn't have the text of private chats, so they can't be part of a request." No hint whether one exists |
| Dashboard, alerts | Not counted, not even as a total |
| Notices in the app, screen reader | "New message from Asha", never the text, also when showing text is allowed |
| Push (`services/push`) | A kind of its own in `hook.ts`: `{ kind: "private", userId, senderId }`. Body "You have a new message.", with the name only if the person allowed names. `url` is `/app/chat`, the tag is neutral. Never the word "private" |
| Service worker (`public/sw.js`) | **Unchanged.** It stores only `/offline.html` and ignores `/api`. A test holds that |
| Email about missed messages, dock window | None |
| Unread | Counted on the device. Before Private chat is open there, the menu shows a dot from `GET /state`, not a number |
| Blocks, "buddies only", sending limits, Employee accounts only | As in a direct chat: `gate.ts`, `direct.ts#pairBlock`, `people.ts`, `limits.ts#countMessage` |
| Blocked words and sites | Can't be applied. The settings page says so |
| Logs | New words in `BUDDY_WORDS` of `log-redact.ts`, ids stay `:id`. Telemetry and nginx already leave Buddy paths out. A failed request must not log its body |
| Platform team | A plan switch. No list and no number of chats |

---

# 8. Reports

| Topic | Decision |
|---|---|
| Who sends the text | The reporter's own device: "Reviewers will be able to read this message. The rest of the chat stays private." One message, and up to five earlier ones ticked one by one (priv-08) |
| Proof | The report carries `body` and `opening`. The server computes the commitment and compares it with the stored one for that sender, device and chat |
| Fits | `PROVEN`: "Proven: this is what Asha's device sent." |
| Entry exists, doesn't fit | The report is refused |
| Entry gone, as it should be by now | `NOT_PROVEN`: "The reporter sent this text, and it can't be checked." Only a mark is left, or the message is older than the marks (90 days) and than every entry that is left, in a chat where numbers are missing |
| No entry, and nothing explains it | `NO_TRACE`: "The server has no trace of such a message." It may never have been sent, or a backup that was put back lost the entry. The report is taken, because the reporter may be honest. The reporter's answer says `NOT_PROVEN` for both, so it tells nothing about what the server still has |
| Can't have been sent | Refused, with the words of "doesn't fit": a time more than 5 minutes ahead, a device that this person never had or that was never let in, or a chat nobody ever wrote in. The last two only when no backup was put back since the time in the text (section 9, "After a restore") |
| Time | Of a proven message the server's. Of all others only what the text says, so the reviewer and HR read "(time as given by the reporter)" |
| Which message | The device looks it up by sender, device and id: two devices of one person can give two messages the same id |
| Price and limit | People can't deny a reported message, and "What the server can see" says so. It proves this to people who trust the server; a database administrator could forge it |
| Stored | `BuddyReport`, sealed as all reports, with `chatKind` `PRIVATE`, `chatId` 0 and `proof`. **`openKeyOf` must use the message id**, or two private chats would share key 0 |
| Every place that reads "not a group" as "direct" | Gets a third case: `reports/raise.ts`, `reports/read.ts` (`stateNow` must not say "gone"), `reports/hr.ts`, which carries the proof to HR |
| Decisions | "Nothing wrong", "Dealt with elsewhere" (`DEALT_WITH`, for every kind of report, with a note) and "Pass to HR". Not "Remove": the server can't. While HR takes no such cases, the page says so, and that a super admin can choose the committee |
| HR's copy | Cut at 4,000 characters for the reported message and 500 for each earlier one. Where it was cut, it says so, how long the text is, and that a reviewer can open all of it |

---

# 9. Records

| Topic | Decision |
|---|---|
| Keeping | `retentionDays` counts. The server deletes its entries at night (`retention.ts#runBuddyNight`). `GET /state` says `retentionDays` and the server's clock, and each device deletes its own older messages when Private chat opens there and once a day while it is open, by that clock, which gave the messages their time. "Devices that stay closed can't be made to delete." A lying server can make a device delete too much. It can't make it show anything. Choosing fewer days in the settings needs a tick under "This deletes older messages for good" |
| Legal hold | **Does not reach the text.** `hold.ts` looks only at `BuddyChatMember`, so private entries need their own query over the pair: if either is on hold, entries stay. The settings page: "If you must keep records of all chats, leave Private chat off." |
| "Download my data" (`subject-record.ts#buddyForExport`) | Devices and times, and when messages were sent, without names of others. "The text of your private messages is only on your devices." |
| Erasing a person (`buddyHoldsErase`, `eraseBuddyTx`, `buddyEraseItems`) | Deletes devices, keys, copies, commitments. Of an entry only id, chat and `removedAt` stay, for 90 days, so that the other devices remove it: "Removed by the workspace." The chat then has no person at the server, and each device knows by its own note whose it was. It can't be proven. On hold: refused as today |
| Somebody leaves | A step in `REVOKE_STEPS` (`user-access.service.ts`) removes devices, shares and copies. The other person keeps theirs, and the chat is closed |
| Password reset by an administrator | `endPrivateDevicesTx` at all four places that call `signInResetBy`: three in `user.controller.ts`, one in `platform-admin.controller.ts`, which uses the client of the other workspace. A test counts the places |
| Backups, moving a workspace | Hold public keys, sealed shares, entries and up to 30 days of copies. No private key and no text. But a backup **with** the server's keys brings back the share of a removed device |
| After a restore | All one-time and fallback keys and waiting copies are deleted, and it is written down until when something may be missing (`BuddyPrivateEvent`, `RESTORED`, without a person), so that a message lost with the backup can still be reported. A restore in the platform console does both by itself before the workspace opens; if it fails, the workspace stays closed and the operator reads what to do. After any other restore: the command `buddy:private-after-restore`; without it such a report can be refused. Devices upload new keys and report a removed device that came back |

---

# 10. Data, routes, limits

Tenant migration **`20270325100000_buddy_chat_private`**, control migration **`20270325110000_buddy_private_entitlement`**. Additive, the same on MySQL 8.4 and MariaDB 10.4.

| Table | Columns |
|---|---|
| `BuddyPrivatePerson` | `userId` (key), `identityKeys?` (public), `identityVersion`, `deviceVersion`, `createdAt`, `startedAgainAt?` |
| `BuddyPrivateDevice` | `id`, `userId`, `kind` (`WEB`), `name`, `browserId`, `deviceKeys?` (public), `shareEnc?`, `state` (`WAITING`, `ACTIVE`, `REMOVED`), `main`, `createdAt`, `approvedAt?`, `lastSeenAt`, `removedAt?`, `removedWhy?`. Indexes (`userId`, `state`), `lastSeenAt` |
| `BuddyPrivateKey` | (`deviceId`, `fallback`, `keyId`), `value`. The library counts the two kinds apart, so both have the same first name. At most 50 one-time keys and one fallback key |
| `BuddyPrivateChat` | `id`, `pairKey?` (unique), `firstId?`, `secondId?` (an index each), `createdById?`, `lastSeq`, `lastMessageAt?`, `createdAt`, `joinedAt?` (since when it is there for the one who did not create it: they opened it too, or the first message was sent) |
| `BuddyPrivateMessage` | (`chatId`, `seq`), `id` (unique), `senderId?`, `senderDeviceId?`, `commitment?` binary(32), `sentAt`, `removedAt?`. Index `sentAt` |
| `BuddyPrivateItem` | `id` bigint, `deviceId`, `chatId`, `seq`, `silent`, `body` mediumblob, `createdAt`. Index (`deviceId`, `id`) |
| `BuddyPrivateEvent` | `id` bigint, `userId`, `what` (`SET_UP`, `ASKED`, `APPROVED`, `REFUSED`, `REMOVED`, `STARTED_AGAIN`; `RESTORED` with an empty `userId`), `deviceName`, `at`. Contacts get all but `ASKED` and `REFUSED` |
| `BuddyReport` | New: `proof?` (`PROVEN`, `NOT_PROVEN`, `NO_TRACE`) |

- `shareEnc` is sealed with the workspace key (`workspace-key.ts`) under a label of its own and is in `TENANT_CLIENT_OMIT`. No foreign keys to `User`, as in the neighbours.
- Order of locks: chat, the two `BuddyPrivatePerson` rows by id, devices, keys, message, items, `BuddyEvent` last. Whoever changes a device locks its person row, so no message slips past a device
  that is being removed. A one-time key is taken with `FOR UPDATE` and its `value` erased
  in the same transaction. Its empty row stays for a day, so that an upload repeated after a lost answer does not bring the key back.

**Routes** under `/api/buddy/private`, permission `buddy.private` (needs `buddy.chat`). Browser session only, never an access token. A foreign chat, person or device gives the same 404.

| Route | What |
|---|---|
| `GET /state` | Mode and reason, own devices, whether this browser is one, whether something waits, for how many days messages are kept, the server's clock |
| `POST /devices`, `DELETE /devices/:id` | Set up or ask to join; remove, or refuse a waiting one |
| `POST /devices/:id/approve` | The main device's signature for the new one. Makes it `ACTIVE` |
| `POST /start-again` | Section 4 |
| `POST /devices/here/share` | The server's half of the storage key |
| `POST /keys/upload`, `/keys/query`, `/keys/claim` | The library's requests, each with a strict schema. Only about yourself and people you may write to |
| `POST /keys/identity` | The three public keys and their signatures, once, from the first device. Makes it main and `ACTIVE` |
| `POST /keys/signatures` | The new device's signature under the person's **own** identity. Anything about another person is refused |
| `GET /people` | For the picker (priv-13): colleagues one may write to, and whether they have set up. Somebody who blocked you stands there as not ready |
| `POST /chats`, `GET /chats` | Open the chat with one person; list with person and time, never a preview. One that nobody has written in is there only for whoever opened it: for the other person it is a 404 everywhere, and opening it is checked like a new one |
| `POST /chats/:chatId/messages` | Copies (each checked with `buddyPrivateCopySchema`, nothing else is taken), commitment, `silent`. A repeated `id` gives the first answer |
| `GET /inbox?after=&removedAfter=`, `POST /inbox/received` | Copies, oldest first, 100 at a time, the number of one-time keys left (the library then makes new ones), and ids that the workspace removed, 500 at a time in the order (`removedAt`, `chatId`, `seq`). `removedNext` reads on in this round; the device keeps `removedFrom` for the next one. That lies 10 minutes back, because a mark bears the time at which its transaction began. Confirm a list of ids |
| `GET /events/:userId` | Changes of keys of a contact or of yourself. The `id` of an event only tells them apart: it is made of what is shown, and has no order |
| `POST /reports` | Section 8 |

One new live event for a person, `private`, with `chatId` 0 (`NO_CHAT`) and no number. The browser then asks `/state` and `/inbox`.

| Limit | Value |
|---|---|
| Messages | Together with normal ones (`countMessage`). One copy at most 99 KB (`buddyPrivateCopySchema`); the route has its own body limit of 1 MB |
| Set-ups and new starts | 5 a day for a person. 10 checks of a password or code an hour, one at a time |
| Claims of keys | 60 an hour for a person, 10 an hour for the same device. None left: the fallback key |
| Waiting copies | 1,000 for a device, 300 of them from one chat, 30 days. Full: the server names the device and it is left out. It doesn't say which of the three it is, because that would tell about messages of others. So the sender reads only what is known: "The server said that one of Asha's devices can't take more messages from you. Your last message went only to their others. Asha has to open Private chat there to get more." |
| Inbox | 60 requests a minute |

**Plan:** `PlanTierLimit.buddyPrivateEnabled`: Team and Enterprise yes, Starter never; out of `BUDDY_PLAN_LATER`. **Workspace:** `privateChats`, off; switching on asks once more (priv-09).

---

# 11. Threats and open risks

| Who | Protected | Not protected |
|---|---|---|
| Outsider on the network | Text and who writes to whom | That the person uses TimeSphere |
| Outsider with a stolen password | Old messages | They can start again as that person. Everybody is warned |
| Removed or stolen device | New messages. Stored ones, once the share is gone | Everything until then in an open session; copies made before |
| Workspace administrator | Old messages, and new ones unnoticed | Who set it up. Reading at the person's unlocked computer. Device management |
| Somebody who reads the database or a backup | All text | The list "What the server can see" |
| Somebody who can change the database | Text, once numbers were compared. A later change of a key is seen | Messages can disappear. A pair that never compared can be deceived from the start |
| **Malicious server, or a changed release** | Text on devices that don't load the changed app | **Everything from the moment a device loads it** |
| Script fault, bad package or browser extension in the app | Little: text only as text, strict CSP. The secret half of the storage key can't be carried away | **Everything on this device, also while Private chat is closed:** with a living session such a script can fetch the share, use the secret half, make both store keys and read messages and private keys |

**Open risks. None is closed by this design:**

1. **Verification events inside the encryption** (section 3, way A). The effect is contained; harmless is not proven.
2. **The library.** A new hole affects us until somebody updates. Olm has no protection against later quantum computers.
3. **Forward secrecy is weaker than the textbook says.** Chromium kept 12 of 12 older sealed session states in its files. A first message made with the fallback key can be opened again from a later copy, and a server can always claim that
   the one-time keys are used up. A held-back message keeps its key on the device. Whoever has the browser's files **and both halves** of the storage key can open recorded messages. Removing the device destroys the server's half, except in old backups.
4. **First contact.** Most people will not compare numbers. Until they do, a cheating server can read along.
5. **Contact ids** lie unsealed on the device.
6. **"Can't be exported"** stops scripts, not somebody who copies the browser's files: the browser's half lies there, also after sign-out, until the device is removed or starts again. While it is open, the library holds its keys as plain bytes in memory.
7. **The browser's stores.** The device can't see any of this by itself:
   - *All put back to an older state* (a restored profile, or somebody with access to the files), or only our row about trust: it looks like that day. "Compared" and "They don't match" from after it are gone, and a person met since is a first contact again.
     Our row put back to before the set-up also turns off the check of the person's own keys: one false answer of the server then costs the private signing keys on this device, for good.
   - *The library's store alone put back:* the next two texts are sealed under the same key of the ratchet as the ones sent since. Whoever recorded both can learn something about the texts, and the reader can open only one of them.
   - *One passing fault of the browser's database* while a copy is opened, after the library has decrypted it: that message is lost here ("Ask for it again"). A fault before that costs nothing.
   - *A tab that was frozen* asks for the lock around each piece of work and before sending. If it freezes just between the question and the library's own write, or between the question and the request, it still writes or sends.
   - *A power cut* between the library's save and ours was not tried.
8. **No real phone and no real Safari** was tried. Slowed down 6 times, first opening took 1.35 s in Chromium; WebKit on Windows needed 1.8 s.
9. **A block can be guessed** by somebody who looks closely at the answers of the server:
   - *After an unblock* the same devices and keys are back, `identityVersion` is lower, and the `REMOVED` of that moment are missing. Somebody who really removed everything comes back with new keys and "started again". Hiding that would mean to show wrong devices for good, or to keep a list for each pair of people.
   - *A chat opened first by the other person* keeps its number, which is lower than that of a chat one opened oneself before. So whoever opens it later can tell from the number that it was there already, not since when.
   - *Several colleagues together*, four of them, can still fill a closed device (300 copies each). It is empty again once it is opened, or after 30 days.
10. **A cheating server can stop delivery** at any time, and can name a removed device again only if it still has its signature. "Start again" ends that.

---

# 12. Build steps

One agent, one pass for each step. "Sec" means a security review of its own (Opus); the others get a normal one. The last column says what a builder must read; nobody needs more than that and section 1. **Each control of a Sec step is broken on purpose once, to see its test fail.** New
folders: `apps/api/src/services/buddy/private/`, `apps/web/src/lib/buddy/private/`, `apps/web/src/components/buddy/private/`. Below, `S/`, `L/` and `C/` stand for them.

| Step | After | Can run beside | Sec | Read section |
|---|---|---|---|---|
| 1 Contract, tables, switch | base branch ready | nothing | yes | 2, 10 |
| 2 Server: devices and keys | 1 | 3, 5 | yes | 4, 10 |
| 3 Browser: the core | nothing | 1, 2, 4, 5 | yes | 3, 4, 5, 6 |
| 4 Server: messages | 2 | 3, 5 | yes | 6, 10 |
| 5 Settings and plan screens | 1 | 2, 3, 4, 6 to 11 | no | 1, 2, 9 |
| 6 Browser: the engine | 3, 4 | 5, 9, 10 | yes | 3 to 7 |
| 7 Screens: set-up and devices | 6 | 5, 8, 9, 10, 11 | no | 1, 4, 5 |
| 8 Screens: list, picker, chat | 6 | 5, 7, 9, 10 | no | 1, 5, 6, 7 |
| 9 Server: when access ends, push | 4 | 5, 6, 7, 8, 10 | yes | 5, 7, 9 |
| 10 Server: records | 4 | 5, 6, 7, 8, 9 | yes | 9, 10 |
| 11 Reports with proof | 8, 9, 10 | 5, 7 | yes | 8 |
| 12 The whole, attacked | 1 to 11 | 13 | yes | all |
| 13 Manual and documents | 11 | 12 | no | 1, 6, 11 |
| 14 Outside review, then opening | 12, 13 | nothing | outside | 2, 13 |

Two steps that run at the same time work in worktrees of their own. No file below stands in two steps that may run together.

**1. Contract, tables, switch**
- Files: `packages/shared/src/buddy-private.ts` (new: modes, review constant, schemas of all routes, limits; the envelope is step 3's own file `buddy-private-envelope.ts`), `buddy-chat.ts`, `access-catalogue.ts`, `plan-access.ts`, `index.ts`; both schemas, both migrations, seed; `config/env.ts`,
  `config/production-secrets.ts`, `config/prisma.ts` (omit); `services/buddy/settings.ts`, `gate.ts`, `plan-limits.service.ts`, `utils/feature-overrides.ts`; `S/mode.ts`; `utils/log-redact.ts`; `.env.example`; four empty routers `controllers/buddy-private.controller.ts` (gate, `/state`), `buddy-private-devices`, `-messages`, `-reports`, mounted.
- Tests: every row of section 2, also the 26th account and the day after the end; no plan, override or setting gives more than `OFF` without the variable; production refuses to start; both databases, new and old installation; import tests (`S/` imports neither `files/`, `ai/`, `search/`, `cards/` nor the other way round; no private table relates to `BuddyBlob`).
- **End:** with the switch off every route gives 404 and all Buddy tests pass unchanged. With the trial on, `GET /state` says `TRIAL`.

**2. Server: devices and keys**
- Files: `S/people.ts`, `devices.ts`, `keys.ts`, `share.ts`, `events.ts`, `sign-in-again.ts`; `buddy-private-devices.controller.ts`; `services/buddy/events.ts` (the event `private`); the email "A device asked to join".
- Tests: two claims never get one key; foreign ids give 404; the share is refused after sign-out, removal, in another browser, without "Remember me", for an access token; a fourth device; a waiting one after a day; refusing from both sides; signatures about another person refused; a second identity refused; starting again while a device joins.
- **End:** a script with made-up keys sets up, joins, refuses, removes and starts again over HTTP. No answer or log holds `shareEnc`.

**3. Browser: the core**
- Files: `packages/shared/src/buddy-private-envelope.ts` (new: the envelope's schemas); `L/olm.ts` (from the trial's `src/olm.ts`, plus own-key check, `getUserDevices`, check before opening; without `isVerified` for others), `L/number.ts`, `vault.ts`, `tab.ts` (from the trial), `L/envelope.ts`, `L/pins.ts`; `apps/web/package.json` and lock file (exact version). Tests with the trial's made-up server, moved to `apps/web/tests/private/`. **No screen, no request to our server.**
- Tests: all of the trial in three browsers, and: seven false answers about oneself; swapped sender and withheld keys are held, then opened; an encrypted secret request from a signed device leaves nothing on the wire; known answers from RFC 5869, RFC 4231 and NIST (AES-GCM), and fixed files of our own for envelope, commitment and both numbers; every bit turned: **none opens with another text** (some spare bits open with the same one); crash between opening and saving; the CSP of `nginx.conf.template` unchanged.
- **End:** all pass in Chromium, Firefox and WebKit. The normal bundle has not grown by a byte of the library.

**4. Server: messages**
- Files: `S/chats.ts`, `send.ts`, `inbox.ts`, `upkeep.ts` (copies after 30 days, waiting devices after 1, closed ones after 90); `buddy-private-messages.controller.ts`; one line in `workers/buddy-nightly.worker.ts`; `services/buddy/limits.ts`.
- Tests: the same `id` twice, also at once; wrong, missing and extra devices; sending against removing, approving, blocking and starting again, at the same moment; copies that become visible out of order are not lost; a full device; held copies don't block later pages; a copy that is too long; `silent`; no text, id or name in logs, also after a 500.
- **End:** a script sends 200 messages between six made-up devices, with nothing lost and nothing twice. The tables hold what section 10 says.

**5. Settings and plan screens** (priv-09)
- Files: `pages/settings/BuddyChatSettingsCard.tsx`, `lib/buddy-settings.ts`, `pages/platform-admin/PlanModules.tsx`, `services/platform-admin-api.ts`, the reset dialogs in `pages/AdminPages.tsx` and platform admin (warning).
- Tests: a live server shows a switch that can't be used, with the reason; asked once more; the old hint "Chats that only the two people can read" is gone.
- **End:** pictures at 360 and 1280, light and dark, beside priv-09.

**6. Browser: the engine**
- **From the review of step 3:** a repeated message is recognised by sender, device **and** `id` together, never by `id` alone: another person can use the same one. Every route has a time limit, because one that never answers holds up all that waits behind it. `Olm.mustHold()` comes right before the request that sends copies, with nothing between them; also before a second try. `receive` gets a function that fetches the list, and nothing waits for `receive` inside its own `done`. Save the `receipt` with the message, and keep it as long as the message.
- Files: `L/api.ts`, `answers.ts` (the form of every answer), `refusal.ts`, `engine.ts` (queues, order of section 6), `store.ts`, `unread.ts`, `L/index.ts` (the only door, loaded late); `lib/sign-out.ts`, the "session ended" dialog; `lib/buddy/stream.ts`, `lib/buddy-shell.ts` (dot); `App.tsx` (routes `chat/private`, `chat/private/:chatId`), `C/PrivateGate.tsx` (chooses between empty parts for steps 7 and 8).
- Tests: a made-up malicious server at every step: replay, order, gap, wrong chat, sender, workspace and key, two different copies, a changed identity while a message waits, an unsigned device, a false own key; 100 messages after a long time offline; two tabs; repair at most once an hour; after sign-out memory and stores give nothing; no private text in React Query, `useBuddy`, `localStorage`, history or title.
- **End:** two browsers write to each other through the real server, driven from a test page without the final screens.

**7. Screens: set-up and devices** (priv-01, 03, 05, 06, 07, 12, parts of 10 and 14)
- Files: `C/SetUp.tsx`, `Join.tsx`, `CompareNumbers.tsx`, `SecurityPanel.tsx`, `StartAgain.tsx`, `Devices.tsx`; `pages/Profile.tsx`.
- Tests: "They don't match" on both sides; the number read digit by digit; no way round the password; every special case of section 4 shows its sentence.
- **End:** pictures at 360, 768 and 1280, light, dark and with less motion; keyboard and screen reader; joining done with two real browsers.

**8. Screens: list, picker, chat** (priv-02, 04, 11, 13, parts of 10 and 14)
- Files: `C/PrivateChat.tsx`, `PrivateList.tsx`, `PickPerson.tsx`, `TextBox.tsx`, `MessageMenu.tsx` (with the place for "Report"), `ChangedWarning.tsx`, `StateLines.tsx`; `components/buddy/ChatList.tsx`, `BuddyRuntime.tsx`, `SearchPanel.tsx` (sentence), the investigations form (sentence).
- Tests: the attributes of the text box; import test: nothing from `Composer`, `ai/`, `cards/`, `files/`, `stickers/`; no request while typing; an HTML text shown as text; a normal chat never has a lock; the warning never covers the last message.
- **End:** as in step 7. Two people write, delete, reply and meet a changed number.

**9. Server: when access ends, push**
- Files: `S/end.ts`; `services/sign-in-reset.ts`, `user-access.service.ts`, the four places of section 9 in `user.controller.ts` and `platform-admin.controller.ts`; `services/push/hook.ts`, `outbox.ts`, `words.ts`.
- Tests: each of the four places removes the devices in its transaction, and a fifth place without it fails the test; deactivated by hand, by SCIM; a person's own "Forgot password" keeps them; no push payload holds text, chat id or the word "private"; `silent` gives none; `sw.js` is unchanged.
- **End:** after a reset the old browser can't open its stores.

**10. Server: records**
- Files: `S/records.ts`; `services/buddy/hold.ts`, `retention.ts`, `subject-record.ts`; `hr-retention/subject-inventory.ts`, `retention-rules.ts`, `anonymiser.ts`, `hr-export/export.service.ts`; `scripts/buddy-private-after-restore.ts`, one line in `apps/api/package.json`.
- Tests: each row of section 9; hold on either person; erasing reaches the other device; the command on a restored copy.
- **End:** a person is exported and erased on a copy with data. The tables hold nothing of them but ids of removed messages.

**11. Reports with proof** (priv-08)
- Files: `S/report.ts`, `buddy-private-reports.controller.ts`, `services/buddy/reports/raise.ts`, `read.ts`, `hr.ts`; `C/ReportPrivate.tsx`, `C/MessageMenu.tsx`, `pages/BuddySafety.tsx`.
- Tests: true; one letter changed; somebody else's message; entry gone; two private chats don't share a report; a foreign pair refused; the reviewer sees only what was sent in; no "Remove".
- **End:** a report goes from a real browser to HR with the right label.

**12. The whole, attacked**
- Files: `apps/web/tests/private/whole/` only. What it finds is fixed in one pass after it, with its own review.
- Work: three browsers, three accounts, three devices for one of them, on a copy with data. Then a search of the whole database, all logs, push payloads, emails, a backup and the browser's files for the written text. A server that lies at each step. Every row of section 11 that we call protected.
- **End:** not one hit, and every lie refused or shown. The tests become the made-up malicious server for the reviewer.

**13. Manual and documents**
- Files: `packages/shared/src/help-articles.ts`, `docs/API.md`, `DEPLOYMENT.md` (trial server, restore), `DATABASE.md`, `PRIVACY_AND_COMPLIANCE.md`; list of `ship-feature`. No advertising before the review.
- Tests: the forbidden words of section 1 stand nowhere; every "not protected" and every open risk that concerns people is in the manual.
- **End:** somebody who didn't build it sets up a trial server from the text alone.

**14. Outside review, then opening** (section 13). Fixes, a second look, `docs/BUDDY_PRIVATE_REVIEW.md`, the constant filled, `privateChats` out of `BUDDY_NOT_READY`, the trial variable removed. **End:** the owner says yes in writing.

---

# 13. Outside review and real use

**The reviewer gets:** this plan, the trial record, the commit and how to run it, the malicious server of step 12, the three folders, routers, migrations, CSP, sign-out and service worker, and the library's version and security notices.

**Questions:**
1. Is way A enough? What can a signed but hostile device reach inside the library?
2. Are pins, own-key check and check before opening right, and is there a way to get a key trusted without a warning?
3. Are the two numbers long enough and bound to the right things?
4. Is the storage key from two halves sound, and what do old browser files really give away?
5. Does the commitment give anything away, and does it bind the sender?
6. Should Private chat have an origin of its own, away from script faults in the rest of the app?

**Before real use, all of it:**
1. An independent team with experience in cryptography has reviewed design and code. Not an AI review. Nothing critical or high is open.
2. No security notice of the library that concerns us is open. A named person reads them, and a fix can go out within two working days.
3. A real iPhone, an Android phone, Chrome, Edge, Firefox and Safari were used for two weeks, also 7 days without a visit.
4. A small group used the trial for a month.
5. The review is repeated for groups, files, recovery, history on new devices, another library, or a new major version of it.

# 14. Questions for the owner

1. **Who does the outside review, and with which budget?** Without it Private chat stays a trial for good.
2. **Who, by name, follows the library's security notices** for as long as Private chat exists? If nobody can, don't build it.
3. **Which server and which people for the trial?** It needs its own https address, runs without the production safeguards, and so must not hold a copy of real data. A real iPhone and Android phone are needed.
4. **Proof in reports.** Default: yes. A reported message then can't be denied.
5. **Legal hold and investigations can't reach the text.** Default: workspaces that need records of all chats leave it off.

# Sources

[Library](https://www.npmjs.com/package/@matrix-org/matrix-sdk-crypto-wasm),
[change log](https://github.com/matrix-org/matrix-sdk-crypto-wasm/blob/main/CHANGELOG.md),
[security notices](https://github.com/matrix-org/matrix-rust-sdk/security/advisories),
[audit of its ratchet, 2022](https://matrix.org/blog/2022/05/16/independent-public-audit-of-vodozemac-a-native-rust-reference-implementation-of-matrix-end-to-end-encryption/),
[answers to reported issues, 2026](https://matrix.org/blog/2026/02/analysis-of-reported-issues-in-vodozemac/),
[vodozemac source](https://github.com/matrix-org/vodozemac) (40 skipped keys, 50 one-time keys),
[ts-mls](https://github.com/LukaJCB/ts-mls),
[WebKit storage rules](https://webkit.org/blog/14403/updates-to-storage-policy/). Safari's deletion after 7 days comes from second-hand sources; section 13 tries it.
