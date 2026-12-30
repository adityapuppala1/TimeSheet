# Buddy Chat phase 1: foundation

Design: `../specs/2026-12-26-buddy-chat-and-next-modules.md` (sections 4, 5.3, 5.4, 5.6) and
`../specs/2026-12-26-buddy-chat-architecture.md` (that file wins where they differ). The trial is done; its results are in
the architecture file, sections 4 and 6.

## Goal

Plan, workspace switch, role access, encryption keys, settings and tables exist and are tested. No chat screen yet. With
the switch off, nothing in the app looks or behaves differently.

## Decisions

| Topic | Decision |
|---|---|
| Names | Code prefix `buddy`; API under `/api/buddy`; shared contract in `packages/shared/src/buddy-chat.ts` |
| Master key | `BUDDY_DATA_KEYS` and `BUDDY_DATA_KEY_ACTIVE`, same format as the HR ring. Must differ from the HR and general keys. Missing key: 503 at use, and the module cannot be switched on. |
| Key chain | Master key wraps a workspace key; the workspace key wraps each chat's key; the chat key encrypts messages. Search codes use a separate key derived for each chat. Separate derivation labels for every purpose. |
| Bound context | Workspace, chat, message id and field are bound to every ciphertext |
| Plan | Team and Enterprise. Starter can never have it. Sub-features: groups, files, AI help, Private chat (listed as not available yet). Per-plan largest file (100 MB default) and storage share. Exceptions for one workspace, as other modules have. |
| Roles | Buddy Chat, create groups, send files, use AI help, in the access catalogue |
| Settings | One row per workspace holding every choice in section 5.4 of the plan, with the approved defaults: off; people tagged Employee; anyone may message anyone; keep one year (30 days to forever); investigations off; 200 people per group, 1,000 at most; 100 MB per file |
| Cannot be on yet | File sharing, investigations, AI help and Private chat stay locked with a plain reason until their phase is built |
| Tables | Chat, member, message, reaction, contact, draft, saved, events, search word. Message key is chat then number. Files, links, reports and investigations come with their own phases. |
| Search table | chat, 8-byte code, block number, positions `VARBINARY(2048)`; block of 1,024 |

## Not in this phase

Sending messages, live connection, chat screens, files, Help articles and marketing text.

## Done when

- Migrations are additive, guarded and run twice without harm, for tenant and control databases
- Changing plan, switch or role each closes the module on its own, proven by tests
- Tampered, moved or wrong-key ciphertext is refused; key replacement works; no log or error holds text or keys
- New variables reach `.env.example`, both compose files, Helm and `docs/NEW_ORGANIZATION_SETUP.md`
- Platform admin and the new "Buddy Chat" settings tab match the mockups on phone, tablet and desktop, light and dark
