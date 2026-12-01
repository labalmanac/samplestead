# Gap assessment: 21 CFR Part 11 and ALCOA+

An audit of the samplestead code against the technical expectations of 21 CFR Part 11 and the ALCOA+ data integrity principles. It covers four areas: audit trail, electronic signatures, record immutability and access control.

Each finding has one of three states:

- **Present**: the control was already in release 0.2.0.
- **Added**: the control was built together with this assessment, in releases 0.3.0 and 0.4.0. Each has tests in `test/compliance.test.ts`.
- **Missing**: the code does not do this. Either the lab covers it by procedure, or it is a reason not to use samplestead for that purpose.

This is an assessment by the authors of the software, read against the code. It is not an independent audit, and it says nothing about how any one lab runs the software.

## Summary

| Area | Present | Added | Missing |
|---|---|---|---|
| Audit trail | Append-only log with before and after values, hash chain, verification | Reason for change, sign-in events, full export, export of the trail is itself logged. Anchoring of the chain with outside timestamping services | Alerts, a review workflow, a reason prompt on every edit |
| Electronic signatures | A second-person review of locked entries, by click | Signatures with password re-entry, printed name, time, meaning, record fingerprint, shown and printed with the entry. Approval signatures on protocol versions. Signatures on attached files | Signatures on sample and result records; multi-step approval workflows; a document library; cryptographic (PKI) signatures |
| Record immutability | Locked entries and versioned protocols held by application code, attachments stored by hash | The same rules held by database triggers, write protection of attachments, reviews, signatures and result values, a re-hash of attached files | Samples are edited in place; result sets can be deleted; no retention or archive management |
| Access control | Named accounts, scrypt hashes, two roles, failed sign-in throttle, sessions ended on password change | Sign-in history in the audit trail, idle timeout, password check without a new session, lockout shared with signing | Password ageing and history, multi-factor sign-in, single sign-on, finer roles, alerts on failed attempts |

## 1. Audit trail

Part 11 reference: §11.10(e). ALCOA+: attributable, contemporaneous, original, complete, consistent, enduring.

| # | Expectation | State | Finding |
|---|---|---|---|
| 1.1 | Computer-generated, time-stamped entries for actions that create, modify or delete records | Present | `audit()` is called inside the same transaction as every change in `src/server`. The row holds the actor id and name, the route (person, assistant proposal, import, MCP, system), the action, the record, and JSON of the values before and after. The time is the server clock in UTC, to the millisecond. |
| 1.2 | Changes do not obscure what was recorded before | Present | The audit row keeps the full previous values of samples, entries, types and locations. Protocol text is kept as versions. |
| 1.3 | The trail cannot be edited through the system | Present | `audit_no_update` and `audit_no_delete` triggers abort any change. No code path updates or deletes audit rows. |
| 1.4 | Alteration behind the system can be discovered | Present | Each row stores the SHA-256 of the previous row. `verifyAudit()` recomputes the chain and names the first broken row. Available in the History page, at `/api/audit/verify` and as `samplestead verify`. |
| 1.5 | The reason for a change is recorded where the rules ask for one | Added | `audit.reason`. A reason sent with a request (header `X-Change-Reason`) is stored in the audit row and is part of the hash. Deleting a result set is refused without a reason. |
| 1.6 | Sign-ins and failed attempts are recorded | Added | `sign_in`, `sign_out`, `sign_in_failed`, `password_refused` and `session_timed_out` rows, entity `session`. The text typed as the name of an unknown account is not stored, because people type passwords into that box. |
| 1.7 | The trail is available for review and copying | Added | `/api/export/audit.csv` gives an admin the whole trail. Taking the export writes its own audit row. The trail was already part of the JSON export. |
| 1.8 | The trail is kept as long as the records | Present | It lives in the same database file as the records and is in every backup and export. |
| 1.9 | A reason is asked for on every change to a GxP record | Missing | The web app asks for a reason only when a result set is deleted. The API accepts a reason on any change, so a front end or a script can supply one. |
| 1.10 | The chain is anchored outside the system | Added, off by default | `src/server/anchor.ts`. The hash of the newest audit row is sent to an OpenTimestamps calendar, which commits it to the Bitcoin block chain, to an RFC 3161 timestamp authority, or to both. The proofs are stored write-protected, written to `anchors/` in the data folder, and compared with the trail by `samplestead verify`. `samplestead anchor --check` compares a proof kept elsewhere with the trail. Limits: an anchor covers the trail up to the entry it was taken on, so entries written since the last anchor (at most a day with the daily job) are not covered. Someone who replaces the database can replace the stored anchors with it, so the proof files must also be kept off the host. samplestead does not fetch Bitcoin block headers and does not decide whether a timestamp authority's certificate is trusted: the standard `ots` and `openssl ts` tools do that on the proof files. |
| 1.11 | Unusual events raise an alert | Missing | Failed sign-ins and refused signatures are recorded, not reported. Nobody is notified. |
| 1.12 | Periodic audit trail review is supported | Missing | The History page filters by record kind and route. There is no review record, no sign-off of a review and no exception report. |
| 1.13 | The clock is trustworthy | Missing | Time comes from the host. samplestead does not check it against a time source. |

