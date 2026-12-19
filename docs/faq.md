# FAQ

## Does my code leave the runner?

No. The Action downloads the signed feed and scans your files locally on the GitHub runner. For private repositories it also sends your licence key to the verification endpoint. Nothing else is transmitted.

## Where does the data come from?

Model retirement dates come from the official deprecation and lifecycle pages of OpenAI, Anthropic, Google, AWS Bedrock, Azure OpenAI, Mistral and Cohere. Each provider page is checked daily and entries are only published after two independent extraction passes agree exactly. Licence changes come from npm, PyPI and crates.io registry metadata and are detected deterministically by comparing normalised SPDX identifiers between consecutive versions.

## How quickly are new deprecations picked up?

Provider pages are checked every day. A change is normally in the feed within 24 hours of being published.

## Will it flag model names in comments or docs?

Yes, if the exact model ID appears in a scanned file type. That is usually what you want, since docs and examples drift too. Narrow the scan with `scan-path` if needed.

## Can it produce false positives?

Matching is exact and token based, so near misses like `gpt-4-32k-0613` are not reported as `gpt-4-32k`. Model IDs that are ordinary words, such as Cohere's `command`, are only reported when quoted and when the file also mentions the provider.

## Does it work with GitLab, Bitbucket or other CI?

The `tripwire-scan` CLI runs anywhere Node.js 22 or later is available. Annotations are GitHub specific, but the table output and exit code work everywhere.

## What does a licence change mean for me?

When a package moves from a permissive licence such as MIT or Apache-2.0 to copyleft or source-available terms such as AGPL-3.0, BUSL-1.1, SSPL-1.0 or Elastic-2.0, newer versions may not be usable under your current policy. Tripwire tells you which pinned versions are affected and the last version under the old licence.

## How do refunds work?

Full refund within 30 days of a payment, no questions asked. See [Billing](#billing).

## How do I contact support?

Email support@tripwireci.com. Replies usually arrive within a few hours.
