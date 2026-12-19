# Private repositories

Public repositories use Tripwire free with no key. Private repositories need a Solo or Team licence key.

## Add your key

1. Subscribe from the [pricing section](https://tripwireci.com/#pricing). Your key (it starts with `tw_live_`) arrives by email straight away.
2. Add it as a repository or organisation secret named `TRIPWIRE_LICENCE_KEY`.
3. Pass it to the Action:

```yaml
      - uses: tripwireci/tripwire@v1
        with:
          licence-key: ${{ secrets.TRIPWIRE_LICENCE_KEY }}
```

## How the key is checked

The Action calls `GET https://api.tripwireci.com/verify?key=<key>` once per run. The response contains `valid`, `plan`, `status`, `expires_at` and `repo_limit`. No repository content, file names or findings are sent.

If the API cannot be reached, the check is skipped and the scan continues. Offline runs that use `bundle-path` skip the check entirely.

## Plans

| Plan | Private repositories | Extras |
| --- | --- | --- |
| Free Public | none (public only) | Full feed, annotations, job summary |
| Solo | up to 10 | Email support |
| Team | up to 50 | Raw JSON feed API, priority email support |

## Lost or leaked key

Reply to your welcome email or write to support@tripwireci.com from the address you subscribed with and we will issue a replacement and revoke the old key.
