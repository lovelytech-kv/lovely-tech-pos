# Lovely Tech POS — User Manual (Cashier)

**Version:** 1.0.0  
**For:** Cashiers and shop floor staff  
**Languages:** සිංහල / English

This manual explains the everyday tasks: signing in, selling, taking
payments, handling returns, creating repair jobs and closing the cash drawer.

> **සිංහල අත්පොත:** මේ අත්පොතේ සෑම පරිච්ඡේදයකම **සිංහල** සහ **English**
> උපදෙස් දෙකම ඇත. ඔබට ලේසි භාෂාව තෝරන්න.
>
> **English:** Every chapter contains both **සිංහල** and **English**
> instructions. Use the language you are most comfortable with.
>
> **Important:** Button names are shown in `backticks` exactly as they appear
> in the app. Do not guess; match the label on screen.

---

## 1. Signing in / පිවිසීම

### සිංහල

1. Desktop එකේ **Lovely Tech POS** icon එක open කරන්න.
2. **Username** සහ **Password** දෙන්න.
3. **Sign in to POS** ඔබන්න.
4. පළමු වතාවට login වන විට, Admin ලබා දුන් තාවකාලික password එක දැම්මාට
   පස්සේ **Set a new password** තිරය එනවා. එහි තාවකාලික password එක සහ
   ඔබේම අලුත් password එක (අවම අකුරු 8) දෙන්න.
5. ඔබේ password එක අමතක වුණොත් **Forgot password?** ඔබලා recovery code
   එකක් භාවිත කරන්න. Recovery code නැත්නම් Admin ට කියන්න — Admin විසින්
   password එක reset කරයි.

> ඔබේ account එක වෙනත් කෙනෙකුට දෙන්න එපා. එක් එක් cashier ට වෙන වෙනම
> account තිබිය යුතුයි. එවිට Sales History එකේ කවුද විකුණේ කියලා හරියට
> පෙනේ.

### English

1. Open **Lovely Tech POS** from the desktop or Start menu.
2. Enter your **Username** and **Password**.
3. Click **Sign in to POS**.
4. On your first login, the app asks you to set a new password. Enter the
   temporary password from your Admin, then choose your own password
   (at least 8 characters).
5. If you forget your password, click **Forgot password?** and use one of
   your recovery codes. If you do not have one, ask an Admin to reset your
   password.

> Never share your account. Each cashier must have a separate login so Sales
> History clearly shows who made each sale.

---

## 2. The screen at a glance / තිරය හඳුනාගැනීම

### සිංහල

- **Sidebar** එකේ ඇති ප්‍රධාන menus:
  `Overview`, `POS`, `Repairs`, `Sales History`, `Items`, `Customers`,
  `Warranty`, `Stock`, `Purchases`, `Cash / Day`, `Reports`.
- **More** කොටසේ: `Returns`, `Expenses`, `Documents`. Admin ට පමණක්
  `Settings`, `Admin`, `Users`, `Backup`, `Error Logs` පෙනේ.
- ඔබේ permissions අනුව සමහර tabs නොපෙනී යා හැක. එය සාමාන්‍යයි.
- ඉහළ වම් කෙළවරේ **Online** හෝ **Offline** පෙනේ. **Offline** නම් server
  එකට සම්බන්ධ වී නැහැ — Admin ට කියන්න.
- ඕනෑම තිරයක ඉහළ දකුණේ **+ New Sale** ඔබලා ඉක්මනින් POS එකට යන්න පුළුවන්.
- **Overview** තිරයේ අද විකුණුම්, pending repairs, low stock, recent sales
  සහ backup status පෙනේ.
- Sidebar එක collapse කරන්න වම් පැත්තේ arrow එක ඔබන්න. Mobile එකේදී
  **More** ඔබලා අනිත් menus බලන්න.

### English

- Main sidebar menus:
  `Overview`, `POS`, `Repairs`, `Sales History`, `Items`, `Customers`,
  `Warranty`, `Stock`, `Purchases`, `Cash / Day`, `Reports`.
