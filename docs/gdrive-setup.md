# Google Drive off-site backups (rclone)

Lovely Tech POS uploads its verified `.ltbak` backups to Google Drive through
**rclone**. The POS never stores Google credentials: rclone owns them in its own
config file. The app only stores the *remote name* and *folder* in the database.

## 1. Install rclone (server machine)

Windows (recommended):

```powershell
winget install --id Rclone.Rclone --exact
```

Open a **new** terminal after installation so the PATH update is visible:

```powershell
rclone version
```

If the POS runs as a Windows service, that service may not inherit the user
PATH. Set `RCLONE_BIN` in `backend/.env` to the full path of `rclone.exe`
(for example `C:\Program Files\rclone\rclone.exe`), then restart the service.

## 2. Create the Google Drive remote

```powershell
rclone config
```

* `n` → new remote
* name: `gdrive` (this must match the POS *remote name*)
* storage: `drive` (Google Drive)
* scope: `3` (drive — full access; needed to create folders and upload)
* accept the defaults for the remaining prompts
* authorise in the browser when asked

Verify it works:

```powershell
rclone lsd gdrive:
```

You should see your Drive folders. If this fails, fix rclone first — the POS
cannot use a remote that rclone itself cannot open.

## 3. Tell the POS about the remote (admin UI, Chunk 18b)

In **Backup → Automatic Backup**:

1. Enable the schedule and choose a local time (default `23:00`).
2. Enable Google Drive, enter remote `gdrive` and folder `Lovely Tech`
   (use the shop name; the app appends `YYYY/MM`, so files live at
   `gdrive:Lovely Tech/2026/12/<backup>.ltbak`).
3. Press **Test Connection**. A green result means `rclone lsd gdrive:`
   succeeded on the server.
4. Use **Run now** once to confirm an upload end-to-end.

The POS also shows queue status (pending / uploading / failed / abandoned) and
the last upload error.

## 4. What the POS verifies

For every upload the server:

1. re-hashes the local file and refuses to upload if it differs from the hash
   recorded when the backup was queued;
2. runs `rclone copy --checksum --immutable` into `REMOTE:FOLDER/YYYY/MM/`;
3. reads the remote SHA-256 (`rclone sha256sum`, falling back to
   `rclone hashsum SHA-256 --download` when the backend does not expose it);
4. deletes the *remote* copy and retries if the checksums differ.

The **local** backup is never deleted, even after repeated upload failures.
Retries use exponential backoff (5 min → 24 h); after 10 failed attempts the
queue row is marked `ABANDONED` and the admin sees an alert.

## 5. Re-authentication / expired access

If the Drive token expires, the POS shows a friendly "authorization expired"
message. Fix it on the server:

```powershell
rclone config reconnect gdrive:
```

Then press **Test Connection** again. Pending queue rows retry automatically.

## 6. Manual restore from Drive (disaster recovery)

```powershell
rclone copy "gdrive:Lovely Tech/2026/12/backup-....ltbak" C:\ProgramData\LovelyTechPOS\backups\
```

Then use the normal **Restore** flow in the POS (Setup → Restore backup). Keep
the local `.ltbak`; it is the verified encryption envelope.

## 7. Security notes

* `rclone.conf` contains the OAuth token. Restrict it to the Windows account
  that runs the POS server (`%APPDATA%\rclone\rclone.conf`). Never copy it into
  the repo, the database, logs, or a support ticket.
* The POS logs never include rclone config content or tokens.
* rclone calls have hard timeouts (15 s for connection tests, 60 s for upload /
  verification) so a hung network call cannot hang the POS.
