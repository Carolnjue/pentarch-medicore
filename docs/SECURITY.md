# MediCore security controls and how to switch them on

This is for the person installing MediCore at a facility, and for Pentarch support. Each control names the code that implements it.

## 1. HTTPS on the facility network (encryption in transit)

**Why it matters.** On plain HTTP, PINs and patient records cross the facility Wi-Fi unencrypted. The Digital Health (Health Information Management) Regulations require encryption in transit (reg. 9(1)(d)(iii)).

**How it works**
- When HTTPS is switched on, MediCore makes its own certificate on the facility computer, once.
- The certificate covers `localhost`, the computer's name, and every LAN address the computer has.
- The certificate (`data/tls/medicore.crt`) and its key (`data/tls/medicore.key`, readable by the MediCore account only) are made with the `selfsigned` package. No internet is needed.
- MediCore then also listens on port **4443** (change it with `HTTPS_PORT`). Plain HTTP on port 4000 stays available on the main computer.

**Switch it on, either way:**
- **Settings → Data & backup → Protection on this computer → Use HTTPS on the LAN.** This takes effect at once and on every restart (flag file `data/tls/enabled`).
- **Or** start MediCore with `MEDICORE_HTTPS=1`. `MEDICORE_HTTPS=0` forces it off.

**Staff devices:**
1. Open `https://<main computer address>:4443`. The addresses are listed on the same Settings card and in the MediCore console window.
2. Tap **Download certificate for staff devices** (`/api/public/medicore-certificate.crt`) and install it:
   - **Android:** Settings → Security → Encryption & credentials → Install a certificate → CA certificate.
   - **iPhone:** open the file, then Settings → General → VPN & Device Management, install it, then Settings → General → About → Certificate Trust Settings and switch it on.
   - **Windows:** double-click → Install Certificate → Local Machine → Trusted Root Certification Authorities.
3. After that, the browser shows a normal padlock.

**If the main computer's LAN address changes**, delete `data/tls/medicore.crt` and `data/tls/medicore.key`, then restart MediCore so a new certificate is made.

**On the Pentarch cloud**, HTTPS is provided by the web host (LiteSpeed) and this option is turned off.

Code: `server/security.js` (`ensureCert`, `startHttps`). The listener starts in `server/index.js` (`app.listen` callback).

## 2. Encryption at rest

**Why the operating system does it.** MediCore stores records in SQLite files under `data/`. The `node:sqlite` engine cannot encrypt the files itself, so MediCore relies on the operating system's disk encryption and **checks that it is on**. Settings → Data & backup → *Protection on this computer* shows the status.

| Computer | What protects the data | How MediCore checks |
|---|---|---|
| Windows 10/11 Pro | BitLocker on the drive holding `data\` | `manage-bde -status <drive>` |
| Windows (any edition with EFS) | **Encrypt the records folder** button (`cipher /e /s:<data>`), tied to the Windows account that runs MediCore | `cipher /c <data>\registry.db` |
| Windows Home | Device encryption (Settings → Privacy & security → Device encryption) | Reported as BitLocker |
| Linux | `data/` on a LUKS (dm-crypt) volume | `findmnt` + `lsblk -s` looking for `crypt` |
| macOS | FileVault | `fdesetup status` |

**Rule for go-live:** the card must show a green badge before real patient data is entered. The installation checklist records it. Encrypted backups (section 4) protect copies taken off the computer.

Code: `server/security.js` (`diskStatus`, `POST /api/security/encrypt-folder`).

## 3. Sign-in

- **PINs** are stored as salted scrypt hashes (`server/guard.js` `hashPin`).
- **Lockout:** an account locks after 5 wrong PINs, and a connection after 30 (`check`, `failed`). Sign-ins and wrong PINs go to the audit trail.
- **Two-step sign-in (TOTP, RFC 6238).** Any user can switch it on under Settings → My account; it is strongly advised for administrators. It works with Google or Microsoft Authenticator. Codes cannot be reused, and one step of clock drift is allowed. An administrator can reset it for a lost phone (Staff & access → Edit → Reset two-step sign-in). Code: `guard.js` `totpCheck`; `index.js` `/api/me/mfa/*` and `/api/login`.
- **Sessions.**
  - After sign-in the browser holds the session in an **HttpOnly, SameSite=Strict cookie** (`mc_session`), so page scripts cannot read it. The cookie is marked `Secure` on HTTPS.
  - Every write made with the cookie must carry an `x-csrf` header. Its value is derived from the session and handed to the page in a readable `mc_csrf` cookie; a missing or wrong value is refused with 403.
  - The server stores only `h1$` + SHA-256 of the token (`db.js` `tokenHash`), so a copied `registry.db` cannot be used to sign in.
  - Sessions last 30 days, or 7 for Pentarch support. Changing a PIN signs out the person's other devices; signing out clears both cookies.
  - **Transition, this release only:** the old `x-token` header and the token in the sign-in response still work, so pages loaded before the upgrade keep working until they reload. Responses to header-authenticated requests carry `Deprecation: true`. Both are removed in 2.4.
  - Code: `index.js` `setSessionCookies`, `csrfFor` and the `/api` middleware; `web/src/api.js` `authHeaders`.
- **Pentarch support account.** Each install gets its own random 8-digit PIN, kept in `data/pentarch-support-pin.txt` (`db.js`).

## 4. Backups

- **Downloaded backups** are encrypted with AES-256-GCM. The key is derived with scrypt (N = 2¹⁵) from a password the administrator chooses, and a wrong password or damaged file is refused (`server/backup.js` `seal`/`open`).
- **Daily automatic copies** are kept in `data/backups` for 7 days, on the same, encrypted, disk.
- **Restore is all-or-nothing across branches** (`server/backup.js`):
  1. Each branch is loaded into a staged copy (`branch-<id>.restore.db`).
  2. The staged copy is checked: row counts per table, money totals to the cent, and SQLite `integrity_check`.
  3. A safety copy of every live branch is saved in `data/backups/before-restore-*`.
  4. The staged files are swapped in.
  - If loading any branch fails, nothing changes. If a swap fails, the branches already swapped are put back.

## 5. Audit trail

- Every clinical, stock and money action is recorded, plus opening a patient record, sign-ins and wrong PINs (`index.js` `audit`).
- **Tamper evidence:** each entry stores the SHA-256 of the previous entry and its own fields (`db.js` `auditInsert`). If anyone edits or deletes a row directly in the database, the chain breaks. `GET /api/audit/verify` reports the first broken entry.
- Entries made before this release are listed as "unsealed".

## 6. Errors

- Faults are not dressed up as "not found". A missing record returns 404 with its name, for example "Bill not found".
- Anything unexpected returns 500 with a six-character reference. The full stack trace goes to `data/logs/errors.log` under the same reference, for Pentarch support (`index.js` `wrap`).

## 7. Still to do before DHA certification

These are covered in `docs/dha-certification/EVIDENCE-PACK.md`:
- an external cyber security assessment;
- ODPC registration and a DPIA;
- an incident response plan;
- a documented quarterly access review.
