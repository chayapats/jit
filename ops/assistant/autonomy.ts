import { Database } from "bun:sqlite";
import { join } from "node:path";

const ownerWindow = `
    WHERE json_extract(record_json,'$.receipt.receivedAt') >= ?
      AND json_extract(record_json,'$.receipt.receivedAt') < ?
      AND id=json_extract(record_json,'$.receipt.rootRequestId')
      AND json_extract(record_json,'$.phase') <> 'decision'
      AND json_extract(record_json,'$.delegation') IS NULL
      AND json_extract(record_json,'$.routine') IS NULL
      AND json_extract(record_json,'$.computerContinuation') IS NULL
      AND id NOT IN (SELECT follow_up FROM steers WHERE follow_up IS NOT NULL)
`;

/**
 * H16-AC10, measured from durable records. Include failures and unfinished work.
 * Read only outcome flags and internal join keys. Return no identifiers or content.
 * Exclude ambiguous action receipts from the numerator even if later marked done.
 */
export function autonomyReport(chat: Database, vm: Database, policy: Database, start: number, end: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) throw Error("invalid_window");
  const rows = chat.query<{ id: string; done: number; refs: string }, [number, number]>(`
    WITH interrupted AS (
      SELECT request_id FROM events WHERE kind IN ('needs_me','decision','steer')
      UNION SELECT request_id FROM computer_needs_you
      UNION SELECT request_id FROM tool_calls WHERE state <> 'returned'
    )
    SELECT id, json_extract(record_json,'$.actions') AS refs, CASE WHEN state='completed'
      AND json_extract(record_json,'$.code') IS NULL
      AND json_type(record_json,'$.result')='text'
      AND coalesce(json_extract(record_json,'$.clarifications'),0)=0
      AND id NOT IN (SELECT request_id FROM interrupted)
      THEN 1 ELSE 0 END AS done
    FROM requests
    ${ownerWindow}
  `).all(start, end);
  const cards = new Set<string>();
  if (vm.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='s16_browser_cards'").get()) {
    for (const row of vm.query<{ id: string }, []>("SELECT DISTINCT json_extract(record,'$.requestId') AS id FROM s16_browser_cards").all())
      cards.add(row.id);
  }
  const verified = policy.query<unknown, [string, number, string]>(`
    SELECT 1 FROM actions a
    WHERE a.id=? AND a.revision=? AND json_extract(a.json,'$.actionHash')=?
      AND NOT EXISTS (SELECT 1 FROM approvals WHERE action_id=a.id)
      AND (SELECT json_extract(o.json,'$.outcome') FROM observations o
        WHERE o.action_id=a.id ORDER BY seq DESC LIMIT 1)='succeeded'
  `);
  const total = rows.length, automatic = rows.filter(row => row.done && !cards.has(row.id) && row.refs &&
    (JSON.parse(row.refs) as { id: string; revision: number; actionHash: string }[])
      .every(action => verified.get(action.id, action.revision, action.actionHash))).length;
  return { total, automatic, percent: total ? Math.round(automatic * 10000 / total) / 100 : null };
}

/**
 * Same owner cohort as AC10. Count observation types separately from terminal states.
 * Old records have no diagnostic fields. Never return raw error codes, text, IDs or arbitrary database keys.
 */
export function outcomeReport(chat: Database, start: number, end: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) throw Error("invalid_window");
  const rows = chat.query<{ state: string; code: string | null; stage: string | null; checks: string | null;
    uncertain: number; waiting: number; retried: number }, [number, number]>(`
    SELECT state, json_extract(record_json,'$.code') AS code, json_extract(record_json,'$.harnessStage') AS stage,
      json_extract(record_json,'$.checks') AS checks, json_extract(record_json,'$.launchRetries') > 0 AS retried,
      EXISTS (SELECT 1 FROM tool_calls t WHERE t.request_id=requests.id AND t.state <> 'returned') AS uncertain,
      EXISTS (SELECT 1 FROM computer_needs_you c WHERE c.request_id=requests.id) AS waiting
    FROM requests
    ${ownerWindow}
  `).all(start, end);
  const outcomes = { observed: 0, answerOnly: 0, partial: 0, unknown: 0, held: 0, stopped: 0, unfinished: 0 };
  const checks = { command_exit: 0, test_exit: 0, file_readback: 0, artifact_readback: 0, page_observed: 0,
    screen_change: 0, exact_quotes: 0, cited_figures: 0, decimal_comparison: 0, dated_quote: 0 };
  const interruptionStages = { sources: 0, launch: 0, handshake: 0, turn_ack: 0, response: 0, tool: 0,
    settlement: 0, verification: 0, publication: 0, unspecified: 0 };
  let retriedLaunches = 0;
  for (const row of rows) {
    if (row.retried) retriedLaunches++;
    const recorded = row.checks?.startsWith("[") ? JSON.parse(row.checks) : [];
    const known = (Object.keys(checks) as (keyof typeof checks)[]).filter(k => recorded.includes(k));
    for (const key of known) checks[key]++;
    if (row.uncertain || row.state === "reconcile_only" || row.code === "reconciliation_required" ||
        row.stage === "turn_ack" && row.code === "harness_unavailable") outcomes.unknown++;
    else if (row.state === "stopped") outcomes.stopped++;
    else if (row.code === "partial_result") outcomes.partial++;
    else if (row.waiting || row.code || row.state === "held" || row.state === "blocked" || row.state === "proposed") outcomes.held++;
    else if (row.state !== "completed") outcomes.unfinished++;
    else {
      if (known.length) outcomes.observed++;
      else outcomes.answerOnly++;
      continue;
    }
    const stage = row.stage as keyof typeof interruptionStages;
    interruptionStages[Object.hasOwn(interruptionStages, stage) ? stage : "unspecified"]++;
  }
  return { total: rows.length, outcomes, checks, interruptionStages, retriedLaunches };
}

if (import.meta.main) {
  const [directory, from, to, mode] = Bun.argv.slice(2);
  if (!directory || !from || !to) throw Error("expected_runtime_directory_and_two_ISO_dates");
  const chat = new Database(join(directory, "conversation.sqlite"), { readonly: true });
  if (mode === "--outcomes") {
    try { console.log(JSON.stringify(outcomeReport(chat, Date.parse(from), Date.parse(to)))); }
    finally { chat.close(); }
  } else {
    const vm = new Database(join(directory, "vm.sqlite"), { readonly: true });
    const policy = new Database(join(directory, "policy.sqlite"), { readonly: true });
    try { console.log(JSON.stringify(autonomyReport(chat, vm, policy, Date.parse(from), Date.parse(to)))); }
    finally { policy.close(); vm.close(); chat.close(); }
  }
}
