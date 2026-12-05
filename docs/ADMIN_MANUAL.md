# Lovely Tech POS — Admin Manual (Shop Owner)

**Version:** 1.0.0  
**For:** Shop owner, manager and supervisor  
**Languages:** සිංහල / English

This manual covers the owner-level tasks: items, purchases and FIFO cost,
approvals, cash and day end, reports, users, backups and Google Drive.

> **Security rule:** Admin actions ask for your password again. This is
> deliberate. Never leave an admin session open on the counter, and never
> give your admin password to a cashier.

---

## 1. Admin role and first checks / Admin භූමිකාව

### සිංහල

- **User role** (ADMIN / CASHIER) යනු ඔබට app එකේ කුමන තිර පෙනේද යන්නයි.
- **Machine role** (SERVER / CLIENT) යනු ලැප්ටොප් එකේ data තියෙනවාද, නැත්නම්
  එය තව server එකකට සම්බන්ධද යන්නයි. මේ දෙක වෙනස්.
- පළමු වතාවට login වුණාට පස්සේ පහත දේ බලන්න:
  1. **Settings → Shop Profile** — shop name, address, phone, logo හරිද?
  2. **Settings → Windows Startup** — SERVER එකේ auto-start on ද?
  3. **Settings → Automatic backup & Google Drive** — schedule සහ GDrive හරිද?
  4. **Users** — cashier accounts හරිද, පැරණි staff inactive ද?
  5. **Backup** — අලුත්ම backup **VERIFIED** ද?
- Admin ට පමණක් පෙනෙන menus: `Settings`, `Admin`, `Users`, `Backup`,
  `Error Logs`.

### English

- **User role** (ADMIN / CASHIER) decides which screens a person can use.
- **Machine role** (SERVER / CLIENT) decides whether this laptop stores data
  or connects to another server. They are different settings.
- On your first sign-in, confirm:
  1. **Settings → Shop Profile** — shop name, address, phone and logo.
  2. **Settings → Windows Startup** — automatic startup on the SERVER.
  3. **Settings → Automatic backup & Google Drive** — schedule and Drive.
  4. **Users** — cashier accounts are correct and former staff are inactive.
  5. **Backup** — the latest backup is **VERIFIED**.
- Admin-only menus: `Settings`, `Admin`, `Users`, `Backup`, `Error Logs`.

---

## 2. Managing items / භාණ්ඩ කළමනාකරණය

### සිංහල

**අලුත් item එකක් එකතු කරන්න**

1. `Items` menu එකට යන්න.
2. **Add Item** ඔබන්න.
3. පහත තොරතුරු පුරවන්න:
   - **Description** (අනිවාර්යයි, එකම නම දෙපාරක් තිබිය නොහැක)
   - **Category** (අනිවාර්යයි)
   - **Item Type** (අනිවාර්යයි)
   - **Brand**, **Model**, **Compatible models**
   - **Sale price** — විකුණුම් මිල
   - **Barcode** — barcode scanner එකෙන් scan කරන්න හෝ type කරන්න
   - **Low stock threshold** — stock එක මේ ගණනට හෝ ඊට අඩුවෙන් ගියාම
     alert එකක් පෙනේ (default 5)
   - **Warranty default** — None / Days / Months / Checking Only / Custom
4. **Save** ඔබන්න.

**Category සහ Item Type**

- **Manage Categories & Types** ඔබලා category සහ type add/edit කරන්න.
- Category එකක් හෝ type එකක් නැත්නම් item form එකේදීම **+ New** ඔබලා
  හදන්න පුළුවන්.
- **Phone / IMEI item** එකකට **Serialized** type එකක් තෝරන්න. එවිට
  purchase එකේදී IMEI එකක් අවශ්‍ය වේ; POS එකේදී IMEI scan කළ යුතුයි.
- Type code එක auto-generate වේ. Advanced toggle එකෙන් අතින් වෙනස්
  කරන්න පුළුවන්.

**Stock සහ low stock**

- `Items` තිරයේ **All stock / In stock / Low stock / Out of stock** filter
  එකෙන් stock තත්ත්වය බලන්න.
- Stock chip එකේ පාට:
  - කොළ = ප්‍රමාණවත්
  - කහ = low stock (threshold එකට සමාන හෝ අඩු)
  - රතු = out of stock
- Item එකක් edit කරලා **Low stock threshold** එක වෙනස් කරන්න පුළුවන්.
- Item එකක් **deactivate** කළොත් POS එකේ නොපෙනේ; history එක රැඳී තිබේ.
  **Show inactive** ඔබලා එය ආයේ **Reactivate** කරන්න පුළුවන්.
- Cashier ට `Items` තිරය **read-only**. Item හදන්න/වෙනස් කරන්න Admin
  අවශ්‍යයි.

**Item Cost Review Queue**

`Admin` තිරයේ **Item Cost Review Queue** එකේ buy cost නැති items පෙනේ.
එහි buy cost එක දාලා **Set Cost** ඔබන්න. එය profit report නිවැරදි වීමට
අවශ්‍යයි.

### English

**Add an item**

