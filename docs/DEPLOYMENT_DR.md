# Lovely Tech POS — Deployment & Disaster Recovery Guide

**Version:** 1.0.0  
**Last updated:** 2026-12-05  
**Audience:** Shop owner, shop IT support, installer technician

This guide explains how to install Lovely Tech POS, how to connect shop
laptops, how to move the shop to a new computer, and how to recover if the
server laptop is lost or damaged.

> **Golden rule:** A backup is only useful if it can be restored. Run
> **Run Restore Drill** on the Backup page every week. Keep one copy outside
> the shop (Google Drive, USB, or an external drive).

---

## සිංහල — ස්ථාපනය සහ ආපදා ප්‍රතිසාධනය

### 1. අවශ්‍ය දේ

| අවශ්‍යතාව | නිර්දේශය |
|---|---|
| Operating system | Windows 10 (64-bit) හෝ Windows 11 |
| RAM | අවම 8 GB · නිර්දේශිත 16 GB (SERVER එකට) |
| Hard disk | අවම 10 GB නිදහස් ඉඩ + backups සඳහා තව ඉඩ |
| Database | PostgreSQL 18 (64-bit) — **SERVER එකේ පමණි** |
| Network | එකම shop LAN එකේ laptops, Router හෝ Wi-Fi |
| Power | UPS එකක් නිර්දේශිතයි (current බිඳීමෙන් data ආරක්ෂාවට) |
| Internet | Google Drive backup සහ update check සඳහා පමණි (අනිවාර්ය නොවේ) |

### 2. SERVER ලැප්ටොප් එකේ ස්ථාපනය

SERVER එකේ සියලු shop data තියෙන්නේ මේ ලැප්ටොප් එකේ. අනිත් ලැප්ටොප්
(CLIENT) මේකට LAN එකෙන් සම්බන්ධ වෙනවා.

**පියවර 1 — PostgreSQL install කරන්න**

1. <https://www.postgresql.org/download/windows/> එකෙන් PostgreSQL 18
   installer එක ගන්න.
2. Installer එකේ default port **5432** තබාගන්න.
3. `postgres` superuser password එකක් දෙන්න. එය ආරක්ෂිත තැනක ලියාගන්න.
4. **Command Line Tools** සහ **pgAdmin** තෝරන්න.
5. Install ඉවර වුණාට පස්සේ `C:\Program Files\PostgreSQL\18\bin` folder එක
   Windows **PATH** එකට එකතු කරන්න. (Backup / restore වැඩ කරන්න මේක අවශ්‍යයි.)

**පියවර 2 — Database එක සහ database user එක හදන්න**

PowerShell open කර මේ commands ධාවනය කරන්න. `StrongPassword` වෙනුවට
ඔබේම strong password එකක් දෙන්න.

```powershell
psql -U postgres
```

psql එකේදී:

```sql
CREATE ROLE lovely_pos LOGIN PASSWORD 'StrongPassword';
CREATE DATABASE lovely_tech_pos OWNER lovely_pos;
\q
```

**පියවර 3 — Deployment `.env` file එක හදන්න**

1. `C:\ProgramData\LovelyTechPOS` folder එක හදන්න (නැත්නම් installer එකෙන්
   එය සෑදේ).
2. එහි `.env` කියන file එකක් හදන්න. Notepad එකෙන් හදන විට file name එක
   `.env` ලෙසම තබන්න — `.env.txt` නොවිය යුතුය.
3. පහත අඩංගු දේ පිරවන්න:

```dotenv
APP_ENV=production
API_HOST=0.0.0.0
API_PORT=8000

DATABASE_URL=postgresql+psycopg://lovely_pos:StrongPassword@127.0.0.1:5432/lovely_tech_pos
SECRET_KEY=REPLACE_WITH_A_LONG_RANDOM_SECRET
POS_EMERGENCY_KEY=REPLACE_WITH_ANOTHER_LONG_RANDOM_SECRET

BACKUP_ROOT=C:/ProgramData/LovelyTechPOS/backups
PG_DUMP_BIN=pg_dump
PG_RESTORE_BIN=pg_restore
PSQL_BIN=psql
REQUIRE_VERIFIED_BACKUP_FOR_CLOSE=true
```

