# Changelog

Changes that matter to someone running samplestead. Dates are release dates.

## 0.8.0 (2026-12-01)

Releases that can be checked, a documentation site and how to cite samplestead.

### Added

- **Signed releases.** A release is now built by a workflow when a version tag is pushed. It carries the package, a CycloneDX bill of materials, checksums, and attestations of where the package was built and what it contains, signed through Sigstore. [docs/releases.md](docs/releases.md) says how to check a download. No release has been made this way yet.
- **A documentation site**, built from the README and `docs/` with `npm run docs:build`.
- **How to cite samplestead**: [docs/citing.md](docs/citing.md), with the steps for a DOI through Zenodo, and a draft paper in `paper/`.

## 0.7.0 (2026-12-01)

Lab workflow records: equipment, training, deviations, change control and instrument files. As before, nothing here makes a claim about any regulation: see [docs/compliance](docs/compliance/README.md).

### Added

- **Equipment.** A record per instrument with a code, a status and schedules for calibration, verification and maintenance. Each instrument has a log that cannot be edited. Logging work against a schedule moves its due date on by the interval. A failed calibration or verification takes the instrument out of service. The Today page lists what is due within 30 days and what is overdue.
- **Equipment on entries.** A notebook entry names the equipment it used. The link is part of what the entry's signature covers. An instrument that is out of service cannot be named in a new entry.
- **Training records.** An admin records that a person was trained on a protocol, and signs it. A record has an optional expiry date, is never edited, and can be withdrawn with a reason. The Training page shows who is trained on the current version of each protocol.
- **Deviations with corrective and preventive actions.** Anyone raises a deviation and points it at an entry, an instrument, a protocol or a sample. Actions have an owner, a due date and a written outcome. An admin closes a deviation by signing, once it has a root cause and no open action. A closed deviation is write-protected in the database.
- **Change control for protocols.** A change request holds the reason, the impact and the proposed text. An admin other than the person who asked approves it by signing, and the approval writes the proposed text as the next version, approved. A change request can say that people have to be trained again.
- **Instrument files on entries.** "Add instrument file" on an entry attaches a plate reader export unchanged and reads every plate grid in it, with the settings lines around them, into a result set that points at the entry, the file and the instrument. A plate layout can be given with it.
- **Three rules an admin can switch on** (Settings, People, Sign-in and approvals), all off by default: a protocol changes only through an approved change request, an entry that follows a protocol is written, locked and reviewed only by people with current training on it, and an entry names only equipment whose calibration is not overdue.
- The assistant can read the new tables, the JSON export includes them, and `samplestead verify` checks the new signatures with the others.

### Worth knowing before you upgrade

- The database moves to schema version 7 on first start. Take a backup first. The upgrade adds tables, adds one column each to protocol versions and result sets, and rebuilds the signature table to accept the new kinds of record. Existing signatures are carried over unchanged.
- The demo lab now has four instruments, training records, two deviations and an open change request.
- Calibration certificates are not uploaded to the equipment record. Attach the file to a notebook entry, sign it there, and point the log entry at that entry.

## 0.6.0 (2026-12-01)

Running it for a lab: Docker, backups that are checked, single sign-on, a described API and open-format exports. The guides are in [docs/admin](docs/admin/README.md). As before, nothing here makes a claim about any regulation: see [docs/compliance](docs/compliance/README.md).

### Added