## 2. Electronic signatures

Part 11 reference: §11.50, §11.70, §11.100, §11.200, §11.300.

| # | Expectation | State | Finding |
|---|---|---|---|
| 2.1 | A signed record shows the printed name of the signer, the date and time, and the meaning | Added | `signature` table: `signer_name` as it was at signing, `signed_at` in UTC, `meaning` (authorship, responsibility, review, approval). Shown on the entry page and in its print layout. |
| 2.2 | The signature is linked to its record so it cannot be cut out, copied or moved | Added | The signature row stores a SHA-256 over the entry's title, date, text, protocol version, linked samples and attached files. Triggers refuse any update or delete of a signature. `verifySignatures()` recomputes every fingerprint. |
| 2.3 | Signing uses two distinct components, such as a user id and a password | Added | The signer is identified by their signed-in session, which was opened with username and password, and types the password again at every signing. The username is not typed again at signing. Whether that satisfies §11.200(a)(1) for your use is for your quality unit to judge. |
| 2.4 | A signature can only be used by its owner | Added | The password is checked against the signed-in account only. The assistant, MCP clients, imports and system jobs cannot sign. A refused password is written to the audit trail and counts toward the account pause. |
| 2.5 | Signatures are unique to one person and not reassigned | Present | Usernames are unique (case-insensitive) and accounts are never deleted, so a username cannot be given to someone else. |
| 2.6 | The reviewer is someone other than the author | Present | `reviewEntry()` refuses the author, refuses a draft, and takes one review per person. |
| 2.7 | Entries locked before this release | Missing | They carry no signature. They stay locked and are now protected by the database triggers, but there is no signature to show for them. |
| 2.8 | Signatures on documents other than notebook entries | Added, in part | A protocol version can be approved by signature, and any attached file (a report, a certificate, a raw data file) can be signed as author, reviewer or approver. Sample records and result sets cannot be signed directly: sign the raw file attached to the result set, or an entry that refers to them. There is no library for documents that belong to no entry, sample or result set. |
| 2.9 | Approval before use | Added, in part | An admin approves a protocol version by signing it, and a setting holds entries to approved versions. The approval is one signature by one admin: there is no chain of several approvers, no configurable signing order, no effective date and no periodic review reminder. The author of a version can also be its approver if they are an admin, and the signature shows it. Results have no approval state. |
| 2.10 | Cryptographic signatures | Missing | A signature is a protected database row, not a PKI signature. It cannot be verified without the database. |
| 2.11 | Identity is verified before an account is issued, and signers are told their signature is binding | Missing | Procedural. §11.100(b) and (c) are duties of the organisation. |
| 2.12 | Password ageing, recall and loss handling | Missing | No expiry, no history, no forced change at first sign-in. An admin can reset a password or deactivate an account, which ends its sessions. |

## 3. Record immutability

