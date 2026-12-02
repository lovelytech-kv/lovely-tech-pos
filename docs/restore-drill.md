# Restore Drill / ප්‍රතිසාධන අභ්‍යාසය

A restore drill proves that today's `.ltbak` backup can actually be restored and
that the restored copy is complete. `scripts/restore_drill.py` performs the
drill into a throw-away database so the live shop data is never replaced.

- Script: `scripts/restore_drill.py`
- Restore database: `lovely_tech_restore_test` (fixed name, not configurable)
- Source database: `DATABASE_URL` in `backend/.env` (read-only during the drill)
- Never touched as a restore target: `lovely_tech_pos`

---

## සිංහල

### මොකද මේකෙන් වෙන්නේ

1. `C:\ProgramData\LovelyTechPOS\backups\` තුළ ඇති අලුත්ම `.ltbak` V2 backup
   එක තෝරාගන්නවා (හෝ `--backup-file` මගින් එකක් දෙන්න පුළුවන්).
2. එය decrypt කර `lovely_tech_restore_test` කියන **වෙනම** database එකකට
   restore කරනවා. `lovely_tech_test15` හෝ `lovely_tech_pos` කිසිසේත්
   වෙනස් වෙන්නේ නැහැ.
3. පහත දේවල් සත්‍යාපනය කරනවා:
   - ප්‍රධාන tables 9ක row ගණන source database එකට සමානද
   - අහඹු sales 5ක `grand_total` සහ අහඹු ledger entries 5ක
     `amount / movement_kind / source_id` සමානද
   - `alembic_version` සමානද
   - `scripts/check_schema_drift.py` → CLEAN ද
4. සාර්ථක නම් restore database එක ඉවත් කර `DRILL PASS in Xs` print කරනවා.
5. අසාර්ථක නම් restore database එක **රඳවා තබනවා** (පරීක්ෂා කිරීමට) සහ
   `DRILL FAIL - see above` print කර exit code 1 ලබා දෙනවා.

### කවදා run කරන්න ඕන

- **කාර්තුවකට වරක් (quarterly)** — Q2 තීරණය: මේ අවස්ථාවේදී manual, automated
  නොවේ. Automation Phase 5.
- වැදගත් release එකක් deploy කළ පසු.
- backup / restore / encryption code එකක් වෙනස් කළ පසු.
- නව laptop එකකට මාරු වීමට පෙර (backup එක restore වෙනවාද බලන්න).

### කොහොමද run කරන්නේ

Repo root එකේ සිට:

```powershell
cd C:\lovely-tech-pos

# අලුත්ම V2 backup එක ස්වයංක්‍රීයව තෝරයි
python scripts\restore_drill.py

# නිශ්චිත backup එකක්
python scripts\restore_drill.py --backup-file "C:\ProgramData\LovelyTechPOS\backups\lovely-tech-123.ltbak"

# සාර්ථක වුණත් restore DB එක රඳවා ගන්න (debugging)
python scripts\restore_drill.py --keep

