---
description: "Sign in through the system browser and keep the account credential in the existing local credential store. Local cancellation prevents late callbacks and exchange responses from signing the user in."
kind: "package-reference"
---

# @deepseek-ai/dsh-deepseek-account

English | [中文](README.zh.md)

Every operation that reaches Platform takes the caller's `AccountClientMetadata`: the client version, the active UI language, and the UTC offset in seconds. The service derives the five Platform client headers from that metadata and the composition's platform, so each request reports the UI that made it instead of the last caller the Host saw. A new sign-in attempt captures the metadata for its initialization, exchange, and cancellation, and a joining caller never replaces it; sign-out captures the metadata for the revocation retries that outlive the request.


The service owns five Platform client headers. desktopPlatform defaults to null, which sends x-client-platform: web; the Desktop profile supplies darwin or win32, becoming desktop-mac or desktop-win. x-client-bundle-id is intentionally empty, and x-client-locale reduces the caller language to zh_CN or en_US.

Profile HTTP 401 responses or top-level response code 40003 (invalid authorization) clear the rejected local grant and emit the live deepseek-account/session-expired notification. Concurrent responses share one removal; responses from an invalidated credential generation cannot clear its replacement. Other HTTP failures retain the grant. resolveRequestCredential(url) releases the credential for one allowed destination as request headers, a reject() that removes the stored grant after an HTTP 401 while it still matches that token, and a revoked signal. ctx.deepseekAuth calls it for the account model route and DeepSeek web providers, which end requests carrying the token when revoked aborts.

## Summary

Sign in through the system browser and keep the account credential in the existing local credential store. Local cancellation prevents late callbacks and exchange responses from signing the user in.

Platform requests report `no-response` when fetch rejects before returning a Response, including request timeouts. HTTP errors and response-body failures do not use this code; authorization-attempt expiry retains `expired`.

Device identity reads validate the existing login device record and expose only its ID, the current account ID, and the shared login OS version string.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

The service exposes client-safe operations through the account Remote namespace. The application loads its generated ./remote contribution; no separate controller is needed. Login, profile, notifications, sign-out impact, and expiry operations are available through ctx.remote.account. resolveRequestCredential remains Host-only.

`DeepSeekAccount` is the concrete service owning login, credentials, and Remote operations. The `/types` entry exposes types without loading the service implementation. `watch` returns complete state tagged as `snapshot` or `credentials-changed`; Host-only `watch(signal, true)` also receives profile-identity changes, while Remote subscriptions omit that option.

The `/client-metadata` entry provides pure Platform header and cookie helpers for Host consumers. The configuration schema is `DeepSeekAccount.Config`; the plugin entry exports no helper functions.

`hasRunningAccountTasks()` answers through the reports model routes register with `registerRunningTaskReport()` inside `ctx.effect()`; without a report, nothing is known to be running. The `llm-deepseek-account` route registers one and owns cancelling its running Agents after sign-out.

The profile projection maps `id_profile.picture` to `avatarUrl`, using null when no picture is configured.

Token resolution refuses requests while local sign-out is in progress. Successful local removal publishes `deepseek-account/signed-out`, then aborts the `revoked` signal of the request credentials released for that sign-in, before returning the signed-out snapshot; a rejected token signs out the same way. Remote revocation remains independent.

getProfile sends the stored grant in the x-dsh-auth-token header to GET /auth-api/v0/users/current on platformOrigin. The grant issuer must match that origin. Host projects only the account UID, profile name, avatar URL, and phone or email exactly as masked by Platform; response tokens and other fields are discarded. Credential changes and disposal invalidate in-flight profile queries.

