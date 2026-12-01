# Requirements-to-tests traceability matrix

Each requirement from [requirements.md](requirements.md), the clauses it relates to, the automated test that checks it, and the step of the [OQ template](oq-template.md) that repeats the check by hand on an installed system.

- All tests named here are in `test/compliance.test.ts`. A test's name starts with the requirement id, so `npx vitest run -t URS-AT-02` runs exactly that one.
- `test/traceability.test.ts` keeps this file honest: it fails when a requirement has no row here, when a row has no matching test, or when a test names a requirement that is not listed.
- The clause columns say which clause a requirement relates to. They do not say the clause is met. See the [Part 11 mapping](../compliance/part11-mapping.md) and the [ISO/IEC 17025 mapping](../compliance/iso17025-mapping.md) for what stays with the lab.

| Requirement | 21 CFR Part 11 | ISO/IEC 17025:2017 | Automated test | OQ step |
|---|---|---|---|---|
| URS-AT-01 | §11.10(e) | 7.5.1, 7.5.2 | records who, when, what and the values before and after every change | OQ-AT-1 |
| URS-AT-02 | §11.10(e) | 7.5.2, 7.11.3 b) | refuses to change or remove an audit entry | OQ-AT-2 |
| URS-AT-03 | §11.10(a), (e) | 7.11.3 b) | detects an audit entry altered behind the application | OQ-AT-3 |
| URS-AT-04 | §11.10(e) | 7.5.2 | keeps the reason for a change with the audit entry | OQ-AT-4 |
| URS-AT-05 | §11.10(b), (e) | 8.4.2 | gives an admin the whole audit trail as a file, and records that it was taken | OQ-AT-5 |
| URS-AT-06 | §11.10(e) | 7.5.2 | asks for a reason before a result set is deleted and keeps it with the deletion | OQ-AT-4 |
| URS-AT-07 | §11.10(c), (e) | 7.11.3 b) | sends only the hash of the newest audit entry to the services an admin set up, and keeps the proofs where they cannot be removed | OQ-AT-6 |
| URS-AT-08 | §11.10(e) | 7.11.3 b) | follows an OpenTimestamps proof to its Bitcoin block once the calendar has committed it | OQ-AT-6 |
| URS-AT-09 | §11.10(e) | 7.11.3 b) | accepts an RFC 3161 timestamp only when it is signed and is about the hash that was sent | OQ-AT-6 |
| URS-AT-10 | §11.10(a), (c), (e) | 7.11.3 b) | detects an audit trail that was rewritten after it was anchored, from the stored anchors and from a proof file kept elsewhere | OQ-AT-7 |
| URS-ES-01 | §11.200(a)(1) |  | asks for the password again at signing, and refuses and records a wrong one | OQ-ES-1 |
| URS-ES-02 | §11.50(a) | 7.5.1 | stores the printed name, the date and time and the meaning of each signature | OQ-ES-2 |
| URS-ES-03 | §11.50(b), §11.70 | 7.11.3 b) | binds a signature to its record: it cannot be changed, removed or left on an altered record | OQ-ES-3 |
| URS-ES-04 | §11.10(g), §11.200(a)(2) |  | lets only a signed-in person sign: not the assistant, an MCP client, an import or the system | OQ-ES-4 |
| URS-ES-05 | §11.10(f) |  | takes a review only from a second person, once, and only on a locked entry | OQ-ES-5 |
| URS-ES-06 | §11.50(b), §11.200(a)(1) |  | shows the signatures with the entry and takes none without the signer's own password | OQ-ES-2 |
| URS-ES-07 | §11.10(g), §11.50(a) | 8.3 | lets an admin, and only an admin, approve a protocol version by signing it | OQ-ES-6 |
| URS-ES-08 | §11.50(a), §11.70 | 8.4.1 | signs an attached file with a meaning, bound to the content of that file | OQ-ES-7 |
| URS-ES-09 | §11.10(f) | 8.3 | can hold entries to approved protocol versions | OQ-ES-8 |
| URS-ES-10 | §11.10(g), §11.200(a)(1) |  | takes approvals and file signatures at the web API only with the right role and password, and shows them | OQ-ES-6 |
| URS-ES-11 | §11.10(g), §11.200(a)(1) | 6.2.5, 8.7 | takes a training record, the closing of a deviation and the approval of a change at the web API only from an admin with their own password | OQ-TR-1 |
| URS-EQ-01 | §11.10(e) | 6.4.13 | keeps a log for each instrument that can only grow, and moves a due date on when the work is logged | OQ-EQ-1 |
| URS-EQ-02 | §11.10(f) | 6.4.9, 6.4.13 | keeps equipment that is out of service, or overdue for calibration where the lab asks, out of new entries | OQ-EQ-2 |
| URS-EQ-03 | §11.10(c), §11.70 | 7.5.1 | covers the equipment an entry names with its signature and holds it once the entry is locked | OQ-EQ-2 |
| URS-TR-01 | §11.10(i), §11.50(a) | 6.2.5 | takes a training record only from an admin, by signature, and never changes it: it can only be withdrawn with a reason | OQ-TR-1 |
| URS-TR-02 | §11.10(g), (i) | 6.2.5, 6.2.6 | can hold entries to people whose training on the protocol is current | OQ-TR-2 |
| URS-DV-01 | §11.10(e), §11.50(a) | 7.10, 8.7 | closes a deviation only by an admin's signature, once it has a root cause and no open action | OQ-DV-1 |
| URS-DV-02 | §11.10(c), §11.70 | 8.7.3 | holds a closed deviation and its actions in the database itself, and never removes a deviation | OQ-DV-1 |
| URS-CC-01 | §11.10(g), (k) | 8.3 | approves a change only by the signature of an admin who did not ask for it, and writes the approved text as the next version | OQ-CC-1 |
| URS-CC-02 | §11.10(f), (k) | 8.3 | can hold protocol changes to approved change requests | OQ-CC-2 |
| URS-IF-01 | §11.10(e) | 7.5.1, 7.11.6 | attaches an instrument file unchanged and reads its values into a result set tied to the entry, the file and the instrument, all or nothing | OQ-IF-1 |
| URS-RI-01 | §11.10(f) | 7.5.2 | refuses any edit of a locked entry through the application | OQ-RI-1 |
| URS-RI-02 | §11.10(c), §11.70 | 7.11.3 b) | holds a locked entry, its sample links and its files in the database itself | OQ-RI-2 |
| URS-RI-03 | §11.10(k) | 7.5.2, 8.3 | never edits protocol text in place: a change is a new version and old versions stay | OQ-RI-3 |
| URS-RI-04 | §11.10(c) | 7.11.3 b), 7.11.6 | stores each attachment under its SHA-256 and never changes or removes it | OQ-RI-4 |
| URS-RI-05 | §11.10(c) | 7.11.6 | never changes a result value in place | OQ-RI-2 |
| URS-RI-06 | §11.10(b), §11.50(b) | 8.4.1, 8.4.2 | hands every record out in open formats, with the audit trail and the signatures | OQ-RI-5 |
| URS-RI-07 | §11.10(a) | 7.11.2, 7.11.3 d) | upgrades a lab from the previous release without breaking its audit trail, and protects its locked entries | IQ-7 |
| URS-RI-08 | §11.10(a) | 7.11.3 b) | detects an attached file that was changed or removed on disk | OQ-RI-4 |
| URS-RI-09 | §11.10(a), §11.70 | 7.11.2, 7.11.3 d) | keeps every signature, and its protection, when the signature table is rebuilt in an upgrade | IQ-7 |
| URS-RI-10 | §11.10(c) | 7.11.3 b), 8.4.2 | checks a full backup file by file and record by record, and restores nothing from one that fails | OQ-RI-6 |
| URS-RI-11 | §11.10(c), §11.10(e) | 7.11.3 b), 8.4.2 | restores a lab with its audit trail unchanged, records the restore, and never replaces a lab unasked | OQ-RI-6 |
| URS-AC-01 | §11.10(d), §11.100(a), §11.300(a) | 7.11.3 a) | keeps usernames unique and deactivates accounts instead of deleting them | OQ-AC-1 |
| URS-AC-02 | §11.10(d), (g) | 7.11.3 a), 8.4.2 | serves nothing without a sign-in and keeps admin functions from members | OQ-AC-2 |
| URS-AC-03 | §11.200(a)(3) | 7.11.3 a) | stores passwords only as salted scrypt hashes and refuses short ones | OQ-AC-3 |
| URS-AC-04 | §11.300(d) | 7.11.3 a) | writes sign-ins, sign-outs and failed attempts to the audit trail | OQ-AC-4 |
| URS-AC-05 | §11.300(d) | 7.11.3 a) | pauses sign-in and signing after eight wrong passwords | OQ-AC-5 |
| URS-AC-06 | §11.10(d) | 7.11.3 a) | signs a person out after the idle time an admin has set | OQ-AC-6 |
| URS-AC-07 | §11.200(a)(3), §11.300(c) |  | ends every session of an account when its password changes | OQ-AC-7 |
| URS-AC-08 | §11.10(g) | 7.11.3 a) | keeps credentials, sessions and settings out of reach of the assistant | OQ-AC-8 |
| URS-AC-09 | §11.10(g) |  | checks the current password, without opening a session, before a password change | OQ-AC-7 |
| URS-AC-10 | §11.10(d) | 7.11.3 a) | is off until an admin sets it up, and then gives a session only for an ID token it can verify | OQ-AC-9 |
| URS-AC-11 | §11.10(d), §11.200(a)(1), §11.300(d) | 7.11.3 a) | ties an identity to one account, records sign-ins and refusals, and still asks for a password to sign | OQ-AC-9 |

