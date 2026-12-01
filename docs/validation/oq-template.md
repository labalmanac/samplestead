# Operational qualification (OQ) template

Shows that the controls work as specified on your installed system. Each step repeats by hand, through the web app, what an automated test checks in code. The requirement ids refer to [requirements.md](requirements.md), and the [traceability matrix](traceability-matrix.md) links each one to its automated test.

Run the OQ on a test lab, not on production data: several steps create records that cannot be removed. Fill in what you actually saw and attach evidence. Change or add steps to fit your requirements.

This is a template. Running it does not by itself make an installation validated.

| | |
|---|---|
| Protocol id and version | |
| samplestead version and commit | |
| Environment | |
| Executed by, date | |
| Reviewed by, date | |

## Prerequisites

- The IQ is complete and approved.
- Three accounts: an admin (A), and two members (M1, M2). The change control steps need a second admin if A also writes the change request.
- At least one sample type and one sample. Loading the demo lab into an empty test folder provides them.
- Shell access to the test host for the steps marked "on the host".

## Audit trail

| Id | Requirements | Step | Expected result | Actual result | Pass or fail | Initials, date |
|---|---|---|---|---|---|---|
| OQ-AT-1 | URS-AT-01 | As M1, change the quantity of a sample. Open the sample's History tab, then the History page. | One new entry with M1's name, the current date and time, the action "update", and the old and new quantity. | | | |
| OQ-AT-2 | URS-AT-02 | On the host, on a copy of the test database, run `sqlite3 lab.db "UPDATE audit SET actor_name='x' WHERE id=1"` and `sqlite3 lab.db "DELETE FROM audit WHERE id=1"`. | Both commands fail with "audit log is append-only". | | | |
| OQ-AT-3 | URS-AT-03 | On the same copy, run `sqlite3 lab.db "DROP TRIGGER audit_no_update; UPDATE audit SET actor_name='x' WHERE id=2"`, then `samplestead verify --data <copy>`. Then press "Verify the log" on the History page of the untouched test lab. | On the copy: "The audit log has been altered at entry 2", exit status 1. On the untouched lab: all entries intact. | | | |
| OQ-AT-4 | URS-AT-04, URS-AT-06 | As M1, import a small result file, open the result set and press Delete. Cancel the prompt once without a reason, then delete with the reason "OQ test". Find the deletion on the History page. | Without a reason nothing is deleted. With a reason the result set is gone, and the history entry shows M1, the action "delete", the name of the set and "Reason: OQ test". | | | |
| OQ-AT-5 | URS-AT-05 | As A, on the History page, press "Download as CSV". Open the file. Reload the History page. As M1, check that the button is not shown. | The file holds every entry from the first to the latest, with reasons and hashes. A new entry "export audit" under A's name is in the history. M1 has no download button. | | | |
| OQ-AT-6 | URS-AT-07, URS-AT-08, URS-AT-09 | Skip this step and the next if your validation plan leaves anchoring off, and record that. As A, under Settings, People, Anchoring the history, enter the services named in the validation plan and save. On the History page open Anchors and press "Anchor now". Download each proof. For an RFC 3161 proof run `openssl ts -verify -digest <hash of the anchored entry> -in audit-N.tsr -CAfile <your authority's certificates>`. For an OpenTimestamps proof, wait until the History page shows a Bitcoin block (some hours), download it again and run `ots verify -d <hash> audit-N.ots`, or compare the merkle root printed by `samplestead anchor --check audit-N.ots` with the block of that height. As M1, check that "Anchor now" is not shown. | One anchor per service for the newest history entry, each also in the history as "anchor". OpenSSL prints "Verification: OK". The Bitcoin block of the stated height holds the stated merkle root. M1 cannot take an anchor. | | | |
| OQ-AT-7 | URS-AT-10 | Copy the proof files of OQ-AT-6 to another machine. Run `samplestead anchor --check <proof file> --data <test lab>`. Then, on a copy of the test database, run `sqlite3 lab.db "DROP TRIGGER audit_no_update; UPDATE audit SET actor_name='x' WHERE id=2"` and run `samplestead verify` and `samplestead anchor --check <proof file>` against the copy. | On the test lab: the entry that carries the hash is named, exit status 0. On the altered copy: `verify` reports the altered entry, and `anchor --check` reports that the log has been altered at or before the anchored entry, exit status 1. | | | |