`SECRET_KEY` සහ `POS_EMERGENCY_KEY` සඳහා random values හදන්න:

```powershell
$b = New-Object byte[] 48
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
[Convert]::ToBase64String($b)
```

එකම value එක දෙකට භාවිත නොකරන්න. මේ file එක කිසිම chat එකකට, email එකකට
හෝ screenshot එකකට එවන්න එපා.

**පියවර 4 — POS installer එක install කරන්න**

1. GitHub Release එකෙන් `Lovely Tech POS_1.0.0_x64-setup.exe` එක ගන්න.
2. Double-click කරන්න. Windows SmartScreen එකක් ආවොත්
   **More info → Run anyway** තෝරන්න (installer එක දැනට code-signed නැත).
3. Default install location එක තබාගෙන install කරන්න.
4. Start menu එකෙන් **Lovely Tech POS** open කරන්න.

**පියවර 5 — මුල් setup එක (Setup Wizard)**

1. App එක open වුණාම **"Yes, this is the server"** තෝරන්න.
2. **Start a new shop** තෝරන්න (පරණ backup එකක් restore කරන්නේ නම්
   **Restore from backup** තෝරන්න).
3. Shop Name, Address, Phone, Email පුරවන්න. මේවා receipt එකේ පෙනේ.
4. Admin username, display name, password (අවම අකුරු 8) දෙන්න.
5. **Recovery Codes** පෙන්වනවා. ඒවා print කරලා හෝ ආරක්ෂිත තැනක ලියාගන්න.
   ආයේ පෙන්වන්නේ නැහැ.
6. **Go to Login** ඔබලා admin account එකෙන් login වෙන්න.

**පියවර 6 — Network සකසන්න**

1. SERVER ලැප්ටොප් එකේ IP එක ස්ථිර කරන්න (router එකේ DHCP reservation
   එකක් හෝ static IP එකක්).
2. PowerShell එකේ `ipconfig` ධාවනය කර `IPv4 Address` එක ලියාගන්න
   (උදා: `192.168.1.10`).
3. Windows Firewall එකේ inbound TCP **8000** allow කරන්න:

```powershell
New-NetFirewallRule -DisplayName "Lovely Tech POS API" `
  -Direction Inbound -Protocol TCP -LocalPort 8000 `
  -Action Allow -Profile Private
```

4. Automatic discovery (mDNS) වැඩ කරන්නේ නම් UDP **5353** ද allow කරන්න.
   එය block වුණත් CLIENT එකට server address එක අතින් දෙන්න පුළුවන්.

**පියවර 7 — Windows Startup**

Admin ලෙස login වී **Settings → Windows Startup** යන්න. SERVER එකේ
automatic start on කරන්න. එවිට Windows open වන විට backend එක සහ app එක
ස්වයංක්‍රීයව start වේ.

### 3. CLIENT ලැප්ටොප් එකේ ස්ථාපනය

CLIENT එකට PostgreSQL අවශ්‍ය නැහැ. Data තියෙන්නේ SERVER එකේ.

1. එකම installer එක (`*-setup.exe`) CLIENT ලැප්ටොප් එකේ install කරන්න.
2. SERVER එක සහ CLIENT එක එකම LAN එකට connect කරන්න.
3. App එක open කරන්න. එය LAN එකේ POS server එක ස්වයංක්‍රීයව හොයයි.
4. **"No, this connects to an existing server"** තෝරන්න.
5. SERVER එකේ admin username සහ password දෙන්න. **Test** ඔබලා
   **Join as Client** කරන්න.
6. සම්බන්ධ වුණාට පස්සේ ඔබේම cashier account එකෙන් login වෙන්න.

Automatic discovery fail වුණොත් **Manual server configuration** තිරයේ
`http://192.168.1.10:8000` වගේ address එක අතින් දෙන්න. (ඔබේ SERVER එකේ
සැබෑ IP එක දෙන්න.)