1. Open `Items`.
2. Click **Add Item**.
3. Complete:
   - **Description** (required; duplicate names are rejected)
   - **Category** (required)
   - **Item Type** (required)
   - **Brand**, **Model**, **Compatible models**
   - **Sale price**
   - **Barcode** — scan with the barcode scanner or type it
   - **Low stock threshold** — the stock level that triggers a low-stock
     alert (default 5)
   - **Warranty default** — None / Days / Months / Checking Only / Custom
4. Click **Save**.

**Categories and item types**

- Click **Manage Categories & Types** to add or edit them.
- You can also create a category or type from inside the item form with
  **+ New**.
- For phones tracked by IMEI, choose a **Serialized** item type. Purchases
  then require IMEI numbers, and the POS requires an IMEI scan before the
  sale can complete.
- The type code is generated automatically. Use the Advanced toggle if you
  need a custom code.

**Stock and low-stock alerts**

- Use **All stock / In stock / Low stock / Out of stock** on `Items`.
- Stock chip colours:
  - Green = healthy
  - Amber = low stock (at or below the threshold)
  - Red = out of stock
- Edit an item to change its **Low stock threshold**.
- Deactivating an item hides it from the POS but keeps its history.
  Use **Show inactive** and **Reactivate** to bring it back.
- Cashiers see `Items` as **read-only**. Only an Admin can create or edit
  items.

**Item Cost Review Queue**

`Admin` contains an **Item Cost Review Queue** for active items with no known
buy cost. Enter the buy cost and click **Set Cost**. Profit reporting is not
reliable until these are filled in.

---

## 3. Purchases and FIFO cost / මිලදී ගැනීම් සහ FIFO පිරිවැය

### සිංහල

**Purchase එකක් record කරන්න**

1. `Purchases` menu එකට යන්න.
2. **New Purchase** තෝරන්න.
3. **Purchase date** එක දෙන්න (අනිවාර්යයි).
4. **Invoice / reference** — supplier invoice හෝ GRN number.
5. **Supplier** (අවශ්‍ය නම්). අලුත් supplier කෙනෙක් නම් **+ New supplier…**
   ඔබන්න. Supplier payment purchase entry එකේ කොටසක් නොවේ.
6. **+ Add Line** ඔබලා item එක search කරන්න.
7. **Qty** දෙන්න. Serialized item එකක් නම් **One IMEI/serial per line**
   box එකේ එකින් එක IMEI දෙන්න.
8. Admin නම් **Unit cost** එක දෙන්න. එය **FIFO cost layer** එකක් ලෙස
   save වේ.
9. **Save Purchase** ඔබන්න.

**FIFO යනු කුමක්ද?**

- ඔබ මිලදී ගන්නා සෑම purchase line එකක්ම එක් **cost layer** එකක්.
- විකුණුමක් වන විට system එක පැරණිම (පළමුව මිලදී ගත්) layer එකෙන් පිරිවැය
  ගණනය කරයි. මේක **FIFO (First In, First Out)**.
- ඒ නිසා profit සහ COGS නිවැරදි වන්නට සෑම purchase line එකකටම නිවැරදි
  unit cost එකක් තිබිය යුතුයි.
- Cost එකක් නැති line එකක් **Pending cost** ලෙස රැඳේ. එය
  `Purchases → History → Status: Pending cost` එකේ පෙනේ.
- Purchase එකක් save කළාට පස්සේ detail එක open කරලා **Enter Cost** ඔබලා
  cost එක දෙන්න පුළුවන්.

**Cashier purchase සහ Admin review**

- Cashier ට buy cost පෙනෙන්නේ නැහැ. ඔහු/ඇය quantity සහ IMEI පමණක් දායි.
- එවිට purchase එක **Awaiting admin review** ලෙස සටහන් වේ.
- Admin එය History එකේ open කරලා cost එක දෙන්න ඕනේ.
- Cost එක දුන්නාට පස්සේ line එක **Completed** වේ.

**වැරදි purchase එකක් නිවැරදි කරන්න**

Purchase detail එකේ Admin ට **Cost**, **Qty**, **Date**, **Correct
reference** සහ **Assign supplier** විකල්ප ඇත. සෑම correction එකකටම:

1. නිවැරදි අගය දෙන්න.
2. **Reason** එකක් ලියන්න.
3. Admin password එක දෙන්න.
4. **Apply audited correction** ඔබන්න.

එය audit log එකේ සටහන් වේ. පැරණි purchase එකක් මකා දැමීමක් නැහැ.

### English

**Record a purchase**

1. Open `Purchases`.
2. Select **New Purchase**.
3. Enter the **Purchase date** (required).
4. Enter the **Invoice / reference** — supplier invoice or GRN number.
5. Choose a **Supplier** if needed. Use **+ New supplier…** to create one.
   Supplier payment is not part of purchase entry.
6. Click **+ Add Line** and search for the item.
7. Enter **Qty**. For a serialized item, enter one IMEI/serial per line in
   the IMEI box.
8. As Admin, enter **Unit cost**. This becomes a **FIFO cost layer**.
9. Click **Save Purchase**.

