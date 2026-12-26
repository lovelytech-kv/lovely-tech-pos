import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, apiBlob, serverLogout } from '../../api/client';
import { formatCurrency, formatQty, money, moneyAdd, moneySub, moneyTimesQty, moneyPositive } from '../../services/money';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { RepairWorkspace } from '../repairs/RepairWorkspace';
import { formatPhoneDisplay } from '../../utils/phone';
import { Purchases } from '../purchases/Purchases';
import { DayEnd } from '../finance/DayEnd';
import { ReturnsWorkspace } from '../returns/ReturnsWorkspace';
import { WarrantyWorkspace } from '../warranty/WarrantyWorkspace';
import { StockMovements } from '../stock/StockMovements';
import { CustomReports } from '../reports/CustomReports';
import { ProfitSeparationPanel } from '../reports/ProfitSeparationPanel';
import { AuditLogPanel } from '../reports/AuditLogPanel';
import { SettingsPanel } from '../settings/SettingsPanel';
import { fetchPosPreferences, readCachedPosPreferences, subscribePosPreferences, type PaymentMethodPref, type PosPreferences } from '../settings/posPreferences';
import { HomeDashboard } from '../home/HomeDashboard';
import { SalesHistory } from '../sales/SalesHistory';
import { UserManagement } from '../users/UserManagement';
import { moneyInputProps } from '../../utils/numberInput';
import { formatDateLocal, formatDateTimeLocal, todayLocal } from '../../utils/date';
import { nowServer } from '../../lib/time';
import { notifyCashChanged } from '../../lib/cashEvents';
import { filterForExtension, saveBlob } from '../../lib/saveFile';
import { escapeHtml } from '../../utils/escapeHtml';
import { toast } from '../../ui/toast';
import { toast as globalToast } from '../../ui/toast';
import { printHtml } from '../../lib/printHtml';
import { useModal, useOptionalModal } from '../../ui/modals';
import { Modal } from '../../ui/Modal';
import { useShopProfile } from '../settings/ShopContext';
import { buildReceiptHTML, DEFAULT_TEMPLATES, loadDefaultTemplate, readCachedTemplate, type ReceiptTemplate } from '../receipt/receiptTemplate';
import { BackupTab } from './BackupTab';
import { isBackupSettingsDirty, setBackupSettingsDirty } from '../backup/dirtyGuard';
import { CustomerPickerModal, type PickerCustomer } from './CustomerPickerModal';
import { UnitPickerModal, type AvailableUnit } from '../../components/UnitPickerModal';
import { HeldBillsPanel, type HeldBillOut, type HeldBillSummary } from '../../components/HeldBillsPanel';
import { NavIcon } from '../../components/NavIcon';
import { Icon } from '../../components/Icon';
import { ItemsWorkspace } from '../items/ItemsWorkspace';
import { ErrorLogPanel } from '../admin/ErrorLogPanel';
import { ReloadSimWorkspace } from '../reload_sim/ReloadSimWorkspace';
import { reloadSimAccess } from '../reload_sim/reloadSimShared';
import { useMyPermissions } from '../../hooks/useMyPermissions';

type User = { display_name:string; role:string; branch_id:string; username?:string; discount_limit_percent?:string|number|null };
type WarrantyDefault = { warranty_type:string; duration_value?:number|null; custom_rule?:string|null };
type Item = { item_id:string; item_code:string; description:string; sale_price:string|number|null; stock:string|number; brand?:string; model?:string; warranty_default?:WarrantyDefault|null; is_serialized?:boolean; tracking_method?:string|null };
type CartLine = Item & { line_id:string; serial_number?:string; quantity:string; price:string; discount:string; serialized_unit_id?:string; warranty_override?:WarrantyDefault|null; unit_is_fifo_next?:boolean; unit_override?:boolean; unit_override_reason?:string };
type TrackingMethod = 'QUANTITY_FIFO' | 'IMEI' | 'INDIVIDUAL_UNIT';

function trackingMethodOf(item?: { tracking_method?: string | null; is_serialized?: boolean } | null): TrackingMethod {
  const method = String(item?.tracking_method || '').trim().toUpperCase();
  if (method === 'QUANTITY_FIFO' || method === 'INDIVIDUAL_UNIT' || method === 'IMEI') return method;
  return item?.is_serialized ? 'IMEI' : 'QUANTITY_FIFO';
}

function isUnitTrackedItem(item?: { tracking_method?: string | null; is_serialized?: boolean } | null): boolean {
  return trackingMethodOf(item) !== 'QUANTITY_FIFO';
}
type DocType = 'SYSTEM_PRINTED' | 'MANUAL' | 'NO_PRINT';
const today = todayLocal;

const RECENT_KEY = 'ltpos_recent_items';
const DEFAULT_DOC_KEY = 'ltpos_default_doc_type';

function loadRecent(): Item[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is Item => !!x && typeof x.item_id === 'string' && typeof x.item_code === 'string').slice(0, 10);
  } catch {
    return [];
  }
}

function saveRecent(items: Item[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(items.slice(0, 10)));
  } catch {
    // ignore storage errors
  }
}

function getDefaultDocType(): DocType {
  try {
    const v = localStorage.getItem(DEFAULT_DOC_KEY);
    if (v === 'SYSTEM_PRINTED' || v === 'MANUAL' || v === 'NO_PRINT') return v;
  } catch {
    // ignore storage errors
  }
  return 'SYSTEM_PRINTED';
}
function buildGenericReprintHTML(r: any): string {
  const title = String(r.document_type || 'Document');
  const no = String(r.document_no || '—');
  const dateStr = r.document_datetime ? new Date(r.document_datetime).toLocaleString() : '—';
  const status = String(r.status || '—');
  return `<!DOCTYPE html><html><head><title>Reprint ${escapeHtml(no)}</title>
    <link rel="icon" href="data:," />
    <style>
      body{font-family:'Consolas','Menlo',monospace;padding:20px;font-size:13px;color:#000;}
      h1{font-size:16px;text-align:center;margin:0 0 12px;}
      .label{font-size:10px;color:#666;text-transform:uppercase;letter-spacing:0.05em;margin-top:8px;}
      .value{font-size:14px;font-weight:700;}
      .divider{border-top:1px dashed #000;margin:12px 0;}
      .foot{text-align:center;font-size:10px;color:#888;margin-top:16px;line-height:1.4;}
    </style></head><body>
    <h1>Reprint — ${escapeHtml(title)}</h1>
    <div class="divider"></div>
    <div class="label">Document No</div>
    <div class="value">${escapeHtml(no)}</div>
    <div class="label">Type</div>
    <div class="value">${escapeHtml(title)}</div>
    <div class="label">Date</div>
    <div class="value">${escapeHtml(dateStr)}</div>
    <div class="label">Status</div>
    <div class="value">${escapeHtml(status)}</div>
    <div class="divider"></div>
    <div class="foot">This is a reprint record.<br/>For full document copy, please contact admin.</div>
    </body></html>`;
}

export function POSHome({user,onLogout}:{user:User,onLogout:()=>void}) {
  const [tab,setTab]=useState('Dashboard'); const [error,setError]=useState('');
  const [purchasesNavStatus,setPurchasesNavStatus]=useState<'ALL'|'PENDING'>('ALL');
  const [repairRefreshKey,setRepairRefreshKey]=useState(0);
  const [lastCreatedRepairId,setLastCreatedRepairId]=useState('');
  const isAdmin=user.role.toUpperCase()==='ADMIN';
  const serverPermissions = useMyPermissions();
  const reloadSim = reloadSimAccess(user.role, serverPermissions);
  const canViewReloadSim = reloadSim.canView;
  const canEditReloadSim = reloadSim.canEdit;
  const canManageReloadBrands = reloadSim.canManageBrands;
  const modal=useModal();
  function applyNavigate(key:string,options?:{purchasesStatus?:'PENDING'}){
    setPurchasesNavStatus(key==='Purchases'&&options?.purchasesStatus==='PENDING'?'PENDING':'ALL');
    if (key !== 'Repairs') {
      setLastCreatedRepairId('');
    }
    setTab(key);
    setError('');
  }
  function navigate(key:string,options?:{purchasesStatus?:'PENDING'}){
    if(key!==tab&&isBackupSettingsDirty()){
      void modal.confirm({
        title:'Unsaved backup settings',
        message:'You have unsaved backup settings. Leave this page and discard them?',
        confirmText:'Discard changes',
        cancelText:'Keep editing',
      }).then(ok=>{
        if(!ok)return;
        setBackupSettingsDirty(false);
        applyNavigate(key,options);
      });
      return;
    }
    applyNavigate(key,options);
  }
  function doLogout(){
    if(isBackupSettingsDirty()){
      void modal.confirm({
        title:'Unsaved backup settings',
        message:'You have unsaved backup settings. Log out and discard them?',
        confirmText:'Log out',
        cancelText:'Keep editing',
      }).then(ok=>{
        if(!ok)return;
        setBackupSettingsDirty(false);
        serverLogout().finally(onLogout);
      });
      return;
    }
    serverLogout().finally(onLogout);
  }
  return <DashboardLayout user={user} activeKey={tab} onNavigate={navigate} onLogout={doLogout} serverPermissions={serverPermissions ?? []} headerActions={tab!=='Sales'&&<button type="button" className="app-header-action" onClick={()=>navigate('Sales')}>+ New Sale</button>}>
    {error&&<div className="error-banner" role="alert"><span>{error}</span><button className="error-dismiss" aria-label="Dismiss error" onClick={()=>setError('')}><Icon name="close-x" size={16} /></button></div>}
    {tab==='Dashboard'&&<HomeDashboard user={user} onNavigate={navigate}/>} {tab==='Customers'&&<CustomersTab onError={setError}/>} {tab==='Items'&&<ItemsWorkspace isAdmin={isAdmin} onError={setError}/>} {tab==='Sales'&&<SalesTab isAdmin={isAdmin} onError={setError} onNavigate={setTab} discountLimitPercent={user.discount_limit_percent}/>} {tab==='SalesHistory'&&<SalesHistory isAdmin={isAdmin} onError={setError} onNavigate={setTab} user={user}/>} {tab==='Returns'&&<ReturnsWorkspace isAdmin={isAdmin} onError={setError}/>} {tab==='Repairs'&&<RepairWorkspace isAdmin={isAdmin} onError={setError} refreshKey={repairRefreshKey} selectedRepairId={lastCreatedRepairId} onAutoOpenHandled={()=>setLastCreatedRepairId('')} onRepairCreated={(created)=>{setLastCreatedRepairId(created?.repair_id||'');setRepairRefreshKey(k=>k+1);}}/>} {tab==='Warranty'&&<WarrantyWorkspace isAdmin={isAdmin} onError={setError}/>} {tab==='Stock'&&<StockMovements isAdmin={isAdmin} onError={setError}/>} {tab==='Purchases'&&<Purchases isAdmin={isAdmin} onError={setError} initialStatusFilter={purchasesNavStatus}/>} {tab==='Expenses'&&<ExpensesTab isAdmin={isAdmin} onError={setError}/>} {tab==='Cash/Day'&&<DayEnd isAdmin={isAdmin} onError={setError}/>} {tab==='ReloadSim'&&canViewReloadSim&&<ReloadSimWorkspace isAdmin={isAdmin} canAdd={canViewReloadSim} canEdit={canEditReloadSim} canManageBrands={canManageReloadBrands} onError={setError}/>} {tab==='Reports'&&<ReportsTab isAdmin={isAdmin} onError={setError}/>} {tab==='Documents'&&<DocumentsTab onError={setError}/>} {tab==='Settings'&&<SettingsPanel isAdmin={isAdmin} permissions={serverPermissions ?? []}/>} {tab==='Users'&&isAdmin&&<UserManagement isAdmin={isAdmin} onError={setError}/>} {tab==='Backup'&&isAdmin&&<BackupTab isAdmin={isAdmin} onError={setError} onNavigate={navigate}/>} {tab==='ErrorLogs'&&isAdmin&&<ErrorLogPanel onError={setError}/>}
  </DashboardLayout>;
}

type CustomerEventKind = 'SALE' | 'RETURN' | 'REPAIR' | 'WARRANTY' | 'SETTLEMENT';
type CustomerEvent = {
  key: string;
  kind: CustomerEventKind;
  date: string | null;
  title: string;
  subtitle: string;
  amount: string | number | null;
  raw: any;
};

const CUSTOMER_EVENT_META: Record<CustomerEventKind, { label: string; icon: 'receipt' | 'return-undo' | 'wrench' | 'shield-check' | 'wallet' }> = {
  SALE: { label: 'Sale', icon: 'receipt' },
  RETURN: { label: 'Return', icon: 'return-undo' },
  REPAIR: { label: 'Repair', icon: 'wrench' },
  WARRANTY: { label: 'Warranty', icon: 'shield-check' },
  SETTLEMENT: { label: 'Settlement', icon: 'wallet' },
};

function customerTimestamp(value: string | null | undefined): number {
  const ms = Date.parse(String(value || ''));
  return Number.isFinite(ms) ? ms : 0;
}

function buildCustomerTimeline(history: any): CustomerEvent[] {
  const events: CustomerEvent[] = [];
  for (const x of history?.sales || []) {
    events.push({
      key: `sale-${x.sale_id}`,
      kind: 'SALE',
      date: x.date,
      title: x.invoice_no,
      subtitle: 'Completed sale',
      amount: x.total,
      raw: x,
    });
  }
  for (const x of history?.returns || []) {
    events.push({
      key: `return-${x.return_id}`,
      kind: 'RETURN',
      date: x.date,
      title: x.return_no,
      subtitle: `Refund on ${x.invoice_no}`,
      amount: x.refund_total,
      raw: x,
    });
  }
  for (const x of history?.repairs || []) {
    events.push({
      key: `repair-${x.repair_id}`,
      kind: 'REPAIR',
      date: x.date || x.date_in,
      title: x.repair_no,
      subtitle: [
        `Repair · ${String(x.status || '').replaceAll('_', ' ')}`,
        x.repair_invoice_ref ? `Inv ${x.repair_invoice_ref}` : '',
        [x.device_brand, x.model].filter(Boolean).join(' '),
        x.match_type === 'SUGGESTED' ? 'Phone match' : '',
      ].filter(Boolean).join(' · '),
      amount: x.final_amount ?? x.total,
      raw: x,
    });
  }
  for (const x of history?.product_warranties || []) {
    events.push({
      key: `pw-${x.warranty_id}`,
      kind: 'WARRANTY',
      date: x.start_date,
      title: x.warranty_no,
      subtitle: [`Product Warranty`, x.description || x.item_code || '', x.status || ''].filter(Boolean).join(' · '),
      amount: null,
      raw: x,
    });
  }
  for (const x of history?.repair_warranties || []) {
    events.push({
      key: `rw-${x.repair_warranty_id}`,
      kind: 'WARRANTY',
      date: x.start_date,
      title: x.repair_no,
      subtitle: [`Repair Warranty`, x.warranty_period || '', x.status || ''].filter(Boolean).join(' · '),
      amount: null,
      raw: x,
    });
  }
  for (const x of history?.warranty_claims || []) {
    events.push({
      key: `warranty-${x.claim_id}`,
      kind: 'WARRANTY',
      date: x.date,
      title: x.claim_no,
      subtitle: [x.invoice_no ? `Invoice ${x.invoice_no}` : '', x.decision || x.outcome || 'Warranty claim'].filter(Boolean).join(' · '),
      amount: null,
      raw: x,
    });
  }
  for (const x of history?.settlements || []) {
    events.push({
      key: `settlement-${x.settlement_id}`,
      kind: 'SETTLEMENT',
      date: x.date,
      title: `Settlement · ${x.method}`,
      subtitle: Number(x.remaining) > 0 ? `Remaining Rs. ${money(x.remaining)}` : 'Credit settled in full',
      amount: x.amount,
      raw: x,
    });
  }
  return events.sort((a, b) => customerTimestamp(b.date) - customerTimestamp(a.date));
}

function customerEventDetailRows(event: CustomerEvent): Array<[string, string]> {
  const raw = event.raw || {};
  const rows: Array<[string, string]> = [['Date', event.date ? new Date(event.date).toLocaleString() : '—']];
  if (event.amount !== null) rows.push(['Amount', `Rs. ${money(event.amount)}`]);
  if (event.kind === 'SALE') {
    rows.push(['Invoice', raw.invoice_no || '—'], ['Sale ID', raw.sale_id || '—']);
  } else if (event.kind === 'RETURN') {
    rows.push(['Return', raw.return_no || '—'], ['Original invoice', raw.invoice_no || '—'], ['Status', raw.status || '—'], ['Return charge', `Rs. ${money(raw.return_charge)}`]);
  } else if (event.kind === 'REPAIR') {
    rows.push(['Repair', raw.repair_no || '—'], ['Status', raw.status || '—'], ['Repair ID', raw.repair_id || '—']);
  } else if (event.kind === 'WARRANTY') {
    rows.push(['Claim', raw.claim_no || '—'], ['Invoice', raw.invoice_no || '—'], ['Warranty', raw.warranty_no || '—'], ['Decision', raw.decision || '—'], ['Outcome', raw.outcome || '—']);
  } else {
    rows.push(['Method', raw.method || '—'], ['Remaining outstanding', `Rs. ${money(raw.remaining)}`], ['Settlement ID', raw.settlement_id || '—']);
  }
  return rows;
}