> **වැදගත්:** SERVER ලැප්ටොප් එක off වුණොත් CLIENT වලට වැඩ කරන්න බැහැ.
> එබැවින් SERVER එකට UPS එකක් දෙන්න සහ එය නිතර off නොකරන්න.

### 4. Backup සහ Restore (UI එකෙන්)

**Backup එකක් හදන්න**

1. **Backup** page එකට යන්න (Admin පමණි).
2. **Create Verified PostgreSQL Backup** ඔබන්න.
3. Local Backup card එකේ **VERIFIED** පෙනෙනවා නම් එය restore කළ හැකි
   backup එකක්.
4. Google Drive on කර ඇත්නම්, Google Drive card එකේ **SYNCED** පෙනෙනවා නම්
   අමතර පිටපතක් cloud එකේ තියෙනවා. Local සහ Google Drive status දෙක
   වෙන වෙනම බලන්න — එකක් හරි වුණත් අනික හරි නොවිය හැක.

**Backup එක restore කරන්න (දැනට තියෙන machine එකේ)**

1. **Backup** page එකේ **VERIFIED** row එකක් හොයන්න.
2. එහි **Restore** ඔබන්න.
3. Confirm කර, Admin password එක දෙන්න.
4. පද්ධතිය ස්වයංක්‍රීයව safety backup එකක් හදලා, ඉන්පසු backup එක
   restore කරයි. නැවත login වෙන්න වෙන්න පුළුවන්.

**අලුත් ලැප්ටොප් එකකට restore කරන්න**

1. අලුත් ලැප්ටොප් එකේ PostgreSQL සහ POS installer install කරන්න.
2. `.env` file එක අලුත් machine එකට copy කරන්න
   (`C:\ProgramData\LovelyTechPOS\.env`).
3. App එක open කරලා Setup Wizard එකේ **Restore from backup** තෝරන්න.
4. **Upload from file** → `.ltbak` file එක තෝරන්න → **Continue**.
5. Backup date, shop name, users ගණන බලලා confirm කරන්න.
6. **Restore Now** ඔබන්න. ඉවර වුණාම පරණ admin account එකෙන් login වෙන්න.

### 5. ලැප්ටොප් එක නැති වුණොත් / කැඩුණොත් — ආපදා ප්‍රතිසාධනය

1. **පළමුව shop එකේ වැඩ නවත්තන්න.** පරණ ලැප්ටොප් එකේ disk එක
   විනාශ නොකරන්න; IT support එකට එයින් data ගන්න පුළුවන් වෙන්න පුළුවන්.
