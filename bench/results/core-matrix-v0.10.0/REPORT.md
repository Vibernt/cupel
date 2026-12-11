# Cupel v0.10.0 — 7/7 Core Fast-PR Matrix Verification

- **Generated:** 2026-12-10T10:35:26.918Z
- **Result:** **6 / 6 Core runtimes passed**

| Runtime | Cold Report | Warm Cache Reuse | Clean Guard | Scoped `diff` | Weakened Guard (0 -> 1) + Cache Invalidation | `changedLines` Guard | Verdict |
| --- | ---: | --- | --- | --- | --- | --- | --- |
| JavaScript / TypeScript (node:test) | 792 ms | 8/8 (475 ms) | PASS | PASS (`wholeGuardPass:false`) | PASS (`exit 1`, `0` stale reuse) | PASS (`exit 1`) | **PASS** |
| Python (pytest) | 1631 ms | 8/8 (672 ms) | PASS | PASS (`wholeGuardPass:false`) | PASS (`exit 1`, `0` stale reuse) | PASS (`exit 1`) | **PASS** |
| Rust (Cargo + cargo-mutants) | 7130 ms | 6/6 (760 ms) | PASS | PASS (`wholeGuardPass:false`) | PASS (`exit 1`, `0` stale reuse) | PASS (`exit 1`) | **PASS** |
| Go (go test + runtime/coverage) | 4347 ms | 2/2 (1506 ms) | PASS | PASS (`wholeGuardPass:false`) | PASS (`exit 1`, `0` stale reuse) | PASS (`exit 1`) | **PASS** |
| Ruby (Minitest 6.0.0) | 1636 ms | 3/3 (739 ms) | PASS | PASS (`wholeGuardPass:false`) | PASS (`exit 1`, `0` stale reuse) | PASS (`exit 1`) | **PASS** |
| Cloudflare workerd (node:test + Miniflare 5) | 7520 ms | 14/14 (1758 ms) | PASS | PASS (`wholeGuardPass:false`) | PASS (`exit 1`, `0` stale reuse) | PASS (`exit 1`) | **PASS** |