**What FIFO means**

- Every purchase line is a **cost layer**.
- When an item is sold, the system uses the oldest remaining layer first.
  This is **FIFO — First In, First Out**.
- Profit and COGS are only accurate when every purchase line has the correct
  unit cost.
- A line saved without a cost stays in **Pending cost**. Find it under
  `Purchases → History → Status: Pending cost`.
- Open the purchase detail later and click **Enter Cost** to fill it in.

**Cashier purchases and Admin review**

- Cashiers do not see buy cost. They enter quantity and IMEI only.
- Their purchase is marked **Awaiting admin review**.
- An Admin opens it in History and enters the cost.
- Once the cost is entered, the line becomes **Completed**.

**Correct a purchase**

In the purchase detail, Admin has **Cost**, **Qty**, **Date**, **Correct
reference** and **Assign supplier** actions. Every correction requires:

1. The corrected value.
2. A **Reason**.
3. The Admin password.
4. Click **Apply audited correction**.

The correction is written to the audit log. Purchases are never silently
deleted.

---

## 4. Approvals, expenses and controls / අනුමත කිරීම් සහ වියදම්

### සිංහල

**Discount approvals**

- Cashier ගේ discount limit එකට වඩා වැඩි discount එකක් දුන්නොත් POS එක
  **Discount approval requested** කියා approval ID එකක් හදයි.
- `Admin` තිරයේ **Approval Requests** කොටසේ එය පෙනේ.
- **Approve** හෝ **Reject** ඔබන්න.
- Approve කළාට පස්සේ cashier එම approval ID එක POS එකේ දාලා sale එක
  ආයේ complete කරයි. එකම approval එක වෙනත් sale එකකට භාවිත කරන්න බැහැ.

**Expenses**

- `Expenses` තිරයේ Cashier දාන expense එකක් **Pending Admin approval** ලෙස
  රැඳේ.
- `Admin → Pending Expense Approvals` එකේ එය **Approve** හෝ **Reject**
  කරන්න.
- Approve වුණාට පස්සේ පමණක් එය profit/cash reports වලට එකතු වේ.
- Expenses monthly outflow එකක් ලෙස සැටවේ; Day-End drawer එකෙන්
  ස්වයංක්‍රීයව අඩු නොවේ.

**Other Income**

- `Expenses` තිරයේ **Other Income** mode එකෙන් දාන අලුත් ආදායමද
  approval එකක් අවශ්‍ය වේ.
- `Admin → Pending Other Income Approvals` එකේ approve/reject කරන්න.

**Suppliers**

- `Admin → Suppliers` එකේ supplier master එක තබාගන්න.
- Purchase එකට supplier කෙනෙක් සම්බන්ධ කළ හැක. Supplier ගෙවීම් POS එකේ
  purchase entry එකේ කොටසක් නොවේ.

**Stock adjustment, damage/loss සහ void**

`Admin` තිරයේ:

- **Stock Adjustment** — stock එක අතින් වෙනස් කරන්න. හේතුවක් සහ Admin
  password එකක් අවශ්‍යයි. Serialized phone එකක් නම් අදාළ IMEI තෝරන්න.
- **Damage / Loss Records** — නරක් වූ භාණ්ඩයක් හෝ නැති වූ භාණ්ඩයක්
  damage/loss ලෙස record කරන්න.
- **Void Sale** — අදම වැරදී record වූ sale එකක් void කරන්න. Return එකක්
  හෝ settlement එකක් තිබේ නම් void නොකර `Returns` භාවිත කරන්න. Void
  කිරීමෙන් stock, IMEI, warranty, drawer සහ reports reverse වේ. Invoice
  number එක ආයේ භාවිත නොවේ.

**Targets**

`Admin → Targets` එකේ දෛනික හෝ මාසික sales/profit/repair targets දාන්න.
ඒවා Overview තිරයේ **Target Progress** widget එකේ පෙනේ.

### English

**Discount approvals**

- If a cashier gives a discount above their limit, the POS creates an
  **Approval Request** with an approval ID.
- It appears in `Admin → Approval Requests`.
- Click **Approve** or **Reject**.
- After approval, the cashier enters that approval ID in the POS and retries
  the sale. An approval cannot be reused for a different sale.

**Expenses**

- An expense entered by a cashier stays **Pending Admin approval**.
- Approve or reject it in `Admin → Pending Expense Approvals`.
- Only approved expenses appear in profit and cash reports.
- Expenses are treated as monthly outflows; they do not automatically reduce
  the Day-End cash drawer.

**Other Income**

- Income entered through `Expenses → Other Income` also needs approval.
- Approve or reject it in `Admin → Pending Other Income Approvals`.

**Suppliers**

- Maintain the supplier master in `Admin → Suppliers`.
- A supplier can be attached to a purchase. Supplier payments are not part of
  POS purchase entry.

**Stock adjustment, damage/loss and void**

In `Admin`:

- **Stock Adjustment** — change stock manually with a reason and Admin
  password. For serialized phones, select the exact IMEI units.