- Under **More**: `Returns`, `Expenses`, `Documents`. Admin-only menus are
  `Settings`, `Admin`, `Users`, `Backup` and `Error Logs`.
- Some tabs may be hidden if your role does not have permission. That is
  normal.
- The top bar shows **Online** or **Offline**. If it says **Offline**, the
  laptop cannot reach the POS server — tell an Admin.
- **+ New Sale** in the top-right corner opens the POS from any screen.
- **Overview** shows today's sales, pending repairs, low stock, recent sales
  and backup status.
- Collapse the sidebar with the arrow on its edge. On a small screen, use
  **More** to reach the secondary menus.

---

## 3. Making a sale / විකුණුමක් කිරීම

### සිංහල

**පියවර 1 — POS එක open කරන්න**

`POS` menu එක හෝ **+ New Sale** ඔබන්න. Search box එකට cursor එක එනවා.

**පියවර 2 — Item එක එකතු කරන්න**

- Barcode එක scan කරන්න, නැත්නම් item code / නම / brand / model type කරන්න.
- Type කරන විට **live suggestions** පෙනේ. Arrow keys වලින් තෝරලා
  `Enter` ඔබන්න.
- Results කිහිපයක් තිබේ නම් item grid එකක් පෙනේ. අවශ්‍ය item එක click කරන්න.
- **Today's items** කොටසේ අද විකුණපු items ඉක්මනින් එකතු කරන්න පුළුවන්.

> **IMEI / Serial එකක් ඇති phone එකක්** නම්, model එක cart එකට එකතු වුණාට
> පස්සේ ඒ phone එකේ IMEI එක scan කරන්න. Cart එකේ **IMEI required** පෙනෙන
> තාක් `Complete Sale` වැඩ කරන්නේ නැහැ.

**පියවර 3 — Quantity, price, discount**

Cart line එකේ:

- **Qty** — ගණන (serialized phone එකකට වෙනස් කරන්න බැහැ)
- **Unit price** — විකුණුම් මිල
- **Disc.** — line එකට දෙන discount එක (රුපියල් වලින්)
- **Warranty** — Default, None, Days, Months, Checking Only හෝ Custom

Discount එක ඔබේ **discount limit** එකට වඩා වැඩි නම්, app එක Admin approval
එකක් ඉල්ලයි. එවිට Admin ට කියන්න. Admin approve කළාට පස්සේ ලැබෙන
**approval ID** එක cart එකට යටින් ඇති box එකේ දාලා ආයේ `Complete Sale`
ඔබන්න.

**පියවර 4 — Customer එකතු කරන්න (අවශ්‍ය නම් පමණි)**

Customer එකක් නැතුව sale එකක් කරන්න පුළුවන් — එය **Walk-in Customer** ලෙස
සැටවේ. Customer record එකක් අවශ්‍ය නම්:

1. Cart එකට උඩින් **+ Add Customer** ඔබන්න.
2. නම හෝ phone number එකෙන් search කරන්න.
3. නැත්නම් **New Customer** ඔබලා phone number එකක් හෝ නමක් දෙන්න.
   දෙකම හිස් විය නොහැක.
4. Customer තෝරන්න. Cart එකේ නම පෙනේ.

Credit sale එකකට customer එකක් අනිවාර්යයි. Credit Sale option එක Admin
ට පමණක් පෙනේ.

**පියවර 5 — Payment එක ගන්න**

- **Cash (customer gives)** — customer දුන් මුළු මුදල. උදා: bill එක රු. 1,250
  නම් customer රු. 2,000 දුන්නා නම් 2000 type කරන්න. **CHANGE TO GIVE**
  එකේ රු. 750 පෙනේ.
- **Card** — card එකෙන් ගත් මුදල.
- **Online** — online transfer / QR එකෙන් ගත් මුදල.

`Paid in full` පෙනෙනවා නම් payment එක සම්පූර්ණයි. **Total Due** එකට වඩා
අඩුවෙන් ගත්තොත් `Complete Sale` button එක enable නොවේ.

