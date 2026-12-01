# Regulated use

This folder says, clause by clause, what samplestead does and does not do for a lab that works under 21 CFR Part 11, EU GMP Annex 11, GLP data integrity guidance (ALCOA+) or ISO/IEC 17025.

Read this first:

- **samplestead has not been validated by its authors for any regulated use.** No regulator, notified body or accreditation body has assessed it.
- **Software alone never satisfies these rules.** Part 11 and ISO/IEC 17025 put duties on the organisation that uses a system: validating it for its intended use, writing procedures, training people, controlling accounts, reviewing audit trails, keeping records for the retention period. samplestead has technical controls that are designed to support those duties. It cannot carry them out for you.
- **The wording here is deliberate.** A control is described as "designed to support" a clause when the code does something specific for it and a test checks that it does. Nothing in this repository claims that samplestead, or a lab using it, meets a regulation.
- **Whether it is fit for your use is your decision.** Your quality unit decides that, on the basis of your own risk assessment and your own validation. The [validation pack](../validation/README.md) is a starting point for that work, not a substitute for it.

## What is here

| Document | What it answers |
|---|---|
| [gap-assessment.md](gap-assessment.md) | An audit of the code against Part 11 and ALCOA+: what is present, what this release added, and what is missing. Start here if you are evaluating. |
| [part11-mapping.md](part11-mapping.md) | Each clause of 21 CFR Part 11 subparts B and C, the control designed to support it, the test that checks the control, and what stays with the lab. |
| [iso17025-mapping.md](iso17025-mapping.md) | The same for the clauses of ISO/IEC 17025:2017 that touch records and information systems. |
| [../validation/](../validation/README.md) | Requirements, a requirements-to-tests traceability matrix, and IQ, OQ and PQ templates to fill in at your site. |

## The controls in one page

| Control | How it works | Where |
|---|---|---|
| Audit trail | Every change writes one row: who, when (server clock, UTC), what, and the values before and after. Rows cannot be changed or removed (database triggers), and each row carries a SHA-256 of the row before it, so an edit made behind the application breaks the chain. | `src/server/audit.ts` |
| Reason for change | A reason can travel with any change and is stored in the audit row. Deleting a result set is refused without one. | `src/server/audit.ts`, `src/server/api.ts` |
| Electronic signatures | Locking an entry and reviewing it are signatures. The signer types their password again. The signature stores the printed name, the time, the meaning (authorship, responsibility, review, approval) and a SHA-256 of the record as signed. It cannot be changed or removed, and it is shown and printed with the entry. | `src/server/signatures.ts` |
| Signed documents | An admin approves a protocol version by signing it, and a setting can hold entries to approved versions. Any attached file, such as a report or a certificate, can be signed as author, reviewer or approver. | `src/server/signatures.ts`, `src/server/notebook.ts` |
| Finished records | A locked entry, its sample links and its files cannot be changed, in the application or in the database. Protocol text is never edited in place: a change is a new version. Attachments are stored under their SHA-256 and are never replaced or removed. Result values are never updated. | `src/server/db.ts`, `src/server/notebook.ts` |
| Access | Named accounts with unique usernames, never deleted, only deactivated. Passwords stored as salted scrypt hashes. Two roles. Sign-ins, sign-outs and refused passwords are in the audit trail. Eight wrong passwords pause the account for ten minutes. An admin can set an idle time after which people are signed out. | `src/server/auth.ts` |
| Equipment | Each instrument has schedules for calibration, verification and maintenance and a log that cannot be edited. Logging work moves the due date on. A failed calibration takes the instrument out of service, and an entry cannot newly name it. A setting also refuses instruments whose calibration is overdue. | `src/server/equipment.ts` |
| Training | An admin records and signs that a person was trained on a protocol. Records are never edited: they run out or are withdrawn with a reason. A setting holds entries that follow a protocol to people whose training is current. | `src/server/training.ts` |
| Deviations and actions | A deviation holds what happened, the root cause and its corrective and preventive actions. An admin closes it by signing, once no action is open, and a closed deviation cannot be changed in the application or in the database. | `src/server/quality.ts` |
| Change control | A change request holds the reason, the impact and the proposed text of a protocol. An admin other than the person who asked approves it by signing, which writes the new version. A setting makes this the only way to change a protocol. | `src/server/quality.ts` |
| Instrument files | A plate reader export is attached to an entry unchanged, under its SHA-256, and read by the server into a result set that points at the entry, the file and the instrument. | `src/server/instrument.ts` |
| Integrity check | `samplestead verify` and the History page recompute the audit chain, compare every signed entry with its signature, re-hash every attached file, and compare every anchor with the audit trail. | `src/server/cli.ts` |
| Anchoring | Off by default. An admin can name an OpenTimestamps calendar, an RFC 3161 timestamp authority, or both. Once a day the SHA-256 of the newest audit row, and nothing else, is sent there. The proof that comes back is stored write-protected and as a file in `anchors/`. A trail rebuilt after a replacement of the database cannot match a proof made before it. | `src/server/anchor.ts` |
| Copies of records | The whole audit trail as CSV, every record as JSON, a zipped RO-Crate (`.eln`), an RO-Crate with every table as CSV, a SQLite backup, and a print layout for entries that includes the signatures. | `src/server/exporters.ts` |
| The assistant | The language model reads through a read-only connection and cannot see accounts, sessions or settings. It cannot change anything: it files a proposal that a person confirms, and the change is recorded under that person's name and marked as drafted by the assistant. It cannot sign. | `src/server/sqlguard.ts`, `src/server/agent/proposals.ts` |

## What you must add yourself

These are the things most often missed. The full list is in the gap assessment.

1. **Validation at your site.** Install it, run the IQ, OQ and PQ against your own requirements, and keep the evidence.
2. **A closed network path.** samplestead speaks plain HTTP. Put it behind a reverse proxy that terminates TLS, and start it with `--https-only`.
3. **Control of the host.** The audit trail is tamper-evident, not tamper-proof. Someone who can write to the data folder can replace the database file. Limit who has that access, and keep verified copies somewhere they cannot reach. Anchoring (Settings, People) narrows this gap: switch it on, copy the proof files in `anchors/` off the host, and a rewritten trail can be shown to differ from what was timestamped. It covers the trail up to the last anchor, not the entries written since.
4. **Backups that leave the host, and restore tests.** `samplestead backup --full` writes the database, the attached files and the anchor proofs into one archive and checks it, and `samplestead restore` checks the audit trail before and after ([backup and restore](../admin/backup-and-restore.md)). The schedule, the copy to another place, and a restore test now and then are yours. The automatic daily copy inside the data folder holds the database only.
5. **A trusted clock.** Timestamps come from the server's clock. Synchronise it.
6. **Procedures.** Account issue and withdrawal, password rules, who may sign for what, periodic review of the audit trail, retention and archiving, change control for upgrades.
7. **A decision about the assistant.** If a language model is connected, record data leaves the server in the questions it is asked, unless the model runs on your own machine. Decide whether that is acceptable for your data, and leave the model unset if it is not.
