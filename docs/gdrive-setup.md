# Google Drive off-site backups (rclone)

Lovely Tech POS uploads each **verified** `.ltbak` backup to Google Drive
through **rclone**. The POS never stores a Google password or OAuth credential;
rclone owns those in its own config file (`rclone.conf`). The POS database only
stores the remote name (for example `gdrive`) and the folder name (for example
`Lovely Tech`).

> A copy of this guide is bundled at `frontend/public/docs/gdrive-setup.md` so
> the in-app **Setup guide** button can open it offline. Keep both files in sync.
>
> A local backup and a Google Drive copy are two different things.
> "Local: Verified" means the encrypted file exists on this computer.
> "Google Drive: Synced" means the off-site copy was uploaded **and** downloaded
> back with a matching SHA-256 checksum. The Backup page always shows both.

---

## සිංහල — අත්පොත (ව්‍යාපාරික හිමිකරු සඳහා)

### මේකෙන් වෙන්නේ මොකක්ද?

ඔබේ POS එක දිනපතා අලුත් backup එකක් හදනවා. ඒ backup එක Google Drive එකටත්
පිටපත් වුණොත්, ලැප්ටොප් එක නැති වුණත්, හොරකමක් වුණත් ඔබේ ව්‍යාපාරික දත්ත
තවමත් ආරක්ෂිතව Drive එකේ තියෙනවා. POS එක Google ගිණුමට කෙළින්ම login
වෙන්නේ නැහැ; ඒ වැඩේ කරන්නේ **rclone** කියන විශ්වාසදායක මෙවලමයි.

### එක් වරක් පමණක් කරන සැකසුම

**1. rclone install කරන්න (Windows)**

1. Start menu → "Terminal" හෝ "PowerShell" open කරන්න.
2. මේ command එක type කරන්න:

   ```powershell
   winget install --id Rclone.Rclone --exact
   ```

3. Install ඉවර වුණාට පස්සේ **අලුත්** Terminal එකක් open කරන්න.
4. මේක type කරලා version එක පෙනෙනවද බලන්න:

   ```powershell
   rclone version
   ```

**2. Google Drive authorize කරන්න**

1. Terminal එකේ `rclone config` type කරන්න.
2. `n` ඔබලා අලුත් remote එකක් හදන්න.
3. Name එකට **`gdrive`** ලෙස type කරන්න (POS එකේ remote name එකත්
   `gdrive`ම වෙන්න ඕනේ).
4. Storage එකට **`drive`** (Google Drive) තෝරන්න.
5. Scope එකට **`3`** (full access) තෝරන්න.
6. ඉතුරු ප්‍රශ්නවලට default උත්තර දෙන්න.
7. Browser එක open වුණාම ඔබේ Google account එක තෝරලා **Allow** කරන්න.
8. Terminal එකට ආපහු ඇවිත් config එක save කරන්න.

**3. හරිද කියලා බලන්න**

```powershell
rclone lsd gdrive:
```

ඔබේ Drive folder ලැයිස්තුව පෙනෙනවා නම් හරි. මෙය fail වුණොත් POS එකට
කලින් rclone එක හදන්න ඕනේ.

**4. POS Settings එකේ සම්බන්ධ කරන්න**

1. POS එකේ **Settings** → **Automatic backup & Google Drive** යන්න.
2. Remote name: `gdrive`
3. Folder name: ඔබේ කඩේ නම (උදා: `Lovely Tech`)
4. **Save Google Drive** ඔබන්න. Admin password එක අහයි.
5. **Test Connection** ඔබන්න.
   - **Connected** (කොළ පාට) = හරි.
   - **Connection failed** (කහ පාට) = පහල තියෙන error message එක බලන්න.
6. **Upload backups to Google Drive** toggle එක on කරන්න.
7. **Enable automatic backup** toggle එක on කරලා වෙලාව තෝරන්න
   (උදා: `23:00` — රාත්‍රී 11ට). **Save Backup Schedule** ඔබන්න.

> Test Connection එක pass වුණාට පස්සේ විතරයි POS එක "Connected" කියලා
> පෙන්නන්නේ. rclone install කරලා තියෙනවා කියන එකෙන් සම්බන්ධයි කියලා
> අදහස් වෙන්නේ නැහැ.

### බහුලව එන දෝෂ