- **Damage / Loss Records** — record damaged or missing stock.
- **Void Sale** — void a sale recorded wrongly on the same day. If a return
  or settlement exists, use `Returns` instead of voiding. Voiding reverses
  stock, IMEI, warranty, drawer and reports. The invoice number is never
  reused.

**Targets**

Use `Admin → Targets` to set daily or monthly sales, profit or repair
targets. They appear in the **Target Progress** widget on Overview.

---

## 5. Cash and Day End / මුදල් සහ දින අවසානය

### සිංහල

**Day Start**

1. `Cash / Day` යන්න.
2. **Opening Cash** එක දෙන්න.
3. Rs. 5000, 2000, 1000, 500, 100, 50, 20 නෝට්ටු ගණන දෙන්න.
4. **Denomination Total** එක opening cash එකට සමාන විය යුතුයි.
5. **Start Day** ඔබන්න.

**දවස තුළ**

- **Other Cash In** — drawer එකට එකතු වන වෙනත් මුදල්.
- **Day-End Reload** — Dialog/Airtel/Mobitel/Hutch reload එකක්. එය
  Day-End එකේදී එක් වරක් සටහන් වේ.
- **Admin · Opening Cash Correction** — opening cash එක වැරදී record වුණොත්
  පමණක්. හේතුවක් සහ Admin password එකක් අවශ්‍යයි.

**Shift End සහ Day End**

- Cashier **Cashier Shift End** ඔබලා shift එක අවසන් කරයි.
- Admin **Continue Today Business** ඔබලා එදිනම ආයේ business කරන්න පුළුවන්.
- **Complete Day End** සඳහා:
  1. **Physical Cash Count** එකේ ඇත්ත නෝට්ටු ගණන දෙන්න.
  2. **Mandatory Day End Reason** එක ලියන්න.
  3. **Complete Day End** ඔබන්න.
- Day End එක **verified backup** එකක් සාර්ථකව හැදුණාට පස්සේ පමණක්
  complete වේ. Backup එක fail වුණොත් Day End එක complete නොවේ; Backup page
  එකේ දෝෂය නිවැරදි කරන්න.
- Closed day එකක් ආයේ open කරන්න **Admin Reopen** ඔබන්න. එය critical
  action එකක්; Admin password එක අවශ්‍යයි.

**Expected සහ actual cash**

- **Expected Cash** = opening cash + cash sales + cash in − cash out.
- **Actual Cash** = ඔබ ගණන් කළ නෝට්ටු.
- **Difference** = actual − expected. හිඟයක් හෝ අධිකයක් නම් reason එකේ
  පැහැදිලි කරන්න.
- Reloads **Cash In Hands** report එකේ නොඑකතු වේ; **Cash Drawer** report
  එකේ පමණක් පෙනේ.

### English

**Day Start**

1. Open `Cash / Day`.
2. Enter the **Opening Cash**.
3. Enter the count for Rs. 5000, 2000, 1000, 500, 100, 50 and 20 notes.
4. The **Denomination Total** must equal the opening cash.
5. Click **Start Day**.

**During the day**

- **Other Cash In** — other cash added to the drawer.
- **Day-End Reload** — a Dialog/Airtel/Mobitel/Hutch reload. It is recorded
  once for Day End.
- **Admin · Opening Cash Correction** — only when the recorded opening cash
  is wrong. It requires a reason and the Admin password.

**Shift End and Day End**

- A cashier clicks **Cashier Shift End** to end their shift.
- An Admin can click **Continue Today Business** to continue the same day.
- To complete **Day End**:
  1. Enter the actual note counts in **Physical Cash Count**.
  2. Write the **mandatory Day End Reason**.
  3. Click **Complete Day End**.
- Day End completes only after a **verified backup** succeeds. If the backup
  fails, Day End does not complete; fix the error shown on the Backup page.
- To reopen a closed day, use **Admin Reopen**. It is a critical action and
  requires the Admin password.

**Expected and actual cash**

- **Expected Cash** = opening cash + cash sales + cash in − cash out.
- **Actual Cash** = the notes you counted.
- **Difference** = actual − expected. Explain any shortage or excess in the
  reason.
- Reloads are excluded from **Cash In Hands** and appear only in the
  **Cash Drawer** report.

---

## 6. Reports / වාර්තා

### සිංහල

`Reports` menu එකේ **Standard Reports** සහ **Custom Reports** යන tabs දෙකක් ඇත.

**Standard Reports**

1. දින පරාසය තෝරන්න. **Today**, **Yesterday**, **This Month**,
   **This Year**, **Previous Month** shortcuts ඇත.
2. Report type එක තෝරන්න:
   - **Sales** — bills, cash/card/online, refunds, expenses, profit
   - **Profit (Admin)** — revenue, COGS, expenses, losses, other income,
     reversals, net profit
   - **Cash Flow (Admin)** — Cash/Card/Online in, out, net
   - **Cash In Hands (Admin)** — cash in hand after cash movements
   - **Cash Drawer (Admin)** — opening, inflow, outflow, reload, actual,
     difference by day
   - **Purchases (Admin)** — purchase lines and costs
   - **Repairs**, **Warranty**, **Stock**
