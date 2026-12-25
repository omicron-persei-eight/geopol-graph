---
name: secrets-review
description: Review Geopol Graph for leaked credentials and personal data before it is committed, pushed or open-sourced - API keys (Anthropic, Stripe, Auth0, AWS, GitHub...), private keys, passwords in connection strings, filled-in .env files, personal emails, home-directory paths, personal tenant domains and the git author email. Use when asked to check for secret or credential leaks, before a commit or push, when reviewing a diff or PR, or when a key may have been exposed.
---

# Secrets and personal-data review

This repo is public (AGPL-3.0), so anything committed is published, and deleting it later doesn't unpublish it. This review answers one question: **does anything git would commit expose a credential or a person?**

## Ground rules
- **Never print a secret.** Report `file:line`, the kind of secret and a redacted form (first 4 characters plus length), as the scanner does. Don't `cat` a `.env`, echo a matched line that holds a key, or paste a value into chat, a PR or an issue. Check `.env` by variable *names* only (`sed 's/=.*//' .env`).
- **Don't stage, commit, push or rewrite history** as part of a review. Report the problem and fix files in the working tree. Git changes are the committer's call.
- A finding is only closed when the value is gone from every file git would commit *and* from history. If it was ever pushed, it also needs rotating (see below).

## 1. Run the scanner
```bash
node .claude/skills/secrets-review/scan.mjs            # every committable file (tracked + untracked, not ignored)
node .claude/skills/secrets-review/scan.mjs --staged   # only lines added in the staged diff (pre-commit check)
node .claude/skills/secrets-review/scan.mjs --history  # every line ever added in any commit, plus author emails
```
It exits 1 on any HIGH finding.
- **HIGH** means a credential, or a file that must never be committed: `.env*` other than `.env.example`, `*.pem`, `*.key`, `id_rsa`, `credentials.json`, `.npmrc`.
- **WARN** means personal data or something that needs a human look: emails outside example/test/noreply domains, `C:\Users\<name>` or `/home/<name>` paths, personal tenant hosts like `dev-xxxx.us.auth0.com`, and a `git config user.email` that isn't a noreply address. <!-- secrets-allow: examples of what is flagged -->

Use `--history` before making the repo public or after any HIGH finding: removing a key from the tree leaves it in old commits.

If a match is known safe (a documented fake, for instance), add a `secrets-allow` comment on that line rather than loosening a rule. Before doing that, prefer obvious fakes: `@example.com`, `your-tenant.us.auth0.com`, `sk_test_xxx`.

## 2. Read what the regexes can't catch
Look through the diff (`git diff`, `git diff --cached`, or every untracked file for a first commit) for:
- **Config and fixtures with real data:** test files, seed data, backtest cases, sample JSON, recorded HTTP responses, logs and screenshots. Real names, emails, customer or Stripe IDs (`cus_`, `sub_`), Auth0 user IDs (`auth0|...`), IP addresses.
- **Docs and skills:** `README.md`, `.claude/skills/*`, code comments. Look for personal tenants, internal hostnames, real account IDs, other private projects, and anyone's name or email.
- **`.env.example`:** variable names and placeholders only. Every value is empty or an obvious placeholder.
- **`.gitignore` coverage:** confirm local-only data is ignored with `git check-ignore -v <path>`. That covers `.env`, `data/db.json`, `backtests/` and `.claude/*` apart from skills. A new kind of local file needs a new ignore rule.
- **Secrets in places other than files:** git author email (`git log --format='%ae' | sort -u`), branch and tag names, commit messages.

## 3. Fix
- **Value in code:** move it to `.env`, read it via `process.env.NAME`, and add the name, with no value, to `.env.example` and the README config table.
- **File that shouldn't be committed:** add it to `.gitignore`, then confirm with `git check-ignore -v`. If it's already tracked, `git rm --cached <file>` is needed. That's a git change, so tell the committer instead of running it.
- **Personal data in tests or docs:** replace it with `example.com` emails, `your-tenant` hosts and obviously fake IDs.
- **Git identity:** use a noreply address, `git config user.email <id>+<user>@users.noreply.github.com`. On GitHub, turn on "Keep my email addresses private" and "Block command line pushes that expose my email".

## 4. If a real credential was committed or pushed
1. **Rotate it first**, and treat it as compromised from the moment it was pushed. Rewriting history doesn't help once a remote, fork or cache has the old commit.
   - **Anthropic:** Console → API keys → delete and recreate.
   - **Stripe:** Dashboard → Developers → API keys → roll. For a webhook secret, roll it on the endpoint.
   - **Auth0:** Application → Settings → rotate the client secret.
   - **MongoDB:** change the user's password.
   - **GitHub:** revoke the token.
2. Update `.env` locally and in every deployment.
3. Only then consider removing it from history (`git filter-repo --replace-text`) and force-pushing. That's destructive and the committer must decide it.
4. Check the provider's logs for use of the old key.

## Report format
List findings most-severe first, as `file:line — kind — redacted value — fix`. End with what was scanned (mode and file count) and whether `--history` was run. "No findings" is a valid result, and says which modes were run.

## Maintaining the scanner
Rules live at the top of `scan.mjs` as `[level, name, regex, onlyFiles?]`. When adding a provider, add its key format and test it in a throwaway repo outside this one:
1. `git init` a temp directory.
2. Write a fake key built at runtime, e.g. `printf 'k="sk_live_%s"' $(head -c 30 /dev/urandom | base64 | tr -dc A-Za-z0-9)`, so no key-shaped string is ever committed here.
3. Run the scanner there.

Keep false positives low. A noisy scanner gets ignored.
