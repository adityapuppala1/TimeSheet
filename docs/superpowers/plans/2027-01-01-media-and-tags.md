# Media and tags for announcements, surveys and learning

One set of building blocks for three areas: up to six pictures, videos or YouTube links with a text, `#hashtags`, and employees who are
mentioned. The server and the shared contract; the pages follow from `packages/shared/src/hrms-media.ts`.

## What each area had

| Area | Files | Who may see it | Version |
|---|---|---|---|
| Announcements | none | audience rule, asked at every read (`hr-announcements/mine.ts`) | `version`, also for a published one |
| Surveys | none | the same rule; only while it is open | `version`; fixed once people can answer |
| Learning | one video (25 MB) or document for a lesson of that kind, sealed in blocks of 4 MB, sent in ranges (`hr-learning/learning-files.ts`) | a record of the course, or the catalogue for a preview | `version` of the course |

The blocks, their keys, backup, the move to another storage, the recount and the sweep of unused files are reused from learning. New is only
what fills them: a file that arrives as a stream, so 100 MB are never in memory.

## Tables (migration `20270420100000_media_and_tags`, additive)

- `HrMediaItem`: one picture, video or link of an announcement, a survey or a lesson, with its place, alt text and, for YouTube, id and start.
- `HrTextTag`: a hashtag of a text, normalised, for the filter. Compared byte by byte, so accents stay different.
- `HrTextMention`: who a text names, whether it still does, and whether they were told. No time, as with the survey invites.
- `HrLearningFile`: two kinds more (`MEDIA_IMAGE`, `MEDIA_VIDEO`), and `width` and `height`. A file that is still arriving has `removedAt` set, so
  nothing can use it, and the sweep clears it when the server stopped in between.

`media` in a save is optional: a page that does not know it leaves it as it is.

## Routes, the same in `/api/hr/announcements`, `/api/hr/surveys` and `/api/hr/learning`

- `POST /media`: the file as the body (`application/octet-stream`), HR only. Answers `{ id, kind, mime, sizeBytes, width, height, url }`.
- `GET /media/:id`: HR: attached in this area, or the caller's own upload that is not attached yet.
- `GET /mine/media/:id`: a reader: attached to something they may see right now.
- `GET /mention-people?q=`: HR: name, job title and picture of employees.
- `GET /?tag=`, `GET /mine?tag=` for announcements and surveys, `GET /mine/catalogue?tag=` for learning.

They lie under the addresses of each area on purpose: the module switch, Roles & access, and the rule that nothing under `/surveys/mine` is in the
access log or in request telemetry apply without another list.

## Security

- The kind follows from the first bytes: JPEG, PNG, GIF, WebP, MP4, WebM. Never SVG. Pictures are drawn anew (`drawAnew`), so the place where
  one was taken and everything else hidden in it is gone; a GIF keeps moving.
- Scanned by the rule of the other HR uploads: with scanning switched on, no answer means no file. A video is scanned from its sealed blocks,
  before anything can open it.
- A file is attached only by who uploaded it, or where it is attached already.
- An `<img>` or `<video>` sends no sign-in header. So each area hands out an HttpOnly cookie for its own addresses that says which session
  asks; it goes through the same `requireAuth` as every request. An address alone opens nothing, and signing out ends it.
- YouTube: only the 11 characters of the id and a start are kept. The server never asks YouTube. The page shows `youtube-nocookie.com` after a tap;
  the only change to the CSP is that host in `frame-src`.
- AI gets the text of an announcement with `[person 1]` in the place of a mention, and no file.

## Mentions

The text holds `@[user id]`. Names are looked up at every read; for somebody who left it says "Former user". When somebody is erased, the id in
the texts is replaced by `@[former]` and the rows go. Somebody mentioned who may see it gets one notice without an email when it is published,
claimed first, so never twice. HR sees who will not be told (`inAudience: false`).
