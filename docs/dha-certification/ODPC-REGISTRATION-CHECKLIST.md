# ODPC registration checklist: MediCore facilities and Pentarch Systems Solutions

This checklist prepares both registrations with the Office of the Data Protection Commissioner (ODPC):
- the **facility**, which decides why and how patient data is used (the data controller);
- **Pentarch Systems Solutions (PSS)**, which provides MediCore, support and the cloud relay (a data processor).

It summarises public ODPC material. It is not legal advice. Check every figure on the ODPC portal on the day you apply.

## Sources

- **ODPC registration guidance:** [Guidance Note on Registration of Data Controllers and Data Processors](https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-on-Registration-of-Data-Controllers-and-Data-Processors.pdf).
- **Registration Regulations:** [Data Protection (Registration of Data Controllers and Data Processors) Regulations, 2021](https://www.odpc.go.ke/wp-content/uploads/2024/03/THE-DATA-PROTECTION-REGISTRATION-OF-DATA-CONTROLLERS-AND-DATA-PROCESSORS-REGULATIONS-2021.pdf).
- **The Act:** [Data Protection Act, 2019](https://www.odpc.go.ke/wp-content/uploads/2024/02/TheDataProtectionAct__No24of2019.pdf), sections 2, 31, 42, 43 and 46.
- **E-Health Regulations:** Digital Health (Use of e-Health Applications and Technologies) Regulations, final draft November 2024, reg. 8(3)(f). This regulation asks a solution owner for ODPC registration as both controller and processor before DHA certification.

## 1. Does registration apply?

- [ ] **Health is a no-exemption activity.** "Health administration and provision of patient care" is on the ODPC list of activities that must register whatever the size of the organisation. This covers pharmacies, clinics and hospitals that keep patient records.
- [ ] **Health data is sensitive personal data.** It is listed as such in section 2 of the Act, so it must be declared as a sensitive category in the application.
- [ ] **PSS.** Decide its role for each service and register each role separately, since each role has its own fee:
  - **Processor** for facilities whose data it hosts or supports (the cloud relay, remote support, backups it handles).
  - **Controller** for its own data: staff, sales leads, agents.

## 2. Fee tier (ODPC guidance, section 3)

| Tier | Employees | Annual turnover (KES) | Registration (KES) | Renewal (KES) |
|---|---|---|---|---|
| Micro / small | 1–50 | up to 5 million | 4,000 | 2,000 |
| Medium | 51–99 | 5,000,001–50 million | 16,000 | 9,000 |
| Large | over 99 | over 50 million | 40,000 | 25,000 |

To move up a tier, an organisation must meet **both** the employee and turnover thresholds. A typical MediCore pharmacy or clinic is micro or small.

## 3. What to have ready before opening the portal

**Facility (controller):**
- [ ] Certificate of registration or incorporation, and KRA PIN.
- [ ] Facility licence (KMPDC, PPB or Nursing Council) and the KMHFR code.
- [ ] Contact person; Data Protection Officer if appointed (optional, but name someone responsible).
- [ ] Categories of data subjects: patients, next of kin, staff, suppliers, website customers.
- [ ] Categories of personal data. MediCore holds:
  - identity and contact details: name, date of birth, sex, phone, national ID or birth certificate, SHA number, county, next of kin;
  - clinical data: complaint, vitals, history, examination, diagnosis, lab results, prescriptions, admissions, maternity records, referrals;
  - financial data: bills, payments, M-Pesa references, insurance claims.
- [ ] Purposes: patient care; billing and claims (SHA and insurers); statutory reporting (MOH 705 and 711); referrals; stock and controlled-drug registers.
- [ ] Transfers outside Kenya: normally **none**. MediCore runs on the facility computer; record any cloud backup location here.
- [ ] Risks and safeguards: copy section 5 of the DPIA (`DPIA-TEMPLATE-CLINIC.md`).
- [ ] Payment by M-Pesa, card or bank.

**PSS (processor), as well as the above:**
- [ ] The written data processing agreement it signs with each facility (Act s.42(2)(b): the processor acts only on the controller's instructions).
- [ ] A description of where it processes data: the Pentarch cloud server location, support access method, and backup handling.

## 4. After applying

- [ ] The certificate is issued within **14 days** of a complete application and payment (guidance, step 9).
- [ ] It is valid for **2 years**. Diary the renewal at 22 months; processing after expiry is an offence (guidance, section 8).
- [ ] Notify changes to the registered details within **14 days** to registration@odpc.go.ke (guidance, section 7).
- [ ] Keep the certificate in the facility file and attach a copy to the DHA certification application (e-Health Regulations reg. 8(3)(f)).

## 5. How MediCore supports the registered details

| Commitment in the registration | Where MediCore shows it |
|---|---|
| Access only by authorised staff | Personal sign-ins; role checks on every action; two-step sign-in for administrators |
| Records of who did what | Audit trail with a tamper seal (Reports → Audit trail → Check the seal) |
| Data is protected at rest and in transit | Disk encryption status and HTTPS on the LAN (Settings → Data & backup → Protection on this computer) |
| Backups are protected | Password-encrypted backup files |
| Patients are told and their choice is kept | Privacy notice and sharing consent on the registration form |