3. **Load** ඔබන්න.
4. **Excel** හෝ **PDF** ඔබලා export කරන්න.
5. Date range එක දින 366කට වඩා වැඩි විය නොහැක.

**Custom Reports**

1. **Custom Reports** tab එකට යන්න.
2. **New Report** ඔබන්න.
3. Report type එක තෝරන්න: Sales / Purchases / Repairs / Items.
4. අවශ්‍ය columns තෝරන්න.
5. Filters දෙන්න (status, payment method, active/inactive).
6. නමක් දීලා **Save Report** ඔබන්න.
7. පසුව **Run** ඔබලා දින පරාසය තෝරන්න. **Excel** හෝ **PDF** export
   කරන්න පුළුවන්.

**වැදගත්**

- Profit, Cash Flow, Cash In Hands, Cash Drawer සහ Purchases reports Admin
  ට පමණක්.
- Ledger එක financial reports වල **source of truth**. එය append-only;
  කිසිවක් අතින් edit නොකරයි.
- Cost නැති purchases තිබේ නම් profit අඩු/වැරදි විය හැක. **Item Cost
  Review Queue** සහ **Pending cost** purchases හිස් කරන්න.
- “No data for this date range” පෙනේ නම් දින පරාසය හෝ filter එක නිවැරදිද
  බලන්න.

### English

`Reports` has two tabs: **Standard Reports** and **Custom Reports**.

**Standard reports**

1. Choose the date range. Shortcuts: **Today**, **Yesterday**,
   **This Month**, **This Year**, **Previous Month**.
2. Choose the report type:
   - **Sales** — bills, cash/card/online, refunds, expenses, profit
   - **Profit (Admin)** — revenue, COGS, expenses, losses, other income,
     reversals, net profit
   - **Cash Flow (Admin)** — Cash/Card/Online in, out and net
   - **Cash In Hands (Admin)** — cash remaining after cash movements
   - **Cash Drawer (Admin)** — opening, inflow, outflow, reload, actual and
     difference by day
   - **Purchases (Admin)** — purchase lines and costs
   - **Repairs**, **Warranty**, **Stock**
3. Click **Load**.
4. Click **Excel** or **PDF** to export.
5. A date range cannot exceed 366 days.

**Custom reports**

1. Open the **Custom Reports** tab.
2. Click **New Report**.
3. Choose the type: Sales / Purchases / Repairs / Items.
4. Tick the columns you need.
5. Add filters (status, payment method, active/inactive).
6. Name the report and click **Save Report**.
7. Click **Run**, choose the date range, then export to **Excel** or **PDF**.

**Important**

- Profit, Cash Flow, Cash In Hands, Cash Drawer and Purchases are Admin-only.
- The movement ledger is the **source of truth** for financial reports. It is
  append-only; nothing is edited by hand.
- If purchase costs are missing, profit can be wrong. Clear the **Item Cost
  Review Queue** and any **Pending cost** purchases.
- If a report shows “No data for this date range”, check the dates and
  filters first.

---

## 7. Users and permissions / පරිශීලකයින් සහ අවසර

### සිංහල

**Cashier account එකක් හදන්න**

1. `Users` menu එකට යන්න.
2. **+ Create User** ඔබන්න.
3. **Username**, **Display Name**, **Role** (Cashier/Admin), **Password**
   (අවම අකුරු 8) දෙන්න.
4. Cashier නම් **Discount Limit %** එක දෙන්න (0–100).
5. **Must change password on first login** තෝරන්න (නිර්දේශිත).
6. Admin password එක දෙන්න.
7. **Create User** ඔබන්න.

**User එකක් වෙනස් කරන්න**

- **Edit** ඔබලා display name, discount limit, active/inactive සහ
  must-change-password වෙනස් කරන්න.
- **Reset Pwd** ඔබලා තාවකාලික password එකක් දෙන්න. ඊළඟ login එකේදී
  cashier ට අලුත් password එකක් දෙන්න වේ.
- User කෙනෙක් delete කරන්නේ නැහැ. ඔහු/ඇය **Inactive** කරන්න. එවිට
  history එකේ නම රැඳී තිබේ.

**Role permissions**

- `Admin → Role Permissions` එකේ Cashier role එකට අවශ්‍ය permissions
  තෝරන්න. **Save Permissions** ඔබන විට Admin password එක අවශ්‍යයි.
- `Settings → Permissions (Cashier)` එකේ ඇත්තේ **මේ ලැප්ටොප් එකේ** tabs
  පෙන්වීම/සැඟවීම පමණි. එය security boundary එකක් නොවේ; server එකේ role
  permissions එකම තීරණය කරයි.
- Admin permissions සැමවිටම සම්පූර්ණයි.

**Recovery codes**

- `Settings → Recovery Codes` එකේ ඉතිරි codes ගණන පෙනේ.
- **Regenerate Codes** ඔබන විට පැරණි codes අවලංගු වේ. අලුත් codes print
  කරලා ආරක්ෂිත තැනක තබන්න.

