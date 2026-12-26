# Data protection impact assessment: MediCore at a typical clinic (worked template)

This is a filled-in example for a typical small private clinic using Pentarch MediCore. Each facility copies it, then replaces everything in [square brackets] and anything that does not match how it works.

It follows the elements set out in section 31(2) of the Data Protection Act, 2019:
- a description of the processing;
- an assessment of necessity and proportionality;
- an assessment of the risks;
- the measures to address them.

The Act says DPIA reports "shall be submitted sixty days prior to the processing of data" (s.31(5)), and that the Commissioner must be consulted where high risk remains (s.31(3)). Check the current ODPC guidance and portal for how to submit. This document is a working template, not legal advice.

**Sources:**
- [Data Protection Act, 2019](https://www.odpc.go.ke/wp-content/uploads/2024/02/TheDataProtectionAct__No24of2019.pdf)
- [Data Protection (General) Regulations, 2021](https://www.odpc.go.ke/wp-content/uploads/2024/03/THE-DATA-PROTECTION-GENERAL-REGULATIONS-2021-1.pdf)
- [ODPC DPIA guidance note](https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-on-Data-Protection-Impact-Assessment-1.pdf)
- Digital Health (Health Information Management Procedures) Regulations, final draft November 2024, reg. 9 to 22

## 0. Assessment details

| Item | Entry |
|---|---|
| Controller | [Clinic name], [KMHFR code], [address], Nairobi |
| Processor | Pentarch Systems Solutions (MediCore software, support; cloud relay if used) |
| Owner of this DPIA | [Clinic administrator] |
| Reviewed with | [Medical officer in charge], [Lab in-charge], Pentarch support |
| Date / next review | [date] / 12 months later, or sooner if processing changes (new integration, cloud hosting, new branch) |

## 1. Description of the processing

**Scale (example):**
- 2 clinicians, 4 nurses, 1 lab technician, 1 pharmacist, 2 receptionists, 1 cashier;
- about 40 outpatients a day;
- 10 beds and a maternity unit;
- SHA and two private insurers.

**System:**
- MediCore runs on one computer at the clinic (Windows, BitLocker on), with 5 tablets and phones on the clinic Wi-Fi using HTTPS.
- Data stays on that computer, plus an encrypted backup file copied weekly to [a flash drive kept in the safe / the owner's Google Drive].

**Data flows:**

| Flow | Data | From → to | Lawful basis (Act s.30, s.46) |
|---|---|---|---|
| Registration | Name, date of birth, sex, phone, ID, SHA number, next of kin, privacy choice | Patient → reception → MediCore | Provision of care by a health care provider (s.46(1)) |
| Triage and consultation | Vitals, history, examination, diagnosis (ICD-10), plan | Nurse or clinician → MediCore | As above |
| Laboratory | Orders, structured results, validation | Clinician ↔ lab → MediCore | As above |
| Pharmacy | Prescriptions, dispensing, controlled-drug register | Clinician → pharmacist → MediCore | As above; Pharmacy and Poisons Board record keeping |
| Billing and claims | Bill lines, payments, M-Pesa references, SHA claim | Cashier → MediCore → SHA portal (manual today; AfyaLink later) | Contract with the patient; the claim the patient asked for |
| Reports | MOH 705 and 711 counts (no names) | MediCore → sub-county HRIO | Legal obligation (statutory reporting) |
| Referrals | Referral note with clinical summary | Clinician → receiving facility (printed) | Care, with the patient's agreement |
| Backups | Whole database, encrypted | MediCore → flash drive / cloud folder | Security of processing (s.41) |
| Support | Remote session when the clinic asks | Pentarch support → MediCore | Processor contract (s.42) |

## 2. Necessity and proportionality

- **Minimum data.** Registration asks only for what care, identification and claims need. National ID is optional, and the age can be estimated when the date of birth is unknown.
- **Purpose limitation.** Data is used for care, payment, statutory reporting and stock control only. Nothing is sold or used for marketing; the HIM Regulations reg. 20 makes market research use an offence.
- **Retention.** Clinical records are kept as health regulations require. Archiving is proposed after 20 years of inactivity (HIM draft reg. 11). Sample data is removed before going live.
- **Transparency.** The privacy notice is read at registration, and the patient's sharing choice is recorded with who took it and when.
- **Data-subject rights.** Under the General Regulations: access within 7 days (reg. 9(4)); rectification within 14 days (reg. 10(4)); erasure answered within 14 days, subject to legal duties to keep records (reg. 12). The HIM draft asks for corrections within 72 hours (reg. 15(3)); the clinic applies the shorter period.

## 3. Risks

Likelihood (L) and impact (I) are each rated 1 (low) to 3 (high); risk = L × I.

| # | Risk to patients | L | I | Risk |
|---|---|---|---|---|
| R1 | Clinic computer stolen and records read | 2 | 3 | 6 |
| R2 | Shared or overlooked PINs let someone open records they should not | 2 | 3 | 6 |
| R3 | Records intercepted on the clinic Wi-Fi | 2 | 3 | 6 |
| R4 | Backup flash drive lost | 2 | 3 | 6 |
| R5 | Wrong drug given because an allergy was missed | 1 | 3 | 3 |
| R6 | Disk failure or ransomware loses records | 2 | 3 | 6 |
| R7 | A staff member edits or deletes records and hides it | 1 | 3 | 3 |
| R8 | Data shared with SHA or other facilities beyond what is needed, or without the patient's knowledge | 1 | 2 | 2 |
| R9 | Pentarch support access misused | 1 | 3 | 3 |
| R10 | Results released before checking | 1 | 3 | 3 |

## 4. Measures (MediCore features plus clinic routines)

| Risk | Measures | Residual risk |
|---|---|---|
| R1 | BitLocker or EFS on, shown as a green badge in Settings; screen locks; the computer kept in a locked room after hours | 2 |
| R2 | Personal usernames; PINs stored as salted hashes; lockout after 5 wrong PINs; two-step sign-in for administrators; role checks on every action; demo accounts switched off when sample data is removed; staff list reviewed quarterly | 2 |
| R3 | HTTPS on the LAN with the clinic's own certificate on every device; WPA2/3 Wi-Fi with a separate guest network | 2 |
| R4 | Backups encrypted with AES-256-GCM and a password kept apart from the drive | 1 |
| R5 | Server-side drug-allergy check needing a written reason to override; allergy banner on every visit | 1 |
| R6 | Daily automatic copies for 7 days; weekly encrypted backup off the computer; restore is all-or-nothing with a safety copy; quarterly restore drill | 2 |
| R7 | Audit trail of every action, sign-in and record opening, sealed with a hash chain; owner checks `Audit trail → verify` monthly | 1 |
| R8 | Sharing consent recorded; claims carry only claim data; reports carry counts only; future AfyaLink sharing checks consent in code (integration design §6) | 1 |
| R9 | A random support PIN per installation, 7-day support sessions, all actions audited; support only when the clinic asks; processor contract | 1 |
| R10 | Second-person validation of in-house results; validated results locked | 1 |

## 5. Outcome

- [ ] All residual risks are 2 or below: proceed, with the routines above written into the clinic's procedures.
- [ ] Any residual risk of 3 or above: consult the Commissioner before processing (Act s.31(3)).
- [ ] Submit to the ODPC as required and keep a copy in the facility file. Re-assess before switching on AfyaLink/SHA integration or cloud hosting.

**Signed:** [Clinic administrator] ……… [date]. **Reviewed:** [Medical officer in charge] ……… [date].