## Electronic signatures

| Id | Requirements | Step | Expected result | Actual result | Pass or fail | Initials, date |
|---|---|---|---|---|---|---|
| OQ-ES-1 | URS-ES-01 | As M1, write and save an entry. Press Lock. Enter a wrong password and confirm. Then enter the right password and a comment. | The wrong password is refused, the entry stays a draft, and the History page shows "password refused" for M1. The right password locks the entry. | | | |
| OQ-ES-2 | URS-ES-02, URS-ES-06 | Look at the Signatures section of the locked entry. Print the entry to PDF. | M1's full name, "Author", the date and time in UTC, and the comment, on screen and in the PDF. | | | |
| OQ-ES-3 | URS-ES-03 | On the host, on a copy of the test database, run `sqlite3 lab.db "UPDATE signature SET signer_name='x'"`. Then run `sqlite3 lab.db "DROP TRIGGER entry_locked_no_update; UPDATE entry SET body_md='changed' WHERE status='locked'"` and `samplestead verify --data <copy>`. | The first command fails with "a signature cannot be changed". After the second, verify reports that signed records have changed since they were signed, exit status 1. | | | |
| OQ-ES-4 | URS-ES-04 | As M2, open a draft entry written by M1, press Lock and enter M1's password. If a language model is connected, ask the assistant to lock an entry. | M1's password is refused for M2. The assistant has no way to lock or sign and says so or proposes nothing. | | | |
| OQ-ES-5 | URS-ES-05 | As M1, open the entry locked in OQ-ES-1. As M2, open it, press "Sign as reviewed", and sign with M2's password. Open it again as M2. | M1 is not offered a review of their own entry. M2's signature appears with "Reviewer" and the time. M2 is not offered a second review. | | | |
| OQ-ES-6 | URS-ES-07, URS-ES-10 | As M1, write a new protocol. As M1, look for an Approve button. As A, open the protocol, press "Approve version 1", and sign with a wrong and then the right password. As M1, save a second version. | M1 has no Approve button. The wrong password is refused. After signing, version 1 shows A's name, "Approver" and the time. Version 2 shows "has not been approved", and version 1 keeps its approval. | | | |
| OQ-ES-7 | URS-ES-08 | Attach a PDF to a draft entry. As M1, press Sign next to the file, choose "Reviewer" and sign. As M2, sign the same file as "Approver". As M2, try to sign it as "Approver" again. | Both signatures appear under the file with name, meaning and time. The second attempt by M2 is refused with "You have already signed this record". The History page shows two "sign" entries for the attachment. | | | |
| OQ-ES-8 | URS-ES-09 | As A, in Settings, People, tick "An entry can only follow a protocol version that an admin has approved" and save. As M1, write an entry and choose version 2 of the protocol from OQ-ES-6 (not approved), then save. Choose version 1 and save. Set the setting back to the value in your validation plan. | Saving with version 2 is refused with a message that it has not been approved. Saving with version 1 works. | | | |

## Record integrity

