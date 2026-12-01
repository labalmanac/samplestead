# Installation qualification (IQ) template

Shows that the intended version of samplestead is installed correctly on a host that meets its requirements. Fill in the blanks, record what you actually saw, and attach evidence (screenshots, command output). Change or add steps to fit your site.

This is a template. Running it does not by itself make an installation validated.

| | |
|---|---|
| Protocol id and version | |
| System name at your site | |
| samplestead version and commit | |
| Environment (test or production) | |
| Executed by, date | |
| Reviewed by, date | |

## Prerequisites

- An approved validation plan and requirements specification.
- A named system owner and a named administrator of the host.
- The release to install, obtained from the project repository at a tagged version.

## Steps

| Id | Step | Expected result | Actual result | Pass or fail | Initials, date |
|---|---|---|---|---|---|
| IQ-1 | Record the host: operating system and version, CPU, memory, free disk space, host name. | Recorded. Disk space is enough for the expected data and its backups. | | | |
| IQ-2 | Run `node --version`. | 22.13 or newer. | | | |
| IQ-3 | Record how the release was obtained (tag, commit hash) and compare the commit hash with the one published for the tag. | The hashes match. | | | |
| IQ-4 | Install the dependencies with `npm ci` and build with `npm run build`. Keep the output. | Both commands end without errors. `npm ci` installs exactly the versions in `package-lock.json`. | | | |
| IQ-5 | Generate the bill of materials with `npm run sbom` and file it with this protocol. | A CycloneDX file listing every dependency and version. | | | |
| IQ-6 | Run the automated tests on this host: `npm test`. Keep the output. | All tests pass. The output lists the tests of `test/compliance.test.ts` by requirement id. | | | |
| IQ-7 | Start the server on the intended data folder: `node dist/server/cli.js serve --data <folder>`. For an existing lab, take a backup first. | The server prints its version and the data folder. For an existing lab, the upgrade ends without errors. | | | |
| IQ-8 | Run `node dist/server/cli.js verify --data <folder>`. | Three lines: the audit log is intact, every signed record matches its signature, every attached file matches its fingerprint. A fourth line about anchors once one has been taken. Exit status 0. | | | |
| IQ-9 | Record who can read and write the data folder at operating system level. | Only the service account and the named administrators. | | | |
| IQ-10 | Record how the server is reached: listening address, the reverse proxy, the TLS certificate and its expiry, and that the server was started with `--https-only`. | The application is reachable only over HTTPS. A request over plain HTTP from another machine is refused or redirected. | | | |
| IQ-11 | Record the time source of the host and compare the host clock with a reference. | The clock is synchronised. The difference is within your limit. | | | |
| IQ-12 | Record the backup arrangement: how full backups are made (`samplestead backup --full`, or `SAMPLESTEAD_FULL_BACKUP_DIR` for one a day), how often, where the archives are copied to, and who can write there. | The database, the attachments and the anchor proofs are covered, and the copies are out of reach of ordinary users. | | | |
| IQ-13 | Check the latest full backup with `samplestead backup --verify <file>`, restore it to a separate folder with `samplestead restore <file> --data <folder>`, and run `verify` on that folder. | The backup is reported as good and the restored lab verifies. | | | |
| IQ-14 | Create the first admin account, then the named accounts for the people who will run the OQ. Record the accounts and roles. | Accounts exist as listed. No shared accounts. | | | |
| IQ-15 | Record the language model setting (Settings, Language model): none, a local model, or a hosted provider. | As decided in the validation plan. | | | |
| IQ-16 | Record the settings under Settings, People, Sign-in and approvals: minutes without activity before sign-out, and whether entries must follow approved protocol versions. | As decided in the validation plan. | | | |
| IQ-17 | Record the settings under Settings, People, Anchoring the history: the OpenTimestamps calendar and the RFC 3161 timestamp authority, or that both are empty. Where one is set, record that the host may reach it, and where the proof files in `<folder>/anchors` are copied to. | As decided in the validation plan. Copies of the proofs are kept where people who administer the host cannot write. | | | |

## Deviations

| No. | Step | What happened | Assessment | Resolution | Closed by, date |
|---|---|---|---|---|---|
| | | | | | |

## Conclusion

| | |
|---|---|
| All steps passed or all deviations closed | Yes / No |
| Released for operational qualification | Yes / No |
| Approved by (name, role), date | |
