# Buddy Chat phase 4: files, pictures, video and the library

Design: `../specs/2026-12-26-buddy-chat-architecture.md`, sections 5, 7, 9 and 10, and
`../specs/2026-12-26-buddy-chat-and-next-modules.md`, sections 3 and 5.2. Decisions of phases 2 and 3 stay valid.

## Goal

People can send pictures, video and documents in a chat. Nobody except the sender knows of a file before the virus
scanner has passed it, and there is no setting that turns the scan off.

## Steps

| Step | Content |
|---|---|
| 4a Server | Upload in parts, encryption, scan, sending, download, library, storage limits, clean-up |
| Review | Security review |
| 4b Screens | Attach, progress, viewer, video, library, file filters in search, settings |
| Review | Screens review, live check with a real ClamAV |

## Decisions: upload and storage

| Topic | Decision |
|---|---|
| Upload | Start (name, size, chat), then parts of 8 MB, then finish. A lost connection continues from the last finished part. Parts can be sent again without harm. |
| Who | Somebody who may post in that chat, with the permission to send files. Checked at the start, for each part, at finish and at sending. |
| Limits | The smaller of plan and workspace size, 10 files in a message, 3 uploads at once for a person. The space is reserved at the start. The real number of bytes counts, not the announced one. |
| Space | Counts in the workspace's storage and has its own maximum by plan (10 and 100 GB). The existing alerts at 80% and 100% use it. |
| Where | The existing file store (disk, S3, Azure), in a new private area that `/uploads` can never serve |
| Encryption | Each file has its own random key, wrapped with the chat's key. Every block carries the file and its position, so blocks can't be swapped, dropped or cut off unnoticed. |
| Plain bytes | Never written to disk. Never a whole file in memory. |
| Unfinished | Deleted after 24 hours |

## Decisions: checking

| Topic | Decision |
|---|---|
| Order | Type by content, then the virus scan of the stored parts, then the look for locked or unreadable content. The parts that were scanned are the parts that are kept. |
| Allowed types | Pictures (JPEG, PNG, WebP, GIF, HEIC only as a download), MP4, WebM and MOV, common audio, PDF, Office and OpenDocument, text and CSV, ZIP. Name and content must agree. |
| Always refused | Programs, scripts, HTML, SVG, disk images, shortcuts, files with a password |
| Macros | Refused, unless the workspace allows them |
| Large archives | The scanner must be able to look at all of it. If it can't, the file is refused. "Not sure" never counts as clean. |
| Infected | Key destroyed first, then the parts deleted. The sender is told, administrators get an alert without the chat's name or text. |
| Scanner away | Files wait as "Waiting to be checked" and are checked later. Text keeps working. |
| Switching on | Only when the scanner passes the sample test: test virus, locked archive, file at the size limit. Repeated daily; a failure stops new files and alerts. |
| Old definitions | Alert after three days |
| Later discoveries | Files of the last 30 days are scanned again after a definitions update, slowly. An infected one is withdrawn. |
| Load | Two scans at once on a server, one for each workspace in turn, a time limit for each file, a lease so that a stopped server doesn't block a file |

## Decisions: sending and showing

| Topic | Decision |
|---|---|
| Sending | "Send" stores the text and the files as waiting. The message gets its number only when every file is clean. So others never see a gap, a file name or a "checking" line. |
| One file refused | Nothing is sent. The sender sees which file and why, and may send the rest. |
| Not allowed any more | Access, block, hold and membership are checked again at the moment the message gets its number. |
| Same request twice | One message |
| Pictures | Shown from a rebuilt copy without location and other hidden data. The original isn't kept. Limits on pixels and frames before decoding. |
| Small pictures | Made after the scan, encrypted like the file |
| Video | Plays from any point by byte ranges. A first picture only if the server has the tool for it; otherwise a plain tile. No conversion. |
| Download | Through the API for every request, with the access rule of the message. No public or shareable address. Fixed content type, `nosniff`, `attachment` for all but the rebuilt pictures, video, audio and PDF, a strict content policy, private caching. |
| PDF | Opens in the app's own viewer, never as a page of its own |
| Deleting a message | Deletes its files too, except on legal hold |
| Forward | A new file record with a key of the new chat. The bytes aren't uploaded again. The original can be deleted without breaking the copy. |

## Decisions: library, search and records

| Topic | Decision |
|---|---|
| Library | Per chat: pictures and video, documents, links, pinned messages. Only from messages the person may see. In pages. |
| Search | File names are encrypted and searchable like words. Filters: picture, video, document. |
| Reports | A report keeps copies of the reported message's files, under the report's key |
| Retention, hold, erase, export | Files follow their message. An export of a person's data holds the files they sent. Erasing destroys the key first. |
| Backup and move | The new area is included in backups, the storage move and the storage recount. |
| Dashboard | Real storage, files today, waiting, refused, and scanner state. Totals only. |

## Not in this phase

Voice notes, video conversion, link previews, a library across chats, screen sharing.