2. **අලුත්ම backup එක හොයන්න:**
   - Google Drive: `gdrive:<Folder>/YYYY/MM/<backup>.ltbak`
   - Local: `C:\ProgramData\LovelyTechPOS\backups\`
   - USB / external drive (Backup Settings එකේ alternate target දාලා නම්)
3. Google Drive එකෙන් file එක ගන්න:

   ```powershell
   rclone copy "gdrive:Lovely Tech/2026/12/<backup>.ltbak" "C:\ProgramData\LovelyTechPOS\backups\"
   ```

4. අලුත් ලැප්ටොප් එකක PostgreSQL 18 සහ POS installer install කරන්න.
5. `.env` file එක restore කරන්න (පරණ machine එකේ copy එකක් තිබේ නම්) හෝ
   අලුතින් හදන්න. Database name එක එකම තබන්න.
6. Setup Wizard → **Restore from backup** → `.ltbak` file එක තෝරන්න →
   **Restore Now**.
7. Restore ඉවර වුණාම:
   - පරණ admin account එකෙන් login වෙන්න.
   - **Settings → Shop Profile** එකේ Shop ID එක පරණ ID එකමද බලන්න.
   - **Items**, **Sales History**, **Reports** එකේ අවසන් දින කිහිපය බලන්න.
   - **Backup → Run Restore Drill** ඔබලා PASS එකක් ගන්න.
8. CLIENT ලැප්ටොප් වල **Settings → This Machine → Reconnect to Server…**
   ඔබලා අලුත් SERVER එකේ IP එකට සම්බන්ධ කරන්න. නැත්නම්
   **Rediscover Server** ඔබන්න.
9. Google Drive backup නැවත on කර **Test Connection** ඔබන්න.

> Backup එකක් **නැත්නම්** කිසිම දෙයක් අලුතින් setup නොකරන්න. පරණ disk
> එකේ PostgreSQL data folder එක IT support එකට පෙන්වන්න. එය අලුත්
> installation එකකින් overwrite කළොත් data ගොඩගන්න අමාරු වේ.

### 6. Shop Name, Address සහ Invoice Footer වෙනස් කරන්න

**Shop Name / Address / Phone / Logo**

1. Admin ලෙස login වෙන්න.
2. **Settings → Shop Profile** යන්න.
3. Shop Name, Address, Phone, Email, Invoice Prefix වෙනස් කරන්න.
4. Light සහ Dark mode සඳහා logo upload කරන්න (PNG/JPEG/SVG, උපරිම 500KB).
5. **Save Shop Profile** ඔබන්න.

මේවා receipt, login screen සහ app header එකේ පෙනේ. Cashier වලට edit
කරන්න බැහැ.

**Receipt Footer Note**

1. **Settings → Invoice Templates** යන්න.
2. Default 80mm (හෝ A4/A5/A6) template එකේ **Edit** ඔබන්න.
3. **Footer** කොටසේ **Footer note** එක වෙනස් කරන්න. `{shop_name}` සහ
   `{phone}` tokens භාවිත කළ හැක.
4. **Save** කරන්න.

> Receipt එකේ අන්තිමේ තියෙන **"Software by Lovely Tech · …"** line එක
> locked. එය වෙනස් කරන්න බැහැ. එය developer branding line එකක්.

**Invoice Prefix**

Shop Profile එකේ Invoice Prefix එක `INV` වෙනුවට `LT` වගේ දෙයක් දාන්න
පුළුවන්. එය අලුතින් හදන invoices වලට පමණක් බලපායි; පරණ invoice numbers
වෙනස් නොවේ.

### 7. ගැටලු විසඳීම

| ලක්ෂණය | හේතුව / විසඳුම |
|---|---|
| App එකේ "Offline" පෙනේ | SERVER ලැප්ටොප් එක on ද, backend එක run වෙනවා ද බලන්න. Server එකේ `http://127.0.0.1:8000/health` open කර බලන්න. |
| CLIENT එකට server හොයාගන්න බැහැ | දෙකම එකම LAN එකේ ද බලන්න. Windows network profile එක **Private** කරන්න. Firewall එකේ TCP 8000 සහ UDP 5353 allow කරන්න. Manual server address එක දෙන්න. |
| "Database connection failed" | PostgreSQL service එක run වෙනවා ද, `.env` එකේ password/database name හරි ද බලන්න. |
| Backup fail වේ | PostgreSQL `bin` folder එක PATH එකේ තිබේ ද, `C:\ProgramData\LovelyTechPOS\backups` folder එකට ලිවීමට අවසර තිබේ ද බලන්න. Disk space බලන්න. |
| Google Drive "Not connected" | rclone install කර `rclone config` එකේ `gdrive` remote එක හදලා, Settings එකේ Save කර **Test Connection** ඔබන්න. |
| Restore Drill FAIL | අලුත්ම backup එකක් හදලා ආයේ drill කරන්න. දිගටම fail නම් Backup page එකේ log excerpt එක support එකට යවන්න. |
| Admin password අමතක වුණා | Recovery Codes භාවිත කරන්න. නැත්නම් IT support එකට localhost-only emergency reset procedure එක භාර දෙන්න. |

---

## English — Deployment & Disaster Recovery

### 1. System requirements

| Item | Minimum | Recommended |
|---|---|---|
| Operating system | Windows 10 22H2 or Windows 11, 64-bit | Windows 11 64-bit |
| Processor | Dual-core 2 GHz | Quad-core or better |
| RAM | 8 GB | 16 GB on the SERVER |
| Free disk | 10 GB plus backup space | 50 GB+ SSD |
| Display | 1366 × 768 | 1920 × 1080 |
| Database | PostgreSQL 18, 64-bit — **SERVER only** | PostgreSQL 18 |
| Network | Wired or Wi-Fi LAN, same subnet | Wired connection for the SERVER |
| Power | — | UPS for the SERVER and router |
| Internet | Optional | Required for Google Drive backups and update checks |

