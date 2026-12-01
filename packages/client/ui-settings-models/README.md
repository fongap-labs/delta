---
description: Models settings for custom API configuration, API-key management, and model lists.
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-models

English | [中文](README.zh.md)

## Summary

`dsh-client-ui-settings-models` is the Models settings page of the dsh web client: users configure custom API endpoints and keys, edit model lists, and declare custom pi-ai routes. The page joins declared routes, the settings document, and redacted credential descriptions into one shared snapshot, so a route's state stays consistent across all three.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The section title and introduction form one group above the provider list. Expanded model fields separate adjacent field groups more than labels from their controls, and model-list actions follow the shared control-radius scale.

Saving credentials or a custom provider preserves the selected model. The user can select an available model from the composer.


Open Models settings to see configured custom API routes. Each route has one editor, and the add action opens the custom API form. Closing an editor discards only its current draft.

A configured route with an invalid settings address remains visible with its diagnostic and edit/delete actions. Add actions are offered only when the custom API namespace is available. A rejected save leaves the editor open and displays the Host diagnostic.

After Apply closes an editor, its saved status appears when the current provider, settings, and credential snapshot is ready. Opening any row's editor, adding a provider, and opening a removal confirmation wait for that refresh. A newly opened Models section, or one retrying after a page-load failure, waits for a ready snapshot before mounting editors. A background refresh preserves an open draft while its editor remains mounted; a failed page load or provider removal can close it.


### API keys

API-key inputs use `autocomplete="new-password"` to ask browsers not to autofill saved login passwords. An editable, nonempty draft has the same eye control as masked conversation text: **Show secret** reveals the current input and **Hide secret** masks it. Changing or clearing the input masks it again. Saved keys display the Host-generated masked preview as a placeholder; the actual input value stays empty and the full key never reaches the Client. A provider that omits the preview shows only the saved-key notice. The local provider’s [preview policy](../../credentials/credentials-local/README.md) preserves selected identifying characters and the Unicode code-point count. Saved keys hide the reveal control and block copy/cut. Typing or pasting replaces the whole key; Backspace or Delete stages whole-key removal. Stored credentials are never read into the input. Native password fields do not offer cut; select and press Backspace to erase a draft, or reveal it before cutting.

The editor exposes one API-key field. A typed key is stored write-only through credentials.set; when the profile has no reference, the route name derives ROUTE_API_KEY. The profile stores only the reference, never the key value.

The editor uses redacted credential information for the explicitly named API-key reference. Refreshing the snapshot updates an open editor without reading a credential value into the Client.

### Editing a provider

Leaving the saved mask untouched preserves the stored API key. Replacing or clearing it stages the corresponding credential write or removal until Apply. Credential writes happen through the existing credentials service, and a failed settings write leaves the editor open with an actionable diagnostic.

The saved profile endpoint is shown as the endpoint placeholder. The custom API form requires an HTTP or HTTPS endpoint.

The collapsed custom settings fold carries the endpoint, retry policy, and model list, plus the display name and API protocol for custom routes. Profile headers remain deployment configuration in cordis.patch.yml or Cordis config and have no Models-page editor. The API identifier stays fixed after creation because it is the route key and credential-reference stem.

The same fold edits the custom API route retryPolicy. It defaults to the inherited policy; users can select transient errors or all errors and configure the retry count, error codes, and backoff values.


Drag a model’s reorder handle to change its position within the provider, or focus the handle and use the up and down arrow keys. Apply saves the order; Cancel discards it. Each model keeps its settings, expanded options, and unfinished capacity text when moved. The full-row drag preview and reduced-motion-aware row animations share primitives with workspace reordering; before/after insertion markers follow the same style. Row spacing and the adjoining drop targets share one gap value so the space between rows accepts drops.

Expand Customized settings → Model options to edit each custom API model. Narrow rows show the model ID first; wider rows show the ID and display name together. Input types and optional context/output capacities stay attached to their model rows.

A custom API model row can edit the route adapter reasoningEfforts settings. The model picker offers each model only the levels configured for that model; protocol-specific constraints are validated before saving.

Empty pi-ai capacity fields display `1M` for the context window and `128K` for maximum output tokens. These hints use decimal K/M units; leaving the fields empty preserves adapter inheritance. Provider-level defaults can differ from the hints.

### Adding and deleting providers

**Add API** opens the single custom API form. It asks for a unique API identifier, an HTTP(S) endpoint, a supported protocol, and at least one model. Gemini routes also require an API key. The form writes the profile through settings.mutate and stores a supplied key separately through the credentials service.


