# Earlier measured Teams trials

[Rootbound](../README.md) · [Benchmark methodology](teams-performance.md)

Operator observations collected on earlier Teams feature-branch builds on an Apple Silicon Mac, December 5–6, 2026. These are single-host trials, not independent benchmarks of the current UI branch.

| Trial | Observed result | Boundary |
| --- | --- | --- |
| Initial read-only workflow | 132.957 s | First join to final submission, four workers, 40 logical project operations |
| Batched workflow | 48.499 s | First join to final submission, four workers, 40 logical project operations |
| Balanced Context V4 | 245,730 raw page bytes → 44,709 compact bytes (81.8% reduction) | Four successful captures, response bytes before final metrics/envelope |

The initial and batched runs used the same search/read workload, with a different grouping protocol; observed wall times include model/client/transport and administrative delays. They are not a controlled isolation of network or model time.

The balanced-context trial used a different capture workload. Its 81.8% is a weighted byte comparison, **not measured token savings**. All 20 requested source files were represented in manifests; 13 were fully read and seven were partial. Nine of 20 requested facts were self-reported as exact and 11 partial. No independent correctness adjudication was performed.

A later real-project read-only audit used four independent conversations and completed 32 recorded project operations (12 search batches, 19 read batches, one context capture), with no failures in those recorded operations. All four reports were submitted, with 17 collective notes and 20 reported criteria awaiting leader verification. First successful claim to final submission was 140.142 s; cumulative local operation duration was 13.836 s. Four additional CodeGraph requests were rejected by a stale connector schema before reaching execution telemetry; workers fell back to native reads. These were static source audits, not playtests or independently verified reviews. No project names, local paths or source content are published here.
