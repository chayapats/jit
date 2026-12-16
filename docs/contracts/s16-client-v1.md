# S16 shared client v1

Implemented by API16-01 [#395](https://github.com/chayapats/jit/issues/395), against the [S16 handoff](../design/S16-rakazo-experience.md) and [ADR 0074](../adr/0074-rakazo-reuse-and-product-convergence.md). This is the first protected shared-client seam, not a claim of complete S16-AC02 or product parity. Existing S14/legacy/default selection, S15 policy/stores and engine ownership are unchanged.

## Ownership and entry points

`src/s16/client/index.ts` is a browser/native-safe TypeScript entry point. Runtime code uses only Fetch, streams, text encoding and local generation state; server/Schway imports are type-only. `createS16ClientHandler` mounts under `/api/s16/client/` in the opt-in S15 composition. It calls the actual conversation application's owner projections, admission, exact decisions, event queries and stop. It owns no database, provider loop or alternate approval system.

All endpoints require the installation's existing owner session. POST requires exact Origin and current CSRF. Exact Host and cross-site Fetch Metadata are checked; there is no CORS opt-in. Streaming a body is an async boundary, so current authentication/CSRF are rechecked after it finishes. Private JSON responses are no-store, nosniff and bounded to 8 MiB; a larger projection refuses rather than silently truncating evidence. Request JSON is bounded to 32 KiB and rejects duplicate keys, malformed UTF-8/JSON and authority-bearing extra command keys through the owning validator.

The browser uses `strict-origin` on same-origin POSTs, including binary uploads and exports. This keeps WebKit from sending a null Origin and excludes paths and query strings from the referrer. GET requests retain `no-referrer`. The service rejects null, missing and foreign POST origins.

When present, `capabilities.codexAccount` exposes availability and an optional account state only. The private settings view reads the current revision. A device code belongs only to the initiating response. Closing the dialog discards it. Returning from the provider checks a pending sign-in without starting a new one or sending the draft.

## Operations

| Method / path after `/api/s16/client` | Result / semantics |
| --- | --- |
| GET `/bootstrap` | `s16-client-bootstrap/v1`: current CSRF, `s16-client-capabilities/v1`, up to 64 recent conversations and up to 1024 current Needs-you items. Reads do not start execution. The transport retains CSRF internally and removes it from returned UI bootstrap state. |
| GET `/conversations/:id` | `s16-client-snapshot/v1` wraps the existing guarded `s15.owner-view/v1`: up to 32 recent requests, current results/evidence/slips and current conversation cursor. Each read reacquires publication/lineage guards. |
| GET `/conversations/:id/events?after=N` | `s16-client-events/v1`: up to 64 strictly increasing, conversation-bound metadata events and the last returned cursor. No model delta, result or evidence payload. Invalid/cross-conversation cursors refuse; recover by a fresh snapshot, never by resubmission. |
| GET `/requests/:id` | `s16-client-request/v1`: the exact original command `receipt` plus its current guarded root `row`, independent of the recent conversation window. A clarification ID can differ from `row.requestId` but its receipt must name that root and conversation. Recovers a retained send after response loss/restart; exposes neither raw native state nor the raw request journal. |
| POST `/conversations/:id/messages` | The existing exact `s15-conversation/v1` text command; returns its durable receipt with HTTP 202. Admission precedes a local drain wake. Same identity/body returns the original receipt; conflicting payload refuses. No file fields are silently appended to v1. |
| POST `/conversations/:id/decisions` | The exact `s15-conversation-decision/v1` command, bound to a currently presented action ID/revision/hash. HTTP 202 receipt; no model interpretation or scope widening. The full typed command fingerprint is retained, so changed revision/hash under an old ID conflicts instead of being presented as the original vote. |
| POST `/conversations/:id/steers` | The exact `s16-conversation-steer/v1` command naming one unfinished request of this conversation. HTTP 202 `s16-conversation-steer-receipt/v1` with the steer's current disposition; a repeated ID returns the same steer. See the [steering contract](s16-steering-v1.md). |
| POST `/requests/:id/stop` | Empty JSON object; fences only that request through its owning service and returns `stop_requested`. Acknowledgement is not proof that all external work/effects have settled. |

The path and posted conversation identity must match. Query parameters are rejected except the single events cursor. Errors contain safe codes, not provider errors or credentials. New identity/authority errors cannot be converted into a client-side retry of an effect.

## Capabilities and known limits

This revision supports text messages, current control progress, snapshots, original-send recovery, stop and exact decisions where the actual policy ports are composed. `liveSteering` is true on services that compose CHAT16-02: an unfinished request accepts [owner steering](s16-steering-v1.md), and requests of different conversations run concurrently (one request per conversation at a time). Uploads and immutable artifact delivery remain unavailable unless the explicit [file composition](s16-files-v1.md) is enabled; that versioned seam adds UTF-8 receipts, file-bearing messages and committed immutable downloads. Token streaming is not claimed.

Owner memory search, inspection, correction and forget use the separate [memory client contract](s16-memory-client-v1.md) and the additive `memory` capability field.

File-bearing messages, upload receipts and artifact collection/publication use the separate [S16 file contract](s16-files-v1.md) and current disclosure/input custody. A filename/path embedded in model text is not a file. The existing result library is not recast as immutable artifacts. The first React renderer is explicitly selected at `/s16` on S15; API16-01 itself remains the headless contract foundation.

## Client continuity

`prepareMessage` creates a frozen local command. The caller retains its exact ID/body until a durable receipt or recovery query resolves it. `send` and `decide` copy inputs before I/O, never automatically retry, and retain the original identity on an unknown outcome. Fetch uses configured exact origin, same-origin credentials/mode, no-store, no-referrer and refused redirects. A native Fetch adapter must attach its authenticated session cookie and, on every POST, the exact configured `Origin` header. A cookie-only adapter can bootstrap but commands refuse `origin_rejected`; browser Fetch supplies Origin itself. Sessions go only to the configured service and never to a model.

`JitClientError` distinguishes not-sent, unknown and received-response outcomes. A successful mutation with missing/malformed JSON, invalid receipt identity or an invalid stop acknowledgement remains unknown with its original identity. Recovery reads the original command receipt and guarded root; manual retransmission must use the same command identity/body. Unknown remote effects remain governed by the owning service, never recreated with a new client ID. Authentication/authorization errors clear transport CSRF.

`clear()` and every new bootstrap advance an ephemeral session generation and discard CSRF until the new bootstrap validates. Late success/error responses from an older generation cannot restore or clear a newer session's CSRF or return its private projections. They fail `client_response_stale`; mutation failures retain an unknown outcome and original identity. This is a local response fence, not server work cancellation or permission renewal.

Conversation state is ephemeral. Begin every target/session change or revalidation with a fresh generation and discard the old projection. Only a matching target/generation and monotonic snapshot cursor may populate it. On failed authentication/revalidation, withhold private content and advance the generation so late responses cannot repopulate it. Events only invalidate; they cannot certify completion or supply a cached approval. Re-fetch the authorized snapshot before displaying results or deciding actions. No transcript/CSRF/session/approval is persisted by this client.

## Compatibility and evidence

The only added retained conversation field is the optional typed-decision fingerprint. It uses the existing JSON writer transaction, with no DDL/store-version change. Successful older typed decisions can retry only when their retained exact action and decision match; a changed or unprovable old typed command refuses. Ordinary existing text-command dedupe remains unchanged. Native state and existing stores are not converted.

Deterministic composed tests exercise an actual registered VM tool, lost-response recovery/restart, duplicate/conflicting sends, exact approval with one send, private-source withdrawal, independent stop, auth/origin/CSRF/cursor checks, post-stream reauthentication, stale client generations and browser bundling without server/engine imports. The VM/provider transports are controlled fixtures; this is not new live-host, device, provider or complete-product acceptance.

The artifact library, provenance, revision inputs and the sandboxed HTML viewer use the separate [artifact library contract](s16-artifacts-v1.md) and additive optional `artifacts.library`, `artifacts.revisions` and `artifacts.html` capability fields.

Routines, signed/file reactions and the calendar feed use the separate [routines contract](s16-routines-v1.md), the additive optional `routines` capability and `routines.attention` bootstrap fields, and the additive `routine` label on conversation owner rows. Clients without them keep working unchanged.

Web Push notices, device subscriptions and the `/s16/sw.js` worker use the separate [notifications contract](s16-notifications-v1.md) and the additive optional `notifications` capability field. Clients without it keep working unchanged.

`authenticationRevision` is an ephemeral client continuity marker, never service authority or a credential. The authenticated bootstrap optionally includes `sessionScope`, a domain-separated SHA-256 of the current session cookie and CSRF binding. It is an opaque continuity value, never a credential or authorization. A validated changed scope advances the marker, including across clear/overlapping bootstrap; the client retains only this non-credential scope hash for comparison. Stable scopes keep it unchanged. Older v1 services without the additive field use live CSRF comparison and conservatively treat lost continuity as changed. A caller may refresh navigation after a conclusive same-session mutation without destroying that current receipt UI; a changed marker or failed read fences every private projection. Explicit reconnect/bootstrap still discards projections before I/O. No CSRF value is returned or persisted.

Native Fetch injection may additionally provide `fetchBytes(request, bytes)` for an immutable binary POST body. The ordinary Request retains its exact URL, method, headers and signal; the byte snapshot is supplied separately rather than passing an ArrayBuffer into React Native's incompatible global Request/Blob constructors. The same native exact-origin/cookie/redirect/lifecycle boundary must handle both ports. This changes no HTTP wire contract, CSRF check, upload identity or retry rule; omitting the optional port retains the existing browser Fetch behavior. Private JSON responses still require the actual streaming native Fetch response.

## Personal assistant

A client must check the live capabilities of its authenticated installation. The assistant entry
point exposes `harnessChat.assistant`, `workspace`, and the exact verified model/effort pairs.
The owner may set a preference without sending anything. A selected text or file command freezes
the pair. A missing pair, Bot-specific selection or group cannot silently redirect a message.
Only the preference is retained in local storage. A lost response uses the original command identity.

`GET /codex-account` can show an existing narrower connection. POST with `reviewWorkspace`
and its current revision returns an offer without replacing that connection. POST with
`enableWorkspace` and the fresh offer revision confirms coverage, time limit and the external
automatic-reload setting. Login, opening a sheet, attachment selection and typed replies never
confirm. Changing identity, available pairs, owner generation or included-use eligibility fences
the grant. An unexpired receipt can recover after transient transport failure only after all
preflight checks succeed again. Workspace memory uses Bot scope. No existing chat-only
receipt authorizes files, VM work, other Bots or increased spend.

For ordinary replies the assistant has no action tools. Current-news requests can consult
fixed public topics without sending the owner's message outside the selected ChatGPT route.
The separate search form shows the exact query and recipients. Only an explicit submission
sets `web: "public-query/v1"` on a selected text command. Public search is a new disclosure,
never an automatic fallback for a failed feed, a model tool or a continuation. The reader
contacts fixed endpoints without credentials or redirects. It never fetches result links.
Excerpts are untrusted reference material. A lookup without usable sources does not produce
an unsourced live answer. Search quality and source coverage depend on public endpoints.

Explicit uploads and original file drafts use a separate POLICY admission on the workspace
resource. A source-backed report still needs read coverage and exact evidence. A private
original draft can use only the file creation tool. An artifact is available after successful
publication and remains subject to the lineage of every selected input.