- **Full backups.** `samplestead backup --full` writes the database, every attached file and every anchor proof into one plain tar archive, with a manifest that holds the SHA-256 of each file and the newest hash of the audit trail. The archive is read back and checked as soon as it is written. `samplestead backup --verify FILE` checks any archive without a lab. Settings, Export and backup, offers the same archive as a download.
- **Restore.** `samplestead restore FILE --data DIR` checks the archive first: every file against the manifest, the audit trail from its first entry, where the trail ends, every signature, every attached file and every anchor. An archive that fails restores nothing. A restored lab gets one new audit entry that records the restore, and sessions from before the backup are ended. An existing lab is only replaced with `--force`, and is then moved aside, not deleted.
- **A daily full backup.** With `SAMPLESTEAD_FULL_BACKUP_DIR` set, the server writes and checks one full backup a day in that folder and keeps the newest `SAMPLESTEAD_FULL_BACKUP_KEEP` (default 7).
- **Docker.** `docker compose up -d` starts a lab with its data in a volume and a daily full backup in `./backups`. The image runs as an unprivileged user, has a health check, and takes any samplestead command (`backup`, `restore`, `verify`, `export`). A workflow builds and tries the image for amd64 and arm64 on every pull request and pushes it to the GitHub container registry on a release.
- **Single sign-on with OpenID Connect**, optional and off by default (Settings, People, Single sign-on, or `SAMPLESTEAD_OIDC_*`). The authorization code flow with PKCE. The ID token's signature, issuer, audience, expiry and nonce are checked. By default only people who already have an account get in. Creating accounts on first sign-in and a list of allowed email domains are settings. Sign-ins and refusals are written to the audit trail.
- **A description of the HTTP API.** `GET /api/openapi.json` is an OpenAPI 3.1 document of every route, and `GET /api/docs` is the same as a page. `GET /api/health` is for health checks.
- **An open-format export.** `samplestead export --format crate` (or `folder`), and a button in Settings: an RO-Crate 1.1 with every table as CSV, a Frictionless data package that describes the tables and their keys, entries and protocol versions as Markdown, the attached files, and the anchor proofs.
- `SAMPLESTEAD_HTTPS_ONLY=1` does what `--https-only` does, for containers. `SAMPLESTEAD_PUBLIC_URL` tells the server the address people use for it.

### Changed

- The Docker compose file keeps the lab in a named volume (`samplestead-data`) instead of the folder `./samplestead-data`. If you ran the earlier compose file and want to keep using that folder, change the volume line back to `./samplestead-data:/data`. The container now makes a folder mounted from the host writable for the user it runs as, which the earlier image did not.
- Signing a record with an account that has no password answers "This account has no password yet" instead of counting a wrong password.

### Worth knowing before you upgrade

- The database moves to schema version 6 on first start. Take a backup first. The upgrade adds one table for single sign-on identities and changes no existing record.
- Single sign-on does not replace the password at signing. A person whose account was made by single sign-on sets a password under Settings, Your account, before they can lock, review or approve.
- A full backup holds everything, including password hashes and a saved model key, and is not encrypted. Keep it as safe as the data folder.
- Single sign-on has been tested against a stand-in identity provider, not against a real one. Try it on a test lab first.
- The API description covers requests. Responses are not described field by field yet.

## 0.5.0 (2026-11-30)

Anchoring of the audit trail. As before, nothing here makes a claim about any regulation: see [docs/compliance](docs/compliance/README.md).

### Added

- **Anchors for the audit trail.** The audit trail is a hash chain, so the hash of its newest entry stands for every entry before it. samplestead can now send that one hash to a timestamping service and keep the proof that comes back. A trail that is rewritten later cannot match a proof that was made earlier, which covers the case the hash chain alone cannot: someone who replaces the database file and rebuilds the chain.
- **Two kinds of anchor**, each off until an admin gives an address under Settings, People, Anchoring the history:
  - **OpenTimestamps**, which commits the hash to the Bitcoin block chain through a public calendar server. No wallet, coins or fees are involved. The proof is a standard `.ots` file.
  - **RFC 3161**, a signed timestamp from a timestamp authority of your choice. The proof is a standard timestamp response that `openssl ts -verify` accepts.
- `samplestead anchor` takes an anchor now, and the server takes one a day while a service is set up. `samplestead anchor --check FILE` compares a proof file you kept elsewhere with the audit trail as it is now.
- `samplestead verify` and the History page compare every stored anchor with the audit trail.
- Each proof is also written to `<data>/anchors/`, can be downloaded from the History page, and is part of the JSON export.

