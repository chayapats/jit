---
status: implemented locally
date: 2026-12-22
scope: H16-AC04, H16-AC06, H16-AC10
---

# Size S16 harness journal slots by the original turn ceiling

The protected journal reserves space for future settlement when admitting a root. Reserving 128 KiB for every small chat permanently exhausted the 64 MiB logical envelope after 512 roots. A conversation can use separate interpretation and work roots. Process health alone cannot establish admission capacity.

Only the S16 harness budget opts into immutable record sizes. The total of remaining parent turns, remaining allocated child turns and recorded attempts equals the original turn ceiling. Each child consumes at least one turn. A root of at most six turns has at most six children and six attempts. Even with the maximum legal identifiers, counters, terminal fields and recovery readbacks, the complete row fits 16 KiB. Larger roots retain 128 KiB. Reject any overrun or slot change. Preserve the row count ceiling, total byte ceiling and all ordinary journals' existing reservations. This changes storage accounting only. Monetary limits, account eligibility, usage, concurrency, authorization and lost acknowledgements are unaffected.

No records are removed, shortened, rewritten for sizing or moved. Reopen existing rows in place, fencing unresolved operations. Test reopening 512 small roots, settlement at full capacity and continued refusal for large roots. Older binaries preserve these rows and can still settle existing operations, but may refuse new admissions beyond the old full-slot limit. Use a capacity-aware release to restore admission. Never delete receipts or replay held jobs to free space.
