# Threat model

## Assets

1. **Usage data**: daily token counts per machine, source and model; rate-limit observations; costs.
   Not secret in the way a password is, but it reveals working patterns and which tools you use.
2. **Keys**: the dashboard's age identity (reads everything) and each machine's age identity (reads
   that machine's own files).
3. **Credentials** of optional sources: an OpenRouter API key or management key, a webhook URL, or a Slack bot token.
4. **The machines themselves**: tabane runs on them and reads their AI CLI logs.

## What never leaves a machine

The ledger format has fields for dates, source ids, model names, token counts, costs and limit
observations, machine pseudonyms, collection timestamps and confirmed account pseudonyms. The ledger
omits prompts, responses, log paths, host names, session ids and provider account ids. The optional
herdr integration sends workspace labels to the dashboard via encrypted month files. The local
mode-600 cache holds session IDs and labels. `tabane preview` omits workspace totals and prints the
remaining planned ledger changes as plaintext.

## Threats and mitigations

| Threat                                                                     | Mitigation                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The storage account (GitHub, Google Drive, OneDrive, a NAS) is compromised | With default encryption, age protects file contents. The storage provider can see env names, months and file sizes. Use pseudonyms for env names.                                                                                                                                                                        |
| One machine is compromised                                                 | It holds its own identity and the dashboard's public key: it can read its own history, not other machines'.                                                                                                                                                                                                              |
| A compromised machine writes into another machine's folder                 | **Not mitigated yet.** Anyone who can write to the storage and knows the dashboard's public key can add or replace month files under any machine name, including old copies. The path check only rejects files whose content contradicts their location. The dashboard trusts the provenance of files in shared storage. |
| Someone with write access to storage tries to run code on your machines    | No code or source definition is ever loaded from storage: plugins and declarative definitions inside the storage folder are refused, and the collector is installed from a package built from reviewed Git source.                                                                                                       |
| A malicious ledger file attacks the dashboard                              | Files are size-limited, schema-parsed (prototype keys dropped, dates and times validated) and every string is HTML-escaped. One render reads at most 100 machine folders and 240 months each. The page has a strict Content-Security-Policy (the only script is allowed by hash) and loads nothing external.             |
| A web page talks to `tabane serve`                                         | The server binds 127.0.0.1, answers only `GET /` with the random token it printed at start, and rejects requests whose Host header is not 127.0.0.1 or localhost (DNS rebinding).                                                                                                                                        |
| Keys or notification credentials leak through file permissions             | Key, config, state and output files are created with mode 600 and directories, including the machine folders in storage, with 700. On POSIX, tabane rejects key, webhook URL and bot token files that other users can access.                                                                                            |
| Credentials leak through errors or logs                                    | Error messages never contain credentials, response bodies or file contents (tests check this). They may name local file paths, which stay on the machine.                                                                                                                                                                |
| Personal e-mail addresses end up in git history                            | The git backend commits as `tabane-<env>@users.noreply.invalid`: it sets the user, author and committer identity on the command line (overriding any gitconfig) and removes `GIT_AUTHOR_*`, `GIT_COMMITTER_*` and `EMAIL` from the git environment.                                                                      |
| Switching from plain to encrypted files leaves plaintext behind            | Writing an encrypted month removes the plain file of the same month locally, in git and on rclone remotes. Earlier plaintext stays in git history and in a sync provider's file versions: rewrite the history (for example with git filter-repo) and delete old versions if that matters to you.                         |
| A dependency is hijacked                                                   | The CLI bundles age-encryption and Zod from the lockfile. The packed CLI installs without fetching dependencies. CI actions are pinned by commit SHA and CI has read-only repository access. Planned before the first release: npm provenance on releases.                                                               |
| A source hangs or misbehaves                                               | Each source has a timeout; a failure is reported and the source keeps its recorded history. Plugin output is parsed like any untrusted input.                                                                                                                                                                            |
| Free-text model names reveal paths or addresses (local models, gateways)   | Before anything is stored, model names that do not look like a vendor id (letters, digits, `. _ : + -`, at most one `/`) are replaced with `unknown`.                                                                                                                                                                    |
| Another user on the same machine reads the dashboard                       | `tabane serve` requires the per-start token; files are private to your user.                                                                                                                                                                                                                                             |
| Telemetry                                                                  | There is none.                                                                                                                                                                                                                                                                                                           |

## Out of scope

- A local attacker with your user account: they can read your keys and your AI CLI logs directly.
- Who else can read the storage folder itself: set its permissions (or the sync provider's sharing) yourself.
- Plugins you install: a plugin runs with your rights. Only install plugins you have read.
- Availability of your storage provider.