**Machine role**

- `Settings → This Machine` එකේ SERVER/CLIENT role එක පෙනේ.
- CLIENT එකක server address වෙනස් වුණොත් **Reconnect to Server…** හෝ
  **Rediscover Server** භාවිත කරන්න.
- Machine role එකයි user role එකයි වෙනස්. Cashier කෙනෙකුට machine role
  වෙනස් කරන්න බැහැ.

### English

**Create a cashier account**

1. Open `Users`.
2. Click **+ Create User**.
3. Enter **Username**, **Display Name**, **Role** (Cashier/Admin) and
   **Password** (at least 8 characters).
4. For a cashier, set **Discount Limit %** (0–100).
5. Leave **Must change password on first login** ticked (recommended).
6. Enter your Admin password.
7. Click **Create User**.

**Edit a user**

- Click **Edit** to change the display name, discount limit, active status or
  must-change-password flag.
- Click **Reset Pwd** to set a temporary password. The cashier must choose a
  new password on next login.
- Users are not deleted. Set them **Inactive** instead; their name stays in
  history.

**Role permissions**

- Use `Admin → Role Permissions` to choose what the Cashier role can do.
  **Save Permissions** requires the Admin password.
- `Settings → Permissions (Cashier)` only shows or hides tabs **on this
  laptop**. It is a convenience, not a security boundary; the server-side
  role permissions are authoritative.
- Admin permissions are always complete.

**Recovery codes**

- `Settings → Recovery Codes` shows how many unused codes remain.
- **Regenerate Codes** invalidates all old unused codes. Print the new codes
  and store them safely.

**Machine role**

- `Settings → This Machine` shows SERVER or CLIENT.
- If a CLIENT's server address changes, use **Reconnect to Server…** or
  **Rediscover Server**.
- Machine role and user role are different. A cashier cannot change the
  machine role.

---

## 8. Backup and Google Drive / උපස්ථ සහ Google Drive

### සිංහල

**මූලික නීති**

- Local backup එකක් **VERIFIED** නම් පමණක් එය restore කළ හැක.
- Google Drive එක වෙනම පිටපතක්. Local සහ Google Drive status **වෙන වෙනම**
  බලන්න.