The POS installer bundles the backend. **Python, Node.js and Rust are not
required on a shop laptop.** PostgreSQL is required only on the SERVER.

### 2. SERVER installation (step by step)

#### 2.1 Install PostgreSQL 18

1. Download the Windows installer from
   <https://www.postgresql.org/download/windows/>.
2. Run it as a Windows administrator.
3. Keep the default port **5432**.
4. Set a strong password for the `postgres` superuser and store it safely.
5. Select **Command Line Tools** and **pgAdmin**.
6. Add `C:\Program Files\PostgreSQL\18\bin` to the Windows **PATH**
   (System Properties → Environment Variables → Path). Backup and restore
   depend on `pg_dump`, `pg_restore`, `psql`, `createdb` and `dropdb`.
7. Confirm the tools work in a **new** PowerShell window:

   ```powershell
   psql --version
   pg_dump --version
   ```

#### 2.2 Create the database and database user

Open PowerShell as administrator:

```powershell
psql -U postgres
```

At the `postgres=#` prompt, replace `StrongPassword` with your own password:

```sql
CREATE ROLE lovely_pos LOGIN PASSWORD 'StrongPassword';
CREATE DATABASE lovely_tech_pos OWNER lovely_pos;
\q
```

Test the connection:

```powershell
psql -U lovely_pos -h 127.0.0.1 -d lovely_tech_pos -c "SELECT 1;"
```

#### 2.3 Create the deployment `.env`

The packaged backend reads `C:\ProgramData\LovelyTechPOS\.env` by default.
Create the folder and file as a Windows administrator.

```dotenv
APP_ENV=production
API_HOST=0.0.0.0
API_PORT=8000

DATABASE_URL=postgresql+psycopg://lovely_pos:StrongPassword@127.0.0.1:5432/lovely_tech_pos
SECRET_KEY=REPLACE_WITH_A_LONG_RANDOM_SECRET
POS_EMERGENCY_KEY=REPLACE_WITH_ANOTHER_LONG_RANDOM_SECRET

BACKUP_ROOT=C:/ProgramData/LovelyTechPOS/backups
PG_DUMP_BIN=pg_dump
PG_RESTORE_BIN=pg_restore
PSQL_BIN=psql
REQUIRE_VERIFIED_BACKUP_FOR_CLOSE=true

# Optional: Google Drive through rclone
GOOGLE_DRIVE_RCLONE_REMOTE=
GOOGLE_DRIVE_BACKUP_PATH=Lovely-Tech-POS
RCLONE_BIN=rclone
```

Generate random secrets with PowerShell. Use a **different** value for each
key:

```powershell
$b = New-Object byte[] 48
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
[Convert]::ToBase64String($b)
```

Rules:

- Never reuse `SECRET_KEY` as `POS_EMERGENCY_KEY`.
- Never send `.env` or either secret in chat, email, screenshots or tickets.
- `DATABASE_URL` must point at the local PostgreSQL database. Use
  `127.0.0.1`, not `localhost`, if IPv6 resolution is unreliable.
- The backend refuses to start if `DATABASE_URL` is missing. This is
  intentional — it cannot silently connect to the wrong database.

#### 2.4 Install the POS application

1. Download `Lovely Tech POS_1.0.0_x64-setup.exe` from the GitHub Release
   (or the Actions artifact for a manual build).
2. Double-click the installer. If SmartScreen warns, choose
   **More info → Run anyway** (the current installer is not code-signed).
3. Accept the default install location. The installer is per-user by default.
4. Launch **Lovely Tech POS** from the Start menu.

The bundled backend starts automatically on a SERVER. It runs
`alembic upgrade head` before serving traffic, so the database schema is
created or upgraded on first launch. If a migration fails, the backend exits
instead of serving a half-migrated database.

#### 2.5 Complete the Setup Wizard

1. Choose **Yes, this is the server**.
2. Choose **Start a new shop** for a new installation.
   Choose **Restore from backup** only when you are restoring an existing shop.
