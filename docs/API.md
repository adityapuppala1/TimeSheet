# API Documentation

> **Audience:** integrators and engineers · **Type:** reference · [Documentation index](README.md)

Base URL: `/api`. Sections follow the product's areas, roughly in the order they were built. Three
surfaces have their own authentication and are the ones an external system usually wants:

- [Public API](#public-api) — bearer API keys (READ or WRITE scope) and signed outbound webhooks,
  for integrations.
- [MCP server](#mcp-server) — `POST /api/mcp`, for an AI assistant acting as one specific user.
- [Platform-admin console](#platform-admin-console) — the operator API, with its own login and its
  own JWT secret, never a tenant session.

Everything else is the tenant API the web app itself calls: a short-lived access token plus an
httpOnly refresh cookie, resolved to an organization by the request's `Host` header
([ARCHITECTURE.md § 4](ARCHITECTURE.md#4-request-lifecycle-a-normal-tenant-resolved-api-call)).

## Auth

- `POST /auth/login` `{ email, password, rememberMe }` — `rememberMe` omitted reads as `false`, and
  `false` gets a browser-session refresh cookie (no `Expires`); `true` keeps the 30-day one. Answers
  `passwordChangeRequired` (see below). The account is asked once more in the transaction that makes the
  session: a password reset, an account made inactive or password sign-in switched off while the password was
  being checked gives the usual `401` or `403`, and no session. Signing in again from the same browser keeps its
  session row; coming in another way (single sign-on after a password, a second step) ends that row and makes a new one.
  When no database connection becomes free in time: `503 SIGN_IN_CROWDED`, "Many people are signing in. Try again in a moment."
  The second step, `reset-password`, `change-password` and the two-factor changes answer the same; after the second step
  the message adds that a new code is needed. Any other route without a free connection answers `503 SERVER_BUSY`.
- `POST /auth/login/mfa` `{ mfaToken, code }` — the second step. `mfaToken` works once, for five minutes, and only while
  the password, the authenticator and the account are what they were at the first step. Otherwise
  `401 MFA_CHALLENGE_EXPIRED`, and no recovery code is used up.
- **Fingerprint or face** (`services/device-keys/`; codes and limits in `packages/shared/src/device-keys.ts`). A phone's app keeps an EC P-256 key and
  signs a question with it (ECDSA, SHA-256, DER). What it signs is UTF-8, joined with `\n`, with none at the end: `timesphere-device-key-v1`, `add` or
  `sign-in`, the origin the app has opened, the workspace's id, the key's id, the question. A question lasts two minutes and takes one answer, right or wrong.
  - Signing in: `POST /auth/login/device-key/options` `{ keyId }` answers `{ keyId, workspaceId, challenge, expiresInSeconds }`, for unknown ids as well. Then
    `POST /auth/login/device-key` `{ keyId, challenge, signature, rememberMe? }` answers what `/auth/login` answers. `401 DEVICE_KEY_REFUSED` for every reason
    that has to do with the key or the account, `401 DEVICE_KEY_CHALLENGE_EXPIRED` for a question that is too old or was answered. Five wrong answers lock that id.
  - Adding: `POST /auth/device-keys/options` `{ password, code? }` gives the question, then `POST /auth/device-keys`
    `{ keyId, challenge, kind, publicKey, signature, name }`. `GET /auth/device-keys` lists them, `DELETE /auth/device-keys/:id` removes one. At most five.
    Removing your own phone leaves its open session, which `/auth/sessions` ends. An administrator who removes one ends every session that person has through a phone's key.
    An administrator has `GET /users/:id/device-keys` and `DELETE /users/:id/device-keys/:keyId`, a super admin `GET|PUT /auth/device-keys/settings` `{ enabled }`.
  - Only for sessions that came in with a password or such a key. `403` while the workspace takes single sign-on only or has switched it off, and when the
    request's `Origin` doesn't lead to this workspace.
  - A key counts for the password and the second step it was added with. Another password, address or authenticator ends it, and so does closing the account.
- `POST /auth/refresh` `{ refreshToken }` — `401` once the session has been idle longer than
  `SESSION_IDLE_TIMEOUT_MINUTES` (when set). A replay of the previous secret inside the 30-second
  grace window returns an access token only — no new secret, no `Set-Cookie` — so two tabs
  refreshing together no longer sign each other out. For 30 seconds after the same browser signed in again, any other secret
  gets a `401` and no more; at all other times it also ends the session. If the request carries an `Origin`, it must be
  allowed for the request's own `Host`.
- `POST /auth/logout` — **no `requireAuth`**, so it works during maintenance, in grace, and with an
  expired access token: it revokes the session named by the refresh cookie (and by the access
  token's `sid` when one is sent), always clears the cookie, and always answers `204`.
- `POST /auth/forgot-password` `{ email }` — always `202`, sent **before** any lookup so the timing
  says nothing about the address. Every request counts against 10 per 15 minutes per IP
  (`middleware/auth-limits.ts`; the workspace finder's `/workspaces/start` has its own 60, because an
  office behind one address signs in through it), and at most 3 links per address per hour are sent (counted in the
  database, so it holds across replicas). Sends nothing while the workspace's password sign-in is
  off (`requireSsoOnly` or `passwordLoginEnabled: false`).
- `POST /auth/reset-password` `{ token, password }` — the token is `<selector>.<verifier>` (an indexed
  16-character selector plus a 48-character verifier stored as SHA-256): one lookup, one constant-time
  compare. Legacy 48-character tokens still redeem until they expire. Spending is one conditional
  update, voids the person's other outstanding links, re-checks the account is ACTIVE, lifts any
  sign-in lockout on it, and sends `account.password_changed`. **403** while password sign-in is off.
- `POST /auth/change-password` `{ currentPassword, nextPassword }` — also voids outstanding reset links. A reset or another
  change that lands first is never written over: `409 PASSWORD_CHANGED`, or `401 SIGNED_OUT` when it ended this session.
- **Whoever is stopped in the middle changes nothing.** Every change of an account, a role, a password, two-factor or a way of
  signing in asks again about the person who makes it, in the transaction of the change: `401 SIGNED_OUT` when their session was
  ended or their account is no longer active, `403 ROLE_CHANGED` when their active role was changed, and `409 USER_BUSY` when
  somebody changes the same accounts at that moment (try again).
- `GET /auth/me` — carries `passwordChangeRequired`, and `deniedModules`: the keys the active role has lost (see
  [Roles & access](#roles--access)). Sign-in, the two-factor step and switching role answer the same field. `permissions` is already
  without the keys that went with those modules. Two more lists explain them: `planModules` (left out by the plan) and `closedModules`
  (switched off for the workspace, whatever the role). They only hide menus and pages; the services keep their own checks.

**Password policy** (`utils/password-policy.ts`), on change, reset, the welcome link, and every
password an admin types (create, CSV, single and bulk reset): at least 8 characters, at most **72
bytes** of UTF-8 (bcrypt's input limit), not one of the ~3,000 most common passwords, and not equal to
or containing the email address's local part. `422` with the reason otherwise.

**`PASSWORD_CHANGE_REQUIRED`.** While `User.mustChangePassword` is set (admin create, admin or
platform reset) and the session was established by a password or a phone's key (`Session.authMethod =
PASSWORD` or `DEVICE_KEY`), `requireAuth` answers `403 { code: "PASSWORD_CHANGE_REQUIRED" }` on everything except
`/auth/me`, `/auth/change-password`, `/auth/heartbeat`, `/auth/logout` and `/auth/logout-all`. SSO and
LDAP sessions are not held. The SPA renders a forced change-password screen.

**Lockout.** Five failed sign-ins for one address (password or LDAP, per workspace, per process)
lock it for 5 minutes; while the count lives, each further failure re-locks it for 15, then 60
minutes — never longer. A success or a completed reset clears it; 15 quiet minutes after a lock ends
forgive it. `429` with the minutes left.

**Audit.** `auth.login_succeeded`, `auth.login_failed` (address and reason, never the password; GUEST
actor), `auth.logout`, `auth.password_changed`, `auth.password_reset_requested`,
`auth.password_reset_completed`, `auth.device_key_added`, `auth.device_key_removed` (never the key or a signature), and for SSO `auth.sso_login` and `user.sso_provisioned`.
- `GET /auth/heartbeat` — deliberately tiny authenticated liveness beat the app shell polls
  every 15s. Its 401 is how a server-side session revocation (admin force-logout, another
  device's sign-out) reaches an open tab within seconds; it also keeps `Session.lastSeenAt`
  honest for idle-but-open tabs

While a maintenance window is active (see the Maintenance mode section below), every
authenticated route and every login method answers `503 { code: "MAINTENANCE" }` for
non-SUPER_ADMIN users — clients must treat that code as "show the maintenance page", not as an
outage or an auth failure.

**SSO callback claim checks.** `GET /auth/sso/:provider/callback` refuses a **Google** sign-in with
**403** unless the ID token asserts `email_verified: true`. The account is matched (or created) by
email address alone, so an address Google has not verified cannot be allowed to name an account;
every Workspace account and every confirmed consumer account carries `true`. **Microsoft is not held
to this rule** — Entra v2 ID tokens normally omit `email_verified`, and requiring it would refuse every
Microsoft sign-in. A Microsoft sign-in through a multi-tenant authority (blank tenant ID, or
`common` / `organizations` / `consumers`) succeeds but logs one `[sso]` warning with the token's
tenant ID, never the user's email — see
[DEPLOYMENT.md § SSO across workspace subdomains](DEPLOYMENT.md#sso-across-workspace-subdomains).

**SSO since 2026-10.**

- **Failures redirect, never render JSON.** Start, callback and ACS errors go to
  `<that workspace's login URL>?sso_error=<code>` — `cancelled` (the IdP's `access_denied`),
  `expired`, `email_unverified`, `inactive`, `seat_limit`, `maintenance`, `not_provisioned`,
  `not_allowed`, `config` or `failed` — or to the `APP_BASE_URL` login when the workspace can't be
  known. Only `failed` and `config` are logged, by error name and message, never the URL.
- **Start routes resolve the workspace like every other route**, verified custom domain first
  (`middleware/tenant.ts#resolveRequestOrgSlug`).
- **Just-in-time accounts.** `OrgSsoConfig.jitEnabled` (default `true`) and `jitAllowedDomains`
  (JSON array; `NULL` = any). An identity with no account is refused with `not_provisioned` when JIT
  is off or its email domain is not listed; for Google, a non-`gmail.com` address must also carry an
  `hd` claim in the list. A created account gets its `UserRole` row, a workspace-directory row and a
  Stripe seat sync, writes `user.sso_provisioned`, and notifies active super admins
  (`sso.user_provisioned`). Existing users are still matched by email.
- **Microsoft directories.** A NEW Microsoft configuration with a blank, `common`, `organizations`
  or `consumers` tenant, or un-pinning a pinned one, is `422`. An existing blank one can still be
  saved and the response carries `warnings[]`. Every Microsoft sign-in upserts
  `OrgSsoObservedTenant(org, tid, emailDomain)`; `GET /settings/sso` returns `microsoftDirectories`
  (with the caller's own latest directory as the suggestion) behind the card's **Restrict to my
  directory**.
- **SAML.** Either a signed response or a signed assertion is accepted; unsigned and
  multiple-assertion responses are refused. `idpCert` may hold several PEMs (rollover); clock skew
  is 180 s. Request IDs live in the control-plane `SamlRequestId` table (10-minute TTL, consumed
  atomically), so start and ACS may hit different replicas. The issuer, `Destination` and
  `Recipient` are checked against the workspace's ACS hosts — enforced on configurations with no
  recorded sign-in, warned about on proven ones. Email comes from `email`, `mail`, OID
  `0.9.2342.19200300.100.1.3` or Entra's `…/claims/emailaddress`; NameID only in emailAddress or
  unspecified format; it must be a syntactically valid address.
- `GET /auth/sso/saml/metadata` serves SP metadata; `GET /settings/sso` returns `registration` —
  the absolute OAuth redirect URIs, ACS URL, SP entity ID and metadata URL.
- **Settings guards.** While `requireSsoOnly` is on, a PATCH that would leave no enabled, complete
  provider with a recorded sign-in is `409`. `POST …/test` is plan-gated (`403`), follows redirects
  hop by hop through the egress guard, returns generic LDAP errors when `ROOT_DOMAIN` is set, and
  stores a Microsoft result as `UNVERIFIED` (credentials are only proven by a real sign-in). LDAP
  replaces every `{{email}}` and refuses a filter that matches more than one entry (`409`).
- **SCIM** reads `application/scim+json` bodies, and accepts `active` as a boolean or a
  case-insensitive `"true"`/`"false"` string (Microsoft Entra sends `"False"`), with or without a
  `path`. Deprovisioning (PATCH `active:false` or DELETE) the workspace's last active super admin is a
  SCIM `409` — assign another first.

## Sessions and device identity

`GET /auth/sessions` lists the caller's own live sessions; `DELETE /auth/sessions/:id` ends one.

**One browser is one row.** `establishSession` used to INSERT on every sign-in, and nothing ever
collapsed or reaped the result — so a person signing in from one machine accumulated one "active
device" per sign-in. Measured on a development workspace before the fix: **7,486 live sessions for
a single user**, 6,952 carrying the identical Chrome-on-Windows user-agent string. Both surfaces
that read this table exist to answer *"is there a session here that shouldn't be?"*, and that
question is unanswerable in a list of seven thousand identical rows.

Two mechanisms, doing different jobs:

| Mechanism | Covers | Behaviour |
|---|---|---|
| `Session.deviceId` | Browsers | An opaque id in a long-lived httpOnly cookie. A repeat sign-in **replaces** that device's row — new secret, new expiry, same row. |
| `MAX_ACTIVE_SESSIONS_PER_USER` (10) | Everything else | Cookie-less clients (curl, MCP, native apps), rows predating the column, and genuinely-many-devices users. Evicts **least recently used** — and **only sessions idle for 15+ minutes**. |

> **`deviceId` is not an authenticator and must never be treated as one.** It carries no claim
> about who the holder is — it only groups rows. The lookup is `(userId, deviceId)` **and** a
> matching `userAgent`, and it only ever runs *after* credentials have been verified, so forging,
> copying or clearing the cookie buys an attacker nothing they did not already have. A bad value
> simply fails to match, which degrades to the old behaviour (a new row) rather than to a shared
> one. That is also why it is unsigned: a signature would imply the value is trusted for
> something, and it is not.
>
> Reuse **clears the rotation grace window** (`previousRefreshHash`, `refreshRotatedAt`). Signing
> in is a fresh credential, not a rotation, so the pre-login secret must die immediately — a token
> that survives a re-authentication is exactly what `refresh`'s reuse detection exists to catch.

> **An active session is never evicted, however far over the cap.** The cap is a *target*, not a
> hard ceiling. A blunt cap is not merely imprecise here — it is a way for one client to sign
> another out: a script or integration polling `/auth/login` would push a person's real browser
> session past the rank cutoff and revoke it, and the victim would see a 401 on a token minted
> minutes earlier. (This is not hypothetical; the e2e suite reproduced it before the rule changed.)
> Idleness is therefore the eviction condition, and 15 minutes is the same window
> `maintenance.service.ts` already uses for "using the app right now" — one idea, one number. Ten
> genuinely-active sessions all survive; they are swept as they go quiet.

**The response is decoded, not raw.** Each row carries `device` ("Chrome on Windows 10/11"),
`browser`, `os`, `formFactor`, `lastSeenAt`, and `privateNetwork` — and deliberately **not** the
raw `userAgent`, which is a fingerprinting surface with no remaining purpose once the label exists.
Rows are ordered by **last activity**, because "which of these is stale?" is the question being
asked and creation time answers a different one. The same `parseUserAgent` already backed the
admin who's-online panel; this route simply stopped being the exception.

## Workspace branding

The workspace's own logo and display name — what makes the product read as the customer's.

- `GET /branding` — **public** (tenant-resolved by host, exactly like `/auth/sso-methods`).
  Returns `{ displayName, hasLogo, logoVersion }`. `logoVersion` is a stamp that changes on every
  upload; the client appends it to the image URL so a new logo is a new URL rather than a stale
  cache.
  Also `phoneDesign` `{ enabled, look, fixed }`: which design the sign-in page has on a phone; not who set it.
- `GET /branding/logo` — **public**. Streams the image, or 404s when none is set (the client then
  renders the product mark). Cached for a day, which is safe precisely because the URL carries
  `?v=<logoVersion>`.
- `POST /branding/logo` — SUPER_ADMIN, `multipart/form-data` field `logo`. Reuses the avatar
  uploader (PNG/JPG/JPEG/GIF, 5 MB) and re-encodes through sharp: metadata stripped, polyglots
  broken. Scaled to **fit** 512×160 and written as PNG — a logo is a designed mark, so it is never
  cropped square (an avatar is), and PNG keeps the transparency that a JPEG would paint black on a
  dark theme. Audited; the previous file is unlinked best-effort.
- `DELETE /branding/logo` — SUPER_ADMIN. Clears the row and unlinks the file. Audited.
- `GET /branding/phone-design`, `PUT /branding/phone-design` `{ enabled, look, fixed }` — SUPER_ADMIN. The new phone design: on or off,
  the look people start with (`professional` or `classic`), and whether it holds for everybody. Everybody else gets it with
  their own session, as `phoneDesign`. Audited.
- `POST /weather` — anybody signed in. The weather where the person is: `{ latitude, longitude }` of their device, rounded to two decimals there
  and again here (a body and not the address, so that it is in no access log), or `{}` for a rough place from their internet address. Never the
  office's. Answers `{ source, code, temperature, night, at, coordinates, approx, note? }` or 204: off, no place, or no forecast that is still good.
  `source`: who gave the forecast, `met` (the Norwegian Meteorological Institute) or `open-meteo` (servers with its key); its credit must be shown with the details.
  `code`: `clear`, `cloud`, `rain`, `fog`, `heat`, `snow`, `storm`. The forecast is that of the nearest point of a 0.1° grid; `coordinates` are those sent. Also, each only when known: `accuracyKm` (rough place), `place { city,
  region?, country }`, `feelsLike`, `today { high, low, rest? }` (`rest: true`: of what is left of the day), `humidity` (%), `wind { speed, from? }` (m/s, degrees), `rain { hour, six?, chance? }`
  (mm, %; no chance from `met`), `uv` (from `met` only under a clear sky), `uvMax` (not from `met`), `sunrise` and `sunset` (the next of each), `hours` (up to eight of `{ at, code, night, temperature }`). `note`:
  `RAIN_AT_END` or `SNOW_AT_END` (when the caller's shift ends today), `HEAT` (until), `STORM` (from), each with `at`. 422 `WEATHER_BAD_PLACE`;
  429 `WEATHER_TOO_MANY_PLACES` after twelve new places in an hour. A position is never stored.
- `GET /weather/settings`, `PUT /weather/settings` `{ enabled }` — SUPER_ADMIN. Everybody else gets `weather: true | false` with their own
  session. Audited.
- `PATCH /branding` `{ displayName }` — SUPER_ADMIN; `null`/empty restores the product name.

**Why the read half is unauthenticated, and why the bytes are not under `/uploads`:** the logo has
to render on the login page, where nobody is signed in and no signed file grant can be minted — and
a company's mark on their own sign-in screen is public by construction. Rather than carve an
exception into the `/uploads` grant gate, branding gets its own storage subtree that
`isInsideNonPublicSubtree` refuses outright, with these routes as its only reader. A test pins both
halves of that (`tests/unit/branding-storage.test.ts`).

## Maintenance mode

- `GET /maintenance/status` — **public** (tenant-resolved, 240 a minute for each signed-in person, or for each IP
  without a sign-in). Returns
  `{ phase: "off"|"scheduled"|"active"|"ended", scheduledStartAt, scheduledEndAt, message }`;
  window and message are `null` whenever the mode is disabled. This is what the lockout page and
  the in-app countdown banner poll.
- `GET /maintenance/admin` — SUPER_ADMIN. Settings + phase + who's online now (unrevoked,
  unexpired sessions active in the last 15 minutes, deduped to people).
- `PATCH /maintenance/settings` `{ enabled, scheduledStartAt, scheduledEndAt, message }` —
  SUPER_ADMIN. Enabling requires a coherent window (start, end, end > start, end in the future);
  disabling never validates, so a stale schedule can always be cleared. Audited.
  **Refused with `409 MAINTENANCE_PLATFORM_MANAGED` while the current window was armed by the
  platform across the fleet** (4.0.0). The check runs BEFORE validation, so an administrator who
  cannot change the window at all is told that rather than told their dates are wrong. `GET
  /maintenance/admin` and the public `GET /maintenance/status` both carry `managedByPlatform`
  and `managedByLabel` so the card can go read-only and the lockout page can name who holds it —
  a locked-out employee otherwise chases their own admin for an answer that admin does not have.
  Only the platform's own clear releases it; the flag rides with the window rather than
  outliving it, so a workspace arming its own window afterwards owns it completely.
- `POST /maintenance/force-logout` — SUPER_ADMIN. Revokes every non-SUPER_ADMIN session
  server-side. Audited; returns `{ revokedSessions }`.
- `POST /maintenance/notify` — SUPER_ADMIN. In-app + email warning to online non-admins quoting
  the window; requires the window to be enabled and scheduled. Email leg gated by the
  `emailMaintenanceScheduled` notification toggle. Audited; returns `{ notified }`.
- `GET /maintenance/health` — SUPER_ADMIN. Live vitals of the API instance answering: CPU
  (two-sample usage %, cores, load averages where the OS provides them), memory (system +
  process RSS), disk (`fs.statfs` on the app's volume), network/latency (tenant + control-plane
  DB pings, event-loop lag, interface addresses), and a per-component checklist (API, both
  databases, mail transport). Never throws — a dead dependency reports `ok: false` on its
  component. Behind a load balancer this is one replica's view; `server.hostname`/`pid` say
  whose.

## Users

- `GET /users?search=&role=&status=&page=1` — each row also carries login visibility:
  `online` (live — an unrevoked session active in the last 15 minutes), `lastSeenAt`,
  `firstLoginAt` (stamped once on the very first login; null for accounts predating the column,
  deliberately not backfilled) and `lastLoginAt`
- `POST /users/:id/force-logout` — revokes every session that user has, server-side; their next
  request 401s and the refresh fails. Only a SUPER_ADMIN may target another SUPER_ADMIN.
  Audited; returns `{ revokedSessions }`
- `POST /users` — accepts an optional `designation` (free-text job title, display-only — separate
  from `role`, which governs permissions). A duplicate email answers a clear `409` — including
  when the collision is with a soft-deleted account, which is invisible in every list (this used
  to leak an unhandled 500)
- `POST /users/bulk` — CSV bulk-import, same optional `designation` column per row
- `PATCH /users/:id` — `designation` updatable independently of every other field. An active super admin may give any role to anyone,
  themselves included (the plan check for HR roles stays); a role they add to their own account is audited as
  `user.self_role_granted` with the role names, and one they take off again (any but SUPER_ADMIN) as `user.self_role_removed`. Nobody
  else may give themselves an HR role
- **Account type.** Every user row carries `accountType`: `EMPLOYEE` (default), `EXTERNAL` or `SYSTEM`. Only employees count in
  attendance, leave, work from home, comp-off, the roster, payroll, HR lists and reports. `SYSTEM` belongs to the app (service accounts
  and AI identities) and can be neither chosen nor changed: `409 ACCOUNT_TYPE_SYSTEM`. `POST /users` and `PATCH /users/:id` accept
  `accountType` (EMPLOYEE or EXTERNAL); setting it is for SUPER_ADMIN, otherwise `403 ACCOUNT_TYPE_FORBIDDEN` (sending the stored value
  back is no change). A change is audited as `user.account_type_changed` with the user id, the field and the two values.
  - **What an EXTERNAL account with the EMPLOYEE role can't open:** the org chart and people search, celebrations, setting a stand-in
    for leave, ticket, cost and security reports, blueprints, AI agents and workflows (`services/external-access.ts`):
    `403 CLOSED_FOR_EXTERNAL`. `deniedModules` of `/auth/me` names these modules, so menus, Ask AI, MCP and notices follow.
    Open inside them is what is its own anyway: `/team/reports` (and `hours-trend`), `/team/sla-summary`, `/team/escalations`,
    `/team/timesheet-anomalies`, `/reports/employee-summary`, `GET /leave/delegations` and its `revoke`, `GET /flows/waiting` and
    `POST /flows/runs/:runId/decision`.
  - **Limited to the projects it is a member of** (`services/project-only.ts`), otherwise **404**: requirements documents (the
    document's project; without one, every related ticket must be in its projects) and goals (every link must be such a project or a
    ticket in it). Without a project neither is shown. A document is shown once it is `READY`, without the interview and the uploaded
    source, and only its reading addresses answer. Search, Ask AI and a ticket's `documents` follow. With any higher role it has
    what that role gives.
  - From EXTERNAL to EMPLOYEE the same save must carry `joinDate`, the day they are employed from: otherwise
    `422 EMPLOYED_FROM_REQUIRED`. Leave, attendance and payroll count from that day.
  - `GET /users/:id/account-type-impact` *(SUPER_ADMIN)* → what stops counting when the account becomes External, for the warning in the
    edit dialog: the counts `openLeave`, `rosterDays`, `openChecklists`, `openExits`, `corrections`, `workFromHome`, `compOff`,
    `overtime`, `payRequests`, `expenseClaims` and `equipment`, and `payrollMonths` (YYYY-MM, oldest first): every month that is not
    locked in which they have attendance, leave or hours, and the current one. They are left out of those months completely.
  - Accounts made by SCIM or by the first single sign-on are always EMPLOYEE; a super admin changes the type afterwards.
  - `GET /users/paged`, `GET /users/export.csv` and the filter of `POST /users/bulk-action` take `accountType`.
  - **Refused for a non-employee** with `409 NOT_AN_EMPLOYEE`: a punch in (web and kiosk), a correction, overtime, comp-off, optional
    holiday, leave, work-from-home or expense request, a balance adjustment, a resignation or a new exit, and a pay change. Leave sent by
    an integration is stored as REJECTED with the reason; a punch from a device matches no employee. A punch out, and deciding or
    cancelling something that was already open, still work. Approving a waiting attendance
    correction is refused the same way and it stays pending; it can be rejected.
  - **Payroll.** A locked month keeps its saved figures. A month that was locked and opened again keeps the External people of its last
    saved version when it is counted again. Any other open month leaves them out completely; `leftOut` in `GET /leave/payroll` names them.
- `DELETE /users/:id`
- `POST /users/:id/reset-password` — also revokes every session the target has, the same as the
  emailed reset does; an admin reset is usually a response to a compromise, and a new hash alone
  evicts nobody
- **Links that were mailed before** (reset, welcome) stop working with every password reset by an admin, single, bulk or from the
  platform console, and with every change of address. If the change of address ended a link to choose the first password, the server
  mails a new one to the new address, and `PATCH /users/:id` answers `newLink: { sent }` as well.

**Who may act on whom** (`services/user-authority.service.ts`, every single-user and bulk route):
only a SUPER_ADMIN may act on an account that holds SUPER_ADMIN (primary role or a `UserRole`
grant) or grant SUPER_ADMIN — `403` otherwise, and no password comes back. Deactivating, deleting or
removing roles from your own account is `422` (a super admin may remove any of their own roles but SUPER_ADMIN), and so is anything that would leave no active super
admin (a holder is an ACTIVE account whose primary role is SUPER_ADMIN **or** which holds a
`UserRole` row for it). A user becoming ACTIVE needs a free seat (`402`; bulk ACTIVATE is refused
whole), and every seat-changing path syncs the Stripe quantity, reconciled nightly at 03:50. A
manager must be ACTIVE and must not close a reporting loop (`422`; in the CSV import that row's
manager link fails). A typed password must meet the password policy (above).

### Deactivated people in the UI

**One rule, one definition, one boundary.** `apps/api/src/services/people-visibility.service.ts`
exports `NOT_DEACTIVATED` (`status != INACTIVE` **and** `deletedAt IS NULL`) plus
`resolveVisiblePeopleNames` / `withoutHiddenPeople`, and every screen-facing per-person breakdown
resolves its names through it. Deactivating somebody removes **their own numbers from the screens**
and nothing else.

**Why the predicate is "not INACTIVE" rather than "is ACTIVE".** `PENDING_VERIFICATION` is somebody
invited but not yet verified — on their way in, not out. Under `status: "ACTIVE"` a new joiner would
be missing from their own manager's team page until they clicked a verification link. Several older
queries *do* filter `status: "ACTIVE"`, because they answer a different question ("who can be
staffed, assigned or emailed", where an unverified account genuinely does not qualify); those are
deliberately left alone, and a call site reading `...NOT_DEACTIVATED` cannot be mistaken for one.

| Narrowed (a screen) | Untouched (a record) |
|---|---|
| `/reports/leaderboard`, `/reports/ticket-summary` `byAssignee`, `/reports/ticket-insights` workload heatmap | `/reports/export.{csv,xlsx,pdf}`, `/reports/timesheets/:id/export.csv` |
| `/reports/analytics` `utilisation` + `approvalLatency.byApprover` | The weekly digest, the practice update, every scheduled email |
| `/team/reports`, `/team/reports/:id/hours-trend`, `/team/sla-summary`, `/team/timesheet-anomalies` | The audit log, and anything answering "who did this" |
| `/tickets` `byReporter` (which is also the "Raised by" picker) | `/users` and the bulk actions — where you go *to find* the inactive account |
| Ask AI's Insights snapshot (`Top workload by assignee`) | Notification targeting, SCIM |

**Totals are never recomputed.** A hidden person's tickets still count in `total`, their hours still
count in `totals.hours` and `totals.people`, and their approvals still move the median. The work was
really done; only the named row goes. Each narrowed payload therefore carries a count of what it
dropped — `hiddenInactive`, `hiddenInactiveAssignees`, `hiddenInactivePeople`, `hiddenNotEmployees` (External people),
`hiddenInactiveApprovers` — so the UI can print a footnote rather than looking like it lost data.
All are **optional** in the web client's types, so a newer SPA against an older server degrades to
no footnote instead of to `undefined`.

**The work itself is never hidden.** A ticket assigned to somebody who has left stays on the board
and in every count, because somebody has to notice it and reassign it.

Guarded by `apps/api/tests/unit/inactive-people-hidden.test.ts`, which drives the real routers over
a directory containing one of each kind of person — including the boundary cases: the export's
`where` builder must carry no status predicate, and the export must still name a reviewer who has
since been deactivated.

## Projects

- `GET /projects`
- `POST /projects`
- `PATCH /projects/:id`
- `POST /projects/:id/modules` `{ name }` — 1 to 160 characters, otherwise **422**; **404** for an unknown or deleted project
- `POST /projects/modules/:id/submodules` `{ name }` — the same; **404** for an unknown module

### Activity types

The catalog behind the timesheet form's **Activity** field. Administered on the Projects screen,
because it is the same kind of thing as a module — a dimension you slice logged work by — under
the same `projects:manage` right.

- `GET /activity-types` — readable by **any** signed-in user: everyone who logs a timesheet needs
  it, and an `EMPLOYEE` holds none of the manage rights. `?all=true` additionally returns disabled
  rows and needs `projects:manage`; offering a retired activity in the logging picker is the thing
  disabling it was meant to stop.
- `POST /activity-types` — `{ name }`. A duplicate returns **409**, and a duplicate of a *disabled*
  row says so, pointing at re-enabling rather than creating a second one.
- `PATCH /activity-types/:id` — `{ name?, isActive? }`.
- `DELETE /activity-types/:id` — **only when nothing was ever logged under it.** Otherwise
  **409** with the entry count and the advice to disable instead.

> **`Timesheet.activityType` stays a string, not a foreign key** — the same reasoning
> `ticket-type.controller.ts` records for `Ticket.type`. An entry is a record of work that
> happened; a manager renaming or retiring an activity a year later must not rewrite, or orphan,
> the history logged under it. The name is copied onto the row at write time, and this catalog
> governs what the **picker** offers, not what the past says.
>
> The `ActivityType` table had been seeded since the first migration and **nothing ever read it** —
> both apps imported a frozen twelve-item array from `@timesheet/shared` instead, so a workspace
> whose work did not fit those twelve words had no way to say so short of a redeploy. When the
> table is empty the list route falls back to those defaults (marked `seeded: true`, with a
> `seed:` id) so a workspace whose seed never ran still gets a usable form.

## Timesheets

- `GET /timesheets?from=&to=&userId=&projectId=&status=`
- `GET /timesheets/team-roster` — **who the viewer's team views cover**, for the home page's Daily logging
  status card. Returns `[{ id, name, managerId, managerName }]` for active, non-agent people, ordered by name.
  Scope is the same `teamScopeUserIds` rule as `GET /timesheets?scope=team`: everyone for `users:manage`,
  otherwise the caller plus their direct reports (for someone who manages nobody, just themselves). It exists
  because entries alone cannot show someone who logged nothing — an unfilled day is the absence of rows.
  Registered ahead of `/:id` so it is not read as an entry id.
- `GET /timesheets/:id` — **one entry in full**: project/module/submodule, the linked ticket, the
  author, the reviewer, every attachment (with a signed download URL) and the identity badge. Your
  own entries always; anyone's with `reports:view` or `timesheets:approve`. A 404 — never a 403 —
  for anything else, because "this entry exists but isn't yours" is itself information about a
  colleague's work. Exists as a route rather than a lookup in the list because the list is capped
  at 100 rows, so an older entry reached by deep link is simply not in it.
- `PATCH /timesheets/:id` — **correct an entry after the fact**. Accepts any subset of
  `projectId`, `moduleId`, `submoduleId`, `ticketId`, `activityType`, `taskDescription`,
  `workDate`, `startTime`, `endTime`, `notes`. Deliberately NOT `status` or `billable` — those are
  decisions with their own routes, notifications and rate-freezing behaviour, not descriptions of
  work. The supplied fields are merged onto the stored row and the **result** is validated, so
  changing the project cannot leave a module belonging to the old one.
- `POST /timesheets/:id/submit` — **move an existing `DRAFT` into the approval queue.** Until this
  existed, "Save draft" was a one-way door: `saveTimesheet` only ever CREATES a row, so a draft
  could be edited forever and never actually submitted, and the only ways out were to delete it and
  re-type the whole entry or to leave it in History as permanently unsubmitted work. It runs
  *everything* a fresh submit runs, because it is the same event — the identity gate, `submittedAt`,
  the SLA `approvalDeadline` from the project's own setting, both notifications, and the
  `timesheet.submitted` domain event the SLA sweeps and digests read. `DRAFT` only: a `SUBMITTED`
  entry is already queued, and re-submitting a decided one would quietly reopen something a reviewer
  already closed. The author, or `TIMESHEETS_APPROVE` on their behalf.
- `POST /timesheets/:id/attachments` (multipart, field `attachments`) and
  `DELETE /timesheets/:id/attachments/:attachmentId` — add or remove evidence on an existing
  entry, through the same processing pipeline (WebP re-encode, gzip, structured filename) the
  create path uses.
- `POST /timesheets/draft`
- `POST /timesheets/submit` — both (and their `-with-files` forms, and the MCP `log_timesheet_entry` tool,
  which share one function) refuse a `workDate` in the future **or older than the workspace's back-date
  window** with `422`. The window is `GlobalTicketSettings.timesheetBackdateDays`, set by a super admin on
  Workspace Settings → Ticketing → Timesheet back-dating: a number of days (default **7**; `0` is today only)
  or `null` for **no limit**. `PATCH /settings/ticketing` accepts `timesheetBackdateDays` as an integer
  `0–365` or `null` (not a string — `null` is "no limit", and coercing it would give `0`). Every role's date
  picker reads the value from `GET /settings/effective-flags` (`timesheetBackdateDays`). The past limit
  carries `code: "TIMESHEET_TOO_OLD"` and names the earliest accepted date; "today" is the author's own
  calendar (their profile time zone), not the server's. The same limit applies when
  `PATCH /timesheets/:id` **changes** `workDate` and when `POST /timesheets/:id/submit` is called on a draft
  whose date has aged past it. A `PATCH` that leaves the date alone is a correction and is not refused. A
  workspace whose settings row does not exist yet has the default 7; a row with a null column has no limit.
  `TIMESHEET_BACKDATE_DAYS` (the default) and `TIMESHEET_BACKDATE_MAX_DAYS` (365) are in `@timesheet/shared`.
- `PATCH /timesheets/:id/approve`
- `PATCH /timesheets/:id/reject`

  **Who may decide** (`services/timesheet-approval-scope.service.ts`, both cores and bulk): never the
  entry's author, and never an approver who sits BELOW the author in the reporting line (deciding your
  own manager's hours) — `403` for every role, admins included. Two exceptions keep every entry
  decidable: an author with no (non-deleted) manager may be decided by any other approver, and an
  author who is the workspace's only eligible approver (counting every role people hold, not only the active one) may decide their own (audited
  `soleApprover: true`). The face check is spent only after these checks pass. An SLA escalation goes
  only to someone who may decide the entry, else to nobody. The approver's notice is its own template,
  `timesheet.awaiting_review`, under the `emailSlaBreach` toggle. Each decision writes with
  `updateMany … where status = SUBMITTED`; a row someone else just decided answers `409` and sends no
  second email or audit. A rejection — single or bulk — notifies and audits each row.
- `GET /timesheets/approval-queue` — `TIMESHEETS_APPROVE`. The queue, filtered in SQL: `status`
  (SUBMITTED by default; APPROVED/REJECTED/DRAFT/ALL), `projectId`, `activityTypeId`, `from`/`to`,
  `search`, paged (`page`, `pageSize` ≤ 100), with facets over the whole scope and `awaitingReview`.
  It never lists the caller's own entries or those of anyone above them. "Awaiting review" means one
  thing everywhere (`awaitingReviewWhere`): this queue's count, the Inbox brief and the admin summary.
- `POST /timesheets/:id/reopen` `{ reason }` — `TIMESHEETS_APPROVE`, under the same who-may-decide
  rule. APPROVED → SUBMITTED: clears the rate snapshot and reviewer fields, restarts the approval
  deadline, writes `timesheet.reopened` with what the approval had frozen, and notifies the author.
  `409` if the entry changed first.
- `PATCH /timesheets/decide-bulk` — body `{ ids[] (1–100), decision: "approve"|"reject", reason?,
  faceVerificationId? }`; `reason` is required for reject. Decides each row **independently**
  through the same core the single routes use (one payroll path, so the two can never drift) and
  returns `{ done, failed[] }` with per-row refusal reasons — a batch is never all-or-nothing.
  When face verification gates approvals, ONE verification covers the whole batch: the check
  asserts the *approver's* presence, not anything per-row, and per-row captures would only teach
  people to avoid bulk. One audit entry records the batch; each row keeps its own provenance.
- `DELETE /timesheets/:id`

**The author may delete a `DRAFT`, and nothing else.** Anything else returns **422**, and the
distinction is load-bearing rather than conservative:

| Status | Author may delete | Why |
|---|---|---|
| `DRAFT` | yes | Logged by mistake; nothing downstream depends on it yet. |
| `SUBMITTED` | **no** | Someone is being asked to decide on it. Removing it mid-review erases the request. |
| `APPROVED` | **no** | It carries a frozen rate snapshot and feeds cost reports and Verified Work Attestations. Deleting it would let history be rewritten *after* a client had been shown it. |
| `REJECTED` | **no** | It is the record of a decision, with the reviewer's stated reason attached. Erasing it erases that. |

`TIMESHEETS_APPROVE` (managers and up) additionally reaches `REJECTED` — the tidy-up case, so an
admin can clear up after someone who has left.

> **The exclusion that keeps this from being a trap.** `REJECTED` entries are omitted from the
> overlap check in both the create and the edit paths. They used not to be — and since the author
> can no longer edit *or* delete a rejected entry, a rejected row that still held its time slot
> would refuse the correcting entry they are told to log, leaving them with hours they actually
> worked and no way to record them. A refusal is the reviewer saying "this should not stand"; it
> does not reserve the clock. Every other status still counts, so genuine double-booking is still
> caught.
>
> The same principle holds wherever refused hours would otherwise cost the author something: the
> logging form's 12-hour daily cap already ignores them, and History's **Logged hours** total
> excludes them too — work 8h, get refused, re-log the same 8h, and a total that counted both would
> read 16h. The refused hours stay visible as their own figure; they are simply not counted as work
> that stands.

It is a **soft** delete —
the row keeps its audit trail, and because every read path (including the overlap check in
`POST /timesheets/draft`) filters `deletedAt: null`, the freed time slot is immediately reusable.

> This route did not exist until 2026-08. Its absence meant a mistaken entry could only be edited
> into something else, and it silently broke the e2e suite's cleanup, which had been calling it and
> treating Express's 404 as success. See `tests/e2e/helpers/admin-request.ts`.

### Who may edit an entry — and why editing is wider than deleting

`PATCH /timesheets/:id` has **two** rules, matching who bears the consequence:

| Caller | May edit | Why |
|---|---|---|
| the **author** | their own **undecided** entries — `DRAFT` and `SUBMITTED` | It is their account of their own work, and nobody has ruled on it yet. |
| `TIMESHEETS_APPROVE` | **anyone's** undecided entries | They correct the module name on something they are about to decide on, without a rejection round-trip for a typo. |

**A decided entry is immutable for everyone, the reviewer included.** `TIMESHEETS_APPROVE`
originally reached any status, on the argument that whoever decides whether hours are payable can
also correct them. That exemption is gone: it undoes precisely what the decision is *for* — an
`APPROVED` entry carries a frozen rate and may already sit behind a client-facing attestation, and
it would change under the same audit entry a routine typo fix produces. A correction to a decided
entry is a **new entry**, which is the answer the delete rule has always given, and which leaves
the original record intact instead of quietly replacing it. One helper, `assertUndecided`, is
called by `PATCH` and by both attachment routes, so no route can grow its own idea of "decided".

**The author's window deliberately extends past `SUBMITTED`, unlike `DELETE`'s.** Deleting a
submitted entry erases a request somebody is being asked to decide on; fixing a typo in it does
not. The narrower rule sent the author to their approver to change one word — and an approver's
only "send it back" tool is a **rejection**, so a spelling mistake cost a rejection, a
notification and a re-submission. Editing a `SUBMITTED` entry **notifies the approver** precisely
because they may have read it already, so they re-read rather than deciding on what they saw
before.

`APPROVED` hours carry a frozen rate and feed cost reports and Verified Work Attestations — a
record a client may already have been shown. A `REJECTED` entry carries the reviewer's stated
reason, and rewriting the text that reason refers to leaves it attached to something it was never
about; the path forward from a rejection is a **fresh entry**, not a rewrite of the refused one.

The reason the edit and delete rules differ at all is that **erasure and correction are different
acts**. Deleting an approved entry would remove that record; correcting one leaves it in place and
says what changed:

- **Every edit is audited field-by-field** (`timesheet.updated`, with `{ from, to }` per changed
  field and `onBehalfOf` when a reviewer edited somebody else's row). That audit trail is what
  makes editing an approved entry defensible rather than alarming.
- **The submitter is notified** when someone else edits their entry. Silent edits by a reviewer are
  how an approval queue loses the submitter's trust.
- **An approved entry's frozen rate is never re-resolved.** If the hours change, `billedAmount` is
  recomputed from the *already-frozen* `billedRate` in Decimal — so the stored total can never
  disagree with its own hours, and last quarter's work is never silently repriced at today's rate.
- Overlap is re-checked against the **entry's own author**, not the editor: a manager fixing
  somebody else's row must not be able to push it on top of another of that person's entries.
- **`lastEditedById` / `lastEditedAt` are stamped on every edit**, including the author's own, and
  both `GET /timesheets` and `GET /timesheets/:id` return them resolved to `lastEditedBy
  { id, name, email }` — alongside `reviewedBy`, which the list route had never carried either.
  Both are bare id columns with no foreign key (matching `reviewedById`, and for the same reason:
  `Timesheet` already relates to `User` through `userId`, and a second Prisma relation would force
  both to be named), so the display names are resolved for a whole page in **one** batched query
  rather than a join or an N+1. `null` means nobody has edited the entry since the column existed —
  which is what the UI should say, rather than attributing it to whoever created it.

## Face (identity) verification

Optional, off by default, and **Enterprise-plan gated** — see
[FACE_VERIFICATION.md](FACE_VERIFICATION.md) for the design, calibration, the challenge–response
anti-injection step, and the biometric-privacy obligations it carries. Without the plan
entitlement, enabling/enrolling/verifying return **403** (fail closed) while enforcement on
submissions silently stops (fail open — a lapsed payment must never lock a workforce out).

All routes require a normal authenticated session, and `/api/face/*` carries its own
limits: 60 requests a minute for each person, and for `POST /face/verify` and `/face/enroll` (each is
CPU-bound wasm inference) 10 a minute for each person and 60 for each IP address, `429 FACE_TOO_MANY`. Captures are sent as
`multipart/form-data` under the `capture` field (PNG/JPEG, ≤4MB each): one file normally, TWO
(`[neutral, gesture]`) while the movement challenge is on.

- `GET /face/status` — what the caller needs to render the right UI: whether the policy covers
  them (`requiredForTimesheet` / `requiredForTicket` / `requiredForApproval`), the plan
  entitlement (`allowedByPlan`), whether the two-frame challenge applies (`challengeEnabled`),
  whether they've enrolled, the consent text to display, and the retention window. Only ever
  describes the caller.
- `POST /face/challenge` — `{ context }` → `{ challengeId, instruction, prompt,
  expiresInSeconds }`. Issues the single-use, 90-second liveness challenge (a random head
  movement) a verification must satisfy while `challengeEnabled` is on.
- `POST /face/enroll` — `capture` + `consent=true`. **Consent is a hard precondition**, not a
  logged checkbox: without it the request is rejected 422. The exact wording shown at the time
  is stored on the enrollment row, since an admin can edit the settings text later.
- `POST /face/verify` — `capture` frame(s) + `context=TIMESHEET|TICKET|APPROVAL`, plus
  `challengeId` (required while the challenge is on), an optional `deviceLabel` (the
  camera's self-reported name — recorded as a virtual-camera review signal, never trusted), and
  optional `neutralCapturedAt`/`gestureCapturedAt` (client clock, epoch ms, at each frame capture
  — the provenance evidence described below).
  On success returns `{ outcome: "PASSED", verificationId, expiresInSeconds }`. **The
  `verificationId` is single-use and short-lived** — pass it as `faceVerificationId` on the
  subsequent protected request. A failure returns HTTP 422 with a structured body (`outcome`,
  `message`, `attemptId`, `flagged`) rather than an opaque error, so the UI can explain *why* —
  `NO_FACE`, `MULTIPLE_FACES`, `NO_MATCH`, `SPOOF_SUSPECTED`, `CHALLENGE_FAILED`, `LOW_QUALITY`,
  `NOT_ENROLLED`. `LOW_QUALITY` means "we couldn't see you", not "we don't believe you" — it's
  never counted toward the failure streak that leads to a review flag.
  - **Capture provenance (injection-attack signal).** When a challenge was redeemed, the server
    compares `neutralCapturedAt`/`gestureCapturedAt` against when it actually issued that
    challenge (`assessProvenance` in `face.service.ts`). A capture timestamped more than 2 minutes
    before its own challenge existed — beyond any plausible clock skew — is the strongest replay
    indicator available and sets `provenanceSuspect: true` on the persisted attempt, with a
    `provenanceNote` explaining why. Like the virtual-camera signal, **this is a review signal,
    never a block**: client clocks are self-reported and untrustworthy by design, so it can only
    ever flag, never fail, an otherwise-passing attempt.
- `DELETE /face/enrollment` — the caller deletes their own face data (template **and** images).
  The "withdraw consent" path biometric-privacy regimes require to be self-service. Sends the
  subject a confirmation notification (deletion evidence).
- `DELETE /face/enrollment/:userId` — same, performed by an ADMIN/SUPER_ADMIN (offboarding).
- `GET /face/export` — self-service data-subject export: enrollment metadata, the exact consent
  wording agreed to, and every attempt with scores/signals, as a JSON download. Never includes
  the embedding or filesystem paths.
- `GET /face/attempts?userId=&outcome=&flaggedOnly=&page=&pageSize=` — ADMIN/SUPER_ADMIN review
  log, **paginated server-side**: returns `{ rows, total, page, pageSize }`. Unlike the
  DataTable-backed surfaces (which fetch an array and page in the browser) this log grows without
  bound — one row per attempt, forever, per covered user — so client-side paging would show only
  the newest slice while looking like the whole log. `?take=` is still accepted as an alias for
  `pageSize` so older callers keep working.
  Rows carry the anti-injection signals (`deviceLabel`, `virtualCameraSuspected`,
  `unfamiliarNetwork`, `challengeInstruction`, `provenanceSuspect`, `provenanceNote`,
  `autoResolvedReason`) and `hasImage: boolean` — never the server filesystem path.
- `PATCH /face/attempts/:id/review` — ADMIN/SUPER_ADMIN clears a review flag, optional `note`.
- `PATCH /face/attempts/review-bulk` — ADMIN/SUPER_ADMIN; body is `ids[]` (1–200) **xor** a
  `filter` (`userId`/`outcome`/`context`/`search`) the server re-derives — same
  selection-vs-filter contract as the users bulk actions, so what gets cleared is what the server
  matches, never a stale client list. Always scoped to `flaggedForReview: true` (the returned
  `reviewed` count is flags actually cleared), optional `note` attaches to every row, one audit
  entry records mode + count.
- `POST /face/attempts/:id/ai-summary` — ADMIN/SUPER_ADMIN; AI-drafted review brief
  (`{ summary, risk, recommendation }`). Gated by `GlobalAISettings.faceReviewSummaryEnabled` +
  the AI budget; only attempt *metadata* enters the prompt.
- `GET /face/stats` — ADMIN/SUPER_ADMIN; last-90-days outcome totals, signal counts, and the
  similarity histogram (passed vs rejected per 0.05 bucket) the threshold should be tuned from.
- `GET /face/analytics?days=7|30|90` — ADMIN/SUPER_ADMIN; the operations counterpart to
  `/face/stats`. `days` is an **enum, not a range** (anything else is 422) and defaults to 30;
  above 30 the series buckets by week (`bucket: "day" | "week"`), because ninety daily bars are
  unreadable. Returns `since`, `days`, `bucket`, `total`, `outcomes[]` (`{ outcome, count }`,
  commonest first), `trend[]` (`bucketStart`, `total`, and `counts` per outcome — zero-filled
  across every bucket **and** every outcome seen in the window, since a hole in a stacked series
  reads as "no data" rather than "none of that outcome"), `review` (`flaggedTotal`,
  `pendingReview`, `humanReviewed`, `autoTriaged` — three mutually exclusive states, so "a human
  signed this off" stays countable apart from "the worker cleared it and nobody looked") and
  `enrollment` (`enforcementMode`, `covered`, `enrolled`, `notEnrolled`, `staleModel`,
  `multiPose`, `singlePose`). `covered` follows the enforcement mode — in `SELECTED` only
  individually-flagged users count, or the panel reports a coverage gap that does not exist.
  Every figure is a COUNT aggregated in the database; no per-attempt row is returned.

  Kept as a sibling of `/face/stats` rather than more fields on it: that endpoint answers a
  **calibration** question (where this workforce's similarity distribution sits relative to the
  threshold) over a fixed 90 days and pulls rows to compute percentiles. This one answers an
  **operations** question over a window the admin picks. Folding them together would make the
  calibration card pay for a window it never uses.
- `GET /face/policy-recommendation` — ADMIN/SUPER_ADMIN; the "policy copilot". Returns
  `{ currentThreshold, recommendedThreshold, currentRejectRatePct, projectedRejectRatePct,
  passedMedian, rejectedMedian, separation, sampleSize, summary, narrative }`. The recommendation
  is computed **arithmetically** from this workspace's own passed/rejected similarity
  distribution (widest gap between the two clusters) — never by an LLM, so it's fully useful with
  AI switched off. `narrative` is an optional LLM narration of those same numbers
  (`GlobalAISettings.facePolicyCopilotEnabled`); it explains the number, it never sets it, and is
  `null` when AI is off, over budget, or the response couldn't be parsed. Refuses to recommend
  (explains why instead) below 30 judged checks or when the passed/rejected clusters overlap —
  in the latter case no threshold separates them, and the real fix is re-enrollment, not tuning.
- `POST /face/auto-triage` — ADMIN/SUPER_ADMIN; manually runs the same routine the daily worker
  runs when `autoTriageHonestFailures` is on. Clears review flags only where the evidence says
  "honest failure": a `NO_FACE`/`MULTIPLE_FACES`/`LOW_QUALITY`/`CHALLENGE_FAILED` outcome with no
  virtual-camera or provenance suspicion, where the same user passed within the following hour.
  Returns `{ resolved }`; a no-op (`resolved: 0`) is not an error. Never touches an attempt
  carrying any injection signal.
- `GET /face/evidence/timesheet/:id` — ADMIN/SUPER_ADMIN; the dispute-ready identity evidence
  pack (see FACE_VERIFICATION.md's "Identity evidence pack" section). Bundles the timesheet, every
  identity check bound to it (submitter's and approver's, with scores/thresholds/provenance),
  the consent record(s) behind those checks, and the policy in effect at export time. Excludes
  the biometric template and filesystem paths, same rule as `/face/export`. 404s for an unknown
  or deleted timesheet.
- `GET /face/image/attempt/:id` and `GET /face/image/enrollment/:userId` — streams stored
  imagery. Served from the API (not the public `/uploads` mount, which has no auth at all) and
  readable only by the subject or an admin; `Cache-Control: private, no-store`.

Settings live under the usual settings surface:

- `GET /settings/face-verification` — auth-only (the client needs the consent text/retention);
  includes the computed `allowedByPlan`.
- `PATCH /settings/face-verification` — SUPER_ADMIN. Setting `enabled: true` requires the plan
  entitlement (403 otherwise); every other field stays editable so an org mid-upgrade can stage
  configuration. Thresholds are bounded server-side (`matchThreshold` 0.3–0.99) — a threshold
  of 0 would match anyone and 1 would match nobody. A PATCH that activates coverage also
  notifies covered-but-unenrolled users (deduped, 72h). `autoTriageHonestFailures` (default off)
  opts into the daily worker clearing honest-failure flags automatically — see `POST
  /face/auto-triage` above for exactly what qualifies.

**Enforcement.** When the policy covers a user, the protected requests require a valid
`faceVerificationId` and return **428 Precondition Required** without one (or with one that's
expired, already spent, for a different user, or for a different context):

| Request | Context consumed |
|---|---|
| `POST /timesheets/submit` (and `submit-with-files`) | `TIMESHEET` — drafts are never gated |
| `PATCH /timesheets/:id/approve` | `APPROVAL` — checks the **approver**; reject is ungated |
| `POST /tickets` | `TICKET` |
| `PATCH /tickets/:id/status` | `TICKET` — comments and field edits are never gated |

**Verified badges.** `GET /timesheets` rows carry `identityVerified` / `identityVerifiedAt` /
`identityVerificationApplies` (the policy covers this row's author — lets the UI mark
covered-but-unverified rows distinctly from not-covered ones), and `GET /tickets/:id` carries
`identityVerified` / `identityVerifiedAt` for the most recent check spent on the ticket.

## Reports

### The `from` / `to` date window

Four endpoints accept an inclusive `from`/`to` pair as `YYYY-MM-DD`, which is what the home page's
single date filter drives. **All four default to exactly the window they used before the filter
existed**, so every other caller is unaffected by passing nothing:

| Endpoint | With no window | With one |
|---|---|---|
| `GET /timesheets` | newest-first page, capped at 100 rows | filters `workDate`, and raises the cap to 2 000 |
| `GET /reports/admin-summary` | today (India's), against the same day last week | the window, against the same weekdays whole weeks earlier |
| `GET /reports/daily-status` | today | the window, and returns `from`/`to`/`days` so the card can label itself |
| `GET /dashboards/my-month` | the current calendar month | the window |

**Why the timesheet filter is server-side and not a client concern.** That route returns newest
first and truncates, so filtering a range in the browser silently under-reports any period that
falls outside the newest page — correct-looking in development, where nobody has that many entries,
and wrong in production. A bounded range is self-limiting in a way "everything" is not, which is
why it can afford the higher cap.

**Unparseable dates are DROPPED, not rejected.** These query strings get bookmarked, hand-edited and
pasted between people; refusing a whole dashboard over one stale parameter is worse than answering
the rest of it, and it degrades to the endpoint's original window. The shared implementation is
`apps/api/src/utils/date-window.ts` (`parseDayWindow`, `workDateFilter`, `resolveTimestampWindow`,
`windowDays`) — one definition, because three of these endpoints had grown their own copy of the
same eight-line date parser and the off-by-one in an inclusive range (an exclusive end must sit at
midnight on the day *after* `to`, or the window quietly drops its own last day) is exactly the kind
of thing that should exist once.

**Comparisons are like for like (since 2026-10).** A window is compared with the same weekdays
shifted back by whole weeks (`utils/date-window.ts#resolveDayComparison`, labelled "vs the same days
last week" / "… N weeks earlier"), cut at the same moment when it runs past now — an equal-length
window just before it crossed a weekend and biased every delta. Figures that describe NOW (users,
projects, pending approvals, open escalations, risk) carry no comparison at all. Every boundary is an
India-midnight instant. The metric definitions are in
[AUDIT_2026-10.md § Workspace metric definitions](AUDIT_2026-10.md#workspace-metric-definitions). The project/status/activity
breakdowns gain the filter too; they were previously **all-time**, which meant a "project
utilization" card on a page showing one week was silently answering for the entire history.

`GET /timesheets` additionally accepts `scope=team`, which resolves the three tiers the reporting
line already encodes rather than the binary `reports:view` check: `users:manage` sees everyone,
anyone else sees themselves plus their direct reports (`User.managerId`), and somebody who manages
nobody sees only themselves — that last case is not a separate branch, it is the manager branch
with an empty team. It is **opt-in**: History, the timesheet page and the approvals queue pass no
scope and keep the visibility they have, because narrowing those would change who can approve what.


- `GET /reports/employee-summary`
- `GET /reports/admin-summary` — built by `services/admin-summary.service.ts`. Since 2026-10 a
  period figure carries a `<metric>Prev` baseline over the like-for-like window plus a `period` block
  naming it; the old `*Yesterday` keys are gone. `workforce` counts the same people (active human
  employees and team leads) on both sides and is null when there is nobody to measure.
  `pendingApprovals` is the approvals queue's own count for the viewer. A zero baseline reads "new".
- `GET /reports/ticket-summary` — `resolution` (the median over the last 28 days against the 28
  before, null when empty, with its sample size), `openTickets`, and SLA breaches counted from each
  ticket's due date (so they appear even where the breach sweep is off); "resolved this week" is the
  India week to date. The old `avgResolution*` and `openSlaBreachesYesterday` fields are gone.
- `GET /team/sla-summary` — scoped to the calling manager's direct reports, External ones included (`notEmployees` says how many;
  `/team/reports` lists employees only): point-in-time counts
  ("now", no delta) plus `breachedLastWeek`; the `*Yesterday` fields are gone.
- `GET /team/reports/:userId/hours-trend` — authenticated, with **no separate role check because
  the lookup *is* the scope check**: the user is fetched with `managerId = <the caller>` **and the
  shared `NOT_DEACTIVATED` predicate**, the same one `GET /team/reports` filters the roster by, so
  a `userId` on somebody else's team simply does not match and there is no window in which their
  rows could be aggregated. That miss answers **404, not 403**, so the route cannot be used to
  probe which user ids exist outside the caller's own team.

  The two predicates must stay identical, which is why both spell it with the same constant: a
  deactivated report is no longer listed, so the dialog cannot be opened for them from the page —
  but a bookmarked or shared URL would still have reached this endpoint, and a trend hidden
  everywhere except from whoever kept the link is not hidden.

  Returns `{ user: { id, name }, currentMonth: { monthStart, weeks[] }, monthly[] }`. `weeks[]`
  carries `weekStart`/`weekEnd`/`hours`/`entries` for the ISO (Monday-start) weeks of the current
  month, **clipped to the month** — a bucket running into a neighbouring month would attribute
  hours that `monthly[]` counts elsewhere, which is exactly the comparison the dialog exists to
  support, so the first and last bucket may be short. `monthly[]` is `monthStart`/`hours`/
  `entries` for the trailing 12 calendar months, zero-filled. All dates are `YYYY-MM-DD`.

  Counts **all logged hours, not just approved ones**: the question is how much this person is
  working, and an entry still sitting in `DRAFT`/`SUBMITTED` is work that was done. The
  approved-only total already sits beside it in `GET /team/reports`'s `stats.approvedHours`.
  Summed in the database — raw timesheet rows never leave the server.
- `GET /reports/export.xlsx`
- `GET /reports/export.pdf`
- `GET /reports/cost-insights` — opt-in (`GlobalTicketSettings.enableCostAnalytics`). Covers
  **approved, billable** hours only, priced at the rate frozen onto each timesheet when it was
  approved (falling back to the person's current rate only for entries approved before rate
  snapshotting existed). Each row carries its own `cost` and `currency`, and `totalsByCurrency`
  replaces the old `totalCostUsd` — amounts in different currencies are never added. Alongside `rows` it returns
  `unratedHours` (hours with no rate on record — reported, never priced as zero) and
  `excludedDraftHours`/`excludedRejectedHours`.

## Planning (V6)

Two routers, split by audience. `/planning/*` is configuration a SUPER_ADMIN sets once;
`/plan/*` and `/portfolios/*` are what everyone uses daily. **Every `/plan` and `/portfolios`
route 403s unless planning is switched on for the workspace AND the org's tier includes it** —
the two conditions produce deliberately different messages, because "turn it on in settings" and
"upgrade your plan" need different people to do different things.

Planning dates on the wire are always `YYYY-MM-DD`, never ISO instants. A planning date is a
calendar day: "starts on the 3rd" must mean the same thing in every timezone, and a time-of-day
makes the same stored value render as two different days across a boundary.

### Configuration

- `GET /planning/settings` — returns `{ settings, entitlements, effective }`. `effective` is the
  server-computed AND of the two; **clients gate on `effective` and never recompute it**, or the
  nav ends up offering a page the API refuses.
- `PATCH /planning/settings` — SUPER_ADMIN. Toggles, working days (`workingDays`, 0 = Sunday,
  at least one) and `defaultWeeklyCapacityHours`.
- `GET /planning/workflows`, `GET /planning/workflows/meta` — the status vocabulary the editor
  renders from, served rather than duplicated client-side.
- `POST|PUT|DELETE /planning/workflows[/:id]` — SUPER_ADMIN, Enterprise-gated. The system
  "Default" workflow cannot be edited or deleted; duplicate it instead. A status whose
  `legacyStatus` changes re-aligns every ticket sitting in it, in the same transaction.
- `GET|POST|PUT|DELETE /planning/custom-fields[/:id]` — SUPER_ADMIN to write. Deleting a field
  that has stored values **deactivates** it instead and returns `{ deleted: false }`; a hard
  delete would cascade the values away.

### The plan

- `GET /plan/timeline?projectIds=&from=&to=&includeClosed=` — the solved schedule in tree order
  (each item immediately followed by its own subtree). Every row carries both what a human
  entered (`startDate`/`endDate`, null when unscheduled) and what the solver resolved
  (`resolvedStart`/`resolvedEnd`, always present) plus `isInferred`, `durationDays`,
  `totalFloatDays`, `isCritical`, `effectiveProgressPct`, `slipDays` and any `violations`.
  Ordering, float and criticality are computed server-side so the timeline, the portfolio
  roll-up and later the risk score cannot disagree.
- `GET /plan/dependencies?projectIds=` — the scheduling edges, so the chart draws arrows without
  re-deriving them per item.
- `PATCH /plan/items/:id` — `plan:write`. Dates, `parentId`, `isMilestone`, `progressPct`,
  `sortOrder`, `estimatedHours`. An end before a start is **422, never silently swapped** — a
  swap guesses which of the two the author meant. A cross-project parent is refused, as is one
  that would make an item its own ancestor.
- `POST /plan/items/:id/baseline` `{ clear? }` and `POST /plan/projects/:projectId/baseline` —
  freeze or clear. Never automatic: slip is only meaningful because the baseline is frozen at a
  moment a human called "the agreed plan".
- `POST /plan/dependencies` `{ fromId, toId, type, lagDays? }` — `type` is one of `BLOCKS`
  (treated as finish-to-start), `FINISH_TO_START`, `START_TO_START`, `FINISH_TO_FINISH`,
  `START_TO_FINISH`. `lagDays` is in **working** days; negative is a lead. A cycle is refused
  **422 before the write**, naming the ring — discovering it later as a wrong-looking timeline
  gives nobody a way to tell which of forty links is at fault.
- `PATCH|DELETE /plan/dependencies/:id`.
- `GET /plan/calendar?from=&to=&projectIds=` — dated items in a window. Deliberately does **not**
  run the solver: a calendar shows what is scheduled, and an inferred date has no business
  appearing on a specific day as if someone committed to it. Items with only an SLA date are
  returned with `isScheduled: false` so the UI can mark them.
- `GET /plan/my-work` — the caller's own queue, bucketed `overdue`/`today`/`thisWeek`/`later`/
  `blocked`. No permission gate and no planning gate. A blocked item appears in **exactly one**
  bucket; listing it under "today" as well puts work at the top of someone's list that they
  cannot start.
- `GET|POST|PUT|DELETE /plan/views[/:id]` — saved filter/column/sort per view type. `SHARED`
  needs `dashboards:share`. A shared view is a saved FILTER, not a data grant: opening one still
  runs every normal project-scope check.

### Portfolios

- `GET|POST|PUT|DELETE /portfolios[/:id]` — `portfolios:manage` to write, quota-checked against
  the tier. Deleting one **ungroups** its projects rather than taking them with it.
- `POST /portfolios/:id/projects` `{ projectIds }` — sets membership wholesale.
- `GET /portfolios/rollup?portfolioId=` — schedule, progress, budget burn and forecast per
  project, plus portfolio totals. Everything is **derived**: the schedule from the same solver
  the timeline uses, the burn summed live from the `Timesheet.billedAmount` rate snapshots that
  a Verified Work Attestation also reads. `forecastAtCompletion` is `null` below 5% progress or
  with zero spend — the arithmetic there produces a confident number that is noise, and
  "forecast: 0" reads as "this will cost nothing".

### Agent runs and the ledger

- `GET /agent-runs?limit=&capability=&flowId=` · `GET /agent-runs/:id` — SUPER_ADMIN. The detail route
  returns the run's full step trace **and the rest of the chain**: the proposal it produced, that
  proposal's status, each change with whether it was applied, and the ledger row the run wrote. Three
  tables, one question — answering it in the browser would mean three round trips and a reader who
  gives up.
- `GET /agents/ledger/history?days=` — the ledger over time: every entry in the window and the same
  data bucketed per day, zero-filled, with `measuredDays` beside it. A day with no MEASUREMENT is not a
  day of zero displacement, and a chart whose spacing changes meaning halfway across is worse than none.
- `GET /ai/overview` — SUPER_ADMIN. One response describing all four AI surfaces: capability counts and
  how many resolve above SUGGEST, teammates on and off, flows live and waiting, proposals pending, spend
  split three ways, the ledger, and one suggested next step. Every figure is a COUNT that can be checked
  against the screen it came from — deliberately no health score, because a score needs a rule for what
  healthy is and that depends on what the workspace wants.

## Workflow Studio (V8 phase 4)

Same entitlement as the roster (`aiPmCopilotEnabled`) — a flow composes that capability family, and a
second switch for one commercial decision is a switch somebody forgets. Reading needs `tickets:view`,
because what automation touches your work is your business; every write is SUPER_ADMIN.

- `GET /flows` — every flow with its **computed authority** and validation issues.
- `GET /flows/catalogue` — capabilities with ceilings, the real domain-event list, and the
  deterministic actions, in one call.
- `GET /flows/:id` · `POST /flows` · `PATCH /flows/:id` · `DELETE /flows/:id` (soft, and switches it
  off in the same write — a retired flow must not keep firing).
- `GET /flows/:id/simulate?limit=` — the replay. **A GET on purpose**: it writes nothing, so it must be
  safe to re-run and refresh, and a POST would imply otherwise.
- `POST /flows/:id/enabled` `{ enabled }` — activation, refused with 422 on any validation error and
  quoting it. **Deactivation is always allowed**, even for a flow that would now fail validation —
  otherwise a flow invalidated by a retired teammate or a deleted form could not be switched off, the
  same deadlock the roster's disable-escape avoids.

Steps are replaced wholesale and `order` is assigned from array position, so a reordered builder
cannot produce gaps or collisions. A flow is **created off**, whatever the request says.

`GET /flows/catalogue` also returns the **people, labels and projects** the builder's per-step pickers
render from, plus which config key each action fills. One call rather than four: a dialog that paints
before its options arrive is a dialog where somebody picks nothing and wonders why the step will not
validate. Agent identities are excluded from every people list — assigning work to a teammate is a real
idea, but "who approves this gate" is a question about a person, and an identity with no mailbox cannot
answer it.

### Dispatch and runs (V8 phases 6–7)

A flow fires from one of three places: `EVENT` off the internal domain bus, `SCHEDULE` off a per-minute
sweep, `FORM_SUBMISSION` off the public intake, and `MANUAL` off the route below. Execution always goes
through `queueAgentRun`, so idempotency, the abort flag, the step cap, both cost ceilings, the taint
clamp and the audit trail are the existing ones — the Studio adds no new write path.

- `GET /flows/runs?flowId=&limit=` — what the flows have actually DONE: each run with its subject,
  status, one-line summary and every step's outcome. `tickets:view`, like the flow list.
- `GET /flows/waiting` — the steps waiting for the caller: `{ id, subjectLabel, startedAt, awaitingOrder, flow: { name, emoji } }`.
  The page `/app/workflow-approvals`, where the notice and the mail lead.
- `POST /flows/runs/:runId/decision` `{ approved }` — clear a gate. **Not SUPER_ADMIN**: the step named
  a person, and that person is who may clear it. Enforced server-side, so the route is the door and not
  the lock. `409` if the run is not waiting, `403` if somebody else was asked.
- `POST /flows/:id/run` — a manual run. SUPER_ADMIN. `202` with the run id; the trigger key carries the
  actor and the minute, so a double-clicked button is one run.

**The idempotency key carries the SUBJECT** (`flow:<id>:ticket:<id>`). A doubled event, a retried
delivery and a restart mid-dispatch all collapse to one run — while a *second ticket* through the same
flow is properly a second run. Getting that half wrong makes the first ticket the only ticket a flow
ever touches.

**A capability step is refused at activation if no agent run can execute it.** Most of the registry is
invoked inline by the feature that owns it and has no tools for a run loop to use; the builder offers
only the runnable ones, and `validateFlow` refuses the rest — a flow that activates and then fails
reads as the product being broken rather than as the step being impossible. The same applies to a
capability that needs a project scope in a flow whose trigger can never supply one.

### The three rules, and where they live

All of them are computed in `flow-authority.service.ts`, which touches no database so the whole
guarantee can be read — and tested exhaustively — in one place. Every failure available here is
arithmetic that renders plausibly and is wrong, which is why that file has 25 tests of its own.

1. **Authority is the MINIMUM of the capability steps'.** Composing two `AUTO_APPLY` steps must never
   produce authority neither had. `limitedBy` names the step that set the floor, so a builder can point
   at it.
2. **Taint propagates FORWARD.** Once a step reads externally-authored text, every *later writing* step
   is clamped to `SUGGEST` — generalising `AgentRun.taintedAt` from one run to a composition. This makes
   **order load-bearing**: triage-then-assign proposes, assign-then-triage applies. The word "later"
   does real work: a flow whose *only* step reads outside text is not clamped, because composing one
   step must not be stricter than running that capability alone (a bug caught by a test).
3. **Anything above `SUGGEST` writes through `AiProposal`.** The Studio adds no write path at all —
   composition decides what runs and at what authority, and execution goes through `queueAgentRun`, so
   idempotency, the abort flag, the step cap, the cost cap and the audit trail are the existing ones.

`gatedBeforeWrites` reports whether a `HUMAN_GATE` precedes every writing step, because that is the
cheapest way to make an ambitious flow acceptable. Activation records the authority **as computed at
that moment** in the audit row, since "what was this allowed to do when somebody switched it on" must
not depend on what the policies say weeks later.

### What the simulation is, and is not

Exact about structure: which steps are reached, where a gate stops the run, and whether each writing
step would apply or propose. Explicit about the rest — it **calls no model, writes nothing, and assumes
branch conditions pass**, all three stated in the response's own `disclaimer` so nobody reads a replay
as an execution. Zero samples is a finding with a reason ("no tickets in this workspace yet"), not an
empty list.

A flow bound to a teammate may only use capabilities that teammate **owns**, which is what stops the
Studio becoming a way around "one capability, one owner".

## The agent roster (V8 phase 3)

Gated on the tier's `aiPmCopilotEnabled` — the roster is a bundle of the AI capability family, which
already has an entitlement, and a second switch for one commercial decision is one switch somebody
forgets. Reading needs `tickets:view`; every write is SUPER_ADMIN, because creating an agent mints a
service identity whose actions appear in the audit trail under its own name.

**A profile grants nothing.** `AiCapabilitySpec.maxLevel` is the product ceiling, an administrator
may only lower it through `AiCapabilityPolicy`, and `AgentRun.level` stays the record of what a run
was actually permitted. A profile adds a name, a scope that can only NARROW, and a daily spend
ceiling that sits under every existing one. If it could raise a level it would be a second
permission system, and the first thing a second permission system does is disagree with the first.

- `GET /agents` — the roster, each entry carrying its capabilities with **resolved** autonomy
  (clamps applied), today's spend, and its five most recent runs.
- `GET /agents/office-activity?since=` — what the Agents Office draws: the last 24 hours of runs
  (`events`, capped at 400), each agent's waiting `queues`, and derived `handoffs` (capped at 150). A
  hand-off is conservative — a different agent's run created within 30 minutes of a completed run on
  the same flow or project — and a run on a project the viewer cannot see keeps its timing but loses
  its project and summary, and is never used for a hand-off. Same permission as `GET /agents`.
- `GET /agents/catalogue` — the built-in gallery plus the full capability catalogue with ceilings, in
  one call because the "add a teammate" dialog needs both and two round trips is two chances to
  render half a dialog.
- `POST /agents/install` `{ templateKey }` — instantiates a gallery template. Separate from the
  generic create so the bundle comes from the catalogue rather than the request body; otherwise
  "this is the stock triage teammate, unmodified" is a claim a client can assert about anything.
  409 on a second copy of the same template.
- `POST /agents` — a custom profile. An unknown capability id is **refused**, not dropped: a bundle
  naming one would appear to do something and do nothing.
- `PATCH /agents/:id` — including `enabled`. Enabling is audited as its own action (`agent.enabled`)
  rather than as a field list, because "who switched this on, and when" is what an incident review
  asks.
- `DELETE /agents/:id` — retires it. Soft delete, and the identity is **deactivated rather than
  removed**: audit rows, comments and past runs point at it, and hard-deleting would either cascade
  them away or leave them naming nobody.

**Every profile is created switched off**, whatever the caller asks. An administrator reads the
resolved autonomy of the bundle first — the same reasoning as the MCP server's three closed
defaults, where a write tool added by a future release arrives disabled rather than turning itself on
during an upgrade.

### One capability, one owner

A defect the roster introduced, fixed in the same release. There is exactly one
`AiCapabilityPolicy` per capability, so two ENABLED profiles containing `triage` would both describe
the same behaviour: neither would be the reason it happened, and switching one off would change
nothing. The roster would be a list of names with no relationship to what the workspace does.

- A capability may be claimed by **at most one enabled profile**. Drafts may overlap freely — that is
  what makes it possible to build a replacement teammate before retiring the one it replaces.
- **Enabling is where the claim is staked**, so that is where a conflict is refused: 409, naming the
  owner and the overlapping capabilities ("📰 Reporter already covers weekly_digest, status_report").
  The same check catches the other route to the same collision — widening an already-enabled bundle.
- A profile can always be switched **off**, even while it overlaps. Without that exception two
  profiles that overlapped by any other route could each refuse to be disabled — a deadlock.
- `GET /agents` reports `claimedByOther` per capability on a draft, so somebody can see *why* enabling
  would be refused before trying, and `readiness.enabledButInert` when a profile is on but every
  capability in it has its AI feature switched off — the state a green "On" badge would lie about.
- `GET /settings/ai/autonomy` carries `claimedBy` per capability, so the settings screen names the
  teammate that depends on a level before somebody lowers it. **Display only** — `AiCapabilityPolicy`
  remains the single lever, and the roster deliberately does not duplicate the control.
- `GET /settings/ai/autonomy` *(SUPER_ADMIN)* also carries, per capability, what the "Capabilities &
  autonomy" section shows: `area` (the group), `reads` (what the model is given, or `null`), `control`
  (`{ source: "ai" | "hrms" | "attendance", key }`, or `null` when it has no switch of its own),
  `enabled` (what is stored), `lockedReason` (why it cannot be switched **on** now, or `null`),
  `options` (attendance insights only: `self`, `manager`, `org`, each with its own `enabled`) and
  `usage` (`calls30d`, which includes failed calls, `failures30d`, `costUsd30d`, and `lastUsedAt`,
  `null` when never used; `sharedWith` names the capability whose calls these are counted with).
  `usage` is `null` for a capability that never calls a model.
- `PATCH /settings/ai/capabilities/:capability/switch` *(SUPER_ADMIN)*: strict body
  `{ enabled, option? }`; answers the changed entry. The switch is written to the settings it already
  lived in, and audited there. Switching on is refused with that module's own plan or module error
  (a People helper needs the modules it works in, such as Hiring or HR help);
  **switching off always works**. Attendance insights without `option` switches all three audiences.
  `404 AI_CAPABILITY_NOT_FOUND`, `422 AI_CAPABILITY_OPTION`, `409 AI_CAPABILITY_NO_SWITCH`,
  `409 HR_REQUEST_BUSY` (someone else is saving; nothing was changed).
  Celebration messages (`celebration_messages`) can be switched on only while the Celebrations page is on
  (`403 CELEBRATIONS_OFF`). Off, the page uses its written templates.
- `PUT /settings/ai/hr-data-provider` *(SUPER_ADMIN)* `{ providerId: string | null }`: the one provider HR
  data may go to; `null` is "same as the rest". `GET /settings/ai` returns it as `hrDataProviderId`. While
  one is chosen, an HR AI call that it does not answer fails with `409 HR_AI_PROVIDER` and is never sent
  to another. Ask AI and agents switch to it once they have read HR data; what is typed into Ask AI before
  that goes to the usual provider. The switch lasts until the person clears their Ask AI history, and
  document search then matches words only (no embeddings call). Evaluations of saved HR examples are
  graded by the chosen provider too. Deleting the chosen provider is
  `409 AI_PROVIDER_IN_USE`.

### The identity, and its three fences

An `AgentProfile` acts as a real `User` row with `isAgent = true`. That is what lets assignment,
workload, comments, `AuditLog.actorId` and attestations work unchanged instead of threading a second
actor type through dozens of queries. Three invariants fence it, each at a choke point rather than at
call sites, and each with its own test because each fails in a different direction:

| Fence | Where | Why it is enforced there |
|---|---|---|
| **No seat** | `seat-count.service.ts#countActiveSeats` | The predicate was copied into five call sites; a sixth copy is how the next exclusion gets missed, and the miss is a customer charged for robots. A test asserts no bare copy remains anywhere in `src`. |
| **No login** | `auth.service.ts#establishSession` | The documented funnel every login method terminates in — password, Google, Microsoft, SAML, LDAP. A guard in `login()` alone would leave SSO open, which is the exact class of bug that comment was written about. 403, not 401: the credential is not the problem. |
| **No mailbox** | `mail.service.ts#sendMail` | Agents are picked up by every "all active users" recipient query. Addresses live on `@agents.invalid` — the domain RFC 2606 reserves so it can never resolve — so the choke point recognises one with a string comparison and no join. `SKIPPED`, not an error: nothing was wrong, there was simply nobody to write to. |

## Inbox and the daily brief (V8 phase 2)

No permission and no entitlement: this is the caller's own queue over notifications they already
receive, and selling "your own inbox" as an upsell would be the wrong shape (the same reasoning that
leaves `/plan/my-work` ungated).

**Ownership IS the authorisation.** Every write is an `updateMany` filtered on
`{ id: { in: [...] }, userId }`, so a guessed id belonging to somebody else updates zero rows and
answers 404 — there is deliberately no id-based lookup that could be pointed at another person's
inbox, and no admin view of one.

- `GET /inbox?filter=unhandled|snoozed|handled|all` — the queue plus `counts`. An unknown filter
  falls back to `unhandled` rather than erroring. Returns at most 200 **entries**, collapsed from a
  scan of the newest 1,000 rows; the page reveals 25 at a time.
- `GET /inbox/brief` — today's brief (below).
- `GET /inbox/sign-offs` — the ticket sign-offs waiting on the caller, `{ total, items: [{ id, ticketId, key, title, project, askedBy: { name, avatarUrl }, since }] }`, oldest request first, at
  most 50; `total` is the true number, counted by the same rule as the brief's `deliverableApprovals`. Needs `tickets:view` and the `tickets.signoffs` module (`403` otherwise).
- `PATCH /inbox/:id` `{ handled?, read?, snoozeUntil?, ids? }` — three independent statements about
  one entry. **`handledAt` is not `readAt`**: opening the bell marks things read, which is about
  attention, not about work; collapsing them would mean every glance empties the queue. Snoozing
  also marks the row read, because the bell must stop insisting about work somebody has explicitly
  deferred, and a `snoozeUntil` beyond a year is clamped — a five-year snooze is a delete wearing a
  friendlier label. `ids` (at most 500) names every row the entry stands for, so acting on a
  collapsed entry reaches all of them; it is safe to take from the client precisely because the
  owner filter above still applies. Returns fresh counts so tab badges cannot drift.
- `POST /inbox/handle-all` — clears the visible queue by marking handled. **Never deletes**: the row
  is the record that somebody was told, and a support question a month later is answered by it.

A snoozed row is hidden from `unhandled` until its time passes and then **reappears on its own**,
with nobody re-filing it. That is the only behaviour that makes snoozing safe to use.

### The queue shows one entry per notice

Rows that say the same thing about the same place — same `title`, same `category`, same `link` —
are returned as ONE entry carrying `repeats`, the `ids` it covers and the distinct `bodies` among
them. This matters because `dispatchNotification` writes a row per event and several producers
legitimately fire in runs: measured on a development workspace, 1,916 unhandled rows were 1,000
distinct notices, and one person's queue held 205 copies of a single notice all pointing at the same
page. Since the queue reads newest-first, a run like that pushed every other kind of notice out of
the list entirely.

**Collapsed when read, never when sent.** A de-duplicating window at dispatch has to guess, and a
wrong guess silently swallows something the recipient needed with no record that it did. Nothing is
dropped here: every row is still written, `counts` still counts ROWS (so the badge means what it
always meant), and `bodies` carries every distinct wording so the collapse hides no message. An
entry reports itself unread while ANY row behind it is unread, and unhandled while any is unhandled
— the other way round, one glance would bury a burst permanently.

### The brief is arithmetic, not a prompt

Every figure comes from a definition that already exists elsewhere in the API, called rather than
restated — a model asked to summarise the workspace would produce a fluent paragraph whose numbers
nobody can reconcile with the pages they came from, and the first time the brief and the dashboard
disagree both stop being read. A narration layer can sit on top later (the plan reserves the
`daily_brief` capability at ceiling `AUTONOMOUS`, explaining figures it cannot change, exactly as
`project_risk_narrative` does), but the numbers are true on their own first.

| Section | Source |
|---|---|
| Past their date · Due today · Blocked | `my-work.service.ts#computeMyWork` — the same buckets `/plan/my-work` renders. The blocked row names the actual blocker, because "you are blocked" is not actionable and "WEB-9 waits on API-2" is. |
| No time logged today | The caller's own `Timesheet` rows at UTC-midnight `workDate`, matching `/reports/daily-status`. |
| Timesheets awaiting review | `SUBMITTED` rows other than the caller's — **only present with `timesheets:approve`**, and not even queried without it. |
| Sign-offs waiting on you | `ApprovalStep` rows with `decision = PENDING` for the caller. |
| Projects reading red | Latest `ProjectRiskSnapshot` per project, RED band — **only with `reports:view`**. A project that was red in March is not red now, hence `distinct` on the descending query. |
| Unread notifications | `readAt IS NULL`. |

`allClear` is true only when nothing carries the `attention` tone. Work merely *due today* and
unread notifications are deliberately `ok`: if informational rows could raise the alarm, nobody would
ever see an all-clear and the signal would be worthless. A zero section carries a `null` link, so a
reassuring row is never a dead click.

## Goals / OKRs (V8 phase 1)

Gated on `enableGoals` (workspace) **AND** the tier's `goalsEnabled` — ANDed server-side in
`planning.service.ts#assertGoalsEnabled`, which returns two deliberately different 403 messages:
"a super admin can turn it on" points at a setting, "not included in this plan" points at a
commercial conversation. Deliberately **not** behind `enablePlanning`: goals align work whether or
not the Gantt is in use, and gating an alignment tool on a scheduling one would be arbitrary.

- `GET /goals` — the whole tree with every measurement resolved. **No permission required**: a goal
  nobody can see aligns nobody.
- `GET /goals/:id` — one goal, its children, and its full override history.
- `POST|PATCH /goals[/:id]` — `goals:manage` (SUPER_ADMIN, ADMIN, MANAGER, TEAM_LEAD by default).
  Creation is quota-checked against `maxGoals`, counting **ACTIVE goals only** — closed goals are
  history, and counting them would push people to delete the record of what they were aiming at.
- `POST /goals/:id/override` `{ progressPct, note }` — `goals:manage`. Append-only, and there is
  no PATCH or DELETE by design: an override records who said what, when, **and what the
  measurement said at that moment**, so a correction is another row rather than an edit. Refused on
  a MANUAL goal, which has nothing to disagree with.
- `DELETE /goals/:id` — soft delete, and refused while the objective still has key results.

**Progress is never stored.** Every number is derived on read by `goal-progress.service.ts`, from
the same tables the portfolio roll-up and the client-facing attestation read, so a goals page and a
signed document cannot disagree. The source catalogue is **closed** for the two reasons the
dashboard widget catalogue is closed: a metric two goals define differently will be defined
differently, and a user-supplied metric is a query surface.

| `progressSource` | Direction | Measures |
|---|---|---|
| `MANUAL` | at least | A stated percentage. Health is still judged against the period. |
| `APPROVED_HOURS` | at least | `SUM(Timesheet.totalHours)` where `status = APPROVED` in the period. |
| `BUDGET_SPEND` | at most | `SUM(Timesheet.billedAmount)` — the rate snapshots taken at approval. |
| `TICKETS_CLOSED` | at least | Tickets whose `closedAt` falls in the period. |
| `ON_TIME_RATE` | at least | Share of closed tickets that met `endDate`, falling back to the SLA-derived `dueAt`. Tickets with neither date are excluded from the denominator rather than counted as punctual. |
| `SLA_BREACHES` | at most | `TicketEscalation` rows created in the period. |
| `RISK_SCORE` | at most | Latest `ProjectRiskSnapshot` per linked project, averaged. |

**`unavailable` is a first-class result, never `0`.** No period, no target, or no data in scope
returns `{ unavailable: true, unavailableReason }` and the UI prints the reason — "no data" and
"nothing achieved" are opposite messages that look identical as a zero. An `AT_MOST` source returns
`progressPct: null` on purpose: "62% of the way to your spending ceiling" reads as an achievement.

**Scope** comes from `GoalLink` rows (`PROJECT`, `PORTFOLIO`, `TICKET`); no links means the whole
workspace. A `PORTFOLIO` link expands to its member projects **at read time**, so a portfolio that
gains a project next week widens every goal linked to it without anyone touching those goals.

### Resources & budget

Every `/resources` route needs `resources:manage` and both the workspace toggle and the tier
entitlement, except the budget panel which needs only `reports:view`.

- `GET /resources/workload?from=&to=&granularity=&projectId=` — the person × bucket grid, employees only
  (`summary.notEmployees` counts the External people with bookings or hours in the window). Each
  cell carries `capacityHours` (gross capacity **minus** time off, i.e. what is actually
  available), `bookedHours`, `loggedHours` and `allocationPct`. `allocationPct` is **null** when
  there is no capacity to divide by; `isOverAllocated` carries the meaning in that case. The
  threshold is 102%, not 100% — exactly-fully-booked is the intended state, and flagging it
  trains people to ignore the colour.
- `GET /resources/conflicts` — overlapping bookings whose combined daily rate exceeds the
  person's daily capacity. Informational: bookings are never refused for overlapping, because
  splitting someone across two projects is sometimes exactly the plan.
- `GET|POST|PUT|DELETE /resources/bookings[/:id]` — `hoursPerDay` is per **working** day, so a
  Mon–Sun booking at 8h/day is 40 hours, not 56. An inverted date range is a 422; an overlap is
  not. `isTimeOff` marks leave, which reduces available capacity rather than counting as load.
- `GET /resources/capacity`, `PATCH /resources/capacity/:userId` — `weeklyCapacityHours` and
  `plannedUtilizationPct`. Null on either clears the override and returns the person to the
  workspace default, which is a different fact from "their week happens to equal the default".
- `GET /resources/budget/:projectId` — budget, burn, forecast and estimate-vs-actual variance for
  one project. Progress comes from the same solver the timeline uses, so the percentage driving
  the forecast is the percentage shown on the Gantt. Variance covers **finished** work only: a
  half-done task is under its estimate by definition, and including it would make every project
  look like it beats its estimates. The headline figure is the **median**, because one task that
  took 12× its estimate drags a mean into uselessness.

### Intake, blueprints, approvals & proofing (V6 phase 4)

- `GET|POST|PUT|DELETE /request-forms[/:id]` — `forms:configure`. Deleting a form that has
  submissions **deactivates** it instead and returns `{ deleted: false }`; cascading the
  submissions away would destroy the record of what people asked for.
- `POST /request-forms/:id/publish` `{ publish }` — minting the public link is a **separate,
  deliberate step** from creating the form. Withdrawing CLEARS the token rather than setting a
  flag, so a revoked URL can never be resurrected; re-publishing mints a new one.
- `GET /request-forms/submissions`, `POST /request-forms/submissions/:id/accept|reject` —
  accepting clears the review flag; rejecting soft-deletes the ticket the submission created.
  There is no "create from submission" endpoint: a submission becomes a ticket at submit time,
  because holding real requests in a queue nobody watches is how intake systems lose work.
- `GET|POST /shared/request-forms/:token` — **unauthenticated**. See ARCHITECTURE §3.9 for the
  full posture. `POST /shared/request-forms/:token/visible` evaluates the conditional rules live,
  so a long form does not have to reimplement the rule engine to stay in step with what the
  server will accept.

- `GET|POST|PUT|DELETE /blueprints[/:id]` — `plan:write` to write.
- `POST /blueprints/:id/preview` `{ startDate }` — what instantiating WOULD create, from the same
  pure expander, writing nothing. Offsets are counted in **working** days.
- `POST /blueprints/:id/instantiate` `{ projectId, startDate, titlePrefix? }` — one transaction.
  A half-instantiated 40-item structure is worse than a clean failure, because there is no
  obvious way to tell what is missing or to safely retry.
- `POST /blueprints/derive` `{ projectId, name }` — learn a blueprint from a project that already
  ran. Offsets are measured from the earliest dated item, not the planned start, so a past
  overrun is not baked into every future instantiation.

- `GET /approvals/ticket/:ticketId`, `POST /approvals`, `DELETE /approvals/:id` —
  `approvals:manage` to create. Each step names **exactly one** approver, internal or guest,
  never both and never neither. Guest tokens are never returned to the panel. All three are for people who can see the ticket's
  project, otherwise **403**; an unknown approval is **404**.
- `POST /approvals/steps/:stepId/decide` — the decision belongs to the named approver and nobody
  else, not an admin and not the requester. Out-of-turn is **409**, already-decided is **409**.
- `POST /approvals/steps/:stepId/resend` — mints a fresh guest link and kills the previous one.
- `GET|POST /shared/approvals/:token` — **unauthenticated**, single-use, one decision on one step.

- `GET|POST /proofs/attachment/:attachmentId`, `PATCH /proofs/:id/resolve`, `DELETE /proofs/:id` —
  coordinates are normalised 0-1 so a pin lands on the same spot at any render size. Resolving is
  a toggle, not a delete: a resolved note is the record of a review round. Only the author (or a
  ticket manager) may delete — someone removing another reviewer's objection is exactly what a
  review record must not allow.

### AI planning copilot (V6 phase 5)

- `GET /ai-proposals/risk/:projectId?narrate=` — the computed risk score, band, all six signals
  with their points and detail, worst-first concerns, and the measured facts. **Works with AI
  switched off**; `narrate=true` additionally attempts a narrative and returns `narrative: null`
  rather than failing if the model is unavailable, over budget, or disabled.
- `GET /ai-proposals/risk` — the latest stored snapshot per project, for badges and the portfolio
  table. A project the nightly worker has not scored yet simply has no entry.
- `POST /ai-proposals/risk/:projectId/refresh` — recompute and store now. `plan:write`.
- `GET /ai-proposals?status=&projectId=` — proposals with their change rows.
- `POST /ai-proposals/plan-breakdown` `{ projectId, parentTicketId?, goal, context? }` — Enterprise
  + `planBreakdownEnabled`. Returns a **proposal**, never a write. Existing ticket titles are sent
  as context so the model does not propose work that already exists.
- `PATCH /ai-proposals/:id/decisions` `{ decisions }` — record per-row accept/reject without
  applying, so a long review can be done in sittings.
- `POST /ai-proposals/:id/apply` `{ decisions }` — applies only the accepted rows. There is
  deliberately **no apply-all shortcut**: that would recreate the rubber stamp the envelope exists
  to prevent. Returns `{ applied, skipped, failed[], status }`; a row refused for stale state is
  reported with its reason rather than silently dropped. Applying twice is a **409**.
- `POST /ai-proposals/:id/reject`.

### Dashboards & scheduled reports (V6 phase 6)

Needs `reports:view`; publishing a `SHARED` dashboard additionally needs `dashboards:share`.
Dashboards themselves are **not** behind the planning toggle — several widget types read only
tickets and hours, which every workspace already has.

- `GET /dashboards/catalogue` — the widget types the server will resolve, each with its `shape`
  (`STAT`, `SERIES`, `BREAKDOWN`, `TABLE`, `REPORT`) and a description. The catalogue is **closed**: a
  client cannot invent a widget by inventing a `type`, and a widget cannot carry its own query.
  Both are on purpose. An open catalogue means "open items" gets defined once per dashboard and
  two tiles claiming the same label quietly disagree; it also means a widget definition becomes
  an injection surface reachable by anyone who can save a layout.
- `GET|POST|PUT|DELETE /dashboards[/:id]` — a dashboard is a name, a scope and an array of widget
  specs (`type`, optional title, `config`, grid position). Unknown widget types are refused
  **422 at save time**, not skipped at render time, so a layout that saved will draw.
- `GET /dashboards/:id/data` — layout **and** every resolved widget in one response. Eight tiles
  fetched separately would be eight round trips on every page load, and a grid that populates
  tile-by-tile reads as broken.

  Each widget resolves against **the caller's own project scope**, never the author's. This is
  what makes sharing safe to do casually: a shared dashboard stores a layout, so publishing one
  can never publish a project the viewer could not already open. Two people opening the same
  shared dashboard can legitimately see different numbers.

  A widget that cannot be computed comes back with `unavailable` and **no value**. A zero would
  be a claim — "no overdue work" and "I could not check" are opposite messages — and one bad
  tile never takes the page down with it.

  `HR_*` types are the HR reports (`REPORT`: figures, one chart and notes). They are built by the report
  itself **as the viewer**, with its access, module, plan and small-group rules. A report the viewer may
  not open is `unavailable`, and is not in their catalogue. HR figures are **never mailed**: a scheduled
  dashboard says so in their place. Opening a dashboard with HR tiles counts as one HR report opened
  (120 a minute per person, `429 HR_SUPPORT_RATE_LIMITED`).

- `GET|POST|DELETE /dashboards/subscriptions[/:id]` — email a dashboard on a `DAILY`, `WEEKLY` or
  `MONTHLY` cadence to any list of addresses, including people with no account. Recipients are
  plain strings, deliberately: the point is reaching a stakeholder who will never log in.
- `PATCH /dashboards/subscriptions/:id` `{ isActive }` — the OWNER pauses or resumes their own
  delivery. Resuming needs `reports:view` (`403` otherwise) and clears `lastSendError`; audited as
  `report_subscription.paused` / `.resumed`. Owners can always list and delete their own deliveries.
  Since 2026-10 the worker builds the report with the same project scope as the live dashboard,
  escapes every value, re-checks the owner's `reports:view` each run (pausing with a reason when it
  is gone), and skips recipients who are deactivated workspace users.

  The worker runs hourly and resolves the widgets **as the subscription's owner**, so a report
  can never show more than the person who set it up can see. If that person is deactivated or
  deleted the subscription deactivates itself rather than continuing to send with stale
  authority — the failure mode of a departed employee's report still mailing figures outward for
  months is the one worth designing against. `lastSentAt` is the cadence guard, so a restart or a
  double-fired cron re-sends nothing.

## Change management (V8)

**A change request IS a ticket** plus a `ChangeRequest` extension row. That is the whole design
decision, and everything below follows from it: comments, attachments, watchers, cross-links, the
audit trail, search and project-scoped visibility all hang off the ticket half and needed no new
code. What this module adds is the governance a ticket cannot express — a risk assessment, an
approval with a name against it, a scheduled window, a runbook, and a recorded outcome.

Every route 403s unless change management is switched on for the workspace **and** the org's tier
includes it, with deliberately different messages for the two cases — "turn it on in settings" and
"upgrade your plan" need different people to do different things. Same pattern as planning.

**Every state write also writes `Ticket.status`.** `CHANGE_STATE_TO_TICKET_STATUS` is the same
compatibility hinge `WorkflowStatus.legacyStatus` provides for custom ticket statuses: the ~40 places
already reading `Ticket.status` keep working precisely because the pair is never written apart.

### Identity

Change keys are `PROJECTCODE-YYYYMMDD-NNNN` — e.g. `HICS-TS-20260819-0001` — issued by
`change-key.service.ts` with a count-and-retry against the unique index. The date part is the day it
was raised, so the key stays meaningful when it is read a year later in an audit response.

### The four change types, and why there are four

`STANDARD`, `NORMAL` and `EMERGENCY` are ITIL's vocabulary: routine low-risk work, planned work that
earns a decision, and work that cannot wait for one. **Every type is approved here** — ITIL's
"pre-authorised" standard change depends on a catalogue of vetted templates, and without one a type the
requester picks freely would be a way round approval.

**`MAJOR` is not a fourth peer — it is `NORMAL` escalated**, and it exists because two obligations
cannot be derived from the risk score:

| | |
|---|---|
| `requiresBackoutPlan` | A MAJOR change needs one **even when impact × likelihood bands it LOW**. A platform migration can score low on every parameter and still be the thing you must be able to undo. The matrix scores *probability of harm*; it has no way to say "structurally significant". |
| `requiresReview` | A MAJOR change owes a post-implementation review **even when its outcome was `SUCCESSFUL`**. Everything else owes one only when it went wrong. |

Removing MAJOR would therefore delete both rules with nothing to replace them, which is why
`change-rules.test.ts` pins the enum as well as the two behaviours — a vocabulary tidy-up would
otherwise compile, lint and pass. It means "significant regardless of what the matrix scored", **not**
"riskier than HIGH"; risk is a separate axis and stays one.

Both pickers state the consequence in the dropdown rather than letting somebody discover it as a 422
at submission time (`CHANGE_KIND_MEANING`).

### The lifecycle

`DRAFT → AWAITING_APPROVAL → APPROVED → SCHEDULED → IMPLEMENTING → VALIDATION → PIR → CLOSED`, with
`REJECTED` and `CANCELLED` as terminal branches.

Two things are deliberately **not** in that list. `FAILED` and `ROLLED_BACK` are **outcomes**, not
states: a change that failed still has to be validated, reviewed and closed, and modelling failure as
a state would strand it outside the process that exists to learn from it. And the lifecycle is its
own state machine rather than a `Workflow` — custom workflows collapse to the system workflow when
the feature is off, which would have made the whole module Enterprise-only.

- `GET /changes` — the register, project-scoped. Filters: `state`, `riskLevel`, `changeKind`,
  `environment`, `projectId`, `search`, and `awaitingMe=true` for the ones that wait for the caller's own
  decision (for a super admin: every one that waits).
- `GET /changes/:id` — one change with everything on it, plus server-computed answers the
  browser cannot work out for itself: `canEdit`, `canDecide`, `blockingForSubmit` (what the change
  still owes before it could be submitted), `blockingDependencies`, `sla`, and since 2026-10
  `lockedFields`, `editReopensApproval` and `allowedTransitions` (the page draws its buttons from it).
- `POST /changes` — raise one. `justification` is required at creation; a change with no stated
  reason is the thing this module exists to stop.
- `PATCH /changes/:id` — fill in any section. The **material** fields (`MATERIAL_CHANGE_FIELDS`:
  type, environment, the risk inputs, downtime, justification, the implementation/backout/test/
  communication plans and the planned window) **lock at submission** for everyone: `409` while it
  waits for approval ("withdraw it to draft"). On an APPROVED or SCHEDULED change a change manager's
  material edit sends it back to AWAITING_APPROVAL as a new round, after the submission gate; from
  IMPLEMENTING on, `409`. Wording, people and outcome fields stay writable.
- `POST /changes/:id/transition` — move it, through `services/change-transition.service.ts`, which the
  Workflow Studio and applied proposals use too (approval round, stage stamps, ticket status and its
  `closedAt`, the submission email). Refuses illegal edges, answers a no-op rather than performing it
  (a double-click was otherwise enough to open a second approval round and re-mail the approver), and
  refuses `IMPLEMENTING` while a dependency is open. AWAITING_APPROVAL → DRAFT is **withdraw** (the
  pending round is settled `WITHDRAWN`; a cancel settles it `CANCELLED`). Scheduling or starting a
  window that collides with a blackout or another change needs `conflictOverrideReason` (`422`).
- `POST /changes/:id/decision` — approve or reject. `CHANGES_APPROVE`. Re-checks the submission
  requirements — against the risk questions that existed when the round opened — before writing
  APPROVED (`422` — reject it instead), and answers `409` when no pending approval round names anyone,
  or when the change was withdrawn or decided while the approver had it open. A transition made on a
  stale read of the change is refused the same way.

### What submission requires, and why it is not advisory

`missingForSubmit` demands a **complete** risk assessment, a justification, an implementation plan, a
planned window, a test plan above LOW risk, and a backout plan wherever the risk band calls for one.

The completeness rule is not fussiness. The risk score normalises across every active parameter, so
an unanswered one contributes zero — correct in itself (a blank is not "low"), but it means a
half-filled assessment **under-reports**. Measured: high business impact plus high data risk, with
the other nine parameters left blank, scored 27 and banded LOW — and the band is exactly what decides
whether a backout plan is mandatory. Leaving fields empty was a way to skip the module's central
rule. A draft can still be saved with any subset.

### Approval routing

`resolveChangeApprovers` returns **the requester's manager**, or every active super admin if they
have none. There is no multi-level chain: one named approver, or the people who can always act.

Nobody is ever *routed* their own change: the requester is excluded from the approver list. So a
manager or team lead who raises a change cannot approve it — they hold no pending row in its round.
A **super admin can**: `POST /changes/:id/decision` lets any super admin decide any pending change,
including one they raised themselves (a product decision, confirmed 2026-10-01), and the round
records who decided. Submitting with no manager and no active super admin is refused at submission
time with an actionable message rather than creating a change nobody
can decide. Rejection opens a **new round** rather than overwriting the first, so the objection stays
on the record when the change is reworked and resubmitted.

### The runbook

Three child tables — implementation steps, test cases, dependencies — read off `GET /changes/:id`,
so these are writes only:

- `POST|PATCH|DELETE /changes/:id/steps[/:stepId]`
- `POST|PATCH|DELETE /changes/:id/tests[/:testId]`
- `POST|PATCH|DELETE /changes/:id/dependencies[/:dependencyId]`

These deliberately **do not** apply the post-approval freeze. Recording that step 4 failed, or that a
regression test passed, is precisely the work that happens after approval — see
`loadChangeForRunbook`, which checks visibility and authorship but not state.

A `PREDECESSOR` or `BLOCKS` dependency left `OPEN` refuses the move to `IMPLEMENTING` with a 409 that
names it. `SUCCESSOR` and `RELATED` do not block — successors follow this change and related work is
context, so blocking on either would make the field unusable for what it is for. `WAIVED` clears the
gate the same way `COMPLETED` does, and the row keeps saying which it was.

### SLA

`ChangeSlaConfig` holds a budget and a warning fraction per stage (`APPROVAL`, `IMPLEMENTATION`,
`VALIDATION`, `PIR`, `CLOSURE`). `judgeSla` returns `ON_TRACK` / `WARNING` / `BREACHED` for a running
clock and `MET` / `BREACHED` for one that has stopped.

A finished stage is judged on **how long it actually took**, never against the current time. A stage
that ran 60 hours against a 48-hour budget and then closed is a breach that already happened;
reporting it as fine the moment it closes is how an SLA dashboard comes to say everything is green
while the register is full of overruns. A stage with no configured budget has no clock at all rather
than a zero-hour one, which would breach everything on sight.

### Tagging

- `GET /changes/:id/linkable-tickets` — **only closed work is offered.** A change is a record of
  shipping something finished; letting somebody attach an in-progress ticket would turn the manifest
  into a promise.
- `POST|DELETE /changes/:id/tickets[/:ticketId]`, `POST|DELETE /changes/:id/collaborators[/:userId]`.

### Calendar and conflicts

- `GET /changes/calendar?from=&to=` — scheduled work **and** the blackout periods it has to dodge, in
  one call. A calendar that fetches its bars and its no-go zones separately renders them a frame
  apart.
- `GET /changes/:id/conflicts` — overlapping changes on the same application, and any blackout the
  planned window collides with. Reported, never auto-corrected.

### Derived context

`GET /changes/:id/context` — what this change is actually shipping, assembled from the tickets it
links rather than typed: repositories, branches, pull requests and merge states (from `TicketBranch`,
kept live by the git webhook), the latest ingested CI run per branch, open security findings, the
people who did the work and their **approved** hours, and how the last five changes to the same
application went.

Two rules it follows. Hours are approved-only — draft time is time somebody typed, not time anybody
signed off. And a repository with no ingested CI run reports **null**, rendered as "not reported",
never as passing: nobody having told us and everything being green are different facts, and only one
is a reason to approve.

Its own route rather than part of `GET /:id` because it reads across five tables — worth paying for
when the Context tab is opened, not on every load of a form somebody came to edit one field on.

### AI over changes

Four capabilities, each off by default, each with a `GlobalAISettings` toggle and a stated ceiling in
`ai-capability.registry.ts`. They appear in the AI capability grid on their own — that screen renders
from the registry.

| Route | Capability | Ceiling | Writes |
|---|---|---|---|
| `POST /changes/:id/risk-narrative` | `change_risk_narrative` | `AUTONOMOUS` | Nothing |
| `POST /changes/:id/conflict-brief` | `change_conflict_brief` | `AUTONOMOUS` | Nothing |
| `POST /changes/:id/draft-assist` | `change_draft_assist` | `SUGGEST` | A `CHANGE_DRAFT` proposal, one row per section |
| `POST /changes/:id/pir-assist` | `change_pir_assist` | `SUGGEST` | A `CHANGE_DRAFT` proposal for the review |
| `POST /changes/:id/draft-field` | `change_draft_assist` | `SUGGEST` | Nothing — returns text the person accepts into the form themselves |

`draft-field` drafts ONE section inline, for the assist button beside each empty prose field. It does
not use the proposal envelope, and that is a decision, not an omission: the envelope keeps a human
between the model and the record when writing happens in the background, and here the human IS the
foreground — the suggestion renders beside the field, and nothing reaches the change until they press
"Use this", at which point the form's own save writes it as THEIR edit through the same PATCH,
validation and audit trail as anything typed. The same trust model AiRefine established. The
draftable set is `CHANGE_DRAFTABLE_FIELDS` — ten prose fields, validated at the route and pinned by
`change-field-requirements.test.ts`; the five that gate submission plus five business-case fields.

**The omission rule.** The drafter LEAVES OUT a section it cannot ground rather than padding it, and
both routes report what was skipped. This rule exists because its opposite shipped: told to "admit
what is not known", the model answered a backout-plan request with "a backout procedure has not been
documented at this time" — text which, if accepted, would satisfy the mandatory-backout submission
gate while containing no plan. The gate checks that the field has words; only a human can check that
the words are a plan.

POST rather than GET throughout: each spends a model call, and a GET should be safe to re-run.

**Nothing here scores, schedules or decides.** The risk score and the schedule conflicts are computed
by `computeRiskScore` and `findScheduleConflicts` — arithmetic with one right answer — and the
capabilities only read them. A score a model produced would be unreproducible, and the score is what
decides whether a backout plan is mandatory.

**The two that write go through the proposal envelope.** `ChangeTarget` gained `CHANGE`, and
`CHANGE_WRITABLE` admits exactly six fields: the five blocking prose sections plus `pirNotes`. No
state, risk, schedule or outcome is reachable however a model replies — an allowlist, not a request
in the prompt. Each row is accepted individually on the AI suggestions page, and one whose underlying
field moved since it was drafted is refused rather than overwriting the edit.

**The plan freeze applies, with one exemption.** A drafted section cannot be applied to a change past
`APPROVED` — that would rewrite what was agreed. `pirNotes` is exempt, because a review is written
after the change has run, which is exactly when the plan is frozen.

**No capability approves a change**, at any level. That is the absence of a capability rather than a
ceiling on one, and `change-draft-proposal.test.ts` asserts it against the whole registry.

### Automation

Change events are already in `DOMAIN_EVENTS` and already exposed by `GET /flows/catalogue`, so
Workflow Studio can trigger a flow on `change.approved`, `change.closed` and the rest. A change
resolves to its own **ticket** as the flow subject — a change *is* a ticket — so every existing
action and branch field works on it.

Three change-shaped actions: `change_transition`, `change_comment`, `change_collaborator`. Each
re-enters `assertLegalChangeTransition`, `assertReadyFor` and `assertDependenciesClear`, the same
three functions the transition route calls; an automation that reimplemented four of the five checks
is exactly how one ends up able to do what the API refuses.

**A workflow cannot approve or reject.** Neither state is reachable from an undecided one through
the transition table, `changeStates` in the catalogue omits both, and the dispatcher refuses them by
name — three layers, because this is the rule the module exists for.

### Metrics

`GET /changes/metrics` returns the state/risk/kind/environment tallies, `awaitingMyDecision`,
`inFlight`, a twelve-week `trend` of raised-against-closed bucketed by real timestamps, the busiest
eight projects, the running-clock SLA rollup, and three delivery-health rates.

`changeFailureRate`, `emergencyRate` and `avgApprovalHours` are **null, never 0**, when there is
nothing to divide by. "No change has closed yet" and "every change succeeded" are different facts,
and a 0% failure rate over an empty set is exactly the number that ends up quoted in a review. The UI
renders null as an em dash.

### Exports

`GET /changes/export.csv`, `.xlsx`, `.pdf` — one query feeds all three, so no two formats can
disagree about which changes matched.

All three are fetched as **authenticated blobs**, never linked. The access token lives in memory
only, so an `<a href>` reaches these routes with no `Authorization` header and gets a 401 — that is
not hypothetical, it shipped that way. Same pattern as `reportApi.download`.

Every format states its own limits: `X-Export-Rows-Included` and `X-Export-Truncated` come back on
all three (with `Access-Control-Expose-Headers` so the browser can read them), the PDF prints the cap
in its header *and* footer, and the workbook's summary sheet is built from the same capped row set as
its detail sheet — so a truncated export can never ship a summary that does not add up.

### Email

Two templates, `changeSubmitted` and `changeDecided`, editable on the **Email templates** page
like every other outbound mail, with the same delivery analytics and failure triage.

The submission mail carries project, title, type, risk, activity window, description, requester and
approver; the decision mail adds who decided it and their comments. Both go **to** the requester,
implementer, approvers and collaborators, with every super admin in **BCC** via `alwaysBcc` — one
merged, deduplicated recipient set, so somebody already on the To line does not also get a blind
copy. Mail is best-effort: a slow SMTP server cannot lose a transition that already happened.

## Ask AI (the page)

`/ai-chat/*` — the full-page Ask AI: a conversation with a memory, distinct from the palette's
one-shot `POST /ai/ask`. Same toggle (`workspaceSearchEnabled`), same capability (`ask_ai`).

- `POST /ai-chat/ask` `{ prompt, readOnly?: boolean, answerStyle?: "default" | "concise" | "detailed" | "checklist" }` — answers through a tool loop and PERSISTS the exchange: prompt,
  answer, which tools were consulted, model, provider, tokens, estimated cost and duration, all
  stored at answer time so the history keeps saying what each answer actually cost after the
  workspace's model changes. A failed attempt is stored too, with its error — "it failed at 14:02"
  is part of the history.
  Ticket search/detail calls add optional `references` to that call's stored tool evidence.
  Each reference is built from the permission-scoped ticket row (`kind`, opaque ticket `id`, key,
  title), not parsed from model text. Existing exchanges and other tool calls may omit it. Opening
  a reference uses the Tickets detail route, which performs its usual access check.
  With `readOnly: true`, write actions are excluded from the model's tool list and refused again at
  execution, including for super admins. Earlier chat turns are not loaded into report context.
  History and usage logging still occur; this restriction prevents domain actions, not audit records.
  Omitting the flag preserves the existing chat behavior. The Intelligence report builder sets it.
  `answerStyle` is optional presentation guidance, not a permission or tool override. The Ask AI page
  remembers the explicitly selected style per user in browser storage; Default deletes that preference.
  The original question is stored unchanged. Report and workflow generation do not send this preference.
- `GET /ai-chat/history?limit=` — the asker's OWN exchanges, oldest first. There is no cross-user
  read and no admin view: what somebody asks an assistant is closer to a search history than to a
  work record.
- `POST /ai-chat/:id/feedback` `{ feedback: 1 | -1 | 0 }` — thumbs on one answer; 0 clears, so
  "unrated" stays expressible. Own rows only.
- `DELETE /ai-chat/history` — the clear-my-history gesture. Own rows only.
- `GET /ai-chat/capabilities` — every capability the assistant has, judged for THIS caller: name,
  description, group, whether it writes, whether they may use it, and the gate it needs. Built
  through the same filter the prompt is, so the page's "What can it do?" panel and the model can
  never disagree about what exists. Refused capabilities are returned too, marked `allowed: false` —
  hiding them would make the panel read as the product's whole surface, and somebody would
  reasonably conclude the workspace has no spend reporting because their role cannot see it.

  This endpoint now backs TWO surfaces: the "What can it do?" panel and the `/` menu in the
  composer. **The slash menu is entirely client-side** — there is no `/tool_name` syntax on the
  server and no new endpoint. Picking an entry writes plain English into the box; the loop still
  chooses its own tools, so a pick steers the question rather than bypassing the tool selection.
  That matters for the guardrails: a slash pick cannot reach a capability `visibleTools` would not
  already have shown the model.

**The `help_articles` tool and the in-app manual.** `/app/help` renders the help articles from
`@timesheet/shared` (help-articles.ts) — SOPs, flows and setup guides, filtered by the viewer's
role. The assistant reads the SAME array through the SAME filter via the `help_articles` read tool,
and a question that looks like a how-to ("how do I…", "where is…", "set up…") gets the matching
articles PRE-SEEDED into its transcript before the model's first token — measured necessity, not
decoration: without the seed the model invented a "Draft Change Request" button. Role filtering
here is courtesy, not security (the pages those articles describe enforce their own access); it
exists so the assistant never prescribes screens the asker's sidebar does not have.

**The `search_documents` tool (V21, document search).** Args: `{ "query": string, "sourceTypes"?:
["TICKET" | "TICKET_COMMENT" | "HELP_ARTICLE"], "limit"?: number (max 8) }`. Returns up to eight short
quoted passages from ticket descriptions, ticket comments and the help manual, each with its source
(`ticket:<id>` or `/app/help#<id>`), plus `references` (`kind: "ticket" | "help"`) that the web's
"Based on" line links to. Off unless Workspace Settings → AI → "Ask AI document search"
(`GlobalAISettings.documentSearchEnabled`) and the AI master switch are on; while off it is hidden
from the prompt and the capabilities panel, and refuses if named.
- **Index:** `AiDocChunk` (migration `20261209100000_ai_doc_chunks`), ~800-character slices with
  overlap, a SHA-256 content hash (unchanged slices are skipped), optional Float32 `embedding`.
  Kept current by a Prisma write hook on `Ticket`/`TicketComment` (debounced, background) and a
  15-minute sweep (`workers/ai-doc-index.worker.ts`) that also backfills unindexed tickets,
  removes chunks of deleted tickets/comments and re-indexes the help manual.
- **Embeddings model:** `GlobalAISettings.documentSearchEmbeddingModel` (migration
  `20261210100000_ai_doc_embedding_model`), set through `PATCH /settings/ai`. The value must be on
  the allow-list `DOCUMENT_SEARCH_EMBEDDING_MODELS` in `packages/shared` (`text-embedding-3-small`
  (default), `text-embedding-3-large`, `text-embedding-ada-002`); anything else is a 400. Changing it
  clears every chunk's `embedding` and `embeddingModel` and starts a sweep, which re-embeds 64 chunks
  per tick. The semantic candidate query only reads chunks whose `embeddingModel` equals the query's
  model, so vectors of two models are never ranked together.
- **Access:** the filter is in the candidate query, before ranking: ticket and comment chunks only
  from projects in `ticketProjectScope` (unrestricted roles: all); help chunks for everyone.
  Comments have no internal/private flag in this schema, so ticket access covers them. Tenant
  isolation is the per-tenant database.
- **Ranking:** candidates from MySQL FULLTEXT (LIKE fallback), BM25 computed in the app. When the
  enabled provider list includes an OpenAI-compatible endpoint serving `text-embedding-3-small`,
  cosine similarity is blended in; otherwise (Anthropic-only) ranking is lexical. An embeddings
  failure never fails the question.
- Passages are untrusted text: results pass through `sanitiseToolResult` and are framed as quoted
  data.

**Answers are stripped of this loop's own protocol before they are returned or persisted.** A small
model will sometimes narrate the envelope it is speaking in — publishing fenced blocks containing
`{"action": "tool" …}` or `{"action": "refuse"}` as if they were content, above an otherwise
correct table and chart. `stripProtocolEcho` removes a fenced block or standalone line whose body
carries our own `action` key, and the announcement line that introduced it. It matches the escaped
form too (`{ \"action\": \"answer\" …}`), which is how it actually arrived. A `json` fence
holding real workspace data does not match and is left alone.

`POST /ai-chat/ask` carries `aiRateLimit` (20/min per user) like every other model-spending route:
a chat box is the easiest place in the product to spend a budget by holding down Enter, and the
monthly AI ceiling underneath it is too coarse to stop a minute of hammering before it lands.

**How the loop works, and why it is not native tool-calling.** The model is asked for exactly one
JSON object per step — a tool request or a markdown answer — through the same `callChat` +
`parseJsonResponse` every capability uses. This is a bring-your-own-key product: native tool calling
is a per-provider dialect many configured models do not speak, and "reply with one JSON object"
works on anything that follows instructions. A model that ignores the format degrades gracefully —
its raw text becomes the answer. Five tool steps maximum, then a forced final answer from whatever
was gathered.

**Reads and actions are two registries with two contracts.** The read surface is split across two
files, and the split is the access boundary made structural. `ai-chat-tools.ts` holds the everyday,
PROJECT-SCOPED tools — tickets, changes, timesheets, metrics, projects, goals, the people directory,
the agent roster and the workflow list — each scoped through the same `ticketProjectScope` the pages
use, each running as the asking person, none reaching past what that person could already open.
`ai-chat-admin-tools.ts` holds the OPERATIONAL ones — AI spend and answer quality, email volume and
failure reasons, email templates, service health, API latency percentiles, the audit log, security
findings, CI runs, identity-check outcomes, workspace configuration, SSO and auth methods, scheduled
report subscriptions, project risk, headcount, SLA breaches and automation activity — and every entry
there carries an access gate. `sso_and_auth` is the one tool that reads the CONTROL plane rather than
the tenant database, scoped to the caller's own org exactly as `GET /settings/sso` is, and it reports
every secret as SET or NOT SET rather than reading it. Both files are held provably
read-only by a test that greps them for every Prisma write verb, and a second test asserts that no
tool in the admin registry is ungated.

**Every gate mirrors a page.** `audit_log` needs `audit:view`, the same as the Audit log page;
`user_stats` needs `users:manage`, the same as Users; `timesheet_report` and `sla_and_escalations`
need `reports:view`. Spend, mail, security, health, API telemetry and configuration are
super-admin-only, because that is who those settings pages are for. Nothing invents an access rule;
where the chat cannot mirror a page's rule exactly it takes the stricter one.

**A tool is filtered twice, from one predicate.** `ai-chat-guardrails.ts` holds `canUseTool`;
`visibleTools` decides what the prompt may even mention, and `assertToolAllowed` decides what may
actually run. Filtering only the prompt would be security by suggestion — a model that hallucinates
a name it never saw, or is talked into one by injected text, would reach a real query. Filtering
only at execution would be correct but wasteful: the model would keep proposing tools it is refused
and burn steps on them. Everything a tool returns then passes through `sanitiseToolResult`, which
applies the AI layer's own secret masking (a scanner finding's title can BE the leaked credential)
and one shared 2,400-character cap.

Measured effect on the seeded workspace: a super admin sees 34 capabilities, a manager 20, an
employee 16.

The action registry (`ai-chat-actions.ts`) holds what the assistant may DO. There are four:
`log_timesheet_draft`, `raise_ticket`, `comment_on_ticket` and `draft_change_request`.

**The rule is that nothing starts or settles an approval.** Where the record has a draft state the
action uses it and stops — a timesheet is saved DRAFT, a change is raised DRAFT — because submitting
either starts an approval SLA clock and, where the workspace requires it, an identity check, and an
assistant must not trigger those from a sentence. Where there is no draft state the action says so
plainly rather than borrowing the word: `TicketStatus` begins at OPEN and `TicketComment` has no
unpublished state, so raising a ticket and posting a comment genuinely publish, and their
descriptions tell the model to confirm the details with the person first. No action transitions a
change, decides a timesheet or approves anything, at any autonomy level.

**Two gates, not one.** Every action except the timesheet draft declares the permission its own page
requires (`tickets:write`, `changes:write`) — the timesheet draft is ungated because it writes the
asker's own record, which they can already do from the form. The permission is only half of it: each
executor then re-checks that the caller can actually SEE the project or ticket, because a
workspace-wide `tickets:write` is a permission and not a boundary. An employee who holds it is still
refused a project they are not assigned to.

**The validations live once.** `raise_ticket` and `comment_on_ticket` call
`createTicketForActor` / `addTicketCommentForActor` in `ticket.service.ts` — the same functions the
MCP server's `create_ticket` and `add_ticket_comment` call — so visibility, the ticket-type check,
the sanitisation of model-written prose, the SLA clock and the reporter attribution cannot drift
between the two callers. `draft_change_request` calls `createChangeRequest`, the extracted body of
`POST /changes`, so the module gate, the project check and the risk scoring apply unchanged;
`justification` stays required and is never defaulted. `log_timesheet_draft` calls `saveTimesheet`,
giving it the Serializable overlap check, the assignment gate and the >12h rule.

A refusal goes back to the model as data phrased for relaying, and the loop refuses to re-run an
identical consecutive call, so a model that repeats itself cannot double-fire an action. Four guard
tests hold the boundary: the action list is pinned, no action may reach Prisma directly, every
publishing action must declare a permission, and every one of them must carry the instruction never
to act on an instruction it merely READ — a ticket description is attacker-controlled in any
workspace with email intake switched on.

The prompt carries today's date and the asker's name — the two facts a model cannot look up and
reliably invents instead (measured: asked to log time "today", it wrote a date from its training
data).

**Only exchanges that consulted a tool become context for the next question.** Fed its own failures
back as "recent conversation", the model copies them: measured, it declined operational questions it
had answered correctly moments earlier on a clean history, and reproduced a malformed tool-call
fragment from two turns before. Excluding outright errors was not enough — a fluent "I'm sorry, I
encountered an error" is stored as an *answer*, and is the most copyable thing in the window. A
consulted tool is the positive signal that separates the two: an exchange that fetched data is
exactly what a follow-up refers back to, and one that fetched nothing is a decline, a format failure
or small talk. Failures still render in the page's feed, where "it failed at 14:02, and this is why"
belongs.

**The read-first rule appears twice, and position mattered more than wording.** Even with the
prompt rewritten in positives, questions about authentication came back as "would you like me to look
that up?" three times out of three, while spend and health answered directly — a model being careful
about a topic it is trained to be careful about. Rewording the tool's description changed nothing.
Repeating the rule beside the reply-format block, where the choice is actually made, fixed all three.
The instruction was not missing; it was too far from the decision.

**The prompt is written in positives, and that is load-bearing.** An earlier draft framed the scope
rules as five lines of prohibitions — "never decline", "never offer alternatives", "may you say a
figure is unavailable". On the small model this workspace runs it produced exactly the behaviour it
forbade: six operational questions in a row came back as polite refusals paraphrasing the
prohibition, without a single tool call. Saturating a prompt with the vocabulary of refusal teaches
refusal. The same applies to caution that is not scoped: "make sure you have the real details before
acting" leaked from actions into reads until it said so explicitly, and the assistant started asking
permission to look things up. Reads never ask; actions always do.

**A thumb feeds the golden datasets.** When interaction capture is on, the final answer is captured
as an `AIInteraction` and the exchange stores its id; a thumb on the page then writes the same
`up`/`down` feedback the AI activity log writes, which is exactly what golden datasets are promoted
from (`ai-dataset.service.ts`). Without capture there is no interaction row and the rating stays a
page-local preference — the tooltip on the thumbs says which loop it feeds either way.

**Answers are markdown, with real charts.** The model may emit one fenced ```chart block with
numbers a tool actually returned; the page shape-checks the JSON and draws it with the app's own
chart components. Everything textual passes through the same `marked` + DOMPurify pipe the
What's-new page renders the changelog with.

## Timesheet reporting and exports

All three share one filter set — `from`, `to`, `projectId`, `moduleId`, `userId`, `ticketId`,
`status`, `activityType`, `billable` — parsed and applied in one place
(`services/timesheet-report.service.ts`). That sharing is the point: a CSV and a PDF asked for the
same thing must not be able to disagree about what "the same thing" means, and the way that
failure presents is somebody exporting both for "March, Apollo", getting different totals, and
having no way to tell which is lying.

Unknown filter values are **dropped, not rejected**. A report URL gets bookmarked, hand-edited and
pasted around; refusing the whole request over one stale `status=CLOSED` from an older build is
worse than reporting on everything else. The grouped response echoes the filters it actually
applied.

- `GET /reports/timesheets?groupBy=` *(`reports:view`)* — the grouped report. Nine groupings:
  `user`, `project`, `module`, `activity`, `status`, `ticket`, `day`, `week`, `month`. Each group
  carries hours, billable hours, entries, distinct people, cost, and its real first/last date.

  **Every grouping of the same rows totals identically** — asserted in both the unit and e2e
  suites, because a report where "by user" and "by project" disagree is worse than no report:
  somebody acts on whichever they opened, with nothing on screen to say the other exists. Related:
  un-ticketed work is its own bucket rather than dropped. For most workspaces it is the majority of
  hours, and excluding it would make every total understate reality while looking complete.

  **`cost` is `null`, never `0`, when no row in the group carries a rate.** `billedAmount` is a
  snapshot frozen at approval, and rows approved before that existed have none — deliberately not
  backfilled, since inventing "the rate at the time" from today's rate would assert something
  untrue. Zero would read as "this work was free"; null reads as "we do not know". Where a group is
  partly rated, `cost` is the part we know and `unratedEntries` says how much we do not.

- `GET /reports/analytics?from=&to=&…` *(`reports:view`)* — utilisation, approval latency and
  activity mix. **The date range is required and the endpoint 422s without it**: utilisation is
  hours divided by capacity, and capacity only exists relative to a period. "Utilisation, all time"
  is not a question with an answer, and silently choosing a window would produce a confident
  percentage nobody asked for.

  - **Since 2026-10:** capacity counts working days up to today (IST) minus booked leave, without the
    target scale (`targetUtilisationPct` and `timeOffHours` are separate fields); every counted person
    in scope appears, idle ones included; hours are SUBMITTED + APPROVED only, with the drafts and
    rejected hours left out reported in `totals.excluded`. `truncated` now covers only the latency
    sample.
  - **Utilisation** reuses `capacityForBucket` from the workload service rather than
    reimplementing it, so a person cannot read as 80% booked on the workload board and 120%
    utilised on the report for the same fortnight. `capacityHours` and `utilisationPct` are
    **null** for anyone with no contracted hours on file and no workspace default — 0% would read
    as "this person did nothing" when the truth is "nobody told us their hours".
  - **Approval latency** needs `Timesheet.submittedAt`, which is NULL on every row submitted
    before that column existed and deliberately not backfilled. Those are counted as
    `unmeasurable` alongside `measured`, so a median over three of two hundred entries is never
    read as covering all two hundred. `breachRatePct` is unaffected and works from day one — it
    reads `approvalDeadline`/`slaBreachAt`, which have always been stored.
  - **Activity mix** shares are rounded by largest remainder so they sum to exactly 100. Rounding
    each independently yields sets totalling 100.1%, which on a labelled pie reads as an
    arithmetic error — and a report caught being wrong about something trivial is not trusted
    about anything else.
  - **Deactivated people have no `utilisation` row and no `byApprover` row**, and the counts
    `hiddenInactivePeople` / `approvalLatency.hiddenInactiveApprovers` say how many were left out
    so the screen can print a footnote instead of looking short. Every workspace-level figure
    beside them — `totals.hours`, `totals.people`, the median/p90/breach-rate — still counts their
    work: an approval that was slow was slow, and hours that were worked were worked. See
    **Deactivated people in the UI** below.

- `GET /reports/export.xlsx?groupBy=` *(`reports:view`)* — a real workbook: a **Summary** sheet
  carrying the grouped breakdown and an **Entries** sheet with every row, typed. CSV has no types,
  so every date and number arrives as text and gets re-typed by hand before anyone can pivot — or
  does not, and sorts `10.5` before `9.0`. Dates, hours, rates and amounts are real cells with
  number formats, the header row is frozen, and an autofilter is applied.

- `GET /reports/export.csv` *(`reports:view`)* — 22 columns including billing (`Billable`, `Rate`,
  `Amount`), review (`Reviewed by`, `Reviewed at`), SLA (`Approval deadline`, `SLA breached at`)
  and the ticket key. Emitted with a UTF-8 BOM so Excel does not mangle accented names.

- `GET /reports/timesheets/:id/export.csv` *(`reports:view`)* — **one entry**, with the same 22
  columns and the same UTF-8 BOM as the bulk export above, filenamed
  `timesheet-entry-<YYYY-MM-DD>-<id-prefix>.csv`. Sets `X-Report-Rows-Included: 1`; there is
  nothing here to truncate.

  A route rather than an `id=` filter on the shared filter set, because every filter that set
  accepts describes a **set** ("this project, this month") and a single-row escape hatch would
  blur what an export's scope line means. This is a different question — "give me the record
  behind this decision" — asked from the approvals queue, where an approver wants the row they are
  about to sign off on as a file they can attach to *why* they signed it. Gated on `reports:view`
  like the rest of the export family rather than `timesheets:approve`, since it returns somebody
  else's hours, rate and cost. Soft-deleted entries stay unreachable (**404**) for the same reason
  every other export excludes them: somebody retracted that work.

- `GET /reports/export.pdf` *(`reports:view`)* — the same set as a document, printing its own
  scope ("Scope: 2026-03-01 to 2026-03-31 · status APPROVED") so a filtered report cannot be
  mistaken for a complete one once printed or forwarded.

**Truncation is always stated, never silent.** Both exports return `X-Report-Rows-Included` and
`X-Report-Total-Matching`, plus `X-Report-Truncated: true` when they differ; the PDF additionally
prints the caveat in red in the header and repeats it in the footer, because a long report is often
read from the last page backwards.

This matters because of what it replaced. The PDF capped at 500 rows and then printed
`Entries: 500  Total hours: X` computed from those 500, with nothing anywhere saying it had been
cut — a document stating a confidently wrong number, in a file somebody might hand to a client or
an auditor. Same class of failure as colouring an unmonitored day green on a status page: not
missing information, but asserted-wrong information.

## Users — management listing and bulk actions

- `GET /users` — the flat array every assignee/manager/approver **picker** reads. Ordered by name,
  capped at 2000. It is not paginated on purpose: a picker wants everyone it could offer, and the
  old 50-row cap meant that in any org past fifty people those dropdowns silently omitted most of
  them.
- `GET /users/paged?search=&roleId=&designation=&status=&online=&sort=&dir=&page=&pageSize=` — the
  management table. `search` spans name, email, job title **and role name**; because `Role.name` is
  an enum there is no `contains` to reach for, so the server matches the known values and turns
  them into an `in`. Returns `{ items, total, page, pageSize, filteredOnPage, onlineFilterApplied,
  designations }`.

  `online` is applied **in memory, after the database filters**, because presence lives in
  `Session` under a 15-minute `lastSeenAt` rule rather than on `User`. Making it a WHERE clause
  would mean a join that slows every other filter for the one used least. `total` therefore counts
  the database filters and `filteredOnPage` counts what survived — both are returned rather than
  reporting one and implying it covers the other.

- `POST /users/bulk-action` `{ action, userIds? | filter?, password? }` — `DEACTIVATE`, `ACTIVATE`,
  `RESET_PASSWORD`, `RESEND_WELCOME`, `FORCE_LOGOUT`, `DELETE`.

  **Two ways to choose the targets, and the second is the point.** An explicit list of ids, or the
  current `filter` — "apply to everything matching" cannot be done by posting ten thousand ids from
  a browser, and re-deriving the set server-side from the same query the table used is the only way
  the operator's selection and the server's cannot disagree.

  **Refusals are per user.** Acting on a `SUPER_ADMIN` without being one, or on your own account,
  skips that row with a reason rather than aborting the batch. A bulk action that stops at the
  first protected user leaves a half-applied change and no indication of which half ran. Returns
  `{ applied, requested, skipped[] }`. `DEACTIVATE` and `DELETE` also revoke sessions — leaving
  them live means the person keeps working until their token expires.

## Notification settings

- `GET /settings/notifications` *(SUPER_ADMIN)* — the workspace notification singleton: all 44
  `email*` category booleans (the authoritative list is `notificationPreferenceKeys` in
  `packages/shared`, not this sentence), the reminder schedule (`dailyReminderHour`,
  `escalationReminderHour`, `remindOnWeekdaysOnly`), `bccSuperAdminOnAllEmails`, `emailRoleMutes`,
  the practice-update distribution list (`practiceUpdateRecipients`, `practiceUpdateWeekly`),
  and read-only runtime meta (`serverTimezone`, `serverUtcOffset`, `serverNow`) so an hour picker
  can say which clock it is actually setting.
- `PATCH /settings/notifications` *(SUPER_ADMIN)* — every field optional; the body is strict, so an
  unknown key is **422** rather than a silently ignored setting.

### The `emailRoleMutes` map

A map of notification category → the roles that must **not** receive that category's email:

```json
{ "emailRoleMutes": { "emailDailyReminder": ["MANAGER", "SUPER_ADMIN"], "emailEscalation": ["EMPLOYEE"] } }
```

Keys are constrained to `notificationPreferenceKeys` and values to `roles` (`SUPER_ADMIN`,
`ADMIN`, `MANAGER`, `TEAM_LEAD`, `EMPLOYEE`), both from `@timesheet/shared`; an unrecognised key
or role is **422**. The underlying column is free-form JSON, so this schema is its **only**
integrity check — a typo would otherwise persist a mute that no UI could ever find and clear
again.

- **It stores the mutes, not the ticks.** A category whose list arrives empty is dropped
  server-side, so "absent" means "everyone receives" and the stored JSON stays proportional to
  what was actually suppressed rather than to the whole grid the UI draws.
- **The PATCH replaces the whole map; it does not merge per key.** The matrix UI always sends the
  complete map, and under a merge, un-ticking the last muted role for a category would be
  impossible to express.
- **It gates the EMAIL leg only.** The in-app bell notification is written first and always fires,
  so muting `MANAGER` on an escalation stops the inbox copy without hiding the escalation itself.
- It also applies to `bccSuperAdminOnAllEmails`: a SUPER_ADMIN who muted a category does not get
  the blanket audit BCC of it either, or the hidden copy would re-deliver exactly what they just
  muted.

Omitting `emailRoleMutes` from a PATCH leaves the stored map untouched. See
[DATABASE.md](DATABASE.md#per-role-email-mutes-globalnotificationsettingsemailrolemutes) for the
column and why NULL is the correct default forever.

## Roles & access

Which modules each role can use. One catalogue for the whole product, `ACCESS_CATALOGUE` in
`packages/shared/src/access-catalogue.ts`: areas, modules (`leave`) and sub-modules (`leave.wfh`), each with its API rules, pages,
permission keys, emails, what it needs and what works less well without it. The rules are pure functions in `access-rules.ts`.

What a person can use = the plan AND the workspace switch AND this AND their permission keys AND the usual own-records checks. The
stored map (`GlobalNotificationSettings.roleModuleDenies`, NULL = nothing off) only takes away:

```json
{ "leave.wfh": ["EMPLOYEE"], "hiring": ["HR"] }
```

All three routes are for a SUPER_ADMIN by the role they work in now.

- `GET /settings/role-access` — `RoleAccessView`: `version`, `denies`, `unreadable`, `states[role][key]` = `{ state, reason, because }`
  (`on`, `off`, `partly`, `not_in_plan`, `module_off`, `not_available`, `always_on`), `plan`, `switches`, and `people[role]` =
  `{ active, held }`. An `on` cell with a `reason` is open only to people who are named for it (equipment keepers, those who pay claims,
  case handlers, hiring managers); the `menu` of the preview leaves it out.
- `POST /settings/role-access/preview` `{ denies, role? }` — saves nothing. For every role that changes, plus `role`: `stops` (with
  `because` when it goes along with something else), `starts`, `mustAlsoSwitchOn`, `loses`, `openApprovals` (how many decisions wait
  for people who would lose the module), `newRequests` (`{ key, title, goesTo: "OTHERS" | "NOBODY", who }`: where requests made after
  the save go), `notCounted` (`{ key, title, what }`: work that may wait too but is not counted), `people`, and the `menu` and `states`
  that role would then have. `ownUndecided` (`{ key, title, people: [{ id, name }] }`) names who would have nobody left to decide their
  own hours, leave or attendance requests.
- `PUT /settings/role-access` `{ denies, version }` — replaces the whole map and answers the new view. Leave a role out to put it back
  to standard. **409** `ROLE_ACCESS_CHANGED` when somebody saved since `version` was read. **400** `ROLE_ACCESS_INVALID` (with
  `details.problems`) for an unknown module or role, for SUPER_ADMIN, and for a module that is always on. Audited as
  `settings.role_access_changed` with what went on and off per role. The other super admins get a notice and the email
  `account.role_access_changed`.

**The guard** is in `requireAuth` (`services/module-access.service.ts`), after the password and two-factor gates. It answers:

| Code | Status | When |
| --- | --- | --- |
| `MODULE_OFF_FOR_ROLE` | 403 | The active role has lost the module of this route. |
| `CLOSED_FOR_EXTERNAL` | 403 | An EXTERNAL account with the EMPLOYEE role asks for something that is for the company's own people. |
| `MODULE_NOT_IN_PLAN` | 403 | The plan leaves the module out (`PlanTierLimit.subModuleDenies`, `Organization.subModuleOverrides`). Super admins too. |
| `ACCESS_CHECK_UNAVAILABLE` | 503 | The choices could not be read and there is no earlier copy. Super admins pass. |

A route used by several modules closes only when all of those the role can have are off. Until then it works without the permissions of
those that are off, and a route with two sides (the person and HR, the reviewer and the employee, the case desk and who asked) refuses
the side whose module is off with the same codes: the services read `deniedModules` for that. Without `timesheets.approvals`,
`GET /team/reports` lists the people with `stats: null`, and `GET /team/escalations` and `/team/sla-summary` are closed.
`GET /reports/daily-status` (one's own day) goes with `timesheets.log`. Without `face`, an admin keeps only their own face picture and data. Open
routes are matched exactly: nothing below them is open.
Search, the daily brief, dashboards, the approval lists and the cards on My work and My team stay open and leave out what is lost. The
same rules hold for MCP, Ask AI, agent runs, calendar feeds, scheduled reports and the weekly digest. A notice or email is held back
only when the person has lost its module in **every** role they hold. Public API keys, webhooks and guest approval links have no role
and are not affected.

**New requests** never go to an approver who lost the module in every role they hold. Leave, comp-off, work from home, overtime and
corrections go to the pool that decides for people without a manager, timesheets to another approver, changes to super admins, and an
approval chain passes the person over. Requests that are already open stay where they are, except a waiting
step of an HR approval chain, which moves to the fallback person as when somebody leaves. Taking the module from the others never lets
a person decide their own hours or requests: these wait. Naming such a person for a ticket sign-off
answers **422** `APPROVER_WITHOUT_MODULE`.

**Workflows and agents** follow the person, not the AI teammate: a teammate's own account ignores role choices (never the plan). A run
needs `ai.agents` and `ai.workflows` (and `planning.suggestions` to spread work again) for whom it acts as and for whoever built the
workflow, when it is queued and again when it starts. Otherwise a workflow run ends as `STOPPED` and an agent run as `FAILED`, with a
reason that starts with "Skipped:". The author of a workflow counts by any role they hold, whoever starts a run themselves by the role
they work in. A step that changes a ticket needs the author to have `tickets.items`, one that changes a change `changes.requests`;
without it the workflow stops at that step.

A choice is in force at once on the server that saved it and within five seconds on every other. When it can't be read, the last good
copy stays in force. A new signed-in route must be added to the catalogue, or listed there as open with its reason.
`tests/unit/role-access-routes.test.ts` fails otherwise. It also pins the open routes, the routes without a sign-in and the shared
routes that one switch alone does not close (`tests/helpers/access-pinned-routes.ts`).

## Outbound email: pacing and the send queue

Every outbound email goes through `services/mail.service.ts#sendMail`. Two mechanisms keep it from
tripping the provider's rate limit, and they solve different halves of the problem.

**1. The transport is pooled and rate-limited.** It was not: each send built its own SMTP
connection and fired immediately, and `dispatchNotification` deliberately detaches the send (a real
SMTP round trip costs 1–3s *per recipient*, and awaiting them made a face-verify notify four
reviewers in 8.7s instead of 200ms). So a bulk approval of twenty timesheets, or the daily reminder
sweep across a fifty-person workspace, opened that many **simultaneous** connections in one tick.
Office 365 permits three. The rate limits were self-inflicted from there.

The pool is configured per workspace on **Workspace Settings → Mail server**, stored on
`GlobalMailSettings`, and clamped server-side regardless of what is stored:

| Setting | Default | Bounds | Maps to |
|---|---|---|---|
| `maxConnections` | 3 | 1–20 | nodemailer `maxConnections` |
| `maxMessagesPerWindow` | 25 | 1–5000 | nodemailer `rateLimit` |
| `rateWindowMs` | 60000 | 1s–1h | nodemailer `rateDelta` |

The defaults are the conservative intersection of the common providers (Office 365: 30 messages per
minute and 3 concurrent connections; Gmail SMTP: ~20 concurrent; SES: a per-account send rate), with
headroom for the audit BCC. Anything over the limit **waits its turn inside the pool** rather than
being rejected.

**2. What the provider still refuses is retried.** `EmailLog` has carried a `QUEUED` status since
the first migration and nothing ever re-drove a row out of it — `sendMail` wrote QUEUED, hit the
server in the same breath, and wrote SENT or FAILED. A `451 too many messages, slow down` therefore
lost that email permanently, and the only evidence was a FAILED row nobody reads.

`EmailLog` is now the queue itself: `attempts`, `nextAttemptAt`, `lastAttemptAt` and `payload` (the
rendered body, kept **only** while the row is still deliverable and cleared the moment it is sent or
given up on, so this stays an audit log rather than a copy of every email ever sent).
`workers/mail-queue.worker.ts` drains `status = QUEUED AND nextAttemptAt <= now()` every minute,
oldest first, serially — concurrency here would hand the whole batch to the pool at once and defeat
the pacing.

- **Retryable vs permanent** is decided by `classifyFailure`. A 4xx SMTP reply is transient by
  RFC 5321 — which is exactly what a rate limit is. A 5xx is permanent, *unless* its text says
  otherwise (several providers answer `550` for "sending quota exceeded"). Socket-level errors
  (`ETIMEDOUT`, `ECONNRESET`, `EAI_AGAIN`, …) are transient: a dropped connection says nothing
  about whether the message was acceptable. Anything unrecognised defaults to **retryable** — the
  attempt cap bounds the cost of being wrong at four extra tries, while the opposite default
  silently drops mail.
- **Backoff** is 1m / 5m / 15m / 30m with up to 20% jitter, so a burst rejected together does not
  come back in lockstep and get rejected together again.
- **`MAX_SEND_ATTEMPTS = 5`**, after which the row goes `FAILED` and stays there. That is the
  dead-letter, and it is what `/email-templates/analytics/failures` below reports on.
- A row written but never attempted (the process died mid-send) is picked up as an **orphan** after
  five minutes. That is why the log row is written *before* the send rather than after.

> **A credential-bearing body is never persisted, and therefore never retried.** `payload` exists
> so a deferred send has something to send — harmless for a rendered notification, and not harmless
> for a password-reset email, whose body carries the **live token**. `PasswordResetToken.tokenHash`
> is bcrypt precisely so that database access cannot yield a usable token; storing the rendered
> body would hand it straight back. `SendArgs.sensitive` suppresses the stored copy and makes any
> failure terminal (there is nothing to retry *with*, and a token that expires in thirty minutes is
> worthless by the time a retry would run — asking for another link is one click). Set explicitly
> on the reset flow, and backstopped by `looksSensitive()`, which re-checks the **rendered HTML**
> for token- and password-shaped content regardless of the flag — an admin can edit any template
> from the Email templates screen, so the template key is not a reliable statement about what the
> body contains.

`sendMail` still attempts the first delivery **inline**, so the common case keeps its latency and
the "Send test email" button still reports what actually happened. What changed is the failure path.
`SendResult.status` gained `QUEUED` for exactly that reason: a caller that reports "could not send"
for a message the queue is about to deliver is lying to the user.

## Email delivery analytics

The whole `/email-templates` router is `requireAuth` + `requireSuperAdmin`, these two included.

- `GET /email-templates/analytics` — aggregate read models over `EmailLog` for the Email templates
  screen. No parameters; the windows are fixed. Returns `generatedAt`, workspace `totals`
  (`total`, `sent`, `failed`, `queued`, `test`, `unmapped`), `today` and `yesterday`
  (`sent`/`failed`/`queued`/`total`), `perTemplate[]`, `unmapped[]`, and zero-filled `daily` (30
  days), `weekly` (12 Monday-start weeks) and `monthly` (12 months) series of
  `{ bucket, sent, failed, queued, total }`.

  **`EmailLog.template` is not a template key**, which is why the per-template rows are a
  reconciliation rather than a join: `dispatchNotification` writes the notification *category*
  into that column while `dispatchTransactional` writes the template key. Each `perTemplate` row
  therefore carries `sources[]` (the log values feeding it) plus `shared`/`sharedWith` — one
  category can feed two cards (`reminder.escalation` renders both the employee and the manager
  template), and a shared total must not be summed across rows. Anything reconciling to no card at
  all is reported in `unmapped[]` rather than dropped, so the per-template numbers can never
  quietly add up to less than the workspace total with nothing on screen saying where the rest
  went; `totals` is computed independently of the reconciliation for the same reason. Editor test
  sends (`<key>.test`) are counted into `test` so they can be told apart from real traffic.

- `GET /email-templates/analytics/templates?from=&to=` *(`YYYY-MM-DD`, both optional and inclusive,
  on the platform calendar)* — the same `perTemplate[]` / `unmapped[]` / `totals` reconciliation as
  above, restricted to a date range; echoes the resolved `from`/`to` (null = unbounded). `today` and
  `yesterday` on each row stay the real today and yesterday whatever the range — they are the trend
  column, not part of the window — and a template whose only traffic is today still gets its trend
  when the range ends earlier. 400 for a date that is not a real calendar day or `from` after `to`.
  Backs the date-range picker on the Analytics tab's per-template table.

- `GET /email-templates/analytics/hourly?date=` *(`YYYY-MM-DD`, required)* — one platform-calendar
  day hour by hour: `date`, `totals`, 24 zero-filled `hours[]` (`{ hour, sent, failed, queued,
  total }`) and `templates[]`, busiest first, each with `total`/`sent`/`failed`/`queued`/`test` plus
  24-entry `hours[]` and `failedHours[]`. Hours use the same platform-offset conversion as the daily
  series, so they add up to the daily bar that was clicked. Shared categories are attributed to both
  cards and flagged `shared` exactly as in `perTemplate`; a log value that maps to no card is listed
  under its raw value with `mapped: false`. The drill-in behind a bar on the daily chart.

- `GET /email-templates/analytics/failures?days=` *(1–365, default 30)* — `FAILED` rows grouped by
  **reason**. Returns `windowDays`, `since`, `totalFailures`, `sampledFailures` and `reasons[]`:
  `id`, the normalised `reason`, one verbatim `sample`, `count`, `firstSeen`/`lastSeen`,
  `templates[]` (`{ template, count }`), up to 50 `recipients[]` (`to`, `count`, `lastAt`,
  `lastMessage`) with `recipientsTruncated` when that cap bit, and `domains[]`
  (`{ domain, count }`, top 10 across the *whole* group, not just the recipient sample) — what
  lets the UI say "this is a gmail.com problem" without listing addresses.

  The grouping is the feature. Queue ids, message ids, IPs, UUIDs, timestamps and the rejected
  address all change on every attempt, so without normalising them away "550 mailbox unavailable"
  for 400 recipients reads as 400 distinct one-off failures and the actual pattern is invisible.
  Numeric SMTP codes (`550`, `5.7.1`) are left intact — those are the signal, not the noise.
  Compound session tokens are collapsed *including* their ordinal suffix (Gmail's
  `a1b2…-f6g7….2` vs `.6` used to split one throttling pattern into six "different" reasons).
  Normalisation happens in JS (SQL cannot strip a volatile id out of an SMTP string), so at most
  5,000 rows are inspected per request; `totalFailures` is counted separately from
  `sampledFailures` precisely so the UI can say when it is looking at a sample rather than at
  everything.

- `POST /email-templates/analytics/failures/analyze` — body `{ reasonId, days? }`. AI diagnosis of
  ONE failure group: returns `{ diagnosis, likelyCause, transient, actions[] }`. Gated on
  `GlobalAISettings.emailFailureTriageEnabled` (off by default, like every AI toggle) plus the
  usual master switch and monthly budget. The client sends only the group's opaque `id` — the
  reason text, counts and SMTP sample are **re-derived server-side** from `EmailLog`, so the
  model's input is always what the server measured, never a string a browser composed; it is given
  recipient *domains* only, never addresses, and the external-authored SMTP text is fenced as data
  in the prompt. 404s when the group no longer exists in the window (refresh and retry).

- `GET /email-templates/analytics/domains?from=&to=` *(ISO dates, both optional; defaults to the
  last 30 days)* — delivery split by **recipient domain**. Returns the resolved `from`/`to`,
  `totals`, up to 20 `domains[]` rows (`domain`, `total`, `sent`, `failed`, `queued`,
  `successRate`, `topFailures[]` — that domain's top 3 normalised failure reasons —, and
  `oldestQueuedAt`, the oldest still-in-flight send: in-flight mail normally settles within one
  worker tick, so an old timestamp means *stuck*, not busy), `truncated` plus an aggregate
  "(N other domains)" row when more domains existed, and a zero-filled `daily` series for the
  range. `successRate` is `sent / (sent + failed)` — in-flight mail is excluded because it has
  not been judged yet, and counting it either way would swing the rate on every worker tick.

## AI text refine

Both routes need the normal JWT session. They sit on the `/ai` router, which mounts
`requireAuth` for everything and `middleware/ai-rate-limit.ts` (20/min, keyed on the **user**, not
the IP) for everything that can reach a model.

- `GET /ai/text/refine/availability` — "can I offer the Refine button, and if not, what do I tell
  the user?" Returns `{ available, reason: "ok"|"disabled"|"budget"|"unavailable", message }`.

  **Registered above the AI rate limiter, deliberately.** It makes no model call and costs nothing,
  and every form carrying the affordance asks on mount — counting it against the 20/min AI budget
  would mean opening the timesheet form twenty times locks a user out of the actual refinements.
  It answers from the same `preflight` the refine call itself runs, so the button is disabled with
  the real reason rather than failing when clicked.

- `POST /ai/text/refine` — `{ text, field }`, where `field` is one of `ticket_title`,
  `ticket_description`, `ticket_comment`, `timesheet_description`, `timesheet_notes`,
  `practice_summary`, `practice_risk`, `practice_priority`, `practice_decision`
  (`text`: 1–20 000 chars). Returns:

  ```json
  { "refined": "…", "refinedHtml": "…or null", "format": "plain" | "html", "original": "…" }
  ```

  `original` is the caller's own text **as the model saw it** (rich text flattened to plain), so
  the compare view in the UI is like for like. `refinedHtml` is populated only for rich-text
  fields, already through the server's `sanitizeRichText` allow-list.

  **Permission depends on the field, not on the route.** The rest of this router is ticket work and
  can hang one `requirePermission(tickets:write)` off each route; refine also covers timesheet
  fields, and an EMPLOYEE filling in a timesheet has no reason to hold `tickets:write`. So the
  three `ticket_*` fields require `tickets:write`, the two `timesheet_*` fields require
  `timesheets:write`, and the four `practice_*` fields require `users:manage` — the practice update
  is a super-admin surface end to end, and `users:manage` is the permission nobody below admin tier
  holds. "Can you edit this text at all" and "can you have the AI tidy it" give the same answer.
  Validation runs first, so `field` is a known value before the permission is looked up; a mismatch
  is `403`.

  **The allow-list has ONE source.** The validation enum is derived from `REFINE_FIELD_KEYS`
  (`Object.keys(REFINE_FIELDS)`) rather than re-typed. It used to be hand-maintained in three
  places — the record that dispatches on it, the enum, and the client's copy — and adding the four
  `practice_*` fields updated two of them, so every request for a new field was refused `422` by
  the third with a message that named nothing. If you add a field, add it to `REFINE_FIELDS` and to
  the client union in `apps/web/src/services/api.ts`; the enum follows on its own.

  Gated by the AI master switch **and** the `writingAssistantEnabled` toggle, and charged against
  the same monthly budget as every other capability (logged to `AIUsageLog`/`AIInteraction` under
  its own `text_refine` feature). `422` when the field is empty or unrefinable, `402` when the
  budget is spent, `403` when AI or the writing assistant is off, `502` if the model returns
  nothing — returning the original unchanged would look like the model had considered it and
  chosen to leave it alone.

- `POST /ai/text/improve` — `{ text, context }` — the older whole-field rewrite, still mounted and
  still gated on `tickets:write`. No longer surfaced in the UI: it replaced what the author had
  typed, with no preview and no way back.

## Weekly AI/ML Practice Update

### What the update counts, and what it refuses to claim

The report has two halves and they fail independently, which is the whole design: **figures are
counted, prose is drafted**. `practice-update.service.ts` produces the spine — tickets, hours,
initiatives, releases — and `practice-analytics.service.ts` produces the derived layer that a
director actually reads. `ai.service.ts#generatePracticeUpdate` writes the narrative around them and
is allowed to fail; the update goes out either way.

**Key Metrics arrives in themed blocks**, not one flat table, because it now carries more than
thirty figures and a thirty-row list is skimmed rather than read:

| Block | What it answers | Always present? |
|---|---|---|
| Delivery & flow | Are we keeping up? Closure rate, on-time %, median cycle time, backlog, reopens, unassigned, what falls due next week | Yes |
| Severity | Critical and high, open and closed — and critical *and* overdue, the one figure that should always be zero | Yes |
| Quality & testing | Suite runs and individual assertions, **rated separately**, plus quality gates | Only with CI connected |
| Security | New and verified-fixed, awaiting verification, and the **age** of what is still open | Yes |
| Change & release | Outcomes, success rate, emergency changes, what is scheduled next week | Only with change management on |
| People & capacity | Hours, utilisation against real capacity, billable share, training hours, who holds work but logged nothing | Yes |
| Goals | Active, achieved, past their end date | Only where goals exist |
| AI practice | The team's own AI teammate runs, interactions and spend | Only where AI has run |

**Three decisions in here are worth knowing before reading a figure:**

1. **A rate with a zero denominator is `null`, and renders as `—`, never as `0%`.** "Nothing had a
   due date" and "nothing was delivered on time" are opposite sentences that would otherwise print
   identically. Every `*Pct` field is nullable, and the email prints the denominator beside the dash
   so the reader knows which it is.
2. **The suite pass rate and the test pass rate are both reported.** On real data they disagree
   hard — 2 of 7 suites green while 62 of 64 assertions are. Both are true and they answer different
   questions ("can we ship?" versus "how broken is it?"), and printing one alone makes a reader
   conclude the other is a bug.
3. **The backlog is reconstructed as at the period end**, from `createdAt`/`resolvedAt`, not read as
   "currently open". A point-in-time count returns the same number for this period and the one
   before, so the email would print "unchanged" every week — a confident claim about a trend nobody
   measured. `unassignedOpen` is the opposite case: a ticket carries only its *current* assignee, so
   there is no history to compare against, and it is deliberately rendered without a delta.

**Rates move in percentage points.** 40% to 50% is reported as `+10 pts`, not `+25%`.

**An unconfigured subsystem costs a row, never the report.** Every query against an optional table
(CI, scanner, change management, goals, agents) is individually caught; a workspace with none of them
gets a shorter update rather than a 500.

**Backwards compatibility.** `PracticeUpdateRecord.data` is a JSON column replayed through a cast
that checks nothing at runtime, so `analytics`, `previousAnalytics` and the per-initiative
`criticalOpen`/`highOpen`/`nextDueDate` are **optional** in the type. A draft or history row written
before this release renders with those rows unmeasured instead of throwing — guarded by
`apps/api/tests/unit/practice-update.test.ts`.


The consolidated leadership digest — one weekly view of Products, POCs/Innovation, Bugs/Stability,
Security and Training, plus metrics, risks, next week's priorities and the decisions leadership is
being asked to make. Rendered by `services/practice-update-mail.service.ts` from figures counted by
`services/practice-update.service.ts`, with an optional AI-written narrative around them.

**Every route on this router is `requireAuth, requireSuperAdmin`.** The update aggregates every
project, everyone's hours and every open security finding into one document and then mails it to an
arbitrary address list — both halves of that are privileged, and "only a super admin decides who
this goes to" is cheapest to keep true if nobody else can reach any of it.

- `GET /practice-update/settings` — the distribution list and both gates:

  ```json
  {
    "recipients": ["ceo@example.com"],
    "configured": true,
    "weekly": false,
    "emailEnabled": true,
    "aiNarrativeEnabled": true,
    "maxRecipients": 50
  }
  ```

  The two gates are reported **separately and named** because "nothing happened when I pressed
  send" has two different causes and the page has to be able to say which. `emailEnabled` is
  `GlobalNotificationSettings.emailPracticeUpdate` (the same category switch every other digest
  has); `aiNarrativeEnabled` is `GlobalAISettings.practiceUpdateEnabled` and gates only the prose.
  `configured` distinguishes "nobody has been chosen yet" (`null` column) from "an empty list was
  saved deliberately" — the send refuses on both, only the UI tells them apart.

- `PUT /practice-update/settings` — `{ recipients: string[], weekly?: boolean }`. Addresses are
  lower-cased and de-duplicated, capped at 50 (a distribution list, not a mailshot), and validated
  one at a time so a bad address **names itself** rather than failing the save with a field path.
  Plain email addresses rather than user ids, on purpose: the people who most need this update — a
  CEO, a practice head — often have no account in the workspace it is about, the same call
  `ReportSubscription.recipients` already made. Audited as `practice_update.recipients_updated`.

- `POST /practice-update/draft` — `{ from?, to? }` as `YYYY-MM-DD`; with neither, the last complete
  Monday-to-Sunday week. Returns the counted `data`, the drafted `narrative`, an `aiFailed` reason,
  and a rendered `preview`:

  ```json
  {
    "data": { "period": {…}, "metrics": {…}, "previousMetrics": {…}, "initiatives": […], "releases": [], "isEmpty": false },
    "narrative": { "executiveSummary": "…", "risks": […], "nextWeekPriorities": […], "decisionsRequired": […], "nextSteps": [{ "id": "…", "text": "…" }] },
    "aiFailed": null,
    "preview": { "subject": "…", "headline": "…", "sectionsHtml": "…" }
  }
  ```

  **The narrative is best-effort and the figures are not.** `aiFailed` distinguishes three
  outcomes a caller would otherwise see as one silent `null`: the capability is switched off, the
  model was unreachable, or it answered in a shape the update could not use. Every section still
  renders from the facts it would have been written from, so a draft is always complete.

  `initiatives` are the workspace's active projects, each with `category` (`PRODUCT` | `POC` |
  `BUGS` | `SECURITY` | `TRAINING`), `owner`, `status` (`GREEN` | `AMBER` | `RED`), the period's
  counts and one-line `progress`/`risks` strings. Category and owner are **inferred** — from the
  project's name then from what its people logged against it, and from who logged the most hours
  falling back to the largest open-ticket holder. The status is **arithmetic**: `RED` on any SLA
  breach or when more than a third of open work is already late, `AMBER` on anything overdue,
  `GREEN` otherwise. A model never chooses it, because a red a model chose is not reproducible in
  the meeting where somebody asks why.

- `POST /practice-update/send` — `{ from?, to?, narrative? }`. Mails the **reviewed** update to the
  configured list as one send with everyone on it (a circulated update whose recipients are meant
  to see that they share it).

  **The figures are rebuilt server-side from the period rather than trusted from the request.** The
  client may edit the prose and only the prose; a caller who could post arbitrary numbers into a
  document that looks like it came from this workspace's records could make it say anything. The
  reviewed `narrative` IS taken from the body — regenerating it here would silently discard the
  edits and send a document nobody had read.

  `422` when the distribution list is empty or when `emailPracticeUpdate` is off, each with a
  message naming the exact setting to change. `502` when SMTP rejects it outright. Otherwise
  `{ status, recipients, subject, emailLogId }`, where `status` is the usual `SENT`/`QUEUED`.
  Audited as `practice_update.sent`.

**Cadence.** `workers/practice-update.worker.ts` sends the same update at 07:30 on Mondays when
`practiceUpdateWeekly` is on — off by default, because the button is the primary path and an
unreviewed digest reaching a CEO every week is not something to switch on for somebody. Three gates
must all be open (the cadence flag, the email category, a non-empty list) and the run is idempotent
by re-reading its own `EmailLog` rows rather than keeping state, so a restart cannot mail leadership
twice. A period in which nothing at all was recorded is skipped: an update full of zeroes trains
people to stop opening it.

**Email registration.** The template key is `digest.practice_update`, so it appears in
Email templates ([`/email-templates`](#email-delivery-analytics)) with preview, test send and revert, and in Email analytics with
per-template delivery figures — no special-casing. **No new environment variables.**

## AI usage

- `GET /settings/ai/usage-summary` — this month's spend, calls and tokens, by feature and by model.
- `GET /settings/ai/usage-trend?weeks=` — weekly spend.
- `GET /settings/ai/feature-usage?days=` *(max 90)* — per-feature consumption, cumulative **and**
  day by day. Returns `features[]` (input/output/total tokens, calls, average per call, share,
  models) and `daily[]`, one entry per day with a numeric key per feature.

  **Tokens lead, cost follows.** `costUsdEstimate` is computed from a price table at call time: it
  shifts when a provider changes prices and is wrong for anyone on BYOK with negotiated rates,
  which makes it a poor basis for comparing months. Tokens are what was consumed.

  The daily series is **pivoted and zero-filled server-side**. Pivoting in the browser means every
  consumer reimplements it, and the zero-filling is what gets forgotten — a feature with no calls
  on Tuesday must be `0` and not absent, or a stacked chart silently changes what each colour means
  from one day to the next. Days with no activity at all are included for the same reason.

## Service status page

- `GET /maintenance/status-page?days=` *(SUPER_ADMIN, max 365)* — per-feature current status, a
  day-by-day history, uptime percentages and the incident log.

  Distinct from `GET /maintenance/health`, which reports the **box** (CPU, memory, disk, event-loop
  lag) as measured right now. This reports the **features** over time, which is the question people
  actually arrive with: a server at 12% CPU with both databases answering is perfectly healthy
  right up until nobody can submit a timesheet.

  A day carries `status` (its **worst** sample, not its average — averaging is how a two-hour
  outage becomes a 96%-green day), `samples`, `downSamples`, `degradedSamples` and `uptimePct`. A
  day with no samples has `status: null`; reporting absence of monitoring as success is the one
  lie a status page must never tell, so `overall` is also null until something has been measured.

- `POST /maintenance/status-page/run` *(SUPER_ADMIN)* — probe everything now instead of waiting for
  the five-minute worker. Exists because the first thing anyone does with a status page is check
  whether it is telling the truth, and it makes the page usable immediately after an install rather
  than showing an empty strip until the first cron tick.

  Probes exercise each feature's real dependency — a bounded query, the mail transport's own
  verification state, the AI provider's configuration. Deliberately not HTTP self-calls (which
  prove only that the process can reach itself, and need a credential to clear auth) and never
  writes (a monitor that creates rows every five minutes to prove writes work has become a source
  of the load it measures). Three states, because "slow but answering" and "not answering" need
  different reactions, with a per-probe threshold — a ticket list must feel instant, a report is
  allowed to take a moment.

## API performance telemetry

The third question this router answers, after "is the box healthy" (`GET /maintenance/health`) and
"do the features work" (`GET /maintenance/status-page`): **why was it slow, when, and on which
server**. Both routes are SUPER_ADMIN. Neither is audited, same reasoning as `/health` — a polled
read-only dashboard would drown the audit log.

- `GET /maintenance/api-performance?hours=` *(default 24, clamped to 1–8760)* — returns `window`
  (`hours`, `since`, `bucketSeconds`), `collection`, `totals`, `series[]`, `endpoints[]`,
  `hosts[]` and `statusMix[]`.

  - `totals` — `total`, `clientErrors`, `serverErrors`, `errorRate`, `avgMs`, `p50Ms`, `p95Ms`,
    `p99Ms`, `maxMs`, `avgDbMs`, `distinctUsers`, `distinctHosts`.
  - `series[]` — per bucket: `bucketStart`, `total`, `clientErrors`, `serverErrors`, `avgMs`,
    `p50Ms`, `p95Ms`, `p99Ms`, `avgDbMs`. Bucket width is derived from the window (60s up to 6h)
    so the chart always carries roughly 50–150 points; a fixed width gives either a 10,000-point
    line for a 90-day window or six points for an hour.
  - `endpoints[]` — top 25 by p95: `apiName` (`GET /api/tickets/:id`), `method`, `apiPath`,
    `total`, `clientErrors`, `serverErrors`, `errorRate`, `avgMs`, `p50Ms`/`p95Ms`/`p99Ms`,
    `maxMs`, `avgDbMs` and `totalMs`. `totalMs` is the honest ranking of *work*: a 40ms endpoint
    called 100,000 times costs the server more than a four-second one called twice, and a table
    sorted by p95 alone would never show it.
  - `hosts[]` — up to 50 `hostname`/`podName`/`cluster` groups with `osType`, `total`,
    `serverErrors`, `avgMs`, `p95Ms`, `avgCpuPercent`/`avgMemPercent`/`avgDiskPercent` and
    `lastSeenAt`, so "one pod is the slow one" stays visible instead of averaging into the fleet.
  - `statusMix[]` — `{ statusClass: "2xx", total }`. Grouped into classes rather than exact codes
    because the decision an admin makes is the same for a 401 and a 403 ("clients are being
    refused") and different for a 502.
  - `collection` — `enabled`, `sampleRate`, `flushMs`, `retentionDays`, `maxBuffer`,
    `bufferedNow`, `droppedSinceBoot`, `failedSinceBoot`, `writtenSinceBoot`, `host`. Present so
    the panel can *explain* an empty chart ("recording is off") rather than leave an admin
    guessing: collection is **off by default** (`API_TELEMETRY_ENABLED`), because the middleware
    that feeds it sits in the hot path of every request. On a busy deployment turn the sample rate
    down rather than the feature off — percentiles from a 10% sample are still percentiles.

  **Percentiles, not averages.** An average latency is the one number that reliably hides the
  problem: a handful of eight-second responses vanish into a 120ms mean, and those responses are
  the entire reason somebody opened the page. p50 says what the typical user feels, p95/p99 say
  what the unlucky ones do, and the gap between them is the finding. Everything above is
  aggregated in SQL — nothing raw is shipped for charting.

- `GET /maintenance/api-performance/requests` — the drill-down, once the aggregates have pointed
  somewhere. Filters: `hours` (default 24, same clamp), `path` (substring match, truncated to 200
  chars), `method` (exact), `hostname` (exact), `minMs`, `statusClass` (1–5, so `4` means 4xx),
  `sort=slowest|recent` (default `slowest`) and `limit` (clamped 10–200, default 50). Unparseable
  values are dropped rather than rejected. Returns `{ since, rows[] }`, each row carrying the
  sample's own columns (`apiName`, `method`, `apiPath`, `statusCode`, `apiRequestAt`,
  `apiResponseAt`, `apiResponseTime`, `dbResponseTime`, `dbQueryCount`, host and machine fields)
  plus a resolved `user` — `null` for an unauthenticated request (a login, a public status poll),
  which is a real and meaningful answer rather than a lookup that failed, and a `"Deleted user"`
  placeholder where the id no longer resolves.

  Hard-capped on purpose: this is the "show me the actual slow calls" step, not a log export, and
  an uncapped version would be exactly the raw dump the aggregate endpoint exists to avoid. Names
  are joined in at read time rather than stored on the sample — see
  [DATABASE.md](DATABASE.md#api-request-telemetry-apirequestsample) for why the table itself holds
  no identity beyond a `userId`.

## Storage & log paths

Where uploaded files actually land, and whether rotating file logs are on. Both routes are
SUPER_ADMIN. Configuration lives in the environment, not the database — see
[DEPLOYMENT.md § Relocating file storage](DEPLOYMENT.md#relocating-file-storage) and
[§ Log files](DEPLOYMENT.md#log-files) for the variables themselves.

- `GET /settings/storage` *(SUPER_ADMIN)* — returns `storage` and `logging`.

  - `storage` — a probe of each resolved directory (`root`, `documents`, `avatars`, `face`),
    `documentFallbacks[]` (the previous roots a read still falls back to after a relocation, which
    is why moving storage never 404s an old attachment), and `configuredBy`: which variable set
    each path (`STORAGE_ROOT` or `UPLOAD_DIR` for the root, `STORAGE_DOCUMENTS_DIR`,
    `STORAGE_AVATARS_DIR`, `STORAGE_FACE_DIR`, or `null` where nothing did). "Configured" and
    "actually writable by this process" are reported separately, because they are different claims.
  - `logging` — `enabled`, `directory`, `rotateHours`, `retentionDays`, `compressOnRollover`,
    `currentFile`, `namingExample`, and `degraded`/`degradedReason` for the case where `LOG_DIR`
    was set but could not be written and the process fell back to console-only.

- `POST /settings/storage/validate-directory` *(SUPER_ADMIN)* — body `{ path }`, strict, 4096
  chars max. Returns `{ ok: true, path }` or `{ ok: false, message }`. It stats the candidate and
  then creates and deletes a uniquely-named probe file, because "the directory exists" and "this
  service account can write into it" are the two different failures worth telling apart before a
  restart. It never lists or returns directory contents. Audited as
  `settings.storage_path_validated`.

- `GET /settings/storage/usage` *(SUPER_ADMIN)* — this workspace's file storage against its plan
  limit (storage phase B): `{ usedBytes, limitBytes, breakdown: { attachments, hrDocuments,
  avatars, logo, buddyFiles }, sinceCountBytes, countedAt }`. With files in Buddy Chat, `buddyFiles`,
  `usedBytes` and `sinceCountBytes` are rounded up to whole megabytes. Read from the control-plane meter
  (`OrgStorageUsage`), never a disk walk per request; the very first read of a never-counted
  workspace counts it once, and a count older than six hours is refreshed in the background.
- `POST /settings/storage/usage/recount` *(SUPER_ADMIN)* — counts the workspace's files now (so
  deletions leave the total) and returns the same shape. A second call within a minute returns the
  last count instead of walking again. Only files a live row names are counted; deleting an
  attachment, ticket or timesheet entry also triggers a recount on its own within about 15 seconds.

Uploads past the limit (ticket, timesheet and requirements attachments, HR documents and policies,
avatars) are refused with **409 `STORAGE_LIMIT_REACHED`**, and only then: if the meter itself cannot be
read the upload is allowed (fails open) and recounted in the background. Reads, downloads and deletes never are;
a logo replace is counted but never refused, face imagery is not counted, and inbound email keeps
the ticket and skips only the attachment that does not fit.

**There is deliberately no PATCH.** Three reasons, and each is sufficient on its own: the paths are
process-wide while SUPER_ADMIN is per-tenant (one Node process, database-per-org — so org A's admin
persisting a storage root would silently redirect org B's uploads); an arbitrary absolute path the
app then writes to is close enough to arbitrary file write, and the static mounts turn part of it
into arbitrary file read; and compromising one super-admin account must not also yield a filesystem
foothold. Applying a new path is one `.env` line and a restart.

## Billing (5.0.0)

**In GRACE** (a lapsed trial or a failed renewal), a super admin can still reach `status`,
`standing`, `checkout-session`, `portal-session` and the timesheet exports; everyone else gets
`402 PLAN_LAPSED` except on `standing`. Checkout success/cancel and the portal return go to
`/plan-lapsed` while the workspace is not ACTIVE (`utils/billing-paths.ts`), which polls until the
webhook has restored it. `invoice.paid` restores a SUSPENDED workspace too when it was suspended for
not paying that subscription (`Organization.nonPaymentSubscriptionId`), never an operator's
suspension.

Base URL `/api/billing`, mounted **twice** — see ARCHITECTURE.md's tenant-resolution table. The
webhook receiver is mounted before `express.json()` because Stripe's signature is computed over the
exact raw bytes; the ordinary router below is mounted after tenant resolution. Everything except
`GET /status` is `SUPER_ADMIN`.

| Route | Notes |
|---|---|
| `GET /billing/status` | `requireAuth`. Plan tier, active seats against the limit, `hasStripeCustomer`, `hasSubscription`, and which tiers are self-serve-purchasable on this deployment. |
| `GET /billing/standing` | `requireAuth`, **any member, also in GRACE** (the one exact path the grace gate opens to everyone). The org status and up to three active super admins, owner first — what `/plan-lapsed` needs to say who can renew. |
| `POST /billing/checkout-session` | `{ tier }`. Returns **one of two shapes**: `{ mode: "checkout", url }` or `{ mode: "updated" }`. |
| `POST /billing/portal-session` | Returns `{ url }` for Stripe's Customer Portal — card, billing address, tax ids, invoices, cancellation. `return_url` is `/app/settings` (or `/plan-lapsed` while the workspace is not ACTIVE), with no `?billing=` marker, because nothing happened that the page needs to announce. |
| `GET /billing/invoices` | The last **12** invoices (`limit: 12`, no date filter), each with `hostedInvoiceUrl` and `invoicePdf`. `[]` — with no Stripe call at all — when the workspace has no Stripe customer. Amounts stay in minor units. |
| `POST /billing/webhook` | Stripe's. Raw body, signature-verified. Writes control-plane state only. |

**`checkout-session` changes an existing subscription rather than creating a second one.** This is
the 5.0.0 fix and the reason that route has two return shapes. If `Organization.stripeSubscriptionId`
is set, the existing subscription's single item is updated to the new price and seat count with
`proration_behavior: "create_prorations"`, and the answer is `{ mode: "updated" }` — no redirect, no
second subscription. Before this, every press created a **new** subscription and the webhook then
overwrote the stored id, leaving the first one live, billing, and referenced by nothing.

**A stored id Stripe no longer recognises is not a dead end.** A `404`/`resource_missing`, a status
of `canceled` or `incomplete_expired`, or a subscription with no items, all mean "no usable
subscription": the column is cleared and the caller falls through to Checkout. A *transient* Stripe
failure re-throws instead — "Stripe is down" and "this subscription is gone" must not produce the
same action, and a 503 that silently started a second subscription would be the original bug wearing
a different hat.

**`planTier` is never written by the checkout route** — only by the webhook, which is the only place
that knows a payment actually succeeded. `customer.subscription.updated` compares the incoming tier
against the stored one and sends the `billing.plan_changed` receipt **only when they differ**, so a
seat-count sync (a quantity change on the same price) is silent. Recipients are the workspace's
active, non-agent super admins, linked to `/app/settings?tab=billing`.

## Self-serve signup

Mounted before tenant resolution: there is no workspace yet, which is the point. The full design,
including what is planned next, is in [SIGNUP_AND_DOMAINS_PLAN.md](SIGNUP_AND_DOMAINS_PLAN.md).

**Signup is closed unless two things hold** (since 2026-10-01): a platform admin switched it on
(Platform admin → Settings → Signup — `PlatformSignupSettings.enabled`, **off by default**), and the
deployment routes workspaces by subdomain (`ROOT_DOMAIN` set — without it a new workspace would have
no address of its own). The check **fails closed**: if the policy cannot be read, signup is closed.

**One workspace per company domain** (signup Phase 1, 2026-10-02). The code is checked once, at
`/verify`, and only then does the person learn anything about any workspace — telling anyone who types
an `@acme.com` address that Acme has a workspace would enumerate customers. A company's domain is its
registrable domain (public suffix list, private suffixes included): `eng.acme.com` → `acme.com`,
`acme.co.uk` stays itself, and `*.onmicrosoft.com` is never one company.

- `GET /signup/status` — `{ open, trialDays, trialTier, rootDomain, planGaps }`. Public, and mounted ahead of the
  signup limiter (it has its own, 60 a minute) because the landing page asks on every visit.
  `rootDomain` is what a new workspace's address hangs off — the page shows `<slug>.<rootDomain>`
  rather than guessing from its own host. `planGaps[tier]` lists the module keys a plan leaves out, so the price list never promises
  them; it is `{}` when it can't be read. Kept for a minute, and read again after a plan is saved.
- `POST /signup/start` `{ email }` — **403** `code: "SIGNUP_CLOSED"` while closed; **422** for a
  personal address (97 providers, `rediffmail.com` and `yahoo.co.in` among them), a throwaway inbox
  (22 services, its own message), a domain an operator blocked in the console (same message as a
  personal address, so the list stays private), or an address with no company domain at all.
  Otherwise **202** `{ token }` and a six-digit code by platform mail.
- `POST /signup/verify` `{ token, code }` — spends the code and answers with a decision:
  - `{ next: "member", workspaces: [{ slug, name, url }] }` — the address already belongs to one;
  - `{ next: "join", workspace: { name }, continuation }` — an ACTIVE workspace holds the domain; only
    its name is returned;
  - `{ next: "unavailable", workspace: { name } }` — the domain's workspace is in grace, suspended or
    provisioning: no request and no second workspace;
  - `{ next: "create", continuation }` — nobody from the company is here yet.
  **400** for a wrong or expired code, **429** after five wrong guesses.
- `POST /signup/complete` `{ continuation, workspaceName, slug, adminName, adminPassword }` — the
  continuation is **peeked** first, so a correctable refusal (a taken or reserved address) costs
  nothing; the workspace row and its domain claim are written in one transaction, and the continuation
  is spent only once they exist. **201** `{ slug, url, trialEndsAt, trialDays }`. **409**
  `SLUG_TAKEN` (fix the address and resubmit) or `DOMAIN_CLAIMED` (somebody from the company won the
  race a moment ago — verify again and ask to join). A collision with the person's OWN workspace (a
  double click, a second tab) answers **200** with the same body plus `alreadyCreated: true` once it is
  ready, or **409** `SIGNUP_IN_PROGRESS` while it is provisioning; a domain held by a workspace in
  grace or suspended answers **409** `WORKSPACE_UNAVAILABLE`. **400** `SIGNUP_EXPIRED` when the
  continuation is gone. **502** if provisioning fails, with a generic message: the error detail goes to the
  operators, never to the public page.
- `POST /signup/join` `{ continuation, name, message? }` — writes a join request into the claimed
  workspace's own database. Refusals come before the continuation is spent: **409** `NO_WORKSPACE`
  (the domain lost its workspace since verify), **409** `WORKSPACE_UNAVAILABLE` (no longer ACTIVE),
  **429** `JOIN_CAP` (25 requests to one workspace in 24 hours, counted from `JoinRequest` rows in that
  workspace's own database). **201** `{ status: "requested",
  workspace: { name } }`; **200** `already_pending` for a repeat ask, or `member` with the workspace's
  `url` for an address that got an account in the meantime.

**Rate limits** (`middleware/signup-limits.ts`): `/start`, which sends mail, allows **5 per hour per
IP**; `/verify`, `/complete` and `/join` share a separate **30 per hour per IP** — each needs a code or
continuation `/start` already paid for, and the join path is often several colleagues behind one
office network. Continuations are single-use, live 30 minutes, and are bound to the signup flow like
the codes. A workspace that was ARCHIVED from the console leaves its claim behind; the next signup
from that company takes it over inside the creating transaction.

**The codes** live in the control plane (`EmailVerificationCode`), not in process memory, so a code
minted on one API replica is accepted on another. Token and code are stored as keyed hashes; ten
minutes; five guesses, each spent atomically before the comparison; single-use. Each code is bound to
the flow that minted it — a code from "Find your workspace" (`/auth/workspaces/*`) is refused here,
and the reverse, exactly as if it had expired.

**What operators get:** a platform audit row for every created workspace (`org.signup_completed`,
actor `CUSTOMER`) and every failed one (`org.signup_failed`, with the error), shown in the console's
Recent activity; a funnel row per stage (`SignupAttempt` — a domain and a keyed hash, never the
address); and email to the console's alert recipients by `PlatformSignupSettings.notifyMode`: `DAILY`
(the default — `platform.signup_digest` at 08:15 in the deployment's `TZ`, Asia/Kolkata by default,
sent once however many replicas run, only on a day with news), `EACH` (`platform.signup_created` / `platform.signup_failed` per event) or `OFF`. In every
mode but `OFF`, the second provisioning failure inside an hour sends `platform.signup_failing` at
once, at most hourly.

### Join requests (tenant)

`/api/join-requests` — `requireAuth` + `users:manage`, because approving creates an account.

A new request notifies (bell + `workspace.join_request` email) the workspace's active super admins —
or, when it has none, its active admins, so a request is never left with nobody told.

- `GET /join-requests?filter=pending|decided` — pending oldest first; decided (approved, declined,
  expired) newest first with `decidedBy`. A pending request past `expiresAt` is written `EXPIRED` when
  read — no job has to run.
- `POST /join-requests/:id/approve` `{ role?, accountType? }` — `EMPLOYEE` unless the caller is a super admin.
  `accountType` (EMPLOYEE, the default, or EXTERNAL) is for a super admin too, and has no effect when an existing account is linked.
  Re-checks the workspace is ACTIVE (**409** `WORKSPACE_UNAVAILABLE`) and the seat limit (**402**);
  an address that already has an active account is **linked** (`{ linked: true }`, no seat used); an
  archived or deactivated one is **409** — restore it from Users. A new account gets an unusable
  password and a `workspace.join_approved` email with a single-use 72-hour link to
  `/reset-password?welcome=1`. **200** `{ userId, linked }`.
- `POST /join-requests/:id/decline` `{ note? }` (≤ 500) — **204**; mails `workspace.join_declined`
  with the note.

Two admins deciding at once: the decision is a conditional update on `PENDING`, so one wins and the
other gets **409**.

`GET /api/settings/company-domains` (super admin) — the domains that route people to this workspace,
read-only: `[{ domain, status, source, createdAt }]`.

## Contact and the sales pipeline (5.0.0)

`POST /api/contact` — **public, unauthenticated**, mounted before tenant resolution because a
prospect has no workspace yet. Its own rate limiter: 5 per hour per IP, the same budget signup gets.
Returns **201** `{ received: true, responseWindow }`.

Body (all `.strict()`): `name`, `email`, `company`, `message`, plus the qualifying fields
`teamSize` (`1-10` … `500+`), `deploymentInterest` (`SAAS` | `PRIVATE_CLOUD` | `ON_PREM` | `UNSURE`),
`timeline` (`NOW` | `THIS_QUARTER` | `EXPLORING`) and `interests[]`; optional `role`, `country`,
`phone`, `sourcePage`, `referrer`, `utm*`. The vocabularies live in `packages/shared` so the form,
the Zod schema and the console read one list.

**Anti-spam is three cheap things and deliberately no captcha.** A honeypot field (`website`), a
minimum fill time of 4 seconds measured on the browser's **monotonic** clock and sent as an elapsed
interval rather than a timestamp — a wrong system clock cannot reject a real person — and the rate
limiter above. There is no third-party captcha because the FAQ printed beside the form promises the
app never calls out, and a page that loads a vendor script while saying that is contradicted by its
own network tab. A submission failing either check gets an ordinary 201 and is dropped; only
human-fixable problems get a 422.

A **free-mail address is flagged, never rejected** here — the opposite of `POST /signup/start`,
which refuses one outright. Both read the same `FREE_MAIL_DOMAINS` list; the verdicts differ because
a personal address is disqualifying for "this workspace belongs to a company" and merely interesting
for "somebody is evaluating us".

Two platform emails go out and **neither can fail the request**: `sales.lead` to the configured
inbox with **`Reply-To` set to the prospect**, so pressing Reply answers the customer; and
`sales.ack` to them. The inbox is `PlatformMailSettings.salesInboxAddress`, edited under
Platform → Settings → Mail server (`platform:operate`), falling back to a built-in default the field
prints. An audit row `sales_lead.created` is written with the qualifying fields and **without** the
message body.

Console side: `GET /api/platform-admin/sales-leads` (any signed-in operator — every figure is
aggregate or a lead somebody sent us) and `PATCH /api/platform-admin/sales-leads/:id`
(`platform:support`) accepting only `{ status?, ownerLabel?, notes? }`. `contactedAt` is stamped on
the first move off `NEW`, and a second audit row `sales_lead.updated` records the transition.

## Finding routing (5.0.0)

Base URL `/api/finding-routing`. Every route is `requireAuth` + `SUPER_ADMIN`.

| Route | Notes |
|---|---|
| `GET`/`POST /repository-maps`, `PATCH`/`DELETE /repository-maps/:id` | Repository pattern → project. |
| `GET`/`POST /module-path-rules`, `PATCH`/`DELETE /module-path-rules/:id` | Path glob → module (+ optional submodule), scoped to one project. |
| `POST /test` | The dry-run. `{ repository, filePath }` → `{ project, module, submodule, matchedRepositoryMapId, matchedModulePathRuleId, usedFallbackProject }`. |

Both tables are ordered by `order` then `createdAt`, and **the first match wins** — the semantics
`TicketRule` already uses, so this codebase has one rule-evaluation model rather than two that
behave subtly differently. No repository match falls back to `IngestionSettings.fallbackProjectId`,
and the response says so rather than leaving the caller to infer it.

**The pattern matcher never compiles to a RegExp** (`utils/path-pattern.ts`). A user-supplied glob
translated into a regex is a user-supplied pattern handed to a backtracking engine, and every
mitigation for that is a guess about input. Instead the pattern is simulated as an automaton over a
boolean array of reachable positions: one linear pass per token, total work bounded by pattern
length × subject length, and no backtracking that could blow up. Dialect: `*` within a segment, `**`
across them, a trailing `/` meaning that directory and everything below, no wildcard meaning a plain
prefix. Limits are 500 characters and 20 wildcards, and an unusable pattern is a **422 at write
time** rather than a rule that silently never matches. `POST /test` runs the same resolver ingestion
does — not a second implementation of it, which would be one more thing to keep in step.

## Verified work attestations

A client-facing record that approved hours map to real tickets, done by identity-verified people,
approved by a named manager, at a frozen rate. Scoped per project × date range. Every route 403s
until `GlobalTicketSettings.enableAttestations` is on. Access is `reports:view` **plus**
project-scoping; voiding is `SUPER_ADMIN`.

| Route | Notes |
|---|---|
| `POST /attestations/preview` | Builds without persisting, so a period can be checked before committing an immutable record. |
| `POST /attestations` | Issues (persists). Body: `{ projectId, periodStart, periodEnd }` as `YYYY-MM-DD`. Returns 422 if the period mixes currencies. |
| `GET /attestations?projectId=…` | Project-scoped list. `projectId` is required — there is no cross-project listing. |
| `GET /attestations/:id` | The frozen payload as a JSON download, plus `payloadHash` (SHA-256) for tamper checking. |
| `GET /attestations/:id.pdf` | Same content as a PDF. `422 ATTESTATION_INCOMPLETE` when the stored record lacks something the PDF needs. Like every PDF here `503 PDF_BUSY` after 20 seconds of waiting: three are drawn at a time per process. |
| `POST /attestations/:id/void` | `SUPER_ADMIN`. Requires a reason. **Never deletes** — a client may already hold a copy. |

The payload deliberately contains **no** face embeddings, image paths, similarity scores,
thresholds, or IP addresses — it carries the *conclusion* of an identity check, never the evidence
behind it. Admins who need the internals use `GET /face/evidence/timesheet/:id` instead.

### Public share links

Requires `enableAttestationSharing` (separate from `enableAttestations`, and also off by default).

| Route | Notes |
|---|---|
| `POST /attestations/:id/share` | `SUPER_ADMIN`. Body: `{ scope?: "SUMMARY" \| "FULL", expiresInDays?: 1–90 }`. Returns the plaintext token **exactly once**. |
| `GET /attestations/:id/shares` | Lists links — only a 12-char prefix, never the token. |
| `DELETE /attestations/:id/share/:linkId` | Revokes (retains the row). |
| `GET /shared/attestations/:token` | **Unauthenticated.** 30 req/min. `noindex`/`no-store`. |

Expired, revoked, voided, and unknown tokens all return an identical **404** so probing can't tell
them apart. `SUMMARY` (the default) exposes totals and per-ticket rollups only — never per-entry
rows, emails, user ids, or per-person rates.

## Platform-admin console

Base URL: `/api/platform-admin`. Mounted **before** tenant resolution — a platform admin operates
across tenants, so nothing here depends on the `Host` header. Its own JWT secret, its own refresh
cookie (`platformAdminRefreshToken`, path-scoped to `/api/platform-admin/auth`), zero shared client
state with the tenant app.

- `POST /auth/login` `{ email, password }` → `{ accessToken, admin }`. `admin.usingSeededPassword`
  is `true` while the account still verifies against the public dev password — the console shows a
  persistent banner until it is changed. Five consecutive failures lock the account for 1 minute,
  doubling to an hour (`platform_admin.locked` audited). For an account with MFA only the CODE step
  counts and locks — the right password always reaches it, so a stranger who knows the owner's
  address cannot keep them out; without MFA, failures are forgiven 15 minutes after the last failure
  and the end of the last lock. Wrong proofs on `mfa/disable` and `change-password` count too.
- **Held accounts.** An account with `PlatformAdminUser.mustChangePassword` (a generated bootstrap
  password, an operator created or reactivated through approvals, an owner from the break-glass CLI)
  gets `403 PASSWORD_ROTATION_REQUIRED` everywhere but its own `/auth/*` routes. With
  `PLATFORM_ADMIN_REQUIRE_MFA` on (default under `NODE_ENV=production`) an OWNER or OPERATOR without
  MFA is held at enrolment the same way. Sessions last `PLATFORM_ADMIN_SESSION_TTL_HOURS` (12) from
  sign-in and end after `PLATFORM_ADMIN_IDLE_TIMEOUT_MINUTES` (30) without a request, and a token is
  refused unless its session belongs to the admin it names.
- `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me` (also carries `usingSeededPassword`, so
  the banner survives a reload).
- `POST /auth/change-password` `{ currentPassword, newPassword }` — current password re-verified;
  `newPassword` ≥ 12 chars, may not equal the current one or the seeded one. Revokes every **other**
  console session and answers `{ otherSessionsRevoked, usingSeededPassword: false }`.
- `GET /organizations`, `POST /organizations` `{ name, slug, planTier }` (registry row only, status
  `PROVISIONING`), `GET /organizations/:id`, `PATCH /organizations/:id`. Each row of the list also
  carries `storage: { usedBytes | null, limitBytes, countedAt }` (the cached meter against the
  effective limit; `usedBytes` is null until the workspace has been counted once).
- `POST /organizations/:id/provision` `{ adminEmail, adminName, adminPassword }` — creates the
  tenant database, migrates and seeds it with that one `SUPER_ADMIN`, flips the org `ACTIVE`, sends
  the welcome email with the sign-in URL (never the password). Answers
  `{ organizationId, databaseName, schemaVersion, url, welcomeSent }`. `409` on an already-active org.
- `POST /organizations/:id/reset-admin-password` `{ email }` — the rescue for a locked-out
  workspace owner. The target must already be a `SUPER_ADMIN` of an `ACTIVE` workspace (`409` if
  the org is not active, `404` unknown address, `403` not a super admin). Generates a one-time
  password, stores only its hash with `mustChangePassword`, revokes every session of that account,
  writes `user.password_reset_by_platform` to the **tenant's** audit log, and returns
  `{ orgSlug, email, name, temporaryPassword, url, message }` — the plaintext appears here once
  and nowhere else.
- `POST /organizations/:id/restore-password-login` — turns password sign-in back on for a
  workspace that locked itself out with SSO-only. Touches no passwords.
- `GET /organizations/:id/domains`, `POST …/domains` `{ domain }`, `POST …/domains/:domainId/verify`,
  `DELETE …/domains/:domainId` — custom domains; only a verified row is ever routed.
- `GET /routing` — what the current `ROOT_DOMAIN` / `DEFAULT_ORG_SLUG` make each workspace's URL,
  and what it *would* be once `ROOT_DOMAIN` is set.
- `GET /plan-tier-limits`, `PATCH /plan-tier-limits/:tier`, `GET /billing-settings`,
  `PATCH /billing-settings`, `GET /analytics` (aggregate numbers only, never row-level tenant content).
  Since 5.0.0 a tier also carries `listPricePerSeatMinor` / `listPriceCurrency` — the operator-editable
  **list price** every revenue figure in the console is derived from. `null` means the tier is priced
  per contract and is excluded from MRR; `0` means free and is counted. `PATCH` changes the fields sent, needs the `version` from
  `GET` (**409** `PLAN_TIER_CHANGED` when somebody saved since), and refuses the
  columns that *Modules by plan* saves (**422**). `buddyMaxGroupSize` (at most 1,000), `buddyMaxFileMb` (at most 2,000) and
  `buddyStorageMb` are saved here; on Starter anything but 0 is **400** `PLAN_TIER_NEVER`. `GET /analytics` is now the
  live "as of right now" path only: everything historical reads the nightly snapshot below.

### Governance: roles, MFA, two-person actions and reasons (5.0.0)

Until this release the console had exactly one role, and it could do everything. It now has five —
`OWNER`, `OPERATOR`, `SUPPORT`, `BILLING`, `READ_ONLY` (`platformRoles` in `packages/shared`, stored
as a `VARCHAR` rather than a MySQL `ENUM` so adding one is not an `ALTER`) — over five capabilities:
`platform:read`, `:support`, `:billing`, `:operate`, `:owner`. The matrix
(`PLATFORM_ROLE_CAPABILITIES`) is written out per role rather than derived from a ladder, because
**SUPPORT and BILLING are siblings, not rungs**: a ladder hands a finance operator the break-glass
that resets a customer's super-admin password, and hands a support operator the plan tiers. OPERATOR
is the union below OWNER because it is the on-call role.

**The role is read from `PlatformAdminUser` on every request, never from the JWT** — the token
carries only `sub` and `sid`. A demotion therefore binds on the next request rather than whenever a
token happens to expire, which is the only version of "we removed their access" that is true when
you say it. An unrecognised stored value fails closed to `READ_ONLY`.

- `POST /auth/login` may now answer `{ mfaRequired: true, challengeToken, expiresInSeconds }`
  instead of a session. **No session row and no refresh cookie exist at that point** — the challenge
  sits between the password check and `establishSession`, so no refresh credential can be minted
  without the second factor.
- `POST /auth/login/totp` `{ challengeToken, code }` — completes it. A recovery code is accepted in
  place of a TOTP code and is consumed atomically.
- `GET /auth/mfa`, `POST /auth/mfa/begin`, `POST /auth/mfa/confirm`, `POST /auth/mfa/disable` —
  enrolment. **Mandatory for OWNER and OPERATOR when `PLATFORM_ADMIN_REQUIRE_MFA` is on** (the default
  in production); other roles see a console-wide banner. `disable` needs the password **and** a
  current `code` (or a `recovery` code). TOTP is
  hand-rolled on `node:crypto` (6 digits, 30s step, ±1 window) and pinned in tests against RFC
  6238's own published vectors — the only way to know an authenticator implementation is right is to
  check it against the numbers in the specification. Recovery codes are bcrypt-hashed one row each,
  and `mfaLastUsedStep` refuses a step already consumed.

**Two-person actions.** Since 2026-10 also `retention.settings` — a retention-policy change that
shortens the window, moves a reminder or the final notice closer to deletion, switches auto-delete on
or clears the snapshot folder (other settings stay single-person) — and `admin.reactivate`
(INACTIVE → ACTIVE, which also issues a new temporary password); a PATCH carrying both a role and a
status is `422`. `payroll.approval` (a professional's overall approval of salary and tax) is one too. Approval claims its request atomically, so it runs once. A `retention.settings`
request stores only the fields it changes (`{ changes: { field: { from, to } }, risks }`), the Approvals
card shows them, and approval applies only that difference — refused (`409`) if, against the policy
as it is then, it would loosen more than it showed. `PUT /retention/settings`
and `PATCH /billing-settings` need a reason; changing a Stripe secret emails every OWNER. The original
five, listed once in `platformTwoPersonActions` because the API
enforces the list and the console has to describe what it queued: `retention.delete`,
`snapshot.restore`, `snapshot.delete`, `admin.create`, `admin.role_change`. Membership is decided by
"can it be undone", not by "is it dangerous" — a suspended workspace can be un-suspended; a deleted
one, a restored-over one, and an account quietly promoted to OWNER cannot.

- The **live route becomes the request**: `POST /retention/:orgId/delete`, `POST /admins`,
  `PATCH /admins/:id` (the `role` branch only — a status-only deactivation runs immediately, and is
  deliberately not two-person), `POST /backups/:id/restore` and `DELETE /backups/:id` answer **202**
  with a queued `PendingPlatformAction` instead of acting.
- `GET /governance/requests` (any operator), `POST /governance/requests/:id/approve` (`OWNER`),
  `POST /governance/requests/:id/reject` (the requester withdrawing, or an `OWNER`).
- **Approval replays through the same handler.** The executor is looked up by *action*, never by the
  stored route string, and is the same closure the live route registered — so every guard re-runs
  against live data rather than against what was true when the request was queued. Self-approval is
  403, a non-pending row 409, and an expired one 409 after flipping to `EXPIRED` (24-hour TTL). A
  failed replay records `FAILED` and does **not** re-arm.

**Reason for access.** `requirePlatformReason` gates twenty routes; the reason travels in the
`X-Platform-Reason` header (8–500 chars, truncated rather than refused) rather than a body field,
because the `.strict()` schemas would 422 an extra key and because `GET /backups/:id/download` has
no body at all. `PlatformAuditLog` gained `reason`, `before`, `after` and `ipAddress`, and **eight
destructive routes that previously wrote no audit row at all** now write one — provisioning a
database, suspending a workspace, resetting a customer's super-admin password, retuning a plan tier,
setting the merchant credentials, sweeping backups. The control plane's trail used to begin after
the most consequential things had already happened.

**`GET /backups/:id/download` is `platform:operate`, despite the verb.** It streams an entire
customer database as SQL. It is the least read-only `GET` in this codebase, and the capability it
carries says so rather than relying on the method to imply safety.

### Console (3.12.0)

Same prefix and auth, different router (`platform-admin-console.controller.ts`).

- `GET /overview` — tenants by status and tier, trials running, signups in the last 30 days and per
  week for twelve weeks — each split `{ selfServe, console }` by `Organization.createdVia` — retention
  counts, 30-day platform-mail health, feedback totals, and the last twelve audit rows.
- `GET /mail-settings`, `PUT /mail-settings`, `POST /mail-settings/test` `{ to }` — the platform's
  own SMTP account (`PlatformMailSettings`, `SMTP_*` in `.env` as the fallback). The password is
  write-only and encrypted at rest; `passwordSet` reports whether one exists.
- `GET /email-templates` — every platform template with its shipped default, the operator's
  override if any, the variables it may use, and 30-day sent/failed counts.
  `PUT|DELETE /email-templates/:key` edit and revert; `POST /email-templates/:key/preview`
  server-renders a draft with sample values (the editor's preview — never a second client-side
  renderer); `POST /email-templates/:key/test` `{ to }` sends one, filed as a test;
  `GET /email-templates/:key/log` is that template's last 40 sends. The scheduled dashboard mail is
  `report.scheduled`.
- `GET /email-log`, `GET /email-log/:id` (returns the body as it was sent),
  `POST /email-log/:id/resend`, `GET /email-analytics` (90 days: totals, per template, per day,
  grouped failure reasons).
- `GET /retention` — the policy, the stage markers, and the queue: every workspace that ever
  started as a trial with its computed plan (stage, what is due, what was superseded, the deletion
  date and the named reason a deletion is or is not going to happen).
  `PUT /retention/settings`; `POST /retention/run` `{ dryRun?, simulateNow? }` (a simulated clock is
  forced to a dry run); `POST /retention/:orgId/hold` `{ hold }`;
  `POST /retention/:orgId/send/:marker`; `POST /retention/:orgId/delete` `{ confirmSlug }` — which
  refuses a paying customer and a workspace that is not lapsed, whatever is typed.
- `GET /signup/settings` — the self-serve signup policy (`enabled`, `blockedDomains`, `notifyMode`
  `DAILY|EACH|OFF`, `joinRequestTtlDays`, who last changed it), plus `availability` (whether signup is
  ACTUALLY open, and if not, why: `disabled`, `single-org` or `unavailable`) and the sizes of the
  built-in personal and temporary lists. `PUT /signup/settings`
  `{ enabled?, notifyMode?, joinRequestTtlDays?, blockedDomains? }` (`platform:operate`) —
  `joinRequestTtlDays` is clamped to 1–90; `blockedDomains` takes a list or pasted text and is
  normalised server-side.
- `GET /signups?days=7|30|90` — the Signups page: the funnel by stage, new workspaces per day
  self-serve vs console, recent self-serve workspaces (status, trial days left, seats from the latest
  usage snapshot or `null`, `converted`), failures with their error, and the top domains (refusals
  left out). `days` is clamped to the nearest of 7, 30, 90.
- `POST /signups/digest/run` `{ dryRun? }` (`platform:operate`) — the daily summary now. A dry run
  reports what would go out and claims nothing; a real run claims the day.
- `GET /company-domains` — every claim with its workspace. `POST /company-domains`
  `{ domain, organizationId }` and `DELETE /company-domains/:domain` (`platform:operate` **and a
  reason**) assign — taking it from another workspace if held — and release; the audit row carries the
  previous holder and the reason. A sub-domain is refused with the domain that covers it; a personal
  provider and an archived workspace are refused. `POST /company-domains/backfill` `{ dryRun? }`
  (`platform:operate`) claims each domain exactly one workspace's owner address implies; a dry run
  returns `{ toClaim, conflicts, skipped }`, and conflicts are never resolved automatically.
- `GET /feedback` — trial feedback with the rating distribution and the would-you-return split.
- `GET /audit` — the control-plane audit trail (`PlatformAuditLog`).
- `GET /admins`, `POST /admins` `{ email, name }` (returns a generated one-time password, shown
  once), `PATCH /admins/:id` `{ status }` — the last active admin cannot be deactivated, and nobody
  can deactivate the account they are signed in with.
- `GET /auth/sessions?page&limit`, `DELETE /auth/sessions/:id`, `POST /auth/sessions/revoke-others` —
  this admin's own console sessions, paginated. `revoke-others` ends every session except the
  caller's, deliberately keeping the caller signed in.
- `GET /audit?page&limit&entity&actorType` — the control-plane audit trail, paginated, with the
  entity filter's options returned alongside the rows (they come from the data, so a new entity type
  appears the first time something writes one).
- `GET /email-analytics?from&to` — delivery analytics over an inclusive calendar-date window
  (default 90 days): totals with a success rate, a zero-filled daily series, and breakdowns per
  template, per recipient **domain** (with that domain's top failure reasons) and per **workspace**
  (with the retention stages that have reached it). Skipped is excluded from every rate — nothing
  tried to deliver it — and test sends are excluded from every series.
- `GET /feedback` — trial feedback plus its analytics: rating distribution, would-they-return split,
  per-stage / per-tier / per-lifecycle means, a twelve-month trend, and how many answers carried
  free text rather than only a score.
- `GET /backups` — the retention snapshots on this host: each file's size, its workspace, whether it
  is restorable, and whether `mysqldump`/`mysql` are actually present.
  `GET /backups/:id/download` streams one (authenticated, so a client must send the bearer token —
  a plain link downloads a 401 page named like a backup).
  `POST /backups/:id/restore` `{ organizationId, confirmSlug }` recreates the workspace's database
  from the dump and reopens it in `GRACE` with `retentionHold` set; it **refuses if the organization
  still has a database**, so a live tenant can never be overwritten. Before the workspace opens, the
  public keys and waiting copies of Private chat that the dump holds are deleted (`privateChat:
  { keys, copies }` in the result). If that fails the approval is a **502
  `PRIVATE_CHAT_CLEANUP_FAILED`** that says what to run, and the workspace stays `ARCHIVED`
  ([DEPLOYMENT.md](DEPLOYMENT.md#after-a-restore)).
  `DELETE /backups/:id` removes one from disk.

### Managed backups (3.14.0)

- `GET /backups/overview` — one read behind the whole module: what each tier permits, every
  destination (with which secret fields are set, never their values), every workspace's policy with
  its recomputed next run and whether it has drifted above its tier, and the recent runs.
- `POST|PATCH /backups/destinations[/:id]` — an S3-compatible bucket, Azure Blob container, Google
  Drive folder, OneDrive/SharePoint folder, SFTP server or local directory. Credentials go in a
  write-only `secrets` object, are sealed with AES-256-GCM and are never returned; a PATCH that
  omits a secret keeps the stored one. `POST /backups/destinations/:id/test` records a connectivity
  result **without enforcing it**. `DELETE` refuses while a policy still points at it.
- `PUT /backups/policy/:orgId` — one policy per workspace: cadence, UTC hour, weekday, destination,
  retention (`COUNT` / `AGE` / `GFS` with its four slot budgets), alert addresses, an encrypted
  Slack-or-webhook URL, and which outcomes alert. A cadence above the tier is refused with a message
  naming the tier, rather than silently downgraded.
- `GET /backups/policy/:orgId/retention-preview` — what the rules WOULD keep and drop against the
  runs that exist. No writes.
- `POST /backups/run/:orgId` runs one now; `POST /backups/sweep/:orgId` applies retention;
  `POST /backups/runs/:runId/test-restore` downloads a backup, verifies its SHA-256, imports it into
  a scratch database, counts the tables and drops it (Enterprise only);
  `POST /backups/tick { dryRun }` runs the scheduler pass, defaulting to a dry run.

### Fleet maintenance (3.15.0)

- `GET /maintenance/fleet` — every reachable workspace's CURRENT maintenance window, read live from
  its own tenant database (never cached: a stale answer to "is everyone in maintenance yet?" is
  worse than a slow one), plus the last fifteen broadcasts. A workspace whose database did not
  answer is returned with `settings: null` and its error, never guessed at.
- `POST /maintenance/broadcast` `{ organizationIds[], enabled, scheduledStartAt?, scheduledEndAt?,
  message?, notifyUsers?, emailSuperAdmins? }` — arms or lifts one window across the chosen
  workspaces (an empty `organizationIds` means every reachable one). It writes each tenant's own
  `MaintenanceSettings` row inside `withOrgTenant`, so the customer-facing behaviour is exactly the
  behaviour their own admin's window produces: the `503 { code: "MAINTENANCE" }` gate in
  `middleware/auth.ts`, the SPA's redirect to `/maintenance`, and the 15-second heartbeat that
  redirects an open tab. `notifyUsers` calls the tenant's own `notifyUsersOfMaintenance`;
  `emailSuperAdmins` sends `maintenance.scheduled` / `maintenance.cleared` through the **platform**
  relay, because a workspace going offline may take its own outbound mail with it.
  Arming without both window ends is `422`. One workspace's failure never stops the fleet — each
  result is returned per workspace and recorded on the `PlatformMaintenanceBroadcast` row.

### Per-workspace monitoring (3.15.0)

- `GET /monitoring/fleet` — every workspace database at a glance: size, table count, estimated rows,
  how long its probe took, its maintenance phase, and the alerts its numbers imply. Read
  **sequentially** on purpose — one fresh connection per workspace, and forty at once against one
  MySQL server is a self-inflicted outage.
- `GET /monitoring/:orgId?days=1..90` — one workspace, as five independent sections
  (`{ data, error }` each, so a failure narrows the page rather than emptying it): its maintenance
  window, `getSystemHealth()`, `getStatusPage(days)` with its incident history,
  `getApiPerformanceOverview(days * 24)` and the database metrics — the SAME services that draw the
  customer's own Maintenance tab, called inside their tenant context, so support has one set of
  numbers rather than two.
- `GET /monitoring/:orgId/database` — the database panel alone, for the poll that keeps it fresh.
  Counters that describe the MySQL **server** (connections, buffer pool, uptime) are returned under
  `server` and tagged `scope: "server"`: on a shared box they belong to every workspace, and reading
  them as one tenant's fault sends somebody to debug the wrong customer. Row counts are InnoDB
  estimates and are labelled as such.

### Trends and the two guarded operations (4.0.0)

- `GET /monitoring/:orgId/trend?days=1..365` — the hourly size/row/latency series and the growth it
  makes: bytes and rows per day, percentage change, and days until the database reaches 50 GB at the
  current rate. Measured from the FIRST and LAST sample rather than fitted — a least-squares slope
  across a series with one migration-shaped step reports a confident number that describes nothing —
  and it refuses to extrapolate from under a day of span.
- `POST /monitoring/sample` — take a reading of the whole fleet now instead of waiting for the
  worker at `:25`. Useful on a fresh install (an empty chart looks exactly like a broken one) and
  either side of a migration. A workspace that cannot be read is recorded and skipped; it never
  writes a zero, because a gap in a chart is honest and a false zero is a fake recovery.
- `POST /monitoring/:orgId/operation` `{ operation: "ANALYZE" | "OPTIMIZE", tables[] }` — the only
  two operations this console can run against a customer's database, and the caller names one from
  an enum rather than supplying SQL. A table name reaches a statement only if it matches a plain
  identifier **and** appears in the schema just read — both, because the pattern stops injection and
  the membership check stops a valid identifier pointing somewhere else. Empty `tables` means the
  whole schema.
  **`OPTIMIZE` is refused with `409 MAINTENANCE_WINDOW_REQUIRED` unless that workspace is inside an
  ACTIVE maintenance window**: on InnoDB it rebuilds each table and blocks writes to it for the
  duration, so running one on a live workspace is an outage the operator chose without meaning to.
  `ANALYZE` is online and is not gated.

### The AI advisor (4.0.0)

Guardrails first, because they are the design rather than a precaution. **Aggregate facts only** —
`buildAdvisorFacts` assembles sizes, counts, rates and table names, and running statements arrive
already reduced to their shape by `redactStatement`; a unit test plants identifying strings in the
input and fails if any reach the model. **Nothing executes** — a finding may name an action only
from a closed allowlist compiled into the service, and `sanitiseAdvice` drops any id it does not
recognise along with any table the facts never mentioned. **Human in the loop, recorded** — every
advisory is stored `PENDING` until a person marks it applied or dismissed, and a dismissal requires
a note. **The output is parsed, not trusted** — malformed JSON, forty findings or a three-page
summary are clamped or dropped, never surfaced raw and never thrown. **The platform's own key** —
there is no fallback to a workspace's provider, and a self-hosted OpenAI-compatible endpoint is a
first-class choice. **A daily ceiling**, because an advisor that can be re-run in a loop is a bill
with a user interface.

- `GET /ai/settings` — the advisor's configuration plus the action catalogue (`label`, `executable`,
  `description` per id). `apiKeySet` reports whether a key exists; the key is never returned.
- `PUT /ai/settings` `{ enabled, provider, baseUrl?, model, apiKey?, dailyCallLimit }` — omitting
  `apiKey` keeps the stored one, `""` clears it. The audit entry records that a key changed, never
  the key.
- `POST /ai/advise/:orgId` `{ days? }` — one generation, always operator-initiated. `409` when the
  advisor is off or has no key, `429` at the daily ceiling.
- `GET /ai/advice/:orgId` — the last ten advisories, including dismissed ones. They are kept on
  purpose: the value of an advisor is not the sentence it produced today but whether its sentences
  were right, which is only answerable if the wrong ones are still there.
- `POST /ai/advice/:adviceId/decision` `{ status: "APPLIED" | "DISMISSED", note? }` — `422` on a
  dismissal with no reason.

### Revenue, retention and account health (5.0.0)

Every screen in this block reads **one nightly snapshot**, not the fleet. `OrgUsageSnapshot` holds
one row per workspace per day — seats (human and agent, counted separately), tickets by status, AI
spend month-to-date against the ceiling in force, outbound mail counts, database size copied from
the hourly sampler, last sign-in, and the plan/status/trial columns *as they stood that day*. It is
written at 03:40 platform time (`TZ`, India by default — the `day` is India's date) by `org-usage-snapshot.worker.ts`, whose whole logic lives in
`platform-admin-analytics.service.ts#captureOrgUsageSnapshots` — the single audited place in this
codebase allowed to loop tenant databases for reporting, and still aggregate-only: counts, sums and
timestamps, never a ticket title, a comment or a person.

That is the fix for two structural faults. `GET /analytics` opened a connection to every tenant
database on every page load, so it got slower with each customer won; and because nothing was ever
kept, **no trend, cohort, churn or retention question could be asked at all**. There is no backfill
and there cannot be one — every figure is a point-in-time count of mutable tenant state — so the
series starts the night this ships and every reader below returns `null` rather than a number when
the window it was asked about is too short to divide by.

**Every money figure is LIST PRICE, and the payload says so** (`basis: "list-price"`). The one price
in this product is `PlanTierLimit.listPricePerSeatMinor`, operator-editable through
`PATCH /plan-tier-limits/:tier` (`platform:billing`) and seeded from the same `PLAN_TIER_LIST_PRICES`
constant the landing page's pricing cards render — so the page a buyer reads and the MRR an operator
quotes cannot disagree. A discounted, annual or negotiated customer pays something else. **A null
price is not zero:** Enterprise has no list price, those workspaces are excluded from the MRR total,
and the count of exclusions travels with it as `unpricedAccounts` so the gap is visible rather than
silently under-reported.

- `GET /analytics/revenue?days=30` — `mrr` (list MRR/ARR/ARPA, per-tier breakdown, paying/free/
  unpriced counts, billable seats), `churn` (logo and revenue churn, NRR and GRR, expansion and
  contraction, new logos), `trials` (started/converted/lapsed/still running, conversion over
  *decided* trials only, median days to convert), `cohorts` (retention by signup month, cells `null`
  where no snapshot covers the month), `seatOverage`, `coverage` (what the series actually spans)
  and `stripe`. Agent identities are never priced: an agent's identity is a real `User` row so
  assignment and audit keep working, and billing it would make the roster a per-agent upsell.
- `GET /analytics/health?days=30` — per-workspace account health. A band (`AT_RISK` / `HEALTHY` /
  `EXPANSION`) **always arrives with the signals that produced it**, each carrying a label and a
  measured detail with its number in it; `signals` is never empty, and when nothing fired the row
  says what was checked. Combines seat pressure, AI budget burn, days since last sign-in, ticket
  velocity across snapshots, mail failure rate and backup failures. Scoring is a pure function
  (`platform-account-health.ts`) with no database in the way. Also returns `seatOverage` — the
  workspaces at or above 90% of a **real** seat ceiling, warmest first; unlimited tiers are excluded
  rather than listed at 0%, because there is nothing for them to press against.
- `GET /analytics/billed-revenue` (`platform:read`) — the stored list-vs-billed reconciliation on
  its own, the same object `GET /analytics/revenue` carries as `stripe`. `null` when Stripe is not
  configured, which is the common deployment; the console then renders no card at all rather than a
  zero. Every figure is over a **named subset**: workspaces that carry a Stripe subscription, have
  been reconciled successfully, are revenue-bearing, and sit on a tier with a list price to be
  discounted from. Everything else is counted in `excluded` (`neverReconciled` / `failed` /
  `unpriced` / `notRevenueBearing`) and, where it failed, named in `failures`. **`billedMrrMinor`
  null means not reconciled yet, never a gap of zero** — a failed workspace folded in at 0 against a
  real list price would report a Stripe outage as 100% discounting.
- `POST /analytics/reconcile-billing` (`platform:billing`) — run the sweep now instead of waiting
  for 03:50 platform time. The only action on the revenue screen that is not `platform:operate`: it spends our
  Stripe API quota and what it fetches is money, which is the same reasoning that puts the list-price
  edit on the finance role. Walks every workspace holding a `stripeSubscriptionId`, reads
  `unit_amount × quantity` per line and **normalises it to a month through the price's own
  `recurring.interval`** — an annual subscription stored at its full yearly amount would report
  twelve times the truth — then writes `Organization.billed*`. One workspace's failure is recorded
  against that workspace and does not abort the sweep. Safe to run twice. Audited as
  `billed_revenue.reconciled`, with the failing slugs named.
- `GET /analytics/usage-trend?days=90` — seats, agents, backlog, ticket total and AI spend summed
  across the fleet, per day.
- `GET /analytics/org/:orgId?days=60` — one workspace's snapshot series, its health, the scorer's
  own inputs for the latest day, and its list MRR. The usage half of the Org 360 page, which
  *composes* the endpoints above with `/organizations/:id`, `/monitoring/:orgId/trend`,
  `/backups/overview`, `/email-log`, `/audit` and `/ai/advice/:orgId` rather than reimplementing any
  of them.
- `POST /analytics/snapshot` — take today's snapshot now instead of waiting for 03:40.

**Metric definitions since 2026-10** (churn, conversion, billed MRR, the funnel, "needs attention") are
written out in [AUDIT_2026-10.md § Console metric definitions](AUDIT_2026-10.md#console-metric-definitions).
`/analytics/summary?fresh=1` and `/monitoring/fleet?fresh=1` bypass the 60-second and 5-minute caches.
New response fields include `mrr.unmeasuredAccounts`, `churn.unmeasuredAccounts`, `trials.byCohort`,
`trials.convertedUndated`, `funnel.existingMembers`, `needsAttention`, `ticketsOpen`/`ticketsTotal`,
`selfServe`, `revenueState`, `rowsTruncated` and `measuredAt`.
  `platform:operate`, matching `POST /monitoring/sample`, because it opens a connection to every
  tenant database in the fleet — a load decision, not a reporting one. Safe to run twice: the pass
  upserts on `(organizationId, day)`, so a second run corrects the day rather than doubling every
  workspace inside every fleet total that sums it. One unreachable workspace is recorded and skipped,
  never aborting the sweep, and still gets a row with `reachable: false` — a gap a reader can see is
  honest, a false zero looks like a customer who stopped working.

The four reads are `platform:read`: every figure is aggregate, carries no customer content, and an
operator who cannot see the business cannot run it. Account health is also fed to the AI advisor's
fact sheet as **facts, not conclusions** — the same band and the same named signals an operator sees,
so there is one set of findings to argue about rather than two.

### Fleet alerts, schema drift, feature overrides and the org timeline (5.0.0)

`deriveAlerts` has computed severity-tiered fleet alerts since 4.0.0, and every one of them existed
only while somebody had the Monitoring page open. These routes are the alerts leaving the room.

- `GET /alerts` — the current sweep. `PUT /alerts/settings` (`platform:operate`) configures the
  severity floor, the digest recipients and the webhook. `POST /alerts/digest/run`
  (`platform:operate`, `dryRun` powers the Preview button) and `POST /alerts/webhook/test`.
- **The digest reports a diff, not a state.** Every six hours (`45 */6 * * *`) the sweep is compared
  against `PlatformAlertState` and only `appeared` / `escalated` / `cleared` are sent; a standing
  alert is never re-sent, which is the whole difference between a digest people read and a digest
  people filter. `reportedSeverity` and `lastReportedAt` are written **only when a channel accepted
  the message**, so a failed delivery self-heals on the next pass rather than being marked done.
- The optional webhook posts `X-TimeSphere-Event: platform.alert_digest` with an
  `X-TimeSphere-Signature: sha256=<hex>` HMAC over the raw body — the same scheme the tenant webhook
  dispatcher uses, reused as a shape rather than as code (that dispatcher writes against the tenant
  Prisma client). `assertPublicEgressTarget` is re-checked **on every attempt**, never trusted from
  the moment the URL was saved. There is no retry table: the six-hour schedule is the retry.
- `GET /fleet/schema-drift` (`platform:read`) — which migration each workspace is on against the
  `latest` this build expects, plus `behind`, `unregistered`, and the exact fix command
  (`TENANT_MIGRATE_COMMAND`) printed in a `<code>` block. Mounted at `/fleet/…` rather than
  `/monitoring/…` so `GET /monitoring/:orgId` does not swallow it. **Deliberately read-only** — a
  per-tenant migration fan-out needs a terminal and a human watching it, and a button that starts
  one from a browser tab is a button that eventually gets pressed by accident. Drift also folds into
  the alert sweep, so it inherits the digest for free.
- `GET`/`PUT /organizations/:orgId/feature-overrides` (`platform:operate` **plus** a reason —
  deliberately not `platform:billing`, which covers the commercial dials, not the product's shape).
  Stored as `Organization.featureOverrides`, SQL `NULL` when empty rather than `{}`, restricted to a
  17-key allowlist. `PUT` **replaces**; `{}` clears. Both shapes are settable — the boolean
  capabilities and the numeric quotas. Granting past what the tier includes is allowed and must be
  deliberate, and a **bigger quota is a grant** exactly as a switched-on capability is: without
  `acknowledgeGrants` it is a **422 `OVERRIDE_GRANTS_BEYOND_PLAN`** naming the keys, and the audit
  row `organization.feature_overrides_set` carries the reason, the IP, and the before and after —
  awaited, not detached, because an override that is not on the record is an override nobody can
  explain later. A quota value that is negative, fractional or above the ceiling is a **422
  `OVERRIDE_INVALID`** naming the key; the write path refuses what the read path (which runs inside
  every entitlement check and must never throw) drops silently. `GET` answers a `version` and `PUT` needs it: **409**
  `FEATURE_OVERRIDES_CHANGED` when somebody saved since. What *Modules by plan* holds is neither listed nor replaced here, and
  naming such a key is a **422** `OVERRIDE_IN_MODULES`. A Buddy Chat limit for a workspace on Starter is a **422** `OVERRIDE_NOT_IN_TIER`;
  one stored earlier, on a higher tier, is kept and has no effect.
- **Modules by plan** (`services/plan-access.service.ts`; the rules are in `packages/shared/src/plan-access.ts`, the keys are those of
  [Roles & access](#roles--access)). Whole modules, and the parts that have one, are the tier's `*Enabled` columns;
  `PlanTierLimit.subModuleDenies` names the other parts that are left out. Reading and previewing is open to every operator.
  - `GET /plan-access` — `{ tiers: [{ tier, version, capabilities, denies, limits, workspaces }] }`.
  - `POST /plan-access/:tier/preview` `{ capabilities, denies }` — saves nothing: `stops` (with `because`), `starts`, `loses`,
    `unlisted: { stops, starts }` (columns without a row of their own, such as leave encashment), and `workspaces: { total, affected }`.
  - `PUT /plan-access/:tier` `{ capabilities, denies, version }` (`platform:billing`) — answers the new view.
  - `GET /organizations/:orgId/plan-access` — `{ version, tier, onTrial, tierChoice, exceptions: { capabilities, parts }, limits }`.
    `capabilities` are the same keys as in `feature-overrides`; `parts` is `Organization.subModuleOverrides` (key → on or off): the operator's
    answers as given. A neighbour that is closed only because a shared column was opened for one part is worked out on read, and only
    while the tier itself leaves that neighbour out.
  - `POST /organizations/:orgId/plan-access/preview` `{ capabilities, parts }` — the same, with `beyondPlan` instead of `workspaces`: the parts,
    settings pages and columns that go past the tier.
  - `PUT /organizations/:orgId/plan-access` `{ capabilities, parts, version, acknowledgeGrants? }` (`platform:operate` **plus** a reason).

  A save is refused with **409** `PLAN_ACCESS_CHANGED` when somebody saved since `version` was read, **400** `PLAN_ACCESS_INVALID` (with
  `details.problems`) for an unknown key, administration or an always-on part, and **422** `PLAN_ACCESS_BEYOND_PLAN` when a workspace
  would get more than its tier without `acknowledgeGrants`. Buddy Chat can never be switched on for Starter, neither for the tier nor for
  one workspace on it (`PLAN_ACCESS_INVALID`). Audited as `plan_tier.modules_changed` and `organization.modules_changed`,
  keys only. The change applies at once in the process that saved and within 5 seconds in the others. Nothing is deleted.
- `GET /organizations/:orgId/timeline?days=` (`platform:read`) — one merged incident timeline per
  workspace, from audit rows, backup runs, alert conditions appearing and clearing, maintenance
  broadcasts and failed platform email. It is the Org 360 page's narrative half, and like the rest
  of that page it composes existing sources rather than adding another writer.
- Growth forecasting refuses twice, and says which: **too few points** (fewer than 6 samples, or a
  span under 3 days) and **too noisy** (an R² below 0.5). Both answers name the shortfall with its
  number in it. A confident projection that describes nothing is worse than no projection.

### Legal rules of salary and tax

`/api/platform-admin/payroll-rules`. The list starts empty and nothing in it applies before it is approved. Each entry has a kind, a scope
(`IN`, a state like `IN-KA`, or `IN/NEW` and `IN/OLD` for income tax), a first and a last day, values, a source and a `standing`:
`CONFIRMED` (read in the official text), `EXPLAINED_ONLY` or `NOT_CONFIRMED`. The standing is never an approval. Every answer is the whole
view: `{ platform, rules, gaps, owners, draftsToLoad }`; `gaps` says what a run of this month would miss, `owners` how many active owners there
are: whoever wrote a rule can't approve it, so one owner alone gets nothing approved.

| Route | Role | Purpose |
|---|---|---|
| `GET /` | every platform role | The list |
| `POST /load-drafts` | OPERATOR, OWNER | Adds the researched values as drafts, each once. Approves nothing |
| `POST /`, `PUT /:id` | OPERATOR, OWNER | Enter a rule; change a draft (`{ version, rule }`) |
| `POST /:id/approve` | OWNER, never somebody who wrote on it | `{ version, professional: { name, qualification, confirmedOn } }`. One approved rule for a day |
| `POST /:id/end`, `POST /:id/withdraw` | OPERATOR, OWNER | `{ version, to }` (only to an earlier day), `{ version, reason }` |
| `PUT /platform` | OWNER | `{ version, enabled, lastCheckOn }`: the switch and the day of the last check |
| `POST /platform/approval` | OWNER, with a reason in `x-platform-reason` | `{ version, professional }`: the overall approval by a professional. Answers `202` with the queued request; it counts when ANOTHER owner approves it in the console's approvals (`payroll.approval`), and only if the calculation, the approved rules and `platform.version` are still the same. Refused while another request waits or an approval stands. `platform.approvalWaits` shows it |
| `POST /platform/approval/withdraw` | OWNER, with a reason in `x-platform-reason` | `{ version }`. Takes the approval back at once and ends a request that waits: from then on every run is a trial. A run that was approved before can still be marked as paid |

The kind `TAX_YEAR_OF_PAY` (scope `IN`, values `{ "follows": "SALARY_MONTH" }` or `{ "follows": "PAYMENT_DAY" }`, dated by salary month)
says to which tax year a salary belongs that is paid in the next one. March and February need it (February may be the last
month of its year), so `gaps` names it in every month until the March of that tax year is answered. No draft suggests an answer. A company
whose approved policy `PAY_DAY` has `paidIn: "SAME_MONTH"` pays March in March and needs no answer.

The kind `LEAVING_PAY_DAYS` (scope `IN`, values `{ wages, gratuity }`, each with its days and how they are counted, dated by the last working day)
says until when a final settlement has to be paid.

The overall approval counts for the present version of the calculation only: otherwise `platform.approval` is null and `approvalOutdated` true.

Errors: `PAYROLL_RULE_NOT_FOUND` (404), `PAYROLL_RULE_INVALID` (422), `PAYROLL_RULE_CHANGED` and `PAYROLL_RULE_STATE` (409),
`PAYROLL_RULE_OWN` (403). Audited as `payroll.*`.

## Public retention doors

Base URL `/api/public`. No authentication: a signed token in the URL is the credential, and the
person clicking has a workspace that is suspended or already deleted, so these are mounted before
tenant resolution and rate-limited at 30/minute. Every failure — bad signature, expired, wrong
purpose, ineligible — is the same `404`.

- `GET /trial-feedback/:token` → `{ workspace, stage, alreadySubmitted }`;
  `POST /trial-feedback/:token` `{ rating 1-5, liked?, missing?, wouldReturn?, comment? }` stores a
  `TrialFeedback` row. Plain text, length-capped, control-plane only — it never enters a tenant
  database.
- `GET /reactivate/:token` → `{ workspace, slug, url, status, alreadyActive, eligible, deleteDate }`;
  `POST /reactivate/:token` moves a lapsed workspace back to `GRACE` with a fresh window and sets
  `retentionHold`, then returns the sign-in URL. It signs nobody in, restores no plan and touches no
  password — the owner still signs in and still chooses a plan.

## Public API

Everything above requires the normal JWT session (a logged-in browser). The routes below are
for **external integrations** — a script, Zapier/Make, or your own service — authenticated with
a long-lived bearer **API key** instead of a login session. Generate one from **Workspace
Settings → Public API**; it's shown once, in full, at creation time.

**Since 2026-10, a status change or comment through this API runs the app's own rules**
(`services/ticket-transition.service.ts`, `services/ticket-comment.service.ts`): the same notifications,
findings-verification gate, closed digest, SLA restart on reopen, and one audit action —
`ticket.status_changed` / `ticket.commented` with `via: "api"` and the `apiKeyId` (the old
`…_via_api` actions are no longer written). A change's own ticket answers `409 CHANGE_OWNED_TICKET`,
and `type: "CHANGE"` is refused on create. The `ticket.reopened` webhook fires on RESOLVED → REOPENED
as well as CLOSED → REOPENED.

Base URL: `<your-workspace-url>/api/public/v1` (e.g. `https://acme.timesphere.app/api/public/v1`,
or `http://localhost:5173/api/public/v1` for a local/on-prem install — the web dev server proxies
`/api` through to the API, same as every other endpoint).

```
Authorization: Bearer tsk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

Every key is **org-wide** (not scoped to a subset of projects) and carries one of two scopes:

| Scope | Can do |
|---|---|
| `READ` | `GET` endpoints only |
| `WRITE` | Everything `READ` can, plus `POST /tickets`, `PATCH /tickets/:key/status`, `POST /tickets/:key/comments` |

A `READ`-scope key calling a write endpoint gets `403`, not a silent no-op.

### Key lifetime

A key can carry an **expiry**, chosen when you generate it: 30 days, 90 days, 1 year, or never.
90 days is the default offered, and "never" is a deliberate choice rather than the path of least
resistance — a standing bearer token pasted into a Zapier account or a cron script is the
credential nobody revisits, and `lastUsedAt` is the only signal it is still out there.

Workspace Settings → Public API shows each key's expiry, warns two weeks out, and badges an expired
key as expired rather than letting it look identical to a working one.

Once past its expiry a key is refused with **401** and the *same* message an unknown or revoked key
gets — `Invalid or revoked API key.` That is deliberate: a distinct "your key expired" would confirm
to an unauthenticated caller that the key they hold was once real, which is the one thing a guesser
actually wants to learn. If an integration starts 401-ing, check the key's row in Workspace Settings
rather than inferring the reason from the response.

Keys created before this field existed have **no expiry and keep working** — nothing that works
today stops working because this was added. Revocation is unchanged and still immediate.

### Endpoints

- `GET /tickets?status=&projectCode=&limit=50` — list tickets (newest first, capped at 200).
- `GET /tickets/:key` — a single ticket by its human-readable key (e.g. `WEB-123`).
- `POST /tickets` *(WRITE)* — create a ticket.
  ```json
  { "projectCode": "WEB", "type": "BUG", "title": "Checkout throws 500", "priority": "HIGH", "description": "optional" }
  ```
  Tickets created this way have `source: "API"` and are attributed (as reporter) to whichever
  admin generated the API key used to create them.
- `PATCH /tickets/:key/status` *(WRITE)* — change status. `{ "status": "IN_PROGRESS" }`. Enforces
  the exact same rules the UI does: illegal jumps (e.g. `OPEN` straight to `RESOLVED`) are
  rejected with `422`, and if this workspace has the CI gate on (Workspace Settings → Ticketing
  → "Block resolve on failing CI"), resolving a ticket whose latest ingested test run is failing
  is rejected the same way.
- `POST /tickets/:key/comments` *(WRITE)* — add a comment. `{ "body": "..." }` (HTML/rich text
  allowed, sanitized server-side same as the UI's editor). Attributed to whichever admin
  generated the API key.
- `GET /timesheets?status=&from=&to=&limit=50` — list timesheet entries.

Not yet supported: creating a timesheet entry via the public API (needs the same overlap/SLA
logic the authenticated endpoint owns — see [docs/ROADMAP.md](ROADMAP.md)).

Rate limit: 120 requests/minute per IP (separate from the UI's own rate limits).

### Granular scopes (attendance)

On top of `READ`/`WRITE`, a key can carry **granular scopes**, ticked when it is generated:

| Scope | Can do |
|---|---|
| `attendance:read` | `GET /attendance`, `GET /holidays` |
| `attendance:write` | `POST /attendance/punches` |
| `leave:read` | `GET /leave-requests` (V17 Phase B) |
| `leave:write` | `POST /leave-requests` |

`READ`/`WRITE` never imply them: every key issued before they existed has **no attendance access**,
and a `WRITE` key calling an attendance route gets `403` naming the missing scope. The attendance
routes also need the Attendance module switched on and the plan's **attendance integrations**
entitlement (Enterprise); otherwise `403`.

### Attendance endpoints

All punches, from any source, go through one ingest pipeline: dedupe on `(source, externalRef)`,
the person matched among **active** users, the work date taken in **the person's own timezone**,
and conflicts settled by source priority (Workspace Settings → Attendance & Leave → Sources &
integrations). The loser is kept in the admin delivery log, never dropped.

- `POST /attendance/punches` *(attendance:write)* — one punch object, or an array of up to 500.
  ```json
  { "email": "ana@acme.com", "punchInAt": "2026-11-23T09:02:00+05:30", "punchOutAt": null,
    "externalRef": "door-7-evt-88123", "location": { "lat": 12.97, "lng": 77.59, "accuracyM": 20 } }
  ```
  Identify the person with exactly one of `email`, `employeeCode`, `externalId` (the SCIM id).
  `punchInAt`/`punchOutAt` must be ISO-8601 **with a zone** (`Z` or `±hh:mm`) — a bare local time
  is refused. `externalRef` is **required** (it is the idempotency key). Optional `?sourceId=` ties
  the punches to an enabled source of kind API, so its priority applies.

  A single object answers `202` with one result; an array answers `207` with
  `{ "results": [ { "index": 0, "status": "RECEIVED", "eventId": "..." }, ... ] }`. `status` is
  `RECEIVED`, `DUPLICATE` (that `externalRef` was already received) or `REJECTED` (with `error`).
  **An unknown person is also `RECEIVED`** — the API never confirms who works here; unmatched punches
  wait in the admin delivery log, where they can be replayed once the person's identifier is fixed.
- `GET /attendance?from=YYYY-MM-DD&to=YYYY-MM-DD&employee=&limit=500` *(attendance:read)* — one
  row per person per day (`workDate`, `punchInAt`, `punchOutAt`, `source`, source name, person's
  name/email/employeeCode). Range up to 93 days; `employee` is an email or employee code. Raw
  evidence (coordinates, IP, user agent) is never returned.
- `GET /holidays?from=YYYY-MM-DD&to=YYYY-MM-DD` *(attendance:read)* — holidays in every calendar,
  with the calendar's name and whether it is the workspace default. Range up to 93 days.
- `GET /attendance/payroll?month=YYYY-MM&employee=&format=csv` *(attendance:read, 7.0.0)* — the
  monthly payroll report, one row per counted person: `workingDays` (scheduled days minus the
  person's holidays), `holidays`, `present`, `absent` (a working day that is over with no punch and
  no leave; a day with half a day of leave and no punch counts 0.5; only counted while attendance is on), `leave` (days by type code, working days only,
  halves as 0.5), `paidLeave`, `unpaidLeave` (LOP: types with `isPaid: false`), `compOffTaken`,
  `compOffEarned`, `loggedHours` (timesheets not rejected or deleted). The response also carries
  `leaveTypes`, `leaveYear` and `leaveYearClosed`. Each row has its own `leaveYearClosed`: true once that leave
  year has ended or the year-end rollover has settled THAT person's balances (the CSV's "Leave year closed" column is
  per row). The report-level flag is true only when every row is closed; treat that month as final. `format=csv` returns the same as a
  CSV (UTF-8 BOM, CRLF, a column per leave type, a formula-looking cell prefixed with `'`). Never a
  reason, note or location. While overtime is on (7.0.0) each row also has `overtimeHours` and the report
  `overtime: { basis: "APPROVED" | "COMPUTED" }` (approved claim hours when claims need approval, else the
  computed hours; a week counts in the month its Monday falls in), and the CSV gains an `Overtime hours`
  column before `Leave year closed`. With overtime off both are absent.

### Signed attendance webhook (devices, HRMS)

For a biometric terminal or an HRMS that pushes punches. Create a **webhook source** in Workspace
Settings → Attendance & Leave → Sources & integrations; it shows the URL and a signing secret
(`whsec_...`) **once** — rotate it to get a new one. The secret is stored encrypted, never in plain
text, and never shown again.

```
POST <your-workspace-url>/api/integrations/attendance/<sourceId>
Content-Type: application/json
X-TimeSphere-Timestamp: 1795430400            (unix seconds)
X-TimeSphere-Event-Id: <unique id per delivery>
X-TimeSphere-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<event id>.<raw body>")>
```

The event id is part of the signed bytes, so a captured delivery cannot be replayed under a fresh
id. Node example:

```js
const signature = "sha256=" + crypto.createHmac("sha256", secret).update(`${timestamp}.${eventId}.${rawBody}`).digest("hex");
```

Body: one punch or an array of up to 500, same fields as the API, except the person may also be
sent as `identifier`, read by the source's **match field** (email, employee code or external id).
Without an `externalRef`, the event id (plus `#index` in an array) is the idempotency key.

| Response | Meaning |
|---|---|
| `202` | Verified; per-item `results` as above (`RECEIVED` / `DUPLICATE` / `REJECTED`). |
| `200 { "duplicate": true }` | That `X-TimeSphere-Event-Id` was already delivered. |
| `400` | No event id, or the body is not JSON. |
| `401` | Missing/invalid signature, or a timestamp more than **5 minutes** from server time. |
| `404` | Unknown source, disabled source, or the module/plan is off — all identical. |
| `413` | Body over 512 KB or more than 500 punches. |

Signature compare is constant-time; the timestamp is inside the signed bytes, so a captured
delivery cannot be refreshed. Rate limit: 120 requests/minute per IP. **Send test event** in
settings signs a test delivery server-side and runs it through the same handler: it is verified
and logged (marked *test*) and never creates attendance.

### Weekly roster

Under `/api/attendance/roster`, for any signed-in employee; what is allowed follows from who reports to whom. Off until
switched on (Workspace settings > Attendance & Leave > Roster).

- `GET /status`, `/my?week=`, `/teams`, `/board?managerId=&week=`, `/swap-options?date=`, `/swaps?scope=`.
- `PUT /board` (the draft), `PUT /needs`, `POST /board/publish`, `/board/discard`, `/board/clear`: whoever plans the team.
- `POST /swaps`, then `POST /swaps/:id/answer` (the colleague), `/decide` (the manager or HR) and `/withdraw`.

### Attendance (signed-in app): team, timeline, history, analytics

These are the routes behind the Attendance page. They use the normal session cookie / bearer token
(not the public API keys above) and every one is refused when the workspace has attendance off or
its plan lacks it. Dates are `YYYY-MM-DD`.

- `GET /api/attendance/me/today` — the caller's day: status, punch (if any) and what the punch-in
  prompt should do.
- `POST /api/attendance/punch-in` — `{ lat?, lng?, accuracyM?, consentAccepted?, verificationId? }`.
  `201` when it created the punch, `200` when one already existed (from any source).
- `GET /api/attendance/team/today?date=&search=&status=&source=&managerId=&page=1&pageSize=25` — one
  day for the people the caller may see: managers get their direct reports, admins and super admins
  everyone. Each row carries status, punch time, source, location/face result where collected,
  timesheet status, missed-day reason and reminders sent. `pageSize` is at most 100.
- `GET /api/attendance/team/:userId/timeline?from=&to=` — one person's events (login, punch,
  timesheet create/update, reason, reminder emails). Same visibility rule; at most 31 days.
- `GET /api/attendance/me/history?from=&to=` — the caller's own days; at most 93 days.
- `GET /api/attendance/day-grid?from=&to=` (7.0.0) — every visible person's day over at most 93 days,
  for the Home dashboard's logging grid and timeline and the Reports summary. People scope is the
  dashboard's (`users:manage` → everyone; anyone else → themselves and their direct reports). Each
  day is `{status, holidayName?, leaveTypeCode?, leaveTypeName?, halfDay?}` with `status` one of
  WEEKEND, HOLIDAY, LEAVE, PRESENT, ABSENT, PENDING; each person also carries a `summary` (working
  days, holidays, leave days by type, present and absent days, logged hours). No leave reason, note or
  coordinate is ever returned. With Attendance and Leave both off (or not in the plan) the answer is
  `{"enabled": false}` rather than a 403; with Leave on and Attendance off a working day is never
  PRESENT or ABSENT.
- `GET /api/attendance/analytics/me|team|org?from=&to=` — aggregates. `team` is scoped like the team
  screen; `org` is for admins and super admins. `from` and `to` are optional together (default: the
  last 30 days ending today); at most 180 days. Groups under the minimum size are suppressed
  (k-anonymity), and raw GPS, face data and other people's free text are never returned.
- `GET /api/attendance/analytics/me|team|org/insights?from=&to=` — `{ audience, range, aiStatus,
  insights[] }`: rule-based insights always, plus AI suggestions when the plan includes them and the
  audience is enabled in settings. AI output is cached per audience for the configured frequency.
- `POST /api/attendance/analytics/me|team|org/insights/:insightId/dismiss?from=&to=` (7.0.0) — `204`.
  The suggestion stays dismissed for this person, audience and range (stored, not per browser).
- `GET /api/attendance/team/today` (7.0.0) also returns `late`: how many people in scope punched in
  after the expected start (counted server-side over everyone in scope, not just the page), or `null`
  when lateness is off.
- `GET /api/attendance/me/holidays?from=&to=` — the caller's calendar (own, else the default). 7.0.0:
  `{ calendar, from, to, holidays: [{ id, date, name, isOptional, optedIn }], maxOptionalPerYear,
  optionalTakenByYear: { "2026": 1 } }`.
- `PUT /api/attendance/me/optional-holidays/:holidayId` / `DELETE` the same (7.0.0) — opt into or out
  of an optional holiday. An optional holiday counts as a day off (expected hours, the dashboard grid,
  missed-day reasons) only for people who opted in. `422 HOLIDAY_NOT_OPTIONAL`, `409 HOLIDAY_PASSED`,
  `409 OPTIONAL_HOLIDAY_LIMIT` at the calendar's yearly cap.

Configuration for a super admin, or an HR Admin holding `hr:config` (`403` for anyone else), lives under `/api/attendance/admin`.
The AI fields (`aiInsightsSelf`, `aiInsightsManager`, `aiInsightsOrg`, `aiInsightsFrequency`, `aiAttendanceSummaryEnabled`) change
only for a super admin: from an HR Admin a changed value is `403 SETTING_SUPER_ADMIN_ONLY`, an unchanged one is accepted. The same
holds for the switches that decide whether a request is checked, and by whom: `wfhRequiresApproval`, `overtimeRequireApproval`,
`trustExternalApprovals` and `leaveApprovalFallback`; for a leave type without approval (`requiresApproval: false` on create, switching
it off, enabling such a type, or changing anything on it but its name, colour, order, or switching it off or approval on); and for switching `payrollLockEnabled` off.
`GET /people` (`{ items: [{ id, name }] }`) feeds the tab's person pickers. Routes:
`GET|PUT /settings`; `GET|POST /calendars`, `PUT|DELETE /calendars/:id` (7.0.0: `maxOptionalPerYear`,
a whole number 0–366 or `null` for no limit — optional holidays one person may take per calendar year); holidays at
`POST /calendars/:id/holidays` and `PUT|DELETE /calendars/:id/holidays/:holidayId`;
`GET|POST /missed-reasons`, `PUT|DELETE /missed-reasons/:id`. Sources and integrations (super admin only) are under
`/api/attendance/admin/integrations`: `GET|POST /sources`, `DELETE /sources/:id`,
`POST /sources/:id/rotate-secret`, `POST /sources/:id/test`, `GET /events` (delivery log),
`POST /events/:id/replay`, and `POST /import/preview` then `POST /import/commit` for CSV.

### Missed-day reason (timesheet create)

When **Attendance & Leave → Require a reason for missed days** is on (and the plan includes
attendance), the FIRST entry a person creates for a past working day with no entries — not a
weekend per the workspace's working days, not a holiday in their calendar — must carry a reason.
It applies to every create path (`POST /api/timesheets/draft|submit[-with-files]`, the MCP
`log_timesheet_entry` tool, the in-app assistant). There is no approval; it is asked once per day.

Body fields: `missedReasonCode` (an enabled reason code) and `missedReasonNote` (required when that
reason is marked *requires note*, e.g. `OTHER`). Without them the create is refused:

```json
422 { "message": "...", "code": "MISSED_DAY_REASON_REQUIRED",
      "details": { "field": "missedReasonCode", "workDate": "2026-11-17",
                   "options": [{ "code": "SICK", "label": "Sick", "requiresNote": false }] } }
```

`MISSED_DAY_REASON_INVALID` (same shape) means the code is not enabled or the note is missing.
Signed-in clients can ask ahead: `GET /api/attendance/missed-reasons/options` and
`GET /api/attendance/missed-reasons/check?date=YYYY-MM-DD` → `{ date, required, options }`.

### Leave (V17 Phase B)

Leave runs when **Attendance & Leave → Leave** is switched on (`GlobalAttendanceSettings.leaveEnabled`)
AND the plan includes **leave management** (Enterprise). Otherwise every route below answers `403`
naming which half is off — except `GET /api/leave/status`, which always answers `200
{ enabled, leaveYearStartMonth }`. Leave is independent of the attendance toggle.

**The model.** A *leave type* (`PL`, `CL`, `SL` are seeded, all disabled) has an annual quota, an
accrual rule (`YEARLY_UPFRONT` or `MONTHLY_PRORATA`), a carry-forward cap, `allowHalfDay`,
`isPaid`, `requiresApproval`, `requiresDocumentAfterDays` and `allowNegative`. The **balance is
never stored**: it is the sum of ledger rows (`ACCRUAL`, `CARRY_FORWARD`, `DEBIT`,
`CREDIT_REVERSAL`, `ADJUSTMENT`, `EXPIRY`) for a person, type and *leave year* (named by the year
it starts in; `leaveYearStartMonth` 1 = January, 4 = April). A request's `days` are computed by the
server — working days in the span, minus the person's holidays, a half counting 0.5 — and a `days`
field in a body is refused. One request may not span more than 93 days or cross a leave year.

**Who decides.** The person's manager (`User.managerId`, captured as `approverId`) while that manager
is an active account; otherwise the admin pool — any ADMIN or SUPER_ADMIN, or SUPER_ADMIN only when
`leaveApprovalFallback` is `SUPER_ADMINS`. A SUPER_ADMIN may decide any request; when it was not
theirs it is marked `overriddenBySuperAdmin` and audited. Nobody decides their own request,
whichever role they switched into; the one exception is a SUPER_ADMIN while no other active account
could decide it (an override; people who hold a deciding role but act as another one count). That decision has its own audit action
(`leave.self_decided`, `compoff.self_decided`, `attendance.overtime_self_decided`, `attendance.regularization_self_decided`,
`attendance.wfh_self_decided`, `attendance.late_mark_self_decided`), the other administrators and HR admins get an in-app notice, and the
request is listed in the person's own queue with `soleDecider: true`. An unknown id and somebody else's request get the **same** `403`.

**Concurrency.** A decision is a conditional update (`PENDING` → decided) in the same transaction
as the `DEBIT`, whose idempotency key `DEBIT:<requestId>` is unique in the database: a double click
or two approvers at once produce exactly one debit and one `409 LEAVE_ALREADY_DECIDED`.

#### Signed-in routes (`/api/leave`)

| Route | Who | Body / query → response |
|---|---|---|
| `GET /status` | anyone | `{ enabled, leaveYearStartMonth }` |
| `GET /types` | anyone | `{ items: LeaveType[] }` (enabled only) |
| `GET /me/ledger?year=` | self | `{ leaveYear, items: [ledger row + label] }` — `label` is a readable name for the row ("Leave taken", "Comp-off credit", "Comp-off expired", "Adjustment", …) |
| `GET /me/balances?year=` | self | `{ leaveYear, from, to, yearStartMonth, balances: [{ leaveType, balance, accrued, carriedForward, used, adjusted, expired, pending, available, projectedYearEnd, expiringAtYearEnd }] }` |
| `GET /me/ledger?year=` | self | `{ leaveYear, items: [{ id, leaveType: { code, name }, delta, kind, reason, refRequestId, createdAt }] }` |
| `GET /me/requests?status=&year=` | self | `{ items: LeaveRequest[] }` |
| `GET /me/requests/:id` | self | `LeaveRequest` (404 for anyone else's) |
| `POST /me/requests` | self | JSON or multipart (`document` = supporting file): `{ leaveTypeId \| leaveTypeCode, startDate, endDate, startHalf?, endHalf?, reason? }` → `201 { request: LeaveRequest, autoApproved }` |
| `POST /me/requests/:id/cancel` | self; SUPER_ADMIN any | `{ comment? }` → `LeaveRequest`. Pending: cancelled. Approved and not started: cancelled with a `CREDIT_REVERSAL`. Started: SUPER_ADMIN only. 7.0.0: cancelling SOMEONE ELSE's request needs a `comment` of 5–500 characters after trimming (`422 LEAVE_CANCEL_COMMENT_REQUIRED` otherwise, same limits as `admin-cancel`); the person is told it and it is audited. Your own needs none. In the app: Attendance → Team → Team calendar → Cancel someone's approved leave. |
| `POST /requests/:id/admin-cancel` | SUPER_ADMIN only (403 for anyone else) | `{ reason }` (5–500 chars, trimmed; `422 REVOKE_REASON_REQUIRED`) → `LeaveRequest`. APPROVED requests only (`409 LEAVE_NOT_APPROVED`), started or not; `404` for an unknown id. Goes through the same cancel path: status `CANCELLED`, a `CREDIT_REVERSAL` restores the balance, the days free up for timesheets again. Records `cancelledById` + `cancelReason`, audits `leave.cancelled` with `{ targetUserId, before, after, comment }`, and tells the person in-app. |
| `GET /me/expected-hours?from=&to=` | self | `{ from, to, workingDays, holidays, leaveDays, expectedDays, dailyHours, expectedHours }`. 403 unless attendance or leave is on (toggle + plan). |
| `GET /me/preview?typeId=&start=&end=&startHalf=&endHalf=` | self | Read-only mirror of apply: `{ ok, problems: [{ code, message }], days, excluded: [{ date, reason: WEEKEND|HOLIDAY, label }], balanceBefore, balanceAfter, allowNegative, overlap, documentRequired, requiresApproval, approver }`. Writes nothing. |
| `GET /inbox?scope=mine\|all&status=PENDING\|APPROVED\|REJECTED\|CANCELLED\|ALL&page=&pageSize=` | approvers (`all`: SUPER_ADMIN) | `{ total, page, pageSize, items: LeaveRequest[] }` |
| `POST /inbox/:id/decision` | approver | `{ decision: "APPROVE" \| "REJECT", note? }` (note required to reject) → `LeaveRequest` |
| `POST /inbox/bulk-decision` | approver | `{ ids: string[≤50], decision, note? }` (requester notifications are sent in the background) → `207 { results: [{ id, ok, status?, error?, httpStatus? }] }` |
| `GET /team?from=&to=&managerId=` | managers, team leads, admins | `{ from, to, items }` — approved + pending leave of the people Team Activity shows them, without reason, note or document |

`LeaveRequest` = `{ id, user?, leaveType: { id, code, name, colour, isPaid }, startDate, endDate,
startHalf, endHalf, days, leaveYear, reason, status, attachment: { name, mimeType, size, url } | null,
approverId, decidedById, decidedAt, decisionNote, overriddenBySuperAdmin, cancelledAt, cancelledById,
cancelReason, source, externalRef, createdAt }` (`cancelReason` is private like `reason`; the person's own
rows also carry `cancelledByName`). Halves: a one-day request is `FULL`, `FIRST_HALF` or `SECOND_HALF`; a
longer one may start `SECOND_HALF` and end `FIRST_HALF`.

Errors carry a `code`: `LEAVE_TYPE_UNAVAILABLE`, `LEAVE_INVALID_SPAN`, `LEAVE_OUT_OF_RANGE`
(more than 60 days back, 366 ahead, or 93 long), `LEAVE_CROSSES_YEAR`, `LEAVE_NO_WORKING_DAYS`,
`LEAVE_DOCUMENT_REQUIRED` (`details.afterDays`), `LEAVE_OVERLAP` (`details.requestId`; the two
halves of one day do not overlap), `LEAVE_INSUFFICIENT_BALANCE` (`details.available`,
`details.requested`), `LEAVE_ALREADY_DECIDED`, `LEAVE_NOT_CANCELLABLE`.

Configuration for a super admin, or an HR Admin holding `hr:config`, under `/api/leave/admin` (reads need no entitlement; writes need the
plan): `GET|PUT /settings` (`{ leaveEnabled, leaveYearStartMonth, trustExternalApprovals,
leaveApprovalFallback }` — switching on needs at least one enabled type; `leaveYearStartMonth` is
refused with 409 `LEAVE_YEAR_LOCKED` once any balance-ledger row or leave request exists, and GET
also returns `leaveYearLocked` / `leaveYearLockedMessage`), `GET|POST /types`,
`PUT /types/:id` (no delete: disable instead), `POST /adjustments` (`{ userId, leaveTypeId,
leaveYear?, delta, reason }`; your own balance is `403 LEAVE_ADJUST_SELF`, except for a super admin with no other active super admin or HR Admin, audited as
`leave.own_balance_adjusted`), and, for a super admin only,
`GET /balances/:userId?year=` (balances plus the ledger) and `POST /accrual/run` (posts what is due now; idempotent).

**Accrual** runs nightly (02:20): every slot due this leave year and not yet posted, keyed
`ACCRUAL:<user>:<type>:<YYYY-MM>` so re-runs write nothing; a joiner accrues from their joining
month. On the first run of a new leave year the closing balance is settled: up to
`carryForwardMax` carries (`CARRY_FORWARD`), the rest lapses (`EXPIRY`); a negative balance carries
in full. Balances shown to people include accrual that is due but not yet posted.

**Expected hours** = (working days − holidays − leave days) × weekly capacity ÷ working days per
week, a half day of leave counting 0.5. The capacity board, the dashboard capacity widget and the
utilisation report now subtract approved leave and holidays from what is available — per day, the
larger of an `isTimeOff` booking and the leave, never both.

**Notifications.** `leave.requested` (to the approver, or every pool member) and `leave.decided`
(to the requester) go through the normal pipeline: their own Email channels rows, role mutes and
EmailLog, templates `leave.requested` / `leave.decided`.

#### Public API (`leave:read`, `leave:write`)

Granular scopes like the attendance ones — `READ`/`WRITE` never imply them — and the routes also
need the plan's attendance integrations.

- `POST /leave-requests` *(leave:write)* — one object or an array of up to 500 (`207`):
  `{ email | employeeCode | externalId | identifier, leaveType: "PL", startDate, endDate,
  startHalf?, endHalf?, status?: "PENDING" | "APPROVED" | "CANCELLED", externalRef, reason? }`.
  Each item answers `{ status: "RECEIVED" | "DUPLICATE" | "REJECTED", requestId, leaveStatus?,
  error? }`. `externalRef` is the idempotency key (per API key). `APPROVED` is recorded as approved
  (and debited) only when **Trust approvals from external systems** is on; otherwise the request
  lands `PENDING` with the normal approver. `CANCELLED` with a known `externalRef` cancels it
  (reversing the debit). External items skip the balance and document checks — the HRMS owns those.
- `GET /leave-requests?from=&to=&employee=&status=&limit=500` *(leave:read)* — requests overlapping
  the range (at most 366 days): person, type, dates, halves, days, status, source. Never the reason.

The signed attendance webhook (above) accepts leave items too: add `"kind": "leave"` to an item with
the same fields, and the source's match field applies when only `identifier` is sent.

#### Shifts (7.0.0)

A super admin, or an HR Admin holding `hr:config`, under `/api/attendance/admin` (writes need the `attendanceEnabled` plan):

- `GET /shifts` — `{ shifts, assignments }`.
- `POST /shifts`, `PUT /shifts/:id` — `{ name, startMinute, endMinute, breakMinutes, workingDays }`; minutes are
  0-1439 from local midnight, `endMinute <= startMinute` means the shift crosses midnight, equal is a 422.
  `409` on a duplicate name. `DELETE /shifts/:id` removes it and its assignments.
- `POST /shift-assignments` — `{ shiftId, userId | managerId, effectiveFrom, effectiveTo? }` (exactly one of
  `userId` or `managerId`; `managerId` means everyone reporting to that manager). `DELETE /shift-assignments/:id`.

Resolution: the person's own assignment covering the date, else their manager's team assignment; newest
`effectiveFrom` wins; none = the workspace day. A night shift's work date is the day it starts (the split is the
middle of the off-shift gap), for every ingest source. `GET /api/attendance/me/today` returns `shift`
(`{ id, name, startMinute, endMinute, breakMinutes, workingDays, crossesMidnight, expectedMinutes }` or null) and,
with lateness on, `expectedStartMinute` is the shift start.

#### Attendance corrections (7.0.0)

Off until `regularizationEnabled` is on (and attendance is on). Any signed-in person, under `/api/attendance`:

- `POST /regularizations` — `{ workDate, punchInAt, punchOutAt?, reason }`. Times are ISO-8601 instants with a zone.
  `workDate` must be before the person's today and within `regularizationMaxDaysBack` (422
  `REGULARIZATION_OUT_OF_RANGE`); the punch-in must fall on that work date by the same (shift-aware) rule ingest
  uses, punch-out after punch-in and within 24 hours (422 `REGULARIZATION_INVALID_PUNCH`). One pending request per
  day (409 `REGULARIZATION_DUPLICATE`); at most `regularizationMonthlyCap` pending + approved per calendar month of
  the corrected day (422 `REGULARIZATION_CAP`).
- `GET /regularizations/me` — `{ items }`, newest day first. `POST /regularizations/:id/cancel` — pending only.
- `GET /regularizations/inbox` — `{ total, items }`: requests the caller may decide (the leave rule: the manager,
  the admin pool when there is none, an active delegate with `onBehalfOf`).
- `POST /regularizations/:id/decision` — `{ decision: APPROVE | REJECT, note? }` (note required to reject). `403`
  for anyone who may not decide, including for an unknown id; `409 REGULARIZATION_ALREADY_DECIDED` for the loser of
  a race. Approval writes through ingest with source `REGULARIZATION` and `externalRef` `REG:<id>`; the replaced
  punch is kept on the new event's `input.previous` and the old events become `SUPERSEDED`.
- `GET /regularizations/approved` — SUPER_ADMIN only (403 otherwise). APPROVED corrections whose day is in the last 90 days, newest first (max 200), with the requester's reason: `{ total, items }`. Feeds Attendance → Team → Approvals → Approved corrections.
- `POST /regularizations/:id/revoke` — SUPER_ADMIN only (403 otherwise). `{ reason }` (5–500, `422
  REVOKE_REASON_REQUIRED`). APPROVED only (`409 REGULARIZATION_NOT_APPROVED`), `404` for an unknown id. The request
  becomes `CANCELLED` with `cancelledById` / `cancelReason` (it no longer counts against the monthly cap) and the
  day's punch is voided. Audited `attendance.regularization_revoked`; the person is notified in-app.
- `POST /team/:userId/revoke` — SUPER_ADMIN only. `{ workDate: YYYY-MM-DD, reason }`. Voids that day's
  `AttendanceRecord` (kept, never deleted: `voidedAt`, `voidedById`, `voidReason`); its `ACCEPTED` events become
  `SUPERSEDED`; an APPROVED correction for the day is cancelled too. `404` when there is no punch, `409
  ATTENDANCE_ALREADY_REVOKED` twice. Every read treats a voided record as "not punched", so the person can punch in
  (today) or file a correction (a past day); the next accepted punch takes the row over and clears the void.
  Audited `attendance.revoked` with `{ targetUserId, workDate, reason, before, after }`. `GET /me/history` days
  carry `revoked: { at, byName, reason } | null`.

Rows carry `originalPunchInAt` / `originalPunchOutAt` (the punch when the request was made). `reason` and
`decisionNote` reach only the requester and the deciders. Settings: `regularizationEnabled` (false),
`regularizationMaxDaysBack` (7, 1-60), `regularizationMonthlyCap` (3, 1-31) on `PUT /api/attendance/admin/settings`.

#### Work sites (7.0.0)

A super admin, or an HR Admin holding `hr:config`, under `/api/attendance/admin` (writes need the `attendanceEnabled` plan):

- `GET /sites` — `{ sites: [{ id, name, latitude, longitude, radiusM, enabled }] }`.
- `POST /sites`, `PUT /sites/:id` — `{ name, latitude, longitude, radiusM, enabled? }`; numbers only (latitude
  -90..90, longitude -180..180, radius 25-50000 whole metres). `409` on a duplicate name. `DELETE /sites/:id`
  (`409 SITE_RULE_NEEDS_SITE` when it is the last enabled site and a rule is on).
- `PUT /settings` accepts `requireSite`: `OFF` (default), `BLOCK`, `ALLOW_FLAGGED`. Anything but `OFF` needs
  location on (`409 SITE_RULE_NEEDS_LOCATION`) and an enabled site (`409 SITE_RULE_NEEDS_SITE`).

Every punch with a location, from any source, stores `siteLabel`: `"At <name>"` for the nearest site whose radius
contains it (haversine distance; the boundary counts), `"Outside work sites"`, or null when there are no sites or no
location. Web punch-in under `BLOCK` outside every site (or without a location) is `422 OUTSIDE_WORK_SITES`; under
`ALLOW_FLAGGED` it is recorded with `siteFlagged: true`. The MCP `punch_in` tool cannot carry a location, so it is treated
the same way: `403 OUTSIDE_WORK_SITES` under `BLOCK` and `siteFlagged: true` under `ALLOW_FLAGGED`, once a site is
enabled. Trusted integrations (devices, the public attendance API, webhooks, CSV import, the kiosk) are exempt from
the rule by design: an admin configured them, and they speak for a place rather than for a person choosing where to
punch from. Their punches are still labelled from any location they carry. The label is what person-facing reads return (`record.siteLabel`
on `/me/today`, `siteLabel` on `/me/history`, Team Activity's `location`); coordinates are never returned there.
`GET /api/attendance/analytics/org` gains `bySite: [{ label, people, suppressed, punches }]`, k-anonymous like
`bySource` (punches with no label group as `"No site label"`).

#### Overtime (7.0.0)

Off until `overtimeEnabled` is on (and attendance is on). Settings on `PUT /api/attendance/admin/settings`:
`overtimeEnabled` (false), `overtimeDailyThresholdHours` (0, 0-24), `overtimeWeeklyThresholdHours` (0, 0-168),
`overtimeRequireApproval` (false). `GET /api/attendance/me/today` gains `overtime: { enabled: true,
requireApproval }` (absent while off).

Expected hours per day are the person's shift on that work date, else the workspace day (0 on a weekend, holiday or
full-day leave; half on a half day); worked hours are timesheet hours on the work date (not rejected or deleted). A
day's overtime is `max(0, worked − expected − dailyThreshold)`; a week's (ISO, Monday `weekStart`) is the larger of
the days' sum and `max(0, Σworked − Σexpected − weeklyThreshold)`, never both. Any signed-in person, under
`/api/attendance`:

- `GET /overtime/me?from=&to=` (at most 26 weeks) — `{ requireApproval, thresholds, totalHours, weeks: [{ weekStart,
  workedHours, expectedHours, dailyOvertime, weeklyOvertime, overtimeHours, days, claim }] }`.
- With `overtimeRequireApproval` on (otherwise `403`): `POST /overtime/claims` — `{ weekStart }` (a Monday, the week
  over, at most 60 days back: 422 `OVERTIME_OUT_OF_RANGE`; 422 `OVERTIME_NONE` with nothing to claim; 409
  `OVERTIME_DUPLICATE` while one is pending or approved). Hours are computed by the server. `GET /overtime/claims/me`;
  `POST /overtime/claims/:id/cancel` (pending only); `GET /overtime/claims/inbox` — `{ total, items }`, the leave
  decision rule including delegates (`onBehalfOf`); `POST /overtime/claims/:id/decision` — `{ decision, note? }`
  (note required to reject), `403` for anyone who may not decide including an unknown id, `409
  OVERTIME_ALREADY_DECIDED` for the loser of a race. Claims carry no reason text.

Analytics (`/api/attendance/analytics/me|team|org`) gain `overtime` while it is on: `{ audience: "me", basis,
hours }`, or for team/org `{ basis, people, suppressed, totalHours, averagePerPerson, peopleWithOvertime }` with the
figures null below `minGroupSize`. There is no per-person overtime list.

#### Leave policies per employment type or site (7.0.0)

- `PATCH /api/users/:id` accepts `employmentType` (`FULL_TIME | PART_TIME | CONTRACT | INTERN | null`) and `siteId`
  (an `AttendanceSite` id or null; 422 for an unknown site).
- Leave types (`POST|PUT /api/leave/admin/types`) and holiday calendars (`POST|PUT
  /api/attendance/admin/calendars`) accept `scopeEmploymentTypes` and `scopeSiteIds` (arrays; empty or null =
  everyone on that axis). Types return both as arrays.
- A person in scope only when every restricted axis contains their value. `GET /api/leave/types` and balances list
  only the caller's in-scope types; apply and preview of an out-of-scope type are `422 LEAVE_TYPE_OUT_OF_SCOPE`; the
  accrual run skips out-of-scope people.
- Holiday calendar precedence everywhere holidays are read: the person's own `holidayCalendarId`, then a scoped
  calendar matching them (a site match first), then the default.

#### Gender-restricted leave types (7.6)

- `PATCH /api/users/:id` accepts `gender` (`FEMALE | MALE | OTHER | null`; null = not recorded). The user CSV has a
  `Gender` column (aliases `Sex`; values also `F`, `M`, `Woman`, `Man`). Gender is omitted from every user read by
  default (like `dateOfBirth`): only `GET /api/users/paged`, `GET /api/users/export.csv` and the PATCH response carry
  it, all behind `USERS_MANAGE`.
- Leave types accept `scopeGenders` (array of the same values; empty or null = everyone) and return it as an array.
  Maternity is `["FEMALE"]`, paternity `["MALE"]`. It is a third scope axis: someone whose gender is not recorded is
  out of scope, so lists, balances, apply/preview (`422 LEAVE_TYPE_OUT_OF_SCOPE`), accrual and the liability report
  leave the type out for them. Holiday calendars have no gender axis. The policy export/import carries the field.
- Leave types also accept `grantedPerEvent` (boolean, default false) for maternity, paternity or bereavement leave:
  the lapse forecast, the liability report, the at-risk list and the lapse reminders leave such a type out (it is not
  an annual allowance). Balances, apply and accrual are unchanged.

#### Work from home (7.6, `/api/attendance/wfh`)

Needs attendance on, `wfhEnabled` and the plan's `hrPoliciesEnabled` (403 otherwise). Quota per quarter
(`wfhDaysPerQuarter`) for the work modes in `wfhWorkModes`; working days only; no overlap with leave or another
request.

| Route | Who | What |
| --- | --- | --- |
| `GET /me` | anyone | The caller's quarter: quota, used, remaining, eligibility, their requests. |
| `POST /me` | anyone | `{ startDate, endDate, reason? }` → a request (PENDING, or APPROVED when approval is off). Over quota: refused, or flagged with `wfhOverQuotaRule: ALLOW_FLAGGED`. |
| `POST /me/:id/cancel` | the requester | A pending request, or an approved one that has not started (else `409 WFH_NOT_CANCELLABLE`). |
| `GET /inbox` | approvers | Pending requests the caller may decide. |
| `POST /inbox/:id/decision` | approvers | `{ decision: APPROVE \| REJECT, note? }` (a rejection needs a note). |
| `GET /requests?quarter=&userId=` | ADMIN, SUPER_ADMIN | The quarter's open (PENDING or APPROVED) requests with ids and reasons, so one can be cancelled. |
| `POST /:id/admin-cancel` | ADMIN, SUPER_ADMIN | `{ reason }` (3–500 chars) → `CANCELLED`; a PENDING or APPROVED request only (409 otherwise); emails the person (`hr.wfh_cancelled`). |
| `GET /team?from=&to=` | managers and up | Days people work from home in their scope (status only, no reason); at most 93 days. |
| `GET /report?quarter=` | ADMIN, SUPER_ADMIN | Per person: approved, pending, remaining, over quota. |

#### Import & export (7.6, `/api/attendance/transfer`)

SUPER_ADMIN only (403 otherwise). Datasets: `policy` (JSON, format `timesphere-hr-policy`), `holidays`,
`leave-balances`, `leave-records`, `wfh`, `optional-holidays` (CSV) and `attendance` (export only). Columns and rules:
`apps/api/src/services/data-transfer.service.ts`.

| Route | What |
| --- | --- |
| `GET /:dataset/export?from=&to=` | A CSV (or the policy JSON) download. `from`/`to` apply to the ranged datasets (at most 400 days). |
| `POST /:dataset/preview` | `{ content }` → a dry run: `{ dataset, dryRun: true, rows: [{ line, subject, action, detail, errors }], counts, notes }`. Writes nothing. |
| `POST /:dataset/apply` | The same checks, then the writes. Audited `hr.transfer_imported` with counts only. |
| `POST /policy/ai-draft` | Draft the policy file from a policy document with the workspace AI. See below. |

`POST /api/attendance/transfer/policy/ai-draft` (HR policies, item 7) — multipart: `file` (PDF, DOCX, TXT or MD, at
most 15 MB) and `mode` (`quick` or `careful`; anything else is `422`). It **writes nothing**: apply the draft later
with `POST /policy/preview` and `POST /policy/apply`. Gates, in order: super admin; the plan's `attendanceEnabled`,
`leaveManagementEnabled` and `hrPoliciesEnabled` (403); the workspace AI master switch, the plan's AI budget and a
configured provider (403 / 402 / 503). These gates run **before** the upload is read, so a refused workspace never
has its file buffered; the mode is checked after. AI rate limit: 20 requests a minute per user. The form takes one
file and at most four small fields; more, or a field over 1 KB, is `422` (a file over 15 MB is `413`). A client that
disconnects stops the reading before the next AI call (`499`, nothing audited).

- PDF and DOCX files are read in a separate worker thread with a capped heap and a 20-second deadline; a PDF is read
  for at most 300 pages. A DOCX whose zip declares an entry over 20 MB, over 50 MB in all, or compression over 100:1
  is refused before anything is decompressed. Either case, or a worker that runs out of memory, is `422` "This file
  could not be read: it is too large or too complex to process. …"; a corrupt or password-protected file is `422`
  "Could not read that file — it may be corrupted or password-protected." Requirements Studio's document import
  shares this extractor and these answers.
- A file with no readable text (a scanned PDF) is `422` "This file has no readable text (it may be a scanned image).
  Upload a text-based PDF or a Word file." Text up to 24,000 characters is read once; longer text is split on
  paragraphs into at most 4 readings, and beyond that the upload is `422` "This document is too long to read in one
  go. …". `502` when no reading could be parsed.
- The AI output is untrusted: only the policy keys listed in `hr-policy-ai-draft-prompt.ts` are kept, values are
  checked with the policy import's own schemas (numbers clamped to their ranges, codes upper-cased), lists are capped
  (50 leave types, 20 calendars, 200 holidays each). Every value's source sentence is matched against the document.
  A holiday is kept only when its sentence is in the document and states its day and month; otherwise it is listed
  as `"<name>: date not stated"` in `notFound`.
- Each source has a `status`. `confirmed`: the sentence is in the document (at least 20 characters, and 12 in each
  piece between ellipses) and states the value itself — the number as digits or a word up to thirty-one, the office
  start time, the leave year's month, the type's name, the holiday's date. `inferred`: the sentence is in the
  document but the value is a reading of it — a yes/no rule, a choice from a list, a figure the sentence does not
  write, or a field that borrows its leave type's general sentence. `unconfirmed`: no sentence, or one not in the
  document. `confirmed: boolean` stays for older clients (true only for `"confirmed"`). Inferred and unconfirmed
  values each add a warning, in both modes.
- **Defaults for new leave types only.** The model never fills `colour`, `enabled` or `sortOrder`. For a code this
  workspace does not have yet the server adds `colour: "primary"`, `enabled: true` and `sortOrder` after the existing
  types (highest + 10, + 20, …), with a warning naming the new codes. For a code that already exists the three keys
  are left out, and an absent key leaves the stored value unchanged on apply, so the draft never recolours, switches
  on or reorders an existing type. `draft` and `preview` already include this; clients need not fill them.
- Response:

```ts
{
  mode: "quick" | "careful";
  draft: {                                  // the policy file, ready for /policy/preview
    format: "timesphere-hr-policy"; version: 1;
    leaveTypes: Array<{ code: string; [field: string]: unknown }>;
    holidayCalendars: Array<{ name: string; maxOptionalPerYear?: number | null;
                              holidays: Array<{ date: string; name: string; isOptional: boolean }> }>;
    attendanceSettings: Record<string, unknown>;
    leaveSettings: Record<string, unknown>;
  };
  // One per value in the draft. Paths: leaveTypes[CL].annualQuota, holidayCalendars[Holidays 2026].holidays[2026-01-26],
  // holidayCalendars[Holidays 2026].maxOptionalPerYear, attendanceSettings.<key>, leaveSettings.<key>.
  sources: Array<{ path: string; quote: string | null; status: "confirmed" | "inferred" | "unconfirmed"; confirmed: boolean }>;
  notFound: string[];
  conflicts: Array<{ path: string; values: Array<{ value: unknown; quote: string | null }> }>; // parts disagreeing
  warnings: string[];
  preview: { dataset: "policy"; dryRun: true; rows: [...]; counts: {...}; notes: string[] }; // the policy dry run of draft
  chunks: number;                           // readings taken, 1-4
  truncated: false;
}
```

The file and its text are never stored. Audited `attendance.policy_ai_drafted` with `{ mode, fileType, bytes, chunks,
counts }` only (no text, no file name; the counts include `unconfirmed`, `inferred` and `newLeaveTypes`); the AI
usage log records token counts without the prompt or the answer.

#### Sandwich rule (7.0.0)

Leave types accept `sandwichRule` (false). When on, weekends and holidays fully enclosed between counted leave days
of the same request count as full days (edges never; a half day at an edge still encloses). The count is computed at
apply time and stored in `days`, so the debit, a reversal and settlement use it. `GET /api/leave/me/preview` gains
`sandwiched` (the counted dates) and leaves them out of `excluded`.

Payroll (`GET /api/leave/payroll`): while any leave type has `sandwichRule` on, the report carries
`sandwichRule: true`, each row `sandwichDays` (weekends / holidays debited by the rule, already included in `leave`,
`paidLeave` and `unpaidLeave`) and the CSV a `Sandwich days` column before `Leave year closed`. A request inside the
month counts its stored `days`; one straddling two months counts its in-month working days plus its in-month
enclosed days, never more than the stored count debited. Without the rule the shape is unchanged.

#### Scope site ids (7.0.0)

`scopeSiteIds` on `POST/PUT /api/leave/admin/types[/:id]` and `POST/PUT /api/attendance/admin/calendars[/:id]` must
name existing work sites: an unknown id is `422` with `code: "UNKNOWN_SITE"` and `details.siteIds`. Deleting a site
(`DELETE /api/attendance/admin/sites/:id`) removes its id from every scope in the same transaction; a list left empty
becomes `null` (everyone).

#### Kiosk / QR punch (7.0.0)

Off by default (`kioskEnabled` in `PUT /api/attendance/admin/settings`, and attendance on); the device and punch
calls answer `403 KIOSK_OFF` while off.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/api/attendance/admin/kiosks` | SUPER_ADMIN, HR_ADMIN | `{ items, enabled }`; never a token |
| POST | `/api/attendance/admin/kiosks` | SUPER_ADMIN, HR_ADMIN | `{ name, siteId? }` → `201 { kiosk, token }`; the token is shown once, only its SHA-256 is kept |
| PUT | `/api/attendance/admin/kiosks/:id` | SUPER_ADMIN, HR_ADMIN | `{ name?, siteId? }`; an unknown site is `422` |
| POST | `/api/attendance/admin/kiosks/:id/rotate` | SUPER_ADMIN, HR_ADMIN | new token and signing salt (the old token and its codes stop at once); un-revokes. A create or rotate by an HR admin is announced to the super admins in the app |
| POST | `/api/attendance/admin/kiosks/:id/revoke` | SUPER_ADMIN, HR_ADMIN | `204` |
| GET | `/api/attendance/kiosk/status` | signed in | `{ enabled }` |
| GET | `/api/attendance/kiosk/device/code` | the device (`X-Kiosk-Token` header) | `{ code, nonce, expiresAt, refreshInMs, kioskName, siteName }`; `401 KIOSK_UNAUTHORIZED` for an unknown or revoked token; 30/min per IP |
| GET | `/api/attendance/kiosk/device/code/used?nonce=` | the device (`X-Kiosk-Token` header) | `{ used }`: has the code on screen been used? The screen polls it every 3 s and fetches a fresh code once it has; 60/min per IP |
| POST | `/api/attendance/kiosk/punch` | signed in | `{ code, verificationId? }` → `201` punched, `200` already in today; 20/min per IP |

A code is `base64url({k: kioskId, w: window, n: nonce}).base64url(HMAC-SHA256)`; `window` counts 30-second steps
since the epoch and the key is derived from `ENCRYPTION_KEY`, the tenant's org id (from the Host), the kiosk id and
its salt. The punch refuses a bad signature or junk (`422 KIOSK_CODE_INVALID`), a window older than the previous one
(`422 KIOSK_CODE_EXPIRED`), a revoked kiosk (`422 KIOSK_REVOKED`) and a nonce anyone has already used
(`409 KIOSK_CODE_USED`): a code is single use across everyone (unique on kiosk and nonce), so a photographed or
forwarded code cannot punch a second person in. It is ingested with source `KIOSK` (ranked like `WEB`, no integrations plan needed), no
location, and `siteLabel` = the kiosk's site name: a kiosk punch satisfies `requireSite`. Face: when
`punchInFaceRequired` applies, send the `verificationId` of a `PUNCH_IN` face check, exactly as for the web punch;
`faceFailureRule` decides between refusing it and recording it flagged.

#### Birthdays and work anniversaries (7.0.0)

Off by default (`celebrationsEnabled` in `PUT /api/attendance/admin/settings`, and attendance or leave on).

- `GET /api/attendance/celebrations` → `{ enabled, from, to, items: [{ userId, name, avatarUrl, kind: "BIRTHDAY" |
  "ANNIVERSARY", monthDay: "MM-DD", date, years? }] }` for Monday to Sunday of this week. People: since V28, the
  whole workspace for every role: every counted person (active, not deleted, not an AI agent) who has not opted out.
  Never a year of birth; `years` only on anniversaries of at least one year. `{ enabled: false, items: [] }` while off.
- `GET /api/attendance/celebrations/me` → `{ enabled, dateOfBirth, joinDate, celebrationsOptOut }` (your own full
  date). `PUT` the same path with `{ dateOfBirth?: "YYYY-MM-DD" | null, celebrationsOptOut?: boolean }`.
- `PATCH /api/users/:id` accepts `joinDate` (USERS_MANAGE) and `dateOfBirth` (SUPER_ADMIN only, `403` otherwise).
  `GET /api/users/:id/celebrations` → `{ joinDate, celebrationsOptOut }`, plus `dateOfBirth` for a super admin.
- No other response carries `dateOfBirth`: the tenant Prisma client omits it unless a query selects it.
- `GET /api/attendance/celebrations/my-day` → `{ date, own: [{ kind, design: "candles" | "card" | "balloons" | "sky",
  variation: 0..11, years?, line, note, wishCount }], holiday }`, for the phone Home. `own` is the caller's own
  occasion of today (both when they fall on one day), and empty on every other day, while celebrations are off or after
  opting out. Nothing about anyone else: the design is worked out from the workspace and the date so that no two
  celebrants of a day share one, and it is never the design of the same occasion a year before. `note` is the stored
  celebration note, or a template; no AI call is made.

#### Welcome moments on the phone Home

- `GET /api/attendance/celebrations/my-day` → `{ date, own: [{ kind, design, variation, years?, line, note, wishCount }], holiday }`. `own`: the
  caller's own birthday or work anniversary today (the Celebrations page on, `ownDayWelcomeEnabled`, not opted out). `holiday`:
  `{ key, name, date, recipe } | null`, today's holiday of the caller's own calendar (Attendance or Leave on, `holidayWelcomeEnabled`), an
  optional one only when they took it. Nothing about anybody else, and no AI call. The route is open to every role: one that has lost
  Celebrations gets `own: []` and the holiday. `date` and `own` follow the server's time zone, like the Celebrations page; `holiday` the
  caller's own. A part that fails is left out and logged.
- A `recipe` is `{ scene, palette, motifs, motion, tone, greeting, line }` from the fixed lists in `packages/shared/src/welcome-moments.ts`, which
  also holds the designs that come with the app and the one check (`checkHolidayRecipe`) of server and browser. A design belongs to a
  holiday by its name, without years, punctuation and small differences in spelling.
- Both switches are on by default and saved with `PUT /api/attendance/admin/settings`.

Whoever manages the holiday calendars (a super admin, or an HR Admin holding `hr:config`; changes need the `attendanceEnabled` plan), under
`/api/attendance/admin/welcome-moments`. Each change answers the changed card, is audited as `attendance.welcome_*`, and is `404` for a holiday that is
in no calendar of this or the next year.

- `GET /` → `{ ownDayWelcomeEnabled, holidayWelcomeEnabled, celebrationsEnabled, aiOff, holidays: [{ key, title, dates: [{ date, optional,
  calendars }], enabled, source: "BUILT_IN" | "AI" | "ADMIN", recipe, generic, draft, creating, problem, hasBuiltIn, solemn, updatedAt }] }`.
- `PUT /:key` `{ enabled?, recipe? }`; `422 WELCOME_RECIPE` names what is wrong. `POST /:key/built-in` puts the app's design back.
- `POST /:key/ai` `{ wish? }` (up to 200 characters) makes a draft that only admins see. `403 WELCOME_AI_OFF`, `402` over the budget,
  `409 WELCOME_AI_BUSY` while one is being made, `409 WELCOME_DRAFT_CHANGED` when the answer came too late to be kept, `502` without a usable answer; the design in use stays. 10 a minute for each person.
- `POST /ai-missing` → `202 { started, left }`: drafts in the background for up to 20 holidays that only have the general design.
- `POST /:key/draft/use` `{ updatedAt }` puts the draft in use, `409 WELCOME_DRAFT_CHANGED` when it is no longer the one on screen.
  `DELETE /:key/draft` throws it away.
- The AI capability is `holiday_welcome_design` (`holidayWelcomeDesignsEnabled`). It gets the holiday's name and the wish, as data.

#### Celebrations page and wishes (V28)

Same switch, same people and the same privacy rules as the strip above (everyone counted in the workspace, opted-out
people left out, day and month only).

- `GET /api/attendance/celebrations?range=upcoming` → `{ enabled, today, weekFrom, weekTo, from, to, items }`, from
  Monday of this week through today + 30 days. Each item is a strip item plus `section` (`"TODAY" | "THIS_WEEK" |
  "COMING_UP"`), `isMe`, `message` (`{ short, special, source: "AI" | "TEMPLATE" } | null`), `messagePending`,
  `wishCount`, `canWish` and `hasWished`. Notes exist for today and this week only. Each is written once per person
  per occasion and stored (`CelebrationMessage`), so everyone sees the same words: with AI on, by the model after the
  response (`messagePending: true`; poll), from a first name, the occasion and years of service only, never a birth
  date or an age; with AI off, over budget or failing, from hand-written templates. A 90-second lease stops two loads
  writing the same note. Without `range` the response is unchanged (this week, for the strip).
- `GET /api/attendance/celebrations/wishes?userId=&kind=BIRTHDAY|ANNIVERSARY&date=YYYY-MM-DD` →
  `{ occasion: { userId, name, kind, date, years? }, canWish, wishes: [{ id, body, createdAt, author: { id, name,
  avatarUrl }, mine, canDelete }] }`. `404` unless the person is counted in the workspace (active, not deleted, not an
  agent), has not opted out and the occasion really falls on `date`.
- `POST /api/attendance/celebrations/wishes` `{ userId, kind, date, body }` → `201 { id }`. Plain text, 1 to 280
  characters after control, format and separator characters are removed (newlines kept). `403` for yourself, `404` as above, `422` outside the week of the
  occasion or for a bad length, `409` for a second wish from the same author. 10 per minute per person. Audit-logged
  (`celebration.wish_posted`, without the text). The person gets one in-app notification per occasion
  (category `celebration.wishes`, no email), updated with the count and marked unread again when a wish arrives.
- `DELETE /api/attendance/celebrations/wishes/:id` → `{ ok: true }` for the author (`celebration.wish_deleted`), the
  person celebrating (`celebration.wish_removed_by_celebrant`), or ADMIN and SUPER_ADMIN (moderation,
  `celebration.wish_moderated`). Anyone else: `403`, or `404` if the person is no longer shown.
  Works while the feature is switched off.

#### Comp-off, approval cover, calendar feed and payroll (7.0.0)

All are off until switched on and need leave on (`leaveEnabled` and the `leaveManagementEnabled`
plan, Enterprise), except the calendar feed, which also works with only attendance on (holidays).

**Comp-off** (Workspace Settings → Attendance & Leave → Leave settings; also `PUT
/api/leave/admin/comp-off`, super admin or HR Admin, body `{ compOffEnabled, compOffHalfDayHours (default 4),
compOffFullDayHours (default 8), compOffLeaveTypeCode (default "CO"), compOffExpiryDays (null =
never) }`, any subset). Switching on is refused (`409 COMPOFF_TYPE_DISABLED`) until the credited type
exists and is enabled; the migration inserts a disabled `CO`.

- `GET /api/leave/me/comp-off/eligibility?date=YYYY-MM-DD` — `{ eligible, dayKind (WEEKEND|HOLIDAY),
  holidayName, hoursLogged, days (0|0.5|1), problem, thresholds }`. The day kind comes from the day
  resolver (the person's calendar and optional-holiday opt-ins); the hours from their timesheets.
  Not in the future, at most 60 days back.
- `GET /api/leave/me/comp-off`, `POST /api/leave/me/comp-off` `{ workDate, reason? }` (`422
  COMPOFF_NOT_ELIGIBLE`, `409 COMPOFF_DUPLICATE` for a second open request on the day),
  `POST /api/leave/me/comp-off/:id/cancel` (pending only).
- `GET /api/leave/comp-off/inbox` and `POST /api/leave/comp-off/inbox/:id/decision` `{ decision:
  APPROVE|REJECT, note? }` — the leave decision rule (manager, admin pool, super-admin override,
  delegate). An id that is not yours to decide and one that does not exist are the same 403. Approval
  credits `days` to the configured type in the approval date's leave year as one ledger row keyed
  `COMPOFF:<id>`; with an expiry, the nightly accrual run takes back what is unspent
  (`COMPOFF-EXPIRY:<id>`, never below zero). `POST /api/leave/admin/accrual/run` also reports
  `compOffExpired`.

**Approval cover (delegation).**

- `GET /api/leave/delegations` (`?scope=all` for ADMIN / SUPER_ADMIN), `GET
  /api/leave/delegations/candidates?q=` (active managers, team leads and admins: id and name).
- `POST /api/leave/delegations` `{ delegateId, startDate, endDate, delegatorId? }` — `delegatorId`
  (someone else's approvals) for ADMIN / SUPER_ADMIN only. Refused: yourself (`422 DELEGATION_SELF`),
  someone who may not approve (`422 DELEGATION_INELIGIBLE`), a loop along overlapping ranges (`409
  DELEGATION_CYCLE`), a range over 366 days or already ended.
- `POST /api/leave/delegations/:id/revoke` — the approver, the delegate or an admin (anyone else: 404).
- While a delegation covers today (server calendar day), the delegate's leave inbox, comp-off inbox
  and badge include the requests captured for the delegator (who must still be active), approval
  notifications go to the delegate too, and a decision is audited with `onBehalfOf`. One hop only;
  covering never lets anyone decide their own request.

**Calendar feed.**

- `GET /api/calendar/feed-token` (signed in) — `{ enabled, hint, createdAt, lastUsedAt,
  teamFeedAvailable }`. `POST /api/calendar/feed-token/rotate` creates or replaces the token and
  returns `{ token, hint }` once; `DELETE /api/calendar/feed-token` revokes it.
- `GET /api/calendar/feed/<token>.ics` — **no auth header**; the 64-hex token in the path is the
  credential. Approved leave (type name, half) and holidays (mandatory plus opted-in optional), 60
  days back to a year ahead. `GET /api/calendar/feed/<token>-team.ics` — managers, team leads and
  admins: approved leave of the people the Team view shows them, `Name: Leave type`, from two weeks
  back to eleven weeks ahead; never a reason, note or document. Only the token's SHA-256 is stored;
  the token resolves only in the workspace whose host it is requested on; every failure is the same
  404; 30 requests a minute per IP; `Cache-Control: private, max-age=300`; the access log redacts it.

**Payroll.** `GET /api/leave/payroll?month=YYYY-MM[&format=csv]` (ADMIN / SUPER_ADMIN, audited) —
the same report as the public `GET /attendance/payroll` above.

`GET /api/leave/inbox?scope=all` is open to ADMIN as well as SUPER_ADMIN since 7.0.0 (reasons and
documents are stripped from rows the caller may not decide). While comp-off is on, the pending
inbox also carries `compOffPending` for the badge.

#### MCP tools

`apply_leave` (`leaveType`, `startDate`, `endDate`, `startHalf?`, `endHalf?`, `reason?`),
`get_leave_balance` and `list_my_leave` (`status?`) — always as the signed-in person, no "who"
parameter. `apply_leave` is refused for a type that needs a document; apply in the web app then.
`apply_leave` is a write: off by default and only callable with the workspace's `allowWrites` latch
on. 7.0.0: `who_is_off` (`date?` or `from?`/`to?`, default this Monday–Sunday, at most 93 days) —
approved leave only, scoped like the Team view (a manager's direct reports, an admin everyone,
anyone else only themselves); names, type codes, dates and halves, never a reason or note.

#### Ask AI (7.0.0)

The Ask AI chat has three leave reads, under the same scope rules: `who_is_off` (this week or a
date), `my_leave_balance` and `my_leave_requests`. They are reads (the chat cannot apply for leave)
and never return a reason, decision note or document — not even the asker's own.

#### Weekly digest (7.0.0)

With Attendance & Leave on, the Monday digest (`digest.weekly`) carries `{{expectedHoursHtml}}`:
the week's expected hours after holidays and approved leave, beside the hours logged. With it off
the variable is empty and the email is unchanged. A template an admin had edited keeps their text;
add `{{expectedHoursHtml}}` in the Email Templates editor to show the line.

### Outbound webhooks

Configured alongside API keys in **Workspace Settings → Public API**. Each webhook subscribes to
one or more events and receives a signed `POST` when they happen:

| Event | Fires when |
|---|---|
| `ticket.created` | A ticket is created (via the UI, email/chat intake, *or* this public API) |
| `ticket.status_changed` | A ticket's status changes (any transition) |
| `ticket.closed` | A ticket moves to `CLOSED` specifically (in addition to the status-changed event above) |
| `timesheet.submitted` | A timesheet entry is submitted for approval |
| `timesheet.approved` | A timesheet entry is approved |
| `leave.requested` | A leave request is made (any source; an auto-approved one fires `leave.approved` too) |
| `leave.approved` | A leave request is approved (by an approver, automatically, or a trusted HRMS) |
| `leave.rejected` | A leave request is rejected |
| `leave.cancelled` | A leave request is cancelled (an approved one has its days reversed) |
| `compoff.requested` | 7.0.0: someone requests comp-off for a weekend or holiday they worked |
| `compoff.approved` | 7.0.0: a comp-off request is approved and its days credited |

A leave event's `data` is `{ id, employee: { email, employeeCode }, leaveType, startDate, endDate,
startHalf, endHalf, days, status, source, externalRef }` — never the reason or decision note. A
comp-off event's `data` is `{ id, employee: { email, employeeCode }, workDate, dayKind, days, status,
leaveType, expiresOn }`, also without the reason.

Payload shape:

```json
{
  "event": "ticket.status_changed",
  "deliveredAt": "2026-07-15T00:08:52.267Z",
  "data": { "ticket": { "...": "full ticket object" }, "from": "OPEN", "to": "IN_PROGRESS" }
}
```

Every delivery carries two headers:

```
X-TimeSphere-Event: ticket.status_changed
X-TimeSphere-Signature: sha256=<hex-encoded HMAC-SHA256 of the raw request body>
```

Verify it the same way GitHub/Stripe webhooks are verified — recompute the HMAC over the **raw**
body bytes you received (not a re-serialized object) using the webhook's signing secret (shown
once, at creation time), and compare with a constant-time check:

```js
const crypto = require("crypto");
const expected = "sha256=" + crypto.createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(receivedSignatureHeader))) {
  throw new Error("Invalid signature");
}
```

Delivery is best-effort (5s timeout per attempt) — the underlying ticket/timesheet data is
committed regardless of whether your endpoint answers. The webhook's row in Workspace Settings
shows the outcome of its most recent attempt (`delivered`, `http_4xx`/`http_5xx`, or `failed`) so
you can tell at a glance whether your endpoint is currently reachable.

**A failed delivery is retried automatically**, not dropped: up to 4 retries with backoff (1m,
5m, 15m, 60m — roughly 80 minutes of coverage for a brief outage on your end), after which it's
marked `exhausted` rather than retried forever. `GET /settings/webhooks/:id/deliveries`
(SUPER_ADMIN) lists a webhook's still-pending or exhausted deliveries; `POST
/settings/webhooks/:id/deliveries/:deliveryId/retry` retries one immediately (resetting its
attempt count, since a human retrying implies they believe the endpoint is fixed now) — both also
surfaced in Workspace Settings → Public API under each webhook's "Failed deliveries."

## MCP server

`POST /api/mcp` is **not REST**. It is a [Model Context Protocol](https://modelcontextprotocol.io)
server speaking **JSON-RPC 2.0 over Streamable HTTP** — one URL, one method, and the operation is
named in the request body (`initialize`, `tools/list`, `tools/call`). Nothing here has a path per
resource, a status code per outcome, or a stable JSON shape you should parse by hand: point an MCP
client at it (Claude Desktop, Claude Code, a hosted agent) and let the client speak the protocol.
Design and threat model: [ARCHITECTURE.md §3.11](ARCHITECTURE.md#311-mcp-server--a-second-inbound-surface-that-acts-as-a-person).

Base URL: `<your-workspace-url>/api/mcp` (e.g. `https://acme.timesphere.app/api/mcp`). The URL
*is* the workspace — no tool takes an org parameter.

```
Authorization: Bearer tsm_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
Content-Type: application/json
Accept: application/json, text/event-stream
```

**Auth is an `McpCredential`, not an `ApiKey`.** A public-API key authenticates to a *scope* with
no acting user; an MCP credential is bound to exactly **one user**, and every tool runs with that
person's role and permissions — the same `RequestUser` shape `requireAuth` builds. Issued by a
super admin from Workspace Settings → MCP server, shown once in full at creation.

| Response | Meaning |
|---|---|
| `401` | Missing, unknown, revoked, or bound to a deleted/deactivated account — **one identical message for all of them**, so the endpoint cannot be used to enumerate tokens or users. Also returned while a maintenance window is active, for the same reason `requireAuth` does. |
| `404` | This workspace's MCP server is switched off. Deliberately not `403`, and checked *after* authentication, so only a credential holder learns the difference between "off" and "no such URL". |
| `405` | `GET` and `DELETE`. Both are spec methods for a *stateful* server (server-initiated notifications, session teardown); this transport is stateless and sends nothing unprompted. Routed to the authenticated handler anyway so they don't fall through to the generic 404, which a client would misread as a wrong URL. |
| `406` | The `Accept` header does not list **both** `application/json` and `text/event-stream`. Required by the Streamable HTTP spec and enforced by the SDK's transport — a real MCP client always sends both; this is the one you hit hand-rolling a `curl`. |

Rate limit: 120 requests/minute per IP, the same cap the other webhook-style routes carry.

### Tools

Which tools a client sees is a function of the workspace's settings **and** the acting user's
permissions. `tools/list` and `tools/call` are backed by the same enablement predicate, so a tool
hidden from the list is not callable by a client that guessed its name.

| Tool | Permission required | Mutates | Default |
|---|---|---|---|
| `whoami` | — | no | on |
| `search_tickets` | `tickets:view` | no | on |
| `get_ticket` | `tickets:view` | no | on |
| `list_projects` | — | no | on |
| `list_my_timesheets` | — | no | on |
| `get_team_summary` | — | no | on |
| `get_timesheet_report` | `reports:view` | no | on |
| `log_timesheet_entry` | `timesheets:write` | yes | **off** |
| `create_ticket` | `tickets:write` | yes | **off** |
| `add_ticket_comment` | `tickets:write` | yes | **off** |
| `transition_ticket` | `tickets:write` | yes (**destructive**) | **off** |
| `punch_in` | — | yes | **off** |
| `get_my_attendance` | — | no | on |
| `list_holidays` | — | no | on |
| `apply_leave` | — | yes | **off** |
| `get_leave_balance` | — | no | on |
| `list_my_leave` | — | no | on |
| `who_is_off` | — | no | on |

- A dash under *Permission* means the tool's scope is the caller themselves (their own timesheets,
  their own direct reports), so there is nothing a permission would have protected.
- **Reads default on, writes default off.** A read tool added by a later release therefore works
  without re-visiting settings, and a *write* tool added by a later release arrives switched off in
  every existing workspace rather than turning itself on during an upgrade.
- No write tool is callable at all while the workspace's `allowWrites` latch is off, whatever the
  per-tool setting says.
- `log_timesheet_entry` creates a **DRAFT** and never submits: submitting starts an approval SLA
  clock and, where configured, requires an identity check.
- The three attendance tools act only as the credential's own person (no "who" argument) and need
  the Attendance module on plus the attendance-integrations entitlement. `punch_in` is refused when
  the workspace requires a face check or location for punch-in, since an assistant can provide
  neither; it is idempotent per day and ranks by the *AI assistant* priority.
- `transition_ticket` is flagged `destructiveHint`, because a status change is visible to everyone
  who can see the ticket, fires this workspace's outbound webhooks (`ticket.status_changed`, plus
  `ticket.closed` on close) and stops or restarts the SLA clock. It enforces the same three rules
  the UI does: transition legality from `ticketStatusTransitions`, the CI gate if this workspace
  has it on, and — because visibility is not permission to edit — the same
  reporter/assignee-or-privileged predicate the UI's status route applies on top of
  `tickets:write`.
- A refusal comes back as MCP `isError` content the model can read and explain, not as a transport
  fault. Refusals — including a `tools/call` naming a tool that was never registered — are written
  to the audit log as `mcp.tool_denied`; a successful call is `mcp.tool_called`.
- Any tool that can return ticket text (`search_tickets`, `get_ticket`) prefixes its result with an
  explicit untrusted-content warning and sets MCP's `openWorldHint`, because this workspace ingests
  tickets from inbound email and chat — that text was not necessarily written by anyone in it.

### MCP settings (`/api/settings/mcp*`)

The admin surface, on the normal JWT session. **SUPER_ADMIN only**, and every action audited.

- `GET /settings/mcp` — returns `{ enabled, allowWrites, updatedAt, tools[], credentials[] }`.
  `tools[]` is the full catalogue with, per tool, its `permission`, `mutating`, `destructive` and
  `untrustedContent` flags, the workspace's `override` (`true`/`false`/`null` for "never expressed
  an opinion"), its `defaultEnabled`, and `effectiveEnabled` — the answer the MCP endpoint itself
  would give, already accounting for the master switch and the write latch so the UI never
  re-derives the rule and gets it subtly wrong. `credentials[]` lists unrevoked credentials with
  `tokenPrefix`, `lastUsedAt`, `actingAs` (id, name, email, role) and `createdBy` — never a token.
- `PATCH /settings/mcp` — `{ enabled?, allowWrites?, toolOverrides? }`, where `toolOverrides` is
  `{ "<tool name>": true | false }`. A name the server does not publish is rejected with `422`
  rather than persisted: a typo silently stored as a key nobody reads looks exactly like a tool
  that refuses to turn on. Audited as `settings.mcp_updated`.
- `POST /settings/mcp/credentials` — `{ name, userId }`. The bound user must be an **active**,
  non-deleted account in this workspace (`422` otherwise) — the whole security model is that the
  credential's authority is that person's authority. Returns `201` with
  `{ id, name, token, actingAs }`; `token` is the **only** time the plaintext is ever visible, the
  same one-time-reveal convention as a public API key. Audited as
  `settings.mcp_credential_created`, recording who it acts as and with what role.
- `DELETE /settings/mcp/credentials/:id` — `204`. Revocation stamps `revokedAt` rather than
  deleting the row, so the audit entries referencing that credential id still resolve. Audited as
  `settings.mcp_credential_revoked`.

Operating guidance — what an operator is actually turning on, and how to connect a client — is in
[DEPLOYMENT.md](DEPLOYMENT.md#operating-the-mcp-server).


### Attendance UI v2 additions

- `POST /api/attendance/punch-out` — stamps today's WEB punch with the server clock (no body; a time in the body is ignored). Same gates as punch-in (module on, web punching not OFF). Idempotent (`200 { updated: false }` when already out); `409` with no punch-in today, or when today's punch came from another source. Goes through the ingest service as a WEB event and is audited as `attendance.punched_out`.
- `GET /api/attendance/me/holidays?from=&to=` — the person's holiday calendar (own, else default), at most 400 days.
- `GET /api/attendance/admin/impact` (super admin or HR Admin) — `{ people }`, the number a workspace-wide setting change reaches.
- `GET /api/attendance/me/history` days now also carry `punchOutAt`, `isWorkingDay`, `leave`, `hours` and `reasonCode` (own data only).
- `GET /api/attendance/analytics/org` now carries `trend` (daily presence, `null` below the k-anonymity floor) and `hours` (average logged vs expected).
- `GET /api/leave/inbox` items carry `balanceAfter` for pending requests. `GET /api/attendance/me/today` carries `latenessEnabled`/`expectedStartMinute` only when lateness is on.

### Attendance and leave additions (7.5.0)

Everything below is for signed-in clients (session cookie or bearer token), refused when attendance
(or leave, for `/leave/...`) is off for the workspace, and gated by a setting that is **off by
default** unless noted. Dates are `YYYY-MM-DD`, months `YYYY-MM`. "Team scope" means managers see
their direct reports, ADMIN and SUPER_ADMIN everyone. The Team filters `departments`, `managerIds` and
`siteIds` (repeatable), plus `sort`, `dir` and `group` where a list is returned (from
`attendance-team-filters.service.ts`), apply to every route marked *filters*.

**Team and celebrations**

- `GET /attendance/team/filter-options` — the departments, managers and sites the caller may filter by.
- `GET /attendance/team/map?date=&search=&source=&managerId=&userId=` *(filters; MANAGER, TEAM_LEAD,
  ADMIN, SUPER_ADMIN)* — one day's punches against the work sites. Everyone in scope gets status,
  `inside | near | outside` and a coarse distance; **only SUPER_ADMIN** gets coordinates and the
  street-map setting. Managers get no bearing or coordinate, so two requests cannot be combined into a position.
  Rows carry `jobTitle`.
- `GET /attendance/team/unexplained?days=7|14|30|90` *(filters; team scope)* — working days with no punch,
  leave or reason. Default 14; any other `days` is a `422`.
- `GET /attendance/celebrations/month?month=YYYY-MM` *(any signed-in user)* — the calendar view: every
  birthday and work anniversary in the month, whole workspace, day and month only.

**Punch and leave guards**

- `GET /attendance/me/guards` and `POST /attendance/me/guards/dismiss` `{ kind: "short-day" |
  "unexplained-day", date }` — the caller's own nudges, and hiding one for a day.
- `GET /leave/me/punch-overlap?start=&end=&startHalf=&endHalf=` — the caller's **own** punches inside a
  span they are about to request leave for (at most 366 days). There is no user id to pass.
- `POST /leave/me/requests/:id/cancel` — an employee may now cancel their **own approved** leave when it
  starts today (their timezone), with a reason of 5 to 500 characters; the days are refunded once and the
  action is audit-logged. Leave that started earlier is still admin-only (`403`).

**Late marks** *(`/attendance/late-marks`)*

- `GET /attendance/late-marks/me` — the caller's own marks and proposals.
- `GET /attendance/late-marks?view=open|all&month=` — the list for the review card (team scope; SUPER_ADMIN sees all).
- `POST /attendance/late-marks/recalculate` *(SUPER_ADMIN)* — recompute for a month.
- `POST /attendance/late-marks/:id/confirm | waive | reverse | keep` *(SUPER_ADMIN only; one's own is
  `403 LATE_MARK_OWN` while another active super admin exists)* — `confirm`
  writes ledger row `LATEMARK:<id>` (reversal `LATEMARK-REVERSAL:<id>`); `waive`, `reverse` and `keep`
  take a `reason`. Statuses are `PROPOSED`, `CONFIRMED`, `WAIVED`, `VOID`, `REVERSED`.

**Absence insights**

- `GET /attendance/absence/me` — the caller's own score and pattern (empty unless the workspace lets people see it).
- `GET /attendance/absence/team` *(filters; MANAGER, TEAM_LEAD, ADMIN, SUPER_ADMIN)* — Bradford scores
  and pattern flags for the people in scope. Never returned to peers.
- `GET /attendance/absence/people/:userId` — one person, for someone who may see them.
- `GET /leave/team/coverage?from=&to=` *(team scope)* — the days a group is over the coverage threshold
  (counts only, at most 93 days). A warning; it never blocks a decision.

**AI weekly summary**

- `GET /attendance/ai-summary/me` — the caller's latest weekly team summary and its source label.
- `POST /attendance/ai-summary/me/regenerate` — rebuild it now (rate-limited, follows the AI budget and
  the `attendance_weekly_summary` capability). Built from counts only; no names or scores reach the model.

**Payroll** *(ADMIN and SUPER_ADMIN only, `403` otherwise; all audited)*

- `GET /leave/payroll?month=&format=csv|summary` — the CSV, or the payroll-ready summary with totals and Notes.
- `GET /leave/payroll?month=` (JSON) also carries `leftOut: [{ userId, name, wasLocked, external }]` for a month that is not locked:
  people of its last locked version who are not in it any more, and External people with attendance, leave or hours in it.
- `GET /leave/payroll/register?month= — the daily register CSV (one row per person per day).
- `GET /leave/payroll/lock?month=` — lock state: who, when, snapshot hash and version history.
- `POST /leave/payroll/lock` `{ month, force? }` — freeze a month. `409 PAYROLL_PENDING_ITEMS` lists
  waiting items unless `force`.
- `POST /leave/payroll/unlock` `{ month, reason }` — `reason` 5 to 500 characters; the old snapshot is kept.
- A locked month answers exports from its snapshot, and writes that would change it (leave, corrections,
  comp-off, overtime claims, timesheet save, patch, delete, approve, reject, reopen, missed-day reasons)
  are refused with `409 PAYROLL_MONTH_LOCKED`.
- In a workspace that has locked a month with the HR payroll hand-off (two people), or has one sent or refused there, a new month cannot be locked here
  (`409 PAYROLL_LOCK_NEEDS_APPROVAL`) and a month two people locked cannot be unlocked here (`409 PAYROLL_REOPEN_NEEDS_REQUEST`), also
  while that module is switched off. Such a month stays closed to changes whatever is switched off later.

**Leave liability and lapse** *(read-only; `{ enabled: false }` while off; nothing writes the ledger)*

- `GET /leave/me/lapse-forecast` — the caller's own "carry forward / lapse by the year end" per type.
- `GET /leave/liability?asOf=` *(filters; team scope)* — totals by type, department, manager and site;
  pooled figures respect the minimum group size.
- `GET /leave/liability/people/:userId` — one person's lines.
- `GET /leave/liability/export?asOf=` *(ADMIN, SUPER_ADMIN)* — per-person CSV, formula-injection safe, audited with its filters.

**Users: profile and CSV**

- `GET /users/export.csv` and `POST /users/bulk` now carry the same columns: name, email, role, status, job
  title, department, manager email, employee ID, phone, employment type, work site, join date, date of
  birth, GitHub username, face verification, and (import only) password. Headers match loosely; unknown
  columns are ignored; each row is checked alone and a bad row is reported, not fatal. Date of birth is
  exported and imported by SUPER_ADMIN only; for others it is dropped with a row warning.
- The CSV also has an **Account type** column (Employee, External, System). On import it is read for new people only: empty means
  Employee, External needs a SUPER_ADMIN, System is refused. An update never changes it and warns when the file has another value.
- `PATCH /users/:id` accepts `department`, `employeeCode` and `phoneNumber`.
- `PUT /attendance/admin/shifts/:id` takes `graceMinutes`, and shift assignments take an `effectiveTo` end date.

**Settings** (`PUT /attendance/admin/settings`, SUPER_ADMIN): `punchOutReminder*`, `autoPunchOut*`,
`workHours*`, `lateMark*`, `payrollAbsentIsUnpaid`, `payrollLockEnabled`, `bradford*`, `absencePattern*`,
`coverageWarningEnabled`/`coverage*`, `aiAttendanceSummaryEnabled`, `attendanceAnomalyAlertsEnabled`,
`anomalyLocationKm`, `anomalyPunchShiftMinutes`, `streetMapEnabled`/`streetMapTileUrl`/`streetMapAttribution`,
`unexplainedDayNudgeEnabled`, `unexplainedDayNudgeNotifyEnabled` and `unexplainedDayDigestEnabled`; and
`leaveLiabilityEnabled` with the two lapse-notice day counts on the leave settings. Email categories
for the new alerts (all default **on**, each sending only once its feature is on): `emailPunchOutReminder`,
`emailAutoPunchOut`, `emailUnexplainedDayNudge`, `emailUnexplainedDayDigest`, `emailLateMark*` (3),
`emailPayroll*` (2), `emailAbsenceScoreAlert`, `emailLeaveLapse*` (3), `emailAiAttendanceSummary`, `emailAttendanceAnomaly`.

## Buddy Chat

Mounted at `/api/buddy`. The contract of the status and the settings is `packages/shared/src/buddy-chat.ts`.

- `GET /status`: every signed-in person, never a refusal for the module being off. `{ available, readOnly, reason, can: { createGroups, sendFiles, useAi, linkCards }, limits }`. `useAi` has one answer for each helper: `{ catchUp, improveText, translate, draftTicket }`.
  `reason` is `OFF` (the switch), `ROLE`, `ACCOUNT` (only accounts tagged Employee can use it: never an External or system account, or an AI teammate), `SERVER` (no keys, or not the ones this workspace was set up with) or `NOT_IN_PLAN`.
  All four must agree, and they are asked in that order on every request. `limits` is null while it is not available.
  `askRules` is there, and true, until the person accepted the rules as they are now.
- `PUT /rules` `{ version }`: accepts the rules (`packages/shared/src/buddy-rules.ts`), 204. 422 for any other version. Until then everything that puts something in front of
  other people answers 403 `BUDDY_RULES`: messages, edits, reactions, forwards, pins, files, typing, group names and pictures, new groups, adding people, invitations, and opening or writing a private chat.
  Reading, reporting, blocking, deleting and leaving go on.
- `GET /settings` (super admin): `{ version, updatedAt, settings, plan, locks, people, approvers, approversProposal, unreadable, unreadableAlerts, keys }`. `settings` holds the choices as they
  were made; `plan` what the plan allows now; `locks` the switches that can't be turned on now, each with `by` (`LATER`, `PLAN` or `SERVER`)
  and a sentence to show. Nothing is stored until the first save (`version` 0). `keys` says whether this server's keys open the chats, whoever asks:
  `OPEN`, `WRONG`, `MISSING` (the server has none), `NOT_MADE` (no key yet, before the first time it is switched on), or null when it can't be told.
- `PUT /settings` `{ version, settings }` (super admin): the whole form. Answers the new view. Audited as `buddy.settings_updated` with the
  names of the changed settings, never their values. The settings of the alerts (`alertKeys`, `alertFailedSends`, `alertSlowUpdates`, `alertCleanUp`,
  `alertStorage`, `alertUnusualSending`, `storageAlertPercent` from 50 to 95) may be left out: they stay as they are.
- `GET /dashboard?days=7|30|90` (super admin, 30 when left out): usage and health as totals, `BuddyDashboard` in `packages/shared/src/buddy-dashboard.ts`. It
  answers a super admin who may not use the chat, and while Buddy Chat is off or not in the plan: then `off` has the reason and the history stays.

| Code | Status | When |
|---|---|---|
| `BUDDY_SETTINGS_CHANGED` | 409 | Somebody saved since `version` was read |
| `BUDDY_SETTINGS_BUSY` | 409 | Another save holds the row; try again |
| `BUDDY_NOT_READY` | 409 | Switching on something that is not built yet |
| `BUDDY_KEYS_MISSING` | 409 on a save, 503 elsewhere | `BUDDY_DATA_KEYS` is not set |
| `BUDDY_KEYS_WRONG` | 409 | The keys on this server do not open this workspace's key |
| `BUDDY_NOT_IN_PLAN` | 403 | Switching on something the plan leaves out |
| `BUDDY_ABOVE_PLAN` | 422 | Raising the group or file size above the plan's; `details.max` |
| `BUDDY_PERSON_INVALID` | 422 | A named person is not an active colleague |
| `BUDDY_SCANNER_NOT_READY` | 409 | Switching files on, or allowing larger ones: the virus scanner failed its test. Nothing was saved; show the sentence, it says what to do. The test can take a minute |
| `BUDDY_REVIEWER_NEEDED` | 422 | Switching on, or taking away the last reviewer while it is on: there has to be one. The super admins are reviewers, so this comes only when none of them has an active employee account. A workspace that has no reviewer already can save everything else |

Switching something off, or saving it unchanged, never asks the plan or the keys. When a workspace's own exception leaves Buddy Chat out,
`/settings` answers **403** `MODULE_NOT_IN_PLAN` like any other module.

### The dashboard of Buddy Chat

Numbers only: never a name, a group's title, an id or a ranking.

- **null** means not known, never 0. A day on which nothing was counted is null.
- **`"FEW"`** stands for fewer than 5 people, 0 included. The messages and failed sends of a day on which fewer than 5 people wrote are `"FEW"` too, and so
  are the reconnects of a day on which fewer than 5 were connected at the same moment, however many were active. They are in no total; `hiddenDays`
  and `unknownDays` say how many days a total leaves out.
- **Full days only are compared.** Every total (`now` and `before`), the delivery times and `use.week` and `use.month` end yesterday and cover the same number of
  days on both sides. Today stands by itself in `use.today` and as the last entry of `series`, which has one entry more than `days`.
- **Active** is who may use Buddy Chat and wrote a message, or read one that was sent in that time. Opening the page, reacting and drafts do not count.
- **`storage.usedBytes` is an estimate**: the files, and the sizes the database keeps for its tables, taken once an hour, in whole megabytes.
- **`files`** (`BuddyFilesHealth`) is null while files are off: the scanner with a sentence about what to do, how many files wait and since when, sent and
  refused today, and the space they take. These numbers are `"FEW"` when they are not 0 and fewer than 5 people wrote today.
- Nothing is counted during the request. `checkedAt` is the last look for problems (every minute), `countedAt` the last count (every 10 minutes).

`status` is `NOT_WORKING` with an open problem `KEYS` or `SENDS`, `ATTENTION` with another one, `UNKNOWN` when nobody looked for 5 minutes, `OFF`, else `WORKING`.

| Problem | When | Setting |
|---|---|---|
| `KEYS` | A server's keys do not open the chats | `alertKeys` |
| `SENDS` | More than 5 messages, and over 5% of all, were not saved within 5 minutes | `alertFailedSends` |
| `LIVE` | For 5 minutes more than 1 in 20 deliveries took over 10 seconds, new events were not read, or no live connection could be opened | `alertSlowUpdates` |
| `CLEANUP` | The nightly clean-up failed two nights in a row, or did not run for two | `alertCleanUp` |
| `STORAGE_HIGH`, `STORAGE_FULL` | `storageAlertPercent` of the plan's space, and all of it | `alertStorage` |
| `SENDING` | Somebody reached the sending limit in 10 or more minutes of an hour | `alertUnusualSending` |
| `REVIEWERS` | There is no reviewer, or none of them may decide a report that waits | none: always told |
| `REPORTS` | A report has waited for more than two days | none: always told |
| `SCANNER` | Files are on, and the virus scanner has been away for 5 minutes, or does not find the harmless samples | none: always told |
| `DEFINITIONS` | Files are on, and the scanner's virus definitions are 3 days old or more | none: always told |
| `INFECTED` | Something harmful was found in a file in the last 24 hours. No chat, person or name is said | none: always told |

Every super admin is told in the app and by email (`buddy.alert`, preference `emailBuddyChatAlert`): at most once a day for each problem while it is there or when it
comes back, and once when a problem they were told of has been solved for 30 minutes. With its setting off a problem is still listed, with `alertOn: false`. Nothing is told or called solved while Buddy Chat
is off.

### Chats, messages, groups and buddies

The contract is `packages/shared/src/buddy-messages.ts`: what is sent (`...Schema`, `...Input`) and what comes back. Three rules hold for
every route:

- **A chat that is not yours answers 404 `BUDDY_NOT_FOUND`**, the same as one that does not exist. No role opens it, a super admin's
  included. Who left a group reads up to that moment, as it was then: a text that was edited later is left out (`html` null, `unreadable`
  and `editedLater` true), later reactions are not counted, and `/changes` ends there. That a message was deleted later is shown, in
  `/messages`: load it again after a `removed` event.
- **Switched off, or out of the plan** (`GET /status`: `readOnly`), reading goes on for people who have chats. Every change answers 403
  `BUDDY_OFF` or `BUDDY_NOT_IN_PLAN`. A refused role or account closes everything: an account
  that becomes External loses its chats at once, and a direct chat with it can only be read by the other person.
- **`people` holds the names** of everybody an answer mentions; the rest of it holds ids.

| Route | Sends | Answers |
|---|---|---|
| `GET /unread` | | `BuddyUnread`, for the badge |
| `GET /chats` | `cursor`, `limit` 10 to 50 | `BuddyChatList`: favourites first, then the newest |
| `POST /chats/direct` | `BuddyDirectInput` | `BuddyChatView`: the chat with this person, made when there is none |
| `POST /groups` | `BuddyGroupCreateInput` | 201 `BuddyChatView`; you are its owner |
| `GET /groups/sources` | | `BuddyGroupSources`: departments, projects you see, and `joinedDays` when you may see joining dates. For whoever may create groups |
| `POST /groups/people` | `BuddyGroupPeopleInput`: `DEPARTMENT`, `PROJECT` or `JOINED` with 30, 60 or 90 `days` | `BuddyGroupPeople`: the people a new group could begin with, and `total`. Who can't be added is left out without saying why. A list of now: `POST /groups` asks everything again, and the group does not follow it |
| `GET /chats/:chatId` | | `BuddyChatView`: what you may do in it, your draft, why you can't send (`sendBlock`), who may add people (`whoCanAdd`) |
| `PATCH /chats/:chatId` | `BuddyGroupChangeInput` | `BuddyChatView`. Owners and admins; `archived` and `whoCanAdd` only owners |
| `POST`, `GET`, `DELETE /chats/:chatId/picture` | see *The picture of a group* | |
| `GET /chats/:chatId/members` | `q`, `page` | `BuddyMemberPage`, 100 a page |
| `POST /chats/:chatId/members` | `BuddyMembersAddInput` | `BuddyChatView`. Whoever `whoCanAdd` names: `OWNERS`, `ADMINS` (owners and admins, as every group begins) or `EVERYONE`. All of them or none |
| `PATCH /chats/:chatId/members/:userId` | `BuddyMemberRoleInput` | `BuddyChatView`. Owners |
| `DELETE /chats/:chatId/members/:userId` | | `BuddyChatView`. An owner takes out anybody else, an admin only members |
| `POST /chats/:chatId/leave` | `BuddyLeaveInput` | `BuddyChatView`. The last owner names the next one |
| `GET /chats/:chatId/messages` | one of `before`, `after`, `around`; `limit` 10 to 100 | `BuddyMessagesPage`, oldest first |
| `GET /chats/:chatId/changes` | `after` (a change number), `limit` | `BuddyChangesPage`: new, edited, deleted and reacted to |
| `POST /chats/:chatId/messages` | `BuddySendInput`: text, files or one `sticker` of `BUDDY_STICKERS` with nothing beside it | 201 `BuddyMessageAnswer`; 200 with the first message for a repeated `clientId`; 202 `BuddyPendingAnswer` when its files are not checked yet (*Files*) |
| `PATCH /chats/:chatId/messages/:seq` | `BuddyEditInput` | `BuddyMessageAnswer`. Your own, within `editWindow`. May answer 409 `BUDDY_NOT_CHANGEABLE` |
| `DELETE /chats/:chatId/messages/:seq` | | `BuddyMessageAnswer`. Your own within `deleteWindow`; any message for the group's owners and admins. May answer 409 `BUDDY_NOT_CHANGEABLE` |
| `GET /chats/:chatId/messages/:seq/thread` | `after`, `limit` | `BuddyThreadPage` |
| `GET /chats/:chatId/messages/:seq/reactions` | | `BuddyReactionPeople` |
| `PUT /chats/:chatId/messages/:seq/reactions` | `BuddyReactionInput` | `BuddyMessageAnswer` |
| `GET /chats/:chatId/reads` | | `BuddyReads`, empty when readers' names are not shown or you hide what you have read. Who hides theirs is left out, and nothing says so. Somebody has read message `seq` when `fromSeq < seq <= lastReadSeq` |
| `PUT /chats/:chatId/read` | `BuddyReadInput` | `{ lastReadSeq }`; it never goes back |
| `PUT /chats/:chatId/draft` | `BuddyDraftInput` | 204; an empty text removes it |
| `PUT /chats/:chatId/mine` | `BuddyMineInput` | 204: mute and favourite |
| `POST /people/status` | `BuddyPeopleStatusInput`: 100 people at most | `BuddyPeopleStatus`: who is on leave today or has their shift behind them. See *Status* |
| `POST /search` | `BuddySearchInput` | `BuddySearchAnswer`: see *Searching* |
| `POST /cards` | `BuddyCardsInput`: `{ items: [{ kind, id }] }`, 1 to 20 | `BuddyCardsAnswer`: one card for each item, in the same order. See *Cards for links* |
| `GET /people` | `q`, 2 characters or more | `BuddyPeopleFound`, 20 at most |
| `GET /contacts` | | `BuddyContacts`: buddies, requests both ways, blocked |
| `POST /contacts/:userId` | `BuddyContactInput` | `BuddyContacts` |

Message text is HTML from the allow-list `BUDDY_HTML`, cleaned on the server when it is saved; clean it again before showing it. Send a mention
as `<span data-mention-id="user id">`: the server writes the name. Of a person who blocked you the app says nothing. Writing to them answers
`BUDDY_PERSON_UNAVAILABLE`, as for an account that can't be reached, and adding them to a group answers the same as for such an account.
`BuddyChatView.newThreads` lists the threads with replies this person has not read, the newest first, 20 at most: with it the screen can mark a thread
whose first message is not on the loaded page. Somebody who left the chat gets none. `newThreadsMore` says that there may be others: more than 20, or older than the newest 5,000 messages.
`mentions` beside an unread count is how many of them mention the person or everyone.
A direct chat that was only opened is told to the person who opened it; the other one gets `added` with the first message.
A group whose last owner is deactivated, is no longer an Employee, or has no role left that may use Buddy Chat gets a new one, the admin who has been in it longest or else the
member: at once, or the next night. The line in the chat is the system note `NEW_OWNER`, which names nobody as the one who did it.

**Cards for links** (`packages/shared/src/buddy-cards.ts`). With the setting `linkCards` (off by default; `GET /status`: `can.linkCards`) the screen shows a small card for a link to a
ticket, a project or a sprint of this workspace. The person's own browser finds the links in text it already shows, 3 in a message at most: `/app/tickets?open=<id>`,
`/app/tickets?project=<id>` and `/app/sprints?project=<id>&sprint=<id>`, at the same address, with nothing added. Any other link stays a plain link.
The answer depends on who asks and on this moment: their modules, `tickets:view`, and the projects they are in. Everything else is `{ "state": "NONE" }`, always the same
bytes: not there, deleted, not theirs, module off. Who sent the link is no part of the question. Nothing is stored or logged, and no title gets into a message, a notice, a mail,
the search or a live event. Keep an answer for 60 seconds at most, in memory, for this person only.
A ticket made from a message is an ordinary `POST /api/tickets`. Its description ends with a link to the message, `/app/chat/<chatId>?message=<seq>` (for a reply `?thread=<seq>&message=<seq>`),
which opens for people of that chat only; anybody else sees what they see for a chat that does not exist.

**AI help** (`packages/shared/src/buddy-ai.ts`). Four helpers, each with a switch of its own (`aiCatchUp`, `aiImproveText`, `aiTranslate`, `aiDraftTicket`, off by default), the
module `buddy.ai` and the plan. They run only when a person asks, on what that person can read at that moment. Every answer is plain text for a screen, has `no-store`, and is kept
nowhere: no message, answer or error text gets into a table, a log or a live event, also when the workspace keeps AI texts for other features. AI usage has person, feature, model,
tokens and cost, and not which chat it was. Nothing is sent or created.

Every `POST` has `receiver` as well: the answer of `GET /ai/receiver` as the screen showed it when the button was pressed. Show no button before it is known. The text goes to one of
those providers or to nobody: when it would go elsewhere by now, also after the first provider was asked in vain, the answer is 409 `BUDDY_AI_RECEIVER` with the new one in
`details.receiver`. Show that one, and send again only after another press. When the connection closes, the server stops: the provider's call ends, no other one is asked, and the
person can ask again at once.

| Route | Input | Answer |
|---|---|---|
| `POST /ai/catch-up` | `{ chatId, afterSeq }` | `BuddySummary`: up to 8 points, each with the 1 to 3 messages it comes from (`seq`, `threadSeq`, sender and time from the server); or `{ state: "TOO_FEW" }` with fewer than 5 messages, without asking a model. The newest 300 messages or 40,000 characters are read. `used` has every message that was read with its `editChangeSeq`: when one of them is deleted, or has a higher `editChangeSeq` in the chat (`BuddyMessageView`), drop the summary |
| `POST /ai/improve` | `{ text, how }`: `SHORTER`, `CLEARER`, `POLITER`. Send a mention as `@[#1]`, not as a name; it comes back the same | `{ text }` |
| `POST /ai/translate` | `{ chatId, seq, language }` | `{ text, language }` |
| `POST /ai/ticket-draft` | `{ chatId, seq }` | `BuddyTicketDraft`: a title and a description for the form, from the message, its thread and up to 20 messages of the two hours before. Only for somebody who may create tickets |
| `GET /ai/receiver` | | `BuddyAiReceiver`: whether the text stays on this server (`SERVER`), in the own network (`OWN_NETWORK`) or goes to a service outside (`OUTSIDE`), and which (`names`). `near`: with `OUTSIDE`, the models on this server or in the own network that can get it as well. The place follows from the provider's address. For everybody who may use the chat, and for super admins in any case |

Left out of what a model gets: deleted messages, messages of people the asker blocked, files and their names, reactions, and which chat it is. Colleagues become "Person 1", emails, long
numbers, tax and bank codes and secrets become marks; the server puts them back. A first name alone comes back as the whole name only when one person of the workspace has it, they are in the chat, and no message names somebody else with it. With a provider chosen for HR data ("HR data uses"), chats go to that one or nowhere. After the
model has answered, the account with its role and rights, the switches, the chat and every message are asked again: `BUDDY_AI_GONE` when something was deleted, edited or lost meanwhile.

| Code | Status | When |
|---|---|---|
| `BUDDY_NOT_FOUND`, `BUDDY_MESSAGE_NOT_FOUND`, `BUDDY_PERSON_NOT_FOUND` | 404 | Not there, or not yours to see |
| `BUDDY_LEFT`, `BUDDY_ARCHIVED`, `BUDDY_ADMINS_ONLY`, `BUDDY_YOU_BLOCKED`, `BUDDY_REQUEST_NEEDED`, `BUDDY_PERSON_UNAVAILABLE` | 403 | You can't write here: `BUDDY_` and the `sendBlock` |
| `BUDDY_NOT_ALLOWED` | 403 | Not your message, or your role in the group does not allow it |
| `BUDDY_TOO_LATE` | 403 | The time to edit or delete is over |
| `BUDDY_NOT_CHANGEABLE` | 409 | This message can't be edited or deleted at the moment. Show the sentence as it comes, and nothing before somebody tries |
| `BUDDY_LAST_OWNER` | 409 | Choose the next owner first |
| `BUDDY_GROUP_FULL` | 409 | Above the group size; `details.max` |
| `BUDDY_NOT_A_GROUP`, `BUDDY_MESSAGE_DELETED`, `BUDDY_THREAD_INVALID`, `BUDDY_REACTIONS_FULL`, `BUDDY_REQUEST_GONE`, `BUDDY_LIST_FULL` | 409 | It does not fit what is there now |
| `BUDDY_MESSAGE_EMPTY`, `BUDDY_MESSAGE_TOO_LONG`, `BUDDY_MESSAGE_INVALID`, `BUDDY_NAME_EMPTY`, `BUDDY_MENTION_INVALID`, `BUDDY_PERSON_INVALID` | 422 | What was sent can't be used |
| `BUDDY_CARDS_OFF` | 403 | `linkCards` is off |
| `BUDDY_STICKERS_OFF` | 403 | `stickers` is off |
| `BUDDY_AI_OFF`, `BUDDY_AI_MASTER_OFF`, `BUDDY_AI_NOT_IN_PLAN`, `BUDDY_AI_ROLE`, `BUDDY_AI_NO_TICKETS` | 403 | This helper is off; AI is off for the workspace; the plan; the role; no right to create tickets |
| `BUDDY_AI_BUDGET` | 402 | The month's AI budget is used up |
| `BUDDY_AI_NOT_HERE`, `BUDDY_AI_NOT_THIS`, `BUDDY_AI_GONE`, `BUDDY_AI_RUNNING` | 409 | Not in this kind of chat; no text to use; the answer was dropped, it still counts; the last request is not done |
| `BUDDY_AI_RECEIVER` | 409 | The text would go to another AI service than the screen said; `details.receiver` |
| `BUDDY_AI_FAILED`, `BUDDY_AI_PROVIDER` | 502, 503 | No usable answer; the provider chosen for HR data is not available, and the text went nowhere |
| `BUDDY_WORD_BLOCKED`, `BUDDY_SITE_BLOCKED` | 422 | The workspace does not allow it. Which word is not said |
| `BUDDY_TOO_MANY` | 429 | For each person: messages a minute (a setting), 30 edits, 60 reactions, 300 writes of any kind, 300 requests to `/changes`, 60 searches for people, 60 searches for messages 60 requests to `/cards` and 30 to `/ai/*` a minute; 20 AI requests an hour and 100 a day; 10 new groups, 20 buddy requests and 20 reports a day. `details.retryAfterSeconds` says when to come back |
| `BUDDY_BUSY` | 503 | Too many people change this chat at once; try again |

### Files

The contract is `packages/shared/src/buddy-files.ts`: limits, kinds and their endings (`BUDDY_FILE_TYPES`), the sentences for refusals (`BUDDY_FILE_PROBLEM_WORDS`) and every answer.
Show the attach button when `GET /status` says `can.sendFiles`; `limits.maxFileMb` is the largest size. A group or person you can't write to takes no files either.

| Route | Sends | Answers |
|---|---|---|
| `POST /chats/:chatId/files` | `BuddyFileStartInput`: `name`, `bytes` | 201 `BuddyUpload` with `id`, `partBytes` and `parts` |
| `PUT /chats/:chatId/files/:fileId/parts/:part` | the bytes of one part, `Content-Type: application/octet-stream`; parts count from 1 | 204, also when that part is there already |
| `GET /chats/:chatId/files/:fileId` | | `BuddyUpload` of your own unsent file: `stored` lists the parts that arrived |
| `POST /chats/:chatId/files/:fileId/finish` | | `BuddyUpload`: now it is checked |
| `DELETE /chats/:chatId/files/:fileId` | | 204: an upload you did not send |
| `POST /chats/:chatId/messages` | `BuddySendInput` with `files: [id, ...]`, 10 at most, in the order they are shown; `html` may be `""` | 201 when all are checked, else 202 `{ pending }` |
| `GET /chats/:chatId/pending` | | `BuddyPendingList`: your messages that wait for their files |
| `POST /chats/:chatId/pending/:id/rest` | | "Send the rest", without the refused files; also tries a `FAILED` one again. Answers like sending |
| `DELETE /chats/:chatId/pending/:id` | | 204: the message and its files |
| `GET /chats/:chatId/files/:fileId/content` | `Range` (one), `If-None-Match`, `If-Range`; `?download=1` | the file, 200, 206, 304 or 416 |
| `GET /chats/:chatId/files/:fileId/preview` | | a small WebP picture, when `preview` is true |
| `POST /chats/:chatId/files/:fileId/play` | | `BuddyPlayAnswer`: see *Playing* |
| `POST /chats/:chatId/messages/:seq/forward` | `BuddyForwardInput` | like sending: the message in `toChatId`. Nothing is uploaded again |
| `PUT /chats/:chatId/messages/:seq/pin` | `{ on }` | `BuddyMessageAnswer`. Whoever may write in the chat; 100 pins at most |
| `GET /chats/:chatId/library` | `kind` `MEDIA`, `DOCUMENTS`, `LINKS` or `PINNED`; `cursor`, `limit` 10 to 60 | `BuddyLibraryPage`. Go on while `cursor` is not null, also after an empty page of links |
| `GET /reports/:id/files/:place/content`, `/preview` | | A file of a reported message, for its reviewers. `place` is the `id` in `message.files`. Opening one is recorded, once in five minutes |

**Sending, step by step.**

1. Start. Cut the file into slices of `partBytes` and send them, one or two at a time for a file, three files at once. A part has exactly `partBytes` bytes, the last one the rest.
   After 429 `BUDDY_TOO_MANY` or 408 `BUDDY_FILE_PART_SLOW` send the same part again, after `details.retryAfterSeconds` when it is there.
2. After a lost connection or a reload ask `GET .../files/:fileId` and send the parts that are missing from `stored`. A part that is sent twice does no harm,
   but not twice at the same moment.
   **An upload that gets no new part for an hour (`BUDDY_FILE_LIMITS.pausedMinutes`) is deleted.** Then every route of it answers 404 `BUDDY_FILE_NOT_FOUND`: say "This upload was paused for too
   long and has to start again", and start it from the beginning. Say so while it is paused as well: "Continue within an hour, or it starts again."
3. `finish`, then send the message at any time: you need not wait for the check. With 202 show it at the end of the chat, for you only, with "Checking files".
4. The event `{ kind: "files", chatId }` says that something of yours changed: ask `GET .../pending` (and `GET .../files/:fileId` for files still in the text field). The message itself comes with
   the usual `message` event, and its `clientId` says which entry it replaces.
5. `REFUSED`: name the files with a `problem` and offer "Send the rest" and "Delete". `FAILED`: show `reason`; offer the same two. `scannerAway`: "The check takes longer than usual. It is sent as soon as it is done."

A finished file that is not sent is deleted after 24 hours. What was checked is what is sent: a finished file can't be changed. Whether the workspace still takes files of this name is asked again
when it is sent or forwarded (`BUDDY_FILE_REFUSED`). Pictures (not HEIC) are drawn anew, so `bytes` can change with the check, and where and with
what they were taken is gone. A picture has 25 million points at most (`picturePixelsMax`), a WebP 12 million (`webpPixelsMax`), all frames of a moving one together. A larger one is refused with the problem
`PICTURE`, so ask the browser for its size before uploading it.

**The picture of a group.** For its owners, a JPEG, PNG, WebP or GIF (`BUDDY_GROUP_PICTURE`). `POST /chats/:chatId/picture` takes what `POST .../files` takes and answers the same; then its parts and `finish`, as above. It is
checked like every file, drawn as a still square, and put up by the server when it passed: nothing has to be sent. Until then only the person who chose it sees it, with `GET /chats/:chatId/picture`
(`{ upload }`: `WAITING`, or `REFUSED` with its `problem`; null when there is none). Ask again on the event `files`; `chat` says that the group has another picture. When two owners choose one,
the later choice counts. `DELETE` goes back to the initials. `pictureId` in `BuddyChatSummary` names the picture: `GET /chats/:chatId/picture/:pictureId/preview` (160 px) and `/content` (512 px), for
people who are in the group. Another picture has another id, so what was loaded can be kept.

**Showing.** Messages carry `files` (`BuddyFileView`), quotes and chat previews only kind and name. `shown` says what the app may show itself; null is "Download" only. `withdrawn`: something harmful was found later, "This file is
no longer available". Load pictures, previews and PDF with `fetch` and the usual header and show them from a blob: an `<img src>` can't send the header, and there is no address that works without it.

**Playing.** `POST .../play` right before setting `<video src>` or `<audio src>` to `url`. The answer sets a cookie for this one address (HttpOnly, one hour), so the browser can load the file in ranges. It is no share
link: elsewhere it opens nothing, and each range asks again whether you may see the message. When the player reports an error, call it again and go on at the same second.

| Code | Status | When |
|---|---|---|
| `BUDDY_FILES_OFF`, `BUDDY_FILES_ROLE` | 403 | Switched off for the workspace or not in the plan; not for your role |
| `BUDDY_FILE_NOT_FOUND` | 404 | Not there, not yours, not checked, withdrawn, or in a message you can't see |
| `BUDDY_FILE_REFUSED` | 422 | `details.problem` of `BUDDY_FILE_PROBLEM_WORDS` |
| `BUDDY_FILE_TOO_LARGE` | 413 | `details.maxMb`. Pictures have a limit of their own, `pictureMbMax` |
| `BUDDY_STORAGE_FULL`, `STORAGE_LIMIT_REACHED` | 409 | No space for chats, or in the workspace |
| `BUDDY_UPLOADS_BUSY` | 409 | Three uploads are going on; one with no new part for 10 minutes does not count |
| `BUDDY_UPLOADS_FULL` | 409 | 30 files, or 1 GB (`unsentMbMax`), are uploaded or on their way and not sent. Show the sentence |
| `BUDDY_FILE_PART_SLOW` | 408 | One part took longer than 4 minutes. The connection is closed; send the part again |
| `BUDDY_FILE_PART_SIZE`, `BUDDY_FILE_PART_TYPE`, `BUDDY_FILE_PART_UNKNOWN` | 400, 415, 404 | The part has the wrong size or type, or there is no such part |
| `BUDDY_FILE_INCOMPLETE` | 409 | `finish` before every part arrived |
| `BUDDY_FILE_UPLOADING`, `BUDDY_FILE_USED`, `BUDDY_FILE_NOT_SENDABLE` | 409 | Sending a file that is not finished, was sent, or was refused; `details.fileId` |
| `BUDDY_FILE_WAITS` | 409 | It belongs to a message that waits: delete that one |
| `BUDDY_PENDING_NOT_FOUND`, `BUDDY_PENDING_EMPTY` | 404, 409 | It was sent or deleted meanwhile; nothing is left to send |
| `BUDDY_NOTHING_TO_FORWARD`, `BUDDY_PINS_FULL`, `BUDDY_FILE_NOT_PLAYABLE` | 409 | |
| `BUDDY_CURSOR_INVALID` | 422 | Begin the library again |
| `BUDDY_SCANNER_FAILED` | 503 | The scanner does not find what it must, so no new file is taken |
| `BUDDY_FILES_UNAVAILABLE` | 503 | The storage can't be reached, or this file is being checked again because the scanner did not work when it was sent. Show the sentence; it can work in a few minutes |
| `BUDDY_FILE_DAMAGED` | 500 | The stored bytes are gone or were changed |

A person can start 200 uploads an hour, and a minute send 240 parts, open 600 files or ranges, and load 60 pages of a library. Of parts at most 6 at the same moment, and none twice
(429 `BUDDY_TOO_MANY`). Parts, contents, previews and `pending` do not use up the general allowance per IP.

### Live connection and catching up

The contract is `packages/shared/src/buddy-live.ts`. For proxies and several servers see *Buddy Chat's live connection* in
`docs/DEPLOYMENT.md`.

| Route | Sends | Answers |
|---|---|---|
| `GET /stream` | the usual `Authorization` header; `again=1` when it is opened again | `text/event-stream`: `data: <BuddyLiveEvent>` and an empty line; a line with only `:` every 25 seconds |
| `POST /stream/view` | `BuddyViewInput`: the chats and people on screen | 204. Typing and online status come for these only. `idle`: the app has not been used for `BUDDY_LIVE.awayAfterMinutes` |
| `POST /stream/typing` | `BuddyTypingInput` | 204. Say it again at most every 3 seconds while typing |
| `POST /catch-up` | `BuddyCatchUpInput`: the chats held on the device, each with its last `changeSeq` | `BuddyCatchUp`: what changed in them, which are closed, the chat list and the badge |

- **Read it with `fetch`**, not `EventSource`: a token in the address is never accepted.
- **Events carry ids and numbers**, never text or names. The routes above give the rest, and check again who may see it.
- **After every `ready`, ask `/catch-up`.** The stream tells only what happens from then on.
- **The end** is `{ kind: "bye", reason }`: `TOKEN` (get a new access token, then connect), `REFUSED` (ask `/status` first), `REPLACED` (a
  fourth connection of the same person closed the oldest) or `SERVER` (try again after a few seconds). A connection that is not read for
  too long is cut without one.
- It is open to those who may write now. While chats can only be read, `/stream` answers 403 `BUDDY_OFF` or `BUDDY_NOT_IN_PLAN`, and
  `/catch-up` still works.
- Session, account, role, plan and the switch are checked again within 60 seconds for every open connection, and at once when they change
  on the same server.
- Somebody who is not in an `online` list is not known to be online. That is not the same as offline. `away` names those of the list whose
  every open app is idle.
- **Who is told about whom.** `online` and `away`: buddies, people in the same group, and in a direct chat once the other person has written in it, because opening one asks nobody. `/people/status`:
  buddies, and people who have written in a chat or group the asker is in, as long as they can use Buddy Chat themselves. Never with a block between the two, and only while `onlineStatus` is on.
- **Status.** An answer of `/people/status` can be up to 30 seconds old, the holidays in it a minute; modules, hiding, blocks and chats are asked again each time. `LEAVE` comes from a full
  day of approved leave today, with the day they are back when that is within 14 days; `SHIFT_ENDED` from a planned shift or roster, never from a punch. The kind of leave, its reason, half days
  and leave to come are never answered. Each part needs its module and plan. Who is not in the answer may have nothing to show, hide it, or not be yours to see: nothing says which.
- **`hideStatus`** takes somebody out of `online`, `away`, typing and `/people/status`. **`hideReads`** works both ways: no `read` events, no names and no count, for others about them and for them about others.
- These routes and `GET /chats/:chatId/changes` do not use up the general allowance. They have their own per IP, ten times as large, and
  per person and minute 30 for `/stream`, 30 for `/catch-up`, 300 for `/changes`, and 240 for `/stream/view` and `/stream/typing` together
  (429 `BUDDY_TOO_MANY`).
- One server keeps connections open for at most 25 workspaces. For one more, `/stream` answers 503 `BUDDY_LIVE_UNAVAILABLE` with `Retry-After`
  and `details.retryAfterSeconds`: ask `/catch-up` now and then until it works again.

| Code | Status | When |
|---|---|---|
| `BUDDY_STREAM_GONE` | 409 | The connection named in `/stream/view` is closed, or another server holds it |
| `BUDDY_LIVE_UNAVAILABLE` | 503 | The server is stopping, has connections for as many workspaces as it can, or can't open one now |

### Searching

`POST /search`, though it changes nothing: what somebody looks for must not stand in an address, where browsers, proxies and logs keep it. Contract:
`packages/shared/src/buddy-search.ts`.

- A message is found when it has **all** the words. A word is found by its beginning, from two written letters on, in any script; one letter only as a whole
  word. Filters: `chatId`, `personId` (who wrote it), `from` and `to` (moments, `to` not included), `hasLink`. No words: 422 `BUDDY_SEARCH_EMPTY`.
- Every hit is decrypted and checked against the rules above before it is given out. In groups the messages of people you blocked are left out.
- `parts` is a piece of the message as plain text, the found words with `found: true`. Never make HTML of it by hand.
- Each request does a fixed amount of work. So a page may have few hits, or none, and still have a `cursor`: send it back with the same search to go on.
- `incomplete` is true while some messages, or the new text of edited ones, are not in the search tables yet and could not all be read, and when somebody is in
  more than 500 chats (the ones with the newest messages are searched).

### Reports

Contract: `packages/shared/src/buddy-reports.ts`. Anybody who can read a message can report it: also in a chat they left, and while Buddy Chat is switched off. The
message and up to five before it are copied under a key of the report's own. Nobody in the chat is told.

| Route | Who | Sends | Answers |
|---|---|---|---|
| `POST /chats/:chatId/messages/:seq/report` | who can read it | `BuddyReportInput` | 201 `BuddyMyReport`; 200 when their report of it is still open |
| `GET /reports/mine` | signed in | | `BuddyMyReports`: `lookedAt`, never what was decided |
| `GET /reports/waiting` | signed in | | `BuddyReportsWaiting`: may they review, how many wait |
| `GET /reports` | reviewers | `state` `OPEN` or `DECIDED`, `cursor`, `limit` | `BuddyReportList` |
| `GET /reports/:reportId` | reviewers | | `BuddyReportView`. Written to the report's log each time |
| `POST /reports/:reportId/reporter` | reviewers | `BuddyReporterInput`: why | `BuddyReporterName`. Written to the log |
| `POST /reports/:reportId/decision` | reviewers | `BuddyDecisionInput` | `BuddyReportView` |

- **Reviewers** are all super admins (whoever holds the role, also while working in another one) and the people in the setting `reportReviewerIds`, which may be empty.
  They need an active Employee account; it is asked on every request. An External super admin learns how many reports wait, and nothing else. This opens no chat and no
  other message. Reviewing works while Buddy Chat is switched off or not in the plan.
- **A report about a reviewer's own message, and one they made, does not exist for them**: 404 `BUDDY_REPORT_NOT_FOUND`, and it is in no count of theirs. That goes for super admins too,
  and for every other report of a message they reported. When nobody could decide it, super admins are told to add a reviewer (`needsReviewer`, the alert `REVIEWERS`), without details;
  one whom it concerns only if it concerns all of them. The same rule decides for each super admin which problems about reports the dashboard shows.
- `REMOVE` deletes the message for everybody in the chat, also in one on legal hold: the copy in the report is the record.
- `PASS_TO_HR` raises a private case with the copies and the reviewer's note, not the reporter's name. Case and decision are stored together or not at all.
  Whoever reported the message never gets that case, also as a member of the committee. `hrKinds` says which kinds HR takes; empty: don't offer it.
- `DEALT_WITH` closes the report without calling it nothing: the note says where it is looked after. Nobody else is told, and the reporter hears only that somebody looked.
- Reports are deleted a year after the decision, except in a chat on legal hold. This, and the notices to reviewers, go on while Buddy Chat is off.

| Code | Status | When |
|---|---|---|
| `BUDDY_REPORT_NOT_POSSIBLE` | 409 | Your own message, a line of the system, or a text you can't see |
| `BUDDY_MESSAGE_DELETED` | 409 | It was deleted before it was reported |
| `BUDDY_NOT_REVIEWER` | 403 | Not a reviewer |
| `BUDDY_REPORT_NOT_FOUND` | 404 | Not there, or not yours to decide |
| `BUDDY_REPORT_DECIDED` | 409 | Decided already |
| `BUDDY_REPORT_HR_CLOSED` | 409 | HR can't take this kind of private case now. Nothing was stored |
| `BUDDY_REPORT_NOTE_NEEDED` | 422 | A note is needed for every decision but `NOTHING_WRONG` |

### Investigations

Contract: `packages/shared/src/buddy-investigations.ts`. For a serious case, named chats can be read for some days. Two people approve, and every view is logged. Off by default
(`investigationsEnabled`), in the Enterprise plan only. No other route opens a whole chat to somebody who is not in it. Private chats can't be part of a request: the server doesn't have their text.

| Route | Who | Sends | Answers |
|---|---|---|---|
| `GET /investigations/access` | signed in | | `BuddyInvestigationsAccess`: may they ask, may they approve, is there anything to see, how many wait for them. Never a refusal |
| `GET /investigations` | asker (their own), approvers, super admins | `cursor`, `limit` 5 to 50 | `BuddyInvestigationList`, the newest first. Empty for everybody else |
| `POST /investigations` | super admins and approvers | `BuddyInvestigationInput` | 201 `{ id }` |
| `GET /investigations/:id` | as the list | | `BuddyInvestigationView`: request, approvals and log. Never a message |
| `GET /investigations/:id/log` | as the list | `before`: `logBefore`, then `before` of each answer | `BuddyInvestigationLogPage`: older entries, 500 at a time, back to the first |
| `GET /investigations/people` | whoever may ask now; 404 for everybody else | `q`, 2 letters or more | `BuddyInvestigationPeople`: at most 10 by name, `{ id, name, hasLeft }` and nothing else. Also people who have left |
| `POST /investigations/:id/approval` | approvers | `BuddyInvestigationDecisionInput` with the `scopeHash` they were shown | `BuddyInvestigationView` |
| `POST /investigations/:id/stop` | asker, approvers, super admins | | `BuddyInvestigationView`. At once |
| `POST /investigations/:id/closing` | asker, after the approval | `BuddyInvestigationClosingInput`; once, it can't be changed | `BuddyInvestigationView` |
| `POST /investigations/:id/chats/:position/messages` | asker, while access runs | `{ before? }` | `BuddyInvestigationPage`: 50 messages. Each call is an entry in the log |
| `POST /investigations/:id/files/:fileId/open` | asker, while access runs | | the file, whole. An entry in the log |

- **Everybody here needs an active Employee account.** An approver is somebody in `investigationApproverIds`, and counts three full days after another super admin confirmed them, for requests made after that.
  `GET /settings` has `approvers` with `countsFrom`. Being a super admin is not enough to approve.
- **Approvers are proposed and confirmed.** Adding people with `PUT /settings` makes a proposal (`approversProposal`), one at a time; taking somebody off works at once. `POST /settings/approvers`
  `{ decision: "CONFIRMED" | "REFUSED", hash }` (super admin) answers the new view. `hash` stands for what was shown: who was proposed, by whom, who made each account and when, and the changes of the last 90 days
  about signing in. Whoever confirms has an Employee account, signed in with a password, and is separate from whoever proposed it. Any super admin can refuse.
- **Everybody a request needs has to be separate**, so that one administrator can't be several of them. `services/separate-people.ts` decides it, and nothing else does. Somebody depends on whoever set their
  present password or address, made their account, made it active again, gave them a role with power or changed its type; on whoever could have been signed in as one of those or read the mail with the link;
  and so on to the end. Two are separate when these lists, themselves included, have nobody in common: the asker and every approver from each other, and whoever proposed an approver from whoever confirmed them
  and from that approver. It is asked with everybody together when proposing, confirming, asking, deciding and before each page and file. `cantDecide` (requests, `approvers`, `approversProposal.people`) says
  why an approver can't decide, and what has to be done.
- **When it can't be known, the answer is no**: a circle, too many steps, an account the directory, single sign-on or the platform made, or one without a record. Only what happened before the update counts as
  nothing, otherwise no workspace that is there could use this. Without two separate super admins investigations can't be switched on (`locks.investigationsEnabled.by` is `PEOPLE`).
- **Only a session that was signed in with a password asks, decides or reads**: whoever set up a sign-in provider could always be the one behind it. Changing a password that somebody else set changes nothing:
  whoever set it can do that too. Another super admin has to reset it, or an emailed link that nobody with a part in the request could have read.
- **And changes wait.** Any change of how an approver signs in (password, address, making the account active again), also their own emailed reset, starts their three days again. For an asker it ends reading
  for good when somebody else made it or could have; after one of their own they wait three days. A change for the whole workspace (a sign-in provider, the sign-in rules, the mail server, the mails with a
  sign-in link) means that for three days nobody but whoever made it proposes or confirms approvers, decides or reads: `waitsUntil`. Super admins and approvers are told of all of these, and a notice about the list of approvers names every
  such change of the last 90 days. Whoever asks, approves or refuses gets a notice themselves. These warnings are mailed whatever the workspace switched off.
- **Whoever is involved gets 404**, as for a request that does not exist: the people named in it, and everybody who was or had been in a chat that fitted it when it was made, also when several groups
  fitted, super admins included. It is in no list, number or notice of theirs, and no answer says that something was left out. Whoever joins a chat later keeps what they could see and can stop it, but
  can't decide.
- **Two different approvers, never the asker.** One refusal closes the request. With the second approval the first approver is asked again: if they don't count any more, the request goes on waiting.
- **The chats, the dates and the days of access can't be changed**: there is no route for it, and they are sealed with the approvals. Rows that differ open nothing any more; it is logged and the super admins are told.
- **Whether a chat was found is not said when asking**, only after the approval (`result`). A chat the asker is or was in is refused.
- **Reading** asks everything again for each page and file, and once more before the answer goes out. The entry in the log is stored first; without it nothing is shown. It leaves no trace in the
  chat: no read mark, no live event. An answer has `no-store`. The end of access is told by the database's clock.
- **From the approval until access ends the chats are kept** as on legal hold: nothing in them is edited or deleted, and nobody in them can be erased.
- **The log** has numbers without a hole, and each entry depends on the one before: `logMissing`, `changed` and `logDamaged` show what somebody removed or changed in the database.
  Damage stays visible whatever is written later. A request and its log are always compared as they were at one moment, and before damage is written down and access ends they are read again with the request locked.
  `closedBecause` (the view of one request) gives the asker, and nobody else, the sentence of `BUDDY_INVESTIGATION_NOT_SEPARATE` when that is why `open` is false. At most 500 pages and files can be opened for one request within a day. Stopping works also with a damaged log.
- **Switched off, or out of the plan**: the records stay readable to the same people and stopping works. Asking, approving, reading and closing answer 403. A request whose
  time still runs has `paused`: `OFF` while it is switched off or out of the plan, `ROLE` for an asker whose role can't use it now, otherwise null. Switching on again does not make access longer.
- `GET /status` has `investigations` while it is on: say `BUDDY_INVESTIGATIONS_NOTICE` where Buddy Chat says who can read a chat. The people in a chat are not told individually.
- `GET /status` has `privatePossible` where people of the workspace can have private chat devices on this server (also for somebody who can't use Buddy Chat): the forms that reset a password warn then. The platform console's `GET /organizations` says the same per workspace as `privateChatPossible`.
- Proposing, confirming, refusing or removing approvers, and switching it on or off, is told to all super admins and all old and new approvers (`buddy.investigation`).
- The general audit log gets the number of a request when everything is over, not before, and names nobody. Records are deleted three years after access ended, and one year after the end of
  a request that was never approved; not while somebody in it is on legal hold.

| Code | Status | When |
|---|---|---|
| `BUDDY_INVESTIGATION_NOT_FOUND` | 404 | Not there, or not for this person |
| `BUDDY_INVESTIGATION_NOT_ALLOWED` | 403 | Neither a super admin nor an approver who counts |
| `BUDDY_INVESTIGATION_SIGN_IN` | 403 | Proposing or confirming approvers, asking, deciding or reading: somebody changed how people sign in, this session did not come through a password, or this person isn't separate from somebody with a part in the request |
| `BUDDY_INVESTIGATION_NOT_INDEPENDENT` | 403 | Confirming approvers whom somebody they depend on proposed |
| `BUDDY_INVESTIGATION_NOT_SEPARATE` | 403 | Reading: since the approval, one of those who approved could have become the asker, or nobody can say who could |
| `BUDDY_INVESTIGATION_TWO_ADMINS` | 409 | Proposing approvers or switching on without two independent super admins |
| `BUDDY_INVESTIGATION_PROPOSAL_CHANGED` | 409 | The proposal is not what was shown, or is decided |
| `BUDDY_INVESTIGATION_OWN` | 403 | Deciding about their own request |
| `BUDDY_INVESTIGATION_NOT_ASKER` | 403 | Reading or closing somebody else's request |
| `BUDDY_INVESTIGATIONS_OFF`, `BUDDY_INVESTIGATIONS_NOT_IN_PLAN`, `BUDDY_INVESTIGATIONS_ROLE` | 403 | The switch, the plan or the role leaves it out |
| `BUDDY_INVESTIGATION_OWN_CHAT` | 409 | A chat the asker is or was in |
| `BUDDY_INVESTIGATION_APPROVERS` | 409 | Fewer than two other approvers count |
| `BUDDY_INVESTIGATION_DECIDED` | 409 | This person has decided already |
| `BUDDY_INVESTIGATION_CLOSED` | 409 | Decided, stopped or lapsed |
| `BUDDY_INVESTIGATION_CHANGED` | 409 | It is not what the approver was shown |
| `BUDDY_INVESTIGATION_WAITING` | 409 | Not approved yet |
| `BUDDY_INVESTIGATION_ENDED` | 409 | Access has ended |
| `BUDDY_INVESTIGATION_SCOPE_WRONG` | 409 | The rows are not what was approved. Nothing opens any more |
| `BUDDY_INVESTIGATION_NO_CHAT` | 409, 404 | No chat, or several, were found; 404: no chat with this number in the request |
| `BUDDY_INVESTIGATION_HAS_CLOSING` | 409 | The closing note is written |
| `BUDDY_INVESTIGATION_DATES` | 422 | The last day is in the future |
| `BUDDY_FILE_NOT_FOUND` | 404 | No such file inside the chats and dates, or it did not pass the check |

### Short notices and personal choices

Contract: `packages/shared/src/buddy-notices.ts`.

- The live event `message` has `notify: true` for a direct message and for a mention. If that chat is not on the screen, ask
  `GET /chats/:chatId/messages/:seq/notice`: `{ notice }`, or `{ notice: null }` for "show nothing", without a reason. The server looks at mute, blocks, what was
  read meanwhile, working hours and the person's choice. Nothing older than ten minutes gets a notice.
- `notice.text` is there only when the workspace (`showTextInNotifications`) and the person both allow it.
- `GET /choices` and `PUT /choices` (`BuddyChoicesInput`: only what changes) answer `BuddyChoicesView`: notices, their text, what happens outside working hours,
  the email about missed mentions, and `hideReads` and `hideStatus` (*Live connection*). `workspace` says what the workspace leaves to choose.
- **Working hours** are those of the person's shift or roster for the day, else the workspace's working day, with an hour before and after. Days off,
  holidays and full days of leave are outside. The badge counts always.
- **The email about missed mentions** (`buddy.mentions`) is sent only where the workspace switched it on: when a mention stays unread for an hour, at most every four
  hours, with the number of messages and nothing else.

A person's own data export holds the messages and drafts they wrote, the reports they made and their choices, and nothing of other people (nor that somebody reported them); the one HR prepares holds none and says
so. Erasing a person empties their messages and removes their drafts, reactions, saves, contacts and choices, the reports about their messages, and their name and note
in reports they made. It is refused (409
`HR_RETENTION_BLOCKED`, the blocker `CHAT_HELD`) while a chat they are or were in is on hold because of somebody else.

### Private chat

Contract: `packages/shared/src/buddy-private.ts` (and `buddy-private-envelope.ts` for what is inside a sealed copy). Private chat is a trial that no independent outside team has reviewed
([DEPLOYMENT.md](DEPLOYMENT.md#trying-private-chat-on-a-test-server)). It is for two people. The devices seal the text; the server stores the sealed copies and public keys, and gets the text only of a message that somebody reports.

All routes are under `/api/buddy/private`, for a browser session only (never an access token). Behind them stands one door: while Private chat is `OFF` for the caller, every
address there, also one that does not exist, answers the same 404 `BUDDY_PRIVATE_NOT_FOUND`. The mode is `OFF`, `TRIAL`, `STOPPED` or `ON`. `ON` needs an outside review, which
there has not been. While it is `STOPPED` (`details.reason`: `SETTING`, `PLAN`, `TRIAL_ENDED`, `TRIAL_FULL` or `PULLED_BACK`), what is on a device can still be read and reported,
and devices can be removed; setting up, joining, approving, looking for people, opening a chat and sending are refused.

| Route | Sends | Answers | While stopped |
|---|---|---|---|
| `GET /state` | | `BuddyPrivateState`: mode and reason, the trial, own devices, whether this browser is one, whether something waits, the keeping time and the server's clock | yes |
| `POST /devices` | `{ name, password?, code? }` | 201 `BuddyPrivateNewDevice`: set up, or ask to join | no |
| `POST /start-again` | the same | 201; removes everything of the caller first | no |
| `DELETE /devices/:id` | | 204: remove, or refuse one that waits | yes |
| `POST /devices/:id/approve` | the main device's signature | `{}` | no |
| `POST /devices/here/share` | `{}` | `BuddyPrivateShare`: the server's half of the storage key, for this browser alone | yes |
| `POST /keys/upload`, `POST /keys/query` | what the library sends | what the library expects | yes |
| `POST /keys/claim`, `POST /keys/identity`, `POST /keys/signatures` | what the library sends | what the library expects | no |
| `GET /events/:userId` | | `BuddyPrivateEvents`: changes of devices, of yourself or of somebody you have a private chat with | yes |
| `GET /people` | `q` | `BuddyPrivatePeople`: colleagues you may write to, and whether they are set up | no |
| `GET /chats` | | `BuddyPrivateChats`: with whom, and when something was sent last. Never a text or a count | yes |
| `POST /chats` | `{ userId }` | the chat with this person, made when there is none | no |
| `POST /chats/:chatId/messages` | `BuddyPrivateSendInput`: `id`, `commitment`, `silent`, one sealed copy for each device, `leftOut` | 201 `BuddyPrivateSent`. The same `id` again gives the first answer | no |
| `GET /inbox` | `after`, `removedAfter` | `BuddyPrivateInbox`: the copies waiting for this device, the number of keys left, and what the workspace removed | yes |
| `POST /inbox/received` | `{ ids }` | 204. Only then are the copies deleted | yes |
| `POST /reports` | `BuddyPrivateReportInput`: `chatId`, `reason`, `note?`, `message`, `earlier` | 201 `BuddyPrivateReported`; 200 when their report of it is still open | yes |

- **Every change of who can read asks who is there again.** Setting up, joining and starting again need the password or a code of the authenticator app; an account with neither (single sign-on) must have
  signed in within the last 10 minutes. They need a session with "Remember me". A push subscription and a share of the storage key are never given to an access token.
- **A device waits** until the main device (the first) approves it, for one day at most. A person has at most 3 devices and one waiting. A device not opened for 90 days is removed, and the list warns from day 60.
- **Sending is checked under locks**: the switch, both accounts, the block and contact rules, the sending device, and that the devices named are exactly those of both people. A blocked sender gets the answer
  for somebody without a device; a block is never told. A copy of a device that is full is refused with `full`, without saying why.
- **A copy is deleted** once its device says it has it, and after 30 days at the latest.
- **Reports** bring the exact text and its opening. The server makes the commitment again: `PROVEN`, `NOT_PROVEN` (the entry is gone or only a mark is left), or a refusal, also of what can't have been
  sent: a time to come, a device the author never had, a chat nobody wrote in. A reviewer also sees `NO_TRACE`, when an entry should be there and is not; the reporter's answer says `NOT_PROVEN` then.
  The time of a message that is not proven is the reporter's word. The opening is not stored. The report is
  read and decided with all others ([Reports](#reports)): `chatKind` is `PRIVATE`, `chatId` 0, it has `proof`, and the decision is `NOTHING_WRONG`, `DEALT_WITH` or `PASS_TO_HR`, never `REMOVE`.
  `GET /buddy/reports/mine` leaves it out.
- **The live event** `private` carries `chatId` 0 and says only "ask again". A push or a notice says who wrote, never a text.
- **Limits** (`BUDDY_PRIVATE_LIMITS`): a text of 8,000 characters; a request of 1 MB; 5 set-ups a day; 10 password or code tries an hour; 60 new chats or looks for keys an hour and 10 for each device;
  60 requests a minute to `/events` and `/people`, and to `/chats`; 60 a minute and browser to each of `/inbox` and `/inbox/received`; 30 a minute to `/reports`, and reports count among a person's 20 a day.
  A message also counts among the workspace's messages a minute. A device holds at most 1,000 waiting copies, 300 of one chat.

| Code | Status | When |
|---|---|---|
| `BUDDY_PRIVATE_NOT_FOUND` | 404 | Private chat is off for you, or there is no such chat, person or device for you |
| `BUDDY_PRIVATE_STOPPED` | 409 | `details.reason` says why. Reading goes on |
| `BUDDY_PRIVATE_NO_DEVICE` | 409 | This browser is not one of your devices |
| `BUDDY_PRIVATE_WAITING` | 409 | This device has not been approved |
| `BUDDY_PRIVATE_NOT_HERE` | 403 | No "Remember me", or another browser than the device was set up in |
| `BUDDY_PRIVATE_SIGN_IN_AGAIN` | 403 | Password or code wrong or missing; `details.needs` is `PASSWORD`, `CODE`, `PASSWORD_OR_CODE` or `FRESH` |
| `BUDDY_PRIVATE_TOO_MANY_DEVICES` | 409 | Three devices, or one waiting already |
| `BUDDY_PRIVATE_KEYS` | 409 | Another identity exists, this is not the main device, or the keys are not this device's |
| `BUDDY_PRIVATE_DEVICES` | 409 | The devices named are not the ones there are now; `details.devices` and `details.full` |
| `BUDDY_PRIVATE_BLOCKED` | 403 | `details.block` says which rule |
| `BUDDY_PRIVATE_PROOF` | 422 | The reported text and its opening don't fit what was sent |
| `BUDDY_REPORT_NOT_POSSIBLE` | 409 | Your own message |

- **Records.** Private messages are outside search, AI help, file checks, blocked words and sites, investigations and the dashboard. The keeping time marks the server's entries and forgets the marks 90 days later;
  each device deletes its own messages. A legal hold on either of two people keeps entries and marks, never a text, and copies still end after 30 days. A person's own export lists their devices and the times they
  sent something (at most the newest 10,000), without names; the one HR prepares holds none. Erasing removes devices, keys, waiting copies and events; the person's entries become marks for 90 days, and the erase
  is refused (409 `HR_RETENTION_BLOCKED`, `CHAT_HELD`) while a private chat of theirs is held. A person who leaves, or whose password or address an administrator changes, loses their devices and waiting copies.

## The installed app and notifications on devices

Contract: `packages/shared/src/push.ts`. How to set it up: [DEPLOYMENT.md](DEPLOYMENT.md#the-installed-app-and-notifications-on-devices).

Public, and the same for everybody at an address:

- `GET /api/app/config`: `{ serviceWorker }`. `false` tells browsers to remove the service worker. It needs no workspace.
- `GET /api/app/manifest.webmanifest`: name, colours, icons and shortcuts, with the workspace's own name and logo when it has them.
- `GET /api/app/icon/:kind`: `192`, `512`, `maskable-512` or `apple-180`, drawn from the workspace's logo. 404 without one.

For whoever is signed in, under `/api/push`:

- `GET /`: `PushView`: `reason` (`SERVER`: no key, `OFF`: the workspace's switch, `null`: on), the public key, the person's choices and their devices. A device's address is never answered.
  `endsWithBrowser`: this sign-in was made without Remember me, so nothing can be switched on here. `idleMinutes`: `SESSION_IDLE_TIMEOUT_MINUTES`, after which notifications stop too.
- `POST /devices` with a browser's `PushSubscription.toJSON()`: `{ id }`. It belongs to this person and this session. Only addresses of the push services of Google, Apple, Mozilla and
  Microsoft are taken (422 `PUSH_SERVICE_UNKNOWN`). Ten for each person; one more takes the place of the one used longest ago. 409 `PUSH_OFF` while they are off,
  409 `PUSH_SESSION_SHORT` for a sign-in without Remember me.
- `POST /devices/check` with `{ endpoint }`: `{ state, id }`. `OFF`: end the subscription in the browser. `RENEW`: the server's key changed, subscribe again.
- `DELETE /devices/:id` removes one, `POST /devices/:id/test` sends one that says it works (502 `PUSH_NOT_TAKEN`, 409 `PUSH_OFF`).
- `PUT /choices` with only what changes: `chat`, `tickets`, `time`, `news` (company news and celebrations), `other`, `showNames`, `decide`, `outsideHours` (`HOLD`, `SEND`). 409 `PUSH_DECIDE_OFF` for `decide` while the
  workspace forbids it (`PushView.decideAllowed`).
- `GET /settings` and `PUT /settings` `{ enabled?, decideAllowed? }`, super admins only. `GET` also answers `news: { newsOwnDay, newsTeamDay, newsWishes, newsColleague, newsHoliday, newsClosing }`,
  and `PUT` takes each of the six as a boolean of its own; audited as `company_news.<kind>_on` or `_off`. 409 `PUSH_NO_KEY` without a key.
- `POST /api/notifications/:id/open`: `{ link }`, and marks it read. A push names a notification only by its number; the app asks here where to go.

20 changes, 60 checks and 5 tests in ten minutes for each person (429 `PUSH_TOO_MANY`).

**Who gets a push.** For each notification in the bell and each chat notice, the server looks at the moment of sending: the switch, the person's choices and hours, that the session of the
device is still valid, does not end with the browser and is not held at a new password or at setting up two-factor sign-in, what was read meanwhile, and for a chat also mute, blocks
and whether the person may still use it. One that is tried a second time is decided anew. Each push service has a line of its own, workspaces take turns in it, and a service that does not
answer is left alone for half a minute at a time. A device ends with a sign-out, a password change, the end of
access, and when somebody else signs in at the same browser.

**Approving from a push.** `POST /api/push/approve` `{ secret, device }`, without a sign-in and without a cookie: `{ result: "APPROVED" }`. The secret comes in the payload's field `approve`,
for an approver who switched `decide` on, and only for leave, work from home, comp-off, overtime, attendance corrections and timesheets with nothing flagged. It is for one request, one
device and one sign-in, works once and ends after 24 hours, or when the request changes or is decided. Every refusal is the same 409 `PUSH_NOT_APPROVED`. 500 `PUSH_APPROVE_FAILED`: it is not
known whether it was approved. 429 `PUSH_TOO_MANY` after 600 refusals in ten minutes from one address. The audit log names "notification: <device>", and `push.decide_on`, `push.decide_off`,
`push.decide_allowed` and `push.decide_forbidden` record the switches.

**Company news.** A worker looks every 15 minutes and tells each person in the morning of their own time zone: `celebration.own_day`, `celebration.team_day`, `team.new_colleague`,
`holiday.tomorrow`, and one last `hr.survey` or `hr.announcement` before it closes. In the app and on devices, never by email. `CompanyNewsSent` holds who was told what for 40 days, so
several servers tell it once.

**What it says.** Fixed words for each area, such as "There is news about your work.", and a chat's sender only where the person allows it. With `decide` on, a request says who asks, the
kind, and the dates or hours; never the type of leave, the reason or the project. Six kinds are named, never with their title: `hr.announcement`, `hr.survey`, `hr.training` (not a manager's notice about somebody
else), `hr.policy_published`, `celebration.own_day` and `celebration.team_day`. A person's own data export lists
their devices and choices; HR's copy does not.

## People (HR)

Everything under `/api/hr`, behind the session (no API-key scope, no MCP tool, and Ask AI never reads
it). Gates are **permission keys**, never role names: `hr:view`, `hr:manage`, `hr:config`,
`hr:approve`, `hr:sensitive:view`, `hr:documents:sensitive`, `hr:payroll`. "Module" is the plan
entitlement plus the workspace switch (Workspace settings > People (HR)).
**Changing a module's settings also needs SUPER_ADMIN as the active role** (table below); HR's daily
work with `hr:config` does not. A refused write with the module off is
`403 HRMS_MODULE_OFF`; **reads of stored records keep working** after a switch-off or a downgrade.
Every response is `Cache-Control: no-store`, and no body or error ever quotes a value the caller sent.

### Status and settings

| Route | Permission | Purpose |
|---|---|---|
| `GET /status` | signed in | Booleans the web uses to show People (entitled, enabled, has requests) |
| `GET /settings` | `hr:view` | The HR settings; still readable after a downgrade |
| `PUT /settings` | settings admin | Save settings; refuses a switch-on the plan lacks. Includes `accessLogRetentionYears` (1 to 50, default 7): how long data access log rows are kept |
| `PUT /number-series/:scope`, `PUT /approval-chains/:kind`, `POST /approval-chains/:kind/test` | settings admin | Employee IDs, approval chains and their test. Reads: `hr:view`. The People AI switches change (super admin only) with `PATCH /settings/ai/capabilities/:capability/switch` |
| `PUT /hiring/settings`, `PUT /hiring/interview-offer-settings`, `PUT /joining/settings`, `PUT /performance/settings`, `PUT /pay/settings` | settings admin | Module settings. Reads: `hr:config` |
| `PUT /help/settings`, `PUT /expenses/settings`, `PUT /exits/settings` | settings admin | Module settings. Reads: `hr:view` or `hr:config` |
| `POST /help/committee`, `PATCH` and `DELETE /help/committee/:memberId` | super admin | The members of the committee that reads private reports |
| `PUT /help/committee/settings` | settings admin | Its dates, how long reports are kept and the outside contact |
| `PUT /assets/settings`, `POST /assets/types`, `PUT /assets/types/:id`, `POST /assets/types/:id/archive` | settings admin | Equipment settings and types. Settings read: `hr:config` |

"Settings admin" means the **active** role is SUPER_ADMIN or HR_ADMIN and holds `hr:config`; anyone else is refused with
`403 HR_SETTINGS_ROLE`. "Super admin" means the active role is SUPER_ADMIN.

A few fields inside these forms change only for a super admin, because they widen what HR itself can see or do, or are AI
switches: `checkerFallbackToSuperAdmin`, `accessLogRetentionYears` and `includeBankInPayrollExport` (`PUT /settings`); `staffIds`,
`managersSeePay`, `employeesSeePay` and `includeInPayrollExport` (`PUT /pay/settings`); `payerIds` (`PUT /expenses/settings`);
`aiAllowed` of a category (`PUT /help/settings`); `offerApproval` and `approversSeePay` (`PUT /hiring/interview-offer-settings`).
Switching `enabled`, `payrollEnabled` or `helpdeskEnabled` off (`PUT /settings`) is for a super admin too; switching them on is not.
From an HR Admin a changed value is `403 SETTING_SUPER_ADMIN_ONLY`; the same form
with those fields unchanged is saved. Audit rows of settings hold the names of the changed fields and ids, never the values. An
approval chain's row (`hr.approval_chain_updated`) holds its steps and fallback person before and after, by type and id, and the super
admins get an in-app notice when somebody else changes one.

### Approvals (the maker-checker inbox)

| Route | Permission | Purpose |
|---|---|---|
| `GET /approvals`, `GET /approvals/:id` | `hr:view` | List and read requests (a kind hidden from the caller is absent) |
| `POST /approvals/:id/reveal` | `hr:sensitive:view` | Reveal a masked value; rate limited |
| `POST /approvals/:id/approve`, `/reject` | `hr:approve` | Decide; never the requester (`HR_SELF_MAKER`) |
| `POST /approvals/:id/cancel` | signed in | Cancel your own request; the service decides |

### Profiles and people

| Route | Permission | Purpose |
|---|---|---|
| `GET /profile/me`, `PATCH /profile/me` | signed in | Your own HR record; low-risk fields save directly |
| `POST /profile/me/reveal` | signed in | Reveal your own masked value (shared reveal allowance) |
| `POST /profile/me/requests`, `GET /profile/me/requests` | signed in | Request a sensitive change (bank, ID, legal name) and list them |
| `GET /people` | `hr:view` | The directory |
| `GET /people/:userId/profile`, `.../profile/requests` | `hr:view` | A person's profile and their requests |
| `PATCH /people/:userId/profile`, `POST .../profile/requests` | `hr:manage` | Save, or request a sensitive change |
| `POST /people/:userId/profile/reveal` | `hr:sensitive:view` | Reveal a masked value |

### Documents

| Route | Permission | Purpose |
|---|---|---|
| `GET /documents/types` | signed in | Document types |
| `POST /documents/types`, `PATCH /documents/types/:typeId`, `POST .../archive` | `hr:config` | Manage types |
| `GET /documents/queue`, `/storage`, `/expiring` | `hr:view` | Verification queue, storage meter, expiring view |
| `GET /documents/:documentId/download` | signed in | Download (service decides; own allowance; audited) |
| `POST /documents/:documentId/verify`, `/reject`, `/purge` | `hr:manage` | Verify, reject, or request a purge |
| `DELETE /documents/:documentId` | signed in | Delete your own; the service decides |
| `GET`, `POST /profile/me/documents` | signed in | Your documents; upload (multipart, own allowance) |
| `GET /people/:userId/documents` | `hr:view` | A person's documents |
| `POST /people/:userId/documents` | `hr:manage` | Upload for a person (multipart) |

Sensitive document kinds also need `hr:documents:sensitive`. Not-found: `HR_DOCUMENT_NOT_FOUND`, `HR_DOCUMENT_TYPE_NOT_FOUND`.

An employee does not replace or delete their own document that is on file. They ask: `POST
/documents/:documentId/change-requests/replace` (multipart `file` and `reason`) or `.../change-requests/remove`
(`{ reason }`), and an HR approver decides it under `/approvals`; `GET /approvals/:id/document` shows both files. A rejected
document takes a new version directly. One live document per type unless the type has `allowSeveral`, in which case a new
upload needs a `label`: `409 HR_DOCUMENT_TYPE_ON_FILE`, `409 HR_DOCUMENT_LABEL_TAKEN`.

### Policies and the privacy notice

| Route | Permission | Purpose |
|---|---|---|
| `GET /policies`, `GET /policies/:policyId` | `hr:view` or own scope | The library |
| `POST /policies`, `PATCH /policies/:policyId`, `POST .../archive` | `hr:config` | Create, edit, archive |
| `GET /policies/scope-options` | `hr:config` | Sites for a policy's scope |
| `POST /policies/:policyId/versions` | `hr:config` | Publish a version (multipart) |
| `POST /policies/draft` | `hr:config` | New policy, Draft with AI: one PDF or .docx (magic bytes, 10 MB); its text is laid out in the standard sections for HR to review. Never stored; `aiUsed: false` with a fixed message when the workspace AI is off or fails |
| `POST /policies/:policyId/versions/draft` | `hr:config` | Publish a reviewed draft `{ sections, changeNote? }` as the next version (rendered to a PDF, then the normal publish) |
| `GET /policies/:policyId/people` | `hr:view` | Who has accepted and who is pending |
| `GET /policies/:policyId/versions/:versionId/download` | signed in | Download a version (records that it was opened by you) |
| `POST /policies/:policyId/acknowledge` | signed in | Accept the current version, as yourself. 409 `POLICY_NOT_OPENED` until you have downloaded that version |
| `GET /privacy-notice` | `hr:view` or own scope | The notice |
| `POST /privacy-notice/versions` | `hr:config` | Publish a version |
| `GET /profile/me/policies` | signed in | Your policies and notice |
| `GET /people/:userId/policies` | `hr:view` | A person's statuses |

Not-found: `HR_POLICY_NOT_FOUND`. Each item from `GET /profile/me/policies` carries `opened` (always true for the privacy notice).

### Checklists and onboarding

| Route | Permission | Purpose |
|---|---|---|
| `GET /checklist-templates`, `/:templateId` | `hr:view` or `hr:config` | Templates |
| `POST /checklist-templates`, `PUT /:templateId`, `POST /:templateId/archive` | `hr:config` | Manage templates |
| `GET /checklists`, `/checklists/unassigned`, `/checklists/:runId` | `hr:view` | Runs and the Unassigned queue |
| `POST /checklists`, `POST /checklists/:runId/cancel` | `hr:manage` | Start or cancel a run (onboarding or offboarding) |
| `POST /checklist-tasks/:taskId/complete`, `/block`, `/reopen` | signed in | The assignee, or `hr:manage`; the service decides |
| `POST /checklist-tasks/:taskId/skip`, `PATCH /checklist-tasks/:taskId` | `hr:manage` | Skip, or change owner or due date |
| `GET /profile/me/checklist-tasks` | signed in | Your open tasks |
| `GET /people/:userId/checklists` | `hr:view` | A person's checklists |
| `GET /pre-joiners`, `/pre-joiners/seats`, `/pre-joiners/:preJoinerId` | `hr:view` | Pre-joiners and seat headroom |
| `POST /pre-joiners`, `PATCH /:preJoinerId`, `POST .../accept`, `.../withdraw` | `hr:manage` | Manage a pre-joiner (onboarding module) |
| `POST /pre-joiners/:preJoinerId/convert` | `hr:manage` | Create the EMPLOYEE account (own allowance) |
| `GET`, `POST /pre-joiners/:preJoinerId/documents` | `hr:view`, `hr:manage` | A pre-joiner's documents |

Not-found: `HR_CHECKLIST_TEMPLATE_NOT_FOUND`, `HR_CHECKLIST_RUN_NOT_FOUND`, `HR_CHECKLIST_TASK_NOT_FOUND`, `HR_PRE_JOINER_NOT_FOUND`.

### Probation

| Route | Permission | Purpose |
|---|---|---|
| `GET /probation/my-reviews` | signed in | Reviews you owe as a manager |
| `GET /probation/people/:userId` | signed in | A person's probation view (`hr:view` or their manager) |
| `POST /probation/people/:userId/reviews` | signed in | Submit a review; the service decides |
| `POST /probation/people/:userId/extension-requests` | `hr:manage` | Request an extension (`PROBATION_EXTEND`, decided in Approvals) |
| `POST /probation/people/:userId/termination-requests` | `hr:manage` | Request ending employment in probation |

The earlier list, confirm and legacy extend routes stay at `/api/attendance/probation`.

`POST /api/attendance/probation/:userId/confirm` takes `{ note?, overrideReason? }`. If the probation was extended and its final review is not submitted, a plain confirm is `409 PROBATION_FINAL_REVIEW_REQUIRED`. `overrideReason` (3 to 500 characters) confirms anyway. It needs `hr:approve` (else `403 PROBATION_OVERRIDE_FORBIDDEN`) and is recorded in the audit row.

### Exits

| Route | Permission | Purpose |
|---|---|---|
| `GET /exits/me`, `POST /exits/me`, `POST /exits/me/withdraw` | signed in | Your own exit: read, resign, withdraw |
| `GET /exits/team`, `POST /exits/:exitId/manager-accept` | signed in | Your team's exits; the current manager only |
| `GET /exits`, `GET /exits/:exitId` | `hr:view` | Lists (`?view=open, left or withdrawn&cursor=`) and one exit |
| `GET /exits/by-person/:userId` | `hr:view` | One person's open or latest completed exit as `{ exit }`; `null` for yourself and for withdrawn |
| `POST /exits/people/:userId`, `/exits/:exitId/accept`, `.../withdraw`, `.../interview`, `.../fnf-handoff` | `hr:manage` | Record, accept, withdraw, exit interview, mark F&F inputs handed off |
| `POST /exits/:exitId/rescind` | `hr:manage` or `hr:approve` | Rescind; the service applies the split |
| `POST /exits/people/:userId/initiate-requests`; `POST /exits/:exitId/notice-waiver-requests`, `/last-day-requests`, `/fnf-signoff-requests` | `hr:manage` | Maker-checker requests, decided in Approvals |

Not-found: `HR_EXIT_NOT_FOUND`. Writes on an erased person are `409 HR_PERSON_ERASED`.

### Retention and Download my data

| Route | Permission | Purpose |
|---|---|---|
| `GET /retention/cases?view=due, coming_up or held` | `hr:config` | The review queue |
| `GET /retention/cases/:caseId/preview` | `hr:config` | A dry run (audited) |
| `POST /retention/cases/:caseId/hold`, `/release` | `hr:config` | Legal hold on or off |
| `POST /retention/cases/:caseId/erase-requests` | `hr:config` | Request an erase of a former employee (two-person) |
| `POST /retention/cases/:caseId/erase-now` | `hr:config` + `hr:approve` | Erase a candidate (confirm with `ERASE`) |
| `GET /retention/needs-exit-date` | `hr:config` | Former employees with no exit date: `{ items, total }` (first 500 by name; each item has `userId`, `name`, `employeeCode`, `status`, `joinDate`) |
| `POST /retention/people/:userId/exit-date` | `hr:manage` | Set the last working day `{ lastWorkingDate: "YYYY-MM-DD" }`: not in the future, not before the join date |
| `GET /exports/me` | signed in | Download my data (JSON and PDF; rate limited across replicas) |
| `GET /exports/people/:userId` | `hr:view` + `hr:manage` | HR's fuller edition, made on the person's request |
| `GET /exports/candidates/:preJoinerId?format=json or pdf` | `hr:view` + `hr:manage` | A candidate's data for HR to hand over by hand (nothing is sent to them). Shares the person export's limit of 5 an hour. A candidate who has joined is `409 HR_EXPORT_USE_PERSON` |

Not-found: `HR_RETENTION_CASE_NOT_FOUND`.

### Payroll hand-off

No salary is calculated here (see [Salary and tax](#salary-and-tax)). The files carry attendance and leave days, and the stored fields HR chooses.

| Route | Permission | Purpose |
|---|---|---|
| `GET /payroll/months`, `GET /payroll/:month` | `hr:payroll` or `hr:approve` | Month list and page (`YYYY-MM`) |
| `POST /payroll/:month/lock-request`, `/lock-request/resend`; `DELETE /payroll/:month/lock-request` | `hr:payroll` | Request, resend or cancel the two-person lock |
| `POST /payroll/:month/lock-approval`, `/lock-sent-back` | `hr:approve` | Approve or send back; never the requester |
| `POST /payroll/:month/reopen-requests` | `hr:payroll` | Request a re-open (decided in Approvals) |
| `GET /payroll/:month/changes` | `hr:payroll` | What changed since the lock |
| `GET /payroll/:month/export.csv` | `hr:payroll` | Provider export (`profile`, `corrections`, `version`; `bank=1` also needs the setting and `hr:sensitive:view`; `benefits=1` needs the benefits module and `hr:benefits`, adds currency, deductions, company share and allowances in four columns, and is refused with `corrections=1`) |
| `GET /payroll/:month/fnf.csv`, `/register.csv` | `hr:payroll` | F&F inputs; attendance register |
| `GET /profile/me/payroll` | signed in | Your own payroll days |

Errors: `HR_PAYROLL_MONTH_NOT_FOUND`, `HR_PAYROLL_VERSION_NOT_FOUND`, `HR_PAYROLL_FORBIDDEN`, `HR_PAYROLL_BANK_FORBIDDEN`, `HR_PAYROLL_EXPORT_LIMIT` (429).

### Salary and tax

Under `/api/hr/salary`, module `salary` (Team and Enterprise, never Starter; off by default in the plan, on the platform and in the
workspace). Its pages are People > Salary runs, Salary set-up, and My space > My salary for one's own results. The contract is
`packages/shared/src/hrms-salary.ts`. The program moves no money, files nothing and gives no tax advice.

**Amounts** are rupee text (`"48250.00"`), never numbers. **Months** are `YYYY-MM`.

**Who.** Six rights, `prepare`, `approve`, `setup`, `view`, `proofs` and `files`, given by naming people (`PUT /setup/access`) or with the permission keys
`hr:salary:prepare`, `hr:salary:approve`, `hr:salary:setup`, `hr:salary:view`, `hr:salary:proofs`, `hr:salary:files`. No role holds one from the start, not even the super admin,
and `hr:pay` doesn't include them. Everybody else gets `404 HR_SALARY_NOT_FOUND`, so nobody learns what exists.

**Not checked.** Until the platform owner has recorded a professional's overall approval for the calculation as it is now, `trial` is true
and `notChecked` is "Not checked by a payroll professional." on every run, result and list. Show it. A trial can be worked out and
compared; sending and approving it are refused. An approved or paid run keeps what it was when it was approved: when the approval ends later,
`notChecked` stays null and `approvalEnded` says so in a neutral sentence. The same for one's own results and the file with one's own data.

**Legal rules.** The rules belong to the installation. While one that everybody needs is not approved for a month, `legal` of the set-up and
of an open run names them and says who can approve them, and starting or working out answers `409` with the same text. `legalStates` names
the states whose rules are missing: only their people are refused.

**Shares.** A contribution line has `share`: `OWN` (from the person's pay) or `EMPLOYER` (paid by the company on top), and its label says it.

| Route | Who | Purpose |
|---|---|---|
| `GET /access` | signed in | `{ prepare, approve, setup, view, proofs, files, own, tax, notChecked }` for the menu and the notice; all false while the module is off. `notChecked` is the notice, or null once it is approved; whoever has nothing to do with salary always gets the notice |
| `GET /me`, `GET /me/:month` | employees, while `peopleSeeOwn` is on | Your own approved months (`{ notChecked, months }`) and one result. One that is a final settlement has `settlement` with its `lastDay` and two `payments` (`part`, `amount`, `dueOn`, `paidOn`); it is null for a usual month. A step that quotes what somebody typed about you in the set-up says to ask HR instead. Nothing before the approval, never anybody else's: the person is the one signed in. `404` while the setting is off, `409 NOT_AN_EMPLOYEE` for an External account. Each opening is recorded (`hr.salary_own_results_viewed`, `hr.salary_own_result_viewed`) |
| `GET /people?q=&page=` | prepare, approve, setup, view, proofs | To choose somebody without `hr:view`: `{ items: [{ id, name, employeeCode, jobTitle }], total, page }`, 20 a page, `q` at least 2 letters of the name or employee ID. Employees, also those who have left; never yourself or an erased person |
| `GET /pay-lines?month=` | setup, prepare | `{ month, items: [{ name, wageClass, waits }] }`: every name pay is recorded under, with its approved class (null: none) and whether one waits |
| `GET /setup/access`, `PUT /setup/access` | super admin | Who is named, `peopleSeeOwn` ("People can see their own results", off at first), and `keepYears` (least years results are kept; null: nothing is deleted). Nobody names themselves. An External account can be named, for example an outside payroll accountant; `people` marks it with `external`. The other super admins and everybody whose rights changed are told; the other super admins are also told when `peopleSeeOwn` is switched |
| `GET /setup/access/people?q=&page=` | super admin | Whom a right can be given to: active people but yourself, `{ id, name, employeeCode, jobTitle, external }`, 20 a page, `q` at least 2 letters |
| `GET /setup?month=&userId=` | setup | The dated entries, `missing` (what stops a run, in the order to do it), `legal`, `legalStates`, `setupHint` (while fewer than three people set up), `suggested` values, people without an entry. Without a month it is the one that is paid next. Whoever entered something about a person that was refused finds it with the reason, until something newer is entered. Each opening is recorded |
| `GET /setup/people?all=&page=` | setup | What is stated about everybody: `{ items, total, page }`, 50 a page, by name; `?all=1` with rejected, withdrawn and replaced ones. Your own has no values, note or names of who entered and decided it. Recorded |
| `GET /setup/sites?month=` | setup | `{ month, items: [{ id, name, state }] }`, the work sites with their approved state. Nothing else of a site |
| `POST /setup/entries` | setup | `{ entries: [1 to 500] }`, all or nothing. Kinds `POLICY`, `PART`, `SITE`, `REGISTRATION`, `PERSON`, `ACCOUNTS` (the accounts of the journal). A part with the class `IN_KIND` is refused. Answers `{ added }` |
| `POST /setup/entries/decide` | setup, another person | `{ ids, decision: APPROVE or REJECT, note }`, all or nothing. Answers `{ decided }` |
| `POST /setup/entries/:id/withdraw` | who entered it, nobody else | Answers `{ ok: true }` |
| `GET /rules` | prepare, approve, setup, view | The legal rules, their source and standing, and the months that used them |
| `GET /loans`, `/recoveries`, `/one-offs` | prepare, approve, view | `{ items, total, page }`, 50 a page, the newest first; `?page=`, `?userId=`, and `?all=1` with finished ones. A payment made once has its `wageClass`, and `bonusYearId` if it pays an approved statutory bonus (else null); one closed by hand has its `closedReason`, apart from the agreement. Never your own |
| `POST` on the same; `PUT /:id`; `POST /:id/close` | prepare | Enter, change (`{ version, item }`; of a loan in use the instalment only; what an approved run carried forward can't get a later month or a lower amount), close (`{ version, reason }`). Never your own |
| `GET /runs`, `GET /runs/:id` | prepare, approve, view | The runs; one run with totals, counts, `refused`, `leftOut`, `unusual`, `closed`, `undecided`, `blockers`, `approveBarred`, `stopped`, `legal` and `can`. Somebody left out or put back since the last calculation is in `leftOut` with `waits` (`OUT`, `BACK`) and counted already |
| `GET /runs/:id/people?q=&state=&page=` | same | `{ items, total, page }`, 50 a page. Your own line has `own: true` and no amounts |
| `GET /runs/:id/people/:userId` | same, never your own | One result with every step, rule and source; a line of pay carries its `wageClass`. Each opening is recorded (`hr.salary_result_viewed`) |
| `POST /runs` | prepare | `{ month }`. One run for a month; asked again it answers the same run |
| `POST /runs/:id/calculate` | prepare | `{ seen }`. Works in the background: ask `GET /runs/:id` until `state` is not `CALCULATING` (`done` of `total`) |
| `POST /runs/:id/people/:userId/note` | prepare | `{ seen, code, note, provider? }`: `LEAVE_OUT`, the reason for an unusual change, `COMPARE_<field>` with the provider's amount in `provider`, or `COMPARE_NOT_IN_FILE`. An empty note removes it |
| `POST /runs/:id/leave-out` | prepare | `{ seen, userIds: [1 to 500], note }`: several people with one reason, all or nobody. Never yourself |
| `POST /runs/:id/compare` | prepare, approve, view | `{ rows: [{ person, values }] }`, `person` an email or employee ID. Nothing of the file is stored. `counts.unexplained` are the differences, and the people who are not in the file, without an explanation: one holds for one result and one amount of the provider only (`explained`). `counts.notCompared` are the rows not compared: `unknownRows`, `settled` (paid by a final settlement) and `ownRow` |
| `POST /runs/:id/send` | prepare | `{ seen, fingerprint }` |
| `POST /runs/:id/approve` | approve | `{ seen, fingerprint }`, of the figures on the screen. Never anybody who had a hand in the run, was left out of an earlier one of the month that was thrown away, or has something special about their own pay in it (`approveBarred` says why) |
| `POST /runs/:id/send-back` | prepare, approve | `{ seen, reason }` |
| `POST /runs/:id/mark-paid` | prepare, approve | `{ seen, paidOn, reference }`. Its expense batches are paid with it |
| `POST /runs/:id/discard` | prepare | `{ seen }`, before the approval |
| `GET /corrections?page=` | prepare, approve, view | `{ items, total, page, toCheck }`, 50 a page; `toCheck` (first page only) are approved months whose records changed since |
| `POST /corrections/check` | prepare | `{ month }`. Works the approved month out again and proposes the difference |
| `POST /corrections/:id/decide` | prepare | `{ version, decision: ACCEPT or REJECT, note }`. An accepted one goes into the next run. Never your own |
| `POST /corrections/:id/reopen` | prepare | `{ version }`. A rejected difference is not proposed again by itself. This opens it, if working the month out again still gives the same one |
| `POST /corrections/:id/returned` | prepare | `{ version, lines: [{ code, amount }], note }`. An authority has given back what was too high. On the last paid correction of a person and month (`canRecordReturn`), up to `stillTooHigh`. Never your own. The person's own part goes to them with the next approved run |

| `GET /settlements` | prepare, approve, view | Final settlements, without amounts: `{ items, waiting }`, each item with its `exitId`; `waiting` (for prepare) are accepted exits whose last working day has come. Never your own |
| `GET /settlements/:id` | same, never your own | One settlement: `run` (as `GET /runs/:id`), `decisions`, `suggested`, two `payments`, `can`. Each opening is recorded |
| `POST /settlements` | prepare, never your own | `{ exitId }`. One for an exit; the same person asked again gets the same new one |
| `PUT /settlements/:id/decisions` | prepare | `{ seen, decisions }`: service, gratuity held back, notice, unused leave in half days and the amounts for the tax-free part, each with a written `note`. All at once, and only while it isn't sent |
| `POST /settlements/:id/paid` | prepare, approve | `{ seen, part: WAGES or GRATUITY, paidOn, reference }`. It is `PAID` when every part with an amount is paid |
| `GET /bonus`, `GET /bonus/:id` | prepare, approve, view | The statutory bonus of each accounting year; one with `decisions`, `decidedBy`, `named` (the names of the people in the decisions), `counts`, `days`, `everybody`, `thirdNeeded`, `totals`, `blockers`, `approveBarred`, `approvalEnded`, `stopped` and `can`. Opening one is recorded |
| `GET /bonus/:id/people?q=&state=&page=` | same | `{ items, total, page }`, 50 a page: the twelve months, the days worked, the steps and the amounts of each. Your own line has `own: true` and nothing else. Recorded |
| `POST /bonus` | prepare | `{ firstMonth }`, the first month of the accounting year. Two years can't overlap |
| `PUT /bonus/:id/decisions` | prepare | `{ seen, decisions }`: the percent (null: the least by the rule), minimum wages by state, whether a bonus paid during the year is taken off, people treated differently (left out, another minimum wage, or `days: { worked, recorded, withoutRecord, workedOnDayOff? }`), one decision for everybody (`everybody: { countUntracked: true, mark, note }`), and the month of the salary run that pays it, each with a note. A percent outside the approved rule is `422 HR_SALARY_INVALID` at once. Never about yourself, and days only where attendance leaves them open and as many as there can be |
| `POST /bonus/:id/calculate`, `/send`, `/discard` | prepare | `{ seen }` |
| `POST /bonus/:id/approve` | approve | `{ seen }`. Never anybody who had a hand in it, gets the bonus, or is named in the decisions of an earlier one that was thrown away |
| `POST /bonus/:id/send-back` | prepare, approve | `{ seen, reason }` |

A run goes `NEW`, `CALCULATING`, `READY`, `SENT`, `APPROVED`, `PAID`, or `DISCARDED`. Send the `seen` of the last answer with every
change; use `can` for the buttons and `blockers` for the reasons. An approved run never changes: a difference found later is a correction in
a later month. The approver must not have started, worked out, sent or noted the run, nor entered a loan, a payment or a correction in it,
nor given money up since the last approved run: closed a loan or recovery, put it off to a later month, made its amount, instalment or interest lower, or rejected an
overpayment or missed contributions (`closed` lists those, `how` says which). Nor can somebody approve a run with a payment made once, a loan,
a recovery, a correction (`undecided` ones too), an amount owed, another agreed pay or an unexplained change of their own.
At the approval the records are read again: when anything differs from what was sent, the run goes back to `READY` with `outOfDate`.

**When the pay is not enough.** Income tax takes at most what the other required deductions leave; `figures.taxNotTaken` is the rest, and later
months of the tax year catch up. Repaid expenses are never used for a deduction, so `owed` and `netPay` can both be above zero. What is
`owed` becomes a recovery in the next month.

**Corrections.** `earnings` is paid, or taken back within the limit for deductions. Missing contributions (`lines`) are made either way.
Contributions that were too high (`tooHigh`) are listed and must be put right with the authority. Until it has given them back nothing is paid back. They count as contributed, line by line, so a later correction upwards
uses them first (`usedUp`) and only takes and pays what is above them. When the authority has given something back, record it
(`/corrections/:id/returned`); from then on it is taken and paid again.
A rejected correction that is opened again is worked out anew against the last paid one, with every return recorded since.

**Returned contributions.** The part of a recorded return that was taken from the person's pay (provident fund, State Insurance, professional
tax, welfare fund) belongs to them. The next approved run pays it, once, as a line of its own: `figures.returned` and `figures.returnedTotal` of
the result, `totals.returned` of the run. It is treated like a repaid expense: not in `gross`, not wages, not taxed, no base for a contribution,
professional tax or the 50% test, and never used for a deduction, not even when something is `owed`. People who have left get it too. A run that
is thrown away leaves it open for the next. Whoever recorded the return can't approve the run that pays it, nor a later run with a correction that builds on it.
The company's part is not paid to anybody here. Whether a returned contribution is taxable for the person is a question for the payroll professional; the program does not tax it.

**People who have left.** A correction, an expense, or the rest of a loan or a payment made once still gets a result of its own in the next run.
What can't be settled stands in `blockers` with the person's name until it is settled, closed or explained by a note.

**The final settlement.** A run of `kind: "SETTLEMENT"` about one person. It begins from an accepted exit and goes through the same
`/runs/:id/calculate`, `/send`, `/approve`, `/send-back` and `/discard`; `GET /runs` lists months only. It holds the last month's pay, gratuity,
unused leave, notice paid or not served, what is left of loans and what is owed. Types: `packages/shared/src/hrms-salary-settlement.ts`.
- It needs approved rules `LEAVING_PAY_DAYS`, `GRATUITY` and `EXIT_EXEMPTIONS` for the last day (`409 HR_SALARY_STATE` says which is missing), the
  policy `LEAVE_ENCASHMENT` with a `basis` when leave is paid, a part called "Notice pay" when notice is paid, and an account that is closed.
- The attendance is the locked month, or that of today while the month isn't locked and nothing about the person waits.
- `payments` has two amounts with two last days: `WAGES` (everything but gratuity) and `GRATUITY`. A day of payment that would move the tax
  into another year than the one it was worked out for is refused. Gratuity due in another tax year gets the flag `OTHER_TAX_YEAR`: the figures are not
  changed, and a note with what a professional said is needed before it is sent.
- It never takes the expense batches of the month. While a settlement of a month isn't approved, the run of that month can't be sent;
  afterwards the person is in the month's `settled` and is not paid there. Corrections look at months only.
- Nobody is paid twice for the same time. One settlement of a person at a time can be unfinished. A settlement is `409 HR_SALARY_STATE` when it begins, and
  has a `stopped` when it is worked out, sent or approved, while the end of an earlier settlement of theirs (approved here, or recorded by hand on another exit) is
  not before their joining day, or lies in the same month as this last working day, and when the page of its own exit has a day of payment entered by hand.
  Somebody taken on again needs the day they came back as their joining day. `earlier` lists the approved ones of before with the leave they paid; then
  `suggested.leaveDays` is null. `earlier[].taxFreeUsed` is `{ gratuity, leave }`, the amounts free of tax up to and with that settlement. Decisions that say
  less was used before are refused as `TAX_FREE_USED`.
- An exit nobody settled before a new joining day was entered can't be settled any more; the refusal says to work it out by hand, pay it and enter the day on
  the page of the exit.
- Settled and then active again in that month (also when the account keeps its old last working day), or with another last working day: the run of the month has them in `refused` as `SETTLED_IN_MONTH` until the account
  is put right or they are left out with a reason.
- A month that would pay somebody whose accepted exit has no settlement yet has the flag `NOT_SETTLED` without a reason: once it is approved there can be no
  settlement, so it goes on only with a note, or after the settlement was begun or they were left out. `unusual[].exitId` is the exit to begin it for. An account
  that was closed without an accepted exit has the flag too, with `exitId: null` and a `detail` that says so.
- Somebody paid again after a final settlement with the joining day of before has `PAID_AFTER_SETTLEMENT` without a reason; `detail` names the settlement's last day
  and the days no run or settlement has paid. It is asked until an approved run has paid them.
- A settlement that pays unused leave although an earlier one did too has `LEAVE_PAID_BEFORE` without a reason; `detail` has the days of each.
- A month that pays days of work to somebody whose settlement is recorded as paid on the page of the exit has the flag `SETTLED_BY_HAND` without a reason, with the
  day in `unusual[].detail`. It goes on only with a note, or without them. Recorded after the figures were worked out, it makes the run out of date.
- Taken on again in the same tax year: the tax of the later months and of a second settlement counts what was approved here before (taxable pay, professional tax,
  tax taken), once. Figures of the set-up (`opening`) that reach up to the last of those months take their place. Refused, with what to enter: `EARLIER_MONTHS_DIFFER`
  (the set-up says less than what was approved here, also in the present employment, or something else), `EARLIER_BY_HAND` (a settlement paid by hand in this tax
  year needs its figures in `opening`), `EARLIER_TWICE` (the person declared an earlier employer for days they were employed here) and `OTHER_JOINING_DAY` (the
  locked month has another joining day than the account).
- What belongs to which employment is asked by the day. Taken on again in the month of the last day: no run pays the rest of that month, and the next one is
  refused as `EARLIER_BY_HAND` until `opening` reaches it, with the pay that was worked out by hand.
- Taken on again after an accepted exit of this tax year that is neither settled here nor recorded as paid: `EARLIER_NOT_SETTLED` without a reason, with the last
  day in `detail` and the exit in `exitId`. It goes on with a note, or when `opening` reaches the month of that exit. Asked until a run of the new employment is approved.
- `attendance` of an approved settlement, and of each line in a month's `settled`, says when the locked month counts days differently: `{ text, days: [{ day,
  settled, locked }] }`, both `NONE`, `HALF` or `FULL`, how much of the day is paid. It is for people to act on: it blocks nothing and corrects nothing.
- The approval writes the due day in the exit and paying the wages its day of payment; nobody enters it there by hand any more.
- The person never prepares or opens it as staff (404), and finds the payslip under `/me/payslips` while they can sign in.

**The statutory bonus.** Types: `packages/shared/src/hrms-salary-bonus.ts`. It goes `NEW`, `READY`, `SENT`, `APPROVED`, or `DISCARDED`, and is worked out from
twelve approved months (with the final settlements in them), the corrections paid since, the days at work and on paid leave in the locked attendance months and the approved
rule `BONUS`. A year with a month that has no approved run here is `409 HR_SALARY_STATE`. Somebody with an open correction, or with wages above the
amount the bonus is worked out on and no minimum wage entered, is `REFUSED` and blocks the sending. At the approval everything is worked out
again: when something differs it goes back to `NEW` with `stopped`. Somebody is `DAYS_UNKNOWN` when the recorded days are fewer than the rule asks for and others could
make up for it: paid days without a record (days without a punch while "absent is unpaid" is off, or while attendance was switched off), recorded work on weekly offs and
holidays, or a month they were paid for that no locked attendance has them in. `days` of the view names them with `recorded`, `withoutRecord`, `workedOnDayOff`, `missingMonths`
and `decided` (never the reader), and the year can't be sent or approved until the days are decided. The decision keeps `recorded`, `withoutRecord` and `workedOnDayOff` as
attendance said them: when one of them changes, the days are asked for again (a stored decision from before without `withoutRecord` is held against `recorded` only).
Days where attendance settles them, or more than can have been worked, are `422 HR_SALARY_INVALID`. When attendance settles them later, it counts and the decision is `notUsed`.

`everybody: { countUntracked: true, mark, note }` in the decisions counts paid days from when attendance was switched off as worked, for everybody whom those days settle
(`counted` in `days`). Paid absent days while attendance was on are not in it, and a decision about one person wins. `everybody` of the view has the `mark` to send, how many
people it would settle (`waiting`), how many it covers (`covers`) and whether the reader is one of them (`you`). When the attendance or pay behind the mark changes, it is asked
for again. It names nobody, so somebody it covers may make it; like anybody with a hand in the year they can't approve it. `thirdNeeded` says that nobody who
prepares salary now can decide the days that are still open, because each of them waits as well or is named in the decisions. Whoever earns above the limit in
every month is `NONE` whatever their days are. `reason` of a line says why nothing is due. The approval writes a payment made once called "Statutory bonus" for each
person; that pay part must be approved in the set-up of the month of payment with the class `BONUS_BY_LAW`. Its amount can't be changed. The bonus counts in the test
of excluded pay like any other: for somebody who has left, more than half is excluded, so the run refuses them until a professional has decided.
Closing that payment, or moving it to a later month, is in the next run's `closedBonuses` with who did it and the reason, and whoever did it can't approve that run.

**Decided about yourself.** Whoever the decisions of a bonus name can't change them, throw the bonus away or begin one for the same time again
(`403 HR_SALARY_OWN`; `decideBarred` says why). Of a bonus that was thrown away the decisions stay, and `earlier` of the next one shows them with who threw it
away; somebody named there can't approve it. It is the same for a month: whoever is left out can't throw the run away or begin it again, and `earlier` of the next
run of that month lists who was left out before and why. A decision that is changed or taken back stays in `earlier` as well, with `replacedBy` and `replacedAt`
(null: the whole bonus or run was thrown away). A bonus keeps a hundred of them; then it can only be thrown away and begun again. What is about the reader is never in `earlier`.

**On record.** Opening a list with pay in it (the people of a run, loans, recoveries, payments made once, corrections, the set-up, everybody's entries) is recorded as
`hr.salary_list_viewed`, with the person when `GET /setup` is asked for one. A `HEAD` on these and on a result is refused.

**Income tax through the year.** Everybody is in the new regime until they choose the old one themselves. `figures.taxBasis` says which regime
and what a result was worked out with. The tax of a month is the tax of the year less what was taken, over the months left, by the method of
the approved entry. A change counts from the next run; approved months stay. Any change of a declaration makes a run that is not approved
yet out of date. Types are in `packages/shared/src/hrms-salary-tax.ts`; a tax year is named by its first month (`2027-04`).

Declarations are closed until the set-up policy `TAX_DECLARATIONS` is approved: `lastChangeDay` (month and day) and `provenFrom` (from this
month only accepted claims count). Only the claims that the approved entry of the chosen regime names can be declared.

| Route | Who | Purpose |
|---|---|---|
| `GET /me/tax?year=` | employees | Your own regime, claims, earlier employers and proofs, and what is offered. Stays open while `peopleSeeOwn` is off, but then `figures` is null and `figuresHidden` says why |
| `GET /me/tax/compare?year=` | employees, while `peopleSeeOwn` is on | The year's tax in both regimes with the working, from pay that has started today. Recommends nothing, stores nothing; at most 20 a minute (`429 HR_SUPPORT_RATE_LIMITED`) |
| `PUT /me/tax/choice` `{ year, seen, regime }` | employees | Choose the regime |
| `PUT /me/tax/declaration` `{ year, seen, claims, previous }` | employees | The whole statement; a line left out is withdrawn |
| `POST /me/tax/proofs` (multipart `data` `{ year, seen, itemId }`, `file`) | employees | A proof for a line, up to 10 MB, scanned and encrypted |
| `GET /me/tax/proofs/:proofId`, `POST /me/tax/proofs/:proofId/remove` `{ seen }` | employees | Your own proof |
| `GET /declarations?year=&all=&q=&page=`, `GET /declarations/:id` | proofs | What waits to be checked, with `years` to choose from and `countsUnchecked` in each row, and one person's declaration with `notChecked`. No pay in either. Every answer with a declaration is recorded |
| `GET /declarations/:id/proofs/:proofId` | proofs | Open a proof. Recorded |
| `POST /declarations/:id/decide` `{ seen, itemId, decision, ... }` | proofs | `ACCEPT`, `PART` `{ amount, reason }`, `REFUSE` `{ reason }`, or `CONFIRM` `{ amount, confirmedBy, reason }` for a claim with `confirmedOnly`. Never your own |
| `POST /declarations/open` `{ userId, year, until }` | proofs | Let one person change theirs after the last day |

A line that was decided is never changed: sent with other figures it is withdrawn as it stands, with its decision and proofs, and a new line
with another `id` takes its place. A claim lowered to the accepted amount or below keeps the decision (not one with `confirmedOnly`). An
earlier employer that was decided counts until HR decides about the wish to take it out or change it: it is in `previousLeaving` with
`replacedBy`, its replacement counts nothing, and the row has `changeWaits`. HR decides about the replacement if there is one, otherwise
about the leaving line: `ACCEPT` lets it go, `REFUSE` keeps it with the reason in `changeRefused`. Sent again unchanged, it stays. Once something was refused or accepted in part in a tax year, no undecided line of that kind (the claim's
code; all earlier employers together) counts in that year. Tax and professional tax of an earlier employer above the salary there are refused;
above the highest rate of the approved entry they wait. `waits` of a line says why it doesn't count before it is accepted. What counts
without having been checked has the flag `CLAIMS_UNCHECKED`, and the person it is about can't approve that run.

A salary is paid in the next month, or in its own when the policy `PAY_DAY` has `paidIn: "SAME_MONTH"`. The salary of March is then paid in
April, in the next tax year. A run of February or March is `409 HR_SALARY_STATE` until an approved legal rule `TAX_YEAR_OF_PAY` says whether
its tax follows the month of the salary or the day of payment; the set-up warns from April on. `POST /runs/:id/paid` with a day that would
move the tax into another year than the run was worked out for is `409 HR_SALARY_STATE`.

House rent and every claim whose entry says `confirmedOnly` count only with the amount a payroll professional confirmed. Whoever accepted
something that counts in a run can't approve that run. Send the `seen` of the last answer; an old one is `409 HR_SALARY_CHANGED`.

**Payslips and files.** Both come from an approved or paid run only, and only from figures that still have the marks they were approved with.
Types are in `packages/shared/src/hrms-salary-outputs.ts`. No file is stored: only its kind, run, hash, who and when. Nothing is sent to a bank or
an authority.

| Route | Who | Purpose |
|---|---|---|
| `GET /me/payslips`, `GET /me/payslips/:month` | employees, while `peopleSeeOwn` is on | Your own payslips: the list, and one as a PDF. A month in which the person was not employed any more and nothing was paid has none. Each opening is recorded |
| `GET /runs/:id/people/:userId/payslip` | view, never your own | One person's payslip as a PDF, also of somebody who has left and can't sign in any more. Recorded with the person |
| `GET /pf-charge?month=` | prepare, approve, view, files | The least provident fund charge of the whole company for an approved month: `members`, `charges` of all of them for that month (with final settlements, without corrections of earlier months) and `shortfall`, what is missing to the least amount of the approved rule. It is in no result, no file and no journal. `shortfall` is null when nobody was a member |
| `GET /year-data?year=&q=&state=&page=` | prepare, approve, view | The figures for the certificates of a tax year (`2026-04` is April 2026 to March 2027; without it the present one), from approved results only. Per person: `salary`, `taxTaken`, `earlierSalary`, `earlierTaxTaken`, `taxDue`, `difference` (taken less due), `state` (`EVEN`, `LESS_TAKEN`, `MORE_TAKEN`, `NOT_KNOWN`), `open`, what makes the year not final (also corrections that are not decided or not paid yet), and `rulesChanged`: a month was worked out with another tax rule than the one approved now. `counts` are of everybody but the reader, whose own line shows no figures. `text` says that the official certificate comes from the tax department |
| `GET /year-data/:userId?year=` | prepare, approve, view | One person's year with `months`, `before` (opening figures, or months whose amounts were destroyed), the `steps` to the tax and `problem`. The tax due is worked out again on what was really paid, with the rules approved now. On record; their own: 404 |
| `GET /files` | files | The approved months and final settlements (`person` holds the name, null for a month): `{ items: [{ runId, month, state, paidOn, person }] }`, for whoever may make files but not open the runs |
| `GET /runs/:id/files` | files | What can be made: each kind with its sum, the approved formats, and why there is none; for `BANK` also `noAccount`, who is to be paid without a bank account on record and their `total`; and the newest 100 files that were made |
| `POST /runs/:id/files/:kind` `{ format, numbers, reason, accounts?, afterPayment?, part? }` | files | `PF`, `ESI`, `PROFESSIONAL_TAX`, `INCOME_TAX`, `BANK` or `JOURNAL`. `format: null` is the list for checking, which is no official layout and says so. The sums must be those of the run, or there is no file. Recorded |

`numbers: true` puts whole bank and identity numbers in. It needs `hr:sensitive:view`, the workspace's setting for bank details in payroll files and
a `reason`, and the other super admins are told; otherwise `403 HR_SALARY_NUMBERS`. A file format is a legal-rule entry of kind `FILE_FORMAT` in the
platform console: copied from the official description, approved by a second person with a professional's name. The program comes with none.
A format with `ascii: true` refuses any other character and names the row.
A provident fund format can have the wages each contribution was worked out on: `PF_WAGES_OWN`, `PF_WAGES_EMPLOYER`, `PF_WAGES_PENSION`, `PF_WAGES_INSURANCE`, to the paisa. Months
approved before these were stored have none and are not worked out again: such a format is `409 HR_SALARY_STATE` for them, and the list for checking leaves the columns empty.

The bank list pays the account a person has now. When that isn't the account and IFSC the approver saw, or it can't be told, the answer is
`409 HR_SALARY_ACCOUNTS_CHANGED` with `details: { seen, people }`. Check each account with the person, then send `accounts: { seen, reason }`.
Nobody confirms their own (`403 HR_SALARY_OWN`). Each person gets an audit line without the number. A bank list of a month that is recorded as
paid is `409 HR_SALARY_PAID_ALREADY` unless `afterPayment: true` is sent; `GET /runs/:id/files` holds the text as `paidWarning`. Professional tax
of an earlier month that was corrected between two states, or whose state isn't recorded, makes no professional tax file: a person puts it right.

The files of a settlement are its own, apart from those of the month. Its bank list needs `part` (`WAGES` or `GRATUITY`), and `payments` of
`GET /runs/:id/files` holds the amount, the last day and the `paidWarning` of each. In the journal it adds the groups `GRATUITY`,
`LEAVE_ENCASHMENT`, `NOTICE_PAY` and `NOTICE_SHORT`; each needs its account in the set-up.

**Scanning a receipt.** `POST /api/hr/expenses/read-file` (multipart: `data` = `{ "categoryId": string }`, then `file`) reads a receipt before there is a claim, and stores nothing. Same guards,
rate limit and answer as `POST /api/hr/expenses/:id/read-file`, for someone who may start a claim. The category is required (422 `HR_EXPENSE_INVALID`); an unknown one, or one that can show
health details, is refused (409 `HR_AI_NOT_FOR_THIS`).

**Expenses.** `POST /api/hr/expenses/batches` takes an optional `salaryMonth`. Such a batch is paid by the salary run of that month and
can't be marked as paid by hand and has no file for the bank; any other batch is paid as before. A claim is in one batch, so it is paid once.

Errors: `HR_SALARY_NOT_FOUND` (404), `HR_SALARY_INVALID` (422), `HR_SALARY_CHANGED` (409: load it again), `HR_SALARY_STATE` (409: not possible
now, the message says why), `HR_SALARY_OWN` (403: your own pay or your own work), `HR_SALARY_BUSY` (409: being worked out now), `HR_SALARY_NUMBERS` (403 or 422: whole numbers), `HR_SALARY_NUMBERS_UNREADABLE` (503), `HR_SALARY_ACCOUNTS_CHANGED` and `HR_SALARY_PAID_ALREADY` (409, bank list), `HRMS_MODULE_OFF` (403), `HR_REQUEST_BUSY` (409).
No message, log or audit line holds an amount.

### Data access log

| Route | Permission | Purpose |
|---|---|---|
| `GET /access-report` | `hr:config` and `hr:view` | Who revealed, opened or exported whose data, when, from which IP; filters `from`, `to`, `actorId`, `subjectUserId`, `category`, `own`, `cursor`. No module gate |
| `GET /access-report/export.csv` | same | The same query as CSV (formula-safe); no values are ever in a row |

### Many résumés at once

All under `/hr/hiring/resume-batches`, for a person who may add a candidate to the job. An upload is seen by its owner only
(`404 HR_RESUME_BATCH_NOT_FOUND` for anyone else, or once it is finished or expired). Nobody is a candidate before `/save`.

| Route | Purpose |
|---|---|
| `GET /` | Your unfinished uploads |
| `POST /` `{ jobId, personInformed: true }` | Start one; at most 5 open per person (`409 HR_RESUME_BATCH_LIMIT`) |
| `GET /:id` | Its files with state, details found, how they were read, repeats and earlier applications; `working` while files are read |
| `POST /:id/files` (multipart `resume`) | Send one PDF or DOCX, up to 5 MB. A file that is refused is listed with its reason |
| `POST /:id/zip` (multipart `zip`) | Send one zip, up to 50 MB. `422 HR_RESUME_ZIP_INVALID` refuses an unsafe one whole; `408 HR_RESUME_ZIP_SLOW` when it takes over 90 seconds to arrive |
| `PUT /:id/items/:itemId`, `POST /:id/items/:itemId/remove` | Correct a row, or take it out |
| `POST /:id/save` `{ itemIds, sourceId }` | Add the chosen people. Answers `added`, `skipped` (had applied already) and `failed` rows |
| `POST /:id/discard` | Remove the upload and its files (`204`) |

An upload holds 50 files (`409 HR_RESUME_BATCH_FULL`) and is deleted with its files after 7 days. A zip may list 500 entries and unpack
to 5 MB a file, 150 MB in all and 100 times its size; encrypted, split and ZIP64 archives, unsafe paths and links are refused, and a zip
inside a zip is never opened. Two files at a time per person, one zip at a time per workspace and three per server: `429` and `503` carry `Retry-After`.

### Announcements, surveys and training

Three modules, each with its own plan entitlement and workspace switch; with the module off every route here is `403 HRMS_MODULE_OFF`,
reads included. For the people of the workspace only (an outside or system account gets `404 HR_NOT_FOUND`). "HR" is `hr:view` with
`hr:manage`. `GET /settings` needs `hr:config`, `PUT /settings` a settings admin. Rows that change carry a `version`; an old one is `409`.

| Route under `/announcements` | Who | Purpose |
|---|---|---|
| `GET /mine`, `POST /mine/:id/read`, `POST /mine/:id/confirm` `{ round }` | signed in | The news meant for you now, by your department, site or role of today |
| `GET /` (`page`), `GET /options`, `GET /:id`, `GET /:id/people` (`show`, `page`) | HR | What was written, and who has read and confirmed it |
| `POST /`, `PUT /:id` `{ version, announcement, askAgain }`, `DELETE /:id` | HR | Write and change; only a draft can be deleted |
| `POST /:id/publish`, `/withdraw`, `/remind`; `POST /count` | HR | `count` says how many people an audience is today |
| `POST /wording` `{ body, tone }` | HR | Another wording from AI. Nothing is stored or sent |

| Route under `/surveys` | Who | Purpose |
|---|---|---|
| `GET /mine`, `POST /mine/:id/answers` `{ anonymous, answers }` | signed in | Open surveys. `anonymous` is the promise the person read; `409` when the survey is something else. Answering an anonymous survey writes no audit row, access log line or telemetry. `409` also when the survey was changed in that moment or is already settled |
| `GET /`, `GET /options`, `GET /:id`, `POST /`, `PUT /:id`, `DELETE /:id`, `POST /count` | HR | Up to 10 questions. Nothing can be changed or deleted once a survey is open. `counts.answered` is `null` below 5 while an anonymous survey is open |
| `POST /:id/publish`, `/extend` `{ version, closesAt }`, `/close`, `/remind` | HR | An open survey can only stay open longer or close; a closed one never opens again. `/remind` answers `{ reminded }`, `null` for an anonymous survey |
| `GET /:id/results` | HR | An anonymous survey answers `NOT_CLOSED` until it has closed. Under 5 answers a question is `null`; small groups are put together (`others`) |
| `POST /:id/themes` `{ questionId }` | HR | AI themes of one text question, from 5 answers up. Nothing is stored |

| Route under `/training` | Who | Purpose |
|---|---|---|
| `GET /mine`, `POST /mine/:id/finish`, `/session`, `/goal`, `/certificate` (multipart `data`, `file`) | signed in | Your own courses |
| `GET /team` | signed in | Status of the people who report to you, without files or notes |
| `GET /entries/:id` | the person, the reviewer, HR | Training in the period of a performance entry |
| `GET /certificates/:id` | the person, HR | The file, as a download. `HEAD` is refused |
| `GET /`, `GET /options`, `GET /courses/:id`, `POST /courses`, `PUT /courses/:id`, `POST /courses/:id/archive` | HR | Courses |
| `POST /courses/:id/sessions`, `PUT /sessions/:id`, `POST /sessions/:id/cancel` | HR | Dates with seats |
| `POST /courses/:id/assign`, `POST /rules/:id/end` | HR | To people (`ids`, `dueOn`), or one department or job title (`dueDays`), where newcomers get it within the hour |
| `GET /records` (`courseId`, `state`, `departmentId`, `q`, `page`), `GET /records/export` | HR | Who has what; the CSV holds at most 10,000 rows and is audited |
| `POST /records/:id/finish`, `/session`, `/check`, `/take-back` | HR | Never for your own record: `finish` and `check` refuse it |

How an anonymous answer is stored: while the survey is open, one row for each question of the survey (skipped ones too), each with a random id
and one sealed text of a fixed length that holds the question, the answer and the group; no other column says anything. When it has closed, the
answers are opened once, those of small groups removed, and the rest stored under new ids; the list of who answered is replaced by numbers.
What is left: somebody with an old database dump AND the HR key (`HR_DATA_KEYS`), or who runs the server, could still link answers to a
person. Keep dumps and the key apart. Settling runs hourly, also while the module is off.

Goal titles in training answers follow the rules of Performance: none while it is off, and a manager sees them only as the reviewer of that
entry. A person can't finish a course themselves when they ever worked on it, or when it has learning content, a draft included and also
with Learning off: then HR marks it done.

Errors: `HR_ANNOUNCEMENT_*`, `HR_SURVEY_*` and `HR_TRAINING_*`, each with `_NOT_FOUND` (404), `_CHANGED` (409), `_STATE` (409) and `_INVALID`;
`HR_SURVEY_TOO_FEW_PEOPLE` (an anonymous survey for fewer than 5), `HR_SURVEY_ANSWER_INVALID`.

### Benefits

Entitlement `hrmsBenefitsEnabled` (Enterprise) and workspace switch `benefitsEnabled`. Screens: `/app/benefits` and `/app/people/benefits`. With the module off every route here is `403 HRMS_MODULE_OFF`, reads included. For the people of the
workspace only. "Desk" is `hr:benefits` and nothing else: `hr:view`, `hr:manage` and being somebody's manager open none of it. Rows that
change carry a `version`; an old one is `409`. Money is a decimal text per month, days are `YYYY-MM-DD`,
and "today" is the day in the server's zone (`SERVER_TIMEZONE`), as everywhere in HR.

| Route under `/benefits` | Who | Purpose |
|---|---|---|
| `GET /mine` | signed in | What you have and had, your family, your open life event, and per occasion the plans you may choose with their first day and cost, `declineFrom` (the first day without cover for a no) and `later` (approved choices that start later; one of the same `slot` is cancelled when a choice for this occasion counts, so say it before sending). Every `/mine` write answers the same |
| `POST /mine/family`, `PUT /mine/family/:id` `{ version, member }`, `DELETE /mine/family/:id` `{ version }` | signed in | Name, relation and birth date. Somebody who is covered can't be removed and keeps their relation. A new name and a new birth date together, on an approved cover, wait for HR (`waiting`); the old ones count until then |
| `POST /mine/events` `{ kind, happenedOn }`, `POST /mine/events/:id/withdraw` | signed in | A life event. One is open at a time |
| `POST /mine/choices` | signed in | `{ choice: "ENROL", occasion, planId, level, costId, memberIds, nominees, replaces }` or `{ choice: "DECLINE", occasion, slot, replaces }`. `occasion` is `{ kind: "YEARLY", windowId }`, `{ kind: "NEW_JOINER" }` or `{ kind: "LIFE_EVENT", eventId }`. `costId` is the cost you were shown: `409 HR_BENEFIT_COST_CHANGED` when another one applies. `replaces` is `{ id, version }` of your waiting choice, or `null`. The same request again changes nothing. A no takes effect at the end of a month: this one, or for a yearly window the one before cover would start |
| `POST /mine/choices/:id/withdraw` `{ version }`, `PUT /mine/choices/:id/nominees` `{ version, nominees }` | signed in | Take back a waiting choice; change nominees at any time. Shares add up to exactly 100 |
| `GET /files/:id` | who may choose the plan or has it; the person of a card; the desk | A plan's document or an insurance card, as a download. `HEAD` is refused |
| `GET /plans`, `GET /plans/:id`, `POST /plans`, `PUT /plans/:id` `{ version, plan }`, `POST /plans/:id/archive` `{ version, archived }` | desk | Plans and who may choose them |
| `POST /plans/:id/costs`, `POST /plans/:id/costs/remove` `{ version, costId }` | desk | A cost starts on a day and is never edited; only one that has not started can be removed |
| `POST /plans/:id/files` (multipart `data`, `file`), `DELETE /files/:id` | desk | Up to 10 documents a plan |
| `GET /windows`, `POST /windows`, `PUT /windows/:id` `{ version, window }`, `POST /windows/:id/cancel` | desk | Yearly windows. Two never overlap; of an open one only the name and the last day can change |
| `GET /choices` (`status`, `planId`, `q`, `page`) | desk | Names, plans, levels and states, why a cover ends (`endReason`) and `windowCancelled`; `own` says that it is the reader's own choice. No family member, nominee or amount. `q` is a part of a name; nothing is cut off and `total` is exact |
| `GET /attention`, `POST /attention/:id/confirm` `{ lastWorkingDay }` (`:id` is the person) | desk | People whose cover HR has to look at: `NO_LAST_DAY`, `LEFT_EARLIER` (confirm ends their covers on that day and takes back a choice that waits; `covers` has that choice too, as `SUBMITTED`) and `FAMILY_CHANGE`. The first 200, and `total` |
| `GET /choices/:id` | desk | One choice with its people and amounts. `lockedMonths` are payroll months an approval doesn't correct: name them before and after approving. `today` is the server's day, the earliest last day `/end` takes; `own` says that it is the reader's own choice. Each opening is logged first |
| `POST /choices/:id/decide` `{ decision, version, reason? }`, `/end` `{ version, endsOn }`, `/undo-end` `{ version }`, `/member` `{ memberId, memberVersion, decision }`, `/card` `{ version, memberNumber }`, `/card-file` (multipart) | desk | Never for your own (`403 HR_BENEFIT_OWN`). The rules are checked again at approval; it is refused with `HR_BENEFIT_OVERTAKEN` when another cover of the kind has started since (one with the same first day counts once that day is over), or HR has set a last day on or after the first day of this choice. `/undo-end` takes back an end with reason `LEFT`; `/member` decides a new name with a new birth date |
| `GET /plans/:id/insurer`, `GET /plans/:id/insurer/preview?month=`, `POST /plans/:id/insurer` `{ month }`, `GET /insurer/:id/download` | desk | Who was added, changed and removed since the last closed month. A closed month never changes; a correction, a last day that moved included, is in the next one. Preview and download are logged. Nothing is sent to an insurer |
| `GET /settings`, `PUT /settings` | `hr:config`; a settings admin | Days to choose for new joiners and after life events, the currency of new costs, notices |

Names, relations, birth dates, nominees, life events, member numbers, file names and the lines of an insurer file are encrypted with the HR
key. In the clear are, for each choice, its plan, level, state and days, and whether it was made in a yearly window, as a new joiner or after
a life event. The life event itself, its kind and its day, is encrypted. No request has a free text about a person, so there is no place for
medical details.

Cover never counts after the last working day, and moves with it. Without one it never ends by itself, also when the account is closed: the
person is on `GET /attention` until HR ends the cover or enters the day. A day more than 7 days old waits there to be confirmed, and
until then a choice that waits is kept; its person is told when it is taken back. Known limit: when an old last working day is replaced directly
by a later one after somebody was hired again, the time between counts as covered. With the
module off nothing is written and nobody is told anything. A last day set by HR is never moved by a choice: a new cover of that kind starts the
day after it. An approval changes earlier days when it comes late, but no payroll month that is locked. Not done: eligibility uses today's
department, site, grade and employment type; changed nominees are not told to the insurer; the insurer file has no birth date of the employee.
The API states what the employee pays, what the company pays and what is paid out as three amounts, and nothing about tax.

Errors: `HR_BENEFIT_NOT_FOUND` (404), `HR_BENEFIT_CHANGED`, `HR_BENEFIT_STATE`, `HR_BENEFIT_CLOSED`, `HR_BENEFIT_WAITING`, `HR_BENEFIT_OVERTAKEN`,
`HR_BENEFIT_NOT_ELIGIBLE`, `HR_BENEFIT_NOT_OFFERED`, `HR_BENEFIT_NOT_EMPLOYEE`, `HR_BENEFIT_COST_CHANGED` and `HR_BENEFIT_MONTH_CLOSED` (409),
`HR_BENEFIT_INVALID` (400 or 422), `HR_BENEFIT_OWN` (403); on the payroll export `HR_PAYROLL_BENEFITS_FORBIDDEN` (403),
`HR_PAYROLL_BENEFIT_CURRENCIES` (409) and `HR_PAYROLL_BENEFITS_CORRECTIONS` (422).

### Pictures, videos, hashtags and mentions

The same in announcements (`body`), the introduction of a survey (`intro`) and lessons (`body` of a `TEXT` lesson; media beside every kind). The
contract is `packages/shared/src/hrms-media.ts`. `<area>` is `announcements`, `surveys` or `learning`; the module, its sub-module in Roles & access
and the rules of that area apply.

| Route under `/api/hr/<area>` | Who | Purpose |
|---|---|---|
| `POST /media` | HR | One file as the body, `Content-Type: application/octet-stream`. Answers `{ fileId, kind, mime, sizeBytes, width, height, url }`. Unsaved, it goes after a day |
| `GET /media/:fileId` | HR | A file of this area, or your own upload that is not saved yet |
| `GET /mine/media/:fileId` | signed in | Only while you can see an announcement, survey or lesson that has it. A lesson of a course in progress has to be opened first |
| `GET /mention-people` (`q`) | HR | Up to 20 employees: `id`, `name`, `jobTitle`, `avatarUrl` |

**Media.** `media` in a save is the whole list in order, at most 6: `{ kind: "IMAGE" or "VIDEO", fileId, alt, decorative }` or
`{ kind: "YOUTUBE", link, alt, decorative }`. `alt` may be empty only with `decorative: true`. Left out, the list stays as it is. It changes the `version` like
any other field. Only whoever uploaded a file can add it. Pictures (JPEG, PNG, GIF, WebP) up to 10 MB, drawn anew without what the camera wrote
into them; videos (MP4, WebM) up to 100 MB. The place a phone writes into a video, and its other notes there, are overwritten; what some action cameras and drones
record as a track of its own, second by second, stays, and so does whatever can be seen or heard. The content decides the type. With
the virus scanner on, no answer means no file; with it off, these files are taken unchecked, as for other HR uploads (`POST /learning/files`, the file of
a lesson itself, is refused then: `HR_LEARNING_NO_SCANNER`). 20 uploads a minute for each person, one at a time, and four on each API server; otherwise
`429 HR_DOCUMENT_RATE_LIMITED` or `503 HR_DOCUMENT_BUSY`, with `Retry-After`. An upload may take 30 minutes, after the first five with at least 512 KB in every two. Of YouTube only the id and the
start second are stored, and the server never asks it for anything.

An `<img>` and a `<video>` send no sign-in header, so a `GET` of an area sets the cookie `hrMedia` (HttpOnly, SameSite=Strict, this area only, 12 hours and never longer than the session). It
says whose session asks for a file, and nothing else can be done with it; the session and the right to see the item are checked for every request, which does not count as activity of the person. Files answer one
`Range`, and `304` to the `ETag` after that check.

**Texts.** A mention is `@[user id]`, and `@[former]` once that person was erased. A hashtag is `#` and 2 to 40 letters, digits or `_` of any
script. An answer has `media`, `tags` and `people` (`id`, `name`, `avatarUrl`, `left`) beside the text; for HR `people` also has `inAudience`. Names
are looked up each time; whoever left is "Former user". `?tag=` filters `GET /mine` and `GET /` of announcements and surveys, and `GET /mine/catalogue` of learning
(courses with a lesson that has it). `unread`, `toConfirm` and `waiting` always count everything.

Whoever is mentioned and can see the item is told once, in the app and on their devices: with the message about the item, or on its own when an edit named
them later, or they got the course later. There is never an extra email, and never a second notice after an edit. Somebody who can't see it is not told.

Withdrawing an announcement or removing a lesson lets its files go; deleting a draft also removes its links, hashtags and mentions.

Errors: `HR_MEDIA_NOT_FOUND` (404), `HR_MEDIA_TYPE` (415), `HR_MEDIA_TOO_LARGE` (413, `details.maxMb`), `HR_MEDIA_INVALID` (422), `HR_MEDIA_REFUSED` (422: damaged, or a
virus in a video), `HR_MEDIA_NOT_SCANNED` (503), `HR_MEDIA_RATE_LIMITED` (429), `HR_MENTION_UNKNOWN` and `HR_MENTION_TOO_MANY` (422, 50 at most), and those of
every HR upload.

### Learning courses

Content for courses of the training register, under `/api/hr/learning`. A learning course has the id of its register course; giving it, due
dates, renewal and goals stay under `/training`. Entitlement `hrmsLearningEnabled` (Enterprise) and its own switch; needs Training. The same
rules as above: `403 HRMS_MODULE_OFF`, people of the workspace only, "HR" is `hr:view` with `hr:manage`. The screens are Learn
(`/app/learning`) and Learning courses (`/app/people/learning`). `GET /settings` needs `hr:config`, `PUT /settings` a settings admin.

| Route | Who | Purpose |
|---|---|---|
| `GET /mine`, `GET /mine/catalogue` (`q`, `category`, `page`), `GET /mine/courses/:id` | signed in | Your courses, paths, suggestions and certificates; what you can start; one course with the state of each lesson and `next` |
| `POST /mine/courses/:id/start`, `/check` | signed in | Start one from the catalogue, without a due date. `check` closes a course that has nothing left to do after HR changed it |
| `POST /mine/lessons/:id/open`, `/done`, `/position` `{ seconds }`; `GET /mine/lessons/:id/preview` | signed in | `open` answers the lesson, with a signed address for its file. `done` needs `open` first; a quiz and a package finish themselves |
| `POST /mine/lessons/:id/quiz` | signed in | Starts an attempt, or answers the one that is open. No field says what is right, or how many answers are |
| `GET /mine/attempts/:id`, `PUT /mine/attempts/:id/answers` `{ answers }`, `POST /mine/attempts/:id/finish` `{ answers }` | its person | Answers `{ open, result }`, one of them `null`. After the time (and 30 seconds) only what was saved counts. `result.review` comes only when the workspace shows it and no attempt at the lesson is open. After a passed attempt it has `correct` and `explanation`; after the last failed one both are `null` and `right` says which questions were wrong; otherwise it is `null` |
| `POST /mine/lessons/:id/launch` | signed in | `{ url }` of a package on the separate address. In a finished course only to look at. `409 HR_LEARNING_PACKAGES_OFF` without one |
| `POST /mine/suggestions/:id` `{ accept }`, `GET /mine/certificates/:id` | its person | The certificate is a PDF. `HEAD` is refused |
| `GET /team`, `POST /team/suggestions` `{ courseId, userId, note }` | a manager | How far the people are who report to you: no score, attempt or answer. Suggest a course of the catalogue |
| `GET /courses`, `GET`/`PUT /courses/:id`, `POST /courses/:id/publish` `{ version, published }`, `PUT /courses/:id/order` | HR | Content. `version` 0 adds content to a register course; `missing` says what stands in the way of publishing |
| `POST /courses/:id/sections`, `PUT /sections/:id`, `POST /sections/:id/remove`, `POST /sections/:id/lessons`, `PUT /lessons/:id`, `POST /lessons/:id/remove` | HR | Sections and lessons. Every change carries the version of the course and answers the whole course |
| `GET /lessons/:id/preview`, `POST /lessons/:id/launch` | HR | Look at any lesson. What a package reports then is dropped |
| `POST /files` (multipart `data` `{ kind }`, `file`) | HR | `VIDEO` (MP4, WebM) and `PACKAGE` (SCORM 1.2 zip) up to 25 MB, `DOCUMENT` up to 10 MB. `409 HR_LEARNING_NO_SCANNER` while the virus scanner is off. A file no lesson uses goes after a day |
| `GET`/`POST /questions`, `PUT /questions/:id`, `POST /questions/:id/archive` | HR | The question bank. An attempt keeps its own copy, so a change here changes no result. Archiving is `409 HR_LEARNING_STATE` when a required quiz of a published course would have too few left |
| `GET`/`POST /paths`, `GET`/`PUT /paths/:id`, `POST /paths/:id/archive`, `/assign`, `POST /path-rules/:id/end`, `POST /enrolments/:id/take-back` | HR | Courses in order, for people, one department, one job title, or everybody whose account is made from now on. `assign` stores who is on the path and answers; the first courses and their messages follow in the background |
| `GET /report` (`departmentId`), `GET /report/export`, `GET /courses/:id/results` | HR | Given, started, done, overdue, passed, average. The CSV is audited |
| `GET /attempts/:id`, `POST /attempts/more` `{ recordId, lessonId, reason }`, `GET /certificates/:id` | HR | Answers or certificate of one person, audited. One more attempt only when none is left. Never your own attempts |
| `GET /drafts`, `POST /drafts` (multipart `data` `{ kind, title }`, `file`), `GET /drafts/:id`, `POST /drafts/:id/apply`, `/discard` | HR | AI drafts from a document, which is not kept. `apply` sends back what a person read and changed, once. A draft goes after 30 days |

`GET /api/learning-media/:ticket` is the video or document of a lesson, by the signed address from `open` or `preview`. A video element sends no
sign-in header, so the address names one person, lesson and file and ends after four hours, and every request asks again whether that person
may see the lesson (`404` when not): account, role, plan and maintenance as for any other route. One `Range` is answered with `206`, one outside the file with `416`.

Packages run only on `LEARNING_SCORM_ORIGIN`, another registered domain than the app. That host answers `GET /p/:ticket/`, the files under its
`/c/`, `POST /p/:ticket/commit`, and nothing else. What a package reports is a claim: it can finish its own lesson for its own person, and its
score decides nothing. A report for a finished course is answered and changes nothing. Without that address import and launch are refused; a package is never served from the app's own address.

Courses are for employees: for a client or contractor account the catalogue is empty and every course, preview, file and certificate of their
own is `404`, also `/position`.

Whoever has ever changed a course, in the register or here, uploaded one of its files, or wrote a bank question its quizzes ask or asked, can't
finish it for themselves: somebody else in HR confirms it in the register.

Errors: `HR_LEARNING_NOT_FOUND` (404), `_CHANGED` (409), `_STATE` (409), `_INVALID`, `_FILE_TOO_LARGE` (413), `_RATE_LIMITED` (429), `_NO_SCANNER` and `_PACKAGES_OFF`
(409), `_PACKAGE_INVALID` (422).

### Outside services

Job boards, background checks and e-signature: by hand, or through a connected service. Entitlement `hrmsConnectorsEnabled` (Enterprise) and
workspace switch `connectorsEnabled`, on top of Hiring; with the module off every route but `/setup/left` is `403 HRMS_MODULE_OFF`. `<part>` is `postings`
(`:id` of a job), `checks` (of an application) or `signatures` (of an offer). Every item route answers the whole panel.

| Route under `/services` | Who | Purpose |
|---|---|---|
| `GET /<part>/of/:id` | postings: who runs the job; checks: `hr:manage` with `hr:documents:sensitive`; signatures: who sees the pay | Items, status, history and what may be done |
| `POST /<part>/of/:id` `{ by: "SERVICE" }` or `{ by: "HAND", title, openedOn, ... }` | the same | Start. A check also needs `agreed: true`, `consentHow`, `consentOn` and `checks` |
| `POST /<part>/:id/again`, `/changes`, `/close`, `/cancel`, `/refresh`, `/declined`, `/withdrawn` `{ version }` | the same | One step; `can` in the panel says which. `/withdrawn` is for a check: consent taken back, so it stops and its result, note and report are deleted |
| `POST /checks/:id/finish` `{ version, result, note }` | the same | `CLEAR`, `CONCERN` or `INCOMPLETE`. Nothing else happens by itself |
| `POST /checks/:id/file`, `/signatures/:id/file` (multipart `data`, then `file`); `GET` the same | the same | The report or the signed letter, encrypted. Each opening is logged |
| `GET /setup`, `GET /setup/:kind/log` | `hr:config` | Connections, what is still to be deleted at a service (`left`) and the last 100 log lines. Keys are never answered |
| `GET /setup/left`, `POST /setup/left/:id/done` | `hr:config` | Only `left`, and a person deleted it at the service (audited). Both also work while the module is off or not in the plan |
| `PUT /setup/:kind` `{ version, provider, values, leaveBehind?, sameAccount? }`, `POST /setup/:kind/test`, `/new-secret`, `/disconnect` | super admin | `webhookSecret` is in the answer that made it, once |

Messages from a service arrive at `POST /api/hr-services/...`, the address shown in the settings. The signature covers the time and the raw
body; a message that is old, forged, for another workspace or for a disconnected service gets the same `404`, a repeated one is answered but
changes nothing, and one over 32 KB is `413`. Calls to a service pass the outbound address guard, time out, and are tried again in the
background a limited number of times, always under the same key. A service that recognises the key does the work once. For one that does not,
nothing is sent again after an answer got lost: the item shows `UNCLEAR` and a person decides, so a second one goes out only when a person
asks for it without looking there first. Taking something back (cancel, take down, erase) is tried for about a week; what is not confirmed
by then, or may be there without an id, is in `left` until a person marks it as done. Disconnecting or changing the service while such calls
wait is `409 HR_SERVICE_STILL_TO_DELETE` unless `leaveBehind` is `true`. New keys while the service holds items are
`409 HR_SERVICE_SAME_ACCOUNT` until `sameAccount` says; with `false` those items are followed by hand. A workspace in its payment grace period gets the `404` for
messages, and its calls wait. Errors: `HR_SERVICE_NOT_FOUND` (404), `HR_SERVICE_CHANGED` and
`HR_SERVICE_STATE` (409), `HR_SERVICE_INVALID` (400 or 422).

### Hiring, joining, performance and the other People modules

Each group below follows the same gates as the rest of People: the plan, the module switch, then permission keys and
own-record or own-team scope. The routers are in `apps/api/src/controllers/hr-*.controller.ts`.

| Under `/api/hr` | What it does | Lowest plan |
|---|---|---|
| `/org` | Departments, designations, grades and matching the text on people's records to them | Team |
| `/positions`, `/headcount-plan` | Approved positions, their holders, the position chart and the headcount plan | Enterprise |
| `/requisitions`, `/approval-requests` | Hiring requests, and the steps each approver decides | Team |
| `/hiring` | Jobs, the candidate board, applications, CSV import, referrals, candidate export, merge and erase, interview plans, interviews and offers | Team |
| `/joining`, `/assets` | Joiner links and plans, joining letters, joiner questions; the equipment register and who holds what | Team |
| `/performance` | Cycles, goals, reviews, peer requests and improvement plans (peer feedback, calibration and plans need Enterprise) | Team |
| `/help`, `/private-cases` | HR help requests, replies and files; private reports and their committee | Team |
| `/expenses` | Claims, receipts, payment batches and their CSV | Enterprise |
| `/exits` | Also department clearance, handover lists, settlement dates, leaving letters and attrition figures | Enterprise |
| `/pay` | Pay records and pay reviews. No salary is calculated | Enterprise |
| `/salary` | Salary and tax: set-up, the monthly run, its approval and corrections (see above) | Team |
| `/insights` | The HR dashboard, reports, their CSV and scheduled deliveries | by the module each figure comes from |

Without a session, by private link or by the workspace's own address: `/api/shared/careers` (the careers page and
applications), `/api/shared/offers` (read, accept or decline an offer), `/api/shared/joining` (the joiner's page) and
`POST /api/hr-services/webhook/:orgSlug/:part` (signed messages from a connected outside service). All are rate limited.

### Shared error codes

| Code | Status | Meaning |
|---|---|---|
| `HRMS_MODULE_OFF` | 403 | The plan or the workspace switch does not allow this write; reads still work |
| `HR_PERSON_ERASED` | 409 | The person's record was erased; the listed writes refuse |
| `HR_REQUEST_BUSY` | 409 | Another change to the same record is in progress; retry |
| `HR_SETTINGS_ROLE` | 403 | Only a super admin or an HR Admin can change HR settings |
| `SETTING_SUPER_ADMIN_ONLY` | 403 | An HR Admin changed a field that only a super admin changes |
| `HR_SELF_MAKER` | 403 | You cannot decide your own request |
| `HR_EXPENSE_OWN_CLAIM` | 409 | Your own claim: another person pays it or sends it back |
| `HR_EXPENSE_OWN_APPROVAL` | 409 | You approved a claim in this batch, and another payer is there to pay it. With nobody else, paying is allowed and audited as `hr.expense_batch_paid_own_approval` |
| `HR_NO_CHECKER` | 409 | No second person can check this request |
| `HR_KEYS_MISSING` | 503 | `HR_DATA_KEYS` is not set |
| `HR_RATE_LIMIT_UNAVAILABLE` | 503 | The shared allowance could not be checked; a download, reveal or export is refused (uploads and writes go through) |
| `HR_NO_ELIGIBLE_CHECKER` | 409 | Everyone who could check is barred, for example by a change to their own figures |
| `HR_PAYROLL_LOCK_OWN_CHANGE` | 403 | Your own payroll figures changed since the last lock, so someone else must approve the re-lock |
| `HR_PAYROLL_OWN_CHANGE` | 403 | Your own payroll figures changed since the lock, so you cannot approve its re-open |
| `PROBATION_FINAL_REVIEW_REQUIRED` | 409 | An extended probation needs its final review before confirming |
| `PROBATION_OVERRIDE_FORBIDDEN` | 403 | A confirm override needs `hr:approve` |
| `POLICY_NOT_OPENED` | 409 | Open the policy before accepting it |
| `SETTINGS_BUSY` | 409 | Someone else is saving the attendance settings; try again |
| `HR_*_NOT_FOUND` | 404 | The record does not exist **or** the caller may not see it |

**403 or 404.** A caller without the route's permission gets the gate's 403 before any id is read, so it reveals nothing about whether a row exists. A caller with the permission who may not see that row gets the resource's 404.