# කලින් drill DB එකේ data තිබේ නම් එය ප්‍රතිස්ථාපනය කරන්න
python scripts\restore_drill.py --force
```

**වැදගත්:** drill එක සිදු කරන්න කලින් **අලුත් backup එකක්** ගන්න
(Shift End / Day End, හෝ Admin → Backup). පරණ backup එකක් සමඟ run කළොත්
ඊට පසු එකතු වූ rows නිසා row-count validation අසාර්ථක විය හැක. එය backup
එකේ ප්‍රශ්නයක් නොව, backup එක පරණ බව පෙන්වන සංඥාවක් පමණි.

### fail වුණොත් මොකද කරන්නේ

1. Output එකේ `VALIDATION FAILED` කොටස කියවන්න.
2. `lovely_tech_restore_test` database එක ඉවත් **නොකරන්න**. එය පරීක්ෂාවට
   රඳවා ඇත.
3. පහත දේ පරීක්ෂා කරන්න:
   - backup file එක අලුත්ද? (`Backup created:` line)
   - `.env` හි `DATABASE_URL` නිවැරදි source එකටද?
   - `check_schema_drift.py` output එකේ සැබෑ schema වෙනසක්ද?
   - disk space / PostgreSQL tools (createdb, dropdb, psql, pg_restore) තිබේද?
4. අලුත් backup එකක් ගෙන නැවත run කරන්න:
   `python scripts\restore_drill.py --force`
5. නැවතත් fail නම්, manager ට report කර `lovely_tech_restore_test` එක
   manual ලෙස drop කරන්න:
   `dropdb --force lovely_tech_restore_test`

**කිසිම විටෙක** `lovely_tech_pos` ට restore නොකරන්න. Script එක එය
explicitly refuse කරයි.

### ආරක්ෂණ නීති

- Restore target එක **හැමවිටම** `lovely_tech_restore_test` පමණි.
- Source DB එක read-only mode එකෙන් පමණක් කියවයි.
- `--force` නැතුව දැනටමත් data ඇති drill DB එකක් drop නොකරයි.
- `lovely_tech_pos` නම හෝ එය අඩංගු නමක් target ලෙස පැමිණියොත් exit code 2.

---

## English

### What the drill does

1. Picks the newest `LTPOS-BACKUP-V2` `.ltbak` file in
   `BACKUP_ROOT` (`C:\ProgramData\LovelyTechPOS\backups`), unless
   `--backup-file` names one explicitly.
2. Verifies the outer SHA-256 and decrypts the Fernet envelope
   (`app.backup.service.decrypt_backup_file`), then writes the plain custom-format
   dump to a temporary folder.
3. Creates `lovely_tech_restore_test` with `createdb` (after dropping an existing
   copy safely) and restores with `pg_restore --no-owner --no-privileges
   --exit-on-error`.
4. Validates against a snapshot of the source taken **before** the restore:
   - row counts of `users`, `sales`, `sale_lines`, `purchases`,
     `purchase_lines`, `ledger_entries`, `audit_log`, `invoice_templates`, `items`,
     `login_events`
   - `audit_log` and `login_events` are append-only: the restored count is compared
     with the count captured when the dump started (tolerance 5 rows), so an audit
     or login write during the backup cannot fail the drill. Other tables must match
     the live source exactly, so a stale backup still fails.
   - 5 random `sales.invoice_no` → `grand_total`
   - 5 random `ledger_entries.id` → `amount`, `movement_kind`, `source_id`
   - `alembic_version` equality
   - `scripts/check_schema_drift.py --database-url <restore>` must be CLEAN
5. On success: drops the restore database (unless `--keep`) and prints
   `DRILL PASS in <Xs>`. The result is recorded as a `RESTORE_DRILL_PASS` row in
   `audit_log` so the Backup screen can show the last drill (best-effort; an audit
   write failure only warns and never changes the exit code).
6. On failure: keeps `lovely_tech_restore_test` for inspection, prints the
   failures, records `RESTORE_DRILL_FAIL`, and exits 1.

### When to run

- **Quarterly** (manual by decision Q2; automation is Phase 5).
- After any release that changes backup/restore, encryption, or migrations.
- Before migrating the server to new hardware.
- After a PostgreSQL major-version upgrade.

### Prerequisites

- PostgreSQL client tools on `PATH`: `psql`, `createdb`, `dropdb`, `pg_restore`.
  Usually `C:\Program Files\PostgreSQL\<version>\bin`.
- `backend/.env` with the correct `DATABASE_URL` (source, read-only use) and
  `SECRET_KEY` (backup encryption key). The script loads it explicitly through
  `LTPOS_ENV_FILE`, independent of the current directory.
- At least one `.ltbak` V2 backup in `BACKUP_ROOT`.
- Enough disk space for the restore database (roughly the size of the source
  data plus indexes).
- A source database that has not changed since the backup. For a meaningful
  drill, take a fresh verified backup immediately before running it.

> Safety note: `app/core/config.py` resolves `backend/.env` from its own file
> location, independent of the current working directory, and refuses to start
> without an environment file. The repo-root `conftest.py` additionally refuses
> test runs against non-test databases. Set `LTPOS_ENV_FILE` only when you
> intentionally need a different environment file.

### Usage

```powershell
cd C:\lovely-tech-pos
python scripts\restore_drill.py
python scripts\restore_drill.py --backup-file "C:\path\to\backup.ltbak"
python scripts\restore_drill.py --keep
python scripts\restore_drill.py --force
```

Exit codes:

| Code | Meaning | Restore DB |
|------|---------|------------|
| 0 | DRILL PASS | dropped (kept with `--keep`) |
| 1 | DRILL FAIL (validation/restore step) | kept for inspection |
| 2 | drill could not start (bad args, missing tool/backup, unsafe target, wrong key) | unchanged |

`--force` is only needed when `lovely_tech_restore_test` already exists and
contains user rows (for example a previous failed drill). Without it the script
refuses rather than discarding possible evidence.

### What is validated

| Check | Detail |
|-------|--------|
| Row counts | 9 business tables compared with the source snapshot taken at drill start |
| Sales spot-check | 5 random invoices; exactly one restored row; `grand_total` equal |
| Ledger spot-check | 5 random entries by `id`; `amount`, `movement_kind`, `source_id` equal |
| Alembic | restored `alembic_version` == source `alembic_version` |
| Schema drift | repo checker must return CLEAN (see note below) |

**pg_dump deparse note:** PostgreSQL may rewrite the *text* of a `CHECK`
constraint when a dump is restored (for example
`ANY ((ARRAY['80mm'::character varying])::text[])` becomes
`ANY (ARRAY[('80mm'::character varying)::text])`). These are semantically
identical. The drill tolerates exactly this class of difference and prints
`[tolerated: semantically identical, pg_dump deparse only]`. Any other
structural difference still fails the drill.

**Stale backup note:** row counts compare against the live source. If the backup
was taken yesterday, today's new sales/users will make the counts differ. That
is expected. Take a fresh backup immediately before the drill (Shift End / Day
End or Admin → Backup).

### Interpreting a sample run

```
 Source DB (read-only) : lovely_tech_test15
 Restore target        : lovely_tech_restore_test
 ...
 Row counts ... all OK
 Spot-check 5 random sales ... OK
 Schema drift check ... RESULT: CLEAN
 Cleanup               : dropped lovely_tech_restore_test
 DRILL PASS in 6.36s
