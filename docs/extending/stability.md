# Version & compatibility

<p class="lead">Schema compatibility rules for <code>cupel-spec/1</code> inputs, configs, and reports.</p>

<div class="meta-bar">
  <span class="badge">Developer track</span>
  <span class="badge badge-core">cupel-spec/1</span>
</div>

## Compatibility contract

| Change type | Version impact | Rules |
| --- | --- | --- |
| Additive optional field or hint | Minor (`cupel-spec/1.<n>`) | Any major-1 engine accepts `cupel-spec/1` and `cupel-spec/1.<n>` inputs and configs. |
| Behavioral change to an existing report for the same input | Major (`cupel-spec/2`) | Cross-major compatibility is not promised without a new spec decision. |

These guarantees are normative in [SPEC.md section 1](../../spec/SPEC.md).

## Validation requirements

- Validate against the schemas shipped with the running Cupel version ([source schemas](../../spec/schemas/) and packaged copies must match).
- Schemas enforce `additionalProperties: false`—never attach arbitrary undocumented fields.
- Record exact runtime name and version on every collection (`guard` refuses mismatched runtimes with exit `3`), and fail explicitly when a source format cannot supply required fields.
- Test adapter capabilities beyond fixture output directly against [K1–K14](../../spec/SPEC.md#14-collector-obligations-proved-by-the-adapter-kit-not-by-engine-cases) (exact selection, hook boundaries, ID stability across moves, concurrency, rechecks, and error paths).