### Worth knowing before you upgrade

- The database moves to schema version 5 on first start. Take a backup first. The upgrade adds one table and changes no existing record.
- Anchoring makes outbound requests to the addresses an admin sets, and to the calendar servers an OpenTimestamps proof names. Only the 32-byte hash is sent. With both fields empty, samplestead makes no such request.
- samplestead follows an OpenTimestamps proof to a Bitcoin block height and the merkle root that block must hold. It does not download Bitcoin block headers. Compare the root with a Bitcoin node or a block explorer, or run `ots verify` on the proof file.
- samplestead checks the signature of an RFC 3161 timestamp against the certificate inside it. Whether that certificate belongs to an authority you trust is decided with `openssl ts -verify` and your own trust store.

## 0.4.0 (2026-11-30)

Signed documents. As before, nothing here makes a claim about any regulation: see [docs/compliance](docs/compliance/README.md).

### Added

- **Approval of protocol versions.** An admin approves a version by signing it with their password. The protocol page shows who approved each version and when, and marks versions that are not approved. An approval covers one version, so a new version starts without one.
- **A setting to hold entries to approved protocols** (Settings, People, Sign-in and approvals). Off by default. With it on, an unapproved version cannot be chosen for an entry, and an entry that follows one cannot be locked.
- **Signatures on attached files.** Any file attached to an entry, a sample or a result set can be signed as author, reviewer or approver. The signature is bound to the file's SHA-256 and name.
- `samplestead verify` checks these signatures with the others.

### Worth knowing before you upgrade

- The database moves to schema version 4 on first start. Take a backup first. The signature table is rebuilt to accept the new kinds of record, and existing signatures are carried over unchanged.
- The demo lab now has approved protocols and one that waits for approval.

## 0.3.0 (2026-11-30)

Controls and documents for labs that work under data integrity rules. Nothing here makes a claim about any regulation: see [docs/compliance](docs/compliance/README.md).

### Changed, and worth knowing before you upgrade

- **Locking an entry and reviewing it now ask for your password.** Both are electronic signatures. Scripts that call `POST /api/entries/:id/lock` or `/review` must send `{ "password": "..." }`.
- **Deleting a result set now needs a reason**, sent in the `X-Change-Reason` header. The web app asks for it.
- **The database is upgraded to schema version 3 on first start.** Take a backup first. The upgrade adds tables and triggers and changes no existing record. A database opened by 0.3.0 cannot be opened by 0.2.0 again.
- Sign-ins, sign-outs and failed sign-in attempts now appear in the History page, under the record kind "session".

### Added

- Electronic signatures on notebook entries: password re-entry, printed name, date and time, meaning, and a fingerprint of the entry as signed. Shown and printed with the entry, and included in the JSON export.
- Write protection in the database for locked entries and their links and files, protocol versions, attachments, reviews, signatures and result values.
- A reason for change, stored with the audit entry and covered by its hash.
- The audit trail as a CSV download for admins.
- An idle time after which people are signed out (Settings, People, Sign-in). Off by default.
- `samplestead verify`, and "Verify the log" on the History page, now also compare every signed entry with its signature and re-hash every attached file.
- `docs/compliance`: a gap assessment against 21 CFR Part 11 and ALCOA+, and mapping tables for Part 11 and ISO/IEC 17025.
- `docs/validation`: requirements, a requirements-to-tests traceability matrix, and IQ, OQ and PQ templates.
- `SECURITY.md`, `CITATION.cff`, `CONTRIBUTING.md`, Dependabot, an OpenSSF Scorecard workflow, test coverage in CI, and a CycloneDX bill of materials (`npm run sbom`).

## 0.2.0

A sample-first lab notebook and sample tracker with a data assistant, a demo lab, the brand guide and demo mode for the Ask page.