**පියවර 6 — Sale එක complete කරන්න**

1. **Document** type එක තෝරන්න:
   - `Thermal Receipt` — system එකෙන් receipt print කරයි (සාමාන්‍යයෙන්
     මේක තෝරන්න).
   - `Manual Invoice` — අතින් ලියන invoice එකක reference එක අවශ්‍යයි.
   - `No Print` — receipt print නොකරයි.
2. **Complete Sale** ඔබන්න (හෝ cash box එකේ `Enter` ඔබන්න).
3. Sale එක සාර්ථක නම් invoice number එක සහ **Print Receipt** button එක පෙනේ.
4. Receipt එක ආයේ print කරන්න **Print Receipt** ඔබන්න. පරණ receipt එකක්
   අවශ්‍ය නම් `Documents` හෝ `Sales History` එකෙන් reprint කරන්න.

> **Negative stock warning** පෙනෙන්න පුළුවන්. එයින් අදහස් වෙන්නේ system
> stock එකට වඩා විකුණා ඇති බවයි. Sale එක නවත්වන්න එපා — customer එකට
> බිල් එක අවශ්‍යයි. නමුත් Admin ට කියන්න, stock එක නිවැරදි කරන්න.

### English

**Step 1 — Open the POS**

Click `POS` or **+ New Sale**. The cursor is placed in the search box.

**Step 2 — Add the item**

- Scan a barcode, or type the item code, name, brand or model.
- Live suggestions appear as you type. Use the arrow keys and press `Enter`.
- If several items match, a grid appears. Click the correct item.
- **Today's items** lets you quickly add something sold earlier today.

> For a phone with an **IMEI / serial number**, add the phone model first,
> then scan the IMEI. `Complete Sale` stays disabled while the cart shows
> **IMEI required**.

**Step 3 — Quantity, price and discount**

On each cart line:

- **Qty** — quantity (fixed at 1 for a serialized phone)
- **Unit price** — selling price
- **Disc.** — line discount in rupees
- **Warranty** — Default, None, Days, Months, Checking Only or Custom

If the discount is above your **discount limit**, the app asks for Admin
approval. Ask an Admin to approve it. After approval, paste the **approval
ID** into the box below the cart and click `Complete Sale` again.

**Step 4 — Add a customer (optional)**

A sale can be completed without a customer; it is recorded as a
**Walk-in Customer**. To attach a customer:

1. Click **+ Add Customer** above the cart.
2. Search by name or phone number.
3. Or click **New Customer** and enter a phone number or a name. At least one
   is required.
4. Select the customer. The name appears above the cart.

A credit sale requires a customer. The **Credit Sale** checkbox is visible to
Admins only.

**Step 5 — Take payment**

- **Cash (customer gives)** — the amount handed over. For a Rs. 1,250 bill
  paid with Rs. 2,000, type `2000`. **CHANGE TO GIVE** shows Rs. 750.
- **Card** — amount charged to a card.
- **Online** — amount received by online transfer or QR.

When `Paid in full` appears, the payment is complete. If the amount is short,
`Complete Sale` remains disabled.

**Step 6 — Complete the sale**

1. Choose the **Document** type:
   - `Thermal Receipt` — print a receipt from the system (usual choice).
   - `Manual Invoice` — enter the handwritten invoice reference.
   - `No Print` — do not print a receipt.
2. Click **Complete Sale** (or press `Enter` in the cash field).
3. On success, the invoice number and a **Print Receipt** button appear.
4. Click **Print Receipt** to print again. Use `Documents` or
   `Sales History` to reprint an older receipt.

> A **negative stock warning** means the system stock is lower than the
> quantity sold. Do not cancel the customer's sale just for this warning;
> complete the bill and tell an Admin so the stock can be corrected.

---

## 4. Customers / ගනුදෙනුකරුවන්

### සිංහල

- `Customers` menu එකේ නම හෝ phone number එකෙන් search කරන්න.
- Customer එකක් open කරලා නම, contact number, notes වෙනස් කරන්න පුළුවන්.
- **History** ඔබලා එම customer ගේ sales, repairs, warranty claims සහ
  settlements බලන්න.
