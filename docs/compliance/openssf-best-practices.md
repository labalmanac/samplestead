# OpenSSF Best Practices: self-assessment notes

The [OpenSSF Best Practices badge](https://www.bestpractices.dev) is a self-assessment that a maintainer fills in on that site. It cannot be claimed from inside the repository, so there is no badge in the README yet. These notes say where the evidence for each "passing" criterion is, so the form is quick to fill in. Once the project is registered, add the badge the site gives you to the top of the README.

| Area | Criterion | Where the evidence is | State |
|---|---|---|---|
| Basics | Describes what the software does, how to get it and how to give feedback | `README.md`, `CONTRIBUTING.md` | Met |
| Basics | Contribution process and requirements for acceptable contributions | `CONTRIBUTING.md` | Met |
| Basics | FLOSS license, in a standard location | `LICENSE` (MIT) | Met |
| Basics | Basic documentation and reference documentation of the interface | `README.md`, `samplestead --help`, `skills/samplestead/SKILL.md` | Met |
| Basics | Project site, repository and downloads over HTTPS | GitHub | Met |
| Change control | Public version-controlled repository with interim versions | GitHub. The repository has to be public for this to hold. | Depends on visibility |
| Change control | Unique version numbering, release notes | `package.json`, `CHANGELOG.md`. A tag `v<version>` starts the release workflow, which uses the changelog section as the release notes. See [releases](../releases.md). | Met once releases are tagged |
| Reporting | Bug-reporting process, with an archive | GitHub issues | Met |
| Reporting | Vulnerability report process, private channel, response within 14 days | `SECURITY.md`. Turn on "Private vulnerability reporting" in the repository's security settings. | Met once the setting is on |
| Quality | Working build system | `npm run build` | Met |
| Quality | Automated test suite, run with a documented command | `npm test`, `npm run test:e2e`, documented in `README.md` and `CONTRIBUTING.md` | Met |
| Quality | Policy that new functionality gets tests, and evidence that it is followed | `CONTRIBUTING.md`, coverage floor in `vitest.config.ts` | Met |
| Quality | Compiler warnings or a linter, addressed | TypeScript in strict mode: `npm run typecheck` runs in CI | Met |
| Security | Developers know secure design and common vulnerabilities | For the maintainers to answer | Open |
| Security | Good cryptographic practice: published algorithms, no home-made primitives, salted and iterated password hashes, secure random numbers | scrypt with a per-password salt, SHA-256, `crypto.randomBytes` (`src/server/auth.ts`, `src/server/audit.ts`). All from Node's built-in `crypto`. | Met |
| Security | Delivery secured against man-in-the-middle | HTTPS from GitHub. `package-lock.json` holds integrity hashes for every dependency. | Met |
| Security | No unpatched vulnerabilities of medium or higher severity known for more than 60 days | Dependabot is configured. At the time of writing `npm audit` reports open advisories in development and charting dependencies whose fixes are major upgrades. | Not met until those upgrades are done |
| Security | No leaked credentials in the repository | None are stored. The demo password is public by design. | Met |
| Analysis | Static analysis applied before release | TypeScript strict type checking. Adding CodeQL would strengthen this. | Partly |
| Analysis | Dynamic analysis | The end-to-end suite drives the real app in a browser, with injection attempts in record text. No fuzzing. | Partly |
