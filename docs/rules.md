# Rule codes

Every finding carries a rule code. Annotations link back to the matching section below.

| Code | Level | Meaning |
| --- | --- | --- |
| TW001 | error | Model is past its shutdown date. |
| TW002 | warning | Model shuts down within a warning window (90, 30 or 7 days by default). |
| TW003 | notice | Model has an announced shutdown beyond the warning windows. |
| TW101 | error | Pinned dependency is at or past a high or medium severity licence change. |
| TW102 | notice | Pinned dependency is past an informational licence change. |
| TW900 | error | Feed signature invalid or feed unavailable. Nothing was scanned. |
| TW901 | warning | Feed bundle is more than 7 days old. |
| TW910 | error | Private repository without a licence key. |
| TW911 | error | Licence key rejected. |

### TW001

The model ID appears in your code and the provider shutdown date is today or earlier. Calls to it will fail or already fail. The message names the replacement model when the provider lists one. Set `fail-on-shutdown: false` to report these as warnings instead.

### TW002

The shutdown date falls inside one of the `warn-days` windows. The message gives the exact number of days left, the window, and the replacement model.

### TW003

The model has an announced shutdown date further out than the largest warning window. Shown in the job summary only.

### TW101

A lockfile pins a version at or after the release where the licence changed, for example `MIT -> BUSL-1.1`. Severity in the feed is high when a permissive licence moves to copyleft, source-available or proprietary terms, and medium for other material changes. Set `fail-on-licence-flip: false` to report these as warnings.

### TW102

The licence changed but towards equally or more permissive terms, for example `MIT -> Apache-2.0`.

### TW900

The bundle signature did not verify against the pinned public key, or the bundle could not be downloaded. The Action stops before reading any data. See [Signature verification](#signature-verification).

### TW901

The bundle is older than 7 days. The feed is normally refreshed daily, so this usually means a cached or mirrored copy is out of date.

### TW910

The repository is private and no `licence-key` input was provided.

### TW911

The licence key is unknown, expired or revoked. If the licence API cannot be reached the check is skipped and the build is not blocked.

## Severity model

| Days until shutdown | Result |
| --- | --- |
| 0 or fewer | TW001 error |
| 1 to 7 | TW002 warning, 7-day window |
| 8 to 30 | TW002 warning, 30-day window |
| 31 to 90 | TW002 warning, 90-day window |
| more than 90 | TW003 notice |
