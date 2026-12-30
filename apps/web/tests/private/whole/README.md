# The whole of Private chat, attacked

One command, from the root of the repository. It needs Node, Docker and the browsers of Playwright (`npx playwright install`), about 3 GB of memory for the database, and about half an hour:

```
node apps/web/tests/private/whole/run.mjs
```

It ends with `The whole: passed.` or `FAILED.`, and with exit code 0 or 1. Everybody in it is made up. It starts its own database, mail server and push service on ports 34390 to 34394 of this computer, and takes them away again.
A connection of the server to anywhere else is stopped and written down.

| Also | What it does |
|---|---|
| `--project=firefox` | One turn instead of three. In a turn, Asha's first device is in the named browser, and all three browsers are used |
| `--open` | Starts everything and waits, to look around by hand |
| `--search` | Searches again what the last run left in `../test-results/whole`, without a server |
| `--no-build`, `--no-lies` | Uses the pages of the last run; leaves out the lying server |

## What happens

1. **The story** (`story.spec.ts`), three times. Asha uses three devices, one in each browser, Ben and Chen one each. They set up, write before and after comparing, join, reply, delete, reload in the middle, write while one is offline, report one message, block and unblock, lose a device, leave a draft unsent, close everything, open it again, start again, sign out and in. This goes through the product's real screens and its real server. **Every text has a mark of its own**, 24 letters that nothing else says.
2. **The search** (`search.spec.ts`) looks for every mark, every private key, and both halves of every storage key, in every place below. It finds a thing in clear, in UTF-8 and UTF-16, as hex, percent-encoded, as a list of numbers, escaped in JSON, and in base64 and base64url in all three alignments, and in what is packed with gzip, zlib, zstd, Snappy, LZ4, LevelDB or SQLite.
3. **The proof that the search is not blind.** In each place something was planted. The search has to find it, or its test fails. Then the same search runs once more with planted things counted as real ones: **every test has to fail**, and it is listed as `found` or `BLIND`. `scanner.spec.ts` proves each encoding and each file format by itself.
4. **The server that lies** (`lies.spec.ts`): at each route, one kind of false answer after the other.

**Where the private keys come from.** The product never gives one out. The library draws them from a stream whose seed it gets from the browser, and that call is watched (`watch.ts`). The same stream is made again, and a piece of it is a private key when its public half is one that the device sent to the server (`keys.ts`). So the test knows the real private keys without a change to the product. In the last full run that was every key: 1185 of 1185. The search counts 66 more "public keys", which are commitments of messages: they look the same, and have no private half.

## Where it looks

| Place | What was planted there |
|---|---|
| Both databases as a dump, twice: as text with its bytes put back, and with binary columns in hex | A person's name; UTF-16 in a binary column |
| Every binary column, opened; everything that looks like base64, opened | A gzip in a binary column of each database |
| The files of the database: deleted rows, undo and redo log | The name, the UTF-16 |
| Every statement the database ever got (its general log) | The name |
| What the API and the database printed | A line of the API |
| Every text that the server sealed itself, before it was sealed (`in-server.mjs`) | Ordinary chat messages, a key |
| The reports, opened with the server's keys (`unseal.ts`) | A text beside them |
| The files the server keeps | A gzip |
| Push: what arrived, and the payload before it was sealed | The name |
| Emails, as sent and decoded | A text in a template |
| A backup made in the platform console, with its archive of files | The name, the UTF-16 |
| Every request and answer, with headers, and the live connection | The name, ordinary chat messages, a key |
| Every address a browser asked for, and the console of the pages | An address |
| Where the server tried to connect to | An address |
| The files of each browser, after closing and after signing out: history, cache, Local Storage, IndexedDB, session files, service worker | Something in each store, in a copy that nothing else uses |

**What may be found, and where:** the reported message in its report on the wire and among the texts the server sealed. The server's half of a storage key in the three answers that hand it to its device and among the texts the server sealed. The browser's half in that browser's own files. Nothing else, anywhere.

## Section 11 of the plan: what we call protected

`whole` is this folder; the others are beside it, and run with `npm run test:private -w apps/web`.