| Error message | තේරුම | කරන්න ඕනේ |
|---|---|---|
| `rclone is not installed on this machine` | rclone හොයාගන්න බැහැ | අලුත් Terminal එකක `rclone version` බලන්න. නැත්නම් `RCLONE_BIN` එක `backend/.env` එකේ `rclone.exe` තියෙන සම්පූර්ණ path එකට දාන්න, ඊට පස්සේ POS server එක restart කරන්න. |
| `remote 'gdrive' is not configured` | rclone config එකේ `gdrive` නැහැ | `rclone config` run කරලා `gdrive` කියන නමින් remote එක හදන්න. |
| `could not be opened` / `Failed to create file system` | remote එක හැදුවට විවෘත කරන්න බැහැ | `rclone config` එකේ remote name එක හරිද බලන්න, ආයේ connect කරන්න. |
| `authorization expired` | Google access කල් ඉකුත් වෙලා | `rclone config reconnect gdrive:` run කරන්න. ඊට පස්සේ POS එකේ **Test Connection** ඔබන්න. |
| `Google Drive storage is full` | Drive එකේ ඉඩ මදි | Purani files delete කරන්න හෝ වෙනත් Google account එකක් use කරන්න. |
| `request timed out` | Internet connection ප්‍රශ්නයක් | Internet එක බලලා ආයේ try කරන්න. |
| `checksum mismatch after download` | Upload වුණු file එක හරි නැහැ | POS එක ආයේ try කරයි. Backup page එකේ **Retry Upload** ඔබන්න. Local file එක මකන්න එපා. |

### දෝෂ සොයා ගන්නේ කොහොමද?

- **Backup** page එකේ **Local** සහ **Google Drive** කියලා වෙන වෙනම status
  පෙනෙනවා. Local `Verified` වුණත් Google Drive `Abandoned` වෙන්න පුළුවන්.
- Google Drive column එකේ **Retry Upload** button එක තියෙනවා. ඒක ඔබලා
  admin password එක දෙන්න.
- තවම fail වෙනවා නම්, POS server එකේ backend log file එකේ අන්තිම lines
  copy කරන්න. Screenshot එකක් ගන්නවා නම් Settings → About card එකේ
  build/version සහ Backup page එකේ error message එකත් එකට ගන්න.
- Support එකට කවදාවත් `rclone.conf`, Google password, හෝ OAuth credential
  එවන්න එපා. ඒවා ඔබේ machine එකේ පමණයි තියෙන්න ඕනේ.

### Restore Drill (backup එක restore වෙනවද කියලා පරීක්ෂා කිරීම)

- **Backup** page එකේ **Run Restore Drill** button එක ඔබන්න. Admin password එක අහයි.
- එය අලුත්ම backup එක තාවකාලික පරීක්ෂණ database එකකට restore කරලා row counts,
  random sales/ledger entries, alembic version සහ schema එක පරීක්ෂා කරනවා. ඔබේ
  ඇත්ත දත්තවලට කිසිම වෙනසක් කරන්නේ නැහැ. සාමාන්‍යයෙන් තත්පර 5-10ක් ගන්නවා.
- සතියකට වරක් run කරන්න.
- අන්තිම verified backup එක පැය 6කට වඩා පරණ නම් POS එක **fresh backup එකක්
  හදන්නද?** කියලා අහනවා. **Create Backup & Run** තෝරන්න — එතකොට drill එක
  නිවැරදිව compare වෙනවා. **Use Existing Backup** තෝරනවා නම් පරණ backup එකෙන්ම
  drill කරයි; ඊට පස්සේ sales වෙලා තිබුණොත් FAIL වෙන්න පුළුවන්.
- **PASS** = backup එක හරියට restore වෙනවා. **FAIL** නම් Backup page එකේ last
  drill status එක සහ log excerpt එකේ අන්තිම error line එක බලලා, build version
  එකත් එකට support එකට යවන්න.

---

## English — IT / developer guide

### Prerequisites

- Windows 10 or newer (the POS server machine).
- rclone v1.60 or newer.
- A Google account with enough Drive space for the nightly `.ltbak` files.
- The POS server must be able to reach the internet at backup time.

### 1. Install rclone

```powershell
winget install --id Rclone.Rclone --exact
```

Or download the Windows zip from <https://rclone.org/downloads/> and add the
folder to `PATH`.

Open a **new** terminal so the PATH update is visible, then:

```powershell
rclone version
```

If the POS runs as a Windows service, the service may not inherit the user
PATH. Set `RCLONE_BIN` in `backend/.env` to the full path of `rclone.exe`
(for example `C:\Program Files\rclone\rclone.exe`) and restart the service.

### 2. Create the Google Drive remote

```powershell
rclone config
```

* `n` → new remote
* name: `gdrive` (must match the POS **Remote name**)
* storage: `drive` (Google Drive)
* scope: `3` (drive — full access; needed to create folders and upload)
* accept the defaults for the remaining prompts
* authorise in the browser when asked

Verify:

```powershell
rclone lsd gdrive:
```

If this fails, fix rclone before changing POS settings.

### 3. Configure the POS (admin UI)

**Settings → Automatic backup & Google Drive**:

1. Remote name `gdrive`; folder name `Lovely Tech` (use the shop name).
2. **Save Google Drive** (admin re-authentication required).
3. **Test Connection**. Green/Connected only appears after `rclone lsd` succeeds
   for the **saved** remote. If you edit the remote name, save it first — the
   Test button is disabled while the name is unsaved.