- නව customer එකක් හදන්න නමක් හෝ phone number එකක් අවශ්‍යයි. දෙකම හිස්
  කරන්න බැහැ.
- එකම phone number එකක් තවත් customer කෙනෙකුට තිබේ නම් warning එකක් පෙනේ.
  එය block කරන්නේ නැහැ, නමුත් වැරදි customer එකක් තෝරන්න එපා.

### English

- In `Customers`, search by name or phone number.
- Open a customer to edit the name, contact number or notes.
- Click **History** to see that customer's sales, repairs, warranty claims
  and settlements.
- A new customer needs at least a name or a phone number; both cannot be
  empty.
- If the same phone number already belongs to another customer, a warning is
  shown. It does not block the save, but make sure you are not creating a
  duplicate by mistake.

---

## 5. Returns and exchanges / ආපසු භාරදීම සහ මාරු කිරීම

### සිංහල

**Return එකක් කරන්න**

1. `Returns` menu එකට යන්න.
2. පරණ bill එකේ **invoice number** එක හෝ **sale ID** එක දාලා **Find Sale**
   ඔබන්න.
3. Return කරන item එකේ **Return qty** එක දෙන්න.
4. **Condition** එක තෝරන්න:
   - `Good` — item එක නැවත විකුණන්න පුළුවන්. Stock එකට එකතු වේ.
   - `Damaged` — item එක නරක් වී ඇත. Stock එකට එකතු නොවේ; damage/loss
     ලෙස සැටවේ.
5. **Return charge** එකක් අය කරන්නේ නම් එය දෙන්න (නැත්නම් 0).
6. **Required return reason** එක අනිවාර්යයි.
7. **Complete Return** ඔබන්න.

**Refund එකක් දෙන්න**

1. Return එක complete වුණාට පස්සේ **Refund payment** කොටසේ return එක
   load වේ. නැත්නම් Return ID එක දාලා **Load Return** ඔබන්න.
2. Refund method (Cash / Card / Online), amount සහ reference (අවශ්‍ය නම්)
   දෙන්න.
3. **Record Refund Payment** ඔබන්න.
4. කොටසක් පමණක් refund කරන්න පුළුවන්; ඉතුරු මුදල **Remaining** එකේ පෙනේ.
   එකම refund එක දෙපාරක් record වෙන්නේ නැහැ.

**Exchange එකක් කරන්න**

1. මුලින්ම අලුත් item එක `POS` එකෙන් විකුණා sale එක complete කරන්න.
2. `Returns` page එකේ **Link replacement sale** කොටසට යන්න.
3. Return ID එක සහ අලුත් sale ID එක දෙන්න.
4. **Complete Exchange** ඔබන්න. වෙනස (difference) system එකෙන් ගණනය කරයි.

> Return එකක් කරන්නේ invoice එකේ ඇති භාණ්ඩයකට පමණි. Sold quantity එකට
> වඩා වැඩි ගණනක් return කරන්න බැහැ.

### English

**Create a return**

1. Open `Returns`.
2. Enter the original **invoice number** or **sale ID** and click
   **Find Sale**.
3. Enter the **Return qty** for each item being returned.
4. Choose the **Condition**:
   - `Good` — resellable; the item goes back into stock.
   - `Damaged` — not resellable; it is recorded as damage/loss and does not
     go back into sellable stock.
5. Enter a **Return charge** if the shop charges one (otherwise 0).
6. A **return reason** is required.
7. Click **Complete Return**.

**Pay a refund**

1. After the return is complete, it loads in the **Refund payment** panel.
   If not, enter the Return ID and click **Load Return**.
2. Choose the refund method (Cash / Card / Online), amount and optional
   reference.
3. Click **Record Refund Payment**.
4. Partial refunds are allowed. The unpaid amount stays in **Remaining**.
   The system prevents the same refund from being recorded twice.

**Complete an exchange**