getNotifications reads `GET /api/v0/users/notifications/list`; getNotificationContent reads `GET /api/v0/users/notifications/content?id=<id>`, including consumed notifications. The list also validates the required positive `next_poll_after` against browser timer limits and projects it as `nextPollAfterSeconds`. Both use x-client-locale. The list envelope requires a valid polling delay and notification array. Each notification is decoded separately; malformed fields or unsupported actions skip that notification with a diagnostic, preserving valid neighbors and server order. Skipped notifications are not shown or reported. A malformed single-content response still rejects, allowing the client to retain the current content. reportNotificationEvent posts `POST /api/v0/users/notifications/events` with notification_id and type displayed, cta_clicked, or dismissed. A valid acked response records the server decision without closing the local card. Each operation captures the current grant and its cancellation lifetime without a current-user preflight. Credential changes cancel the old lifetime and discard its late replies; token values remain Host-only. Other HTTP, business, and response-validation failures reject; HTTP 401 or response code 40003 invalidate only the current grant and return a signed-out result.

Configure platformOrigin, harnessOrigin, allowLoopbackHttp, inferenceOrigin, requestTimeoutMs, logoutMaxRetries, logoutRetryDelayMs, and attemptTimeoutMs in the plugin row. HTTP is accepted only for explicitly enabled loopback development. The service registers /oauth/callback on the existing Host webServer before auth_init, validates state, exchanges an S256 PKCE code once, and commits a grant before redirecting to auth_exchange.biz_data.authorized_url. Browser destinations default to the configured platform origin and always require the fixed /dsh/authorize or /dsh/authorized path. The completion URL sets login_source to the initiating client (web or desktop) and preserves other Platform-supplied query parameters. Device identity is a separate random UUID record shared by processes using the same credential store; device_model reports the product name and unspecified system version.

platformOrigin defaults to https://platform.deepseek.com for login, profile, and logout. harnessOrigin defaults to https://harness.deepseek.com for notification list, content, and events only. Private deployments set harnessOrigin explicitly. Both accept HTTPS, or loopback HTTP when allowLoopbackHttp is enabled. Model and file token destinations use inferenceOrigin.

requestHeaders adds Host-only headers to Platform and notification API requests. accountRequestHeaders overrides them for profile and notifications; Cookie pairs merge by name. Header values are secret configuration and are excluded from account UI state. Authorization, X-DSH-Auth-Token, Host, Content-Type and connection/framing headers are reserved. Client identity headers override same-named deployment headers. Redirects fail without forwarding headers. Store deployment cookies in private configuration or environment variables; browser cookies are not collected automatically.

A private patch can read environment variables through Cordis expressions:

```yaml
- id: deepseek-account
  config:
    platformOrigin: !!js process.env.DSH_PLATFORM_ORIGIN
    allowLoopbackHttp: !!js process.env.DSH_PLATFORM_ALLOW_LOOPBACK_HTTP === '1'
    requestHeaders: !!js |
      process.env.DSH_PLATFORM_COOKIE ? { Cookie: process.env.DSH_PLATFORM_COOKIE } : {}
```

The authenticated client supplies its browser-accessible callback origin, including the local SSH forwarding port, and its UI kind. The service fixes the callback path and binds the resulting redirect_uri to both initialization and exchange. A temporary `webserver/request` listener handles this WebServer's exact callback authority and path before generic route admission, so valid cross-site browser returns reach state and PKCE validation rather than RPC authentication. Completion, cancellation and disposal remove only the attempt listener. Exchange failures publish failed state without retrying: Web closes its authorization tab and keeps the failure dialog in the original tab; the callback page attempts to close itself and offers a manual-close message. Desktop receives HTTP 204 and focuses its existing login UI through the account stream.

Host diagnostics use `console.error` with the `[deepseek-account]` prefix on standard error and in the Host inspector Console, only for request, response-validation, or sign-in failures. Successful requests, caller cancellation, and normal account state changes are silent; request timeouts remain failures. Failure diagnostics include endpoint paths, HTTP status, numeric response codes, failure stages, invalid field paths, received types and validation codes, and browser URL rejection rules; headers, request and response bodies, authorization URLs, and raw exceptions are excluded.