4. Enable **Upload backups to Google Drive**.
5. Enable the schedule and pick a **24-hour** shop-local time (default `23:00`,
   timezone `Asia/Colombo`).
6. Use **Run Restore Drill** once on the Backup page to prove the newest backup
   restores. It takes 5–10 seconds and never touches live data.

### Folder structure

Files are uploaded to:

```
REMOTE:FOLDER/YYYY/MM/<backup filename>.ltbak
```

Example: `gdrive:Lovely Tech/2026/12/manual-20261203-231500-a1b2c3.ltbak`.
The year/month comes from the backup's creation time in `Asia/Colombo`.

### What the POS verifies

For every upload the server:

1. re-hashes the local file and refuses to upload if it differs from the hash
   recorded when the backup was queued;
2. runs `rclone copy --checksum --immutable` into the year/month folder;
3. downloads the uploaded object back to a temporary file and compares its
   SHA-256 with the local file (Google Drive does not expose SHA-256, so
   metadata alone is never trusted);
4. deletes the remote copy and retries if the checksums differ.

The **local** backup is never deleted, even after repeated upload failures.
Retries use exponential backoff (5 min → 24 h); after 10 failed attempts the
queue row becomes `ABANDONED` and the Backup page offers **Retry Upload** (one
row) and **Retry All Abandoned**. Both require admin re-authentication.

### Restore drill (prove the backup can be restored)

Run it from **Backup → Run Restore Drill** (admin re-authentication required):

- The drill restores the newest `.ltbak` into a throw-away database
  (`lovely_tech_restore_test`), validates row counts, five random sales and
  ledger entries, the alembic version and the schema snapshot, then drops the
  test database. The live database is only read; `lovely_tech_pos` is never a
  restore target.
- It takes about 5–10 seconds.
- Run it weekly. It also works in the packaged desktop build — no Python,
  terminal or `scripts\` folder is needed.
- If the latest verified backup is more than 6 hours old, the Backup page
  offers **Create Backup & Run**. Accept it for an accurate drill; choosing
  **Use Existing Backup** runs against the older file, which can fail if sales
  were recorded since that backup.
- **PASS** means the backup restored correctly. On **FAIL**, check the last
  drill status and log excerpt on the Backup page and send that excerpt (plus
  the build version from Settings → About) to support.

### Manual restore from Drive (disaster recovery)

```powershell
rclone copy "gdrive:Lovely Tech/2026/12/<backup>.ltbak" C:\ProgramData\LovelyTechPOS\backups\
```

Then use the normal **Restore** flow. Keep the local `.ltbak` — it is the
verified encryption envelope.

### Re-authentication / expired access

If Google access expires, the POS shows a friendly "authorization expired"
message and the queue keeps retrying. On the server:

```powershell
rclone config reconnect gdrive:
```

Then press **Test Connection** again in Settings.

### Account change

Switch to a different Google account. The rclone remote name can stay
`gdrive`; reconnecting replaces the saved OAuth token with a token for the new
account. The POS database is not changed.

1. On the POS **server**, open PowerShell.
2. Run:

   ```powershell
   rclone config reconnect gdrive:
   ```

3. A browser window opens. Sign in with the **new** Google account and click
   **Allow**.
4. Return to the terminal and check that rclone saved the new token:

   ```powershell
   rclone lsd gdrive:
   ```

5. In the POS go to **Settings → Automatic backup & Google Drive** and click
   **Test Connection**.

Notes:

- Backups already uploaded stay in the **old** account. Remove them there if
  you no longer need them; the POS cannot delete files from an account it is no
  longer connected to.
- The next scheduled or manual backup uploads to the new account using the same
  folder name.
- If the remote name in the POS is not `gdrive`, use that name in the command
  (for example `rclone config reconnect mydrive:`).

**සිංහල:** POS server එකේ PowerShell විවෘත කර `rclone config reconnect gdrive:`
ධාවනය කරන්න. විවෘත වන browser එකේ නව Google account එකෙන් sign in වී Allow කරන්න.
පසුව Settings → **Test Connection** ඔබන්න. පැරණි backups පැරණි account එකේම
රැඳී තිබේ; ඒවා එතැනින් ඉවත් කළ යුතුය.

### Support information

Include these when asking for help (never include credentials):

- `LTPOS_BUILD_SHA` / the build version shown in Settings → About.
- `GET /health` response (status/version only).
- Backup page status pills and the exact error text shown to the admin.
- Backend log lines around the failure (`backend` JSON logs). Redact paths if
  the shop considers them sensitive.

### Security notes

- `rclone.conf` contains the OAuth credential. Restrict it to the Windows
  account that runs the POS server (`%APPDATA%\rclone\rclone.conf`). Never copy
  it into the repo, the database, logs, or a support ticket.
- The POS logs never include rclone config content or secrets.
- rclone calls have hard timeouts (15 s for connection tests, 60 s each for the
  upload and the read-back verification) so a hung network call cannot hang the
  POS.
- No real credential belongs in this document. Examples are placeholders only.
