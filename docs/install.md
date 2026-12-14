# Install Cupel

<p class="lead">Install <code>@vibernt/cupel</code> from npm, install offline from a GitHub Release tarball, or run directly from a source checkout. Cupel has zero runtime dependencies and makes zero network calls during default runs.</p>

<div class="meta-bar">
  <span class="badge badge-core">CLI v0.11.0</span>
  <span class="badge badge-core">Python collector v0.5.0</span>
  <span class="badge">MIT license</span>
  <span class="badge">npm: @vibernt/cupel</span>
</div>

Cupel **0.11.0** source is [MIT-licensed](../LICENSE) at
[Vibernt/cupel](https://github.com/Vibernt/cupel). The Node CLI (`@vibernt/cupel`)
is published publicly on npm with OIDC provenance; the Python collector wheel
(`vibernt-cupel`) stays on GitHub Releases (PyPI remains unpublished). The
[support matrix](support.md) defines all seven Core runtimes (JS/TS, Python, Rust,
Go, Ruby Minitest, Dart & Flutter, and Cloudflare workerd) and their exact platform
boundaries. Installing a package does not expand that contract.

## Prerequisites

| Requirement | Needed for | Notes |
| --- | --- | --- |
| **Node 22+** | CLI, engine, and MCP server | Required for all projects (tested on Node 22.23.3 and 26.7.0+). |
| **Git** | `guard --base`, `diff`, `check --base` | Used for clean baseline archives and changed-line diffs. |
| **Project runner & deps** | Target project tests | Prepared by you before running Cupel; Cupel never installs them. |
| **Python 3.12+ & pytest** | Python projects only | Plus the offline `vibernt-cupel` wheel in the same `python3` environment. |

See each [runner guide](README.md#core-runners-77) for exact tested versions, source and
transform restrictions. Collection executes project tests and configured commands;
Cupel's offline runtime does not constrain their side effects.

## Option 1: Install from npm (recommended)

```sh
npm install -g @vibernt/cupel
cupel --version   # 0.11.0
```

Or invoke without a global install:

```sh
npx @vibernt/cupel doctor
```

## Option 2: Install offline from a release tarball

Download `vibernt-cupel-0.11.0.tgz` from [GitHub Releases](https://github.com/Vibernt/cupel/releases/tag/v0.11.0), check its SHA-256 digest from the release notes (or [CHANGELOG.md](../CHANGELOG.md)), and install offline:

```sh
npm install --offline --ignore-scripts --no-audit --no-fund \
  --prefix ~/.cupel ./vibernt-cupel-0.11.0.tgz
alias cupel=~/.cupel/node_modules/.bin/cupel
cupel --version
```

## Option 3: Pack and install from a checkout

From the Cupel repository root, pack and install the current source into a separate local prefix:

```sh
CUPEL_REPO="$PWD"
mkdir -p .scratch/local-package
npm pack --offline --ignore-scripts ./packages/cupel \
  --pack-destination .scratch/local-package
npm install --offline --ignore-scripts --no-audit --no-fund \
  --prefix .scratch/local-install \
  .scratch/local-package/vibernt-cupel-0.11.0.tgz
CUPEL="$CUPEL_REPO/.scratch/local-install/node_modules/.bin/cupel"
"$CUPEL" --version
"$CUPEL" --help
```

This is a local file installation, not a registry install. The archive includes
the CLI, engine, schemas, Go mutation helper, checked-in Ruby runtime, Dart helper,
and copies of the root MIT `LICENSE` and `NOTICE`. Parity tests check the legal
files and bundled Ruby paths/bytes against their canonical repository copies.

## Option 3: Run the source CLI directly

From the Cupel checkout root (no JS build step or dependency install required):

```sh
CUPEL_REPO="$PWD"
node "$CUPEL_REPO/packages/cupel/bin/cupel.mjs" --help
```

From any target project, invoke that absolute source entry point for `init`, `doctor`, `report`, `diff`, `guard`, or `mcp`. For source Python development, expose the collector on `PYTHONPATH`:

```sh
export PYTHONPATH="$CUPEL_REPO/packages/cupel-py/src${PYTHONPATH:+:$PYTHONPATH}"
python3 -m vibernt_cupel --help
```

## Python collector wheel (offline)

Each GitHub release carries the Python collector wheel beside the npm archive, with both SHA-256 values in the release notes, which also name the matching collector version (**0.11.0** pairs with collector **0.5.0**). Verify the digest, then install offline with no build tools:

```sh
echo "<sha256 from the release notes>  vibernt_cupel-0.5.0-py3-none-any.whl" | shasum -a 256 -c
python3 -m pip --isolated --disable-pip-version-check install --no-index --no-deps vibernt_cupel-0.5.0-py3-none-any.whl
```

### Building the wheel from source

Use an existing Python **3.12+** environment with `pytest`, `pip`, and the pinned build backend **setuptools 80.9.0** already prepared. Cupel does not download or substitute build tools.

```sh
python3 -c 'import sys; from importlib.metadata import version; assert sys.version_info >= (3, 12); assert version("setuptools") == "80.9.0"; import pytest'
mkdir -p .scratch/local-package
python3 -m pip --isolated --disable-pip-version-check wheel --no-index \
  --no-build-isolation --no-deps --wheel-dir .scratch/local-package \
  "$CUPEL_REPO/packages/cupel-py"
python3 -m pip --isolated --disable-pip-version-check install --no-index --no-deps \
  "$CUPEL_REPO/.scratch/local-package/vibernt_cupel-0.5.0-py3-none-any.whl"
python3 -m vibernt_cupel --help
```

Put that environment's `bin` first on `PATH` when invoking the npm CLI or MCP (or configure `runners.pytest.collector` in `cupel.json`); Cupel launches `python3`. The wheel declares Python 3.12+, carries `Private :: Do Not Upload`, and includes the root `LICENSE` and `NOTICE`. Current installed acceptance used Python **3.14.8** / pytest **9.1.1**; other exact combinations are unverified.

## Verify an installed artifact

<div class="callout callout-info">
  <strong>For maintainers and release verification</strong>
  Run <code>node --test scripts/package-smoke.test.mjs</code> to pack the npm archive, install offline, and exercise CLI/MCP plus runner fixtures. Missing integrations report as blocked/skipped rather than passing; see <a href="development.html#installed-artifact-gates">installed artifact gates</a> for required gate flags.
</div>

Each smoke invocation preserves its artifacts and results in a fresh `.scratch/package-smoke/run-*/`. Manual `.scratch/local-package` builds are separate. Historical accepted handoffs under `.scratch/private-candidate/` record exact hashes, tool versions, and provenance; see [Workflow: review & guard](private-use.md#artifact-provenance).