export function CustomersTab({onError}:{onError:(x:string)=>void}){
  const [q,setQ]=useState(''),[rows,setRows]=useState<any[]>([]),[selected,setSelected]=useState<any|null>(null),[newOpen,setNewOpen]=useState(false),[profile,setProfile]=useState<any|null>(null),[profileLoading,setProfileLoading]=useState(false),[profileTab,setProfileTab]=useState<'overview'|'sales'|'items'|'repairs'|'warranties'|'timeline'>('overview'),[itemFilter,setItemFilter]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[loaded,setLoaded]=useState(false),[lastQuery,setLastQuery]=useState(''),[selectedEvent,setSelectedEvent]=useState<CustomerEvent|null>(null);
  const [form,setForm]=useState({name:'',contact_no:'',notes:'',version:0});
  const searchAbortRef = useRef<AbortController | null>(null);
  const itemFilterAbortRef = useRef<AbortController | null>(null);
  async function search(termOverride?:string){
    const term=(termOverride!==undefined?termOverride:q).trim();
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    try{
      setLoading(true);
      const result=await api<any[]>(`/customers?q=${encodeURIComponent(term)}&limit=50`, { signal: controller.signal });
      if(controller.signal.aborted) return;
      setRows(Array.isArray(result)?result:[]);
      setLastQuery(term);
      setLoaded(true);
    }catch(e){
      if(controller.signal.aborted) return;
      onError((e as Error).message);
    }
    finally{
      if(!controller.signal.aborted) setLoading(false);
    }
  }
  // Live 300ms debounced search (no Enter / Search button needed)
  useEffect(()=>{
    const timer = window.setTimeout(()=>{ void search(q); }, q.trim() ? 300 : 0);
    return ()=>{ window.clearTimeout(timer); searchAbortRef.current?.abort(); };
  },[q]);
  async function loadProfile(customerId: string, itemQ = ''){
    itemFilterAbortRef.current?.abort();
    const controller = new AbortController();
    itemFilterAbortRef.current = controller;
    try{
      setProfileLoading(true);
      const data = await api<any>(
        itemQ.trim()
          ? `/customers/${encodeURIComponent(customerId)}/profile?item_q=${encodeURIComponent(itemQ.trim())}`
          : `/customers/${encodeURIComponent(customerId)}/profile`,
        { signal: controller.signal },
      );
      if(!controller.signal.aborted) setProfile(data);
    }catch(e){
      if(!controller.signal.aborted) onError((e as Error).message);
    }finally{
      if(!controller.signal.aborted) setProfileLoading(false);
    }
  }
  useEffect(()=>{
    if(!selected || profileTab!=='items') return;
    const timer = window.setTimeout(()=>{ void loadProfile(selected.customer_id, itemFilter); }, 300);
    return ()=>{ window.clearTimeout(timer); itemFilterAbortRef.current?.abort(); };
  },[itemFilter]);
  useEffect(()=>{
    if(!selected && !newOpen && !selectedEvent) return;
    function onKeyDown(e: KeyboardEvent){
      if(e.key !== 'Escape') return;
      if(selectedEvent){ setSelectedEvent(null); return; }
      if(newOpen){ setNewOpen(false); return; }
      if(selected){ closeProfile(); }
    }
    document.addEventListener('keydown', onKeyDown);
    return ()=>document.removeEventListener('keydown', onKeyDown);
  },[selected, newOpen, selectedEvent]);
  function closeProfile(){
    itemFilterAbortRef.current?.abort();
    setSelected(null);
    setProfile(null);
    setSelectedEvent(null);
    setItemFilter('');
    setProfileTab('overview');
  }
  function startNew(){
    setSelectedEvent(null);
    setForm({name:'',contact_no:'',notes:'',version:0});
    setNewOpen(true);
  }
  async function open(c:any){
    setNewOpen(false);
    setSelected(c);
    setForm({name:c.name||'',contact_no:formatPhoneDisplay(c.contact_no,c.contact_no_normalized)||c.contact_no||'',notes:c.notes||'',version:Number(c.version||0)});
    setProfile(null);
    setSelectedEvent(null);
    setItemFilter('');
    setProfileTab('overview');
    void loadProfile(c.customer_id);
  }
  async function save(){if(!selected)return;try{setBusy(true);const r=await api<any>(`/customers/${selected.customer_id}`,{method:'PUT',body:JSON.stringify(form)});setSelected(r);setRows(x=>x.map(c=>c.customer_id===r.customer_id?r:c));setForm({name:r.name||'',contact_no:formatPhoneDisplay(r.contact_no,r.contact_no_normalized)||r.contact_no||'',notes:r.notes||'',version:r.version});toast.success('Customer updated.');void loadProfile(r.customer_id,itemFilter);}catch(e){onError((e as Error).message)}finally{setBusy(false)}}
  async function create(){try{setBusy(true);const r=await api<any>('/customers',{method:'POST',body:JSON.stringify({name:form.name||null,contact_no:form.contact_no||null,notes:form.notes||null})});setNewOpen(false);await search(q);void open(r);toast.success('Customer created.')}catch(e){onError((e as Error).message)}finally{setBusy(false)}}
  const timeline=profile?buildCustomerTimeline(profile):[];
  const selectedMeta=selectedEvent?CUSTOMER_EVENT_META[selectedEvent.kind]:null;
  const canCreate=!busy&&(form.name.trim()!==''||form.contact_no.trim()!=='');
  const totals=profile?.totals;
  return <section className="cust-directory-workspace">
    <div className="glass panel cust-directory-shell">
      <div className="rp-header">
        <div className="rp-header-text">
          <span className="rp-eyebrow">CUSTOMERS</span>
          <h2>Directory</h2>
          <p className="muted">Live search by name or phone (any Sri Lanka format). Click a customer to view full profile.</p>
        </div>
        <div className="repairs-head-actions">
          <span className="rp-count-pill">{rows.length} customer{rows.length===1?'':'s'}</span>
          <button type="button" className="btn-primary btn-sm" onClick={startNew}>+ New Customer</button>
        </div>
      </div>

      <div className="repairs-toolbar">
        <div className="rp-search-wrap">
          <Icon name="search" size={16} className="rp-search-icon" />
          <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search name or phone (077... / +94...)" aria-label="Search customers"/>
        </div>
        {q&&<button type="button" className="btn-ghost btn-sm" onClick={()=>setQ('')}>Clear</button>}
      </div>

      <div className="list-stack cust-directory-list">
        {rows.map(c=>{
          const isSelected=selected?.customer_id===c.customer_id;
          return <button type="button" className={`list-row customer-row${isSelected?' is-selected glass-selected':''}`} key={c.customer_id} onClick={()=>void open(c)}>
            <span className="cust-row-main">
              <b>{c.name||'Unnamed customer'}</b>
              <small>{formatPhoneDisplay(c.contact_no,c.contact_no_normalized)||'No contact'} · v{c.version}</small>
            </span>
            <span className="cust-row-meta"><Icon name="chevron-right" size={16} /></span>
          </button>;
        })}
        {loading&&rows.length===0&&<div className="empty-state"><b>Loading customers…</b><span className="muted">Fetching directory records.</span></div>}
        {!loading&&loaded&&rows.length===0&&<div className="empty-state"><b>{lastQuery?`No customers match "${lastQuery}"`:'No customers yet'}</b><span className="muted">{lastQuery?'Try a different name or contact number.':'Click "+ New Customer" to add your first customer.'}</span></div>}
      </div>
    </div>

    {selected&&<Modal overlayClassName="modal-overlay drawer-overlay" zIndex={9990} role="dialog" ariaModal ariaLabel={`Customer profile: ${selected.name||formatPhoneDisplay(selected.contact_no,selected.contact_no_normalized)||'Customer'}`} onBackdropClick={closeProfile}>
      <div className="drawer-card cust-drawer-card" onClick={e=>e.stopPropagation()}>
        <div className="modal-header">
          <div className="rp-detail-title-group">
            <span className="rp-eyebrow">CUSTOMER PROFILE</span>
            <div className="rp-detail-name-row">
              <h3>{selected.name||formatPhoneDisplay(selected.contact_no,selected.contact_no_normalized)||'Customer'}</h3>
            </div>
            <p className="rp-detail-sub">
              {formatPhoneDisplay(selected.contact_no,selected.contact_no_normalized)||'No contact'}
              {profile?.customer?.created_at?` · Member since ${new Date(profile.customer.created_at).toLocaleDateString()}`:''}
              {` · v${form.version}`}
            </p>
          </div>
          <div className="rp-detail-head-actions">
            <button type="button" className="btn-secondary btn-sm" disabled={profileLoading} onClick={()=>void loadProfile(selected.customer_id,itemFilter)}>
              <Icon name="refresh" size={14} />
              <span>{profileLoading?'Refreshing…':'Refresh'}</span>
            </button>
            <button type="button" className="modal-close" aria-label="Close customer profile" onClick={closeProfile}>
              <Icon name="close-x" size={16} />
            </button>
          </div>
        </div>

        <div className="modal-body cust-drawer-body">
          {totals&&<div className="cust-kpi-strip">
            <div className="cust-kpi"><span>Total Spent</span><b>Rs. {money(totals.total_spent)}</b></div>
            <div className="cust-kpi"><span>Outstanding Credit</span><b className={Number(totals.outstanding_credit)>0?'text-danger':''}>Rs. {money(totals.outstanding_credit)}</b></div>
            <div className="cust-kpi"><span>Open Repairs</span><b>{totals.open_repairs_count||0}</b></div>
            <div className="cust-kpi"><span>Last Visit</span><b>{totals.last_visit?new Date(totals.last_visit).toLocaleDateString():'—'}</b></div>
          </div>}

          <div className="cust-profile-tabs" role="tablist" aria-label="Customer profile sections">
            {([
              ['overview','Details'],
              ['sales',`Purchases (${profile?.sales_total??0})`],
              ['items',`Items (${profile?.purchased_items_total??0})`],
              ['repairs',`Repairs (${profile?.repairs?.length??0})`],
              ['warranties',`Warranties (${(profile?.product_warranties?.length??0)+(profile?.repair_warranties?.length??0)})`],
              ['timeline',`Timeline (${timeline.length})`],
            ] as const).map(([key,label])=><button key={key} type="button" role="tab" aria-selected={profileTab===key} className={`warranty-tab-btn${profileTab===key?' is-active':''}`} onClick={()=>setProfileTab(key)}>{label}</button>)}
          </div>

          {profileTab==='overview'&&<div className="rp-section-card">
            <h4 className="rp-section-title">Edit customer details</h4>
            <div className="cust-edit-grid">
              <label className="rp-field">
                <span>Name</span>
                <input placeholder="Name" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/>
              </label>
              <label className="rp-field">
                <span>Contact no.</span>
                <input type="tel" placeholder="Contact no. (077 029 0008)" value={form.contact_no} onChange={e=>setForm({...form,contact_no:e.target.value})} onBlur={()=>{const fmt=formatPhoneDisplay(form.contact_no);if(fmt&&fmt!==form.contact_no)setForm(prev=>({...prev,contact_no:fmt}));}}/>
              </label>
              <label className="rp-field cust-edit-span-full">
                <span>Notes</span>
                <textarea rows={3} placeholder="Notes" value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/>
              </label>
            </div>
            <div className="customer-form-actions"><button type="button" className="btn-primary btn-md" disabled={busy} onClick={save}>Save Customer</button></div>
            <p className="muted" style={{margin:0}}>Optimistic lock version: {form.version}. Phone matching uses Sri Lanka normalization.</p>
          </div>}

          {profileTab==='sales'&&<div className="cust-section">
            {(profile?.sales||[]).length===0?<p className="muted">No completed sales recorded.</p>:<div className="list-stack">{(profile.sales||[]).map((s:any)=><div className="stock-row" key={s.sale_id}><span><b>{s.invoice_no}</b>{s.manual_invoice_ref?` · ${s.manual_invoice_ref}`:''}<br/><small className="muted">{s.date?new Date(s.date).toLocaleString():'—'} · {s.payment_summary}</small></span><span style={{textAlign:'right'}}><b>Rs. {money(s.total)}</b><br/><small className={Number(s.balance)>0?'text-danger':'muted'}>{Number(s.balance)>0?`Bal Rs. ${money(s.balance)}`:'Paid'}</small></span></div>)}</div>}
          </div>}

          {profileTab==='items'&&<div className="cust-section">
            <div className="search-row" style={{marginBottom:'0.75rem'}}><input value={itemFilter} onChange={e=>setItemFilter(e.target.value)} placeholder="Filter purchased items by name, code, invoice or IMEI..." aria-label="Filter purchased items"/></div>
            {(profile?.purchased_items||[]).length===0?<p className="muted">No purchased items found.</p>:<div className="list-stack">{(profile.purchased_items||[]).map((it:any)=><div className="stock-row" key={it.sale_line_id}><span><b>{it.description}</b> <small className="muted">({it.item_code})</small>{it.serial_number&&<> · <span className="unit-code-chip">{it.serial_number}</span></>}<br/><small className="muted">{it.invoice_no} · {it.date?new Date(it.date).toLocaleDateString():'—'}</small></span><span style={{textAlign:'right'}}><b>Qty {formatQty(it.quantity)}</b><br/><small className="muted">Rs. {money(it.final_total)}</small></span></div>)}</div>}
          </div>}

          {profileTab==='repairs'&&<div className="cust-section">
            {(profile?.repairs||[]).length===0?<p className="muted">No repairs linked or matched by phone.</p>:<div className="list-stack">{(profile.repairs||[]).map((r:any)=><div className="stock-row" key={r.repair_id}><span><b>{r.repair_no}</b>{r.repair_invoice_ref?` · ${r.repair_invoice_ref}`:''} <span className={`status-badge ${r.match_type==='LINKED'?'status-info':'status-warning'}`}>{r.match_type==='LINKED'?'Linked':'Phone Match'}</span><br/><small className="muted">{[r.device_brand,r.model].filter(Boolean).join(' ')||'Device'} {r.device_imei?`· IMEI ${r.device_imei}`:''} · {r.status}</small></span><span style={{textAlign:'right'}}><b>Rs. {money(r.final_amount??r.total)}</b><br/><small className="muted">{r.date_in?new Date(r.date_in).toLocaleDateString():'—'}</small></span></div>)}</div>}
          </div>}

          {profileTab==='warranties'&&<div className="cust-section">
            <h4>Product Warranties</h4>
            {(profile?.product_warranties||[]).length===0?<p className="muted">No product warranties.</p>:<div className="list-stack">{(profile.product_warranties||[]).map((w:any)=><div className="stock-row" key={w.warranty_id}><span><b>{w.warranty_no}</b> · {w.description||w.item_code||'Item'}<br/><small className="muted">{w.invoice_no}{w.serial_number?` · ${w.serial_number}`:''} · {w.start_date} → {w.expiry_date||'No expiry'}</small></span><span className={`status-badge ${w.status==='ACTIVE'?'status-success':w.status==='EXPIRED'?'status-danger':'status-neutral'}`}>{w.status}</span></div>)}</div>}
            <h4 style={{marginTop:'1rem'}}>Repair Warranties</h4>
            {(profile?.repair_warranties||[]).length===0?<p className="muted">No repair warranties.</p>:<div className="list-stack">{(profile.repair_warranties||[]).map((rw:any)=><div className="stock-row" key={rw.repair_warranty_id}><span><b>{rw.repair_no}</b>{rw.repair_invoice_ref?` · ${rw.repair_invoice_ref}`:''} · {[rw.device_brand,rw.model].filter(Boolean).join(' ')}<br/><small className="muted">{rw.warranty_period} · {rw.start_date} → {rw.expiry_date||'No expiry'}</small></span><span className={`status-badge ${rw.status==='ACTIVE'?'status-success':'status-danger'}`}>{rw.status}</span></div>)}</div>}
            <h4 style={{marginTop:'1rem'}}>Warranty Claims</h4>
            {(profile?.warranty_claims||[]).length===0?<p className="muted">No warranty claims.</p>:<div className="list-stack">{(profile.warranty_claims||[]).map((cl:any)=><div className="stock-row" key={cl.claim_id}><span><b>{cl.claim_no}</b> · {cl.invoice_no}<br/><small className="muted">{cl.decision||'—'} {cl.outcome?`· ${cl.outcome}`:''}</small></span><small className="muted">{cl.date?new Date(cl.date).toLocaleDateString():'—'}</small></div>)}</div>}
          </div>}

          {profileTab==='timeline'&&<div className="cust-section">
            {timeline.length===0?<p className="muted">No activity recorded for this customer yet.</p>:<div className="customer-timeline">{timeline.map(event=>{
              const meta=CUSTOMER_EVENT_META[event.kind];
              return <button type="button" className="timeline-row" key={event.key} onClick={()=>setSelectedEvent(event)} title={`Open ${meta.label.toLowerCase()} ${event.title}`}>
                <span className="timeline-icon"><Icon name={meta.icon} size={16}/></span>
                <span className="timeline-main">
                  <span className="timeline-title">{event.title}<span className="timeline-badge">{meta.label}</span></span>
                  <span className="timeline-meta">{event.subtitle}</span>
                </span>
                {event.amount!==null&&<b className="timeline-amount">Rs. {money(event.amount)}</b>}
                <Icon name="chevron-right" size={15}/>
              </button>;
            })}</div>}
          </div>}
        </div>

        <div className="drawer-footer">
          <button type="button" className="btn-ghost btn-md" onClick={closeProfile}>Close</button>
        </div>
      </div>
    </Modal>}

    {newOpen&&<Modal zIndex={9990} role="dialog" ariaModal ariaLabel="New Customer" onBackdropClick={()=>setNewOpen(false)}>
      <div className="modal-card cust-new-modal" onClick={e=>e.stopPropagation()}>
        <div className="modal-header">
          <div className="rp-detail-title-group">
            <span className="rp-eyebrow">NEW CUSTOMER</span>
            <h3>New customer</h3>
          </div>
          <button type="button" className="modal-close" aria-label="Close new customer modal" onClick={()=>setNewOpen(false)}>
            <Icon name="close-x" size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="form-grid compact">
            <input placeholder="Name" value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/>
            <input type="tel" placeholder="Contact no. (077 029 0008)" value={form.contact_no} onChange={e=>setForm({...form,contact_no:e.target.value})} onBlur={()=>{const fmt=formatPhoneDisplay(form.contact_no);if(fmt&&fmt!==form.contact_no)setForm(prev=>({...prev,contact_no:fmt}));}}/>
            <textarea className="wide-field" placeholder="Notes" value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/>
          </div>
          {!canCreate&&!busy&&<small className="customer-form-hint">Enter a name or contact number to enable Create Customer.</small>}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost btn-md" onClick={()=>setNewOpen(false)} disabled={busy}>Cancel</button>
          <button type="button" className="btn-primary btn-md" disabled={!canCreate} onClick={create}>{busy?'Creating…':'Create Customer'}</button>
        </div>
      </div>
    </Modal>}

    {selectedEvent&&selectedMeta&&<Modal zIndex={10010} role="dialog" ariaModal ariaLabel={`${selectedMeta.label} detail`} onBackdropClick={()=>setSelectedEvent(null)}>
      <div className="modal-card" onClick={e=>e.stopPropagation()}>
        <div className="modal-header">
          <h3>{selectedMeta.label} detail · {selectedEvent.title}</h3>
          <button type="button" className="modal-close" aria-label="Close" onClick={()=>setSelectedEvent(null)}><Icon name="close-x" size={18}/></button>
        </div>
        <div className="modal-body">
          <div className="day-card">
            {customerEventDetailRows(selectedEvent).map(([label,value])=><Fragment key={label}><span>{label}</span><b>{value}</b></Fragment>)}
          </div>
        </div>
        <div className="modal-actions"><button type="button" className="btn-ghost btn-md" onClick={()=>setSelectedEvent(null)}>Close</button></div>
      </div>
    </Modal>}
  </section>
}