3. Enter the shop name (required), address, phone and e-mail.
4. Create the first admin account:
   - username: at least 3 characters, unique;
   - display name: required;
   - password: at least 8 characters.
5. Save the **recovery codes** shown on screen. They are displayed once and
   are the supported way to recover a forgotten admin password.
6. Click **Go to Login** and sign in as the admin.

#### 2.6 Configure the network

1. Give the SERVER a stable address: a DHCP reservation on the router or a
   static IP on the laptop.
2. Find the address:

   ```powershell
   ipconfig
   ```

   Look for `IPv4 Address`, for example `192.168.1.10`.
3. Allow the POS API through Windows Firewall on the **Private** profile:

   ```powershell
   New-NetFirewallRule -DisplayName "Lovely Tech POS API" `
     -Direction Inbound -Protocol TCP -LocalPort 8000 `
     -Action Allow -Profile Private
   ```

4. Automatic discovery uses mDNS. If you want discovery to work, also allow
   inbound UDP **5353** on the Private profile. Manual server configuration
   works even when mDNS is blocked.
5. Do **not** use a guest Wi-Fi network, a network with client isolation, or a
   VPN that blocks broadcast/multicast traffic between shop laptops.

#### 2.7 Enable Windows startup

Sign in as admin, open **Settings → Windows Startup**, and enable automatic
startup. On a SERVER, the bundled backend is registered through Windows Task
Scheduler (`ONLOGON`); the desktop app uses the current user's registry entry.
On a CLIENT, only the desktop app is registered.

### 3. CLIENT installation

A CLIENT does not need PostgreSQL and does not store shop data locally.

1. Run the same installer on the CLIENT laptop.
2. Connect the laptop to the same LAN as the SERVER.
3. Launch the app. It discovers the SERVER with mDNS.
4. Choose **No, this connects to an existing server**.
5. Enter an admin username and password **from the SERVER** and click
   **Test**. When it shows Connected, click **Join as Client**.
6. Sign in with the cashier's own account.

If discovery fails, use **Manual server configuration** and enter
`http://<server-ip>:8000` (for example `http://192.168.1.10:8000`). The
address must pass identity verification, not merely return any web page.

> A CLIENT cannot work while the SERVER is off. Use a UPS on the SERVER and
> keep it powered on during shop hours.

### 4. Backup and restore (UI steps)

#### 4.1 Create a backup

1. Open **Backup** (Admin only).
2. Click **Create Verified PostgreSQL Backup**.
3. Wait for the local status to show **VERIFIED**. Only verified backups are
   valid restore points.
4. If Google Drive is configured, wait for the separate Google Drive status.
   **SYNCED** means the file was uploaded and downloaded back with a matching
   checksum. Local and Google Drive statuses are independent:
   "Local VERIFIED + Drive NOT_QUEUED" still means the shop is safe locally,
   but there is no off-site copy yet.

