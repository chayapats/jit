---
status: accepted by the owner on 2026-12-23, implemented and tested with scripted models, not deployed
date: 2026-12-23
scope: H16-R02/R03/R06/R08, H16-AC02/04/08/10, S16-D01, #543, #544, #549
---

# Let the model choose its tools, and answer every call

The owner asked for an audit of the whole harness, and for tool calls that work as well as in T3 Code. This record holds the resulting contract. It amends [ADR 0136a](0136a-s16-automatic-lookup-and-chat-desktop.md), [ADR 0138](0138-s16-delegated-reads.md), [ADR 0143](0143-s16-assistant-verification-and-recovery.md) and [ADR 0147](0147-inline-csv-and-native-reconnect.md). It adds no authority, no recipient, no provider and no paid route.

## What the audit found

The audit read only tool names, result codes and counts on one installed host. The counts stay out of this public record.

- Most page reads failed, and so did many searches. Redirects, pages over 1 MB and sites that refuse automated readers explain the failures that could be reproduced on public sites.
- Most ordinary questions were never offered a search. A list of topics and phrases in the host decided this before the model saw the question.
- Many failed workspace calls were refusals of a repeated call. The refusal also applied after a file had changed.
- A wrong argument, one call too many, two calls at once, a broken read or a long result could each end the whole request.

T3 Code does the opposite. It offers a tool whenever it can work, says in the description when to use it and what comes next, and returns each failure as text that the model can act on. Only these practices were adopted. No code was copied.

## Decision

### The model decides when to search

Offer `jit_search`, `jit_open` and `jit_find_in_page` for an ordinary question that has a public subject. The model may write the search terms. The host still decides what may leave:

1. The host refuses a query that holds a credential, a link, an email address or a long number. A year, a date and a round amount may pass, unless they stand in the groups of a phone number. A credential is refused when the text states its value ("the password is swordfish"), not when it only describes it ("the password is wrong").
2. The host refuses every telling word of a sentence that states a credential, a contact detail or a home address. When the owner calls the matter secret, this applies to the whole message. It also applies to quoted lines (`>`), to a long quotation, to text that the owner asked Jit to rewrite, to an exchange that the owner kept offline, and to the answers to all of these. A short quotation and a code block count as the owner's own text and pass the same checks sentence by sentence, because they often hold a shop name or the error to search for.
3. From any other text the host refuses only names of private people and customers. It finds a name beside a word such as "my client", after "named", and beside a title in memory or in an earlier message. A name that the owner types in the question itself is public, unless such a word stands beside it.
4. Everything else may help the search: a city, a vehicle or another product, an interest, a health question, an amount, and what the conversation is already about.
5. The model gets the refused words and may write another query in the same turn.
6. A message with a part that must stay in Jit is never sent whole. The model writes the terms itself, under the same check.
7. An explicitly offline request, a greeting, a writing task and a message with nothing but private sentences get no search.
8. One turn has at most three searches. The record names the exact terms, also when nothing came back.
9. A helper still cannot write search terms or open a link. ADR 0138 is unchanged here.

The page reader and the owner's own exact-terms search use the check of point 1 too.

