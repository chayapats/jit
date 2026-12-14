# S16 harness session v1 · H16-02

This is a protected, single-attempt consumer of [Codex app-server](https://github.com/openai/codex/tree/50c90d2e9294930c2a5ee77eb106498f1e2a096e/codex-rs/app-server). [H16 #479](https://github.com/chayapats/jit/issues/479) tracks the remaining gates. No product entry point launches a child in this slice.

## Host obligations

The [port](../../src/s16/harness/session.ts) exposes a single ordered event stream. The [Codex adapter](../../src/s16/harness/codex.ts) consumes one freshly launched child owned by the protected host. Never accept a path, account, environment, scope, child or CLI option from a Bot. The launcher must independently verify the binary, isolate the process and provide an explicit clean environment. An account ID match and a negotiated read-only sandbox cannot establish billing, tool isolation or guest placement. Until those checks exist, use the scripted peer only.

The host supplies a single-use work attempt, a reserved budget and an abort signal. The transport bounds the session to one turn and a host deadline of at most one hour, 8 KiB of user input, 64 KiB per frame, 2 MiB of combined stdout and stderr, 64 outstanding or historical server request IDs and 64 unconsumed events. No automatic retries, native agent spawning, resumption, fallback, login or configuration discovery by Jit. The host owns durable correlation across process generations.

## Outcomes

- Opening checks the pinned version and account and negotiates the exact selected model, directory, ephemeral thread, user review and network-disabled read-only sandbox. No task text is written during this exchange.
- Acknowledgement only means that the native start returned. A matching terminal notification ends the stream. Assistant deltas are provisional. Raw response bodies, reasoning, provider errors and stderr are never chat events.
- Live callback object identity scopes a single denial to the originating channel. Number and string RPC IDs remain distinct. The transport cannot send an approval. Full owner decisions require the separate prepared-action bridge in #484.
- Timeout, malformed frames, invalid negotiation and unexpected requests shut down the child. An interrupted or lost exchange after a turn write can be uncertain, including after a response. Record that outcome and reconcile before new work. Closing the child is not evidence of guest or external effect settlement.
- The consuming host must fence access and publication before interrupt or abort. Closing the stream does not grant authority to publish or recover from a checkpoint.

Run `bun test --timeout 30000 tests/h16-02.test.ts` for deterministic child-process fixtures. See [reproduction and license inventory](../../third_party/codex/README.md) for the pinned generator. Live verification belongs to the later, opt-in release evidence.

## Opt-in research and connected work (H16-08)

The protected CHAT composition uses a fresh, tool-free interpreter and a second ephemeral session for work. The interpreter can narrow the catalog. The [research port](../../src/s16/harness/research.ts) registers selected FILES inputs, protected browser observations, Calendar and active reviewed sources under the admitted work. Search uses a reviewed service. There is no general URL fetch, guest, skill hook or native tool installation on this path.

- Recheck the authenticated work, resource access, provider binding, budget and disclosure at registration, callbacks and publication. Charge the catalog, calls and returned bytes. A dynamic response carries at most 16 KiB of text plus 32 KiB of sanitized PNG or JPEG data URLs. Sending pixels requires a current host qualification for the exact instance and model. CHAT retains input receipts and hashes.
- Cite exact excerpts from returned observations. Navigation alone supplies no citation. Jit binds the link or source label and marks incomplete reads. An assessment is model inference, and matching an excerpt cannot prove the inference. A requested private report uses the existing FILES action and download guard. It may have zero uploads when it cites other observations. Public attachment commands still require selected uploads.
- Offer changes only for explicit owner instructions within the admitted scope. A tool can attempt a change once per work. POLICY supplies the outcome or an exact card. A refusal, missing Calendar operation or held change leaves a valid report available as a partial result. An uncertain dispatch remains charged for reconciliation.
- The first admitted research request advances the CHAT journal to SQLite user version 6. Reopening requires the research and DATA15 guards plus any previously used continuity services. Old readers refuse the journal. The exact connection review is a private ancestor alongside the service source. Re-review, withdrawal, correction and forget fence derived results, action cards, memory and downloads, including after reconnect.

Run `bun test --timeout 30000 tests/h16-08.test.ts` with the FILES parser fixture dependencies. These tests exercise the composed ports with a scripted provider and local fixtures. Live provider, installed-host and device acceptance remain separate.