1. First create and complete the replacement sale in `POS`.
2. On `Returns`, open **Link replacement sale**.
3. Enter the completed return ID and the new sale ID.
4. Click **Complete Exchange**. The backend records the difference.

> You can only return items that were on the original invoice, and the
> return quantity cannot exceed the sold quantity.

---

## 6. Repair jobs / අලුත්වැඩියා රැකියා

### සිංහල

**අලුත් repair job එකක් හදන්න**

1. `Repairs` menu එකට යන්න.
2. **New Repair Job** form එක පුරවන්න:
   - **Device Brand** සහ **Model** (එකක් හෝ දෙකම)
   - **IMEI / Serial** (අවශ්‍ය නම්)
   - **Customer Name** සහ **Contact No.** (අවශ්‍ය නම්)
   - **Given Accessories** — charger, SIM tray ආදිය
   - **Estimate (Rs)** — ඇස්තමේන්තුගත මුදල
   - **Warranty Period** — උදා: `30 DAYS`
   - **Reported Fault** — අනිවාර්යයි
   - **Advance Payment** සහ **Advance Method** (Cash / Card / Online)
   - **Special Note**
3. **Create Repair Job** ඔබන්න.
4. Job number එක (උදා: `REP-000123`) පෙනේ. **Print Job Sheet** ඔබලා
   customer එකට job sheet එක දෙන්න. එහි customer signature එකට ඉඩ ඇත.

**Repair එකේ තත්ත්වය වෙනස් කරන්න**

Repair එක open කරලා status flow එක අනුව ඔබන්න:

`Received` → `Checking` → `Repairing` (හෝ `Waiting for Part`) →
`Ready` → `Delivered`

- **Move to …** buttons වලින් ඊළඟ status එකට යන්න.
- **Mark Ready** ඔබලා list එකෙන්ම ready කරන්නත් පුළුවන්.
- **Deliver / Hand Over** ඔබන්නේ customer එකට device එක දෙන විටයි.
- **Cancel Repair** ඔබන්නේ නම් reason එකක් අවශ්‍යයි.

**Parts, final amount සහ payments**

- **Parts used** කොටසේ part එක search කරලා **Use Part** ඔබන්න. එය FIFO
  stock එකෙන් අඩු වේ.
- Part එකක් ආපසු ගන්නේ නම් **Return Good** (stock එකට ආපසු) හෝ
  **Mark Damaged** (damage review එකට) ඔබන්න.
- **Final amount** කොටසේ අවසන් මුදල සහ labour amount දාලා
  **Finalize Amount** ඔබන්න.
- **Payments** කොටසේ method, amount, reference දාලා **Add Payment** ඔබන්න.
  අවශ්‍ය නම් **Reprint Proof** ඔබන්න.
- **Check Warranty** ඔබලා repair warranty එකේ තත්ත්වය බලන්න.

> Repair payment එකක් වැරදී record වුණා නම් ඔබට එය මකන්න බැහැ.
> Admin ට කියන්න — Admin **Reverse / Refund** ඔබලා නිවැරදි කරයි.

### English

**Create a repair job**

1. Open `Repairs`.
2. Complete the **New Repair Job** form:
   - **Device Brand** and **Model** (at least one)
   - **IMEI / Serial** (optional)
   - **Customer Name** and **Contact No.** (optional)
   - **Given Accessories** — charger, SIM tray and similar
   - **Estimate (Rs)** — estimated price
   - **Warranty Period** — for example `30 DAYS`
   - **Reported Fault** — required
   - **Advance Payment** and **Advance Method** (Cash / Card / Online)
   - **Special Note**
3. Click **Create Repair Job**.
4. The job number appears (for example `REP-000123`). Click **Print Job
   Sheet** and give it to the customer. It includes a customer signature
   area.

**Move the repair through its statuses**

Open the repair and use the status buttons:

`Received` → `Checking` → `Repairing` (or `Waiting for Part`) →
`Ready` → `Delivered`

- **Move to …** buttons advance the status.
- **Mark Ready** is also available directly on the repair card.
- **Deliver / Hand Over** is used when the customer collects the device.
- **Cancel Repair** requires a reason.

