# Requirements

The requirements that the compliance controls in samplestead are designed to meet. Each one is checked by an automated test whose name starts with the same id (see the [traceability matrix](traceability-matrix.md)).

These are the project's requirements for its own controls. They are a starting point for a lab's user requirements specification, not a replacement for it. They do not cover the everyday functions of the product (samples, storage, imports, views), which are tested in the rest of the suite.

## Audit trail

| Id | Requirement |
|---|---|
| URS-AT-01 | Every change to a record writes an audit entry with the person, the time from the server clock in UTC, the action, the record, and the values before and after. |
| URS-AT-02 | An audit entry cannot be changed or removed. |
| URS-AT-03 | An audit entry altered behind the application is detected, and the first altered entry is named. Entries written by earlier releases keep verifying. |
| URS-AT-04 | A reason given for a change is stored with its audit entry and protected like the rest of the entry. |
| URS-AT-05 | An admin can take the whole audit trail as a file, and taking it is itself recorded. |
| URS-AT-06 | A result set cannot be deleted without a reason, and the deletion records the reason, the person and what was deleted. |
| URS-AT-07 | With anchoring switched on by an admin, the hash of the newest audit entry, and nothing else, is sent to the timestamping services that were set up. The proof is stored, recorded in the audit trail, and cannot be changed or removed. With anchoring off, nothing is sent. |
| URS-AT-08 | An OpenTimestamps proof is followed from the audit hash to the Bitcoin block it was committed to, and the block height and merkle root are stored once the calendar reports them. |
| URS-AT-09 | An RFC 3161 timestamp is stored only when its signature is valid for the certificate it carries and it is about the hash that was sent in that request. |
| URS-AT-10 | An audit trail that was rewritten after an anchor was taken is detected, by the stored anchors and by a proof file kept outside the database, also when its hash chain was rebuilt. |

## Electronic signatures

| Id | Requirement |
|---|---|
| URS-ES-01 | Signing asks for the signer's password again. A wrong or missing password signs nothing, changes nothing, and is recorded in the audit trail. |
| URS-ES-02 | A signature stores the signer's printed name as it was at signing, the date and time, and the meaning of the signature. |
| URS-ES-03 | A signature is bound to the content of the record it was made on. It cannot be changed or removed, and a signed record that was altered is detected. |
| URS-ES-04 | Only a signed-in person can sign, with their own password. The assistant, MCP clients, imports and system jobs cannot sign. |
| URS-ES-05 | A review is taken only from a person other than the author, once per person, and only on a locked entry. |
| URS-ES-06 | The signatures of an entry are shown with the entry, and the web API takes no signature without the signer's own password. |
| URS-ES-07 | A protocol version is approved by a signature that only an admin can give. An approval covers one version: a new version starts without one. |
| URS-ES-08 | An attached file can be signed by its author, a reviewer or an approver. The signature is bound to that file's content and name, and is given once per person and meaning. |
| URS-ES-09 | An admin can require that an entry follows only an approved protocol version. With the rule on, an unapproved version cannot be chosen, and an entry that follows one cannot be locked. |
| URS-ES-10 | The web API takes an approval only from an admin and a file signature only with the signer's own password, and shows both with the protocol and the file. |

## Record integrity

| Id | Requirement |
|---|---|
| URS-RI-01 | A locked entry cannot be edited, given new files or locked again through the application. |
| URS-RI-02 | A locked entry, its sample links, its files and its reviews are write-protected in the database itself. |
| URS-RI-03 | Protocol text is never edited in place. A change creates a new version, and earlier versions cannot be changed or removed. |
| URS-RI-04 | An attachment is stored under its SHA-256, cannot be changed or removed, and is part of what a signature covers. |
| URS-RI-05 | A result value cannot be changed in place. |
| URS-RI-06 | Every record, with the audit trail and the signatures, can be exported in open formats, and the full export contains no password hash. |
| URS-RI-07 | A lab created by the previous release upgrades with its audit trail intact, and its locked entries are protected after the upgrade. |
| URS-RI-08 | An attached file that was changed or removed on disk is detected. |
| URS-RI-09 | An upgrade that rebuilds the signature table keeps every signature unchanged and still write-protected. |
| URS-RI-10 | A full backup holds the database, the attached files and the anchor proofs, with a fingerprint of each. A backup in which a file, the audit trail or a signed record no longer matches is reported, and is not restored. |
| URS-RI-11 | A restore brings the audit trail back unchanged and adds one entry that records the restore. Sessions from before the backup do not work afterwards. A lab is never replaced unless that is asked for, and then it is moved aside, not deleted. |

## Access control

| Id | Requirement |
|---|---|
| URS-AC-01 | Usernames are unique without regard to case. An account is deactivated, never deleted, and a deactivated account cannot sign in. |
| URS-AC-02 | Nothing is served without a sign-in, and admin functions are refused for members. |
| URS-AC-03 | Passwords are stored only as salted scrypt hashes, never appear in the audit trail, and must be at least 8 characters long. |
| URS-AC-04 | Sign-ins, sign-outs and failed sign-in attempts are written to the audit trail. Text typed as the name of an unknown account is not stored. |
| URS-AC-05 | Eight wrong passwords within ten minutes pause sign-in and signing for that account. |
| URS-AC-06 | An admin can set an idle time after which a session ends. The timeout and the setting change are recorded. |
| URS-AC-07 | A password change ends every session of the account and is recorded. |
| URS-AC-08 | The assistant cannot read accounts, sessions or settings, and cannot write. |
| URS-AC-09 | Changing your own password needs the current password, which is checked without opening a new session. |
| URS-AC-10 | Single sign-on is off until an admin sets it up. With it on, a session is given only for an ID token that is signed by the configured provider, issued for this server, not expired, and bound to the sign-in that started in the same browser. The client secret never appears in the audit trail. |
| URS-AC-11 | An identity from the sign-in service is tied to one account, and an account to one identity of that service. Sign-ins and refusals through single sign-on are written to the audit trail. An account without a password cannot sign a record. |