export function SalesTab({isAdmin,onError,onNavigate,discountLimitPercent}:{isAdmin:boolean,onError:(x:string)=>void,onNavigate:(key:string)=>void,discountLimitPercent?:string|number|null}){
  const [liveDiscountLimit,setLiveDiscountLimit]=useState<number|null>(() => {
    if (isAdmin || discountLimitPercent == null || discountLimitPercent === '') return null;
    const n = Number(discountLimitPercent);
    return Number.isFinite(n) ? n : null;
  });
  useEffect(() => {
    if (isAdmin) { setLiveDiscountLimit(null); return; }
    let alive = true;
    api<{ discount_limit_percent?: string | number | null }>('/auth/me')
      .then((me) => {
        if (!alive) return;
        if (me && me.discount_limit_percent != null && me.discount_limit_percent !== '') {
          const n = Number(me.discount_limit_percent);
          if (Number.isFinite(n)) setLiveDiscountLimit(n);
        }
      })
      .catch(() => { /* keep initial prop value */ });
    return () => { alive = false; };
  }, [isAdmin, discountLimitPercent]);
  const [q,setQ]=useState(''),[items,setItems]=useState<Item[]>([]),[cart,setCart]=useState<CartLine[]>([]),[cash,setCash]=useState(''),[card,setCard]=useState(''),[online,setOnline]=useState(''),[credit,setCredit]=useState(false),[customer,setCustomer]=useState(''),[selectedCustomer,setSelectedCustomer]=useState<PickerCustomer|null>(null),[pickerOpen,setPickerOpen]=useState(false),[pickerMode,setPickerMode]=useState<'search'|'new'>('search'),[settleAmount,setSettleAmount]=useState(''),[settleMethod,setSettleMethod]=useState('CASH'),[settlementKey,setSettlementKey]=useState(()=>crypto.randomUUID()),[saleKey,setSaleKey]=useState(()=>crypto.randomUUID()),[approvalId,setApprovalId]=useState(''),[pendingApproval,setPendingApproval]=useState<any|null>(null),[customerHistory,setCustomerHistory]=useState<any|null>(null),[doc,setDoc]=useState<DocType>(() => getDefaultDocType()),[manualRef,setManualRef]=useState(''),[saleDateTime,setSaleDateTime]=useState(''),[busy,setBusy]=useState(false),[last,setLast]=useState<any>();
  const [heldCount,setHeldCount]=useState(0);
  const [heldOpen,setHeldOpen]=useState(false);
  const permissions = useMyPermissions();
  const modal = useOptionalModal();
  const canHoldSale = isAdmin || (permissions ?? []).some((code) => code === 'SALE_CREATE' || code === 'POS_CREATE');
  const canAddItem = isAdmin || (permissions ?? []).some((code) => code === 'ITEM_ADD' || code === 'ITEM_EDIT');
  const [toast,setToast]=useState('');
  const [recentItems,setRecentItems]=useState<Item[]>(()=>loadRecent());
  const searchInputRef = useRef<HTMLInputElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);
  const cardInputRef = useRef<HTMLInputElement>(null);
  const onlineInputRef = useRef<HTMLInputElement>(null);
  const [posPrefs, setPosPrefs] = useState<PosPreferences>(() => readCachedPosPreferences());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodPref>(() => readCachedPosPreferences().default_payment_method);
  const [splitMode, setSplitMode] = useState(false);
  const [billDiscountMode, setBillDiscountMode] = useState<'RS' | 'PERCENT'>(() =>
    readCachedPosPreferences().default_discount_method === 'PERCENT' ? 'PERCENT' : 'RS',
  );
  const [billDiscountRs, setBillDiscountRs] = useState('');
  const [billDiscountPct, setBillDiscountPct] = useState('');
  const paymentMethodTouchedRef = useRef(false);
  const discountModeTouchedRef = useRef(false);
  const defaultPaymentMethod: PaymentMethodPref = posPrefs.default_payment_method;
  const defaultPaymentMethodRef = useRef<PaymentMethodPref>(defaultPaymentMethod);
  useEffect(() => { defaultPaymentMethodRef.current = defaultPaymentMethod; }, [defaultPaymentMethod]);
  const focusPreferredPayment = () => {
    const method = splitMode ? defaultPaymentMethodRef.current : paymentMethod;
    const ref = method === 'CARD'
      ? cardInputRef
      : method === 'ONLINE'
      ? onlineInputRef
      : cashInputRef;
    ref.current?.focus();
    ref.current?.select();
  };
  useEffect(() => {
    let alive = true;
    fetchPosPreferences()
      .then((next) => {
        if (!alive) return;
        setPosPrefs(next);
        if (!paymentMethodTouchedRef.current) setPaymentMethod(next.default_payment_method);
        if (!discountModeTouchedRef.current) {
          setBillDiscountMode(next.default_discount_method === 'PERCENT' ? 'PERCENT' : 'RS');
        }
      })
      .catch(() => { /* fallback to cached/default prefs when unavailable */ });
    const unsubscribe = subscribePosPreferences((next) => {
      if (!alive) return;
      setPosPrefs(next);
      if (!paymentMethodTouchedRef.current) setPaymentMethod(next.default_payment_method);
      if (!discountModeTouchedRef.current) {
        setBillDiscountMode(next.default_discount_method === 'PERCENT' ? 'PERCENT' : 'RS');
      }
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  const cartRef = useRef<CartLine[]>(cart);
  const itemsRef = useRef<Item[]>(items);
  const pendingFocusRef = useRef<string | null>(null);
  const checkoutGuardRef = useRef(false);
  const [suggestions,setSuggestions]=useState<Item[]>([]);
  const [suggestOpen,setSuggestOpen]=useState(false);
  const [highlightIndex,setHighlightIndex]=useState(-1);
  const [unitPickerLineId,setUnitPickerLineId]=useState<string|null>(null);
  const searchSeqRef=useRef(0);
  const searchAbortRef=useRef<AbortController|null>(null);
  const shop = useShopProfile();
const [fullShop, setFullShop] = useState<any>(null);
const [invoiceTemplate, setInvoiceTemplate] = useState<ReceiptTemplate>(() => readCachedTemplate('80mm') ?? DEFAULT_TEMPLATES['80mm']);
useEffect(() => {
  (async () => {
    try { setFullShop(await api('/branch/profile')); } catch { /* ignore */ }
  })();
}, []);
useEffect(() => {
  let alive = true;
  void loadDefaultTemplate('80mm').then((t) => { if (alive) setInvoiceTemplate(t); });
  return () => { alive = false; };
}, []);
  useEffect(() => { cartRef.current = cart; }, [cart]);
  useEffect(() => { itemsRef.current = items; }, [items]);
  useEffect(() => {
    if (!canHoldSale) { setHeldCount(0); return; }
    let alive = true;
    api<HeldBillSummary[]>('/held-bills?hold_type=SALE&limit=500')
      .then((rows) => { if (alive) setHeldCount(Array.isArray(rows) ? rows.length : 0); })
      .catch(() => { /* count is informative; errors surface when the panel opens */ });
    return () => { alive = false; };
  }, [canHoldSale]);
  // Live item suggestions: 300 ms debounce, aborting the previous request so a
  // fast typist never sees results for an older query.
  useEffect(() => {
    const term = q.trim();
    if (!term) {
      searchSeqRef.current += 1;
      searchAbortRef.current?.abort();
      setSuggestions([]);
      setSuggestOpen(false);
      setHighlightIndex(-1);
      return;
    }
    const seq = ++searchSeqRef.current;
    const timer = window.setTimeout(async () => {
      const controller = new AbortController();
      searchAbortRef.current?.abort();
      searchAbortRef.current = controller;
      try {
        const results = await api<Item[]>(
          `/inventory/items/search?q=${encodeURIComponent(term)}&kind=POS`,
          { signal: controller.signal },
        );
        if (seq !== searchSeqRef.current) return;
        if (!Array.isArray(results)) return;
        setSuggestions(results.slice(0, 8));
        setSuggestOpen(true);
        setHighlightIndex(-1);
      } catch {
        if (seq !== searchSeqRef.current) return;
        setSuggestions([]);
        setSuggestOpen(true);
        setHighlightIndex(-1);
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      searchAbortRef.current?.abort();
    };
  }, [q]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 2500);
    return () => window.clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const id = pendingFocusRef.current;
    if (!id) return;
    const el = document.getElementById(`qty-${id}`) as HTMLInputElement | null;
    if (!el) return;
    el.focus();
    el.select();
    pendingFocusRef.current = null;
  }, [cart]);

  const grossSubtotal = useMemo(() => cart.reduce((sum, x) => moneyAdd(sum, moneyTimesQty(x.price, x.quantity)), '0.00'), [cart]);
  const totalDiscount = useMemo(() => cart.reduce((sum, x) => moneyAdd(sum, String(x.discount || '0')), '0.00'), [cart]);
  const total = useMemo(() => cart.reduce((sum, x) => moneyAdd(sum, moneySub(moneyTimesQty(x.price, x.quantity), x.discount)), '0.00'), [cart]);

  const effectiveCash = splitMode ? cash : (paymentMethod === 'CASH' ? cash : '');
  const effectiveCard = splitMode ? card : (paymentMethod === 'CARD' && cart.length > 0 ? total : '');
  const effectiveOnline = splitMode ? online : (paymentMethod === 'ONLINE' && cart.length > 0 ? total : '');

  const cashPortion = Math.min(Number(effectiveCash || 0), Math.max(0, Number(total) - Number(effectiveCard || 0) - Number(effectiveOnline || 0)));
  const totalPaid = cashPortion + Number(effectiveCard || 0) + Number(effectiveOnline || 0);
  const changeDue = Math.max(0, Number(effectiveCash || 0) - cashPortion);
  const remaining = Math.max(0, Number(total) - totalPaid);
  const isFullyPaid = cart.length > 0 && (remaining < 0.01 || totalPaid >= Number(total));

  const moneyInputPattern = /^\d*\.?\d{0,2}$/;

  function distributeDiscountToLines(lines: CartLine[], targetRs: number): CartLine[] {
    if (lines.length === 0) return lines;
    const targetCents = Math.max(0, Math.round((Number.isFinite(targetRs) ? targetRs : 0) * 100));
    if (targetCents === 0) {
      return lines.map((line) => ({ ...line, discount: '0' }));
    }
    const grossCentsList = lines.map((line) => Math.max(0, Math.round(Number(moneyTimesQty(line.price, line.quantity)) * 100)));
    const totalGrossCents = grossCentsList.reduce((sum, cents) => sum + cents, 0);
    if (totalGrossCents === 0) {
      return lines.map((line, idx) => ({
        ...line,
        discount: idx === 0 ? (targetCents / 100).toFixed(2) : '0',
      }));
    }
    const lastPositiveIdx = grossCentsList.reduce((lastIdx, cents, idx) => (cents > 0 ? idx : lastIdx), -1);
    let allocated = 0;
    return lines.map((line, idx) => {
      const grossCents = grossCentsList[idx];
      if (grossCents <= 0) return { ...line, discount: '0' };
      let lineCents: number;
      if (idx === lastPositiveIdx) {
        lineCents = Math.max(0, targetCents - allocated);
      } else {
        lineCents = Math.floor((targetCents * grossCents) / totalGrossCents);
        allocated += lineCents;
      }
      return {
        ...line,
        discount: lineCents === 0 ? '0' : (lineCents / 100).toFixed(2),
      };
    });
  }

  function applyDiscountAmountToCart(nextCart: CartLine[], mode: 'RS' | 'PERCENT', rsValue: string, pctValue: string): CartLine[] {
    if (nextCart.length === 0) return nextCart;
    const gross = Number(nextCart.reduce((sum, x) => moneyAdd(sum, moneyTimesQty(x.price, x.quantity)), '0.00'));
    if (mode === 'PERCENT') {
      const rawPct = pctValue.trim();
      if (!rawPct) return distributeDiscountToLines(nextCart, 0);
      const pct = Math.min(100, Math.max(0, Number(rawPct) || 0));
      const amt = (gross * pct) / 100;
      return distributeDiscountToLines(nextCart, amt);
    }
    const rawRs = rsValue.trim();
    if (!rawRs) return distributeDiscountToLines(nextCart, 0);
    const amt = Math.max(0, Number(rawRs) || 0);
    return distributeDiscountToLines(nextCart, amt);
  }

  function handleBillDiscountRsChange(raw: string) {
    if (raw !== '' && !moneyInputPattern.test(raw)) return;
    setBillDiscountRs(raw);
    const gross = Number(grossSubtotal);
    const amt = Number(raw || 0);
    if (raw.trim() === '' || gross <= 0) {
      setBillDiscountPct('');
    } else {
      setBillDiscountPct(((amt / gross) * 100).toFixed(2).replace(/\.?0+$/, ''));
    }
    setCart((c) => distributeDiscountToLines(c, amt));
  }

  function handleBillDiscountPctChange(raw: string) {
    if (raw !== '' && !moneyInputPattern.test(raw)) return;
    setBillDiscountPct(raw);
    const gross = Number(grossSubtotal);
    if (raw.trim() === '') {
      setBillDiscountRs('');
      setCart((c) => distributeDiscountToLines(c, 0));
      return;
    }
    const pct = Math.min(100, Math.max(0, Number(raw) || 0));
    const amt = (gross * pct) / 100;
    setBillDiscountRs(amt > 0 ? amt.toFixed(2) : '');
    setCart((c) => distributeDiscountToLines(c, amt));
  }

  function handleDiscountModeChange(mode: 'RS' | 'PERCENT') {
    discountModeTouchedRef.current = true;
    setBillDiscountMode(mode);
  }

  function handleSelectPaymentMethod(method: PaymentMethodPref) {
    paymentMethodTouchedRef.current = true;
    setPaymentMethod(method);
    setSplitMode(false);
    if (method !== 'CASH') setCash('');
    setCard('');
    setOnline('');
  }

  function toggleSplitMode() {
    if (!cart.length || busy) return;
    if (!splitMode) {
      setSplitMode(true);
      if (paymentMethod === 'CARD') {
        setCard(total);
        setCash('');
        setOnline('');
      } else if (paymentMethod === 'ONLINE') {
        setOnline(total);
        setCash('');
        setCard('');
      }
    } else {
      setSplitMode(false);
      setCard('');
      setOnline('');
    }
  }

  function openCustomerPicker(mode: 'search' | 'new') {
    setPickerMode(mode);
    setPickerOpen(true);
  }

  function resetBillDiscount() {
    setBillDiscountRs('');
    setBillDiscountPct('');
    discountModeTouchedRef.current = false;
    setBillDiscountMode(posPrefs.default_discount_method === 'PERCENT' ? 'PERCENT' : 'RS');
  }

  function resetPaymentState() {
    paymentMethodTouchedRef.current = false;
    setPaymentMethod(posPrefs.default_payment_method);
    setSplitMode(false);
    setCash('');
    setCard('');
    setOnline('');
    setCredit(false);
  }

  function clearCartAndTotals() {
    setCart([]);
    setApprovalId('');
    setPendingApproval(null);
    resetBillDiscount();
    setCash('');
    setCard('');
    setOnline('');
    setSplitMode(false);
  }

  function customerDisplay(c: PickerCustomer): string {
    const fullName = c.name?.trim();
    const phone = formatPhoneDisplay(c.contact_no, c.contact_no_normalized);
    if (fullName && phone) return `${fullName} · ${phone}`;
    return fullName || phone || 'Customer';
  }

  function clearCustomer() {
    setCustomer('');
    setSelectedCustomer(null);
    setCustomerHistory(null);
  }

  function recordRecent(item: Item) {
    const stored = loadRecent().filter(x => x.item_id !== item.item_id);
    const entry: Item = {
      item_id: item.item_id,
      item_code: item.item_code,
      description: item.description,
      is_serialized: item.is_serialized,
      tracking_method: item.tracking_method,
      sale_price: item.sale_price,
      stock: item.stock,
      warranty_default: item.warranty_default,
    };
    const next = [entry, ...stored].slice(0, 10);
    saveRecent(next);
    setRecentItems(next);
  }

  function addItemWithFocus(item: Item) {
    const method = trackingMethodOf(item);
    if (method !== 'QUANTITY_FIFO') {
      const newId = `${item.item_id}:${crypto.randomUUID()}`;
      setCart(c => applyDiscountAmountToCart([...c, {
        ...item,
        line_id: newId,
        quantity: '1',
        price: item.sale_price == null ? '' : String(item.sale_price),
        discount: '0',
        warranty_override: null,
      }], billDiscountMode, billDiscountRs, billDiscountPct));
      setToast(method === 'IMEI' ? `Added phone model, scan IMEI` : `Added ${item.description}, select a unit`);
      recordRecent(item);
      return;
    }
    const existing = cartRef.current.find(x => x.line_id === item.item_id);
    if (existing) {
      const newQty = formatQty(moneyAdd(existing.quantity, '1'));
      setCart(c => applyDiscountAmountToCart(
        c.map(x => x.line_id === item.item_id ? { ...x, quantity: newQty } : x),
        billDiscountMode,
        billDiscountRs,
        billDiscountPct,
      ));
      setToast(`Added: ${item.description} (qty: ${newQty})`);
      recordRecent(item);
      return;
    }
    setCart(c => applyDiscountAmountToCart([...c, {
      ...item,
      line_id: item.item_id,
      quantity: '1',
      price: item.sale_price == null ? '' : String(item.sale_price),
      discount: '0',
      warranty_override: null,
    }], billDiscountMode, billDiscountRs, billDiscountPct));
    pendingFocusRef.current = item.item_id;
    setToast(`Added: ${item.description}`);
    recordRecent(item);
  }

  async function addFromImei(unit: any) {
    if (cartRef.current.some(x => x.serialized_unit_id === unit.serialized_unit_id)) {
      onError('That IMEI is already in the cart.');
      return;
    }
    const empty = cartRef.current.find(x => x.item_id === unit.item_id && isUnitTrackedItem(x) && !x.serialized_unit_id);
    if (empty) {
      setCart(c => c.map(x => x.line_id === empty.line_id ? {
        ...x,
        serialized_unit_id: unit.serialized_unit_id,
        serial_number: unit.serial_number,
        quantity: '1',
      } : x));
      setToast(`Added: ${empty.description} (${trackingMethodOf(empty) === 'IMEI' ? 'IMEI' : 'Unit'}: ${unit.serial_number})`);
      recordRecent({
        item_id: empty.item_id,
        item_code: empty.item_code,
        description: empty.description,
        is_serialized: empty.is_serialized,
        tracking_method: empty.tracking_method,
        sale_price: empty.sale_price,
        stock: empty.stock,
        warranty_default: empty.warranty_default,
      });
      return;
    }
    try {
      let item = itemsRef.current.find(i => i.item_id === unit.item_id);
      if (!item) {
        const results = await api<Item[]>(`/inventory/items/search?q=${encodeURIComponent(unit.item_code || '')}&kind=POS`);
        item = results.find(i => i.item_id === unit.item_id);
      }
      if (!item) {
        onError(`Item not found for IMEI ${unit.serial_number}. Search by item code first.`);
        return;
      }
      const newLine: CartLine = {
        ...item,
        line_id: `${item.item_id}:${crypto.randomUUID()}`,
        quantity: '1',
        price: item.sale_price == null ? '' : String(item.sale_price),
        discount: '0',
        warranty_override: null,
        serialized_unit_id: unit.serialized_unit_id,
        serial_number: unit.serial_number,
      };
      setCart(c => applyDiscountAmountToCart([...c, newLine], billDiscountMode, billDiscountRs, billDiscountPct));
      setToast(`Added: ${item.description} (${trackingMethodOf(item) === 'IMEI' ? 'IMEI' : 'Unit'}: ${unit.serial_number})`);
      recordRecent(item);
    } catch (e) {
      onError((e as Error).message);
    }
  }

  function closeSuggestions() {
    setSuggestOpen(false);
    setHighlightIndex(-1);
  }

  function chooseSuggestion(item: Item) {
    addItemWithFocus(item);
    setQ('');
    closeSuggestions();
    window.setTimeout(() => searchInputRef.current?.focus(), 0);
  }

  async function smartSearch() {
    const query = q.trim();
    if (!query) return;

    // Step A — IMEI / serial exact match (single result)
    try {
      const units = await api<any[]>(`/inventory/serialized/search?q=${encodeURIComponent(query)}&status=IN_STOCK`);
      if (Array.isArray(units) && units.length === 1) {
        await addFromImei(units[0]);
        setQ('');
        searchInputRef.current?.focus();
        return;
      }
    } catch {
      // ignore IMEI search failure — fall through to item search
    }

    // Step B — item search
    try {
      const results = await api<Item[]>(`/inventory/items/search?q=${encodeURIComponent(query)}&kind=POS`);
      if (!Array.isArray(results)) return;
      if (results.length === 0) {
        setItems([]);
        setToast(`No results for "${query}". Try a different term.`);
        setQ('');
        return;
      }
      if (results.length === 1) {
        addItemWithFocus(results[0]);
        setQ('');
        searchInputRef.current?.focus();
        return;
      }
      // Step C — multiple results → grid
      setItems(results);
      setQ('');
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function loadCustomerHistory(){try{if(!customer){onError('Select a customer first.');return} setCustomerHistory(await api<any>(`/customers/${customer}/history`))}catch(e){onError((e as Error).message)}}
  function edit(id:string,k:'quantity'|'price'|'discount',v:string){
    setCart(c => {
      const next = c.map(x => x.line_id === id ? { ...x, [k]: v } : x);
      if (k === 'discount') return next;
      return applyDiscountAmountToCart(next, billDiscountMode, billDiscountRs, billDiscountPct);
    });
  }
  function removeCartLine(lineId: string) {
    setCart(c => {
      const next = c.filter(y => y.line_id !== lineId);
      if (next.length === 0) {
        resetBillDiscount();
        return next;
      }
      return applyDiscountAmountToCart(next, billDiscountMode, billDiscountRs, billDiscountPct);
    });
  }
  function applyUnitToLine(lineId:string, unit:AvailableUnit){
    if(cartRef.current.some(x=>x.line_id!==lineId && x.serialized_unit_id===unit.unit_id)){
      onError('That unit is already in the cart.');
      return;
    }
    setCart(c=>c.map(x=>x.line_id===lineId?{...x,serialized_unit_id:unit.unit_id,serial_number:unit.serial_number,quantity:'1',unit_is_fifo_next:unit.is_fifo_next,unit_override:false,unit_override_reason:''}:x));
    setUnitPickerLineId(null);
  }
  function clearLineUnit(lineId:string){
    setCart(c=>c.map(x=>x.line_id===lineId?{...x,serialized_unit_id:undefined,serial_number:undefined,unit_is_fifo_next:undefined,unit_override:false,unit_override_reason:''}:x));
  }
  function patchUnitOverride(lineId:string, patch:{unit_override?:boolean;unit_override_reason?:string}){
    setCart(c=>c.map(x=>x.line_id===lineId?{...x,...patch}:x));
  }
  function setWarrantyOverride(id:string, value:string){setCart(c=>c.map(x=>x.line_id===id?{...x,warranty_override:value==='DEFAULT'?null:{...(x.warranty_default||{warranty_type:'NONE'}),warranty_type:value,duration_value:value==='DAYS'||value==='MONTHS'?(x.warranty_override?.duration_value||x.warranty_default?.duration_value||null):null,custom_rule:value==='CUSTOM'?(x.warranty_override?.custom_rule||x.warranty_default?.custom_rule||''):null}}:x))}

  function buildSaleHoldPayload() {
    const saleDoc = doc;
    const method = splitMode
      ? (effectiveCash.trim() ? 'CASH' : effectiveCard.trim() ? 'CARD' : effectiveOnline.trim() ? 'ONLINE' : null)
      : (effectiveCash.trim() || effectiveCard.trim() || effectiveOnline.trim() ? paymentMethod : null);
    const cashReceived = effectiveCash.trim() && Number.isFinite(Number(effectiveCash)) ? Number(effectiveCash) : null;
    const discountTotal = Number.isFinite(Number(totalDiscount)) ? Number(totalDiscount) : null;
    return {
      customer_id: customer || null,
      customer_name: selectedCustomer?.name ?? null,
      customer_contact: selectedCustomer?.contact_no ?? null,
      manual_invoice_ref: manualRef.trim() || null,
      document_type: saleDoc,
      notes: null,
      lines: cart.map(x => {
        const tracked = isUnitTrackedItem(x);
        const override = tracked && isAdmin && x.unit_is_fifo_next === false && x.unit_override;
        return {
          item_id: x.item_id,
          quantity: x.quantity,
          unit_price: String(x.price),
          discount: String(x.discount),
          serialized_unit_id: x.serialized_unit_id || null,
          warranty_override: x.warranty_override ? {
            warranty_type: x.warranty_override.warranty_type,
            duration_value: x.warranty_override.duration_value ?? null,
            custom_rule: x.warranty_override.custom_rule ?? null,
          } : null,
          admin_override: override ? true : null,
          override_reason: override ? String(x.unit_override_reason || '').trim() : null,
        };
      }),
      discount_total: discountTotal,
      payment_placeholder: { method, cash_received: cashReceived },
    };
  }

  async function holdSale() {
    if (busy || !cart.length) return;
    const label = await modal.prompt({
      title: 'Hold Sale',
      message: 'Label (optional) — e.g. customer name',
      placeholder: 'e.g. customer name',
      confirmText: 'Hold',
      cancelText: 'Cancel',
    });
    if (label === null) return;
    const cleanLabel = label.trim() || null;
    setBusy(true);
    try {
      const payload = buildSaleHoldPayload();
      await api('/held-bills', {
        method: 'POST',
        body: JSON.stringify({
          hold_type: 'SALE',
          label: cleanLabel,
          payload,
          item_count: cart.length,
          total_amount: total,
        }),
      });
      setCart([]);
      resetPaymentState();
      resetBillDiscount();
      setApprovalId('');
      setPendingApproval(null);
      setManualRef('');
      setSaleDateTime('');
      clearCustomer();
      setSaleKey(crypto.randomUUID());
      setDoc(getDefaultDocType());
      setHeldCount(c => c + 1);
      const display = cleanLabel || 'Held bill';
      setToast(`Held — ${display}`);
      globalToast.success(`Held — ${display}`);
    } catch (e) {
      const message = (e as Error).message;
      onError(message);
      globalToast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function applySaleHold(hold: HeldBillOut) {
    const payload: any = hold.payload || {};
    const rawLines: any[] = Array.isArray(payload.lines) ? payload.lines : [];
    const nextLines: CartLine[] = [];
    for (const raw of rawLines) {
      const itemId = String(raw?.item_id || '');
      if (!itemId) continue;
      let detail: any = null;
      try {
        const found = await api<any>(`/items/${encodeURIComponent(itemId)}`);
        if (found && typeof found === 'object' && found.item_id) detail = found;
      } catch { /* fall back to payload values / search below */ }
      let itemCode = String(detail?.item_code || raw.item_code || itemId);
      let description = String(detail?.description || raw.description || 'Held item');
      let trackingMethod = detail?.tracking_method || raw.tracking_method || (raw.serialized_unit_id ? 'IMEI' : undefined);
      let isSerialized = detail?.is_serialized ?? (trackingMethod ? trackingMethod !== 'QUANTITY_FIFO' : false);
      let warrantyDefault = detail?.warranty_default ?? raw.warranty_default ?? null;
      let stock: any = detail?.stock ?? raw.stock ?? 0;
      let salePrice = detail?.master_sale_price ?? detail?.sale_price ?? raw.unit_price ?? null;
      if (detail?.item_code) {
        try {
          const results = await api<Item[]>(`/inventory/items/search?q=${encodeURIComponent(detail.item_code)}&kind=POS`);
          const match = Array.isArray(results) ? results.find(it => it.item_id === itemId) : undefined;
          if (match) {
            stock = match.stock;
            trackingMethod = match.tracking_method ?? trackingMethod;
            isSerialized = match.is_serialized ?? isSerialized;
            warrantyDefault = match.warranty_default ?? warrantyDefault;
            salePrice = match.sale_price ?? salePrice;
            itemCode = match.item_code || itemCode;
            description = match.description || description;
          }
        } catch { /* current stock is best-effort; resume must never block */ }
      }
      let serialNumber = raw.serial_number || raw.serial_number_text || '';
      if (!serialNumber && raw.serialized_unit_id) {
        try {
          const units = await api<any[]>(`/inventory/serialized/search?q=&item_id=${encodeURIComponent(itemId)}`);
          const unit = Array.isArray(units) ? units.find(u => u.serialized_unit_id === raw.serialized_unit_id) : undefined;
          if (unit?.serial_number) serialNumber = unit.serial_number;
        } catch { /* serial label is best-effort */ }
      }
      const unitOverride = !!raw.admin_override;
      nextLines.push({
        item_id: itemId,
        item_code: itemCode,
        description,
        sale_price: salePrice,
        stock,
        is_serialized: !!isSerialized,
        tracking_method: trackingMethod,
        warranty_default: warrantyDefault,
        line_id: `${itemId}:${crypto.randomUUID()}`,
        quantity: raw.quantity != null && String(raw.quantity) !== '' ? formatQty(raw.quantity) : '1',
        price: raw.unit_price != null && String(raw.unit_price) !== '' ? String(raw.unit_price) : (salePrice != null ? String(salePrice) : ''),
        discount: raw.discount != null && String(raw.discount) !== '' ? String(raw.discount) : '0',
        serialized_unit_id: raw.serialized_unit_id || undefined,
        serial_number: serialNumber || undefined,
        warranty_override: raw.warranty_override && typeof raw.warranty_override === 'object'
          ? {
              warranty_type: String(raw.warranty_override.warranty_type || 'NONE'),
              duration_value: raw.warranty_override.duration_value ?? null,
              custom_rule: raw.warranty_override.custom_rule ?? null,
            }
          : null,
        ...(unitOverride ? {
          unit_is_fifo_next: false,
          unit_override: true,
          unit_override_reason: String(raw.override_reason || ''),
        } : {}),
      });
    }
    setCart(nextLines);
    const restoredDiscountTotal = nextLines.reduce((sum, line) => sum + (Number(line.discount) || 0), 0);
    setBillDiscountMode('RS');
    setBillDiscountRs(restoredDiscountTotal > 0 ? restoredDiscountTotal.toFixed(2) : '');
    setBillDiscountPct('');
    discountModeTouchedRef.current = restoredDiscountTotal > 0;
    setCustomer(payload.customer_id || '');
    setSelectedCustomer(payload.customer_id ? {
      customer_id: String(payload.customer_id),
      name: payload.customer_name ?? null,
      contact_no: payload.customer_contact ?? null,
    } : null);
    setManualRef(payload.manual_invoice_ref || '');
    const restoredDoc = String(payload.document_type || '');
    setDoc(restoredDoc === 'SYSTEM_PRINTED' || restoredDoc === 'MANUAL' || restoredDoc === 'NO_PRINT'
      ? restoredDoc as DocType : getDefaultDocType());
    const placeholder = payload.payment_placeholder || {};
    const phMethod = String(placeholder.method || '').toUpperCase();
    setSplitMode(false);
    if (phMethod === 'CASH' || phMethod === 'CARD' || phMethod === 'ONLINE') {
      setPaymentMethod(phMethod as PaymentMethodPref);
      paymentMethodTouchedRef.current = true;
    } else {
      setPaymentMethod(posPrefs.default_payment_method);
      paymentMethodTouchedRef.current = false;
    }
    if (placeholder.cash_received != null) setCash(String(placeholder.cash_received));
    else setCash('');
    setCard('');
    setOnline('');
    setCredit(false);
    setApprovalId('');
    setPendingApproval(null);
    setSaleDateTime('');
    setSaleKey(crypto.randomUUID());
    const display = hold.label || 'Held bill';
    setToast(`Resumed — ${display}`);
    globalToast.success(`Resumed — ${display}`);
  }

  async function writeReceipt(sale: any, shop: { getShopName: () => string; getLogoDataUrl: (forcedTheme?: 'light' | 'dark') => string | null }, fullShop?: any, template?: ReceiptTemplate): Promise<boolean> {
  try {
    const html = await buildReceiptHTML(sale, shop, fullShop, template ?? invoiceTemplate, { autoPrint: false });
    return await printHtml(html, { onError });
  } catch (e) {
    // A silent failure here left the operator with no receipt after a
    // completed sale. Surface the reason instead.
    onError(`Could not prepare the receipt: ${(e as Error).message}`);
    return false;
  }
}

  function printReceipt(sale: any, shop: { getShopName: () => string; getLogoDataUrl: (forcedTheme?: 'light' | 'dark') => string | null }) {
    void writeReceipt(sale, shop, fullShop, invoiceTemplate);
  }

  async function checkout(){
    if(busy || checkoutGuardRef.current) return;
    checkoutGuardRef.current = true;
    const saleDoc = doc;
    const saleCredit = credit;
    try{
      setBusy(true);
      if(!cart.length){onError('Add at least one item.');return}
      if(saleCredit && !customer){onError('Credit sale requires a customer. Add one above the cart.');return}
      const noUnit=cart.find(x=>isUnitTrackedItem(x)&&!x.serialized_unit_id);
      if(noUnit){
        onError(trackingMethodOf(noUnit)==='IMEI'
          ? `Select the IMEI / serial number for ${noUnit.description} (scan the IMEI into the search box).`
          : `Select a unit for ${noUnit.description} before completing the sale.`);
        return;
      }
      for(const line of cart){
        if(!isUnitTrackedItem(line) || line.unit_is_fifo_next !== false) continue;
        if(!isAdmin){onError(`This unit is not the FIFO-next unit. Select the FIFO-next unit instead for ${line.description}.`);return}
        if(!line.unit_override){onError(`Enable "Continue with override" for ${line.description} to sell a non-FIFO unit.`);return}
        if(!String(line.unit_override_reason||'').trim()){onError('Enter an override reason for the non-FIFO unit.');return}
      }
      if(cart.some(x=>!x.price||!moneyPositive(x.price))){onError('Enter a sale price for every item.');return}
      if(saleDoc==='MANUAL'&&!manualRef.trim()){onError('Manual invoice reference is required.');return}
      if(cart.some(x=>moneyPositive(moneySub(x.discount,moneyTimesQty(x.price,x.quantity))))){onError('Discount cannot exceed line total.');return}
      if(!saleCredit){
        const cardAndOnline = Number(effectiveCard||0) + Number(effectiveOnline||0);
        if(cardAndOnline > Number(total) + 0.01){onError(`Card + Online exceeds total. Reduce the amounts.`);return}
        if(!isFullyPaid){onError(`Payment short. Remaining: Rs. ${remaining.toFixed(2)}`);return}
      }
      const cashPayStr = cashPortion > 0 ? cashPortion.toFixed(2) : '';
      const payments = saleCredit ? [] : [
        ['CASH', cashPayStr],
        ['CARD', effectiveCard],
        ['ONLINE', effectiveOnline],
      ].filter(([,v]) => moneyPositive(String(v))).map(([method, amount]) => ({ method, amount: String(amount) }));
      const salePayload = {
        lines: cart.map(x => {
          const tracked = isUnitTrackedItem(x);
          const payload: Record<string, unknown> = {
            item_id: x.item_id,
            quantity: x.quantity,
            unit_price: String(x.price),
            discount: String(x.discount),
            warranty_type: x.warranty_override?.warranty_type || null,
            warranty_duration_value: x.warranty_override?.duration_value || null,
            warranty_custom_rule: x.warranty_override?.custom_rule || null,
          };
          if (tracked) payload.serialized_unit_id = x.serialized_unit_id || null;
          if (tracked && isAdmin && x.unit_is_fifo_next === false && x.unit_override) {
            payload.admin_override = true;
            payload.override_reason = String(x.unit_override_reason || '').trim();
          }
          return payload;
        }),
        payments,
        credit_sale: saleCredit,
        customer_id: customer || null,
        document_type: saleDoc,
        manual_invoice_ref: saleDoc === 'MANUAL' ? manualRef.trim() : null,
        sale_datetime: isAdmin && saleDateTime ? new Date(saleDateTime).toISOString() : null,
        cash_received: effectiveCash || null,
        idempotency_key: saleKey,
        admin_discount_approval_id: approvalId.trim() || null,
      };
      try {
        const result = await api<any>('/sales', { method: 'POST', body: JSON.stringify(salePayload) });
        setLast(result);
        notifyCashChanged();
        setCart([]);
        resetPaymentState();
        resetBillDiscount();
        setManualRef('');
        setSaleDateTime('');
        setApprovalId('');
        setPendingApproval(null);
        clearCustomer();
        setSaleKey(crypto.randomUUID());
        setDoc(getDefaultDocType());
        if (posPrefs.invoice_auto_print && saleDoc === 'SYSTEM_PRINTED' && !saleCredit) {
          // Fetch the current default 80mm template at print time so admin edits
          // apply without restarting the app. Falls back to cache/built-in.
          const printTemplate = await loadDefaultTemplate('80mm');
          setInvoiceTemplate(printTemplate);
          const printed = await writeReceipt(result, shop, fullShop, printTemplate);
          if (!printed) {
            globalToast.error('Auto-print was blocked or failed. Use Reprint Receipt to print manually.');
          }
        }
      } catch(e) {
        const msg = (e as Error).message;
        if (msg.includes('Admin approval required')) {
          try {
            const approval = await api<any>('/sales/discount-approval', { method: 'POST', body: JSON.stringify(salePayload) });
            setPendingApproval(approval);
            setApprovalId(approval.approval_id);
            onError(`Discount approval requested: ${approval.approval_action_id}. After Admin approves it, retry the sale using the approval ID below.`);
          } catch (approvalErr) {
            const approvalMsg = (approvalErr as Error).message || '';
            onError(approvalMsg ? `${msg} (${approvalMsg})` : msg);
          }
        } else throw e;
      }
    } catch(e) {
      onError((e as Error).message);
    } finally {
      checkoutGuardRef.current = false;
      setBusy(false);
    }
  }

  function handleCompleteSale() {
    if (busy || checkoutGuardRef.current) return;
    void checkout();
  }

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Customer picker and other modals own their own keyboard handling.
      if (document.querySelector('.modal-overlay')) return;
      const target = e.target as HTMLElement | null;
      const isInput = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        focusPreferredPayment();
        return;
      }
      if (e.key === 'Escape') {
        if (searchInputRef.current && target === searchInputRef.current) {
          setQ('');
          searchInputRef.current.blur();
          return;
        }
        if (isInput && target) {
          (target as HTMLInputElement).blur();
          return;
        }
        if (cartRef.current.length > 0) {
          if (window.confirm('Clear cart?')) {
            clearCartAndTotals();
          }
        }
        return;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const cartEmpty = cart.length === 0;
  const discountExceedsSubtotal = Number(totalDiscount) > Number(grossSubtotal) + 0.009;
  const effectiveDiscountPct = Number(grossSubtotal) > 0 ? (Number(totalDiscount) / Number(grossSubtotal)) * 100 : 0;
  const discountExceedsLimit = !isAdmin && liveDiscountLimit !== null && Number(totalDiscount) > 0 && effectiveDiscountPct > liveDiscountLimit + 0.0001;
  const showCashReceived = splitMode || paymentMethod === 'CASH';

  return (
    <section className="sales-layout">
      <div className="sales-top">
        {toast && <div className="sales-success">{toast}</div>}
        {last && (
          <div className="sales-success sales-last-sale">
            <span>Completed: {last.invoice_no} · Rs. {money(last.grand_total)}{last.negative_stock ? ' · Negative stock warning' : ''}</span>
            <button type="button" className="btn-secondary btn-sm sales-print-btn" onClick={() => printReceipt(last, shop)}>
              Print Receipt
            </button>
          </div>
        )}
        <div className="sales-search-box">
          <Icon name="search" size={18} className="sales-search-icon" />
          <input
            ref={searchInputRef}
            value={q}
            onChange={e => setQ(e.target.value)}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestOpen}
            aria-controls="pos-search-suggestions"
            onBlur={() => window.setTimeout(() => {
              if (document.activeElement !== searchInputRef.current) closeSuggestions();
            }, 120)}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                if (suggestOpen && suggestions.length > 0) {
                  e.preventDefault();
                  setHighlightIndex(i => (i + 1) % suggestions.length);
                }
                return;
              }
              if (e.key === 'ArrowUp') {
                if (suggestOpen && suggestions.length > 0) {
                  e.preventDefault();
                  setHighlightIndex(i => (i <= 0 ? suggestions.length - 1 : i - 1));
                }
                return;
              }
              if (e.key === 'Escape') {
                if (suggestOpen) {
                  e.preventDefault();
                  e.stopPropagation();
                  closeSuggestions();
                }
                return;
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                if (suggestOpen && highlightIndex >= 0 && suggestions[highlightIndex]) {
                  chooseSuggestion(suggestions[highlightIndex]);
                  return;
                }
                if (q.trim() === '') {
                  focusPreferredPayment();
                } else {
                  void smartSearch();
                }
              }
            }}
            placeholder="Scan barcode / IMEI or search items…"
          />
          <span className="kbd-hint">F2</span>
          {suggestOpen && q.trim() !== '' && (
            <div
              id="pos-search-suggestions"
              className="sales-suggest"
              role="listbox"
              aria-label="Item suggestions"
            >
              {suggestions.length === 0
                ? <div className="sales-suggest-empty">No matching items</div>
                : suggestions.map((i, idx) => (
                    <button
                      key={i.item_id}
                      type="button"
                      role="option"
                      aria-selected={idx === highlightIndex}
                      className={`sales-suggest-item${idx === highlightIndex ? ' highlighted' : ''}`}
                      onMouseDown={e => e.preventDefault()}
                      onMouseEnter={() => setHighlightIndex(idx)}
                      onClick={() => chooseSuggestion(i)}
                    >
                      <span className="sales-suggest-main">
                        <b>{i.description}</b>
                        <small>{i.item_code}{i.brand ? ` · ${i.brand}` : ''}{i.model ? ` ${i.model}` : ''}</small>
                      </span>
                      <span className="sales-suggest-meta">
                        <b>{i.sale_price == null ? 'No price' : `Rs. ${money(i.sale_price)}`}</b>
                        <small>Stock {i.stock}</small>
                      </span>
                    </button>
                  ))}
            </div>
          )}
        </div>
        <div className="sales-meta-strip">
          <div className="sales-kbd-bar">
            <span><kbd>F2</kbd> Search · <kbd>F4</kbd> Payment · <kbd>Enter</kbd> Add / Complete · <kbd>Esc</kbd> Clear cart</span>
          </div>
        </div>
        {recentItems.length > 0 && (
          <div className="sales-recent">
            <span className="sales-recent-label">Recent:</span>
            {recentItems.map(r => (
              <button
                key={r.item_id}
                type="button"
                className="recent-item"
                onClick={() => addItemWithFocus(r)}
                title={r.description}
              >
                <b>{r.item_code}</b> · {r.description.slice(0, 20)}
              </button>
            ))}
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => { saveRecent([]); setRecentItems([]); }}
            >Clear</button>
          </div>
        )}
        {items.length > 0 && (
          <div className="sales-product-grid">
            {items.map(i => (
              <button key={i.item_id} type="button" className="sales-product-card" onClick={() => addItemWithFocus(i)}>
                <span className="code">{i.item_code}</span>
                <span className="desc">{i.description}</span>
                <span className="meta">Stock {i.stock} · Rs. {i.sale_price ?? 'Type price'}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="sales-workspace">
        <div className="sales-panel sales-cart-panel">
          <div className="sales-panel-header">
            <h2>CART <span className="sales-cart-count">({cart.length} {cart.length === 1 ? 'item' : 'items'})</span></h2>
            <div className="sales-cart-header-actions">
              {canAddItem && (
                <button type="button" className="btn-secondary btn-sm" onClick={() => onNavigate('Items')}>
                  + Add Item
                </button>
              )}
              <button
                type="button"
                className="btn-ghost btn-sm sales-clear-btn"
                disabled={cartEmpty || busy}
                onClick={clearCartAndTotals}
              >Clear</button>
            </div>
          </div>

          <div className="sales-customer-bar">
            <span className="sales-customer-identity">
              <Icon name="user" size={16} className="sales-customer-icon" />
              {selectedCustomer ? (
                <span className="sales-customer-chip">
                  <b className="sales-customer-name">{customerDisplay(selectedCustomer)}</b>
                  <button
                    type="button"
                    className="sales-customer-clear"
                    onClick={clearCustomer}
                    aria-label="Remove customer from sale"
                    title="Reset to Walk-in Customer"
                  ><Icon name="close-x" size={14} /></button>
                </span>
              ) : (
                <span className="sales-customer-walkin">Walk-in Customer</span>
              )}
            </span>
            <span className="sales-customer-actions">
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => openCustomerPicker('search')}
              >Change Customer</button>
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => openCustomerPicker('new')}
              >+ New Customer</button>
            </span>
          </div>

          {cartEmpty ? (
            <div className="sales-cart-empty">
              <span className="sales-cart-empty-icon" aria-hidden="true"><NavIcon name="Sales" /></span>
              <b>Cart is empty</b>
              <span>Add items to start</span>
            </div>
          ) : (
            <div className="sales-cart-table-wrap">
              <table className="sales-cart-table">
                <thead>
                  <tr>
                    <th className="col-num">#</th>
                    <th className="col-item">Item</th>
                    <th className="col-qty">Qty</th>
                    <th className="col-price">Price</th>
                    <th className="col-actions" aria-label="Remove" />
                  </tr>
                </thead>
                <tbody>
                  {cart.map((x, idx) => {
                    const lineTotal = moneySub(moneyTimesQty(x.price, x.quantity), x.discount);
                    return (
                      <tr className="sales-cart-row" key={x.line_id}>
                        <td className="col-num">{idx + 1}</td>
                        <td className="col-item">
                          <div className="line-name">{x.description}</div>
                          <div className="line-meta">
                            <span>{x.item_code}</span>
                            {Number(x.discount) > 0 && <span className="line-disc-badge">Disc. Rs. {money(x.discount)}</span>}
                          </div>
                          {isUnitTrackedItem(x) && (
                            <div className={`line-serial ${x.serialized_unit_id ? '' : 'missing'}`}>
                              {x.serialized_unit_id ? (
                                <>
                                  <span className="unit-code-chip">
                                    {trackingMethodOf(x) === 'IMEI' ? `IMEI: ${x.serial_number}` : x.serial_number}
                                  </span>
                                  <button type="button" className="btn-ghost btn-sm line-unit-action" onClick={() => setUnitPickerLineId(x.line_id)}>Replace</button>
                                  <button type="button" className="btn-ghost btn-sm line-unit-action" onClick={() => clearLineUnit(x.line_id)}>Remove</button>
                                </>
                              ) : (
                                <>
                                  <span><Icon name="warning-triangle" size={14} /> {trackingMethodOf(x) === 'IMEI' ? 'IMEI required — scan now' : 'Unit required'}</span>
                                  <button type="button" className="btn-secondary btn-sm line-unit-action" onClick={() => setUnitPickerLineId(x.line_id)}>Select Unit</button>
                                </>
                              )}
                            </div>
                          )}
                          {isUnitTrackedItem(x) && x.serialized_unit_id && x.unit_is_fifo_next === false && (
                            <div className="unit-fifo-warning" role="alert">
                              <div><Icon name="warning-triangle" size={14} /> This unit is not the FIFO-next unit.</div>
                              {isAdmin ? (
                                <div className="unit-override-controls">
                                  <label className="check">
                                    <input
                                      type="checkbox"
                                      checked={!!x.unit_override}
                                      onChange={e => patchUnitOverride(x.line_id, { unit_override: e.target.checked })}
                                    />
                                    Continue with override
                                  </label>
                                  {x.unit_override && (
                                    <input
                                      aria-label="Override reason"
                                      placeholder="Override reason"
                                      value={x.unit_override_reason || ''}
                                      onChange={e => patchUnitOverride(x.line_id, { unit_override_reason: e.target.value })}
                                    />
                                  )}
                                </div>
                              ) : (
                                <button type="button" className="btn-secondary btn-sm" onClick={() => setUnitPickerLineId(x.line_id)}>
                                  Select FIFO-next unit instead
                                </button>
                              )}
                            </div>
                          )}
                          <div className="line-warranty-row">
                            <label>
                              <span>Warranty</span>
                              <select
                                aria-label={`Warranty for ${x.description}`}
                                value={x.warranty_override?.warranty_type || 'DEFAULT'}
                                onChange={e => setWarrantyOverride(x.line_id, e.target.value)}
                              >
                                <option value="DEFAULT">Default</option>
                                <option value="NONE">None</option>
                                <option value="DAYS">Days</option>
                                <option value="MONTHS">Months</option>
                                <option value="CHECKING ONLY">Checking Only</option>
                                <option value="CUSTOM">Custom</option>
                              </select>
                            </label>
                            {(x.warranty_override?.warranty_type === 'DAYS' || x.warranty_override?.warranty_type === 'MONTHS') && (
                              <input
                                type="number"
                                min="1"
                                step="1"
                                aria-label={`Warranty duration for ${x.description}`}
                                placeholder="Duration"
                                className="line-warranty-duration"
                                value={x.warranty_override?.duration_value || ''}
                                onChange={e => setCart(c => c.map(y => y.line_id === x.line_id ? { ...y, warranty_override: { ...y.warranty_override!, duration_value: Number(e.target.value) || null } } : y))}
                                onWheel={(e) => e.currentTarget.blur()}
                              />
                            )}
                            {x.warranty_override?.warranty_type === 'CUSTOM' && (
                              <input
                                type="text"
                                aria-label={`Warranty rule for ${x.description}`}
                                placeholder="e.g. 45 DAYS"
                                className="line-warranty-rule"
                                value={x.warranty_override?.custom_rule || ''}
                                onChange={e => setCart(c => c.map(y => y.line_id === x.line_id ? { ...y, warranty_override: { ...y.warranty_override!, custom_rule: e.target.value } } : y))}
                              />
                            )}
                          </div>
                        </td>
                        <td className="col-qty">
                          <input
                            id={`qty-${x.line_id}`}
                            type="number"
                            min="1"
                            step="1"
                            aria-label={`Quantity for ${x.description}`}
                            className="cart-cell-input cart-qty-input"
                            value={formatQty(x.quantity)}
                            disabled={isUnitTrackedItem(x)}
                            onChange={e => {
                              const raw = e.target.value;
                              if (raw === '') { edit(x.line_id, 'quantity', '1'); return; }
                              const n = parseInt(raw, 10);
                              if (!Number.isFinite(n) || n < 1) { edit(x.line_id, 'quantity', '1'); return; }
                              edit(x.line_id, 'quantity', String(n));
                            }}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); searchInputRef.current?.focus(); } }}
                            onWheel={e => e.currentTarget.blur()}
                          />
                        </td>
                        <td className="col-price">
                          <input
                            type="number"
                            min="0"
                            step=".01"
                            aria-label={`Unit price for ${x.description}`}
                            className="cart-cell-input cart-price-input"
                            value={x.price}
                            onChange={e => edit(x.line_id, 'price', e.target.value)}
                            onWheel={(e) => e.currentTarget.blur()}
                          />
                          <div className="line-total">Rs. {money(lineTotal)}</div>
                        </td>
                        <td className="col-actions">
                          <button
                            type="button"
                            className="line-remove"
                            aria-label={`Remove ${x.description}`}
                            onClick={() => removeCartLine(x.line_id)}
                          ><Icon name="close-x" size={14} /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="sales-panel sales-payment-panel">
          <div className="sales-panel-header">
            <h3>PAYMENT</h3>
          </div>

          <div className={`sales-totals sales-payment-summary${cartEmpty ? ' is-disabled' : ''}`}>
            <div className="subtotal-row">
              <span>Subtotal</span>
              <span className="tabular">Rs. {money(grossSubtotal)}</span>
            </div>

            <div className="sales-discount-block">
              <label htmlFor="pos-bill-discount-rs" className="sales-discount-label">Discount</label>
              {posPrefs.default_discount_method === 'BOTH' ? (
                <div className="sales-discount-both">
                  <div className="sales-discount-input-group">
                    <span className="sales-discount-prefix">Rs</span>
                    <input
                      id="pos-bill-discount-rs"
                      type="text"
                      inputMode="decimal"
                      disabled={cartEmpty || busy}
                      value={billDiscountRs}
                      onChange={e => handleBillDiscountRsChange(e.target.value)}
                      placeholder="0.00"
                    />
                  </div>
                  <div className="sales-discount-input-group">
                    <input
                      id="pos-bill-discount-pct"
                      type="text"
                      inputMode="decimal"
                      aria-label="Discount percentage"
                      disabled={cartEmpty || busy}
                      value={billDiscountPct}
                      onChange={e => handleBillDiscountPctChange(e.target.value)}
                      placeholder="0"
                    />
                    <span className="sales-discount-prefix">%</span>
                  </div>
                </div>
              ) : (
                <>
                  <div className="sales-discount-input-group">
                    {billDiscountMode === 'RS' && <span className="sales-discount-prefix">Rs</span>}
                    <input
                      id="pos-bill-discount-rs"
                      type="text"
                      inputMode="decimal"
                      aria-label={billDiscountMode === 'PERCENT' ? 'Discount percentage' : 'Discount amount'}
                      disabled={cartEmpty || busy}
                      value={billDiscountMode === 'PERCENT' ? billDiscountPct : billDiscountRs}
                      onChange={e => billDiscountMode === 'PERCENT'
                        ? handleBillDiscountPctChange(e.target.value)
                        : handleBillDiscountRsChange(e.target.value)}
                      placeholder={billDiscountMode === 'PERCENT' ? '0' : '0.00'}
                    />
                    {billDiscountMode === 'PERCENT' && <span className="sales-discount-prefix">%</span>}
                  </div>
                  <div className="sales-discount-modes" role="radiogroup" aria-label="Discount mode">
                    <label className={`sales-mode-radio${billDiscountMode === 'RS' ? ' is-active' : ''}`}>
                      <input
                        type="radio"
                        name="pos-discount-mode"
                        value="RS"
                        checked={billDiscountMode === 'RS'}
                        disabled={cartEmpty || busy}
                        onChange={() => handleDiscountModeChange('RS')}
                      />
                      <span>Rs</span>
                    </label>
                    <label className={`sales-mode-radio${billDiscountMode === 'PERCENT' ? ' is-active' : ''}`}>
                      <input
                        type="radio"
                        name="pos-discount-mode"
                        value="PERCENT"
                        checked={billDiscountMode === 'PERCENT'}
                        disabled={cartEmpty || busy}
                        onChange={() => handleDiscountModeChange('PERCENT')}
                      />
                      <span>%</span>
                    </label>
                  </div>
                </>
              )}
              {discountExceedsSubtotal && (
                <small className="field-error">Discount cannot exceed subtotal.</small>
              )}
              {!discountExceedsSubtotal && discountExceedsLimit && (
                <small className="field-error" role="alert">
                  Exceeds your {liveDiscountLimit}% discount limit — Admin approval required.
                </small>
              )}
              {!isAdmin && liveDiscountLimit !== null && !discountExceedsSubtotal && !discountExceedsLimit && (
                <small className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                  Your discount limit: {liveDiscountLimit}%
                </small>
              )}
            </div>

            <div className="total-row">
              <span>TOTAL</span>
              <span className="amount">Rs. {money(total)}</span>
            </div>
          </div>

          <div className={`sales-method-section${cartEmpty ? ' is-disabled' : ''}`}>
            <div className="sales-section-label">Payment method</div>
            <div className="sales-method-radios" role="radiogroup" aria-label="Payment method">
              {(['CASH', 'CARD', 'ONLINE'] as PaymentMethodPref[]).map((method) => {
                const label = method === 'CASH' ? 'Cash' : method === 'CARD' ? 'Card' : 'Online';
                const icon = method === 'CASH' ? 'cash' : method === 'CARD' ? 'card' : 'bank';
                const active = !splitMode && paymentMethod === method;
                const isDefault = defaultPaymentMethod === method;
                return (
                  <label
                    key={method}
                    className={`sales-method-option${active ? ' is-active' : ''}${isDefault ? ' is-default' : ''}`}
                  >
                    <input
                      type="radio"
                      name="pos-payment-method"
                      value={method}
                      checked={active}
                      disabled={cartEmpty || busy}
                      onChange={() => handleSelectPaymentMethod(method)}
                    />
                    <Icon name={icon} size={15} />
                    <span>{label}</span>
                  </label>
                );
              })}
            </div>
            <button
              type="button"
              className="btn-ghost btn-sm sales-split-toggle"
              disabled={cartEmpty || busy}
              onClick={toggleSplitMode}
            >
              {splitMode ? 'Single Payment' : '+ Split Payment'}
            </button>
          </div>

          {!splitMode && showCashReceived && (
            <div className={`payment-method sales-cash-box${Number(cash) > 0 ? ' active' : ''}${defaultPaymentMethod === 'CASH' ? ' is-default' : ''}`}>
              <div className="sales-cash-label-row">
                <label htmlFor="pos-cash-received"><Icon name="cash" size={15} /> Cash received <span>Rs.</span></label>
                <button
                  type="button"
                  className="btn-secondary btn-sm sales-exact-btn"
                  disabled={cartEmpty || busy || Number(total) <= 0}
                  onClick={() => setCash(Number(total).toFixed(2))}
                  title="Fill exact bill total"
                >
                  Exact
                </button>
              </div>
              <input
                id="pos-cash-received"
                ref={cashInputRef}
                type="text"
                inputMode="decimal"
                disabled={cartEmpty || busy}
                value={cash}
                onChange={e => { const v = e.target.value; if (v === '' || moneyInputPattern.test(v)) setCash(v); }}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCompleteSale(); } }}
                placeholder="0.00"
              />
              <div className="sales-change-row">
                <span>Change</span>
                <b className={`sales-change-amount${changeDue > 0 ? ' is-positive' : ''}`}>Rs. {money(changeDue.toFixed(2))}</b>
              </div>
            </div>
          )}

          {splitMode && (
            <div className="sales-split-rows">
              <div className={`payment-method${Number(cash) > 0 ? ' active' : ''}${defaultPaymentMethod === 'CASH' ? ' is-default' : ''}`}>
                <label htmlFor="pos-split-cash"><Icon name="cash" size={15} /> Cash <span>Rs.</span></label>
                <input
                  id="pos-split-cash"
                  ref={cashInputRef}
                  type="text"
                  inputMode="decimal"
                  disabled={cartEmpty || busy}
                  value={cash}
                  onChange={e => { const v = e.target.value; if (v === '' || moneyInputPattern.test(v)) setCash(v); }}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCompleteSale(); } }}
                  placeholder="0.00"
                />
              </div>
              <div className={`payment-method${Number(card) > 0 ? ' active' : ''}${defaultPaymentMethod === 'CARD' ? ' is-default' : ''}`}>
                <label htmlFor="pos-split-card"><Icon name="card" size={15} /> Card <span>Rs.</span></label>
                <input
                  id="pos-split-card"
                  ref={cardInputRef}
                  type="text"
                  inputMode="decimal"
                  disabled={cartEmpty || busy}
                  value={card}
                  onChange={e => { const v = e.target.value; if (v === '' || moneyInputPattern.test(v)) setCard(v); }}
                  placeholder="0.00"
                />
              </div>
              <div className={`payment-method${Number(online) > 0 ? ' active' : ''}${defaultPaymentMethod === 'ONLINE' ? ' is-default' : ''}`}>
                <label htmlFor="pos-split-online"><Icon name="bank" size={15} /> Online <span>Rs.</span></label>
                <input
                  id="pos-split-online"
                  ref={onlineInputRef}
                  type="text"
                  inputMode="decimal"
                  disabled={cartEmpty || busy}
                  value={online}
                  onChange={e => { const v = e.target.value; if (v === '' || moneyInputPattern.test(v)) setOnline(v); }}
                  placeholder="0.00"
                />
              </div>
              {Number(cash) > 0 && changeDue > 0 && (
                <div className="sales-change-due">
                  <span>Change</span>
                  <span className="amount">Rs. {money(changeDue.toFixed(2))}</span>
                </div>
              )}
            </div>
          )}

          {!cartEmpty && (splitMode || paymentMethod === 'CASH') && (
            <div className={`sales-paid-status ${isFullyPaid ? 'complete' : ''}`}>
              <span>{isFullyPaid ? <><Icon name="success-check" size={14} /> Paid in full</> : 'Remaining'}</span>
              <span>Rs. {money((isFullyPaid ? totalPaid : remaining).toFixed(2))} / Rs. {money(total)}</span>
            </div>
          )}

          {isAdmin && (
            <div className="sales-admin-controls">
              <label className="sales-admin-check">
                <input
                  type="checkbox"
                  checked={credit}
                  disabled={cartEmpty || busy}
                  onChange={e => { setCredit(e.target.checked); if (e.target.checked && !customer) openCustomerPicker('search'); }}
                />
                Credit Sale
              </label>
              <label className="sales-admin-check">
                <input
                  type="checkbox"
                  checked={!!saleDateTime}
                  disabled={cartEmpty || busy}
                  onChange={e => {
                    if (e.target.checked) {
                      const now = nowServer();
                      const pad = (n:number) => String(n).padStart(2, '0');
                      const local = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
                      setSaleDateTime(local);
                    } else {
                      setSaleDateTime('');
                    }
                  }}
                />
                Backdate sale
              </label>
              {saleDateTime && <input type="datetime-local" value={saleDateTime} disabled={cartEmpty || busy} onChange={e => setSaleDateTime(e.target.value)} />}
            </div>
          )}

          {credit && (
            <div className="sales-credit-box">
              {!customer && <p className="muted" style={{ margin: 0 }}>Credit sale requires a customer. Click “Change Customer” to select one.</p>}
              {customer && (
                <div className="button-row">
                  <button type="button" className="btn-secondary btn-sm" onClick={loadCustomerHistory}>Customer History</button>
                  {customerHistory && <button type="button" className="btn-ghost btn-sm" onClick={() => setCustomerHistory(null)}>Hide</button>}
                </div>
              )}
              {customerHistory && (
                <div className="sales-credit-history">
                  <b>{customerHistory.customer?.name || formatPhoneDisplay(customerHistory.customer?.contact_no) || 'Customer'}</b>
                  <span>Sales: {customerHistory.sales?.length || 0} · Repairs: {customerHistory.repairs?.length || 0} · Warranty: {customerHistory.warranty_claims?.length || 0}</span>
                </div>
              )}
              {isAdmin && customer && (
                <div className="sales-credit-settle">
                  <input type="text" inputMode="decimal" placeholder="Settlement amount" value={settleAmount} onChange={e => { const v = e.target.value; if (v === '' || moneyInputPattern.test(v)) setSettleAmount(v); }} />
                  <select value={settleMethod} onChange={e => setSettleMethod(e.target.value)}>
                    <option>CASH</option>
                    <option>CARD</option>
                    <option>ONLINE</option>
                  </select>
                  <button type="button" className="btn-primary btn-sm" disabled={!customer || !settleAmount} onClick={async () => {
                    try {
                      const r = await api<any>('/settlements', { method: 'POST', body: JSON.stringify({ idempotency_key: settlementKey, customer_id: customer, amount: settleAmount, payment_method: settleMethod }) });
                      notifyCashChanged();
                      setSettleAmount('');
                      setSettlementKey(crypto.randomUUID());
                      alert(`Settlement ${r.proof_no} recorded · Remaining Rs. ${money(r.remaining_outstanding)}`);
                      await api(`/documents/SETTLEMENT/${r.settlement_id}/reprint`, { method: 'POST' });
                    } catch (e) { onError((e as Error).message); }
                  }}>Settle</button>
                </div>
              )}
            </div>
          )}

          <div className="sales-doc-row">
            <select value={doc} disabled={cartEmpty || busy} onChange={e => setDoc(e.target.value as DocType)} aria-label="Receipt document type">
              <option value="SYSTEM_PRINTED">Thermal Receipt</option>
              <option value="MANUAL">Manual Invoice</option>
              <option value="NO_PRINT">No Print</option>
            </select>
            {doc === 'MANUAL' && (
              <input
                placeholder="Handwritten invoice reference"
                value={manualRef}
                disabled={cartEmpty || busy}
                onChange={e => setManualRef(e.target.value)}
              />
            )}
          </div>

          {pendingApproval && (
            <div className="approval-box">
              <b>Discount approval</b>
              <span>Request: {pendingApproval.approval_action_id}</span>
              <label>Approved approval ID<input value={approvalId} onChange={e => setApprovalId(e.target.value)} placeholder="Paste approved approval_id" /></label>
              <small>Do not reuse an approval for a different sale. The backend validates the approved request.</small>
            </div>
          )}

          <div className="sales-payment-actions">
            <button
              type="button"
              className="sales-complete-btn btn-primary btn-lg"
              disabled={cartEmpty || busy || discountExceedsSubtotal || (credit && !customer) || (!credit && !isFullyPaid)}
              onClick={handleCompleteSale}
            >
              <span>{busy ? 'Processing…' : credit ? 'COMPLETE CREDIT SALE' : 'COMPLETE SALE'}</span>
              {!busy && <span className="sales-complete-hint"><kbd>Enter</kbd></span>}
            </button>
            {canHoldSale && !cartEmpty && (
              <button
                type="button"
                className="btn-secondary btn-md sales-hold-btn"
                disabled={busy}
                onClick={() => void holdSale()}
              >
                Hold Sale
              </button>
            )}
            {canHoldSale && (
              <button
                type="button"
                className="btn-ghost btn-md sales-held-btn"
                onClick={() => setHeldOpen(true)}
              >
                Held ({heldCount})
              </button>
            )}
          </div>
        </div>
      </div>

      {pickerOpen && (
        <CustomerPickerModal
          selectedCustomerId={customer || null}
          initialView={pickerMode}
          onSelect={(picked) => {
            if (!picked) {
              clearCustomer();
            } else {
              setCustomer(picked.customer_id);
              setSelectedCustomer(picked);
            }
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
      {unitPickerLineId && (() => {
        const line = cart.find(item => item.line_id === unitPickerLineId);
        if (!line) return null;
        return (
          <UnitPickerModal
            itemId={line.item_id}
            itemLabel={`${line.item_code} · ${line.description}`}
            isAdmin={isAdmin}
            onSelect={(unit) => applyUnitToLine(line.line_id, unit)}
            onClose={() => setUnitPickerLineId(null)}
            onError={onError}
          />
        );
      })()}
      {heldOpen && canHoldSale && (
        <HeldBillsPanel
          holdType="SALE"
          isAdmin={isAdmin}
          currentHasItems={cart.length > 0}
          replaceMessage="Current cart will be replaced. Continue?"
          onClose={() => setHeldOpen(false)}
          onResumed={applySaleHold}
          onError={onError}
          onChanged={(delta) => {
            if (typeof delta === 'number') setHeldCount(c => Math.max(0, c + delta));
          }}
        />
      )}
    </section>
  );
}


export function ExpensesTab({isAdmin,onError}:{isAdmin:boolean;onError:(x:string)=>void}){
  const [mode,setMode]=useState<'EXPENSE'|'INCOME'>('EXPENSE'),[cats,setCats]=useState<any[]>([]),[category,setCategory]=useState(''),[date,setDate]=useState(today()),[amount,setAmount]=useState(''),[method,setMethod]=useState('CASH'),[description,setDescription]=useState(''),[deductFromDrawer,setDeductFromDrawer]=useState(false),[busy,setBusy]=useState(false),[last,setLast]=useState<any>();
  const [pendingExpenses,setPendingExpenses]=useState<any[]>([]),[pendingIncome,setPendingIncome]=useState<any[]>([]);
  const modal=useModal();
  async function load(){try{const c=await api<any[]>('/admin/expense-categories');setCats(c);if(!category&&c[0])setCategory(c[0].id);if(isAdmin){const [pe,pi]=await Promise.all([api<any[]>('/admin/pending-expenses'),api<any[]>('/admin/pending-other-income')]);setPendingExpenses(pe);setPendingIncome(pi)}}catch(e){onError((e as Error).message)}}
  useEffect(()=>{load()},[]);
  async function reviewExpense(x:any,approve:boolean){try{await api(`/admin/expenses/${x.expense_id}/decision?approve=${approve}&version=${encodeURIComponent(String(x.version??''))}&reason=${encodeURIComponent(approve?'Approved by Admin':'Rejected by Admin')}`,{method:'POST'});await load()}catch(e){onError((e as Error).message)}}
  async function reviewOtherIncome(x:any,approve:boolean){try{await api(`/admin/other-income/${x.other_income_id}/decision?approve=${approve}&version=${encodeURIComponent(String(x.version??''))}&reason=${encodeURIComponent(approve?'Approved by Admin':'Rejected by Admin')}`,{method:'POST'});await load()}catch(e){onError((e as Error).message)}}
  async function addCategory(){
    const name=await modal.prompt({title:'New expense category',message:'Enter a name for the new expense category:',placeholder:'e.g. Rent, Transport, Utilities',confirmText:'Create'});
    if(!name||!name.trim())return;
    try{
      const created=await api<any>('/admin/expense-categories',{method:'POST',body:JSON.stringify({name:name.trim()})});
      setCats(await api<any[]>('/admin/expense-categories'));
      setCategory(created.id);
      toast.success('Expense category created.');
    }catch(e){onError((e as Error).message)}
  }
  const canSubmit=!busy&&!!amount&&(mode!=='EXPENSE'||!!category);
  const drawerHint=method==='CASH'
    ?(mode==='EXPENSE'?'Posts a drawer-out movement when checked.':'Posts a drawer-in movement when checked.')
    :'Available for cash payments only.';
  async function save(){if(!amount)return;setBusy(true);try{const path=mode==='EXPENSE'?'/admin/expenses':'/admin/other-income';const body=mode==='EXPENSE'?{category_id:category,expense_date:date,amount,payment_method:method,description:description||null,deduct_from_drawer:method==='CASH'&&deductFromDrawer}:{income_date:date,amount,payment_method:method,description:description||null,deduct_from_drawer:method==='CASH'&&deductFromDrawer};const r=await api(path,{method:'POST',body:JSON.stringify(body)});setLast({...r,mode});setAmount('');setDescription('');setDeductFromDrawer(false)}catch(e){onError((e as Error).message)}finally{setBusy(false)}}
  return <section className="glass panel expenses-panel">
    <div className="section-head">
      <div>
        <span className="eyebrow">FINANCE</span>
        <h2>Expenses / Other Income</h2>
        <p className="muted">Cashier entries await Admin approval. Toggle drawer deduction only when physical cash changes.</p>
      </div>
      <button type="button" className="btn-secondary btn-sm" onClick={load}>Refresh</button>
    </div>
    <div className="segmented-control expenses-mode-tabs" role="tablist" aria-label="Entry type">
      <button type="button" role="tab" aria-selected={mode==='EXPENSE'} className={mode==='EXPENSE'?'selected':''} onClick={()=>setMode('EXPENSE')}>Expense</button>
      <button type="button" role="tab" aria-selected={mode==='INCOME'} className={mode==='INCOME'?'selected':''} onClick={()=>setMode('INCOME')}>Other Income</button>
    </div>
    <div className="expenses-form">
      {mode==='EXPENSE'&&(
        <div className="expenses-category-field">
          <label htmlFor="expense-category-select">Category</label>
          <div className="category-select-row">
            <select id="expense-category-select" value={category} onChange={e=>setCategory(e.target.value)} aria-label="Expense category">
              <option value="">Select category</option>
              {cats.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {isAdmin&&<button type="button" className="btn-secondary btn-sm" onClick={()=>void addCategory()} title="Create a new expense category">+ New Category</button>}
          </div>
        </div>
      )}
      <div className="expenses-fields-grid">
        <label className="expenses-field">Date
          <input type="date" value={date} onChange={e=>setDate(e.target.value)} aria-label="Entry date"/>
        </label>
        <label className="expenses-field">Amount (Rs.)
          <input {...moneyInputProps(amount, setAmount)} placeholder="0.00" aria-label="Amount"/>
        </label>
        <label className="expenses-field">Payment method
          <select value={method} onChange={e=>setMethod(e.target.value)} aria-label="Payment method"><option>CASH</option><option>CARD</option><option>ONLINE</option></select>
        </label>
        <label className="expenses-field">Description
          <input placeholder="Description / note" value={description} onChange={e=>setDescription(e.target.value)} aria-label="Description"/>
        </label>
      </div>
      <div className="expenses-drawer-row">
        <label className={`expenses-drawer-check${method!=='CASH'?' is-disabled':''}`}>
          <input type="checkbox" checked={deductFromDrawer} disabled={method!=='CASH'} onChange={e=>setDeductFromDrawer(e.target.checked)}/>
          <span>Deduct from Cash Drawer</span>
        </label>
        <span className="expenses-drawer-info" title={drawerHint} aria-label={drawerHint}>
          <Icon name="info-circle" size={14}/>
          <span className="expenses-drawer-hint">{drawerHint}</span>
        </span>
      </div>
      <div className="expenses-submit-row">
        <button type="button" className="btn-primary btn-md" disabled={!canSubmit} onClick={save}>{busy?'Saving…':mode==='EXPENSE'?'Add Expense':'Add Other Income'}</button>
      </div>
    </div>
    {last&&<div className="success-banner">{last.mode==='EXPENSE'?'Expense':'Other income'} saved · {last.status==='PENDING_APPROVAL'?'Pending Admin approval':'Approved'}</div>}
    {isAdmin&&(
      <details style={{marginTop:'var(--space-4)',paddingTop:'var(--space-3)',borderTop:'1px solid var(--line)'}}>
        <summary style={{cursor:'pointer',fontWeight:600}}>Pending Approvals ({pendingExpenses.length+pendingIncome.length})</summary>
        <div style={{marginTop:'var(--space-3)',display:'grid',gap:'var(--space-3)'}}>
          <div>
            <h4>Pending Expense Approvals</h4>
            {pendingExpenses.length===0?<p className="muted">No pending expenses.</p>:pendingExpenses.map(x=><div className="claim-row" key={x.expense_id}><span>{x.expense_date} · Rs. {money(x.amount)} · {x.description||'Expense'}</span><div className="button-row"><button type="button" className="btn-primary btn-sm" onClick={()=>void reviewExpense(x,true)}>Approve</button><button type="button" className="btn-ghost-danger btn-sm" onClick={()=>void reviewExpense(x,false)}>Reject</button></div></div>)}
          </div>
          <div>
            <h4>Pending Other Income Approvals</h4>
            {pendingIncome.length===0?<p className="muted">No pending other income.</p>:pendingIncome.map(x=><div className="claim-row" key={x.other_income_id}><span>{x.income_date} · Rs. {money(x.amount)} · {x.description||'Other income'}</span><div className="button-row"><button type="button" className="btn-primary btn-sm" onClick={()=>void reviewOtherIncome(x,true)}>Approve</button><button type="button" className="btn-ghost-danger btn-sm" onClick={()=>void reviewOtherIncome(x,false)}>Reject</button></div></div>)}
          </div>
        </div>
      </details>
    )}
  </section>;
}

function daySpan(start:string,end:string){const a=Date.parse(start),b=Date.parse(end);if(Number.isNaN(a)||Number.isNaN(b))return 0;return Math.floor((b-a)/86400000)+1}

export function ReportsTab({isAdmin,onError}:{isAdmin:boolean,onError:(x:string)=>void}){
 const [d,setD]=useState<any>(),[comparison,setComparison]=useState<any>(),[summary,setSummary]=useState<any>(),[drawerDays,setDrawerDays]=useState<any[]>([]),[cashiers,setCashiers]=useState<any[]>([]),[rows,setRows]=useState<any[]>([]),[start,setStart]=useState(()=>today().slice(0,7)+'-01'),[end,setEnd]=useState(today()),[reportType,setReportType]=useState('sales'),[loading,setLoading]=useState(false),[reportView,setReportView]=useState<'standard'|'custom'|'audit'>('standard');
 const ledgerType=reportType==='profit'||reportType==='cash-flow'||reportType==='cash-in-hands'||reportType==='cash-drawer';
 const span=daySpan(start,end);
 // G1/G2 — the picker and the server agree: both dates required, start first, max 366 days.
 const rangeError=!start||!end?'Choose both dates':end<start?'End date must be on or after the start date':span>366?'Date range cannot exceed 366 days':'';
 async function load(){
  if(rangeError){onError(rangeError);return}
  try{
   setLoading(true);const range={start,end};
   setRows([]);setComparison(undefined);setSummary(undefined);setDrawerDays([]);setCashiers([]);setD(undefined);
   if(ledgerType){
    setSummary(await api(`/ledger/summary?from=${encodeURIComponent(start)}&to=${encodeURIComponent(end)}`));
    if(reportType==='cash-drawer')setDrawerDays(await api<any[]>(`/ledger/drawer-days?from=${encodeURIComponent(start)}&to=${encodeURIComponent(end)}`));
   }else if(reportType==='sales'){
    const [summaryData,comparisonData,salesRows]=await Promise.all([
     api('/reports/sales-summary',{method:'POST',body:JSON.stringify(range)}),
     api('/reports/comparison',{method:'POST',body:JSON.stringify(range)}),
     api<any[]>('/reports/sales',{method:'POST',body:JSON.stringify(range)}),
    ]);
    setD(summaryData);setComparison(comparisonData);setRows(salesRows);
    if(isAdmin)setCashiers(await api('/reports/cashiers',{method:'POST',body:JSON.stringify(range)}));
   }else if(reportType==='stock'){setRows(await api<any[]>('/inventory/summary'))}
   else{const path=reportType==='purchases'?'/reports/purchases':reportType==='repairs'?'/reports/repairs':reportType==='warranty'?'/reports/warranty':'/reports/cash-drawer';setRows(await api(path,{method:'POST',body:JSON.stringify(range)}))}
  }catch(e){onError((e as Error).message)}finally{setLoading(false)}
 }
 // E6 — load the default month-to-date range when the tab opens (no silent empty report).
 useEffect(()=>{void load();},[]);
 async function exportReport(fmt:'xlsx'|'pdf'){
  if(rangeError){onError(rangeError);return}
  try{const b=await apiBlob(`/reports/export/${reportType}/${fmt}`,{method:'POST',body:JSON.stringify({start,end})});await saveBlob(`lovely-tech-${reportType}-${start}-to-${end}.${fmt}`,b,filterForExtension(fmt))}catch(e){onError((e as Error).message)}
 }
 function changeType(value:string){setReportType(value);setRows([]);setSummary(undefined);setDrawerDays([]);setComparison(undefined);setD(undefined);setCashiers([])}
 function preset(kind:string){const now=nowServer();if(kind==='today'){const x=today();setStart(x);setEnd(x)}else if(kind==='yesterday'){now.setDate(now.getDate()-1);const x=todayLocal(now);setStart(x);setEnd(x)}else if(kind==='month'){const x=today();setStart(x.slice(0,7)+'-01');setEnd(x)}else if(kind==='year'){const x=today();setStart(x.slice(0,4)+'-01-01');setEnd(x)}else{now.setMonth(now.getMonth()-1);const x=todayLocal(now);const e=todayLocal(new Date(now.getFullYear(),now.getMonth()+1,0));setStart(x.slice(0,7)+'-01');setEnd(e)}}
 const profitHasData=!!summary&&(Number(summary.profit?.amount)!==0||(summary.profit?.by_day||[]).some((p:any)=>Number(p.amount)!==0));
 const cashHasData=!!summary&&(Number(summary.cash_in_hands?.amount)!==0||(summary.cash_in_hands?.by_day||[]).some((p:any)=>Number(p.amount)!==0));
 const flowHasData=!!summary&&(Number(summary.cash_flow?.total?.in)!==0||Number(summary.cash_flow?.total?.out)!==0);
 const drawerHasData=!!summary&&((summary.cash_drawer?.by_day||[]).length>0||drawerDays.length>0);
 const sessionByDate=new Map<string,any>(drawerDays.map((x:any)=>[String(x.business_date),x]));
 const drawerDates=Array.from(new Set<string>([...(summary?.cash_drawer?.by_day||[]).map((x:any)=>String(x.date)),...drawerDays.map((x:any)=>String(x.business_date))])).sort();
  const drawerRows=drawerDates.map(dateStr=>{
   const line=(summary?.cash_drawer?.by_day||[]).find((x:any)=>String(x.date)===dateStr);
   const session=sessionByDate.get(dateStr);
   return [dateStr,session?`Rs. ${money(session.opening_cash)}`:'—',`Rs. ${money(line?.inflow)}`,`Rs. ${money(line?.outflow)}`,`Rs. ${money(line?.amount)}`,session?`Rs. ${money(session.actual_cash)}`:'—',session?`Rs. ${money(session.difference)}`:'—'];
  });
 return <section className="report-page">
  <div className="glass panel report-view-tabs"><div className="button-row"><button className={reportView==='standard'?'':'ghost'} onClick={()=>setReportView('standard')}>Standard Reports</button>{isAdmin&&<button className={reportView==='custom'?'':'ghost'} onClick={()=>setReportView('custom')}>Custom Reports</button>}{isAdmin&&<button className={reportView==='audit'?'':'ghost'} onClick={()=>setReportView('audit')}>Audit Report</button>}</div></div>
  {reportView==='custom'&&<CustomReports isAdmin={isAdmin} onError={onError}/>}
  {reportView==='audit'&&isAdmin&&<AuditLogPanel onError={onError}/>}
  {reportView==='standard'&&<>
  <div className="glass panel">
   <div className="section-head"><div><h2>Reports</h2><p className="muted">Daily, monthly, yearly/custom-range operational reports with PDF/Excel export.</p></div><div className="button-row"><button disabled={loading||!!rangeError} onClick={load}>{loading?'Loading…':'Load'}</button><select value={reportType} onChange={e=>changeType(e.target.value)}><option value="sales">Sales</option>{isAdmin&&<option value="profit">Profit (Admin)</option>}{isAdmin&&<option value="cash-flow">Cash Flow (Admin)</option>}{isAdmin&&<option value="cash-in-hands">Cash In Hands (Admin)</option>}{isAdmin&&<option value="cash-drawer">Cash Drawer (Admin)</option>}{isAdmin&&<option value="purchases">Purchases (Admin)</option>}<option value="repairs">Repairs</option><option value="warranty">Warranty</option><option value="stock">Stock</option></select><button disabled={loading||!!rangeError} onClick={()=>exportReport('xlsx')}>Excel</button><button disabled={loading||!!rangeError} onClick={()=>exportReport('pdf')}>PDF</button></div></div>
   <div className="report-quick-ranges"><button type="button" className="btn-ghost btn-sm" onClick={()=>preset('today')}>Today</button><button type="button" className="btn-ghost btn-sm" onClick={()=>preset('yesterday')}>Yesterday</button><button type="button" className="btn-ghost btn-sm" onClick={()=>preset('month')}>This Month</button><button type="button" className="btn-ghost btn-sm" onClick={()=>preset('year')}>This Year</button><button type="button" className="btn-ghost btn-sm" onClick={()=>preset('previous')}>Previous Month</button></div>
   <div className="date-row"><input type="date" value={start} max={end||undefined} onChange={e=>setStart(e.target.value)}/><span className="date-sep">to</span><input type="date" value={end} min={start||undefined} onChange={e=>setEnd(e.target.value)}/></div>
   {rangeError&&<p className="field-error">{rangeError}</p>}
   {!isAdmin&&<p className="muted">Profit, cash flow, cash in hands and cash drawer reports are Admin-only.</p>}
  </div>
  {isAdmin&&<ProfitSeparationPanel isAdmin={isAdmin} onError={onError}/>}
  {loading&&<div className="glass panel report-loading"><span className="spinner" aria-label="Loading report"/><span>Loading report…</span></div>}
  {!loading&&reportType==='profit'&&summary&&<>
   <div className="glass panel"><div className="report-grid"><Metric t="Net Profit" v={`Rs. ${money(summary.profit?.amount)}`}/><Metric t="Revenue" v={`Rs. ${money(summary.profit?.breakdown?.revenue)}`}/><Metric t="COGS" v={`Rs. ${money(summary.profit?.breakdown?.cogs)}`}/><Metric t="Expenses" v={`Rs. ${money(summary.profit?.breakdown?.expenses)}`}/><Metric t="Losses" v={`Rs. ${money(summary.profit?.breakdown?.losses)}`}/><Metric t="Other Income" v={`Rs. ${money(summary.profit?.breakdown?.other_income)}`}/></div></div>
   {!profitHasData?<div className="glass panel"><p className="muted">No data for this date range.</p></div>:<>
    <ReportTable title="Profit breakdown" head={['Line','Amount']} rows={[
     ['Revenue',`Rs. ${money(summary.profit?.breakdown?.revenue)}`],
     ['COGS',`Rs. ${money(summary.profit?.breakdown?.cogs)}`],
     ['Expenses',`Rs. ${money(summary.profit?.breakdown?.expenses)}`],
     ['Losses',`Rs. ${money(summary.profit?.breakdown?.losses)}`],
     ['Other Income',`Rs. ${money(summary.profit?.breakdown?.other_income)}`],
     ['Return Charge Income',`Rs. ${money(summary.profit?.breakdown?.return_charge_income)}`],
     ['Revenue Reversal',`Rs. ${money(summary.profit?.breakdown?.revenue_reversal)}`],
     ['COGS Reversal',`Rs. ${money(summary.profit?.breakdown?.cogs_reversal)}`],
     ['Expense Reversal',`Rs. ${money(summary.profit?.breakdown?.expense_reversal)}`],
     ['Net Profit',`Rs. ${money(summary.profit?.amount)}`],
    ]}/>
    <DailyBarChart title="Daily profit" points={summary.profit?.by_day||[]}/>
   </>}
  </>}
  {!loading&&reportType==='cash-flow'&&summary&&<>
   <div className="glass panel"><div className="report-grid"><Metric t="Total In" v={`Rs. ${money(summary.cash_flow?.total?.in)}`}/><Metric t="Total Out" v={`Rs. ${money(summary.cash_flow?.total?.out)}`}/><Metric t="Net Cash Flow" v={`Rs. ${money(summary.cash_flow?.total?.net)}`}/></div></div>
   {!flowHasData?<div className="glass panel"><p className="muted">No data for this date range.</p></div>:<ReportTable title="Cash Flow by payment method" head={['Method','In','Out','Net']} rows={[
    ['Cash',`Rs. ${money(summary.cash_flow?.cash?.in)}`,`Rs. ${money(summary.cash_flow?.cash?.out)}`,`Rs. ${money(summary.cash_flow?.cash?.net)}`],
    ['Card',`Rs. ${money(summary.cash_flow?.card?.in)}`,`Rs. ${money(summary.cash_flow?.card?.out)}`,`Rs. ${money(summary.cash_flow?.card?.net)}`],
    ['Online',`Rs. ${money(summary.cash_flow?.online?.in)}`,`Rs. ${money(summary.cash_flow?.online?.out)}`,`Rs. ${money(summary.cash_flow?.online?.net)}`],
    ['Total',`Rs. ${money(summary.cash_flow?.total?.in)}`,`Rs. ${money(summary.cash_flow?.total?.out)}`,`Rs. ${money(summary.cash_flow?.total?.net)}`],
   ]}/>}
  </>}
  {!loading&&reportType==='cash-in-hands'&&summary&&<>
   <div className="glass panel"><div className="report-grid"><Metric t="Cash In Hands" v={`Rs. ${money(summary.cash_in_hands?.amount)}`}/><Metric t="Cash In" v={`Rs. ${money(summary.cash_in_hands?.breakdown?.cash_in)}`}/><Metric t="Non-Cash In" v={`Rs. ${money(summary.cash_in_hands?.breakdown?.non_cash_in)}`}/><Metric t="Cash Out" v={`Rs. ${money(summary.cash_in_hands?.breakdown?.cash_out)}`}/><Metric t="Non-Cash Out" v={`Rs. ${money(summary.cash_in_hands?.breakdown?.non_cash_out)}`}/></div></div>
   {!cashHasData?<div className="glass panel"><p className="muted">No data for this date range.</p></div>:<>
    <ReportTable title="Cash In Hands breakdown" head={['Line','Amount']} rows={[
     ['Cash In',`Rs. ${money(summary.cash_in_hands?.breakdown?.cash_in)}`],
     ['Non-Cash In',`Rs. ${money(summary.cash_in_hands?.breakdown?.non_cash_in)}`],
     ['Cash Out',`Rs. ${money(summary.cash_in_hands?.breakdown?.cash_out)}`],
     ['Non-Cash Out',`Rs. ${money(summary.cash_in_hands?.breakdown?.non_cash_out)}`],
     ['Cash In Hands',`Rs. ${money(summary.cash_in_hands?.amount)}`],
    ]}/>
    <DailyBarChart title="Daily cash in hands" points={summary.cash_in_hands?.by_day||[]}/>
   </>}
  </>}
  {!loading&&reportType==='cash-drawer'&&summary&&<>
   <div className="glass panel"><div className="report-grid"><Metric t="Net Drawer Movement" v={`Rs. ${money(summary.cash_drawer?.amount)}`}/><Metric t="Drawer In" v={`Rs. ${money(summary.cash_drawer?.breakdown?.drawer_in)}`}/><Metric t="Drawer Out" v={`Rs. ${money(summary.cash_drawer?.breakdown?.drawer_out)}`}/></div></div>
   {!drawerHasData?<div className="glass panel"><p className="muted">No data for this date range.</p></div>:<ReportTable title="Cash Drawer by day" head={['Date','Opening','Inflow','Outflow','Net Drawer','Actual','Difference']} rows={drawerRows}/>}
  </>}
  {!loading&&reportType==='sales'&&<><div className="glass panel"><div className="report-grid"><Metric t="Sales" v={`Rs. ${money(d?.sales_total)}`}/><Metric t="Bills" v={d?.sales_count??0}/><Metric t="Cash" v={`Rs. ${money(d?.cash_total)}`}/><Metric t="Card" v={`Rs. ${money(d?.card_total)}`}/><Metric t="Online" v={`Rs. ${money(d?.online_total)}`}/>{isAdmin&&<><Metric t="Cost" v={`Rs. ${money(d?.cost_total)}`}/><Metric t="Gross Profit" v={`Rs. ${money(d?.gross_profit)}`}/><Metric t="Refunds" v={`Rs. ${money(d?.refunds_total)}`}/><Metric t="Return Charges" v={`Rs. ${money(d?.return_charge_total)}`}/><Metric t="Expenses" v={`Rs. ${money(d?.expenses_total)}`}/><Metric t="Other Income" v={`Rs. ${money(d?.other_income_total)}`}/><Metric t="Repair Income" v={`Rs. ${money(d?.repair_income)}`}/><Metric t="Repair Profit" v={`Rs. ${money(d?.repair_profit)}`}/><Metric t="Damage/Loss" v={`Rs. ${money(d?.damage_loss_total)}`}/><Metric t="Net Profit" v={`Rs. ${money(d?.net_profit)}`}/></>}</div></div><ReportRows title="Completed Sales" rows={rows} fields={['invoice_no','sale_datetime','cashier_name','grand_total']}/></>}
  {!loading&&reportType==='stock'&&<ReportRows title="Current Stock" rows={rows} fields={['item_code','description','stock']}/>}
  {!loading&&reportType==='purchases'&&isAdmin&&<ReportRows title="Purchases" rows={rows} fields={['purchase_date','reference_no','item_id','quantity','unit_cost']}/>}
  {!loading&&reportType==='repairs'&&<ReportRows title="Repairs" rows={rows} fields={['repair_no','date_in','status','total_amount','labour_amount','payments_total']}/>}
  {!loading&&reportType==='warranty'&&<ReportRows title="Warranty Claims" rows={rows} fields={['claim_no','created_at','item_id','quantity','decision','outcome']}/>}
  {!loading&&comparison&&<div className="glass panel"><h3>Previous-period comparison</h3><div className="comparison-row"><span>Sales</span><div className="compare-bar"><i style={{width:`${Math.min(100,Number(comparison.current.sales_total)/(Math.max(1,Number(comparison.previous.sales_total)))*100)}%`}}/></div><b>Rs. {money(comparison.current.sales_total)} vs Rs. {money(comparison.previous.sales_total)}</b></div><div className="comparison-row"><span>Bills</span><div className="compare-bar"><i style={{width:`${Math.min(100,Number(comparison.current.sales_count)/(Math.max(1,Number(comparison.previous.sales_count)))*100)}%`}}/></div><b>{comparison.current.sales_count} vs {comparison.previous.sales_count}</b></div></div>}
  {!loading&&isAdmin&&cashiers.length>0&&<div className="glass panel"><h3>Cashier Summary</h3>{cashiers.map(c=><div className="stock-row" key={c.cashier_id}><span>{c.cashier_name} · {c.sales_count} bills</span><b>Rs. {money(c.gross_profit)} gross profit</b></div>)}</div>}
 </>
 }
 </section>
}
function ReportTable({title,head,rows,empty='No data for this date range.'}:{title:string;head:string[];rows:any[][];empty?:string}){
 const [page,setPage]=useState(0);
 const [pageSize,setPageSize]=useState(25);
 useEffect(()=>{setPage(0);},[title,rows.length,pageSize]);
 const totalPages=Math.max(1,Math.ceil(rows.length/pageSize));
 const safePage=Math.min(page,totalPages-1);
 const startIdx=safePage*pageSize;
 const visibleRows=rows.slice(startIdx,startIdx+pageSize);
 const showPager=rows.length>25;
 return <div className="glass panel"><div className="section-head"><h3>{title}</h3><span className="muted">{rows.length} {rows.length===1?'row':'rows'}</span></div>{rows.length===0?<p className="muted">{empty}</p>:<><div className="report-table-wrap"><table className="report-table"><thead><tr>{head.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{visibleRows.map((row,i)=><tr key={startIdx+i}>{row.map((cell,j)=><td key={j}>{cell}</td>)}</tr>)}</tbody></table></div>{showPager&&<ReportPagination page={safePage} pageSize={pageSize} totalRows={rows.length} onPage={setPage} onPageSize={setPageSize}/>}</>}</div>
}
function DailyBarChart({title,points}:{title:string;points:any[]}){
 const values=points.map(p=>({date:String(p.date),amount:Number(p.amount)||0}));
 const any=values.some(p=>p.amount!==0);
 const max=Math.max(1,...values.map(p=>Math.abs(p.amount)));
 return <div className="glass panel"><div className="section-head"><h3>{title}</h3><span className="muted">{any?`${values.length} days`:'No data'}</span></div>{!any?<p className="muted">No data for this date range.</p>:<div className="daily-chart">{values.map(p=><div className="daily-bar-row" key={p.date}><span className="daily-date">{p.date.slice(5)}</span><div className="daily-track"><i className={p.amount<0?'negative':'positive'} style={{width:`${Math.max(2,Math.abs(p.amount)/max*100)}%`}}/></div><b>Rs. {money(p.amount)}</b></div>)}</div>}</div>
}
function formatReportCell(field:string,value:unknown):string{
 if(value===null||value===undefined||value==='')return '—';
 if(field==='sale_datetime'||field==='date_in'||field==='created_at')return formatDateTimeLocal(String(value));
 if(field==='purchase_date')return formatDateLocal(String(value));
 if(field==='grand_total'||field==='unit_cost'||field==='total_amount'||field==='labour_amount'||field==='payments_total'){
  const num=Number(value);
  if(Number.isFinite(num))return formatCurrency(value as string|number);
 }
 if(field==='quantity'||field==='stock')return formatQty(value as string|number);
 if(field==='status'||field==='decision'||field==='outcome'){
  const text=String(value).trim();
  if(!text)return '—';
  return text.toLowerCase().replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase());
 }
 return String(value);
}
const REPORT_FIELD_LABELS:Record<string,string>={
 invoice_no:'Invoice',
 sale_datetime:'Date / Time',
 cashier_name:'Cashier',
 grand_total:'Total',
 item_code:'Code',
 description:'Description',
 stock:'Stock',
 purchase_date:'Date',
 reference_no:'Reference',
 item_id:'Item',
 quantity:'Qty',
 unit_cost:'Unit Cost',
 repair_no:'Repair No',
 date_in:'Date In',
 status:'Status',
 total_amount:'Total',
 labour_amount:'Labour',
 payments_total:'Paid',
 claim_no:'Claim No',
 created_at:'Created',
 decision:'Decision',
 outcome:'Outcome',
};
const REPORT_NUMERIC_FIELDS=new Set(['grand_total','unit_cost','total_amount','labour_amount','payments_total','quantity','stock']);
const REPORT_NOWRAP_FIELDS=new Set(['invoice_no','sale_datetime','purchase_date','repair_no','date_in','claim_no','created_at','item_code','grand_total','unit_cost','total_amount','labour_amount','payments_total','quantity','stock']);
function ReportPagination({page,pageSize,totalRows,onPage,onPageSize}:{page:number;pageSize:number;totalRows:number;onPage:(next:number)=>void;onPageSize:(next:number)=>void}){
 const totalPages=Math.max(1,Math.ceil(totalRows/pageSize));
 const start=totalRows===0?0:page*pageSize+1;
 const end=Math.min(totalRows,(page+1)*pageSize);
 return <div className="report-pagination">
  <span className="muted report-pagination-info">Showing {start}–{end} of {totalRows} {totalRows===1?'row':'rows'}</span>
  <div className="report-pagination-controls">
   <label className="report-page-size muted">
    Per page
    <select aria-label="Rows per page" value={pageSize} onChange={e=>onPageSize(Number(e.target.value))}>
     <option value={25}>25</option>
     <option value={50}>50</option>
    </select>
   </label>
   <button type="button" className="btn-secondary btn-sm" disabled={page<=0} onClick={()=>onPage(Math.max(0,page-1))}>Previous</button>
   <span className="muted report-pagination-page">Page {page+1} of {totalPages}</span>
   <button type="button" className="btn-secondary btn-sm" disabled={page+1>=totalPages} onClick={()=>onPage(Math.min(totalPages-1,page+1))}>Next</button>
  </div>
 </div>;
}
function ReportRows({title,rows,fields}:{title:string;rows:any[];fields:string[]}){
 const [page,setPage]=useState(0);
 const [pageSize,setPageSize]=useState(25);
 useEffect(()=>{setPage(0);},[title,rows.length,pageSize]);
 const totalPages=Math.max(1,Math.ceil(rows.length/pageSize));
 const safePage=Math.min(page,totalPages-1);
 const startIdx=safePage*pageSize;
 const visibleRows=rows.slice(startIdx,startIdx+pageSize);
 return <div className="glass panel">
  <div className="section-head"><h3>{title}</h3><span className="muted">{rows.length} {rows.length===1?'row':'rows'}</span></div>
  {rows.length===0?<p className="muted">No records for this date range.</p>:<><div className="report-table-wrap">
   <table className="report-table">
    <thead><tr>{fields.map(f=><th key={f} className={REPORT_NUMERIC_FIELDS.has(f)?'num':undefined}>{REPORT_FIELD_LABELS[f]??f.replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase())}</th>)}</tr></thead>
    <tbody>{visibleRows.map((r,i)=><tr key={r.id||r.sale_id||r.purchase_line_id||r.claim_id||r.repair_id||`${title}-${startIdx+i}`}>{fields.map(f=>{
     const classes=[REPORT_NUMERIC_FIELDS.has(f)?'num':'',REPORT_NOWRAP_FIELDS.has(f)?'col-nowrap':''].filter(Boolean).join(' ')||undefined;
     return <td key={f} className={classes}>{formatReportCell(f,r[f])}</td>;
    })}</tr>)}</tbody>
   </table>
  </div>{rows.length>25&&<ReportPagination page={safePage} pageSize={pageSize} totalRows={rows.length} onPage={setPage} onPageSize={setPageSize}/>}</>}
 </div>;
}

function DocumentsTab({onError}:{onError:(x:string)=>void}){
  const shop = useShopProfile();
  const [fullShop, setFullShop] = useState<any>(null);
  const [dateFrom,setDateFrom]=useState(today());
  const [dateTo,setDateTo]=useState(today());
  const [docType,setDocType]=useState('');
  const [statusFilter,setStatusFilter]=useState('');
  const [q,setQ]=useState('');
  const [rows,setRows]=useState<any[]>([]);
  const [total,setTotal]=useState(0);
  const [hasMore,setHasMore]=useState(false);
  const [busy,setBusy]=useState(false);
  const [loadingMore,setLoadingMore]=useState(false);
  const [last,setLast]=useState('');
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    (async () => {
      try { setFullShop(await api('/branch/profile')); } catch { /* ignore */ }
    })();
  }, []);

  async function load(append = false) {
    try {
      if (append) setLoadingMore(true); else setBusy(true);
      const params = new URLSearchParams();
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      if (docType) params.set('document_type', docType);
      if (statusFilter) params.set('status', statusFilter);
      if (q.trim()) params.set('q', q.trim());
      params.set('limit', '50');
      params.set('offset', String(append ? rows.length : 0));
      const result = await api<{ items:any[]; total:number; has_more:boolean }>(`/documents?${params.toString()}`);
      if (append) setRows(prev => [...prev, ...result.items]);
      else setRows(result.items);
      setTotal(result.total);
      setHasMore(result.has_more);
      if (!append) setLast('');
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
      setLoadingMore(false);
    }
  }

  // Auto-load on mount + when filters change (debounced for q)
  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    const delay = q !== '' ? 300 : 0;
    debounceRef.current = window.setTimeout(() => { void load(false); }, delay);
    return () => { if (debounceRef.current) window.clearTimeout(debounceRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo, docType, statusFilter, q]);

  function quick(kind: 'today' | 'yesterday' | 'week' | 'month') {
    const now = nowServer();
    if (kind === 'today') { setDateFrom(today()); setDateTo(today()); }
    else if (kind === 'yesterday') {
      const y = new Date(now); y.setDate(y.getDate()-1);
      const s = todayLocal(y); setDateFrom(s); setDateTo(s);
    } else if (kind === 'week') {
      const w = new Date(now); w.setDate(w.getDate()-6);
      setDateFrom(todayLocal(w)); setDateTo(today());
    } else {
      const m = new Date(now); m.setDate(m.getDate()-29);
      setDateFrom(todayLocal(m)); setDateTo(today());
    }
  }

  async function reprint(r:any) {
    try {
      setBusy(true);

      // Record reprint event on backend
      await api<any>(`/documents/${r.document_type}/${r.document_id}/reprint`, { method:'POST' });

      // Build print HTML
      let html = '';
      if (r.document_type === 'SALE') {
        try {
          const saleDetail = await api<any>(`/sales/${encodeURIComponent(r.document_no)}`);
          html = await buildReceiptHTML(saleDetail, shop, fullShop, await loadDefaultTemplate('80mm'), { autoPrint: false });
        } catch {
          html = buildGenericReprintHTML(r);
        }
      } else {
        html = buildGenericReprintHTML(r);
      }

      const printed = await printHtml(html, { onError });
      setLast(String(r.document_no || ''));
      if (printed) toast.success(`Reprint opened: ${r.document_no}`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="glass panel">
    <div className="section-head">
      <div>
        <span className="eyebrow">DOCUMENTS</span>
        <h2>Documents / History</h2>
        <p className="muted">Browse all sale, repair, repair-payment and settlement documents. Filter by date/type or search, then reprint.</p>
      </div>
      <button type="button" className="btn-secondary btn-sm" onClick={() => void load(false)} disabled={busy}>{busy ? 'Refreshing…' : 'Refresh'}</button>
    </div>

    <div className="form-grid compact" style={{ marginBottom: '0.5rem' }}>
      <label>From<input type="date" value={dateFrom} onChange={e=>setDateFrom(e.target.value)} /></label>
      <label>To<input type="date" value={dateTo} onChange={e=>setDateTo(e.target.value)} /></label>
      <div className="button-row" style={{ alignSelf: 'end' }}>
        <button type="button" className="btn-ghost btn-sm" onClick={()=>quick('today')}>Today</button>
        <button type="button" className="btn-ghost btn-sm" onClick={()=>quick('yesterday')}>Yest</button>
        <button type="button" className="btn-ghost btn-sm" onClick={()=>quick('week')}>Week</button>
        <button type="button" className="btn-ghost btn-sm" onClick={()=>quick('month')}>Month</button>
      </div>
    </div>

    <div className="form-grid compact" style={{ marginBottom: '0.5rem' }}>
      <label>Type
        <select value={docType} onChange={e=>setDocType(e.target.value)}>
          <option value="">All documents</option>
          <option value="SALE">Sales</option>
          <option value="REPAIR">Repairs</option>
          <option value="REPAIR_PAYMENT">Repair payments</option>
          <option value="SETTLEMENT">Settlements</option>
        </select>
      </label>
      <label>Status
        <select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          <option value="COMPLETED">Completed</option>
          <option value="VOIDED">Voided</option>
          <option value="RECEIVED">Received</option>
          <option value="REPAIRING">Repairing</option>
          <option value="READY">Ready</option>
          <option value="DELIVERED">Delivered</option>
          <option value="CANCELLED">Cancelled</option>
        </select>
      </label>
    </div>

    <div className="search-row" style={{ marginBottom: '0.5rem' }}>
      <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search invoice / repair no / proof no / customer / item…" />
    </div>

    {last && (
      <div
        className="success-banner"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.5rem',
          marginBottom: '0.5rem',
        }}
      >
        <span><Icon name="success-check" size={14} /> Reprint opened for <b>{last}</b></span>
        <button
          type="button"
          onClick={() => setLast('')}
          aria-label="Dismiss"
          style={{
            background: 'transparent',
            border: 0,
            cursor: 'pointer',
            color: 'inherit',
            fontSize: 'var(--text-lg)',
            lineHeight: 1,
            padding: '0 4px',
          }}
        >
          <Icon name="close-x" size={18} />
        </button>
      </div>
    )}

    {busy && rows.length === 0 ? (
      <div style={{ padding: '2rem', textAlign: 'center' }}>
        <span className="spinner spinner-lg" />
        <p className="muted" style={{ marginTop: '0.5rem' }}>Loading documents…</p>
      </div>
    ) : rows.length === 0 ? (
      <div className="empty-state" style={{ padding: '2rem', textAlign: 'center' }}>
        <b>No documents found for these filters</b>
        <span className="muted">Try a wider date range or clear the search.</span>
      </div>
    ) : (
      <>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Document No</th>
                <th>Date</th>
                <th>Status</th>
                <th className="actions" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const st = String(r.status || '').toUpperCase();
                const isBad = st === 'VOIDED' || st === 'CANCELLED';
                return (
                  <tr key={`${r.document_type}-${r.document_id}`}>
                    <td>
                      <span className="sh-status" style={{ background: 'var(--surface-2)', color: 'var(--text)' }}>
                        {r.document_type}
                      </span>
                    </td>
                    <td><b>{r.document_no}</b></td>
                    <td>{r.document_datetime ? new Date(r.document_datetime).toLocaleString() : '—'}</td>
                    <td>
                      <span className={`sh-status ${isBad ? 'sh-status-void' : 'sh-status-ok'}`}>{r.status}</span>
                    </td>
                    <td className="actions">
                      <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={()=>void reprint(r)}>Reprint</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem 0.75rem', borderTop: '1px solid var(--line)' }}>
          <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>Showing {rows.length} of {total}</span>
          {hasMore && (
            <button className="btn-ghost btn-md" onClick={()=>void load(true)} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : 'Load more'}
            </button>
          )}
        </div>
      </>
    )}
  </section>;
}

const Metric=({t,v}:{t:string,v:any})=><div className="metric metric-animated"><span>{t}</span><b>{v}</b></div>;
