# DataTiles Portal

The DataTiles Portal is the public front end of the [Online Delivery server](../server/README.md). It is a responsive Flask/Bootstrap 5 progressive web application (PWA) that provides:

- a public map browser that requests numeric DNT1 tiles and portrays them in the browser;
- accounts with roles, e-mail-only self-registration with address verification, password reset, and optional single sign-on (Google, Microsoft Entra ID, or any OpenID Connect provider);
- API-key requests with a written motivation, administrator review, and per-key quotas;
- an API playground for testing keys;
- an administration area with a performance dashboard, CRUD of users, roles, and API keys, retrieval of complete API keys, audited impersonation of users, request-log analysis, an audit trail, a mail outbox, and grouped settings pages.

The portal is an authenticating, rate-limiting, logging reverse proxy. It forwards `GET`, `HEAD`, and `OPTIONS` requests for `/api/…`, `/maps/…`, `/openapi.json`, and `/docs` to the tile server and returns the response bodies unchanged. It never decodes, resamples, or re-encodes scientific payloads on the server side.

The service and its reference deployment are uncertified research aids. They MUST NOT be presented as an official chart, warning service, or sole basis for navigation or safety decisions.

## Architecture

```text
browser / API client ──HTTP──▶ DataTiles Portal (port 8080, published)
                                 │  sessions, users, roles, API keys, quotas,
                                 │  request log, dashboard, settings  (SQLite)
                                 │  writes /config/netcdf-products.json, /config/runtime.json
                                 ▼
                               DataTiles server (internal only)
                                 reads /config (read-only) and the NetCDF archive (read-only)
```

The two containers share the `/config` volume. The portal owns it; the server mounts it read-only and re-reads the product allowlist and `runtime.json` (archive root) on every request, so changes made on the **Settings ▸ Paths** page take effect without a restart.

## Roles and permissions

| Role | Permissions | Meaning |
|---|---|---|
| `administrator` | `*` | every permission |
| `user` | `keys.own` | request, edit, revoke, delete, and test own API keys |

These two roles are created on first start; they cannot be renamed or deleted, and `administrator` always holds `*`. Further roles can be created, edited, and deleted under **Administration ▸ Roles** by holders of `roles.manage`. A user holds the union of the permissions of their roles. Views check individual permissions:

