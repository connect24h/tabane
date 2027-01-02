# One dashboard for three development environments

[日本語](SETUP.ja.md) · [Installation](../README.md#install)

In this example, a desktop, a laptop and a development VM share an encrypted ledger. Each runs its own workers and stores tasks locally. The screenshots show synthetic usage and project results in Japanese.

```mermaid
flowchart LR
  A[studio] --> L
  B[laptop] --> L
  C[build-vm] --> L
  L["Encrypted ledger<br/>Private GitHub / Google Drive / OneDrive"] --> D["studio<br/>tabane build"]
  D --> R["Quota by account"]
  D --> T["Outcomes by project"]
```

![Three environments and their remaining quota](images/overview.ja.png)

## Choose one destination on the dashboard host

The commands below use Bash. If you already have a configuration, run `tabane doctor` and skip initialization. Keep private keys, local configuration, task databases and generated HTML outside synced directories.

### GitHub

Create a dedicated **private** repository with a README on main. Give each environment SSH read and write access. Replace OWNER below. Never use a source repository for the ledger. The CLI does not clone it or check its visibility.

```sh
git clone --branch main git@github.com:OWNER/tabane-ledger.git "$HOME/tabane-ledger"
git -C "$HOME/tabane-ledger" ls-remote --exit-code origin refs/heads/main
tabane init --env studio --storage git --path "$HOME/tabane-ledger" --branch main --time-zone UTC
```

### Google Drive or OneDrive desktop sync

Use a dedicated local folder available offline. Replace the example path with the actual synced directory. Google Docs documents and share URLs are unsupported.

```sh
SYNC="$HOME/Google Drive"
# SYNC="$HOME/OneDrive"
test -d "$SYNC" && tabane init --env studio --storage folder --path "$SYNC/tabane-ledger" --time-zone UTC
```

### Google Drive or OneDrive without a desktop client

Set up a remote named cloud using [Google Drive](https://rclone.org/drive/) or [OneDrive](https://rclone.org/onedrive/). For servers, see [headless setup](https://rclone.org/remote_setup/). Keep the staging directory local and use the same cloud folder in every environment.

```sh
rclone config
rclone mkdir cloud:tabane-ledger
rclone lsd cloud:tabane-ledger
tabane init --env studio --storage rclone --remote cloud:tabane-ledger --path "$HOME/tabane-staging" --time-zone UTC
```

## Add the other environments

Prepare the same storage in each environment. Repeat the chosen init command with a unique environment alias and the same time zone. Append `--dashboard-key PUBLIC_KEY` using only the **Dashboard public key** printed on the first environment. For example, after cloning the ledger on the laptop, run the following command with the actual recipient.

```sh
tabane init --env laptop --storage git --path "$HOME/tabane-ledger" --branch main --dashboard-key PUBLIC_KEY --time-zone UTC
```

Use matching account labels across environments sharing a subscription. Supply flags such as `--account codex=team` for unattended setup.

## Verify collection and optional task results

On each environment run `tabane doctor` and `tabane preview`. Neither verifies remote write access. Confirm the destination and contents before running `tabane collect`. After sync, run `tabane build -o "$HOME/tabane-report.html"` on studio and check that all three locations appear.

A display-only host does not need copies of the development repositories.
On each development environment, [install tabane-work](https://github.com/connect24h/tabane-work/blob/main/docs/STRATUM.md) and [register the existing Git checkout](https://github.com/connect24h/tabane-work/blob/main/docs/PROJECTS.md).
Use matching project IDs to group results. Run `tabane-work project list` and review the IDs before publishing.

For session metrics, use `tabane-stratum-sync publish` in place of the counts-only upload below. A subsequent counts-only upload replaces that environment's latest metrics.

```sh
tabane-work results --json --counts-only
tabane-work results --json --counts-only | tabane work-results publish
```

Build the dashboard again. The synthetic example below omits `--counts-only` to include recent titles. Tasks remain local. Use `tabane-work board` on the originating environment for live details.

![Project outcomes by environment](images/results.ja.png)

For missing data, verify origin, branch and SSH write access, desktop sync status or `rclone lsd cloud:tabane-ledger/data`. Check the dashboard recipient before changing keys. See [operations](OPERATIONS.md) for quota sources. To exercise all three storage paths locally on Linux with Git and rclone, run `pnpm build && node scripts/smoke-storage.mjs` from source.