```

A 1.3 MB dump took about 6 seconds end-to-end on the shop laptop
(decrypt ~0.05 s, create ~0.6 s, restore ~2.5 s, validate ~2.2 s). Larger
databases take proportionally longer on restore/validation.

### Troubleshooting

| Symptom | Cause / fix |
|---------|-------------|
| `PostgreSQL command-line tools not found on PATH` | Add `C:\Program Files\PostgreSQL\<version>\bin` to PATH, reopen the terminal |
| `Backup authentication failed: ... different SECRET_KEY` | The backup came from another installation or `SECRET_KEY` changed; use the correct key/file |
| `outer hash mismatch` | Backup file corrupted or still syncing; copy it locally and retry |
| `already exists and contains N user row(s)` | Previous failed drill; inspect, then re-run with `--force` |
| Row counts mismatch on every table | Backup predates current data; take a fresh backup and retry |
| `relation "ledger_entries" does not exist` | Backup predates migration 0053/0054; restore proves the old schema, not a failure of pg_restore. Re-drill with a current backup |
| Schema drift reports real differences | Apply `alembic upgrade head` on the source, take a new backup, re-run |
| `DRILL FAIL` but restore DB kept | Inspect it with `psql`, then `dropdb --force lovely_tech_restore_test` after the investigation |

### Manual PowerShell procedure (if the script cannot run)

This is the same drill done by hand. Replace secrets with the values from
`backend\.env`. **Never** change the database name to the live shop database.

```powershell
# 0. Settings
$backup   = "C:\ProgramData\LovelyTechPOS\backups\lovely-tech-XXXX.ltbak"
$password = "<DATABASE_URL password>"
$server   = "127.0.0.1"
$port     = "5432"
$user     = "lovely_pos"
$source   = "postgresql://$user`:$password@$server`:$port/lovely_tech_test15"
$maint    = "postgresql://$user`:$password@$server`:$port/postgres"
$restore  = "postgresql://$user`:$password@$server`:$port/lovely_tech_restore_test"
$env:PGPASSWORD = $password

