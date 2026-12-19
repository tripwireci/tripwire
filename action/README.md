# Tripwire Action

Fail CI before a model shutdown or a dependency licence change breaks production. Runs entirely on your runner.

```yaml
name: tripwire
on: [pull_request]
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: tripwireci/tripwire@v1
        with:
          # Only needed for private repositories:
          licence-key: ${{ secrets.TRIPWIRE_LICENCE_KEY }}
```

## What it does

1. Downloads the signed feed (`bundle.json` and `bundle.sig`) or reads it from `bundle-path`.
2. Verifies the Ed25519 signature with Node's built-in crypto before parsing anything. An invalid signature fails the job.
3. Scans source and config files for exact retired model IDs from OpenAI, Anthropic, Google, AWS Bedrock, Azure OpenAI, Mistral and Cohere.
4. Parses `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `requirements*.txt`, `pyproject.toml`, `poetry.lock` and `Cargo.lock` and checks pinned versions against recorded licence changes.
5. Writes annotations, a terminal table and a job summary.

| Situation | Result |
| --- | --- |
| Model past its shutdown date | error (TW001) |
| Shutdown within 7, 30 or 90 days | warning with days left and replacement (TW002) |
| Pinned version at or past a licence change | error or warning, `from -> to` licence (TW101) |

Full input reference and rule codes: https://tripwireci.com/docs/

## CLI

```sh
node dist/cli.js . --bundle-path ./bundle.json --public-key ./public-key.pem
```

## Licence

Apache-2.0
