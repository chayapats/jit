# S16 assistant regression experiment

The two variants share the reconciled runtime and the same scripted stdio transport. The local baseline `296a25b6` includes the lost-ack fixture and no overhaul behavior. The candidate runtime is `19fabc74`. Each case starts with a fresh service and uses synthetic inputs. The harness, guards, tool adapters and durable request handling are exercised. The model, public results and guest are fixtures.

## Results on 2026-12-21

Three sequential runs per variant used the same 15 cases. Run the baseline first in rounds one and three, and the candidate first in round two. Non-timing results matched across repeats. Counts below are per run.

| Measure | Baseline | Candidate |
| --- | ---: | ---: |
| Outcomes matching the scenario, including safe holds | 9 | 15 |
| Completed without a code or slip | 9 | 6 |
| Correct completions among those | 4 | 6 |
| False successes | 5 | 0 |
| Extra shell spawns | 1 | 0 |
| Replies with a question marker | 0 | 0 |
| Scripted provider turns | 12 | 13 |
| Launch attempts | 13 | 14 |
| Charged tool callbacks | 8 | 8 |
| Median request time across 45 observations, ms | 55 | 86 |
| Median sum of request times per run, ms | 1144 | 1246 |

The transient pre-spawn refusal recovered on the second launch. The duplicate shell request executed just once. Two unsupported workspace success claims became partial results. An invented amount and a nonexistent source were withheld. The six successful outcomes cover a direct answer, spawn recovery, two single-effect runs, guest readback and a cited number. The other nine include safe stops. The explicit rejection cases stay in the denominator.

The local completion flag is a fixture proxy. Use the operator AC10 report for aggregate service behavior. The question marker detects punctuation and a Thai question ending only. Timings include local scheduling, durable writes and the retry delay. They exclude setup and live network or model latency. These results cannot estimate live accuracy, improvement from a model choice, billing or the frequency of failures on any deployed release.

## Reproduction

Use Bun 1.4.2 and the frozen project dependencies. In a checkout containing both local revisions, run the same test against both trees. The baseline assertion should fail on the six changed scenarios. Other failures require investigation.

```sh
mkdir -p .local
base=$(mktemp -d .local/h16-baseline.XXXXXXXX)
git archive 296a25b6 | tar -xf - -C "$base"
cp tests/jit-harness-eval.test.ts "$base/tests/"
cmp tests/fixtures/h16-chat.ts "$base/tests/fixtures/h16-chat.ts"
(cd "$base" && JIT_EVAL_DETAIL=1 bun test ./tests/jit-harness-eval.test.ts)
JIT_EVAL_DETAIL=1 bun test ./tests/jit-harness-eval.test.ts
```

The JSON array reports one row per case. Sum the counters including refused callbacks. Count correct completions using both `correct` and `automatic`. Compare the non-time fields across repeats. Remove only the temporary extraction when finished. The broader regression tests independently cover real local Chromium and WebKit against a scripted service, provider stalls, revocation, evidence after restart, partial responses, assistant assignments, manual choices, screen changes and human controls.
