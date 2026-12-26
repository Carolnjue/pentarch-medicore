# Incident response plan: MediCore facilities and Pentarch Systems Solutions

This plan says what to do when patient data may have been exposed, changed or lost. Examples:
- a stolen computer, flash drive or phone;
- a PIN used by the wrong person;
- ransomware;
- a failed audit seal;
- a record sent to the wrong place.

It covers the facility (controller) and Pentarch Systems Solutions (PSS, the processor). It is an operational plan, not legal advice. Confirm the timelines against the current texts.

**Sources:**
- [Data Protection Act, 2019](https://www.odpc.go.ke/wp-content/uploads/2024/02/TheDataProtectionAct__No24of2019.pdf), s.43: the controller notifies the Commissioner "within seventy-two hours of becoming aware"; a processor notifies the controller "without delay and where reasonably practicable, within forty-eight hours"; affected data subjects are told in writing unless safeguards such as encryption mean this is not required (s.43(6)).
- [Data Protection (General) Regulations, 2021](https://www.odpc.go.ke/wp-content/uploads/2024/03/THE-DATA-PROTECTION-GENERAL-REGULATIONS-2021-1.pdf), reg. 37 and 38: what a notification must contain.
- Digital Health (Health Information Management Procedures) Regulations, final draft November 2024, reg. 7(2): notify the Digital Health Agency within 24 hours on Form 1, then report corrective measures within 48 hours of notifying. Reg. 9(1)(d)(vii) requires an incident response plan.
- Digital Health (Use of e-Health Applications and Technologies) Regulations, final draft November 2024, reg. 11(1)(f): the solution owner notifies DHA of breaches and the fix applied.

## 1. Roles

| Role | Facility | PSS |
|---|---|---|
| Incident lead | [Facility administrator] | [PSS support lead], +254 [number], info@pentarchsystemssolutions.co.ke |
| Clinical lead (patient safety) | [Medical officer in charge] | — |
| Technical responder | Pentarch support | [Engineer on call] |
| Records keeper | [Administrator] | [Support lead] |

## 2. Timeline at a glance

| When | Step | Who |
|---|---|---|
| 0 h (discovery) | Stop the harm (section 3) and start the incident log (section 6) | Whoever finds it → incident lead |
| Within 24 h | Notify the **Digital Health Agency** (Form 1), as the HIM Regulations require | Facility; PSS if its systems are involved |
| Within 48 h | Processor tells the controller (PSS → facility), if PSS finds it first | PSS |
| Within 72 h | Notify the **ODPC** where there is a real risk of harm, with the content in reg. 38 (section 5) | Facility |
| Within 48 h of the DHA notice | Corrective measures, mitigation and timelines report to DHA | Facility with PSS |
| As soon as practicable | Tell affected patients in writing, unless exempt under s.43(6) | Facility |
| Within 14 days | Review, lessons and changes (section 7) | Both |

## 3. First actions by incident type

| Incident | Immediate steps in MediCore and on site |
|---|---|
| **Computer or disk stolen** | Check Settings → *Protection on this computer* status, recorded in the last monthly check. If disk encryption was on, the data is protected: record this, because it may affect whether patients must be told (s.43(6)). Restore the latest encrypted backup onto a new computer. Reset every staff PIN (Staff & access) and reset two-step sign-in. |
| **Backup drive lost** | Confirm the file was a password-encrypted `.mcbak` (all backups since 2.2 are). Change where the backup password is kept. Make a new backup with a new password. |
| **PIN misused / account compromised** | Staff & access → Edit → set a new PIN (this signs out every device) or untick *Account active*. Check the audit trail for the account's sign-ins and actions. Switch on two-step sign-in. |
| **Audit seal broken** (`/api/audit/verify` shows `broken_at`) | Do not edit anything else. Take a backup immediately as evidence. Note the entry id. Pentarch compares it with the last good backup to find what changed. |
| **Ransomware or a damaged database** | Disconnect the computer from the network. Do not pay. Restore onto clean hardware from an off-site encrypted backup; restore is all-or-nothing and keeps a safety copy. Check the daily copies in `data/backups` only once the machine is clean. |
| **Record shared wrongly** (wrong patient, wrong facility, wrong phone) | Ask the recipient to delete it and confirm in writing. Record the patient(s) affected. Correct the record in MediCore; the correction is audited. |
| **Suspected flaw in MediCore** | PSS reproduces it in a test install, ships a fix, and records the change log (e-Health reg. 11(1)(a)–(b)). Facilities are told what to do until updated. |

## 4. Deciding whether a notification is needed

Answer these and record the answers in the log:
1. Was personal data (patients or staff) involved?
2. Was it confidential health data (sensitive under s.2)?
3. Was it protected, for example by disk encryption or an encrypted backup, so it cannot be read?
4. Is there a real risk of harm (reg. 37)?

If in doubt, notify DHA and the ODPC within the deadlines and explain the reasoning. Late notice is worse than a cautious one.

## 5. What the ODPC notice contains (General Regulations reg. 38(1))

1. When and how the breach was discovered.
2. A chronological account of the steps taken since.
3. How it happened, if known.
4. How many patients or staff are affected, and which data.
5. The possible harm to them.
6. What has been done and is planned to reduce harm.
7. Whether those affected or the public were told, and what they can do.
8. The name and contact details of the authorised representative.

If patients will not be told, give the grounds (reg. 38(2)).

## 6. Incident log (keep for every incident, even small ones)

| Field | Entry |
|---|---|
| Reference | IR-[year]-[number] |
| Found by / date and time | |
| What happened | |
| Data and people affected | |
| Systems (computer, backup, phone, MediCore version) | |
| Actions with times | |
| Notifications (DHA Form 1, ODPC, patients) with times | |
| Evidence kept (backup file, audit export, photos) | |
| Root cause | |
| Changes made | |
| Closed by / date | |

## 7. After the incident

- Within 14 days, hold a short review with the facility lead, the clinical lead and PSS. Record what worked, what did not, and the changes.
- Update the DPIA risks and this plan.
- Run a restore drill and an access review (Staff & access) in the same week.
