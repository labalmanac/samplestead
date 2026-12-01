# 21 CFR Part 11 mapping

How the controls in samplestead line up with 21 CFR Part 11, subpart B (electronic records) and subpart C (electronic signatures).

How to read the table:

- **Designed to support** describes what the software does. It is a statement about the code, checked by the test named in the next column. It is not a statement that a lab using samplestead meets the clause.
- **Test** gives the requirement id from [the traceability matrix](../validation/traceability-matrix.md). Each id is the start of a test name in `test/compliance.test.ts`.
- **Stays with the lab** is what the clause still asks of your organisation. Where the software does nothing for a clause, the first column says "Not supported" and everything is in this column.

The clause summaries are paraphrases for orientation. The regulation text is the authority.

## Subpart B: electronic records

### §11.10 Controls for closed systems

| Clause | Asks for | Designed to support | Test | Stays with the lab |
|---|---|---|---|---|
| §11.10(a) | Validation of the system, and the ability to discern invalid or altered records | `samplestead verify` and the History page recompute the audit hash chain, compare each signed entry with the fingerprint in its signature, and re-hash every attached file. An automated test suite ships with the source, and the validation pack maps requirements to tests. | URS-AT-03, URS-ES-03, URS-RI-08 | Validating the installed system for your intended use, and keeping the evidence. The authors have not validated it for you. |
| §11.10(b) | Accurate and complete copies of records, readable by people and in electronic form | JSON export of every record with the audit trail and signatures, `.eln` archive with attachments, CSV and Excel exports, the audit trail as CSV, a SQLite backup, and a print layout for entries that includes signatures. | URS-AT-05, URS-RI-06 | Checking that the copies meet what your inspectors expect. Procedures for producing them. |
| §11.10(c) | Protection of records so they can be retrieved through the retention period | One database file and one folder of attachment files. A daily copy of the database, with the newest 14 kept. A full backup command that puts the database, the attached files and the anchor proofs into one archive with fingerprints and checks it, and a restore that refuses an archive that does not match and checks the audit trail before and after. Finished records are write-protected in the database. Where the lab switches anchoring on, a proof from an outside timestamping service shows later whether the audit trail in a retrieved copy is the one that existed then. | URS-RI-02, URS-RI-04, URS-RI-10, URS-RI-11, URS-AT-07, URS-AT-10 | Retention periods, archiving, scheduling the backups and copying them off the host, restore tests, media and format migration. |
| §11.10(d) | System access limited to authorised people | Every route needs a signed-in session. Accounts are named, unique and can be deactivated. Sessions can end after an idle time set by an admin. Optionally, people sign in through the lab's OpenID Connect identity provider: the ID token is verified, and an identity is tied to one account. | URS-AC-01, URS-AC-02, URS-AC-06, URS-AC-10, URS-AC-11 | Deciding who gets an account, withdrawing accounts promptly, network and host access. With single sign-on: the identity provider, its sign-in rules and its own audit trail. |
| §11.10(e) | Secure, computer-generated, time-stamped audit trails that do not obscure earlier information, kept as long as the records | An append-only audit table with who, when, what and the values before and after, written in the same transaction as the change. Triggers refuse edits and deletes. A hash chain shows alteration behind the application. A reason can be stored with a change. Where the lab switches anchoring on, the newest hash of the chain is timestamped once a day by an OpenTimestamps calendar (Bitcoin), an RFC 3161 timestamp authority, or both, so a chain that was rebuilt after a replacement of the database no longer matches the proofs. | URS-AT-01, URS-AT-02, URS-AT-03, URS-AT-04, URS-AT-06, URS-AT-07, URS-AT-08, URS-AT-09, URS-AT-10 | A synchronised server clock. Regular review of the audit trail. Protecting the database file from people who administer the host. Deciding whether to anchor and with which service, keeping copies of the proof files off the host, and checking them with the standard tools. |
| §11.10(f) | Operational checks that enforce the permitted sequence of steps | An entry must be saved before it is locked and locked before it is reviewed. A review is refused from the author. A locked entry accepts no edits. Where the lab switches the rule on, an entry can only follow a protocol version that has been approved. Imports apply all rows or none. | URS-ES-05, URS-ES-09, URS-RI-01 | Any sequence your process needs beyond these, by procedure. |
| §11.10(g) | Authority checks for using the system, signing, and altering records | Admin-only functions are refused for members. Only an admin can approve a protocol version. Signing needs the signer's own password. The assistant and MCP clients cannot change records directly and cannot sign. | URS-AC-02, URS-ES-04, URS-ES-07, URS-ES-10, URS-AC-08 | samplestead has two roles only. Any finer separation of duties is by procedure. |
| §11.10(h) | Device checks on the source of data or commands | Not supported. Requests that change data must carry a custom header and come from the same origin, which stops cross-site requests, but the terminal or instrument is not identified. | | Assess whether device checks are needed for your use. |
| §11.10(i) | People who develop, maintain or use the system have the education, training and experience for it | Not supported. | | Training and training records. Assessment of the software's development: it is open source, with public history, tests and continuous integration to inspect. |
| §11.10(j) | Written policies that hold people accountable for actions under their signatures | Not supported. | | The policy, and people's acknowledgement of it. |
| §11.10(k) | Controls over system documentation, with change history | The documentation lives in the same git repository as the code, so every revision is dated and attributed. Protocols inside the lab are versioned by the application. | URS-RI-03 | Controlling the copies of documentation your site uses, and change control for upgrades. |

