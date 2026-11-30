# Security

## Reporting a vulnerability

Please report vulnerabilities privately through [GitHub security advisories](https://github.com/udondan/avanti/security/advisories/new), not in a public issue.

## Scope

avanti reads files from the sources in a config file (HTTP URLs, local paths, git repositories, GitHub, GitLab, Bitbucket, S3, AWS Secrets Manager, SSM and Vault) and writes them to local target paths.

### A config file can run code

Only use config files and sources you trust. A config file runs shell commands as the user who runs avanti:

- `exec:` sources, `exec` conditions and `on.write` hooks run while avanti computes the diff, also with `avanti diff` and before `pull` asks for confirmation.
- `on.beforeWrite`, `on.beforeCreate`, `on.beforeUpdate`, `on.create` and `on.update` hooks run after the confirmation.
- The template engines `ejs` and `eta` run JavaScript in the template.

A remote config (`--config github:...`) and a config that updates itself through `$self` can change these commands without a local edit. The `sha` field pins the content of a source, and `avanti lock` writes these values.

### Targets and elevated rights

Target paths must stay inside the working directory. Absolute targets need `--working-dir /`. Backups outside the working directory need `backup_roots`.

Entries with `sudo` are written by a privileged worker that runs through `sudo` as root or as the given user. avanti starts it only after you confirmed the changes. It copies the worker into a private temporary directory and runs it with a root-owned Node.js binary from a system path. `AVANTI_NODE_EXEC` skips that check, so set it only to a binary you trust.

### Credentials

avanti does not store credentials. It reads tokens from the environment, or from the `environment:` block of the config file: `GITHUB_TOKEN`, `GITLAB_TOKEN` or `GITLAB_PRIVATE_TOKEN`, `BITBUCKET_TOKEN` with `BITBUCKET_EMAIL`, `VAULT_TOKEN`, and the AWS credential chain. The `gh`, `glab`, `vault` and `git` CLIs use their own stored credentials.

With `--verbose`, avanti prints `exec:` commands after it has filled in the variables, so values of variables in those commands appear in the output. URLs are printed without user info and without known secret query parameters.

### History

avanti keeps a copy of every file it writes, and the original content of files it replaces, in `~/.config/avanti/` (or `$AVANTI_HISTORY_DIR`). This includes secrets fetched from Vault or AWS and the content of `sudo` targets that only root can read. The files are written with the default mode of your umask. Protect that directory like the files themselves.
