# Tripwire

Fail CI before a model shutdown or a dependency licence change breaks production.

Tripwire is a GitHub Action backed by an Ed25519-signed data feed:

- **Model retirements** from the official deprecation pages of OpenAI, Anthropic, Google Gemini and Vertex, AWS Bedrock, Azure OpenAI, Mistral and Cohere.
- **Licence changes** between consecutive releases on npm, PyPI and crates.io, normalised to SPDX.

The Action downloads the signed bundle, verifies it, and scans source files and lockfiles on your own runner. Your code never leaves CI.

```yaml
- uses: actions/checkout@v4
- uses: tripwireci/tripwire@v1
```

Documentation: [docs/](docs/) or https://tripwireci.com/docs/

## Repository layout

| Path | Contents |
| --- | --- |
| `pipeline/` | Python data pipeline: deprecation watcher, deterministic licence scanner, bundle signer, support queue, heartbeat. |
| `action/` | TypeScript GitHub Action and `tripwire-scan` CLI (zero runtime dependencies). |
| `worker/` | Cloudflare Worker: licence verification, Stripe webhooks, feed delivery, inbound support mail. |
| `site/` | Static site generator for Cloudflare Pages (landing page, per-model and per-package pages, docs, RSS, sitemap). |
| `data/` | Published feed (`bundle.json`, `bundle.sig`, standalone JSON files, public key) and pipeline state. |
| `fixtures/` | Test fixture feed shared by all test suites. |
| `canary/` | Deliberately outdated sample repository used by end-to-end tests. |
| `ops/` | Cron entries and job scripts for the pipeline host. |
| `docs/` | Product documentation (also rendered into the site). |

## Development

Requirements: Python 3.13 with [uv](https://docs.astral.sh/uv/), Node.js 22.18 or later.

```sh
ops/bootstrap.sh          # venv, dependencies, dev signing key, seed bundle, build, all tests
```

Or step by step:

```sh
uv venv --python 3.13 .venv && uv sync
uv run pytest                                  # pipeline tests
npm install
npm run build                                  # action/dist and site/public
npm test                                       # action, worker and site tests
```

## Feed pipeline

| Job | Schedule (UTC) | Command |
| --- | --- | --- |
| Licence scan | 03:00 daily | `ops/run-daily-licences.sh` |
| Deprecation watch | 06:00 daily | `ops/run-daily-deprecations.sh` |
| Support queue | every 6 hours | `ops/run-support-triage.sh` |
| Publish | after each job | `ops/publish-bundle.sh` |

Deprecation entries are published only when two independent extraction passes over the same official page agree exactly. On any disagreement the previous verified entries are kept and the difference is logged. The licence scanner is fully deterministic.

A backup workflow in `.github/workflows/backup-pipeline.yml` checks the published heartbeat and runs the deterministic jobs if the primary schedule missed its window.

## Configuration

`config/tripwire.json` holds the production domain `tripwireci.com`. Override it with `TRIPWIRE_DOMAIN` or set individual values with `TRIPWIRE_SITE_URL`, `TRIPWIRE_API_URL`, `TRIPWIRE_SUPPORT_EMAIL`, `TRIPWIRE_CHECKOUT_SOLO`, and `TRIPWIRE_CHECKOUT_TEAM`.

## Licence

Apache-2.0. Copyright Tripwire Maintainers.

### Rebuilding licence history

Run `.venv/bin/python -m pipeline.licence_scanner --rebuild` from the repository root with registry access. This replaces the snapshot and recorded changes for the full watchlist. Review fetch warnings before running `.venv/bin/python -m pipeline.bundle_signer publish` and `.venv/bin/python -m pipeline.bundle_signer verify`. The first scan of legacy history rebuilds it automatically. Publication excludes legacy history until then.

npm and crates.io provide release histories. PyPI starts with the current release on a rebuild and records changes on subsequent scans. The signed bundle and deprecation feed list unverified providers in `seed_providers` and omit their seed rows and verification timestamps.