# 1. Check the drill database is not someone's real data
psql --dbname $restore -c "SELECT count(*) FROM users;"

# 2. Create the restore database
createdb --maintenance-db $maint lovely_tech_restore_test

# 3. Decrypt the backup to a temporary dump
cd C:\lovely-tech-pos\backend
python -c "from app.backup.service import decrypt_backup_file; from app.core.config import settings; m,r=decrypt_backup_file(r'$backup', secret=settings.secret_key); open(r'C:\Windows\Temp\drill.dump','wb').write(r); print(m.get('format'), len(r))"

# 4. Restore it
pg_restore --no-owner --no-privileges --exit-on-error --dbname $restore C:\Windows\Temp\drill.dump

# 5. Row counts (compare each with the source)
psql --dbname $restore -c "SELECT count(*) FROM users;"
psql --dbname $restore -c "SELECT count(*) FROM sales;"
psql --dbname $restore -c "SELECT count(*) FROM sale_lines;"
psql --dbname $restore -c "SELECT count(*) FROM purchases;"
psql --dbname $restore -c "SELECT count(*) FROM purchase_lines;"
psql --dbname $restore -c "SELECT count(*) FROM ledger_entries;"
psql --dbname $restore -c "SELECT count(*) FROM audit_log;"
psql --dbname $restore -c "SELECT count(*) FROM invoice_templates;"
psql --dbname $restore -c "SELECT count(*) FROM items;"

# 6. Alembic + schema drift
psql --dbname $restore -c "SELECT version_num FROM alembic_version;"
cd C:\lovely-tech-pos
python scripts\check_schema_drift.py --database-url $restore

# 7. Spot-check one sale and one ledger row
psql --dbname $restore -c "SELECT invoice_no, grand_total FROM sales ORDER BY random() LIMIT 5;"
psql --dbname $restore -c "SELECT id, amount, movement_kind, source_id FROM ledger_entries ORDER BY random() LIMIT 5;"

# 8. Cleanup (only after you are satisfied)
dropdb --force --maintenance-db $maint lovely_tech_restore_test
Remove-Item C:\Windows\Temp\drill.dump
```

Remember: the manual drift check may show the two pg_dump deparse-only
constraint differences described above; those are expected. Any other difference
is real.

### Quarterly schedule

- Q1: January, Q2: April, Q3: July, Q4: October (or the shop's chosen week).
- Record in the shop maintenance log: date, operator, backup filename, total
  elapsed seconds, PASS/FAIL, and the failure reason if any.
- Keep failed restore databases only until the investigation is closed, then
  drop them.
- Automation of this drill is deferred to Phase 5; until then it is a manual
  quarterly task.

### Safety rules

1. The restore target is always exactly `lovely_tech_restore_test`.
2. `lovely_tech_pos` is never a valid restore target; the script refuses it
   explicitly, and any other name is rejected.
3. The source database is opened read-only
   (`default_transaction_read_only=on`) for snapshots and counts.
4. Never run `bootstrap_security.py`, seed scripts, or data-import scripts as
   part of a drill.
5. Never restore a drill over the live database to "save time".