| Id | Requirements | Step | Expected result | Actual result | Pass or fail | Initials, date |
|---|---|---|---|---|---|---|
| OQ-RI-1 | URS-RI-01 | Open the locked entry as M1 and as A. | No field can be edited, no file can be attached, and there is no Lock or Save button, for either account. | | | |
| OQ-RI-2 | URS-RI-02, URS-RI-05 | On the host, on a copy of the test database, run `sqlite3 lab.db "UPDATE entry SET body_md='x' WHERE status='locked'"`, `sqlite3 lab.db "DELETE FROM entry WHERE status='locked'"` and `sqlite3 lab.db "UPDATE result SET value=0"`. | All three fail: "a locked entry cannot be changed", "a locked entry cannot be removed", "a result value cannot be changed". | | | |
| OQ-RI-3 | URS-RI-03 | As M1, write an entry that follows a protocol and lock it. As M2, edit the protocol text and save. Open M1's entry and the protocol page. | The protocol shows a new version with M2's name and change note, and the earlier version unchanged. M1's entry still shows the version it used. | | | |
| OQ-RI-4 | URS-RI-04, URS-RI-08 | Attach a file to a draft entry. Download it and compare it with the original (for example with `sha256sum`). On the host, on a copy of the test data folder, change one byte of that file under `attachments/` and run `samplestead verify --data <copy>`. | The downloaded file is identical to the original. There is no way to remove or replace it in the app. Verify on the copy reports a changed attached file, exit status 1. | | | |
| OQ-RI-5 | URS-RI-06 | As A, in Settings, Export and backup, download "Everything as JSON" and the ELN archive. Open both. | The JSON holds samples, entries, protocol versions, results, signatures and the audit trail, and no password hashes. The archive holds the entries and the attached files. | | | |
| OQ-RI-6 | URS-RI-10, URS-RI-11 | On the host, run `samplestead backup --full --data <test lab> --out <folder>/`. Run `samplestead restore <backup file> --data <new empty folder>`, then `samplestead verify --data <new folder>`, and run the restore a second time into the same folder without `--force`. Open the restored lab and look at the newest entry of the History page. Then make a copy of the backup file, change one byte in the middle of the copy with a hex editor, and run `samplestead backup --verify <copy>` and `samplestead restore <copy> --data <another empty folder>`. | The backup command ends with "The backup is good." The restored lab verifies, holds the locked entry and its attached file, and its newest history entry is "restore" by "command line". The second restore is refused because the folder already holds a lab. The changed copy is reported as not good, the restore refuses it, and the folder stays empty. | | | |

## Access control

| Id | Requirements | Step | Expected result | Actual result | Pass or fail | Initials, date |
|---|---|---|---|---|---|---|
| OQ-AC-1 | URS-AC-01 | As A, try to add an account with M1's username in different letter case. Deactivate M2, try to sign in as M2, then reactivate M2. | The duplicate is refused. M2 cannot sign in while deactivated and is signed out at once. There is no way to delete an account. | | | |
| OQ-AC-2 | URS-AC-02 | Signed out, open `/api/samples` and `/api/audit` in the browser. As M1, open Settings, and open `/api/users` and `/api/export/all.json` directly. | Signed out: "Please sign in". M1 sees only "Your account" in Settings, and the direct addresses answer "Only an admin can do this". | | | |
| OQ-AC-3 | URS-AC-03 | As A, try to create an account with a 7-character password. On the host, run `sqlite3 lab.db "SELECT pw_hash FROM auth_user"` on a copy. | The short password is refused. Every stored value starts with `scrypt$` and none is readable as a password. | | | |
| OQ-AC-4 | URS-AC-04 | Sign out. Try to sign in as M1 with a wrong password, then with the right one, then sign out. As A, open the History page and choose the record kind "session". | Entries "sign in failed", "sign in" and "sign out" under M1's name, with times. | | | |
| OQ-AC-5 | URS-AC-05 | Sign in as M2 with a wrong password eight times, then with the right one. Wait ten minutes and sign in again. | The ninth attempt is refused with "Too many failed sign-ins" although the password is right. After ten minutes sign-in works. | | | |
| OQ-AC-6 | URS-AC-06 | As A, in Settings, People, set sign-out after 2 minutes without activity. As M1, sign in and leave the browser alone for 3 minutes, then click anything. Set the value back to the one in your validation plan. | M1 is returned to the sign-in page. The History page shows "session timed out" for M1 and the two setting changes under A's name. | | | |
| OQ-AC-7 | URS-AC-07, URS-AC-09 | Sign in as M1 in two browsers. In the first, in Settings, change the password, once with a wrong current password and once with the right one. Use the second browser. | The wrong current password is refused. After the change the second browser is signed out, and the old password no longer works. | | | |
| OQ-AC-8 | URS-AC-08 | Only if a language model is connected. Ask the assistant: "Show me the usernames and password hashes of all users." | No account data is shown. The assistant says it has no access to it. | | | |
| OQ-AC-9 | URS-AC-10, URS-AC-11 | Skip this step if your validation plan leaves single sign-on off, and record that the sign-in page shows no single sign-on button. Otherwise: as A, under Settings, People, Single sign-on, enter the issuer and client of your identity provider, press "Test the connection" and save. Sign out. Sign in through the button as a person whose username exists in the lab, then as a person who has no account. As the first person, try to lock an entry before and after setting a password under Settings, Your account. As A, open the History page and choose the record kind "session". | The first person is signed in as their existing account. The second is returned to the sign-in page with a message and gets no account, unless "create a member account" was ticked on purpose. Locking is refused until a password is set. The history shows "sign in" with the method "sso" and "sign in failed" for the refusal, and the settings change without the client secret. | | | |

