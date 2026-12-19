# Getting started

Tripwire is a GitHub Action that fails CI before a model shutdown or a dependency licence change breaks production. It is backed by a signed data feed that covers official model retirement dates from seven providers (OpenAI, Anthropic, Google Gemini and Vertex, AWS Bedrock, Azure OpenAI, Mistral and Cohere) and licence changes on npm, PyPI and crates.io.

## Add the Action

Create `.github/workflows/tripwire.yml`:

```yaml
name: tripwire
on:
  pull_request:
  schedule:
    - cron: '0 7 * * 1'
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: tripwireci/tripwire@v1
```

Public repositories need no key. For private repositories see [Private repositories](#private-repositories).

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `licence-key` | empty | Licence key for private repositories. |
| `bundle-url` | `https://api.tripwireci.com/feed/bundle.json` | Signed feed location. The signature is read from the same path with `.sig`. |
| `bundle-path` | empty | Local `bundle.json` (with `bundle.sig` beside it) for offline or air-gapped runs. |
| `public-key` | embedded | Ed25519 public key, PEM or 64 hex characters. |
| `api-url` | `https://api.tripwireci.com` | Licence verification API. |
| `warn-days` | `90,30,7` | Warning windows in days before a shutdown. |
| `fail-on-shutdown` | `true` | Fail when a referenced model is past its shutdown date. |
| `fail-on-licence-flip` | `true` | Fail when a pinned version is at or past a high or medium licence change. |
| `scan-path` | `.` | Directory to scan. |
| `docs-base-url` | `https://tripwireci.com` | Base URL for links in annotations. |

## Outputs

| Output | Description |
| --- | --- |
| `errors` | Number of error findings. |
| `warnings` | Number of warning findings. |
| `findings` | Total findings including notices. |

## What gets scanned

Source and configuration files (`.ts`, `.tsx`, `.js`, `.jsx`, `.py`, `.go`, `.rs`, `.java`, `.rb`, `.yaml`, `.yml`, `.json`, `.toml`, `.env.example` and similar) are matched against exact retired model IDs. Matching is token based, so `gpt-4-32k` does not match `gpt-4-32k-0613` or `my_gpt-4-32k_backup`. Directories such as `node_modules`, `.git`, `dist`, `build` and `vendor` are skipped.

Lockfiles and manifests are parsed for pinned versions: `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `requirements*.txt`, `pyproject.toml`, `poetry.lock` and `Cargo.lock`.

## Local CLI

The same scanner ships as `tripwire-scan`:

```sh
npx tripwire-scan . --today 2026-01-01
tripwire-scan ./service --bundle-path ./bundle.json --public-key ./public-key.pem
```

The exit code is `1` when there are error findings and `0` otherwise.
