# Penetration test scope: Pentarch MediCore 2.2

This is the scope for the external cyber security assessment. The Digital Health (Use of e-Health Applications and Technologies) Regulations (final draft, November 2024) ask for a cyber security assessment report with the DHA certification application (reg. 8(3)). The HIM Regulations (final draft) ask for regular vulnerability assessments (reg. 9(1)(d)).

The test is done by an independent firm under a signed authorisation. Pentarch Systems Solutions does not test itself for this purpose.

## 1. Objectives

1. Find weaknesses that would let someone read, change or delete patient, clinical or financial records without authority.
2. Check that role rules hold on the server for every route, not only in the menus.
3. Check the protections the evidence pack relies on:
   - session cookies and CSRF;
   - PIN lockout and two-step sign-in;
   - the audit seal;
   - encrypted backups;
   - HTTPS on the LAN;
   - restore integrity.
4. Give a report with severity (CVSS 3.1), proof, and a retest after fixes.

## 2. In scope

| Target | Details |
|---|---|
| **Facility install** | MediCore 2.2 on Windows 11 Pro (BitLocker on) and on Ubuntu 24.04, Node 22. HTTP on port 4000 and HTTPS on port 4443, on a test LAN with staff tablets. Data: sample hospital, clinic and pharmacy facilities |
| **Web application** | Staff app (`/`), facility website (`/site`), public API (`/api/public/*`), every authenticated `/api/*` route (about 160; list in `server/index.js`, `server/commerce.js`, `server/backup.js`, `server/security.js`) |
| **Roles to test as** | Administrator, reception, nurse, clinician, lab, pharmacist, cashier, Pentarch support (separate test PIN), unauthenticated visitor, a second organisation's administrator (cloud build) |
| **Authentication** | PIN sign-in and lockout, two-step (TOTP) bypass and replay, session cookie flags (HttpOnly, SameSite=Strict, Secure on HTTPS), CSRF on every write, the legacy `x-token` header, session expiry and sign-out, the support account |
| **Authorisation** | Horizontal access (another branch, another organisation), vertical access (role escalation), direct object references on `/:id` routes, admin-only routes |
| **Input handling** | Injection (SQL, including the restore path that builds column lists), stored XSS through patient names into the print windows, file upload (`/api/items/:id/image`), path traversal on `/uploads`, very large bodies (8 MB JSON limit, 300 MB restore) |
| **Data protection** | Backup encryption (scrypt + AES-256-GCM): attempts on weak passwords, tampering, a wrong organisation's file; restore staging and rollback; the audit hash chain (detect tampering); error messages leaking internals |
| **Network** | The TLS configuration on 4443; certificate handling on Android, iOS and Windows; HTTP-to-HTTPS behaviour; the forwarded-for trust (`trust proxy` = loopback) |
| **Cloud build** (if used) | `MEDICORE_CLOUD=1` deployment: separation between organisations, the sales portal (`/api/public/portal/*`), demo creation rate limits |

## 3. Out of scope

- Denial-of-service and load attacks: a separate performance test exists (10k patients, 50k sales).
- Social engineering of real facility staff.
- Physical attacks beyond a "stolen computer" check, which is a desk review of the disk-encryption status.
- Third-party services: SHA, AfyaLink, KRA eTIMS and M-Pesa, which are demo-only in this release.
- Real patient data. Only sample data is used.

## 4. Rules of engagement

- Testing window: [dates], [hours], on the Pentarch test LAN and test cloud host only.
- Contacts: [PSS engineering lead], [phone]; stop-test contact [name, phone].
- Critical findings (remote code execution, cross-organisation data access, authentication bypass) are reported by phone within 24 hours.
- Test data is removed from the tester's systems within 30 days of the final report, confirmed in writing.

## 5. Deliverables

1. **Executive summary** for DHA: overall rating and findings by severity.
2. **Technical findings:** each with steps to reproduce, affected route or file, CVSS score, and recommended fix.
3. **Retest letter** after fixes, confirming closure. This is attached to the certification application.

## 6. Pre-test self-checks already automated

The MediCore test suite covers, on every release:
- role refusals on clinical and stock routes (API Security);
- PIN lockout;
- cookie and CSRF rules (R3 Cookies);
- two-step sign-in replay (R2 Two-step);
- audit seal tampering (R2 Audit seal);
- backup wrong-password and damaged-file handling (API Backup);
- all-or-nothing restore including a failed swap (R3 Restore);
- escaping in print windows.

The pen test should go beyond these; they are listed so the testers can spend their time elsewhere.