Backups are stored in `C:\ProgramData\LovelyTechPOS\backups\` by default.
The filenames end in `.ltbak`.

#### 4.2 Restore on the current machine

1. Open **Backup** and find a row whose Local status is **VERIFIED**.
2. Click **Restore**.
3. Confirm, then enter the admin password.
4. The system creates a safety backup of the current database and then
   restores the selected backup. You may be asked to sign in again afterwards.

#### 4.3 Restore on a new machine

1. Install PostgreSQL 18 and the POS application on the new laptop.
2. Copy the deployment `.env` to `C:\ProgramData\LovelyTechPOS\.env`.
   Keep the same database name. If the PostgreSQL password differs, update
   `DATABASE_URL`.
3. Launch the app and choose **Restore from backup** in the Setup Wizard.
4. Choose **Upload from file**, select the `.ltbak` file, and click
   **Continue**.
5. Review the backup date, shop name, user count and shop UUID.
6. Tick **I understand this will replace the current database**, then click
   **Restore Now**.
7. After the restore completes, sign in with the **previous** admin account.

If the backup belongs to a different shop, the wizard shows a strong warning
and requires you to type `REPLACE`. Do not continue unless you are intentionally
replacing this shop's data.

### 5. Disaster recovery: lost or damaged laptop

Use this runbook when the SERVER laptop is stolen, dropped, flooded, or will
not boot.

#### 5.1 Immediate actions

1. Stop taking payments on the POS. Use the manual method until the server is
   restored.
2. **Do not wipe or reformat the old disk.** A repair technician may still be
   able to copy the PostgreSQL data directory.
3. Find the newest backup:
   - Google Drive: `gdrive:<Folder>/YYYY/MM/<backup>.ltbak`
   - Local: `C:\ProgramData\LovelyTechPOS\backups\`
   - USB/external drive, if an alternate backup target was configured
4. Record the backup filename and date in the shop's DR log.

#### 5.2 Restore to a replacement SERVER

1. Install PostgreSQL 18 on the replacement laptop.
2. Create the `lovely_pos` role and `lovely_tech_pos` database (Section 2.2).
3. Copy the old `.env` if available. Otherwise create a new one with the same
   database name and a new local password.
4. Install the POS application and launch it.
5. In the Setup Wizard choose **Restore from backup**.
6. If the backup is on Google Drive, download it first:

   ```powershell
   rclone copy "gdrive:Lovely Tech/2026/12/<backup>.ltbak" `
     "C:\ProgramData\LovelyTechPOS\backups\"
   ```

   Then choose the file in the wizard (or use **Backup → Import .ltbak File**
   on an initialized machine).
7. Complete the restore and sign in with the previous admin account.
8. Verify:
   - **Settings → Shop Profile** shows the same **Shop ID** as before.
   - Items, customers, recent sales and reports look correct.
   - **Backup → Run Restore Drill** returns **PASS**.
9. Configure Google Drive again if the rclone token was on the old laptop:
   `rclone config`, then **Settings → Automatic backup & Google Drive →
   Test Connection**.
10. On each CLIENT, open **Settings → This Machine** and either click
    **Rediscover Server** or **Reconnect to Server…** and enter the new
    SERVER address.

#### 5.3 If there is no backup

Do not create a new shop over the old data. Give the old disk or the
PostgreSQL data directory to an IT recovery specialist. A new installation
can overwrite recoverable files.

### 6. Moving the database to a new machine

There are two supported methods. **Method A is recommended** for normal shop
use because it uses the encrypted, checksum-verified `.ltbak` format.

#### Method A — `.ltbak` restore (recommended)

1. On the old SERVER, create a verified backup (**Backup → Create Verified
   PostgreSQL Backup**).
2. Copy the `.ltbak` file to a USB drive or download it from Google Drive.
3. Install PostgreSQL and the POS application on the new SERVER.
4. Restore the `.ltbak` through the Setup Wizard (Section 4.3).
5. Keep the old machine unchanged until the new machine passes a restore
   drill and a test sale.

This preserves all business data, the shop UUID, users, invoice templates and
history. Per-machine settings such as Windows startup registration and rclone
credentials are **not** part of the backup and must be set again.

#### Method B — PostgreSQL dump and restore (IT use)

Use this only when you need a raw database copy and can stop the POS.

On the old SERVER, stop the POS app and backend, then:

```powershell
pg_dump -U lovely_pos -h 127.0.0.1 -Fc -d lovely_tech_pos `
  -f C:\Temp\lovely_tech_pos.dump
```

On the new SERVER, create the role and empty database (Section 2.2), then:

```powershell
pg_restore -U lovely_pos -h 127.0.0.1 -d lovely_tech_pos `
  --clean --if-exists --no-owner C:\Temp\lovely_tech_pos.dump
```

Copy `C:\ProgramData\LovelyTechPOS\.env` and update `DATABASE_URL` if the
password or host changed. Launch the app. The packaged backend applies any
pending migrations automatically.

> Do not copy the live PostgreSQL `data` directory while PostgreSQL is
> running. A raw file copy can be inconsistent. Use `.ltbak` or `pg_dump`.

### 7. Shop name, contact details and invoice footer

#### 7.1 Shop profile