| Who | Called protected | Tests |
|---|---|---|
| Outsider on the network | The text, and who writes to whom | HTTPS is the installation's work and isn't tested here. Under it the text is sealed as well: `whole/search` "the wire" |
| Outsider with a stolen password | Old messages | `whole/story` "start again": the new device has nothing of before, and the others are warned; `engine-basic` "a second device: nothing before both have said 'They match'" |
| Removed or stolen device | New messages; stored ones once the share is gone | `whole/story` "a lost device is removed"; `engine-basic` "a device that is removed elsewhere closes, deletes what it had"; `store` "both stores open only with both halves"; `whole/lies` "opening: another half than before" |
| Workspace administrator | Old messages, and new ones unnoticed | `whole/search` "dump", "what the server printed", "emails", "push"; `malice` "later: a swapped identity stops both ways"; `whole/lies` "state and query: a device that waits is called one that has joined" |
| Somebody who reads the database or a backup | All text | `whole/search` "dump", "every binary column", "the files of the database", "every statement", "a backup of the workspace"; the server's half only in its sealed column |
| Somebody who can change the database | The text, once numbers were compared; a later change of a key is seen | `malice` "after comparing, only comparing again helps"; `own-keys` (all); `rules` "a device that its owner has not signed gets nothing"; `whole/lies` "query", "claim", "approve", "inbox" |
| Malicious server, or a changed release | The text on devices that don't load the changed app | `whole/lies` (all), `engine-malice`, `engine-repairs`. That a changed app can read everything is not a thing to test: it is so |
| Script fault, bad package or extension | Little: text only as text, strict CSP, the browser's half can't be exported | `browser` "the product's own CSP" and "stays a key that can't be exported" |

## A lie at each step

| Step | Lie | What happens | Test |
|---|---|---|---|
| Set up | A half that is empty, too short or nonsense | Refused, nothing is published | `whole/lies` |
| | "You are the first device" to one that joins | No identity is made | `engine-faults` |
| | "You have 0 keys left", a million, nonsense | After three such answers it makes no more for an hour | `whole/lies` |
| Open | Another half | Doesn't open, deletes nothing | `whole/lies` |
| | "You are another person", "another workspace", "another device" | Doesn't open that person's store | `whole/lies` |
| Join | Different keys to the two devices | The numbers differ, and the main device doesn't let it in | `whole/lies`, `number` |
| | A device that waits is called joined | Nobody sends to it; the message waits, and that is said | `whole/lies`, `rules` |
| Keys of others | A whole other identity at the first contact | **Not noticed. Only the security number shows it** | `malice` |
| | Another identity later | Stops both ways, the person decides | `malice`, `engine-malice` |
| | Devices without the person's signature | Get nothing | `whole/lies`, `engine-malice` |
| | One-time keys that are false, unsigned or missing | Nothing is sealed, the message waits. The library asks for others only after about 12 seconds | `whole/lies` |
| | False or missing keys of one's own | Private chat stops, no key is lost | `own-keys` |
| Chats | A number that belongs to somebody else | Refused | `engine-repairs` |
| Send | "Sent" as another message, in another chat, at a taken place, in ten years | No other message is touched | `whole/lies` |
| | More or fewer devices each time | Not followed for ever | `engine-malice` |
| Receive | A changed copy, a changed commitment | Lines without a text say so | `whole/lies`, `malice` |
| | The same again, another order, left out, another sender, another chat | Once; "missing" is shown; not shown | `engine-malice` |
| Delete | "The workspace removed it" | The text goes and a line says so. **A server can always make messages disappear** | `whole/lies` |
| Notices | Removals and new devices are kept quiet | The signed devices and the number stay the same; **the notice itself is missing** | `whole/lies` |
| Remove | "Done", and it isn't | This browser has deleted its keys and texts | `whole/lies` |
| Any route | Empty, null, text or huge in every field | No text leaves, nothing false is shown, and with the truth it goes on | `whole/lies` |

## What this can't see

- **The memory** of a browser or of the server, the swap file, and a file that was deleted but still lies on the disk outside of the database.
- **The session keys inside of a sealed copy.** The search knows the private keys and the halves, not each message key that Olm makes.
- **Files that a browser encrypts itself**, and formats that are not listed above. Which planted stores were not found is printed for each browser. Two weren't in any run: a text typed into a field and not sent (all three browsers), and sessionStorage in WebKit. Probably they are in memory alone, but this search can't tell that from a place it doesn't know.
- **WebKit with a service worker:** under Playwright on Windows the page is lost as soon as one has it, so WebKit runs without. Chromium and Firefox have it.
- **Real Safari, phones, a real push service, HTTPS, a server in production mode.** The browsers are those of Playwright on one computer.
- **How often or when** somebody writes, and with whom. The server knows that (section 6 of the plan, "What the server can see").
- **A mistake in the mathematics** of Olm or of its library.
