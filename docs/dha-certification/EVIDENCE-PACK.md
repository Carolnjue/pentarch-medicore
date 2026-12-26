# Pentarch MediCore: DHA certification evidence pack (working draft)

**Product:** Pentarch MediCore 2.2, by Pentarch Systems. **Vendor:** Pentarch Systems Solutions, Nairobi. **Prepared:** 26 December 2026.

This pack maps every requirement we could find in the public texts to the MediCore feature that meets it, or to the gap and the work that will close it. It is the base for the DHA self-attestation (e-Health Applications Regulations, reg. 8(2)) and for the evidence sent to DHA certification.

**Status key:**
- **Met:** built and covered by an automated test (test ids refer to `/home/claude/qa` and `results.jsonl`).
- **Partly:** built, with a stated limit.
- **Gap:** not built yet; the plan is in the "Action" column.

## Sources used (public)

- **E-Health Regs:** Digital Health (Use of e-Health Applications and Technologies) Regulations, final draft 19 Nov 2024 ([KICTANet copy](https://posts.kictanet.or.ke/wp-content/uploads/2024/12/FINAL-Digital-Health-Use-of-e-Health-Applications-and-Technologies-Regulations-2024-19.11.2024-1.pdf)).
- **HIM Regs:** Digital Health (Health Information Management Procedures) Regulations, final draft 19 Nov 2024 ([KICTANet copy](https://posts.kictanet.or.ke/wp-content/uploads/2024/12/FINAL-Digital-Health-Health-Information-Management-Regulations-19.11.24-1.pdf)). Parliament's record of the 2025 regulations is in the [Bunge library](https://libraryir.parliament.go.ke/items/e459ef51-6fce-45e2-9266-d4cb376d8e45/full).
- **Exchange Regs:** Digital Health (Data Exchange) Regulations, final draft 19 Nov 2024 ([KICTANet copy](https://posts.kictanet.or.ke/wp-content/uploads/2024/12/FINAL-Digital-Health-Data-Exchange-Regulations-2024-19.11.2024-1.pdf)).
- **eClaims IG:** Kenya eClaims FHIR Implementation Guide 0.1.0, CI build, not an authorised publication ([conformance](https://build.fhir.org/ig/IntelliSOFT-Consulting/Kenya-eClaims-FHIR-IG/conformance.html)).
- **AfyaLink:** DHA AfyaLink systems integration stages ([progress report](https://afyalink.dha.go.ke/systems-integration-progress)).
- **SHA HMIS directive and certification steps** (press): [Kenyans.co.ke](https://www.kenyans.co.ke/news/124812-sha-makes-accredited-hmis-mandatory-all-healthcare-providers), [The Kenya Times](https://thekenyatimes.com/health/how-to-move-from-sha-portal-to-hmis/), [The Kenya Times, Dec 2026](https://thekenyatimes.com/health/dha-sha-hmis-transition/).
- **DPA:** Data Protection Act 2019.

**Caveat:** the regulation texts used are the November 2024 final drafts. Check the clause numbers against the gazetted versions before the application goes in. The DHA Certification Framework and the Kenya Health Data Governance Framework, which the regulations refer to, were not publicly available to us. Ask DHA for them when applying.

## A. Certification process (E-Health Regs)

| Ref | Requirement | MediCore position | Status | Action / evidence |
|---|---|---|---|---|
| 4(1), 7(5) HIM | Facilities must use a DHA-certified solution | Not yet certified | **Gap** | Apply; this pack is the base |
| 8(2) | Self-attestation before applying | Sections B–F below are the draft attestation | Partly | Fill in the official form (First Schedule) |
| 8(3)(a)–(c) | Proof of fee payment; incorporation; health data controller particulars | PSS business name registration exists | Gap | Fee KES 20,000 application + KES 500,000 hospital-wide HMIS testing (Second Schedule). Attach the business registration certificate |
| 8(3)(d) | System manual and requirements specification | User manual at `web/public/manual`; this pack; `docs/SECURITY.md`; `docs/dha-certification/AFYALINK-SHA-INTEGRATION-DESIGN.md` | Partly | Write a formal requirements specification (SRS) from the test matrix |
| 8(3)(f) | ODPC registration as data controller and processor | Checklist ready (`ODPC-REGISTRATION-CHECKLIST.md`) | **Gap** (to file) | Register PSS as processor; each facility registers as controller |
| 8(3) | Security, privacy and confidentiality policy | Controls documented in `docs/SECURITY.md` | Partly | Turn it into a signed policy |
| 8(3) | Backup and recovery policy | Encrypted backup; all-or-nothing restore with staged verification and rollback; daily automatic copies (`server/backup.js`) | Met (technical) | API Backup ×6; R3 Restore ×10. Write the policy document |
| 8(3) | Cyber security assessment report | Scope written (`PEN-TEST-SCOPE.md`) | **Gap** (to commission) | Commission the external test |
| Schedule | Tax compliance certificate; DPIA report | — | Gap | Get the KRA TCC; DPIA template in section F |
| 10(3)–(4) | Certificate valid 2 years; re-certify | — | Planned | Diary renewal at 22 months |
| 11(1)(a)–(b) | Updates, bug fixes, change logs | Git history (signed commits, Stevedenzel Mungai); `version.txt` | Met | Publish release notes per version |
| 11(1)(c)–(d) | Data quality assessments, with records | Server validation: impossible vitals, future dates, duplicates, price rules (tests "API Triage", "API OPD") | Partly | Add a monthly data-quality report (missing ICD-10, missing consent, unvalidated results) |
| 11(1)(e) | Tell DHA about changes affecting security, function, reporting or interoperability | — | Process | Release checklist item |
| 11(1)(f), HIM 7(2) | Breach notification: DHA within 24 h (Form 1); ODPC per DPA s.43; corrective report within 48 h | `INCIDENT-RESPONSE-PLAN.md` | Partly | Adopt and rehearse at each facility |
| 12(2) | Comply with changed standards within 6 months | — | Process | Standards watch owner at PSS |

## B. Functionality and data quality (E-Health Regs 6(1)(a), (b))

| Area | MediCore feature | Status | Evidence (tests) |
|---|---|---|---|
| Registration with unique number, duplicate check | MRN, duplicate phone/name and ID blocks (`POST /api/patients`) | Met | API OPD; UI Registration |
| Triage (Kenya ETAT+ levels), vitals with range checks | `POST /api/visits/:id/vitals` | Met | API Triage; UI Triage |
| Consultation with ICD-10 diagnosis | Notes with `dx_code` | Met | UI Consultation |
| Laboratory: order, sample, result, second-person validation, lock | `server/index.js` lab routes; structured panels (FBC, UEC, LFT, lipids, TFT, urinalysis) with sex-specific and critical ranges | Met | API Lab; R2 Lab panels; UI Lab panel |
| Pharmacy: FEFO, loose units, controlled drugs register, drug-allergy check | `deduct()`, `allergyConflicts()` | Met | API Pharmacy; API Safety; UI Safety |
| Inpatient: admission, MAR, observations, transfer, discharge summary | Wards routes | Met | API Wards; UI Wards |
| Maternity: ANC, partograph, delivery | Pregnancy routes | Met | API Maternity; UI Maternity |
| Referrals with clinical summary | `/api/referrals` | Met | API/UI Referrals |
| Billing, split payment, SHA/insurance payer, claims register | Bills, payments in integer cents | Met (local) | API Billing; UI Billing; R2 Money |
| Reporting: MOH 705A/B, MOH 711 | `/api/reports/moh705`, `/moh711` | Partly | DHIS2 push and MOH 717/710 not built |
| Alerts | Abnormal and critical lab flags; allergy alerts; expiry and reorder alerts; dashboard "to do" list | Met | R2 Lab panels; API Safety |

## C. Information security (HIM Regs 9)

| Ref | Requirement | MediCore control (file / function) | Status | Evidence |
|---|---|---|---|---|
| 9(1)(a)(i)–(ii) | Unique usernames; strong passwords | Unique usernames enforced; 4–8 digit PINs, scrypt-hashed (`guard.js`) | Partly | Add a "minimum 6-digit PIN" policy option; two-step covers the strength gap |
| 9(1)(a)(iii) | Limit failed logins | 5 per account, 30 per connection, rising lockout (`guard.js` `failed`) | Met | API Security "locks after 5 wrong PINs" |
| 9(1)(a)(iv) | Multi-factor authentication | TOTP two-step sign-in, one-time-use codes (`/api/me/mfa/*`) | Met (optional) | R2 Two-step ×7. Make it compulsory for admins at certification |
| 9(1)(b)(ii) | Least privilege | Role checks on every write and clinical read (`index.js` `RULES`); cashier sees no clinical detail | Met | API Security ×14; UI Roles ×3 |
| 9(1)(b)(iii) | Regular access reviews | Staff list with roles, branch, two-step status; audit of every sign-in | Partly | Add a quarterly "review access" reminder and sign-off record |
| 9(1)(b)(iv) | Restricted superuser | Pentarch support account with a per-install random PIN, 7-day sessions, audited | Met | API Superadmin |
| 9(1)(b)(v) | Provider account linked to their DHA identifier | — | **Gap** | Add a health worker registry ID (and KMPDC/NCK/PPB number) to users; look it up through AfyaLink health worker search |
| 9(1)(b)(vi) | Client account linked to national ID | National ID / birth certificate and SHA number fields | Partly | Client registry verification (integration design §4.1) |
| 9(1)(c)(i) | Secure, tamper-proof logs with time, user, action | Audit trail hash-chained with SHA-256 (`db.js` `auditInsert`); `/api/audit/verify` | Met | R2 Audit seal ×2 |
| 9(1)(c)(ii) | Keep logs ≥ 20 years | No automatic deletion; logs travel in backups | Met (no purge) | Document it in the retention policy |
| 9(1)(c)(iv) | Quarterly log review | Audit trail report with CSV export | Partly | Add a review sign-off record |
| 9(1)(d)(iii) | Encryption at rest and in transit | HTTPS on the LAN with a self-signed certificate (`security.js`); at-rest via BitLocker, EFS, LUKS or FileVault, checked and shown in Settings | Partly | R2 HTTPS ×2, R2 At rest. Go-live rule: disk encryption on. Application-level database encryption (SQLCipher) is on the roadmap |
| 9(1)(d)(i), (vii) | Firewall, intrusion detection, vulnerability assessment, incident response | Rate limits on public forms; forwarded-for trusted only from loopback | **Gap** | External pen test; IR plan; Windows Firewall rule in the installer |
| 9(1)(e) | Encrypted backups, restricted access | AES-256-GCM `.mcbak`, admin only, password needed | Met | API Backup ×6; UI Backup |
| — | Session security | HttpOnly SameSite=Strict session cookie, CSRF value on every write, tokens stored as SHA-256 hashes; the old header is accepted for one release | Met | R2 Sessions ×3; R3 Cookies ×9 |

## D. Privacy, consent and data-subject rights (HIM Regs 10–22; DPA 2019)

| Ref | Requirement | MediCore position | Status | Action |
|---|---|---|---|---|
| HIM 10(2), 14(4)(b); Exch 20(10) | Access to and sharing of identifiable data needs authorisation or consent | Privacy notice at registration; sharing consent recorded with user and time (`setConsent`), audited | Met (capture) | Enforce at exchange time: no SHR or SHA push without consent, except claims the patient asked for (design §6) |
| DPA s.29 | Notice to the data subject | Notice text on the registration form | Met | Print a notice poster for the facility |
| HIM 15 | Correction within 72 h of a written request | Records editable, every edit audited | Partly | Add a "correction request" register with a 72-hour timer |
| HIM 17 | Patient access to their record | Not in MediCore (the national patient portal holds the SHR) | n/a / Gap | Printable patient summary exists through the referral note; add a "patient copy" print |
| HIM 11 | Archive after 20 years inactive; notice in year 20 | No archiving | Gap (long-term) | Not urgent: the first records reach 20 years in 2046 |
| HIM 7(2); DPA s.43 | Breach notification | `INCIDENT-RESPONSE-PLAN.md`: 24 h DHA, 48 h processor to controller, 72 h ODPC, contents per reg. 38 | Partly | Adopt at each facility |
| DPA s.31 | DPIA for high-risk processing | Worked template for a clinic (`DPIA-TEMPLATE-CLINIC.md`) | Partly | Each facility completes and submits its own (s.31(5): 60 days before processing) |

## E. Interoperability (E-Health Regs 6(1)(d); Exchange Regs; eClaims IG)

| Ref | Requirement | MediCore position | Status | Plan |
|---|---|---|---|---|
| Exch 12(2) | Use the national health data dictionary | ICD-10 for diagnoses; local codes for tests and items | Gap | Map to the dictionary once DHA shares it |
| Exch 13 | Register clients through a certified solution in the Client Registry (ID, passport, birth certificate) | Fields captured locally | **Gap** | Design §4.1 |
| Exch 14 | Facility registry accuracy | KMHFR code in settings | Partly | Pull the facility record from the registry at setup |
| Exch 16 | Health worker registry with proof of licence | — | **Gap** | Design §4.2 |
| Exch 20(4), (6) | Update the Shared Health Record within 24 h of each encounter (7 days if offline) | — | **Gap** | Outbox with a 24-hour SLA, built for offline use (design §5) |
| Exch 20(5) | Encrypted transmission; metadata log of transmissions; keep a copy | — | Gap | `afyalink_outbox` keeps payload, response and hash (design §3) |
| eClaims IG | Patient.identifier with SHA-NUMBER or NATIONAL-ID; Claim, Coverage, ClaimResponse and PaymentNotice profiles; Bundle to `POST /fhir/Bundle`; status by `GET /fhir/ClaimResponse?request=`; `Patient/$match` | SHA number and national ID held; claims register with status | **Gap** | Design §4.3–4.5 |
| AfyaLink stages | API testing → patient data decryption → eligibility → health worker search → claim bundle → UAT → production → go-live | — | **Gap** | Design §8 test plan, one stage at a time |
| KHIS | MOH reports to DHIS2 | CSV export only | Gap | DHIS2 dataValueSets push after HRIO check |

## F. Documents to write before applying

1. **Requirements specification**, from the test matrix (398+ checks).
2. **Security, privacy and confidentiality policy**, from `docs/SECURITY.md`.
3. **Backup and recovery policy:** encrypted downloads, the 7-day local copies, restore drill every quarter.
4. **Incident response plan:** roles, the 24-hour DHA notice (Form 1), the ODPC notice (DPA s.43), the corrective report at 48 hours, and an evidence log.
5. **DPIA** (outline in section D).
6. **External cyber security assessment report.**
7. **Self-attestation form** (First Schedule), filled in from sections B–E.
8. **Data processing agreement template** (PSS as processor ↔ facility as controller).

## G. Honest limits to declare

- Integrations are demo-only until access is granted: SHA, AfyaLink, eTIMS and M-Pesa are all labelled "demo" in the product.
- MediCore runs on the facility computer with SQLite. At-rest protection comes from the operating system's disk encryption, which is checked and shown in Settings.
- The lab reference ranges are general adult intervals. Each facility must confirm them against its own analyser; they can be edited.