## Requirements by clause

The same matrix read the other way, for the clauses that have at least one software control.

| Clause | Requirements |
|---|---|
| §11.10(a) | URS-AT-03, URS-AT-10, URS-RI-07, URS-RI-08, URS-RI-09 |
| §11.10(b) | URS-AT-05, URS-RI-06 |
| §11.10(c) | URS-AT-07, URS-AT-10, URS-RI-02, URS-RI-04, URS-RI-05, URS-RI-10, URS-RI-11, URS-EQ-03, URS-DV-02 |
| §11.10(d) | URS-AC-01, URS-AC-02, URS-AC-06, URS-AC-10, URS-AC-11 |
| §11.10(e) | URS-AT-01, URS-AT-02, URS-AT-03, URS-AT-04, URS-AT-05, URS-AT-06, URS-AT-07, URS-AT-08, URS-AT-09, URS-AT-10, URS-RI-11, URS-EQ-01, URS-DV-01, URS-IF-01 |
| §11.10(f) | URS-ES-05, URS-ES-09, URS-RI-01, URS-EQ-02, URS-CC-02 |
| §11.10(g) | URS-ES-04, URS-ES-07, URS-ES-10, URS-AC-02, URS-AC-08, URS-AC-09, URS-ES-11, URS-TR-02, URS-CC-01 |
| §11.10(i) | URS-TR-01, URS-TR-02 |
| §11.10(k) | URS-RI-03, URS-CC-01, URS-CC-02 |
| §11.50(a) | URS-ES-02, URS-ES-07, URS-ES-08, URS-TR-01, URS-DV-01 |
| §11.50(b) | URS-ES-03, URS-ES-06, URS-RI-06 |
| §11.70 | URS-ES-03, URS-ES-08, URS-RI-02, URS-RI-09, URS-EQ-03, URS-DV-02 |
| §11.100(a) | URS-AC-01 |
| §11.200(a)(1) | URS-ES-01, URS-ES-06, URS-ES-10, URS-ES-11, URS-AC-11 |
| §11.200(a)(2) | URS-ES-04 |
| §11.200(a)(3) | URS-AC-03, URS-AC-07 |
| §11.300(a) | URS-AC-01 |
| §11.300(c) | URS-AC-07 |
| §11.300(d) | URS-AC-04, URS-AC-05, URS-AC-11 |
