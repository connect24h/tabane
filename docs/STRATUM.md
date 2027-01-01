# Share results from independent environments

Each environment runs its own tasks. Use the [storage guide](SETUP.md) to connect a private Git ledger, synced folder or rclone remote. Use a unique environment alias, the same time zone and the dashboard public recipient on each writer. Keep private keys and task databases local.

Install the [tabane-work integration](https://github.com/connect24h/tabane-work/blob/main/docs/STRATUM.md). Upgrade readers before enabling traces. Older readers reject the optional trace field.

For project counts, review project IDs first, then run the pipeline in Bash.

```bash
set -o pipefail
tabane-work results --json --counts-only
tabane-work results --json --counts-only | tabane work-results publish
```

To include session metrics, use `tabane-stratum-sync publish` instead. This runs the equivalent of the following commands in a private temporary directory and discards the temporary files.

```bash
umask 077
set -o pipefail
tabane-stratum --share metrics.json > report.json
tabane-work results --json --counts-only | tabane work-results publish --trace-file metrics.json
```

The encrypted snapshot includes task IDs, agent and review identifiers, timestamps, durations, token counts, tool and event counts, errors and anomaly counts. This flow excludes task names, descriptions and raw logs. Each publication replaces the environment's current snapshot in work/. Counts-only publication removes trace data from the current snapshot. Git history retains earlier ciphertext.

### Identify tasks across environments

Keep the existing tabane `env` as the stable ID. On first setup, omit `--env` to generate an ID. Initialize each writer separately. Reusing an ID overwrites the same snapshot. Set an optional shared label with `--display-name` or edit only the top-level `displayName` in tabane's config.json. Publish again and refresh the dashboard.

With all environments selected, search Stratum for `#12` to see both `east:12` and `west:12`. Search for `west:12` to isolate one task. Its URL ends in `#task-west:12` and its CSV key is `taskKey`.

Upgrade both reader tools first. Only run `tabane-stratum-sync publish --share-task-text` after reviewing local titles and description excerpts for sensitive content. This includes previews for traced tasks in encrypted storage, decrypted exports and HTML. A normal publication replaces the latest snapshot without previews. Previous ciphertext and generated files persist.

On the dashboard host, run `tabane-stratum-sync dashboard`. The three private pages default to `~/.local/state/tabane/views` and respect XDG_STATE_HOME or TABANE_VIEW_DIR. Authenticate all pages. Never commit plaintext exports or generated HTML. The index shows local trace totals and shared project counts. The board provides read-only comparisons and local controls. The explorer separates identical task numbers by environment.

Use `tabane work-results export` to sync and decrypt summaries to stdout. Pipe it into a trusted local consumer. Verify the recipient, storage, sync warnings and last publication if a writer is missing. A second counts-only timer can overwrite session data. The reader accepts up to 64 environment files of 4 MiB each.

## Example dashboard

The screenshots use synthetic data. Project totals span environments. The session summary covers the local environment.

![Project totals](images/results.ja.png)

![Local session counts](images/stratum-summary.ja.png)
