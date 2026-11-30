# Changelog

Changes that matter to someone running samplestead. Dates are release dates.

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