### §11.30 Controls for open systems

| Clause | Asks for | Designed to support | Test | Stays with the lab |
|---|---|---|---|---|
| §11.30 | Extra measures, such as encryption, where access is not controlled by the people responsible for the records | Not supported in the application. It listens on localhost by default. `--https-only` marks the session cookie Secure for use behind a TLS proxy. | | Run it as a closed system: a controlled network, TLS in front, an encrypted disk. If a hosted language model is connected, record content is sent to that provider. Use a local model or none where that is not acceptable. |

### §11.50 Signature manifestations

| Clause | Asks for | Designed to support | Test | Stays with the lab |
|---|---|---|---|---|
| §11.50(a) | A signed record shows the printed name of the signer, the date and time, and the meaning of the signature | Each signature stores the signer's name as it was at signing, the time in UTC, and the meaning: authorship, responsibility, review or approval. This holds for signatures on entries, on protocol versions and on attached files. | URS-ES-02, URS-ES-07, URS-ES-08 | Deciding which meanings your process needs and who may sign with each. |
| §11.50(b) | Those items are controlled like the record and appear in every readable form of it | Signature rows cannot be changed or removed. They are shown with the entry, the protocol version or the file they belong to, included in the print layout of entries, and included in the JSON export. | URS-ES-03, URS-ES-06, URS-ES-10, URS-RI-06 | |

### §11.70 Signature and record linking

| Clause | Asks for | Designed to support | Test | Stays with the lab |
|---|---|---|---|---|
| §11.70 | Signatures linked to their records so they cannot be cut out, copied or transferred | A signature row holds the id of its record and a SHA-256 of that record at signing: an entry's content, sample links and attached files, a protocol version's text, or an attached file's own hash and name. The row is write-protected, the signed record is write-protected, and the verification recomputes every fingerprint. | URS-ES-03, URS-ES-08, URS-RI-02, URS-RI-09 | The link is protected inside the database. Protect the database file itself (see §11.10(c) and (e)). |

## Subpart C: electronic signatures

| Clause | Asks for | Designed to support | Test | Stays with the lab |
|---|---|---|---|---|
| §11.100(a) | Each signature unique to one person and never reassigned | Usernames are unique without regard to case. Accounts cannot be deleted, so a username cannot be issued twice. | URS-AC-01 | One account per person, never shared. |
| §11.100(b) | Identity verified before a signature is assigned | Not supported. | | Verifying identity before an admin creates the account. |
| §11.100(c) | Certification to the agency that electronic signatures are meant as the equivalent of handwritten ones | Not supported. | | The certification is a letter from your organisation. |
| §11.200(a)(1) | Non-biometric signatures use at least two distinct components, such as an identification code and a password | The signer is identified by their signed-in session, opened with username and password. At every signing they type the password again. The username is not typed again at signing. | URS-ES-01, URS-ES-06 | Judging whether this fits your reading of the clause, including for the first signing of a session. Setting an idle timeout so that a session is a continuous period of controlled access. |
| §11.200(a)(2) | Signatures used only by their genuine owners | The password is checked against the signed-in account only. One person cannot sign with another's password. The assistant, MCP clients, imports and system jobs cannot sign. | URS-ES-04 | People keep their passwords to themselves. |
| §11.200(a)(3) | Use by anyone else needs the collaboration of two or more people | An admin can reset a password but cannot read one. Resets and account changes are in the audit trail under the admin's name. | URS-AC-03, URS-AC-07 | An admin who resets a password could then sign in as that person. The audit trail shows the reset. Review it, and separate the admin role from signing duties where you can. |
| §11.200(b) | Biometric signatures | Not supported. | | |
| §11.300(a) | Each combination of identification code and password is unique | Unique usernames. | URS-AC-01 | |
| §11.300(b) | Codes and passwords are periodically checked, recalled or revised | Not supported. There is no password expiry or history. An admin can reset a password or deactivate an account at any time. | | Password ageing by procedure. Periodic review of the account list. |
| §11.300(c) | Lost or compromised credentials are deauthorised and replaced | A password change or a deactivation ends every session of the account at once. | URS-AC-07 | The procedure for reporting and handling a compromised password. |
| §11.300(d) | Safeguards against unauthorised use, with immediate reporting of attempts | Eight wrong passwords in ten minutes pause the account, at sign-in and at signing. Every failed sign-in and refused signature is written to the audit trail. | URS-AC-04, URS-AC-05 | Nobody is notified. Watching for these events is by review of the audit trail or by your own monitoring of the export. |
| §11.300(e) | Testing of tokens and cards | Not supported. No devices are used. | | |

## Clauses with no software control

For a quick read, these clauses rest entirely on the lab: §11.10(h), (i), (j), §11.30, §11.100(b), (c), §11.200(b), §11.300(b), (e). Parts of every other clause do too, as the last column shows.