| Permission | Allows |
|---|---|
| `keys.own` | requesting, editing, revoking, deleting, and testing one's own API keys |
| `users.manage` | creating, reading, updating, and deleting users, and assigning roles |
| `users.impersonate` | acting as another user (see [Impersonation](#impersonation)) |
| `roles.manage` | creating, editing, and deleting roles |
| `keys.manage` | issuing keys for any user, and editing, approving, rejecting, revoking, reactivating, and deleting any key |
| `keys.reveal` | reading and copying the complete secret of any recoverable key |
| `settings.manage` | changing the settings pages |
| `logs.view` | the dashboard, request log, audit trail, and mail outbox |

Holders of these permissions who lack `*` can grant only what they hold: a new or edited role may contain only their own permissions, and they may assign only roles whose permissions they hold; permissions and roles they cannot grant are left unchanged. Nobody can remove their own `roles.manage` by editing or deleting a role, delete themselves, or remove their own administrator role. On first start the portal creates the user **`admin`** with the `administrator` role. Its password is `PORTAL_ADMIN_PASSWORD` when set; otherwise a random password is written to `<state>/admin-password.txt` with mode `0600`. Change it under **My account ▸ Profile** after the first sign-in.

## Registration and API keys

1. A visitor enters only an e-mail address on **Request API access**. The address becomes the user name.
2. The portal sends a single-use link valid for `auth.verification.hours` (default 24). The link embeds a fingerprint of the current password hash, so it stops working once used.
3. Opening the link confirms the address, asks for a password (at least 12 characters), activates the account, and signs the user in.
4. Under **My account ▸ API keys** the user names a key, states what will use it (a website, by fully qualified domain name or origin, or a mobile application, by its unique ID), and explains its purpose (at least `api.keys.min_reason` characters). The secret (`dtk_…`) is shown to the user once. The gateway authenticates with its SHA-256 digest and a 12-character prefix; the secret itself is also stored encrypted, so that holders of `keys.reveal` can read it again (see [Complete keys](#complete-keys)).
5. The key stays `pending` until an administrator approves it under **Administration ▸ API key requests**, unless `api.keys.auto_approve` is enabled. Administrators who have an e-mail address are notified of new requests (the bootstrap `admin` has none until one is set), and users are notified of decisions.

Key states are `pending`, `active`, `rejected`, and `revoked`. Only `active`, unexpired keys of active users authenticate. Users can rename keys, edit the motivation of pending keys, revoke keys, and delete keys that are not active. Administrators (`keys.manage`) can approve, reject, revoke, reactivate, and delete keys; edit their name, motivation, and binding (or remove the binding); set a per-key rate limit and a validity period; and issue an already active key for any user from the user's page, optionally unbound.

The registration response is identical whether or not the address already exists. An existing verified user receives a password-reset link instead.

Single sign-on is independent of local registration; both can be enabled. SSO users are matched by verified e-mail address and, when `auth.sso.auto_provision` is on, created with the `user` role. Register `<public base URL>/sso/<google|microsoft|oidc>/callback` with each provider.

### E-mail delivery

Every message is recorded in the **mail outbox**. While SMTP is disabled (the default), messages are kept as `held`. An administrator can read the verification link there and deliver it by other means, or enable SMTP under **Settings ▸ E-mail**, send a test message, and retry delivery. Set **Base URL of links in e-mails** under **Settings ▸ E-mail ▸ Links** (for example `https://tiles.example.org`) so that verification, invitation, and password-reset links, and SSO callback URLs, use the public address rather than the address of the request that triggered the message. A trailing slash is removed; the value must be an `http(s)` URL.

### Key bindings

Every key requested through the portal is bound to exactly one client:

| Binding | Entered as | Normalised to | Accepted when |
|---|---|---|---|
| website | `meteo.example.org` or `https://meteo.example.org[:port]` | `scheme://host[:port]` (a bare name means HTTPS; default ports dropped) | the request's `Origin` header, or else the origin of its `Referer`, equals the bound origin |
| mobile app | an application ID such as `org.example.weather` (3–255 of `A–Z a–z 0–9 . _ : -`) | unchanged | the request's `X-App-Id` header equals the ID |

Paths, queries, credentials, IP addresses, and single-label host names are rejected for websites. A request that presents an active key without a matching binding receives `403` with error `api_key_binding`; the key is not downgraded to anonymous access. The key owner, signed in to the portal, may use any of their keys regardless of binding, so the playground can test them; it has an optional **Application ID** field for app-bound keys. Administrators can change or remove a binding under **Administration ▸ API key requests** (**Binding** and **Origin or app ID**, then **Save changes**). Keys created before bindings existed remain unbound and are accepted from any client.

Bindings limit casual reuse, not determined misuse. Browsers set `Origin` and `Referer` and page scripts cannot change them, so a key copied from one website's pages is refused when another website's pages use it. Non-browser clients can send any header, so a bound key that leaks still works for them until it is revoked. Keys embedded in web pages or applications are therefore public identifiers, and their quotas, not their secrecy, bound the cost of misuse.

### Complete keys

Keys issued since portal 0.2.0 (by users, administrators, or the command line) are stored encrypted with Fernet (AES-128-CBC with HMAC-SHA256, from the `cryptography` package) under a key-encryption key that is separate from the session-signing key: `PORTAL_KEY_ENCRYPTION_KEY` when set, otherwise `<state>/key-encryption-key`, created on first start with mode `0600`. Wherever a key appears on the administration pages, its prefix is followed by an eye icon that shows or hides the complete key and a copy icon that copies it to the clipboard. The page does not contain the secret: each icon fetches it on demand with a CSRF-protected `POST /admin/keys/{id}/secret` (`Cache-Control: no-store`), which requires `keys.reveal` and is recorded in the audit trail as `key_revealed` with `view` or `copy`. The secret is then kept only in that page's memory, so further clicks on the same page are not recorded again. Copying writes through the asynchronous Clipboard API and falls back to a selection copy where the browser refuses it.

Keys issued before 0.2.0 were stored only as digests and are marked “not recoverable”; they keep working. If the key-encryption key is lost or changed, stored secrets become unreadable in the same way, but every key still authenticates. Anyone who obtains both the database and the key-encryption key can read every recoverable key, so back them up separately and restrict access to the state volume.

### Impersonation

Holders of `users.impersonate` can act as another active user, much like `sudo -u`, with **Act as** on the user list or on the user's page. The portal then behaves exactly as for that user: their roles, keys, playground, and access class apply, and their own permissions, not the administrator's, govern every page. A banner names both accounts and offers **Return to my account**, which signs the administrator back in, provided their account is still active and still holds `users.impersonate` (otherwise the session ends). Signing out ends both.

Restrictions: administrators without `*` can act only as users whose permissions they also hold; nobody can act as themselves, as a disabled user, or start a second impersonation without returning first; and passwords cannot be changed while acting as another user. Audit events written meanwhile name the actor as `<administrator> as <user>` and carry the administrator's numeric id; `impersonation_started` and `impersonation_ended` mark the interval. Gateway requests made from the portal pages during impersonation are logged under the impersonated user's id.

## API access policy

Clients send a key in the `X-API-Key` header. `Authorization: Bearer dtk_…` and an `api_key` query parameter are also accepted; the query parameter is removed before forwarding and is not written to the request log. Requests fall into three access classes:

| Class | Condition | Default limit |
|---|---|---|
| `key` | a valid active key is presented, matching its binding | `api.key.rate` = 6000 requests/minute per key (0 = unlimited; per-key override) |
| `ui` | browser session that has opened a portal map, guide, or playground page | `api.ui.rate` = 1200 requests/minute per client address |
| `anonymous` | anything else | `api.anonymous.rate` = 120 requests/minute per client address, if `api.anonymous.enabled` |

An invalid, pending, expired, rejected, or revoked key returns `401`, and a key used outside its binding returns `403`; neither request is downgraded to anonymous access. When anonymous access is disabled, keyless external requests return `401`, and forwarded `Cache-Control: public` becomes `private` so shared caches do not bypass the check. Exceeding a limit returns `429` with `Retry-After`; responses carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`.

Limits are fixed one-minute windows held in process memory. They are exact only with one Gunicorn worker process, which is how the image runs (`--workers 1`, `PORTAL_THREADS` threads, default 32). The `ui` class identifies the portal's own map: any client that loads a portal page obtains it, so it is a convenience quota, not an authentication mechanism. Successful key lookups are cached for 15 seconds, so a revocation takes effect within that time (immediately in the process that performed it).

## Administration

The top menu groups all administration pages.

- **Administration ▸ Dashboard** refreshes every 10 seconds over a window of 15 minutes to 7 days. It shows requests, requests per second, latency p50/p95/p99 (gateway total), average upstream latency, error rate, bytes sent, distinct clients, keys in use, and rate-limited requests. It plots traffic and latency series and ranks products, variables, request types, access classes, keys, client addresses, and status classes. It also reports tile-server health, readiness, version, render limits, and its Prometheus counters (process-local to whichever server worker answered). Host figures include CPU count, load average, memory, portal process RSS and uptime, disk usage of the state directory and archive root, and the request-log queue.
- **Administration ▸ Users**: create, read, update, and delete users, including assigning roles, (de)activating, marking addresses verified, setting passwords, and sending invitation links; issue keys for a user; read and copy their complete keys; and act as the user. Administrators cannot delete themselves or remove their own administrator role.
- **Administration ▸ Roles**: create, edit, and delete roles and their permissions, with the number of users holding each.
- **Administration ▸ API key requests**: review, with the user's motivation; edit, reveal, copy, and delete keys.
- **Logs ▸ Request log**: filter by time (UTC), status or status class, request type, access class, product, variable, client address, user, minimum duration, and path; paginate; export up to 100 000 rows as CSV. **Audit trail**: sign-ins, failed sign-ins, registrations, key, user, and role changes, key reveals, impersonation, and settings changes. **Mail outbox**: see above.
- **Settings**: grouped into **Appearance** (name, tagline, footer notice, light/dark mode, 14 theme colours, font, corner radius, logo, and the map browser's default product, domain, variable, and initial extent), **Authentication & SSO**, **E-mail** (link base URL and SMTP), **API policy**, **Paths** (NetCDF archive root and the product/variable allowlist, validated and written atomically; an overview lists the domains found), and **Logging** (retention, user-agent recording, trusting `X-Forwarded-For`).

The default theme follows the meteo@uniparthenope.it palette: white background, `#2a91eb` accent and top strip, `#292929` text, `#e8e8e8` borders, `#111111` footer, Roboto/Encode Sans Condensed font stack. The fonts are not bundled; browsers without them use the next font in the stack.

Request-log entries are queued in memory and written in batches by one background thread. When the queue holds 100 000 entries, further entries are dropped and counted on the dashboard. Entries older than `logs.retention_days` are deleted every 10 minutes.

## Public map browser

A visitor who opens the map without a shared link sees the product, domain, and variable set under **Settings ▸ Appearance ▸ Map browser** (default `wrf5`, `d01`, `T2C`) when the server offers them, else the first available ones. **Initial extent** (`west,south,east,north` in degrees, WGS 84; it may not cross the antimeridian) fits the first view to an area, for example a domain's bounds; blank opens at 40.85° N, 14.25° E, zoom 6. A link's own selection and view take precedence.

The home page lists products, domains, and variables from `GET /api/netcdf`, lists frames with `GET /api/netcdf/{product}/{domain}/frames` (today's UTC date first, else the most recent archived day), and requests tiles through the gateway. Tiles are decoded in the browser with the shared `plugins/common/datatiles-client.js` decoder and coloured with a linear palette over the range shown in the legend. The decoded arrays are kept in memory, so the cursor readout reports the stored value of the sampled cell with the unit declared by the source, and changing palette or range redraws without new requests. The selection and view are kept in the URL fragment so they can be shared.

OpenLayers 10.6.1 is loaded from `cdn.jsdelivr.net`, and the optional OpenStreetMap layer is a third-party context map that can be switched off. Neither is a source of the displayed values.

## Progressive web app

The portal serves a web manifest (name, theme colour, and background from the Appearance settings; 192 px, 512 px, and maskable icons), a service worker with scope `/`, and an offline page. The service worker caches the application shell and the three public information pages; it never caches `/api`, `/maps`, account, administration, or sign-in responses. All pages use a mobile-first Bootstrap layout; on small screens the map controls move into a slide-in panel.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORTAL_STATE_DIR` | `/data/state` | SQLite database, generated secret and key-encryption keys, initial admin password file, logo |
| `PORTAL_DATABASE_URL` | `sqlite:///<state>/portal.db` | SQLAlchemy URL |
| `PORTAL_CONFIG_DIR` | `/config` | directory shared read-only with the tile server |
| `PORTAL_SEED_DIR` | empty | optional directory whose `netcdf-products.json` is copied on first start |
| `PORTAL_UPSTREAM_URL` | `http://datatiles-server:8080` | internal tile-server URL |
| `PORTAL_UPSTREAM_TIMEOUT` | `120` | seconds to wait for the tile server |
| `PORTAL_SECRET_KEY` | generated into `<state>/secret-key` | session and link signing key |
| `PORTAL_KEY_ENCRYPTION_KEY` | generated into `<state>/key-encryption-key` | Fernet key (32 url-safe base64-encoded bytes) that encrypts stored API-key secrets |
| `PORTAL_ADMIN_PASSWORD` | empty | initial password of `admin` (only on an empty database) |
| `PORTAL_SESSION_COOKIE_SECURE` | `0` | set to `1` when served over HTTPS |
| `PORTAL_THREADS` | `32` | Gunicorn threads of the single worker |

The tile server must be started with `DATATILES_NETCDF_PRODUCTS=/config/netcdf-products.json` and `DATATILES_RUNTIME_CONFIG=/config/runtime.json`. An archive root chosen on the Paths page must be mounted at the same path in both containers.

## Running

From the repository root:

```bash
docker build -f portal/Dockerfile -t datatiles-portal .
cd portal
NETCDF_ARCHIVE=/path/to/archive docker compose up --build
```

Then open `http://localhost:8080/`. For development without containers:

```bash
python -m pip install -e './portal[test]'
PORTAL_STATE_DIR=$PWD/portal-state PORTAL_CONFIG_DIR=$PWD/portal-config \
PORTAL_UPSTREAM_URL=http://127.0.0.1:8081 \
flask --app 'datatiles_portal:create_app()' run --port 8080
```

Put a TLS-terminating reverse proxy in front of a public deployment, set `PORTAL_SESSION_COOKIE_SECURE=1` and the public base URL, and enable **Trust X-Forwarded-For** only when that proxy sets the header.

## Command line

Administrators can also work inside the container:

```bash
docker exec datatiles-portal flask --app 'datatiles_portal:create_app()' portal --help
```

| Command | Effect |
|---|---|
| `portal user-create EMAIL [--admin] [--no-invite]` | creates an account named EMAIL with the `user` (or `administrator`) role and, by default, puts an invitation link in the mail outbox |
| `portal key-request EMAIL --name N --reason R (--origin O \| --app-id A)` | records a key request on the user's behalf with the same validation, quota policy, and notifications as the web form, and logs the secret once |
| `portal key-review PREFIX approve\|reject\|revoke\|reactivate [--note T]` | applies a review decision and e-mails the user as the web interface does |
| `portal keys` | lists keys with owner, status, and binding |
| `portal settings-get [KEY…]` / `portal settings-set [--] KEY VALUE` | reads or validates and stores settings (secrets are masked; use `--` before a value that begins with `-`; the archive root is changed only on the Paths page, which also rewrites `runtime.json`) |

The commands run in a request whose base URL is the configured link base URL, so links they write to e-mails equal those of the web interface. Audit events name `cli` as their actor. Output goes through Python logging to standard output. `key-request` logs the secret once; like keys requested on the web, it is stored encrypted and can later be read by holders of `keys.reveal`.

## Verification

```bash
python -m compileall -q portal
python -m pytest -q portal/tests
```

The tests replace the tile server with a fake upstream. They cover bootstrap, the private initial-password file, CSRF enforcement, sign-in failures and auditing, e-mail-only registration and single-use links, non-disclosure of existing accounts, registration domain rules, password reset of disabled accounts, user CRUD and self-protection, role CRUD (built-in role protection, granting only held permissions and roles, keeping one's own `roles.manage`), administrator key creation, editing, unbinding, and deletion, complete-key reveal (encrypted storage, `POST`-only and `no-store` responses, audit, access control, keys that are not recoverable, a different key-encryption key, and the `0600` key file), impersonation (acting with the user's permissions, the banner, audited actor names, the password-change block, return, and refusal for oneself, disabled users, nested use, and users without the permission), access control of administration pages, the key lifecycle and ownership, website and application bindings (validation, normalisation, `Origin`/`Referer`/`X-App-Id` enforcement, owner testing, administrator changes), quotas, auto-approval, anonymous, UI, and key access classes, rate limiting, byte-for-byte forwarding and conditional requests, upstream failure, dashboard statistics, log filters and CSV export, theme validation and logo upload, secret handling, the Paths page, first-start configuration seeding, the addition of binding and encrypted-secret columns to older databases, the link base URL in e-mails, map-browser defaults and extent validation, the command-line user, key, review, and settings commands, and the PWA manifest, service worker, and pages. Browser behaviour (map rendering, service-worker installation, the eye and copy buttons, and clipboard access) is not exercised by these tests.