**Parts, final amount and payments**

- In **Parts used**, search for a part and click **Use Part**. This consumes
  FIFO stock.
- If a part is removed, choose **Return Good** (returns to stock) or
  **Mark Damaged** (goes to damage review).
- In **Final amount**, enter the final amount and labour amount, then click
  **Finalize Amount**.
- In **Payments**, choose the method, enter the amount and optional reference,
  then click **Add Payment**. Use **Reprint Proof** when needed.
- Click **Check Warranty** to see the repair warranty status.

> A wrong repair payment cannot be deleted by a cashier. Tell an Admin; an
> Admin can use **Reverse / Refund** to correct it.

---

## 7. Cash drawer basics / මුදල් ලාච්චුව

### සිංහල

- `Cash / Day` menu එකේ දවසේ තත්ත්වය, expected cash සහ backup status පෙනේ.
- **Day Start** එකේ opening cash එක සහ denomination ගණන දෙන්න. දෙකම
  සමාන විය යුතුයි.
- වැඩ කරන අතරතුර **Other Cash In** හෝ **Day-End Reload** එකතු කරන්න
  පුළුවන්.
- **Physical Cash Count** කොටසේ ඇත්ත නෝට්ටු ගණන දෙන්න. **Mandatory Day
  End Reason** එක අනිවාර්යයි.
- **Complete Day End** ඔබන විට system එක ස්වයංක්‍රීයව verified backup එකක්
  හදලා, එය සාර්ථක වුණාට පස්සේ දවස close කරයි. Backup එක ඉවර වන තුරු
  app එක close කරන්න එපා.
- ඔබේ shift එක අවසන් කරන්න **Cashier Shift End** ඔබන්න. Day End එක
  සාමාන්‍යයෙන් Admin කරයි.

> හිඟයක් හෝ අධික මුදලක් තිබේ නම් reason එකේ හරියට ලියන්න. එය audit
> එකේ සටහන් වේ.

### English

- `Cash / Day` shows the business date, expected cash and backup status.
- **Day Start** requires opening cash and a denomination count. The two must
  match exactly.
- During the day, **Other Cash In** and **Day-End Reload** can be recorded.
- In **Physical Cash Count**, enter the actual notes. A **mandatory Day End
  Reason** is required.
- **Complete Day End** first creates a verified backup and closes the day only
  after the backup succeeds. Do not close the app while it is working.
- **Cashier Shift End** ends your shift. Day End is normally completed by an
  Admin.

> If the drawer is short or over, explain it clearly in the reason. The
> explanation is stored in the audit trail.

---

## 8. Sales history, documents and reprints / විකුණුම් ඉතිහාසය

### සිංහල

- `Sales History` තිරයේ දින පරාසය, payment method, status, cashier (Admin)
  සහ customer අනුව filter කරන්න.
- Sale එකක් open කරලා line items, payments සහ customer බලන්න.
- **Return** ඔබලා එම bill එකෙන් return එකක් පටන් ගන්න පුළුවන්.
- **Reprint** ඔබලා receipt එක ආයේ print කරන්න පුළුවන්.
- `Documents` තිරයේ sales, repairs, repair payments සහ settlements
  documents එකට බලන්න පුළුවන්. Document type, status, date හෝ search
  එකෙන් filter කරන්න.
- **Void Sale** Admin ට පමණක් පවතී. එය අදම වැරදී record වූ sale එකකට පමණි.
  Return එකක් හෝ settlement එකක් තිබේ නම් void නොකර Return එක භාවිත කරන්න.

### English

- `Sales History` can be filtered by date range, payment method, status,
  cashier (Admin) and customer.
- Open a sale to view its lines, payments and customer.
- Click **Return** to start a return from that invoice.
- Click **Reprint** to print the receipt again.
- `Documents` lists sale, repair, repair-payment and settlement documents.
  Filter by document type, status, date or search text.
- **Void Sale** is Admin-only. It is only for a sale recorded wrongly on the
  same day. If a return or settlement already exists, use Returns instead of
  voiding.