Part 11 reference: §11.10(a), (b), (c). ALCOA+: original, accurate, enduring, available.

| # | Expectation | State | Finding |
|---|---|---|---|
| 3.1 | A finished record cannot be changed | Present | `updateEntry()` and `addAttachment()` refuse a locked entry. Locking is one-way. |
| 3.2 | That rule holds below the application | Added | Triggers abort any update or delete of a locked entry, any change to its sample links, and any new attachment on it. A bug or a script with database access cannot quietly edit a finished entry. |
| 3.3 | Procedures are versioned | Present, strengthened | Saving a protocol creates the next version and entries point at the version they used. Triggers now refuse any update or delete of a version. |
| 3.4 | Raw data files are kept as received | Present, strengthened | Attachments are stored under their SHA-256, including the raw instrument file of every imported result set. There is no delete. Triggers now refuse changes to attachment rows, and `verifyAttachments()` re-hashes the files on disk. |
| 3.5 | Measured values are not overwritten | Added | A trigger refuses any update of a result row. |
| 3.6 | Invalid or altered records can be discerned | Present, strengthened | `samplestead verify` checks the audit chain, the signatures and the attached files, and exits with a non-zero status when any check fails. |
| 3.7 | Accurate and complete copies, readable by people and by machines | Present | JSON export of every table, `.eln` RO-Crate with attachments, an RO-Crate with every table as CSV and a data package descriptor, CSV and Excel of samples and results, a SQLite backup, and a print layout for entries. The JSON export now includes reviews and signatures. |
| 3.8 | Samples | Missing | Sample records are edited in place. The audit trail holds every earlier value, but there is no locked or released state for a sample. |
| 3.9 | Result sets can be deleted | Missing | The author or an admin can delete a result set. The deletion is audited with the reason, the metadata and the row count, and the raw file stays attached in the store, but the parsed values are removed. |
| 3.10 | Draft entries | Missing | A draft can be edited by any member, not only its author. Every edit is audited with the full text before and after. |
| 3.11 | Retention, archiving and disposal | Missing | No retention periods, no archive state, no legal hold. Records stay until someone removes the data folder. |
| 3.12 | Backups cover everything | Added | `samplestead backup --full` writes one archive with the database, the attached files, the anchor proofs and a manifest of fingerprints, and reads it back to check it. `samplestead restore` refuses an archive in which a file, the audit trail or a signed record does not match, checks the restored audit trail, and records the restore in it (URS-RI-10, URS-RI-11). With `SAMPLESTEAD_FULL_BACKUP_DIR` set the server writes one a day. Still with the lab: copying the archives off the host, and testing a restore. The automatic copy inside the data folder holds the database only. |
| 3.13 | Encryption at rest | Missing | The database and attachments are plain files. Use an encrypted volume. |

## 4. Access control

Part 11 reference: §11.10(d), (g), §11.300.