### Extension slots

The section declares two extension seats in src/client/slot-contract.ts: settings.models.provider-card for route-specific additions and settings.models.footer for page-level additions. No account sign-in or provider-selection seat is part of this page.


-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Model identity and capacity fields share columns; narrow cards stack their fields. Each provider editor keeps its cancel and save actions together at the scrolling edge, and focused controls retain clearance from that action group.

The page never holds a full settings section: it holds only the REDACTED descriptor, so every edit lands as `settings.mutate` path ops against the stored section — a set per changed field, an unset per cleared one, and a single unset for a deleted provider row.

### Validation

A typed API key is judged on its own field: after trimming, it must be non-empty and every character must be printable ASCII (`[\x21-\x7E]`), which is exactly what an HTTP header value can carry — the twin of `normalizeApiKey` in `@deepseek-ai/dsh-credentials`, mirrored here because the source-plane split forbids importing it. A value matching a pasted `NAME=value` environment line or wrapped in matching quotes is refused as the same format failure. Empty ids, duplicate ids, empty explicit names, and unreadable, non-positive, or fractional capacities fail before any write. The retry fields come from the `retryPolicy` schema the namespace publishes: each union branch is a mode, number fields become inputs whose integer step, minimum, and maximum are checked from the schema, string lists become the code picker, nested objects become folds, and fields of other types are not shown. The labels, hints, messages, and code names are copy owned by this page; an unlabelled field shows its schema key. The two rules `resolveRetryPolicy` in `@deepseek-ai/dsh-llm` enforces beyond any field bound, an initial delay at most the maximum delay and no repeated code, are mirrored for the same reason, because `llm-deepseek` only logs a warning for a live policy it refuses. The card writes the policy field by field, so an unchanged inherited field stays inherited. DeepSeek's `models` is one replace-by-value array: the editor shows inherited effective rows until the first model edit materializes the complete array in the user layer, while reset unsets that override.

### Concurrency and credentials

Each settings write carries the card's current `revision`, so a concurrent write from another tab or an external `cordis.patch.yml` edit is refused as `settings/conflict`. After settings commit, the card adopts the returned redacted user subtree and revision before storing the credential, so a failed credential stage retries only that stage. Deletion removes a configured, writable credential only when the profile names the page's derived `<ROUTE>_API_KEY` target, then unsets the profile; both operations are idempotent. Once loaded, the page subscribes to forwarded `settings/document-updated`, `credentials/reference-updated`, and `llm/adapters-updated` owner events, plus local `connection/reset`, so external edits converge without polling.

Concurrent `ModelsSettingsStore.load()` callers resolve after the current refresh publishes its ready or error snapshot, including callers whose reads were superseded. Older responses cannot publish or settle callers; a refresh started synchronously by a snapshot subscriber owns the waiting callers. Expected Remote failures remain snapshot diagnostics, while an unexpected rejection of the current read rejects its waiting callers.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the settings base, the seams this page joins, and the design rationale.

- [ui-settings](../ui-settings/README.md) — the domain base whose scope and schema services this page builds on.
- [settings](../../settings/README.md) — the durable user-settings seam and its file provider.
- [credentials](../../credentials/README.md) — the credential-reference seam this page writes keys through.
- [llm](../../llm/README.md) — the adapter registry whose providers this page configures.
- [Web config plane](../../../.agents/notes/archived/architecture/2026-07-30-web-config-plane.md) — the hand-written editor's design rationale.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the editor's field coverage and the page's reach; they are current package constraints, not a settings roadmap.

- **Only the API key and curated fold fields are editable** — the hand-written editor keeps advanced adapter configuration in cordis.patch.yml; fields not shown in the editor are preserved.
- **Credential cleanup is intentionally narrow** — deleting a row removes the configured, writable credential only when its reference is the exact `<ROUTE>_API_KEY` target this page derives. Custom references, environment credentials, and unidentifiable targets are retained because the row cannot prove ownership of them.
- **Custom API routes use llm-pi-ai** — the page creates only routes supported by the custom API adapter. Other model adapters remain available to DSH compositions that explicitly include them.
- **Interrogation covers OpenAI-compatible, Anthropic Messages, and Gemini API endpoints** — OpenAI protocols accept a standard `data` array or an enriched `models` map, while Anthropic and Gemini use their native model-listing routes; every other protocol reports that it cannot be asked and its models are entered by hand.
- **Undeclared live routes render nowhere** — a route registered without a configurable-provider declaration has no settings address; it stays visible in pickers but not on this page's rows.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