---

## 9. Keyboard shortcuts and common messages / යතුරු සහ පණිවිඩ

### සිංහල

| යතුර | ක්‍රියාව |
|---|---|
| `F2` | POS search box එකට යන්න |
| `F4` | Cash amount box එකට යන්න |
| `Enter` | Item එක එකතු කරන්න / sale එක complete කරන්න |
| `Esc` | Search box එක clear කරන්න; cart එකේ තිබේ නම් clear කරන්නද කියා අහයි |
| Arrow keys | Suggestions අතර යන්න |

| පණිවිඩය | තේරුම | කරන්න |
|---|---|---|
| `IMEI required — scan now` | Phone එකේ IMEI එක අවශ්‍යයි | IMEI එක scan කරන්න |
| `Payment short. Remaining: Rs. …` | මුදල මදි | ඉතුරු මුදල ගන්න හෝ amount එක නිවැරදි කරන්න |
| `Credit sale requires a customer` | Credit sale එකට customer අවශ්‍යයි | Customer එකතු කරන්න |
| `Discount approval requested` | Discount limit එකට වඩා වැඩි | Admin approve කරන තුරු ඉන්න, පසුව approval ID එක දෙන්න |
| `Print popup was blocked` | Browser popup block | Popups allow කරලා ආයේ print කරන්න |
| `Cannot reach the POS server` | LAN/server ප්‍රශ්නයක් | Server laptop on ද, WiFi එකද බලන්න; Admin ට කියන්න |
| `Offline` | Server සම්බන්ධ නැහැ | Admin ට කියන්න; offline mode එකකින් sale කරන්න එපා |

### English

| Key | Action |
|---|---|
| `F2` | Focus the POS search box |
| `F4` | Focus the cash amount box |
| `Enter` | Add the selected item / complete the sale |
| `Esc` | Clear the search box; if the cart has items, asks before clearing |
| Arrow keys | Move through suggestions |

| Message | Meaning | What to do |
|---|---|---|
| `IMEI required — scan now` | The phone needs its IMEI | Scan the IMEI |
| `Payment short. Remaining: Rs. …` | Not enough payment | Collect the balance or correct the amount |
| `Credit sale requires a customer` | Credit sale needs a customer | Add a customer |
| `Discount approval requested` | Discount is above your limit | Wait for Admin approval, then enter the approval ID |
| `Print popup was blocked` | The print window was blocked | Allow popups and print again |
| `Cannot reach the POS server` | LAN or server problem | Check the server laptop and Wi-Fi; tell an Admin |
| `Offline` | Not connected to the server | Tell an Admin; do not record sales offline |

---

## 10. Daily checklist / දිනපතා ලැයිස්තුව

### සිංහල

- [ ] ඔබේම username එකෙන් login වුණා.
- [ ] Screen එකේ **Online** පෙනෙනවා.
- [ ] Day Start එකේ opening cash එක නිවැරදියි.
- [ ] Barcode / IMEI scanner එක වැඩ කරනවා.
- [ ] Receipt printer එකේ paper තියෙනවා.
- [ ] අද විකුණුම් නිවැරදිව record වෙනවා.
- [ ] Shift අවසානයේ cash count එක කරලා Shift End ඔබනවා.
- [ ] ගැටලු ඇත්නම් Admin ට හෝ IT support එකට කියනවා.

### English

- [ ] Signed in with your own username.
- [ ] The screen shows **Online**.
- [ ] Opening cash for Day Start is correct.
- [ ] Barcode / IMEI scanner works.
- [ ] The receipt printer has paper.
- [ ] Today's sales are recorded correctly.
- [ ] At the end of the shift, count the cash and use **Cashier Shift End**.
- [ ] Report any problem to an Admin or IT support.

---

**See also**

- [Admin manual](ADMIN_MANUAL.md) — owner and supervisor tasks
- [Deployment & disaster recovery](DEPLOYMENT_DR.md) — installation and restore
- [Google Drive backup setup](gdrive-setup.md)