- Automatic backup default එකෙන් **off**. Admin එකෙන් on කළ යුතුයි.
- Backup file එක `C:\ProgramData\LovelyTechPOS\backups\` තුළ `.ltbak`
  ලෙස තිබේ.

**Google Drive සකසන්න (එක් වරක්)**

1. SERVER එකේ rclone install කරන්න:

   ```powershell
   winget install --id Rclone.Rclone --exact
   ```

2. අලුත් Terminal එකක `rclone version` ධාවනය කරන්න.
3. `rclone config` ධාවනය කර `gdrive` නමින් Google Drive remote එකක්
   හදන්න. Scope එකට `3` (full access) තෝරන්න.
4. `rclone lsd gdrive:` ධාවනය කර folder list එක පෙනෙනවාද බලන්න.
5. `Admin → Settings → Automatic backup & Google Drive` යන්න.
6. **Remote name** = `gdrive`, **Folder name** = ඔබේ shop name.
7. **Save Google Drive** ඔබන්න (Admin password).
8. **Test Connection** ඔබන්න. **Connected** පෙනෙනවා නම් හරි.
9. **Upload backups to Google Drive** on කරන්න.
10. **Enable automatic backup** on කරලා **Backup time (HH:MM)** දෙන්න
    (default 23:00, Sri Lanka time).
11. **Save Backup Schedule** ඔබන්න.

**Backup page**

- **Create Verified PostgreSQL Backup** — අලුත් backup එකක් හදයි.
- Local **VERIFIED** = restore point එකක් ලෙස භාවිත කළ හැක.
- Google Drive **SYNCED** = upload + download checksum සාර්ථක.
- **Run Restore Drill** — backup එක restore වෙනවාද පරීක්ෂා කරයි.
  Live data වෙනස් නොවේ. සතියකට වරක් run කරන්න.
- **Import .ltbak File** — අලුත් machine එකකින් ගෙනා backup එකක් import
  කරන්න.
- **Restore** — VERIFIED backup එකක් restore කරන්න. Current database එක
  safety backup එකකට පසුව replace වේ.
- **Restore from Point-in-Time** — PITR. එය UI එකෙන් automatic execute
  නොවේ; manual PowerShell procedure එකක් අවශ්‍යයි.
- **Cleanup Old Backups** — දින 7–365කට පැරණි backups ඉවත් කරන්න.
  Local file + Google Drive copy දෙකම ඉවත් වේ. Latest verified backup එක
  තබාගැනීම recommended.

**Restore Drill**

1. **Backup → Run Restore Drill** ඔබන්න.
2. අලුත්ම verified backup එක පැය 6කට වඩා පැරණි නම් **Create Backup & Run**
   තෝරන්න.
3. Admin password එක දෙන්න. තත්පර 5–10ක් ගනී.
4. **PASS** = backup එක restore වේ. **FAIL** = Backup page එකේ log excerpt
   එක support එකට යවන්න.

**GDrive account වෙනස් කරන්න**

1. `Settings → Change Google Drive Account` ඔබන්න.
2. SERVER එකේ `rclone config reconnect gdrive:` ධාවනය කරන්න.
3. අලුත් Google account එකෙන් sign in කර Allow කරන්න.
4. නැවත **Test Connection** ඔබන්න.

> `rclone.conf` හෝ Google password කිසිම chat, email හෝ screenshot එකකට
> එවන්න එපා.

### English

**Ground rules**

- Only a **VERIFIED** local backup is a valid restore point.
- Google Drive is a separate off-site copy. Always read the local and Drive
  statuses separately.
- Automatic backup is **off by default**. An Admin must enable it.
- Backup files are stored as `.ltbak` in
  `C:\ProgramData\LovelyTechPOS\backups\`.

**Set up Google Drive (one time)**

1. On the SERVER, install rclone:

   ```powershell
   winget install --id Rclone.Rclone --exact
   ```

2. Open a **new** terminal and run `rclone version`.
3. Run `rclone config` and create a Google Drive remote named `gdrive`.
   Choose scope `3` (full access).
4. Run `rclone lsd gdrive:` and confirm your folders appear.
5. Open `Settings → Automatic backup & Google Drive`.
6. Set **Remote name** to `gdrive` and **Folder name** to your shop name.
7. Click **Save Google Drive** (Admin password required).
8. Click **Test Connection**. **Connected** means the saved remote works.
9. Enable **Upload backups to Google Drive**.
10. Enable **Enable automatic backup**, set **Backup time (HH:MM)**
    (default 23:00, Sri Lanka time).
11. Click **Save Backup Schedule**.

**Backup page**

- **Create Verified PostgreSQL Backup** — create a new backup.
- Local **VERIFIED** — valid restore point.
- Google Drive **SYNCED** — uploaded and downloaded back with a matching
  checksum.
- **Run Restore Drill** — prove the backup restores. Live data is not
  changed. Run it weekly.
- **Import .ltbak File** — import a backup brought from another machine.
- **Restore** — restore a VERIFIED backup. The current database is replaced
  after a safety backup.
- **Restore from Point-in-Time** — PITR. It never auto-executes from the UI;
  it requires the manual PowerShell procedure.
- **Cleanup Old Backups** — remove backups older than 7–365 days. This
  removes both the local file and the Google Drive copy. Keeping the latest
  verified backup is recommended.

**Restore drill**

1. Open **Backup → Run Restore Drill**.
2. If the latest verified backup is more than 6 hours old, choose
   **Create Backup & Run**.
3. Enter the Admin password. It takes about 5–10 seconds.
4. **PASS** means the backup restores. On **FAIL**, send the Backup page log
   excerpt to support.

**Change the Google Drive account**

1. Click `Settings → Change Google Drive Account`.
2. On the SERVER run `rclone config reconnect gdrive:`.
3. Sign in with the new Google account and click Allow.
4. Return to Settings and click **Test Connection**.

> Never send `rclone.conf` or a Google password in chat, email or a
> screenshot.

---

## 9. Error logs and updates / දෝෂ සහ updates

### සිංහල

**Error Logs**

- `Error Logs` menu එකේ frontend සහ backend දෝෂ එකතු වේ.
- Error එකක් open කරලා විස්තරය බලන්න. එය නිවැරදි කළාට පස්සේ **Resolve**
  ඔබන්න.
- **Cleanup** ඔබන්නේ resolved සහ දින 30කට වඩා පැරණි errors පමණි. Unresolved
  errors ස්වයංක්‍රීයව මැකෙන්නේ නැහැ.
- Error logs audit log එකට වෙනස්. Audit log එකේ “කවුද මොනවා වෙනස් කළේද”
  තියෙනවා; error logs එකේ technical දෝෂ තියෙනවා.
- Error එකක් නැවත නැවත ආවොත් screenshot එකක් සහ **Settings → About** එකේ
  build version එක support එකට යවන්න.

**Updates**

- `Settings → About` එකේ version සහ build එක පෙනේ.
- **Check for Updates** ඔබලා අලුත් version එකක් තිබේද බලන්න.
- Update එකක් තිබේ නම් notification එකක් පෙනේ. App එක **කිසිවිටෙක**
  ස්වයංක්‍රීයව download/install නොකරයි. Installer එක GitHub Release එකෙන්
  බාගෙන install කරන්න.
- Update කිරීමට පෙර **verified backup** එකක් ගන්න.

**Windows Startup**

- `Settings → Windows Startup` එකේ on කරන්න.
- SERVER backend එක Task Scheduler `ONLOGON` task එකක් ලෙස run වේ;
  CLIENT app එක current user registry entry එකක් ලෙස run වේ.
- Autostart යනු **per-machine** setting එකක්; backup/restore එකෙන්
  copy නොවේ. අලුත් machine එකක ආයේ on කරන්න.

### English

**Error Logs**

- `Error Logs` collects frontend and backend errors.
- Open an error to see the details. After fixing it, click **Resolve**.
- **Cleanup** removes only errors that are **resolved and older than 30
  days** by default. Unresolved errors are never auto-deleted.
- Error logs are separate from the audit log. The audit log answers “who
  changed what”; error logs are technical failures.
- If the same error keeps returning, send a screenshot and the build version
  from **Settings → About** to support.

**Updates**

- `Settings → About` shows the version and build.
- Click **Check for Updates** to look for a newer release.
- If an update exists, the app shows a notification. It **never**
  automatically downloads or installs an update. Download the installer from
  the GitHub Release and install it yourself.
- Take a **verified backup** before updating.

**Windows Startup**

- Enable it in `Settings → Windows Startup`.
- On a SERVER, the backend runs as a Task Scheduler `ONLOGON` task; on a
  CLIENT, the app uses the current user's registry entry.
- Autostart is a **per-machine** setting. It is not copied by backup/restore.
  Enable it again on a new machine.

---

## 10. Admin checklists / Admin ලැයිස්තු

### සිංහල

**දිනපතා**

- [ ] Day Start opening cash එක නිවැරදියි.
- [ ] Pending expense / income / discount approvals බලන්න.
- [ ] Pending cost purchases සහ Item Cost Review Queue බලන්න.
- [ ] Day End verified backup එකක් සමඟ complete වුණා.
- [ ] Error Logs එකේ අලුත් unresolved errors බලන්න.

**සතිපතා**

- [ ] Backup page එකේ අලුත්ම **VERIFIED** backup එක බලන්න.
- [ ] Google Drive **SYNCED** ද බලන්න.
- [ ] **Run Restore Drill** → **PASS**.
- [ ] Low stock items බලලා purchase order කරන්න.
- [ ] Cash Drawer report එකේ differences බලන්න.

**මාසිකව / කාර්තුවකට වරක්**

- [ ] පිටත තැනක තබාගත් `.ltbak` copy එකක් refresh කරන්න.
- [ ] Users list එක check කරලා අවශ්‍ය නැති accounts inactive කරන්න.
- [ ] Recovery codes ඉතිරි ගණන බලන්න; අවශ්‍ය නම් regenerate කරන්න.
- [ ] Admin password සහ `POS_EMERGENCY_KEY` rotate කරන්න.
- [ ] SERVER UPS battery සහ disk space බලන්න.
- [ ] අලුත් machine එකක restore drill එකක් කරන්න.

### English

**Daily**

- [ ] Day Start opening cash is correct.
- [ ] Review pending expense, income and discount approvals.
- [ ] Review pending-cost purchases and the Item Cost Review Queue.
- [ ] Day End completed with a verified backup.
- [ ] Check Error Logs for new unresolved errors.

**Weekly**

- [ ] Confirm the latest **VERIFIED** backup on the Backup page.
- [ ] Confirm Google Drive shows **SYNCED** if enabled.
- [ ] **Run Restore Drill** → **PASS**.
- [ ] Review low-stock items and place purchase orders.
- [ ] Review differences in the Cash Drawer report.

**Monthly / quarterly**

- [ ] Refresh an off-site `.ltbak` copy.
- [ ] Review Users and deactivate accounts that are no longer needed.
- [ ] Check the number of unused recovery codes; regenerate if needed.
- [ ] Rotate the Admin password and `POS_EMERGENCY_KEY` when appropriate.
- [ ] Check the SERVER UPS battery and free disk space.
- [ ] Run a restore drill on a spare machine.

---

## 11. What only an Admin can do / Admin ට පමණක්

### සිංහල

- Shop Profile සහ Invoice Templates වෙනස් කිරීම
- Buy cost බැලීම සහ edit කිරීම; purchase cost corrections
- Discount approvals, expense approvals, other income approvals
- Item Cost Review Queue
- Stock adjustment, damage/loss, void sale
- Profit, Cash Flow, Cash In Hands, Cash Drawer සහ Purchases reports
- Custom Reports
- Users, role permissions සහ password resets
- Backup, restore, restore drill, cleanup, Google Drive settings
- Error Logs cleanup
- Machine role වෙනස් කිරීම

Cashier ට මේවා නොපෙනේ හෝ read-only. එය ආරක්ෂාවට අවශ්‍යයි.

### English

- Edit Shop Profile and Invoice Templates
- View and edit buy cost; correct purchase costs
- Approve discounts, expenses and other income
- Use the Item Cost Review Queue
- Adjust stock, record damage/loss, void a sale
- View Profit, Cash Flow, Cash In Hands, Cash Drawer and Purchases reports
- Build Custom Reports
- Manage users, role permissions and password resets
- Create/restore backups, run restore drills, cleanup, configure Google Drive
- Clean up Error Logs
- Change the machine role

Cashiers either cannot see these areas or see them read-only. This is
intentional.

---

**See also**

- [User manual](USER_MANUAL.md) — cashier tasks
- [Deployment & disaster recovery](DEPLOYMENT_DR.md) — install and restore
- [Google Drive backup setup](gdrive-setup.md)
- [Restore drill details](restore-drill.md)