`rewriteBrowserOrigin` defaults to `false`, requiring same-origin browser URLs. A private development patch may set it to `true` to map authorization and completion URLs to `platformOrigin`, preserving their fixed paths and query strings. Source URLs must use HTTPS or already match the configured origin; user information, fragments and unexpected paths remain rejected. Shipped profiles retain strict same-origin validation.

inferenceOrigin defaults to `https://api.deepseek.com`. A private deployment patch may replace it with one exact HTTP(S) origin, including its port, for inference and file authentication through x-dsh-auth-token. Paths, URL credentials, queries and fragments are invalid configuration. Alternate origins require a grant issued by the configured platformOrigin; mock tokens remain excluded. Loopback grants cannot authenticate the official production API. Deployment addresses belong in private patches, not shipped configuration.

At service initialization, a valid stored grant whose issuer differs from platformOrigin is deleted locally before consumers read account state. Startup continues signed out without a remote logout request; API keys and device identity remain stored. Storage failures remain explicit, and account HTTP or response-validation failures do not delete a matching grant.

<a id="understand-the-implementation"></a>
## Understand the implementation

Account presence reads the credential store, and attempt state projects private state directly. Behavior tests verify asynchronous cancellation and commit ordering.

<a id="further-exploration"></a>
## Further Exploration

The [credentials subsystem](../../../docs/subsystems/credentials.md) owns storage APIs; the [architecture](../../../docs/architecture.md) explains application composition.

The attemptTimeoutMs limit includes initialization, browser waiting, and exchange. Initialization does not extend its absolute deadline; the server TTL may only shorten the remaining time. Credential persistence admitted before expiry completes without cancellation.

Account updates share one ordered stream. A credential write takes priority over pending progress snapshots; a state read interrupted by a newer credential lifetime is discarded.

<a id="model-experience"></a>
## Model Experience

None, as account credentials affect HTTP authentication and never enter model prompts, Session logs, or tool results.

#### KV Cache effect

No model request prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Browser sign-in requires the Host webServer. Only local access and SSH local forwarding through HTTP localhost, 127.0.0.1, or [::1] with an explicit port are supported; non-loopback reverse proxies are unsupported. Account tokens have no expiry or refresh flow; explicit DSH sign-out removes the local grant before calling POST /auth-api/v0/users/logout in the background. Remote failures never restore local login. The captured old token receives at most five additional attempts with exponential delays of 1, 2, 4, 8, and 16 seconds by default; logoutMaxRetries (0–5) and logoutRetryDelayMs configure that policy. Each request uses requestTimeoutMs. Provider shutdown aborts requests and waits, and pending revocations are not persisted. Local credential deletion failures remain visible to the caller. Authorization-attempt deadlines still apply before a token is issued. Cancellation or timeout after initialization sends one background POST /auth-api/v0/dsh/auth_cancel with the authorize_id from auth_init.biz_data and the original code_verifier, without account authorization. Local cancellation never waits for this request or reverses on failure; requestTimeoutMs bounds it, and provider shutdown aborts it. TODO(product-error-ui): Product must define localized copy and UI behavior for the supplied biz_code values. Until then, business failures use the existing generic retry message; other codes and HTTP errors use the same fallback. Development grants never authenticate production requests.

<a id="dev-note"></a>
### Dev Note

The [desktop login decision](../../../.agents/notes/implemented/architecture/2026-09-14-deepseek-account-login.md) records cancellation and storage ownership.

The first profile read after sign-in uses the sanitized user returned by auth_exchange. A null or malformed user falls back to current; subsequent refreshes and Host restarts also query current. Failed current requests retain the latest successful profile for the same credential in Host memory; credential changes and disposal clear it. Exchange registers the submitted device information.

accountRequestHeaders overlays requestHeaders for profile and notification API requests. Cookie pairs merge by name so routing overrides retain other deployment cookies. Authorization initialization, exchange, cancellation and logout keep requestHeaders. Both maps remain private to Host and Electron main.
