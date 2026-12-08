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

- Ledger files are encrypted with age before they leave a machine. Storage providers see machine
  names, months and file sizes only.
- Each machine holds only its own key and the dashboard's public key.
- tabane sends nothing to any server of its own. The only network traffic is to the storage you
  configured (git, rclone) and to APIs you enabled (OpenRouter).
- Stored account labels are user-configured pseudonyms. The ledger omits provider account identifiers, prompts, file paths, project names and host names.
- A writer to the shared storage can replace ledger files. Control write access to the ledger and keep decrypted dashboards private.
- Run `pnpm check` and `pnpm audit` against the lockfile before releasing a build.