| # | Expectation | State | Finding |
|---|---|---|---|
| 4.1 | Only authorised people get in | Present | Every API route except state, set-up and sign-in needs a session. Sessions are random 256-bit tokens, stored hashed, in an HttpOnly SameSite cookie. |
| 4.2 | Each person has their own account | Present | Unique usernames. No shared or anonymous access. Accounts are deactivated, not deleted, so old records keep their author. |
| 4.3 | Passwords are protected | Present | scrypt with a per-password salt. Hashes never appear in the audit trail or the exports. Minimum length 8. |
| 4.4 | Authority checks | Present | Two roles. Only an admin manages accounts, sample types, model settings, security settings, backups and full exports. Changing your own password needs the current one. The last active admin cannot be removed. |
| 4.5 | Repeated failed attempts are stopped | Present, strengthened | Eight failures in ten minutes pause sign-in for that username. The same counter now covers password re-entry at signing. The counter is in memory and resets when the server restarts. |
| 4.6 | Unattended sessions end | Added | An admin can set an idle time in Settings. A session idle for longer is ended and the timeout is written to the audit trail. The default is off, and a session lasts at most 30 days. |
| 4.7 | Sign-in through the organisation's identity provider | Added, optional | Single sign-on with OpenID Connect, off by default. The ID token's signature, issuer, audience, expiry and nonce are checked, and the sign-in is bound to the browser that started it. An identity is tied to one account. Sign-ins and refusals are in the audit trail (URS-AC-10, URS-AC-11). Signing a record still asks for the account's own password, so a person who only uses single sign-on sets one first. What the identity provider does (multi-factor, password rules, withdrawing people) is outside samplestead. |
| 4.7 | Sessions end when credentials change | Present | A password change or a deactivation ends every session of that account. |
| 4.8 | The assistant has no more access than it needs | Present | The model's queries run on a read-only connection, are limited to one SELECT, and cannot name account, session or settings tables. It cannot write: it proposes, a person confirms. |
| 4.9 | Fine-grained authority | Missing | No read-only role, no per-project or per-record permissions, no separate "may sign" right beyond approval of protocols being for admins. Every member can create and edit samples and draft entries. |
| 4.10 | Strong authentication | Missing | No multi-factor sign-in, no single sign-on, no password complexity rule beyond length, no expiry. |
| 4.11 | Attempts at unauthorised use are reported at once | Missing | They are recorded in the audit trail only (see 1.11). |
| 4.12 | Transport security | Missing | No TLS in the server. It listens on localhost by default and needs a TLS reverse proxy for network use (`--https-only` marks the cookie Secure). |
| 4.13 | MCP access | Missing | `samplestead mcp` runs as a named lab member without asking for a password, for whoever can start the process on the host. It can read and file proposals. It cannot apply changes or sign. Treat shell access to the host as access to the lab's data. |

## ALCOA+

| Principle | Designed to support it | Limits |
|---|---|---|
| Attributable | Every change and every signature carries the account id and the name as it was at the time. The route (person, assistant proposal, import, MCP) is recorded. | Attribution is only as good as account discipline. Shared passwords defeat it. |
| Legible | Records are plain text, Markdown and typed fields. Entries print with their signatures. Exports are open formats. | |
| Contemporaneous | Timestamps are set by the server at the moment of the change and cannot be supplied by the user. An entry has a separate, user-chosen entry date and a system creation time, and both are kept. | The server clock is trusted. An entry can be written after the work. The system shows when, it does not prevent it. |
| Original | Raw files are stored unchanged under their SHA-256, and the import keeps the instrument file with the result set. | Parsed result values can be deleted with their set (3.9). |
| Accurate | Imports check every row and apply all or none. Typed sample fields are validated. Curve fits are computed by tested code. Locked entries cannot change. | No second-person verification of transcribed values. No instrument interfaces. |
| Complete | Before and after values for every change. No delete for samples, entries, protocols or attachments. | Result sets, dashboards and templates can be deleted (audited). |
| Consistent | One audit sequence in one transaction order. UTC timestamps. Hash chain. | |
| Enduring | One SQLite file and a folder of files. Daily copies, full backups that are checked, full exports in open formats. | Retention is the lab's job (3.11). Copies off the host and restore tests are too (3.12). |
| Available | Full-text search, history per record, the whole trail as CSV, exports an inspector can open without samplestead. | |

## How to read the "Missing" rows

Some are roadmap items (signatures on results, finer roles, a review workflow). Some are deliberate: samplestead is one process and one file, and it leaves TLS, encryption at rest and backup of the host to the infrastructure around it. Some can never be software: procedures, identity checks, training on the system itself, the decision that the system is fit for use.

Since 0.7.0 samplestead also keeps equipment records with calibration schedules, training records for the lab's protocols, deviations with corrective and preventive actions, and change requests for protocols. They are records and a few rules an admin can switch on. They are covered clause by clause in the [Part 11 mapping](part11-mapping.md) and the [ISO/IEC 17025 mapping](iso17025-mapping.md), and they do not change the gaps listed above.

If a "Missing" row is a requirement for your work and you cannot cover it by procedure, samplestead is not the right system for that work today.