1. Sign in as **Admin**.
2. Open **Settings → Shop Profile**.
3. Edit:
   - Shop Name (required, max 150 characters)
   - Address
   - Phone
   - Email
   - Invoice Prefix (for example `LT`)
   - Light-mode and dark-mode logos (PNG, JPEG or SVG, max 500 KB each)
4. Click **Save Shop Profile**.

These details appear on receipts, the login screen and the app header. Only
an admin can edit them.

The **Shop ID** shown on this card is the permanent identity of the shop. It
survives backups and hardware changes. Do not try to change it.

#### 7.2 Receipt footer

1. Open **Settings → Invoice Templates**.
2. Edit the default template for the paper size in use (80mm, A4, A5 or A6).
3. In the **Footer** section, change **Footer note**.
   Tokens `{shop_name}` and `{phone}` are replaced automatically.
4. Save the template.

The final branding line **“Software by Lovely Tech · …”** is locked and is
always printed last. It is a developer branding line and is not editable.

#### 7.3 Invoice prefix

Changing **Invoice Prefix** affects new invoices only. Existing invoice
numbers are never rewritten. Choose a short prefix and avoid changing it
frequently so staff and customers are not confused.

### 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| App shows Offline | The SERVER laptop is off, the backend is not running, or the LAN is down. On the SERVER open `http://127.0.0.1:8000/health`. |
| CLIENT cannot find the server | Different network/VLAN, guest Wi-Fi, client isolation, or firewall. Set the Windows network profile to Private; allow TCP 8000 and UDP 5353; use **Manual server configuration**. |
| “Database connection failed” | PostgreSQL service is stopped, the password in `DATABASE_URL` is wrong, or the database does not exist. Check `psql -U lovely_pos -d lovely_tech_pos -c "SELECT 1;"`. |
| Backup fails | PostgreSQL `bin` is not on PATH, the backup folder is not writable, or the disk is full. Check `pg_dump --version` and free space. |
| Google Drive shows Not connected | rclone is missing, the `gdrive` remote is not configured, or the saved remote name differs. Run `rclone lsd gdrive:` and **Test Connection**. |
| Restore drill fails | Create a fresh backup and run the drill again. If it still fails, send the Backup page log excerpt and the build version from **Settings → About** to support. |
| Admin password forgotten | Use a saved recovery code. If none is available, IT support must use the localhost-only emergency reset procedure with `POS_EMERGENCY_KEY`. |
| Installer warns about an unknown publisher | The current installer is not code-signed. Verify the file came from the official GitHub Release before choosing **Run anyway**. |

### 9. Operations checklist

**Daily**

- [ ] Shop opens with the SERVER on and the app showing Online.
- [ ] Day Start is completed with the correct opening cash.
- [ ] Day End triggers a verified backup before closing.

**Weekly**

- [ ] Backup page shows a recent **VERIFIED** local backup.
- [ ] Google Drive shows **SYNCED** (if enabled).
- [ ] Run **Run Restore Drill** and confirm **PASS**.
- [ ] Check **Admin → Error Logs** for unresolved problems.

**Monthly / quarterly**

- [ ] Copy a recent `.ltbak` to a USB drive kept outside the shop.
- [ ] Review user accounts and deactivate staff who have left.
- [ ] Run a restore drill on a spare machine or test database.
- [ ] Confirm the SERVER UPS battery is healthy.
- [ ] Rotate `POS_EMERGENCY_KEY` if it may have been exposed.

### 10. Security notes

- Give each cashier their own account. Never share the admin password.
- Admin actions ask for the admin password again. This is intentional.
- Recovery codes are shown once. Store them offline, not in a chat or email.
- `.env`, `rclone.conf` and database dumps contain secrets. Restrict access.
- The POS uses HTTP on a trusted shop LAN. Do not expose port 8000 to the
  public internet. If remote access is required, use a VPN.
- Keep Windows, PostgreSQL and the POS updated. The app checks GitHub
  Releases for updates but never installs them automatically.

---

**Related documents**

- [Release build and installer](RELEASE.md)
- [Google Drive backup setup](gdrive-setup.md)
- [Restore drill details](restore-drill.md)
- [User manual](USER_MANUAL.md)
- [Admin manual](ADMIN_MANUAL.md)
