# MediCore ↔ AfyaLink / SHA integration design (ready to build)

**Status:** design only; nothing in it is built. **Owner:** Pentarch Systems Solutions engineering. **Date:** 26 December 2026.

**Goal:** the moment DHA issues sandbox credentials, engineering can build and test each AfyaLink stage in order:
1. API testing
2. Patient data decryption
3. Eligibility check
4. Health worker search
5. Claim bundle submission
6. UAT
7. Production
8. Go-live

([DHA AfyaLink](https://afyalink.dha.go.ke/systems-integration-progress)) The aim is to do this without reworking MediCore's data model.

**Sources and what is assumed.** The claim workflow, profiles and three endpoints below come from the Kenya eClaims FHIR IG 0.1.0 CI build ([conformance page](https://build.fhir.org/ig/IntelliSOFT-Consulting/Kenya-eClaims-FHIR-IG/conformance.html)). That build is not an authorised publication. Everything marked **[confirm]** has to be checked against the AfyaConnect sandbox documentation (it lists over 40 APIs) once access is granted:
- authentication;
- eligibility and registry endpoints;
- the payload-decryption scheme;
- base URLs.

## 1. Principles

1. **Offline first stays true.**
   - Clinical work never waits for AfyaLink.
   - Every outbound message goes into a durable **outbox** and is sent when the internet is up.
   - Results come back into MediCore records.
   - The Data Exchange Regulations allow 24 hours to update the Shared Health Record, and 7 days when offline (reg. 20(4), (6)). The outbox tracks both deadlines.
2. **One adapter, many callers.** All AfyaLink traffic goes through `server/afyalink/` (new). Clinical and billing code calls functions like `eligibility(patient)` or `submitClaim(bill)`. Nothing outside the adapter builds FHIR or holds credentials.
3. **Consent is checked in code** before anything identifiable leaves the facility (section 6).
4. **Everything is logged.** Each transmission is kept: payload hash, response, time and user. This meets reg. 20(5)(c)–(d), and the record ties into the hash-chained audit trail.
5. **Secrets stay on the facility server.** The client id, secret and keys live in `data/afyalink/credentials.json` (mode 600) and are never sent to browsers.

## 2. Where it runs

```
 Staff browsers ──LAN/HTTPS──► MediCore server (facility PC) ──internet/TLS──► AfyaLink / AfyaConnect HIE gateway
                                  │  outbox worker (every 30 s)                    ├─► Client Registry (Patient/$match)
                                  │  data/afyalink/credentials.json                ├─► Health Worker Registry
                                  │                                                ├─► SHA eligibility / benefits
                                  │                                                ├─► SHA claims (Bundle → ClaimResponse)
                                  │                                                └─► Shared Health Record
```

- Facilities without a reliable connection can use the Pentarch cloud relay instead.
- The relay is the same adapter running on the Pentarch server, with each facility's credentials kept apart.
- This only works where DHA allows a vendor-hosted relay **[confirm]**.

## 3. New tables (branch database)

| Table | Columns | Purpose |
|---|---|---|
| `afyalink_outbox` | id, kind (`client_match`, `eligibility`, `hw_search`, `claim`, `preauth`, `claim_status`, `shr_encounter`), ref_table, ref_id, payload (JSON), payload_sha256, status (`queued`/`sent`/`accepted`/`rejected`/`failed`), attempts, next_try_at, due_by (24 h SLA), http_status, response (JSON), operation_outcome (JSON), created_by, created_at, sent_at | Durable queue and transmission log |
| `afyalink_identity` | patient_id, client_registry_id (CR id), sha_number, match_score, verified_at, verified_by, method (`national_id`/`sha_number`/`birth_cert`) | Link to the client registry |
| `afyalink_eligibility` | id, patient_id, visit_id, checked_at, eligible (0/1), scheme, benefit_package, balance (cents), raw (JSON), expires_at | Eligibility result shown at triage and billing |
| `sha_benefit_map` | id, mediCore_kind (`service`/`lab_test`/`item`/`bed`), mediCore_code, sha_intervention_code, tariff_cents, requires_preauth (0/1), valid_from, valid_to | Map MediCore services to SHA benefit packages (the stage "Mapping SHA Benefits Packages to HMIS" most facilities get stuck on) |
| `claims` (existing) | add claim_identifier (UUID), bundle_outbox_id, preauth_ref, claim_response (JSON), payment_notice (JSON) | Ties the existing claims register to the eClaims flow |
| `users` (registry, existing) | add hw_registry_id, licence_body (`KMPDC`/`NCK`/`PPB`/`COC`), licence_no, hw_verified_at | Health worker identity, which claims and reg. 9(1)(b)(v) need |

## 4. Flows

### 4.1 Patient identity: client registry (Exchange reg. 13)

- **Trigger:** registration, or the "Verify with national registry" button on the patient record.
- **Precondition:** an identifier is captured (national ID, birth certificate or SHA number).
- **Request:** `POST {HIE}/fhir/Patient/$match`. The body is a `Parameters` resource holding a `Patient` with an identifier (type `NATIONAL-ID` or `SHA-NUMBER`), name, gender and birthDate. Map MediCore `sex` F/M to `female`/`male`.
- **Response:** a Bundle of candidate Patients with scores. **[confirm]** whether the payload is encrypted: AfyaLink lists a "Patient Data Decryption" stage.
- **Effect:**
  - One match at or above the threshold → store it in `afyalink_identity` and fill in any blank SHA number.
  - Several matches → reception picks one.
  - No match → registration still completes. The patient is flagged "not in registry" and the outbox retries.
- **UI:** a badge on the patient header: "Registry verified ✓ / Not verified".

### 4.2 Health worker identity (Exchange reg. 16)

- **Trigger:**
  - an admin adds or edits a clinician, nurse, lab tech or pharmacist;
  - or a nightly re-check.
- **Request:** health worker search by licence number and licence body **[confirm endpoint]**.
- **Effect:** stores `hw_registry_id` and `hw_verified_at`. Claims and prescriptions carry the practitioner identifier, and unverified prescribers are warned at claim time.

### 4.3 Eligibility (SHA)

- **Trigger:** a visit is created with payer SHA, or the cashier sets the payer to SHA.
- **Request:** the SHA eligibility endpoint **[confirm; the IG build gives no eligibility workflow]**. Expected inputs: identifier, facility code (KMHFR), date.
- **Effect:**
  - The result goes into `afyalink_eligibility`.
  - The visit header and checkout show "SHA active · package …".
  - If the patient is ineligible, the cashier sees a payer-change prompt.
  - If AfyaLink cannot be reached, the visit continues with "eligibility pending". Billing to SHA is held until the check passes, or a supervisor overrides it with a reason (audited).

### 4.4 Pre-authorisation

- **Trigger:** a bill line whose `sha_benefit_map.requires_preauth = 1` (for example admission or surgery).
- **Request:** a Claim with `use = preauthorization`, in a Bundle sent to `POST {HIE}/fhir/Bundle`. The bundle carries the Claim, Patient, Coverage, Practitioner, Organization and the referenced resources.
- **Effect:** `ClaimResponse.preAuthRef` is saved to `claims.preauth_ref`. The claim at discharge must carry it.

### 4.5 Claim submission and status

- **Trigger:** checkout of a bill with an SHA payment (today's `claims` row is created there), or "Submit to SHA" in the Claims tab.
- **Build:**
  - **Claim (KenyaClaimBase):** status `active`, use `claim`, type (outpatient or inpatient), patient, billablePeriod (visit or admission dates), and `diagnosis` 1..* from the visit notes. Diagnoses are ICD-10 now and will move to the national dictionary.
  - **Claim items:** `item` 1..* from `bill_lines` mapped through `sha_benefit_map`. Use the SHA intervention code, quantity, and unit price from `unit_price_c / 100`.
  - **Claim insurance:** `insurance` 1..* referencing an EclaimsCoverage resource (beneficiary and subscriber = the patient's SHA number).
  - **Patient (EClaimsPatient):** identifier SHA-NUMBER or NATIONAL-ID, name.family, gender and birthDate. All are required by the IG.
  - `Claim.identifier` is a UUID stored in `claims.claim_identifier`, so resends cannot create duplicates.
- **Validate locally before sending:** run the FHIR profile checks in `server/afyalink/validate.js` and block missing diagnosis, missing mapping or missing identifiers with plain messages.
- **Send:** `POST {HIE}/fhir/Bundle`.
  - If the gateway rejects it, it returns an OperationOutcome. Store it and show each issue against its bill line.
  - Warnings are accepted and logged.
- **Status:** poll `GET {HIE}/fhir/ClaimResponse?request={Claim.identifier}` every 6 hours until the claim is final.
  - Map the outcome to the existing claims register statuses: `submitted`, `approved`, `part-paid`, `paid`, `rejected`.
  - Store any PaymentNotice and reconcile it into the claim's paid amount, in cents.

### 4.6 Shared Health Record update (Exchange reg. 20)

- **Trigger:** a visit closes or a patient is discharged.
- **Payload:** the encounter summary from MediCore's existing referral and discharge summary builders (`autoSummary`). It covers:
  - vitals;
  - diagnoses;
  - validated lab results, with structured panel values as Observations;
  - dispensed medicines.
  Use the **minimum data set** set by the Agency (reg. 10(1)) **[confirm profile]**.
- **Deadline:** `due_by = closed_at + 24 h`. The dashboard's to-do list warns on anything still queued after 20 hours, and the overdue count shows in Settings → Integrations.

## 5. Outbox worker

- Runs every 30 s and picks up to 20 rows where `status in ('queued','failed') and next_try_at <= now`.
- **Backoff:** 1 min, 5 min, 15 min, 1 h, then every 6 h. After 10 attempts the row is marked `failed` and an admin to-do is raised.
- **Timeouts and idempotency:** HTTP timeout is 20 s. Each request carries an `X-Request-Id` (the outbox id plus a UUID) **[confirm header]** so resends do not duplicate.
- **Results:** responses are kept in full. `payload_sha256` is written into the audit entry, which links the transmission log to the tamper-evident audit chain.

## 6. Consent rules (DPA 2019; HIM reg. 10(2), 14(4)(b); Exchange reg. 20(10))

| Data flow | Lawful basis | Rule in code |
|---|---|---|
| Client registry match | Statutory identification (Exch. 13) | Allowed; uses identifiers only |
| Eligibility check | Needed for the payment the patient chose (SHA payer) | Allowed when the payer is SHA |
| Claim / pre-authorisation | Contract and payment the patient asked for | Allowed when the bill has an SHA payment |
| Shared Health Record update | Exchange reg. 20, plus patient consent recorded at registration (`patients.consent_share`) | Sent only if `consent_share = 1`. If the patient refused, queue only the statutory minimum when DHA confirms the rule **[confirm]**; otherwise hold it and show "consent refused" |
| Requesting another facility's records | Exch. 20(10): the client's consent | Ask at the time (a recorded tick with the user's name). Never automatic |

Consent changes are audited (`setConsent`). The patient record shows when consent was recorded and by whom.

## 7. Settings → Integrations (UI)

- **Credentials:** client id and secret (write-only fields), facility KMHFR code, environment (sandbox or production), and a "Test connection" button that calls the token endpoint and returns ✓ or the reason it failed.
- **Benefit mapping:** a table of MediCore services, tests and items against SHA intervention codes. Import the SHA tariff file (CSV) and auto-match by name, then a person confirms.
- **Queue health:** counts of queued, failed and overdue (> 24 h) items; retry and "view payload" buttons.
- **The "demo" labels stay** until the production credentials pass the test.

## 8. Build and test plan (one AfyaLink stage at a time)

| Stage | Build | Done when |
|---|---|---|
| API testing | Token client, base URLs, outbox worker, Integrations screen | Sandbox token obtained; ping logged |
| Patient data decryption | Decrypt helper per the DHA scheme **[confirm algorithm and keys]** | A known test patient decrypts in the sandbox |
| Eligibility | §4.3 | Sandbox test members return active and inactive correctly |
| Health worker search | §4.2 | Test practitioners verified by licence number |
| Claim bundle | §4.4–4.5 plus a local validator | Sandbox accepts outpatient and inpatient bundles; OperationOutcome shown per line |
| UAT | Facility workflow at the TopCare Clinic pilot | AfyaConnect validates the workflows |
| Production / go-live | Production credentials; demo labels removed | First real claim paid and reconciled |

Each stage gets automated tests in the existing suite style, using a mock gateway in `qa/mock_afyalink.py` built from the IG examples, plus recorded sandbox responses.

## 9. Open questions for DHA

1. **Authentication:** the token flow (OAuth2 client credentials?), token lifetime and scopes.
2. **Patient data:** the payload encryption and decryption scheme, and how keys are handled.
3. **Endpoints:** for eligibility, health worker search and SHR submission, which are not in the eClaims IG build.
4. **Hosting:** whether a vendor-hosted relay (the Pentarch cloud) is allowed for facilities with poor connectivity.
5. **Dictionary:** a copy of the national health data dictionary and of the minimum data set for SHR updates.
6. **Standards:** the Certification Framework and Kenya Health Data Governance Framework documents.