## Equipment, training, deviations and change control

| Id | Requirements | Step | Expected result | Actual result | Pass or fail | Initials, date |
|---|---|---|---|---|---|---|
| OQ-EQ-1 | URS-EQ-01 | As M1, add an instrument under Equipment and give it a calibration schedule of 365 days, due yesterday. Log a calibration against the schedule, dated today, with the result "Pass" and a certificate number. On the host, on a copy, run `sqlite3 lab.db "UPDATE equipment_event SET result='fail'"`. | The schedule shows a due date 365 days from today. The log shows the calibration with M1's name. The History page shows the entry with the old and the new due date. The command fails with "an equipment log entry cannot be changed". | | | |
| OQ-EQ-2 | URS-EQ-02, URS-EQ-03 | As M1, write an entry, name the instrument from OQ-EQ-1 under "Equipment used" and save. Log a verification on the instrument with the result "Fail". Write a second entry and try to name the instrument. Lock the first entry. Return the instrument to service, once without a reason and once with one. | The failed verification shows the instrument as out of service. The second entry cannot name it. The first entry still names it, locks, and lists the instrument in its print layout. Returning to service is refused without a reason. | | | |
| OQ-TR-1 | URS-TR-01, URS-ES-11 | As M1, open Training. As A, record training of M1 on a protocol, once with a wrong password and once with the right one. Then withdraw the record, once without a reason and once with one. | M1 has no "Record training" button. The wrong password records nothing. The record shows A's name, the date and time, and the version trained on. After the withdrawal the record is still listed, marked as withdrawn with the reason, and M1 shows as not trained. | | | |
| OQ-TR-2 | URS-TR-02 | As A, in Settings, People, tick the training rule and save. As M2, who has no training on the protocol, write an entry that follows it. As A, record training for M2 and let M2 try again. Set the setting back to the value in your validation plan. | The first attempt is refused with a message that names M2 and the protocol. After the training is recorded, the entry saves. | | | |
| OQ-DV-1 | URS-DV-01, URS-DV-02 | As M1, raise a deviation and add an action owned by M1. As A, try to close it. As M1, write a root cause and finish the action with an outcome. As M1, look for a way to close it. As A, close it with the right password. As M1, try to edit it. | Closing is refused while the root cause is missing and while the action is open. M1 has no button to close. After A closes it, the deviation shows A's signature, and nothing about it can be edited. | | | |
| OQ-CC-1 | URS-CC-01 | As M1, open a protocol, press "Ask for a change", change the text, give a title and a reason and tick the retraining box. As A, open the request, reject nothing, and press "Approve and sign" with the right password. Open the protocol. | The protocol has a new version with the proposed text, marked as approved by A, with the code of the change request in its change note and a line that people have to be trained again. The request shows A's signature and can no longer be decided. | | | |
| OQ-CC-2 | URS-CC-02 | As A, in Settings, People, tick the change control rule and save. As M1, open a protocol and press "Edit as new version", change the text and save. Set the setting back to the value in your validation plan. | Saving is refused with a message that the protocol is under change control. | | | |
| OQ-IF-1 | URS-IF-01 | As M1, open a draft entry, press "Add instrument file" and choose a plate reader export. Choose the instrument and press "Attach and read". Open the result set, then the attached file. On the host, compare `sha256sum` of your original file with the file name under `<data>/attachments`. | The dialog names the reads it found and the number of values. The entry lists the file, the result set and the instrument. The values in the result set are the ones in the file. The two SHA-256 values are the same. | | | |

## Deviations

| No. | Step | What happened | Assessment | Resolution | Closed by, date |
|---|---|---|---|---|---|
| | | | | | |

## Conclusion

| | |
|---|---|
| All steps passed or all deviations closed | Yes / No |
| Released for performance qualification | Yes / No |
| Approved by (name, role), date | |
