# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository ("Security" tab → "Report a vulnerability"). Do not open a public issue.

Include the version (`tabane --version`), your platform, and the steps to reproduce. Never include
real keys, ledger files or logs; synthetic examples are enough.

We aim to acknowledge reports within 7 days and to publish a fix or mitigation within 30 days.

## Supported versions

Only the latest released version receives security fixes.

## What tabane protects

The threat model is in [docs/threat-model.md](docs/threat-model.md). In short:

- By default, ledger files are encrypted with age before they leave a machine, and storage providers
  see machine names, months and file sizes only. Encryption can be turned off
  (`encryption.enabled: false`); then the storage holds plaintext ledgers.
- Each machine holds only its own key and the dashboard's public key.
- tabane sends nothing to any server of its own. Network traffic goes only to the storage you
  configured (git, rclone), to APIs you enabled (OpenRouter) and to notification channels you enabled
  (webhook, Slack). Notifications are off by default.
- The dashboard HTML that `tabane build` writes is decrypted plaintext. Keep it private.
- Stored account labels are user-configured pseudonyms. The ledger omits provider account identifiers, prompts, file paths, project names and host names.
- tabane trusts anyone who can write to the shared storage: such a writer can add or replace ledger
  files under any machine name, or make the dashboard run out of memory. It cannot make tabane run
  code. Control who can write to the storage.
- Executables you configure (the agmsg send script, the herdr binary) run with your rights. Keep them
  where only you can write, never inside the shared storage folder.
- Run `pnpm check` and `pnpm audit` against the lockfile before releasing a build.
