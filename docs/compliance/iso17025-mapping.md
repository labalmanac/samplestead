# ISO/IEC 17025:2017 mapping

ISO/IEC 17025 is a standard for the competence of testing and calibration laboratories. Accreditation is given to a laboratory, for a scope of work, by an accreditation body. It is never given to software. This table covers only the clauses that touch records and information systems, and says what samplestead is designed to support in each.

The clause summaries are paraphrases for orientation. The standard is the authority, and it is not reproduced here.

- **Test** gives the requirement id from [the traceability matrix](../validation/traceability-matrix.md).
- **Stays with the laboratory** is what the clause still asks of you.

| Clause | Asks for | Designed to support | Test | Stays with the laboratory |
|---|---|---|---|---|
| 7.4 Handling of test or calibration items | Items identified without ambiguity for as long as the laboratory is responsible for them | Each sample gets a unique code from its type's prefix, printable as a QR label. Parent and child links record aliquots and derived material. Storage holds one sample per slot, enforced by the database. A use log records amounts taken and thaws. | `test/core.test.ts`, `test/extras.test.ts` | Receipt checks, condition on receipt, handling instructions, disposal. |
| 7.5.1 Technical records | Records of each activity with enough detail to repeat it, with the date and the people responsible | Notebook entries carry the entry date, the author, the linked samples and the exact protocol version followed. Every record has its creation time and creator, and the audit trail names who did what and when. | URS-AT-01, URS-RI-03 | Deciding what an entry must contain for each method. Recording observations at the time they are made. |
| 7.5.2 Technical records | Amendments traceable to earlier versions or to the original observation, with both kept, and the date, the change and the person recorded | The audit trail keeps the values before and after every change with the time and the person, and it cannot be edited. Protocol changes are new versions. A reason can be stored with a change. Locked entries cannot be amended at all. | URS-AT-01, URS-AT-02, URS-AT-04, URS-RI-01, URS-RI-03 | A procedure for correcting a locked entry, for example a new entry that refers to it. |
| 7.11.2 Control of data and information management | The information management system validated for its functions before use, and changes authorised, documented and validated | A test suite, a requirements list, a traceability matrix and IQ, OQ and PQ templates to run at your site. Releases are versioned, and the schema version is stored in the database. | URS-RI-07 | The validation itself, and change control for every upgrade and configuration change. The authors have not validated it for you. |
| 7.11.3 a) | Protection from unauthorised access | Named accounts, password hashes, roles, idle timeout, sign-in history. | URS-AC-01, URS-AC-02, URS-AC-03, URS-AC-04, URS-AC-06 | Network and host security, account management. |
| 7.11.3 b) | Safeguards against tampering and loss | Append-only audit trail with a hash chain, write-protected finished records, attachments stored by hash, an integrity check, daily database copies. | URS-AT-02, URS-AT-03, URS-RI-02, URS-RI-04, URS-RI-08 | Backups that include the attachment folder, off-site copies, restore tests. |
| 7.11.3 c) | Operated in an environment that meets the supplier's or the laboratory's specification | The requirements are short: Node.js 22.13 or newer, one writable data folder. A container image definition is in the repository. | | Qualifying the host (IQ) and keeping it maintained. |
| 7.11.3 d) | Maintained so that the integrity of the data is kept | Schema changes run as numbered migrations inside a transaction, and the audit chain of an upgraded lab still verifies. | URS-RI-07 | Running the integrity check after upgrades and restores. |
| 7.11.3 e) | System failures and the corrective actions recorded | Not supported. Errors go to the server log. | | An incident log and the follow-up. |
| 7.11.4 | Where the system is managed off-site or by a provider, the provider meets these requirements | samplestead is self-hosted. There is no provider unless you choose one. | | Assessing your hosting provider, and any language model provider you connect. |
| 7.11.5 | Instructions, manuals and reference data available to staff | The README, the built-in demo lab, and these documents. | | Site-specific work instructions. |
| 7.11.6 | Calculations and data transfers checked in a systematic way | Imports validate every row and apply all or none, and keep the raw file. Curve fitting is done by tested code and each view shows the queries behind its numbers. The assistant's views are filled by the server from the database, never from text the model wrote. | URS-RI-04, URS-RI-05 | Verifying calculations for your methods, including any view or query you write. Checking imported data against the source. |
| 8.3 Control of management system documents | Documents approved, reviewed, changes identified, obsolete versions controlled | Protocols are versioned, with a change note, an author and a date, and old entries keep pointing at the version they used. An admin approves a version by signing it, and a setting holds entries to approved versions. A document kept as a file can be signed as attached. | URS-RI-03, URS-ES-07, URS-ES-08, URS-ES-09 | Deciding who is authorised to approve. Periodic review of procedures: there is no reminder. Control of documents kept elsewhere. |
| 8.4.1 Control of records | Legible records that show the requirements were met | Records are text and typed fields, printable and exportable in open formats. | URS-RI-06 | |
| 8.4.2 Control of records | Controls for identification, storage, protection, backup, archiving, retrieval, retention and disposal, with access consistent with confidentiality | Unique ids and codes, search, a daily database copy, exports, sign-in for all access. | URS-AC-02, URS-RI-06 | Retention times, archiving and disposal: samplestead has no retention management. Confidentiality between groups in one lab: every member can read every record. |

## Clauses samplestead does not address

Most of the standard is about the laboratory, not its software: impartiality and confidentiality (4), structure (5), personnel, facilities, equipment and metrological traceability (6), review of requests, method validation, sampling, measurement uncertainty, validity of results, reporting, complaints and nonconforming work (7.1 to 7.3, 7.6 to 7.10), and the management system (8.1, 8.2, 8.5 to 8.9).

Two gaps are worth naming because people expect a sample tracker to cover them:

- **Equipment records (6.4.13).** samplestead does not track instruments, calibration status or maintenance.
- **Reporting of results (7.8).** samplestead does not issue test reports or calibration certificates.