**Why the check is this narrow (#549).** The first version refused each word that occurred only in memory, in a personal exchange or in a private sentence. A trial with twelve everyday questions in Thai and English blocked nine of them. For example, Jit could not use the owner's city to find a coffee shop, or a product that it had just named. S16-D01 puts ease of use first. The owner narrowed the check on 2026-12-23.

**Residual.** The search provider can see general facts about the owner, such as a city or a food allergy. The owner accepted this on 2026-12-23. It is the owner's decision for row g of [ADR 0084](0084-s16-grok-style-default-autonomy.md) for the public search providers only. The check looks for the shape of private text. It cannot recognize a name without such a word beside it, an address or a secret in an unusual form, a paraphrase or a translation. This also holds when a web page tricks the model into writing one. The instructions tell the model to leave these kinds out.

Review asked for more rules on 2026-12-23. Three were tried and left out, because each one takes ordinary words away:

- A lowercase English word after "my client", "my customer" or "my patient" as a name ("my client acme"). It took the main word out of ten of ten ordinary questions, such as "our customer churn is high".
- A Thai word after "เพื่อน" without "ชื่อ", and a Thai nickname of three letters after a title. Together they blocked six of eight ordinary questions, such as "เพื่อนแพ้ถั่ว กินอะไรได้บ้าง" and one about a red shirt ("แดง").
- A seven-digit number that ends in 000 as a phone number. It is also an ordinary car price in baht, such as 1599000.

### Page reads

This replaces "no redirects" in ADR 0136a. A page read follows at most four redirects. Each hop passes the same checks as a first address: HTTPS, public address, pinned socket, no cookies and the current guard. Jit keeps the first 3 MB and drops navigation text. A link that the owner typed in the message can be opened directly, and becomes a source only after it was read. A link that the model supplies cannot, unless a search result holds it.

Each failure has a fixed code and one sentence about the next step. A site that refuses Jit is named as such. Jit never imitates a browser to pass such a refusal.

### Every call gets an answer

| Situation | Before | Now |
| --- | --- | --- |
| Unknown, missing or wrong argument | The request often ended | Nothing runs. The reply names the field and the accepted arguments, and never repeats a value. |
| More calls than the limit | The request ended | Nothing runs. The model is told to answer from its results. The answer is partial and says that the limit was reached. After eight such refusals the request ends. |
| A second screen action beside an open one | The turn ended as a protocol fault | Nothing runs. The model is told to wait for the previous result. A guessed frame is still never used. |
| A read that broke off | The request ended | The model may try once more or use another read. |
| A read that failed and then succeeded with the same arguments | The answer stayed partial | The gap is closed. |
| A result larger than the remaining input | The request ended | Jit shortens the result and says so. |
| Evidence larger than the owner's record | The request ended with `output_limit` | The record is shortened and gives the real size. Its hash still binds the full result. |

Lost authority, Stop, an unknown effect and a changed account still end the request. They never become tool text. A read becomes tool text only when the host registered it as a read and nothing else can have happened.

### Workspace

Edit, test, edit, test is ordinary work. A later successful change allows an earlier command or whole-file write to run again. An immediate repeat is still refused, and an edit is never applied twice. A long command result keeps its start, its end and its exit code, because a test runner puts the reason last.

A request may name the working computer before the verb (#544). Only the verb test skips that phrase. Every refusal, condition, question and quote is still read from the whole text.

### A helper without a free slot (#543)

`not_started` with `capacity_busy` means that no child request, reservation or process existed. Jit checks the slot before it creates the child. If the helper was optional, the answer stays. If the owner asked for a helper, the answer is withheld with the existing notice. A helper that started and then failed, stopped or was withheld still makes the answer partial. The model is told that no helper ran and that it must not claim one.

### Reconnects

Codex may reconnect inside a turn after calls that only read, also after a failed read. [ADR 0147](0147-inline-csv-and-native-reconnect.md) allowed this only for screen observations. After any call that can change something, a lost stream still has an unknown outcome and is never sent again.

### Figures

A live lookup, for example a price, is still withheld when a cited figure does not occur in its source. Any other answer with such a figure is now shown as partial with a notice, because the rest of the answer can still help.

### Instructions

The instruction for a turn comes from one ordered table of lanes in `src/s16/harness/instructions.ts`. It replaces one nested expression. The text of every other lane is unchanged byte for byte, except one sentence about helpers that did not start. The public lane is shorter by a third.

## Checks

`tests/jit-tool-use.test.ts` covers arguments, search terms, page reads, limits and the index fallback. The session contract runs the parallel screen call on both providers. `tests/claude16-03.test.ts` runs the helper, the long record and the call limit on both providers. All of them use scripted models. They show what the harness does, not how well a live model chooses. A live trial needs the owner's approval.

On 2026-12-23 the new reader read 18 of 20 public pages. Under the former rules 13 of them could be read: two redirect and three are over 1 MB. The other two sites refuse automated readers.

## Rollback

There is no schema change and no migration. An earlier release reads every record that this one writes.
