# Security policy

## Threat model

Waifu Studio is a single-user tool for one trusted machine, served on localhost. It is not built to face a network.

- **There is no login.** The api authenticates no one (`intent/exposure.md:266-268`). Anyone who can reach the web gateway's port can use every feature except the Models page actions, which also need the admin token: generate, delete, empty the trash, upload and read images.
- **Localhost by default.** The gateway is the only published service, and it binds `127.0.0.1:8000` (`compose.yaml:123-124`, `intent/exposure.md:22-24`). The api and ComfyUI publish no host port. The opt-in `compose.dev.yaml` publishes ComfyUI on `127.0.0.1:8188` only (`intent/exposure.md:157-159`); ComfyUI's own UI has no authentication and can run arbitrary workflows (`intent/exposure.md:359-360`).
- **Localhost only.** The project ships localhost-only and does not support publishing it on a LAN or anywhere else. The project's own rule is that publishing any service beyond localhost needs real authentication first (`intent/exposure.md:266-268`), and none is provided. The port mapping is fixed to `127.0.0.1:8000:8080` (`compose.yaml:124`; `tests/test_compose.py::test_web_gateway_is_published_on_localhost_only`). See "If you publish it on a network anyway" below.
- **The gateway forwards a short list of routes.** Only the api routes the web app uses are forwarded; ComfyUI and the api's other routes, including its `/docs` and `/openapi.json`, are not reachable through it (`intent/exposure.md:35-55`).

### What the api does check

These checks stop a web page in your browser from acting on your behalf. They are not authentication.

- **Host allowlist.** On every route except `GET /health`, the api returns 403 `forbidden` unless the request has exactly one `Host` header and its value (with port) is in `WAIFU_ADMIN_ALLOWED_HOSTS`. When that variable is unset or empty, the list is `127.0.0.1:8000` and `localhost:8000` (`apps/api/src/waifu_api/admin.py:13`, `:22-25`, `:39-45`, `:59-62`; `intent/exposure.md:73-83`; `intent/admin.md:7-12`). This is meant to stop a DNS-rebinding page, which reaches the loopback port under a foreign name.
- **Cross-site write refusal.** The api refuses every `POST`, `PUT`, `PATCH` and `DELETE`, on every route and whether it arrives through the gateway or directly, with 403 `forbidden` when (`apps/api/src/waifu_api/admin.py:15`, `:26-27`, `:65-72`, `:80-89`; `intent/exposure.md:84-95`):
  - `Sec-Fetch-Site` is `cross-site`, or
  - an `Origin` header is present and is not `http://` followed by an allowed Host, or
  - the request carries more than one `Origin` header.

  A write with no `Origin` and no `Sec-Fetch-Site` (curl, scripts, the tests) passes, as does every `GET` and `HEAD`. The web app sends writes with fetch's default `cors` mode, so the browser attaches the page's own `Origin`. A write sent with `Origin: null` (a native form post, `sendBeacon`, or a fetch in `same-origin` or `no-cors` mode under the gateway's `Referrer-Policy: no-referrer`) is refused.
- **The Origin check is http-only.** An `https://` Origin is refused, so a TLS-terminating proxy in front of the gateway gets 403 on every write. The app is meant to be served over plain http on a trusted network (`intent/exposure.md:93-95`). Do not work around this by relaxing the check without adding real authentication.
- **Models page guard.** The Models page actions (`/models` writes) have their own check. The api requires an allowed Host, a permitted Origin, no cross-site `Sec-Fetch-Site`, and an `X-Admin-Token` header equal to `WAIFU_ADMIN_TOKEN` (at least 24 printable ASCII characters, compared in constant time). When the token is unset, too short, or containing non-ASCII or non-printable characters, the actions return 403 `admin_token_not_configured` (`apps/api/src/waifu_api/admin.py:92-120`, notably `:95-100`; `intent/admin.md:27-37`, `:57-59`). The Host allowlist and the token are a guard against accidents, not authentication: the token is one shared value, there is no rate limit on wrong guesses (`intent/admin.md:126`), and every other route needs no token at all. A client that is not a browser can forge the headers that Host and Origin checks read, though not the token.
- **Security headers.** The gateway sends `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` with every answer, so another page cannot frame the app (`intent/exposure.md:117-126`). It sends no fuller Content Security Policy.

### What it does not protect against

- Host, Origin and `Sec-Fetch-Site` are headers a non-browser client controls. Anyone who can open a connection to the port can send an allowed `Host` and reach the api (`intent/exposure.md:315-322`).
- Anything else running on the machine, or on a network you gave access to, has the same access you do.
- The Host guard has been tested with synthetic headers, not with a real DNS-rebinding page. The host firewall and the forwarding of localhost ports (for example from WSL2 to Windows) are outside what the project checks (`intent/exposure.md:293-298`, `:332-337`).
- A service that publishes no port can still be reached from the Docker host by its container address (`intent/exposure.md:332-337`).

### If you publish it on a network anyway

The project does not support this, and everyone who can reach the port then has full access. Anyone who still does it does so at their own risk, by changing the `ports` mapping (an override file must replace the list with `ports: !override`, which needs Docker Compose 2.24 or later, because Compose otherwise merges an override's `ports` with the fixed `127.0.0.1:8000:8080` and a second binding of host port 8000 fails) and adding each browser-visible `Host:port` to `WAIFU_ADMIN_ALLOWED_HOSTS` in `.env`, otherwise requests return 403 (`.env.example`, `intent/exposure.md:299-305`). Keep `127.0.0.1:8000,localhost:8000` in that variable beside the new `Host:port`, because the variable replaces the default list (`apps/api/src/waifu_api/admin.py:39-45`, `.env.example`).

## Supported versions

Only the latest release receives fixes.

## Reporting a vulnerability

Please report it privately, not in a public issue or pull request. Use GitHub's private vulnerability reporting for this repository: open the **Security** tab, choose **Report a vulnerability**, and describe the problem, the version, and the steps to reproduce it.

Reports are handled on a best-effort basis by the maintainer. Please allow time for a reply, and give the maintainer a chance to release a fix before you disclose the details.

Findings that rest only on the documented limits above (no login, no authentication on a reachable port, a client that forges headers) are expected behaviour, not vulnerabilities. A way around the Host allowlist, the cross-site write refusal, the Models page guard or the gateway's route allowlist from a web page is in scope.
