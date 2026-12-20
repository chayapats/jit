# s16-computer-screen/v1

Owner contract for watching a desktop working computer and taking exclusive control (DESK16-01, [ADR 0090](../adr/0090-s16-watch-and-take-over-a-working-computer.md)). Available when the installation enables `computers` and `desktop`; the bootstrap reports `capabilities.computers.screen: true`. The screen shows the guest desktop session (Xorg, fluxbox and the pinned browser on the 1280×800 virtio display; ADR 0091, `s15-working-vm-v1` "Desktop session") once it is installed; before that, or on a VM whose install failed, it shows the guest's text console.

## Read the screen state

`GET /api/s16/client/computers/<vmId>/screen` (owner session, no query) returns:

```json
{ "contract": "s16-computer-screen/v1", "vmId": "vm", "available": true, "code": null, "width": 1280, "height": 800,
  "state": "agent", "generation": 0, "takeoverId": null, "expiresAt": null, "agentBusy": false, "scope": { "kind": "shared" } }
```

- `state`: `agent` (work may use the computer), `yield` (needs-you card waiting for the owner), `settling` (takeover requested; waiting for earlier work operations, `agentBusy`), `owner` (only owner input), `fenced` (control lost; nobody writes).
- `generation` advances on takeover, lease lapse, controller restart and hand-back. Each transition exceeds the durable browser-observation high-water mark, so a pre-handoff browser counter cannot equal the new control generation. Recording an observation changes neither control nor active tickets.
- `available`/`code`: `vm_desktop_unavailable`, `vm_not_running` or `vm_desktop_restart_required` when no frame can be read.
- `scope`: lineage of every frame (a private computer's frames are its Bot's private data).
- Reading expires a past-due `yield` to `agent` with `yield_expired`, or reports/records a lapsed owner lease as `fenced`. Card expiry never removes owner control.

## Read one frame

`GET /api/s16/client/computers/<vmId>/screen/frame?generation=<n>` returns `image/png` (1280×800) with `Cache-Control: private, no-store`. Any other generation, or a transition during the capture, is `409 stale_screen`. The only query parameter is `generation`.

## Commands

`POST /api/s16/client/computers/screen/commands` (JSON, CSRF header, body ≤ 4 KiB), exact keys per kind:

| kind | fields | effect |
| --- | --- | --- |
| `takeover` | `generation` | from `agent`, `yield` or `fenced`: new generation and takeover id; `owner` at once, or `settling` while work operations admitted earlier are still running |
| `transfer` | `generation`, `takeoverId` | explicitly move controls to this tab, waiting for sent input and retiring the previous generation without releasing work |
| `renew` | `generation`, `takeoverId` | extends owner control by the lease (30 s); not journaled |
| `input` | `generation`, `takeoverId`, `input` | one input in `owner` only (`takeover_settling` while settling) |
| `hand_back` | `generation`, `takeoverId` (null when fenced) | refuses while prior work is still settling, waits for the input being sent, then `agent` under a new generation |

Every command also has `contract: "s16-screen-command/v1"`, `requestId` and `vmId`. The result is `{ "contract": "s16-screen-command-result/v1", "requestId", "view", "acquired"?: true }`.
Only a new takeover or transfer returning its own current lease sets `acquired`. A generation
can jump past browser observations. The client never infers ownership from that number, a
replayed result, observing a lease or renewing it. A waiting or lapsed takeover can still
report `agentBusy`. Keep Stop accessible and refuse hand-back until that work settles.

`input` is one of:

- `{ "kind": "click", "x", "y", "button": "left" | "right" | "middle", "double": boolean }`
- `{ "kind": "move", "x", "y" }`
- `{ "kind": "scroll", "x", "y", "delta": -10..10, not 0 }`
- `{ "kind": "key", "keys": [1..4 distinct names] }`: `ctrl shift alt meta ret esc tab backspace delete insert home end pgup pgdn up down left right spc f1..f12` or one lowercase letter or digit
- `{ "kind": "text", "text": 1..512 characters a US keyboard types }` (`screen_text_unsupported` otherwise)

Coordinates are display pixels (`0 ≤ x < 1280`, `0 ≤ y < 800`).

## Idempotency and privacy

`takeover`, `transfer` and `hand_back` are idempotent per `requestId` (same body returns the current view; a different body is `request_id_conflict`). `input` is sent at most once per `requestId`: a retry joins a running send, returns the view after a finished one, and is refused (`screen_input_unknown`) after a send that failed once events may have reached the computer; only a refusal before sending (for example `takeover_settling`) releases the id. Ids are kept in controller memory for the current owner generation (a retry under an older generation is refused as stale or changed); input commands are never journaled, so no typed text or hash of it is stored. Frames are never stored: each QMP `screendump` file is removed before its capture settles (under VM15-03 by the launcher's `discard-frame <vm>`, which removes only `<vm>/screen.png`), a frame that cannot be removed fails the capture, and `stop()` and the launcher's `start` remove any frame left behind.

## Errors

`screen_input_unknown`, `takeover_active` (work refused while the owner holds or lost control), `takeover_state_changed`, `takeover_settling`, `stale_screen`, `screen_control_lost`, `invalid_screen_input`, `screen_text_unsupported`, `vm_desktop_unavailable`, `vm_desktop_restart_required`, `vm_not_running`, `vm_screen_invalid`, `request_id_conflict`, `screen_unavailable` (not enabled).

## Watched browser tickets (ADR 0092, slice 3a)

Every `computer_browser` call except `needs_you` holds an agent ticket from before its first wait
until it settles. The ticket and live work guard are checked immediately before and after each CDP command.
A screen generation transition synchronously invalidates observations and closes the run's stream, including an idle
or opening stream. Takeover therefore refuses new browser calls with `takeover_active`, and stays `settling` until
the outstanding browser call releases its ticket. Hand-back never revives an observation from before takeover.

Closing a browser channel is not settlement by itself: takeover retains the browser ticket until the relay
acknowledges that unsent frames were dropped and partial/in-flight frames finished. If the dedicated SSH drain
times out or exits without acknowledgement, `computer_browser_unsettled` leaves the ticket held (fail closed).

Slice 3c rebuilds the existing control table's state CHECK to add `yield` and `card_id`, preserving prior rows,
commands and events. Events gain `card_id` in that migration. Yield retains the card across takeover/settling,
lapsed leases and restart fencing. A return to agent stores the old card ID on its outcome event in the same VM
transaction and clears it on the new control row. See [the browser contract](s16-computer-browser-v1.md#needs-you-handoff-slice-3c)
for card insertion order, recovery, expiry and outcome delivery.

## Recovery and guest checks

`bun test tests/jit-control-recovery.test.ts` reopens the composed service with a paused
request and an owner lease. On a Linux x86-64 test host with GNU binutils and QEMU,
`JIT_QEMU_SCREEN_TESTS=1 bun test tests/jit-control-recovery.test.ts` also boots a
disposable guest under TCG with no network or writable disk. A guest checkpoint
distinguishes the end of a slow operation from the earlier chat Stop. The scripted
model stays blocked until the owner sends a key through QMP. The test uses a test
device adapter and a real guest keyboard. It does not qualify the desktop display,
the installed VM manager, an actual provider stall or independent owner acceptance.
