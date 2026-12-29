# Project security review — 2026-12-29

## Finding and cleanup

Git commits `b4c04ab` and `00b3f81` introduced an obfuscated JavaScript loader as root `init`, invoked it before `dev`, `build`, and `start`, and appended an obfuscated loader to `postcss.config.mjs`. These additions are unsafe to execute and were excluded by the cleanup merges, most recently `5fcd4c5`. They were not executed during this review. The working tree now has no `init` or `config.bat`, normal Next.js startup commands, and a plain Tailwind PostCSS configuration.

Removed the temporary copies retained during merge recovery, after matching their SHA-256 hashes. Removed the `config.bat` ignore rule added with the suspicious changes, so Git will show that filename if it reappears. Existing application work, including the new ERP report endpoint, was retained.

Evidence hashes, without retaining runnable payload copies:

| Original file | SHA-256 |
| --- | --- |
| `init` | `442f691dae93371c35957db80313939bfc8143ba410f7a6638cf263035199b26` |
| Injected `postcss.config.mjs` | `33b096390cf99af9419546f911013118137d41e66e34bec7cca3391e28da93d1` |
| Modified startup `package.json` | `530f364ee5a3412ab483d30fab6540dd17e08456e1a0960f321e7f0dced248d3` |

## Review scope

- Scanned project text files, ignored local files, installed dependency JavaScript, generated build output, release scripts, and backups for the observed loader signatures and related obfuscation patterns. The first broad scan inspected 31,506 files with no remaining matches. Counts change after dependency installation and rebuilding.
- Inspected npm startup/lifecycle commands, Next.js/PostCSS/ESLint configuration, the API proxy, Git execution settings, and active Git hooks. No unexpected execution hooks were found.
- Checked package-lock download provenance: all resolved downloads used `registry.npmjs.org`.
- Checked modified application icon headers for embedded script indicators; none were found.
- Read launch-agent metadata and common shell startup files for relevant persistence indicators. The two project launch agents point to the existing dispatch and Tally sheet workers; the checked metadata contained no suspicious download command. No matching shell startup indicator was found. This was a limited static check, not a full machine forensic investigation.
- Confirmed `.env`, `.env.local`, `init`, and `config.bat` are not tracked in the current index. No environment values were printed by this review.

## Dependency remediation

`npm audit --ignore-scripts` initially reported 11 affected packages: 2 critical, 8 moderate, and 1 low. Compatible updates were applied using `npm audit fix --ignore-scripts`, without forced major upgrades. This updated MongoDB and affected transitive dependencies in `package-lock.json`.

Reinstalled dependencies using `npm ci --ignore-scripts` to replace installed package files from the updated lockfile without executing install hooks. The clean installation audited 566 packages and reported **0 known vulnerabilities**. Dependency advisories describe known vulnerabilities; they do not certify that code is free of malware.

## Validation

- Production build passed after the clean dependency installation.
- Full test run: **2,144 passed, 5 skipped, 0 failed**. The first sandboxed attempt could not bind local test servers; the rerun with localhost access passed.
- Security checker and report API authentication tests: **16 passed**, including tests that the dedicated report key cannot access neighboring ERP/dispatch endpoints or submit POST requests. The report endpoint keeps its own bearer-key guard as well as the proxy guard.
- Lint passed for the changed JavaScript files. No live ERP writes, credential rotations, or deployment actions were performed.

## Check for reintroduction

After future pulls, before running application scripts, run:

```sh
node scripts/security-check.mjs --dependencies
```

The checker reads files without importing or executing them. It detects the observed loader identifiers, related obfuscation, reappearing root infection entry points, changed startup commands, and newly added lifecycle hooks. It excludes environment secrets and Git history, skips symlinks and files over 25 MB, and exits unsuccessfully if an indicator is found or the scan fails. This is a focused regression check, not a general antivirus engine. `npm run security:check` performs the same check without scanning dependencies/build output.

## Remaining incident response

Old commits and remote history still contain the unsafe additions. They are inert in Git storage but can return if an old commit is checked out or reverted. History was not rewritten, and changes were not pushed or deployed as part of this review. Review repository collaborators, access tokens, and the source of those commits before accepting further changes.

Whether the loader ran before cleanup, contacted an external host, or accessed credentials is not established by these checks. Treat credentials available to affected processes as potentially exposed if it ran. The credentials previously displayed from `.env.local` should also be rotated through their issuing services: MongoDB credentials, Anthropic and ERP API keys, Google OAuth secret, and the ERP session secret. Invalidate existing sessions when rotating the session secret. Replacement values must also be updated in deployed environments. No credentials were revoked or rotated during this review.

A project source scan cannot establish that the whole Mac or a deployed server is clean. If the loader was previously executed, perform a trusted endpoint malware scan and review affected deployment/build hosts before reusing credentials.
