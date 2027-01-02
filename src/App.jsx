import { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { supabase } from "./supabase";
import "./attendance-salary-rules.js";
import "./App.css";


// WebAuthn helpers: browser-native credential APIs (no extra frontend npm dependency).
function dkBase64UrlToBytes(value) {
  const input = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function dkBytesToBase64Url(value) {
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value || []);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function dkPrepareWebAuthnOptions(options, mode) {
  if (!options || typeof options !== 'object') throw new Error('WebAuthn Options అందలేదు.');
  const prepared = { ...options, challenge: dkBase64UrlToBytes(options.challenge) };
  if (mode === 'create' && options.user) prepared.user = { ...options.user, id: dkBase64UrlToBytes(options.user.id) };
  for (const key of ['allowCredentials', 'excludeCredentials']) {
    if (Array.isArray(options[key])) prepared[key] = options[key].map((item) => ({ ...item, id: dkBase64UrlToBytes(item.id) }));
  }
  return prepared;
}
function dkSerializeWebAuthnCredential(credential, mode) {
  if (!credential || !credential.response) throw new Error('Fingerprint verification cancelled or no credential returned.');
  const response = credential.response;
  const common = {
    id: credential.id,
    rawId: dkBytesToBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment || null,
    clientExtensionResults: credential.getClientExtensionResults ? credential.getClientExtensionResults() : {},
  };
  if (mode === 'create') {
    return {
      ...common,
      response: {
        clientDataJSON: dkBytesToBase64Url(response.clientDataJSON),
        attestationObject: dkBytesToBase64Url(response.attestationObject),
        transports: response.getTransports ? response.getTransports() : [],
      },
    };
  }
  return {
    ...common,
    response: {
      authenticatorData: dkBytesToBase64Url(response.authenticatorData),
      clientDataJSON: dkBytesToBase64Url(response.clientDataJSON),
      signature: dkBytesToBase64Url(response.signature),
      userHandle: response.userHandle ? dkBytesToBase64Url(response.userHandle) : null,
    },
  };
}

const ADMIN_AUTH_ID = "bcc12aef-2827-471c-a0fe-4bab52377ec1";
const ADMIN_EMAIL = "dkadmin1@digikart.local";

// Device key storage: IndexedDB + persistent-storage request reduces accidental eviction.
// It cannot survive an explicit Chrome "Clear site data"; that still requires Admin recovery.
const DK_DEVICE_DB = 'digikart-device-identity-v1';
const DK_DEVICE_STORE = 'identity';
function dkIsApprovedBrowser() {
  const ua = navigator.userAgent || '';
  return /Chrome\/\d+/i.test(ua) && !/(Edg|Edge|OPR|Opera|SamsungBrowser|Firefox|FxiOS|CriOS)/i.test(ua);
}
function dkOpenDeviceDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('Device identity storage unavailable'));
    const req = indexedDB.open(DK_DEVICE_DB, 1);
    req.onupgradeneeded = () => { const db=req.result; if(!db.objectStoreNames.contains(DK_DEVICE_STORE)) db.createObjectStore(DK_DEVICE_STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Device identity database unavailable'));
  });
}
let dkDeviceKeyPromise = null;
async function dkGetOrCreateDeviceKey() {
  // Reuse one in-flight read/create operation if React triggers auth checks concurrently.
  if (dkDeviceKeyPromise) return dkDeviceKeyPromise;
  dkDeviceKeyPromise = (async () => {
    let localKey = '';
    try { localKey = localStorage.getItem('dk_registered_device_key') || ''; } catch {}

    let db;
    try { db = await dkOpenDeviceDb(); }
    catch (storageError) {
      // IndexedDB may be temporarily unavailable in Chrome. Keep the already-issued
      // local key rather than generating a different key and causing a false Admin request.
      if (localKey) return localKey;
      throw storageError;
    }

    try {
      const indexedKey = await new Promise((resolve,reject) => {
        const tx = db.transaction(DK_DEVICE_STORE,'readonly');
        const req = tx.objectStore(DK_DEVICE_STORE).get('registered-device-key');
        req.onsuccess = () => resolve(req.result || '');
        req.onerror = () => reject(req.error || new Error('Device key read failed'));
      });
      // The original device-approval implementation stored its approved key in
      // localStorage. Prefer that legacy key when both stores disagree, otherwise
      // an older IndexedDB key can replace the already-approved identity and create
      // a fresh Admin request on every login. After selecting the canonical key,
      // synchronize both stores so subsequent logins send the same value.
      const key = localKey || indexedKey || (crypto.randomUUID ? crypto.randomUUID() : `dk-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      await new Promise((resolve,reject) => {
        const tx = db.transaction(DK_DEVICE_STORE,'readwrite');
        tx.objectStore(DK_DEVICE_STORE).put(key,'registered-device-key');
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error('Device key save failed'));
        tx.onabort = () => reject(tx.error || new Error('Device key save aborted'));
      });
      try { localStorage.setItem('dk_registered_device_key',key); } catch {}
      return key;
    } finally { db.close(); }
  })();
  try { return await dkDeviceKeyPromise; }
  finally { dkDeviceKeyPromise = null; }
}

const DK_GPS_QUEUE_DB = 'digikart-gps-queue-v1';
const DK_GPS_QUEUE_STORE = 'points';
function dkOpenGpsQueueDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('Offline GPS Queue కోసం IndexedDB అందుబాటులో లేదు.'));
    const req = indexedDB.open(DK_GPS_QUEUE_DB, 1);
    req.onupgradeneeded = () => { const db=req.result; if(!db.objectStoreNames.contains(DK_GPS_QUEUE_STORE)) db.createObjectStore(DK_GPS_QUEUE_STORE,{keyPath:'captured_at'}); };
    req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error || new Error('IndexedDB open కాలేదు.'));
  });
}
async function dkGpsQueuePut(point) {
  const db=await dkOpenGpsQueueDb();
  await new Promise((resolve,reject)=>{const tx=db.transaction(DK_GPS_QUEUE_STORE,'readwrite');tx.objectStore(DK_GPS_QUEUE_STORE).put(point);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
  db.close();
}
async function dkGpsQueueList() {
  const db=await dkOpenGpsQueueDb();
  const rows=await new Promise((resolve,reject)=>{const tx=db.transaction(DK_GPS_QUEUE_STORE,'readonly');const req=tx.objectStore(DK_GPS_QUEUE_STORE).getAll();req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error);});
  db.close(); return rows.sort((a,b)=>String(a.captured_at).localeCompare(String(b.captured_at)));
}
async function dkGpsQueueDelete(capturedAt) {
  const db=await dkOpenGpsQueueDb();
  await new Promise((resolve,reject)=>{const tx=db.transaction(DK_GPS_QUEUE_STORE,'readwrite');tx.objectStore(DK_GPS_QUEUE_STORE).delete(capturedAt);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
  db.close();
}


function toLocalDateTimeInput(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getTimeGreeting(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "శుభోదయం";
  if (hour >= 12 && hour < 17) return "శుభ మధ్యాహ్నం";
  if (hour >= 17 && hour < 20) return "శుభ సాయంత్రం";
  return "శుభరాత్రి";
}

const font_tags = (
  <>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
    <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Telugu:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <style>{`
      html, body, button, input, select, textarea { font-family: 'Noto Sans Telugu', 'Nirmala UI', 'Gautami', sans-serif !important; }
      .dk-followup-interaction, .dk-followup-interaction * { box-sizing: border-box; }
      .dk-followup-interaction { width: 100%; max-width: 100%; min-width: 0; }
      .dk-followup-interaction-body { width: 100%; min-width: 0; }
      .dk-followup-interaction-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 10px; width: 100%; min-width: 0; }
      .dk-followup-interaction-grid > div { min-width: 0; width: 100%; }
      .dk-followup-interaction-grid input,
      .dk-followup-interaction-grid select,
      .dk-followup-interaction-grid textarea { width: 100% !important; max-width: 100%; min-width: 0; }
      .dk-followup-save { min-height: 48px; }
      .dk-enterprise-followup-card:hover { box-shadow: 0 10px 28px rgba(16,42,80,.09) !important; }
      .dk-enterprise-customer-group { overflow: hidden; }
      .dk-followup-actions a, .dk-followup-actions button { min-height: 40px; border-radius: 9px !important; font-weight: 700; letter-spacing: .05px; }
      .dk-followup-interaction { border: 1px solid #e2e8f0 !important; box-shadow: 0 8px 24px rgba(16,42,80,.045); }
      .dk-followup-interaction > summary { font-weight: 750; color: #18345c; }
      .dk-followup-interaction-body { background: #fbfcfe; }
      @media (max-width: 640px) {
        .dk-followup-interaction { width: 100% !important; max-width: 100% !important; margin-left: 0 !important; margin-right: 0 !important; border-radius: 12px !important; }
        .dk-followup-interaction > summary { display: block; padding: 12px !important; font-size: 14px !important; line-height: 1.5; overflow-wrap: anywhere; }
        .dk-followup-interaction > summary span { display: block; margin-top: 3px; }
        .dk-followup-interaction-body { padding: 10px !important; }
        .dk-followup-interaction-grid { grid-template-columns: minmax(0, 1fr) !important; gap: 12px !important; }
        .dk-followup-interaction-grid > div { min-width: 0 !important; }
        .dk-followup-interaction-grid label { font-size: 13px !important; line-height: 1.45; }
        .dk-followup-interaction-grid input,
        .dk-followup-interaction-grid select,
        .dk-followup-interaction-grid textarea {
          display: block; width: 100% !important; min-width: 0 !important; max-width: 100% !important;
          min-height: 50px; padding: 12px !important; font-size: 16px !important; line-height: 1.35;
          border-radius: 9px !important; touch-action: manipulation;
        }
        .dk-followup-save { display: block; width: 100% !important; min-height: 54px; padding: 13px 12px !important; font-size: 15px !important; line-height: 1.4; white-space: normal; }
        .dk-followup-interaction [role="alert"] { font-size: 12px !important; line-height: 1.45; overflow-wrap: anywhere; }
      }
    `}</style>
  </>
);

// These permission codes already exist in the Supabase roles/permissions setup.
const EMPLOYEE_MODULES = [
  { key: "leads", title: "Leads & Enquiries", description: "మీకు కేటాయించిన Leads మరియు Enquiries", anyOf: ["leads.view_assigned", "leads.manage"] },
  { key: "customers", title: "Customers", description: "Customer వివరాలను చూడటం / నిర్వహించడం", anyOf: ["customers.view", "customers.manage"] },
  { key: "followups", title: "Follow-ups", description: "కస్టమర్ కాల్స్ మరియు Follow-up వివరాలు", anyOf: ["leads.view_assigned", "leads.manage"] },
  { key: "sales", title: "Sales Entry", description: "అనుమతించిన Sales వివరాల నమోదు", anyOf: ["sales.create_closing", "sales.manage", "sales.view_permitted"] },
  { key: "installation", title: "Installations", description: "మన Store Installation పనులు", anyOf: ["installation.manage"] },
  { key: "service", title: "Service & Repair Desk", description: "మనవి / బయట కొనుగోలు చేసిన వస్తువుల Repair Complaints మరియు Follow-ups", anyOf: ["service.manage"] },
  { key: "incentives", title: "My Incentives", description: "మీకు అనుమతించిన Incentive వివరాలు", anyOf: ["incentives.view_permitted"] },
  { key: "reports", title: "Reports", description: "మీ Role‌కు అనుమతించిన Reports", anyOf: ["reports.view_permitted"] },
  { key: "chat", title: "Team Chat", description: "టీమ్‌తో అంతర్గత సంభాషణ", anyOf: ["chat.use"] },
  { key: "notifications", title: "Notifications", description: "Admin ప్రకటనలు మరియు App Updates", anyOf: ["leads.view_assigned", "sales.create_closing", "chat.use"] },
  { key: "employees", title: "Employee Management", description: "సిబ్బంది వివరాల నిర్వహణ", anyOf: ["employees.manage"] }
];

function EmployeeHome({ profile, permissions, rolePending, permissionWarning, onLogout }) {
  const name = profile?.full_name || profile?.employee_code || "Employee";
  const role = profile?.role || "Employee";
  const visibleModules = EMPLOYEE_MODULES.filter((item) => item.key === 'chat' || item.key === 'notifications' || item.anyOf.some((permission) => permissions?.[permission] === true));

  return (
    <>
      {font_tags}
    <div style={{ minHeight: "100vh", background: "#f3f6fb", fontFamily: "Noto Sans Telugu, Nirmala UI, Gautami, sans-serif", color: "#14213d" }}>
      <header style={{ background: "#0b285d", color: "white", padding: "16px 22px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div><div style={{ fontWeight: 800, fontSize: 18 }}>Digi Kart Digitals</div><div style={{ opacity: .8, fontSize: 12 }}>Employee Workspace</div></div>
        <button onClick={onLogout} style={{ border: 0, borderRadius: 8, padding: "9px 14px", cursor: "pointer", fontWeight: 700 }}>Logout</button>
      </header>
      <main style={{ maxWidth: 1050, margin: "0 auto", padding: "28px 18px" }}>
        <section style={{ background: "white", borderRadius: 16, padding: 22, boxShadow: "0 4px 18px #10265312", marginBottom: 20 }}>
          <div style={{ color: "#e87518", fontWeight: 700, fontSize: 12, letterSpacing: 1 }}>EMPLOYEE DASHBOARD</div>
          <h1 style={{ margin: "8px 0", fontSize: 25 }}>{getTimeGreeting()}, {name} 👋</h1>
          <p style={{ margin: 0, color: "#667085" }}>Employee ID: {profile?.employee_code || "—"} &nbsp; | &nbsp; Role: {role}</p>
        </section>
        {rolePending && <div style={{ background: "#fff7e6", border: "1px solid #f3d49b", color: "#80520a", borderRadius: 12, padding: 14, marginBottom: 18, lineHeight: 1.6 }}><b>గమనిక:</b> మీ Employee Account గుర్తించబడింది. కానీ మీకు ఇంకా Role Permissions కేటాయించలేదు. Admin‌ను సంప్రదించండి. భద్రత కోసం అనుమతి లేని Modules చూపించబడవు.</div>}
        {permissionWarning && <div style={{ background: "#fff0f0", border: "1px solid #f2c4c4", color: "#9b2525", borderRadius: 12, padding: 14, marginBottom: 18, lineHeight: 1.6 }}>కొన్ని Permissions‌ను పరిశీలించలేకపోయాం. భద్రత కోసం ఆ Modules దాచబడ్డాయి. Internet కనెక్షన్ తనిఖీ చేసి మళ్లీ Login చేయండి.</div>}
        <h2 style={{ fontSize: 18, margin: "0 0 14px" }}>మీకు అనుమతించిన Modules</h2>
        {visibleModules.length > 0 ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 14 }}>
            {visibleModules.map((item) => <div key={item.key} style={{ background: "white", border: "1px solid #e5eaf2", borderRadius: 13, padding: 18, minHeight: 105 }}><div style={{ fontWeight: 800, marginBottom: 8 }}>{item.title}</div><div style={{ color: "#667085", fontSize: 13, lineHeight: 1.5 }}>{item.description}</div><div style={{ color: "#9aa4b2", fontSize: 11, marginTop: 12 }}>అనుమతి ఉంది · Module అనుసంధానం కొనసాగుతోంది</div></div>)}
          </div>
        ) : (
          <div style={{ background: "white", border: "1px solid #e5eaf2", borderRadius: 13, padding: 22, color: "#667085" }}>ప్రస్తుతం చూపించడానికి అనుమతించిన Module లేదు.</div>
        )}
        <p style={{ color: "#7a8495", fontSize: 12, marginTop: 22 }}>గమనిక: ఈ దశలో Dashboard Routing మరియు Permission ఆధారిత Module Visibility మాత్రమే అమలులో ఉన్నాయి. Module‌లలోని పూర్తి Database పనులు ఇంకా అనుసంధానం కాలేదు.</p>
      </main>
    </div>
    </>
  );
}

function ExistingCustomerClaimPanel({ onClaimed }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [claiming, setClaiming] = useState('');
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const load = async () => {
    setLoading(true); setError('');
    const { data, error: e } = await supabase.rpc('dk_list_existing_customer_claims');
    if (e) setError(e.message || 'Existing Customer list load కాలేదు. SQL Migration run చేశారా తనిఖీ చేయండి.');
    else setRows(Array.isArray(data) ? data : []);
    setLoading(false);
  };
  useEffect(() => { load(); }, []);
  const claim = async (row) => {
    if (!window.confirm(`${row.customer_name || 'Customer'} (${row.mobile_number || ''}) ను మీ Follow-up కోసం Claim చేయాలా?`)) return;
    setClaiming(row.customer_id); setMessage(''); setError('');
    const { data, error: e } = await supabase.rpc('dk_claim_existing_customer', { p_customer_id: row.customer_id });
    if (e) setError(e.message || 'Claim చేయలేకపోయాం.');
    else {
      setMessage('Customer మీ పేరుతో Claim అయ్యారు. Lead మరియు Pending Follow-up సృష్టించబడ్డాయి.');
      await load();
      if (typeof onClaimed === 'function') await onClaimed();
    }
    setClaiming('');
  };
  const q = search.trim().toLowerCase();
  const filtered = rows.filter(r => !q || [r.customer_name,r.mobile_number,r.customer_notes].some(v=>String(v||'').toLowerCase().includes(q)));
  const available = filtered.filter(r=>!r.claim_id);
  const mine = filtered.filter(r=>r.claim_id && r.is_mine);
  return <section style={{marginTop:12,marginBottom:14}}>
    <button type="button" onClick={()=>{setOpen(v=>!v); if(!open) load();}} aria-expanded={open} style={{width:'100%',display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,padding:'14px 16px',border:0,borderRadius:13,background:'linear-gradient(100deg,#153d78,#2458a6)',color:'#fff',fontWeight:850,fontSize:14,cursor:'pointer',boxShadow:'0 5px 16px #102d6125'}}>
      <span>👥 Existing Customers · Claim & Follow-up</span><span>{open?'▲ Close':'▼ Open'} · {mine.length} Claimed</span>
    </button>
    {open && <div style={{marginTop:10,padding:16,border:'1px solid #b8cbea',borderRadius:15,background:'linear-gradient(145deg,#f7fbff,#eef5ff)'}}>
    <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap',alignItems:'center'}}>
      <div><b style={{fontSize:17,color:'#17366f'}}>Existing Customers · Claim & Follow-up</b><div style={{fontSize:12,color:'#5c6f8b',marginTop:4}}>Imported Existing Customers మాత్రమే. ఒక Customer‌ను ఒక Employee మాత్రమే Claim చేయగలరు.</div></div>
      <button type="button" onClick={load} disabled={loading} style={{border:0,borderRadius:8,padding:'9px 12px',background:'#244f91',color:'#fff',fontWeight:750}}>{loading?'Loading…':'↻ Refresh'}</button>
    </div>
    <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Customer Name / Mobile Search" style={{width:'100%',boxSizing:'border-box',marginTop:12,padding:12,border:'1px solid #cbd5e1',borderRadius:9,fontSize:15}} />
    {error&&<div role="alert" style={{marginTop:10,padding:10,borderRadius:8,background:'#fff1f2',color:'#b42318',fontSize:13}}>{error}</div>}
    {message&&<div role="status" style={{marginTop:10,padding:10,borderRadius:8,background:'#ecfdf3',color:'#067647',fontSize:13}}>{message}</div>}
    <h4 style={{margin:'15px 0 7px',color:'#174b3e'}}>మీరు Claim చేసుకున్న Customers ({mine.length})</h4>
    {mine.map(r=><article key={r.customer_id} style={{background:'#fff',border:'1px solid #b7e1c7',borderRadius:10,padding:12,marginTop:7}}><b>{r.customer_name}</b><div style={{fontSize:13,color:'#475467',marginTop:4}}>{r.mobile_number||'Mobile లేదు'} · Claimed: {r.claimed_at?new Date(r.claimed_at).toLocaleString('en-IN'):'—'}</div><span style={{display:'inline-block',marginTop:6,padding:'4px 8px',borderRadius:20,background:'#dcfce7',color:'#166534',fontSize:11,fontWeight:800}}>CLAIMED BY YOU</span>{String(r.mobile_number||'').replace(/\D/g,'').length>=10&&<a href={`tel:${String(r.mobile_number).replace(/\D/g,'')}`} style={{display:'inline-flex',alignItems:'center',gap:6,marginTop:9,marginLeft:8,padding:'8px 12px',borderRadius:8,background:'#0b8065',color:'#fff',fontSize:12,fontWeight:800,textDecoration:'none'}}>📞 Call Customer</a>}</article>)}
    <h4 style={{margin:'16px 0 7px',color:'#17366f'}}>Claim చేయడానికి అందుబాటులో ఉన్నవి ({available.length})</h4>
    {available.map(r=><article key={r.customer_id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',background:'#fff',border:'1px solid #d8e3f1',borderRadius:10,padding:12,marginTop:7}}><div style={{minWidth:180,flex:'1 1 190px'}}><b>{r.customer_name}</b><div style={{fontSize:13,color:'#475467',marginTop:4}}>{r.mobile_number||'Mobile లేదు'}</div>{r.customer_notes&&<div style={{fontSize:11,color:'#667085',marginTop:3}}>{r.customer_notes}</div>}</div><button type="button" disabled={!!claiming} onClick={()=>claim(r)} style={{border:0,borderRadius:8,padding:'10px 14px',background:'#0b8065',color:'#fff',fontWeight:800}}>{claiming===r.customer_id?'Claiming…':'Claim Customer'}</button></article>)}
    {!loading&&!available.length&&!mine.length&&<p style={{fontSize:13,color:'#667085'}}>Claim చేయడానికి Existing Customer records లేవు. Import చేసిన Customers ఉన్నాయో, SQL Migration run అయిందో తనిఖీ చేయండి.</p>}
    <div style={{marginTop:16,padding:12,background:'#fff',border:'1px solid #d8e3f1',borderRadius:11}}>
      <b style={{color:'#17366f'}}>📊 Existing Customer Claim Report · మీ Report</b>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(110px,1fr))',gap:8,marginTop:10}}>
        <div style={{padding:10,borderRadius:9,background:'#ecfdf3'}}><div style={{fontSize:11,color:'#166534'}}>మీరు Claim చేసినవి</div><b style={{fontSize:22,color:'#166534'}}>{mine.length}</b></div>
        <div style={{padding:10,borderRadius:9,background:'#eff6ff'}}><div style={{fontSize:11,color:'#1d4ed8'}}>Claim‌కు అందుబాటులో</div><b style={{fontSize:22,color:'#1d4ed8'}}>{available.length}</b></div>
        <div style={{padding:10,borderRadius:9,background:'#f8fafc'}}><div style={{fontSize:11,color:'#344054'}}>ఈ లిస్ట్‌లో మొత్తం</div><b style={{fontSize:22,color:'#344054'}}>{filtered.length}</b></div>
      </div>
      <div style={{fontSize:12,fontWeight:800,color:'#344054',marginTop:12}}>Claim History</div>
      {mine.length ? mine.slice().sort((a,b)=>new Date(b.claimed_at||0)-new Date(a.claimed_at||0)).map(r=><div key={`report-${r.customer_id}`} style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap',padding:'8px 0',borderBottom:'1px solid #eef2f6',fontSize:12}}><span><b>{r.customer_name}</b> · {r.mobile_number||'—'}</span><span style={{color:'#667085'}}> {r.claimed_at?new Date(r.claimed_at).toLocaleString('en-IN'):'Date unavailable'}</span></div>) : <div style={{fontSize:12,color:'#667085',marginTop:6}}>మీరు ఇంకా ఏ Customer‌నూ Claim చేయలేదు.</div>}
      <div style={{fontSize:10,color:'#98a2b3',marginTop:8}}>ఇది మీకు కనిపించే Claim report మాత్రమే; ఇతర Employees వివరాలు ఈ RPC ద్వారా అందుబాటులో లేవు.</div>
    </div>
    <p style={{fontSize:11,color:'#667085',margin:'12px 0 0',lineHeight:1.6}}>గమనిక: Claim చేసినప్పుడు SQL ద్వారా ఒక Operational Lead మరియు ఒక Pending Follow-up ఆటోమేటిక్‌గా సృష్టించబడతాయి. ఇప్పటికే ఉన్న Lead/Direct Walk-in లేదా Sales records మార్చబడవు. Imported Existing Customer Claim‌కు 168 గంటల waiting period వర్తించదు; Incentive split 70% Lead/Follow-up Owner మరియు 30% Sale Closer ప్రకారం Admin approvalతో అమలవుతుంది.</p>
    </div>}
  </section>;
}


// Persist unfinished employee entry drafts across refresh/navigation. Server records are never cached here.
function usePersistentEmployeeDraft(key, initialValue) {
  const [value, setValue] = useState(() => {
    try { const saved = window.localStorage.getItem(key); return saved == null ? initialValue : JSON.parse(saved); }
    catch { return initialValue; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch {}
  }, [key, value]);
  return [value, setValue];
}

// Keep employee page data and view controls in this browser tab across full reloads.
 // Cached data is only a fast first paint; loadData() still refreshes it from Supabase.
function useEmployeeSessionState(key, initialValue) {
  const [value, setValue] = useState(() => {
    try {
      const raw = window.sessionStorage.getItem(key);
      if (!raw) return initialValue;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !('savedAt' in parsed) || !('value' in parsed)) return initialValue;
      if (Date.now() - Number(parsed.savedAt) > 24 * 60 * 60 * 1000) return initialValue;
      return parsed.value;
    } catch { return initialValue; }
  });
  useEffect(() => {
    try { window.sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), value })); } catch {}
  }, [key, value]);
  return [value, setValue];
}

function EmployeeWorkspace({ profile, permissions, onLogout }) {
  const employeeDraftPrefix = `dk_employee_draft_${profile?.id || profile?.employee_code || 'employee'}`;
  const [currentTime, setCurrentTime] = useState(() => new Date());
  useEffect(() => {
    const clockTimer = window.setInterval(() => setCurrentTime(new Date()), 30000);
    return () => window.clearInterval(clockTimer);
  }, []);
  // Keep the employee on the same module after browser refresh/reload.
  // sessionStorage is tab-scoped and does not change authentication or permissions.
  const [active, setActive] = useState(() => {
    try { return window.localStorage.getItem(`dk_employee_active_tab_${profile?.id || profile?.employee_code || 'employee'}`) || 'dashboard'; }
    catch { return 'dashboard'; }
  });
  const [leads, setLeads] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_leads`, []);
  const [leadOwnersById, setLeadOwnersById] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_lead_owners`, {});
  const [reopenRequests, setReopenRequests] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_reopen_requests`, []);
  const [customersById, setCustomersById] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_customers`, {});
  const [followups, setFollowups] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_followups`, []);
  const [followupSearch, setFollowupSearch] = useEmployeeSessionState(`${employeeDraftPrefix}_followup_search`, '');
  const [followupCategoryFilter, setFollowupCategoryFilter] = useEmployeeSessionState(`${employeeDraftPrefix}_followup_category`, 'all');
  const [followupBrandModelFilter, setFollowupBrandModelFilter] = useEmployeeSessionState(`${employeeDraftPrefix}_followup_brand_model`, '');
  const [followupCreatedFrom, setFollowupCreatedFrom] = useEmployeeSessionState(`${employeeDraftPrefix}_followup_created_from`, '');
  const [followupCreatedTo, setFollowupCreatedTo] = useEmployeeSessionState(`${employeeDraftPrefix}_followup_created_to`, '');
  const [followupDueFrom, setFollowupDueFrom] = useEmployeeSessionState(`${employeeDraftPrefix}_followup_due_from`, '');
  const [followupDueTo, setFollowupDueTo] = useEmployeeSessionState(`${employeeDraftPrefix}_followup_due_to`, '');
  const [followupFiltersOpen, setFollowupFiltersOpen] = useEmployeeSessionState(`${employeeDraftPrefix}_followup_filters_open`, false);
  const [salesRecords, setSalesRecords] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_sales`, []);
  const [saleCompletedLeadIds, setSaleCompletedLeadIds] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_sold_leads`, []);
  const [selectedSaleForDetails, setSelectedSaleForDetails] = useState(null);
  const [myIncentiveAllocations, setMyIncentiveAllocations] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_incentives`, []);
  const [myIncentiveRecords, setMyIncentiveRecords] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_incentive_records`, []);
  const [recordsSearch, setRecordsSearch] = useState('');
  const [recordsTypeFilter, setRecordsTypeFilter] = useState('all');
  const [recordsFromDate, setRecordsFromDate] = useState('');
  const [recordsToDate, setRecordsToDate] = useState('');
  const [contactAttempts, setContactAttempts] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_contact_attempts`, []);
  const [contactAttemptProofs, setContactAttemptProofs] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_contact_proofs`, []);
  const [attemptProofFiles, setAttemptProofFiles] = useState({});
  const [interactionDetails, setInteractionDetails] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_interaction_details`, []);
  const [attemptDrafts, setAttemptDrafts] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_attempts`, {});
  const [attemptValidationErrors, setAttemptValidationErrors] = useState({});
  const [attemptSaveSuccess, setAttemptSaveSuccess] = useState({});
  const [editingAttempt, setEditingAttempt] = useState(null);
  const [attemptEditDraft, setAttemptEditDraft] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_attempt_edit`, { method: 'call', result: '', notes: '' });
  const [expandedAttemptHistory, setExpandedAttemptHistory] = useState({});
  const [installations, setInstallations] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_installations`, []);
  const [installationSearch, setInstallationSearch] = useState('');
  const [installationStatusFilter, setInstallationStatusFilter] = useState('all');
  const [installationFromDate, setInstallationFromDate] = useState('');
  const [installationToDate, setInstallationToDate] = useState('');
  const [expandedInstallationId, setExpandedInstallationId] = useState('');
  const [installationServiceDrafts, setInstallationServiceDrafts] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_installation_service`, {});
  const [serviceCenters, setServiceCenters] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_service_centers`, []);
  const [employeeOffers, setEmployeeOffers] = useState([]);
  const [employeeCatalogCategories, setEmployeeCatalogCategories] = useState([]);
  const [employeeCatalogProducts, setEmployeeCatalogProducts] = useState([]);
  const [employeeOffersBusy, setEmployeeOffersBusy] = useState(false);
  const [employeeOffersError, setEmployeeOffersError] = useState('');
  const [offerSharePhones, setOfferSharePhones] = useState({});
  const [offerShareFeedback, setOfferShareFeedback] = useState({});
  const [installationServiceBusyId, setInstallationServiceBusyId] = useState('');
  const [serviceComplaints, setServiceComplaints] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_service_complaints`, []);
  const serviceDraftStorageKey = `dk_service_drafts_${profile?.id || profile?.employee_code || 'employee'}`;
  const createEmptyServiceComplaintDraft = () => ({customer_name:'',mobile_number:'',address:'',product_category:'TV',brand:'',model:'',product_source:'outside',purchase_date:'',warranty_status:'unknown',serial_number:'',complaint_details:'',service_center_id:'',service_center_name:'',service_center_phone:'',status:'pending',next_followup_at:''});
  const createEmptyServiceFollowupDraft = (complaint) => ({contact_method:'call',call_result:'',notes:'',service_center_name:complaint?.service_center_name||'',service_center_phone:complaint?.service_center_phone||'',service_request_number:'',repair_cost:'',next_followup_at:'',customer_update:'',status:complaint?.status||'pending'});
  const [serviceComplaintDraft, setServiceComplaintDraft] = useState(() => {
    try { return JSON.parse(window.localStorage.getItem(`${serviceDraftStorageKey}_new`) || 'null') || createEmptyServiceComplaintDraft(); }
    catch { return createEmptyServiceComplaintDraft(); }
  });
  const [serviceCustomerLookup, setServiceCustomerLookup] = useState(null);
  const [serviceCustomerSearching, setServiceCustomerSearching] = useState(false);
  const [serviceComplaintFollowupDrafts, setServiceComplaintFollowupDrafts] = useState(() => {
    try { return JSON.parse(window.localStorage.getItem(`${serviceDraftStorageKey}_followups`) || '{}'); } catch { return {}; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(`${serviceDraftStorageKey}_new`, JSON.stringify(serviceComplaintDraft)); } catch {}
  }, [serviceDraftStorageKey, serviceComplaintDraft]);
  useEffect(() => {
    try { window.localStorage.setItem(`${serviceDraftStorageKey}_followups`, JSON.stringify(serviceComplaintFollowupDrafts)); } catch {}
  }, [serviceDraftStorageKey, serviceComplaintFollowupDrafts]);
  const [serviceComplaintSearch, setServiceComplaintSearch] = useState('');
  const [serviceComplaintStatus, setServiceComplaintStatus] = useState('all');
  const [serviceComplaintBusy, setServiceComplaintBusy] = useState(false);
  const [serviceComplaintEditDrafts, setServiceComplaintEditDrafts] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_service_complaint_edit`, {});
  const [serviceFollowupEditDrafts, setServiceFollowupEditDrafts] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_service_followup_edit`, {});

  const [exchanges, setExchanges] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_exchanges`, []);
  const [exchangeFollowupDrafts, setExchangeFollowupDrafts] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_exchange_followup`, {});
  const [exchangeSearch, setExchangeSearch] = useState('');
  const [exchangeStatusFilter, setExchangeStatusFilter] = useState('all');
  const [exchangeCategoryFilter, setExchangeCategoryFilter] = useState('all');
  const [exchangeFromDate, setExchangeFromDate] = useState('');
  const [exchangeToDate, setExchangeToDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [leadSuccess, setLeadSuccess] = useState(null);
  const [saleSuccess, setSaleSuccess] = useState(null);
  const saleSubmitLockRef = useRef(false); // Prevent repeated sale RPC calls from rapid/double clicks.
  const [correctionRequests, setCorrectionRequests] = useState([]);
  const [attendanceCorrectionRequests, setAttendanceCorrectionRequests] = useState([]);
  const [attendanceCorrectionDraft, setAttendanceCorrectionDraft] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_attendance_correction`, {attendance_id:'',attendance_date:'',field_name:'check_out_at',old_value:'',new_value:'',reason:''});
  const [attendanceCorrectionOpen, setAttendanceCorrectionOpen] = useState(false);
  const [attendanceCorrectionBusy, setAttendanceCorrectionBusy] = useState(false);
  const [attendanceCorrectionRemovePunch, setAttendanceCorrectionRemovePunch] = useState(false);
  const [attendanceCorrectionNotice, setAttendanceCorrectionNotice] = useState('');
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionDraft, setCorrectionDraft] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_correction`, {module:'leads',record_ref:'',field_name:'',old_value:'',new_value:'',reason:''});
  const [adminQueries, setAdminQueries] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_admin_queries`, []);
  const [officialProducts, setOfficialProducts] = useState([]);
  const [officialProductsLoading, setOfficialProductsLoading] = useState(false);
  const [officialProductsError, setOfficialProductsError] = useState('');
  const [employeeNotifications, setEmployeeNotifications] = useEmployeeSessionState(`${employeeDraftPrefix}_cache_notifications`, []);
  const [employeeAttendanceSalary, setEmployeeAttendanceSalary] = useState({loading:false,error:'',employee:null,attendance:[],salaries:[]});
  const [attendancePunchBusy, setAttendancePunchBusy] = useState(false);
  const [attendancePunchNotice, setAttendancePunchNotice] = useState('');
  const [attendancePunchError, setAttendancePunchError] = useState('');
  const [attendanceSelfieFile, setAttendanceSelfieFile] = useState(null);
  const [attendanceSelfiePreview, setAttendanceSelfiePreview] = useState('');
  const [attendancePunchType, setAttendancePunchType] = useState('');
  const [attendanceWorkMode, setAttendanceWorkMode] = useState('store_work');
  const [, setGpsRouteStatus] = useState({state:'idle',lastSavedAt:null,error:''});
  const [attendanceCameraActive, setAttendanceCameraActive] = useState(false);
  const [attendanceCameraError, setAttendanceCameraError] = useState('');
  const [hourlySelfieRequests, setHourlySelfieRequests] = useState([]);
  const [hourlySelfieRequestBusy, setHourlySelfieRequestBusy] = useState(false);
  const [hourlySelfieRequestMessage, setHourlySelfieRequestMessage] = useState('');
  const attendanceVideoRef = useRef(null);
  const attendanceCameraStreamRef = useRef(null);
  const gpsRouteCaptureInFlightRef = useRef(false);
  const gpsRouteLastCaptureRef = useRef(0);
  useEffect(() => () => { const stream=attendanceCameraStreamRef.current; if(stream) stream.getTracks().forEach(track=>track.stop()); }, []);
  useEffect(() => {
    if (active !== 'attendance_salary') return;
    let cancelled = false;
    (async () => {
      setEmployeeAttendanceSalary(v => ({...v, loading:true, error:''}));
      const {data,error} = await supabase.rpc('employee_get_my_attendance_salary');
      if (cancelled) return;
      if (error) setEmployeeAttendanceSalary({loading:false,error:error.message||'వివరాలు లోడ్ కాలేదు.',employee:null,attendance:[],salaries:[]});
      else {
        const attendanceRows = Array.isArray(data?.attendance) ? data.attendance : (typeof data?.attendance === 'string' ? (()=>{try{return JSON.parse(data.attendance)}catch{return []}})() : []);
        const salaryRows = Array.isArray(data?.salaries) ? data.salaries : (typeof data?.salaries === 'string' ? (()=>{try{return JSON.parse(data.salaries)}catch{return []}})() : []);
        setEmployeeAttendanceSalary({loading:false,error:'',employee:data?.employee||null,attendance:attendanceRows.slice().sort((a,b)=>String(b.attendance_date||'').localeCompare(String(a.attendance_date||''))),salaries:salaryRows});
      }
    })();
    return () => { cancelled = true; };
  }, [active]);

  // Browser GPS tracking: foreground best-effort every 5 minutes, IndexedDB queue on network/RPC failure,
  // and immediate recovery/queue sync whenever the page becomes visible or connectivity returns.
  useEffect(() => {
    const employee = employeeAttendanceSalary?.employee;
    const rows = employeeAttendanceSalary?.attendance || [];
    if (!employee?.id) return;
    const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const openPunch = rows.find(r => String(r.attendance_date)===today && r.check_in_at && !r.check_out_at);
    if (!openPunch) {
      setGpsRouteStatus({state:'idle',lastSavedAt:null,error:'డ్యూటీ Check-In active లేదు.'});
      gpsRouteLastCaptureRef.current = 0;
      return;
    }
    let stopped=false;
    let captureTimer=null;
    let retryTimer=null;
    setGpsRouteStatus(v=>({...v,state:'active',error:''}));
    const savePoint = async point => {
      const {error}=await supabase.rpc('employee_record_gps_route_point',{
        p_latitude:point.latitude,p_longitude:point.longitude,p_accuracy_m:point.accuracy_m,p_captured_at:point.captured_at
      });
      if(error) throw error;
    };
    const flushQueue = async () => {
      if(stopped || !navigator.onLine) return;
      try {
        const queued=await dkGpsQueueList();
        for(const point of queued) {
          if(stopped) return;
          try { await savePoint(point); await dkGpsQueueDelete(point.captured_at); }
          catch(err) {
            // A server validation error (e.g. duty already checked out) must not block newer points forever.
            if(/No active Check-In|earlier than Check-In|Invalid GPS capture time/i.test(err?.message||'')) await dkGpsQueueDelete(point.captured_at);
            else break;
          }
        }
      } catch(err) { setGpsRouteStatus(v=>({...v,state:'queued',error:err?.message||'Offline Queue చదవలేకపోయాం.'})); }
    };
    const capture = async force => {
      if(stopped || gpsRouteCaptureInFlightRef.current || !navigator.geolocation) return;
      const now=Date.now();
      if(!force && gpsRouteLastCaptureRef.current && now-gpsRouteLastCaptureRef.current<4*60*1000) return;
      gpsRouteCaptureInFlightRef.current=true;
      try {
        const position=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,timeout:25000,maximumAge:0}));
        if(stopped) return;
        if(position.coords.accuracy>100) throw new Error('GPS Accuracy 100 మీటర్ల కంటే ఎక్కువ. మెరుగైన GPS కోసం బయట ప్రదేశంలో ప్రయత్నించండి.');
        const point={latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy_m:position.coords.accuracy,captured_at:new Date(position.timestamp||Date.now()).toISOString()};
        try {
          if(!navigator.onLine) throw new Error('Internet లేదు. GPS Queueలో భద్రపరిచాం.');
          await savePoint(point);
          gpsRouteLastCaptureRef.current=Date.now();
          setGpsRouteStatus({state:'active',lastSavedAt:point.captured_at,error:''});
        } catch(saveError) {
          await dkGpsQueuePut(point);
          setGpsRouteStatus({state:'queued',lastSavedAt:null,error:'GPS Offline Queueలో ఉంది; Internet వచ్చినప్పుడు Sync అవుతుంది.'});
        }
        await flushQueue();
      } catch(err) {
        setGpsRouteStatus(v=>({...v,state:'error',error:err?.message||'GPS Location పొందలేకపోయాం.'}));
      } finally { gpsRouteCaptureInFlightRef.current=false; }
    };
    const onVisible=()=>{if(document.visibilityState==='visible'){flushQueue();capture(true);}};
    const onOnline=()=>{flushQueue();capture(true);};
    capture(true);
    captureTimer=window.setInterval(()=>capture(false),5*60*1000);
    retryTimer=window.setInterval(()=>{if(document.visibilityState==='visible')flushQueue();},60*1000);
    document.addEventListener('visibilitychange',onVisible);
    window.addEventListener('online',onOnline);
    return ()=>{stopped=true;if(captureTimer)window.clearInterval(captureTimer);if(retryTimer)window.clearInterval(retryTimer);document.removeEventListener('visibilitychange',onVisible);window.removeEventListener('online',onOnline);};
  }, [employeeAttendanceSalary?.employee?.id, employeeAttendanceSalary?.attendance]);
  const loadHourlySelfieRequests = async () => {
    if (!employeeAttendanceSalary?.employee?.id) return;
    const { data, error } = await supabase.rpc('employee_get_my_selfie_requests');
    if (error) { setHourlySelfieRequestMessage(error.message || 'Selfie Requests లోడ్ కాలేదు.'); return; }
    setHourlySelfieRequests(Array.isArray(data) ? data : []);
    setHourlySelfieRequestMessage('');
  };
  useEffect(() => {
    if (active !== 'attendance_salary' || !employeeAttendanceSalary?.employee?.id) return;
    let cancelled = false;
    const refresh = async () => {
      const { data, error } = await supabase.rpc('employee_get_my_selfie_requests');
      if (cancelled) return;
      if (error) setHourlySelfieRequestMessage(error.message || 'Selfie Requests లోడ్ కాలేదు.');
      else { setHourlySelfieRequests(Array.isArray(data) ? data : []); setHourlySelfieRequestMessage(''); }
    };
    refresh();
    const timer = window.setInterval(refresh, 10000);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', onVisible); };
  }, [active, employeeAttendanceSalary?.employee?.id]);

  const submitHourlySelfieRequest = async (request) => {
    if (hourlySelfieRequestBusy) return;
    if (!attendanceSelfieFile) { setHourlySelfieRequestMessage('ముందుగా Live Camera ద్వారా Selfie తీసుకోండి.'); return; }
    setHourlySelfieRequestBusy(true); setHourlySelfieRequestMessage('GPS మరియు Selfie Save అవుతున్నాయి…');
    let uploadedPath = null;
    try {
      if (!navigator.geolocation) throw new Error('ఈ Browserలో GPS అందుబాటులో లేదు.');
      const position = await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,timeout:20000,maximumAge:0}));
      if (position.coords.accuracy > 100) throw new Error('GPS Accuracy 100 మీటర్ల కంటే ఎక్కువగా ఉంది. మళ్లీ ప్రయత్నించండి.');
      const employeeId = employeeAttendanceSalary?.employee?.id;
      if (!employeeId) throw new Error('Employee వివరాలు లోడ్ కాలేదు.');
      const filePath = `${employeeId}/hourly-${request.id}-${Date.now()}.jpg`;
      const { error: uploadError } = await supabase.storage.from('attendance-selfies').upload(filePath, attendanceSelfieFile, {contentType:'image/jpeg',upsert:false});
      if (uploadError) throw uploadError;
      uploadedPath = filePath;
      const { error } = await supabase.rpc('employee_submit_selfie_request', {
        p_request_id: request.id, p_selfie_path: filePath,
        p_latitude: position.coords.latitude, p_longitude: position.coords.longitude,
        p_accuracy_m: position.coords.accuracy, p_captured_at: new Date().toISOString(),
        p_address_text: null
      });
      if (error) throw error;
      setAttendanceSelfieFile(null); setAttendanceSelfiePreview('');
      setHourlySelfieRequestMessage('✓ Selfie + GPS విజయవంతంగా Submit అయింది.');
      await loadHourlySelfieRequests();
    } catch (error) {
      if (uploadedPath) await supabase.storage.from('attendance-selfies').remove([uploadedPath]);
      setHourlySelfieRequestMessage(error?.code===1?'Camera / GPS Permission ఇవ్వండి.':error?.message||'Selfie Submit కాలేదు.');
    } finally { setHourlySelfieRequestBusy(false); }
  };

  const stopAttendanceCamera = () => {
    const stream = attendanceCameraStreamRef.current;
    if (stream) stream.getTracks().forEach(track => track.stop());
    attendanceCameraStreamRef.current = null;
    setAttendanceCameraActive(false);
  };

  useEffect(() => {
    if (attendanceCameraActive && attendanceVideoRef.current && attendanceCameraStreamRef.current) {
      attendanceVideoRef.current.srcObject = attendanceCameraStreamRef.current;
    }
  }, [attendanceCameraActive]);

  const startAttendanceCamera = async () => {
    setAttendanceCameraError('');
    setAttendancePunchError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setAttendanceCameraError('ఈ Browserలో Live Camera అందుబాటులో లేదు. HTTPSలో App తెరిచి Camera Permission ఇవ్వండి.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:1280},height:{ideal:1280}},audio:false});
      attendanceCameraStreamRef.current = stream;
      if (attendanceVideoRef.current) attendanceVideoRef.current.srcObject = stream;
      setAttendanceCameraActive(true);
    } catch (err) {
      setAttendanceCameraError('Live Camera ప్రారంభం కాలేదు. Browser Camera Permission అనుమతించి మళ్లీ ప్రయత్నించండి.');
    }
  };

  const captureAttendanceLiveSelfie = async () => {
    const video = attendanceVideoRef.current;
    if (!video || !video.videoWidth) {
      setAttendanceCameraError('Camera Preview సిద్ధంగా లేదు. కొన్ని క్షణాలు వేచి మళ్లీ ప్రయత్నించండి.');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      ctx.translate(canvas.width, 0); ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      ctx.setTransform(1,0,0,1,0,0);
      const file = await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(new File([blob],`live-selfie-${Date.now()}.jpg`,{type:'image/jpeg'})):reject(new Error('Selfie తయారు కాలేదు.')),'image/jpeg',0.9));
      setAttendanceSelfieFile(file);
      setAttendanceSelfiePreview(URL.createObjectURL(file));
      setAttendanceCameraError('');
      stopAttendanceCamera();
    } catch (err) {
      setAttendanceCameraError(err.message || 'Live Selfie Capture కాలేదు.');
    }
  };


  const submitEmployeeAttendancePunch = async (punchType) => {
    if (attendancePunchBusy) return;
    setAttendancePunchError('');
    setAttendancePunchNotice('');
    if (!attendanceSelfieFile) {
      setAttendancePunchError('ముందుగా Check-In / Check-Out కోసం Selfie తీసుకోండి.');
      return;
    }
    const selfieMime = attendanceSelfieFile.type || 'image/jpeg';
    const selfieName = String(attendanceSelfieFile.name || '').toLowerCase();
    const selfieAllowed = ['image/jpeg','image/jpg','image/png','image/webp'].includes(selfieMime) || (!selfieMime && /\.(jpe?g|png|webp)$/.test(selfieName));
    if (!selfieAllowed || attendanceSelfieFile.size > 5 * 1024 * 1024) {
      setAttendancePunchError('JPG / PNG / WEBP Selfie మాత్రమే ఉపయోగించండి. గరిష్ట పరిమాణం 5 MB.');
      return;
    }
    if (!navigator.geolocation) {
      setAttendancePunchError('ఈ Browserలో GPS అందుబాటులో లేదు. Location అనుమతించండి.');
      return;
    }
    const todayKeyForPunch = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const existingTodayPunch = (employeeAttendanceSalary?.attendance||[]).find(r=>String(r.attendance_date)===todayKeyForPunch);
    const punchWorkMode = punchType==='check_out' ? (existingTodayPunch?.work_mode||attendanceWorkMode) : attendanceWorkMode;
    setAttendancePunchBusy(true);
    setAttendancePunchType(punchType);
    try {
      const position = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, {enableHighAccuracy:true, timeout:20000, maximumAge:0}));
      const {data: authData, error: authError} = await supabase.auth.getUser();
      if (authError || !authData?.user?.id) throw new Error('Login Session దొరకలేదు. మళ్లీ Login చేయండి.');
      const employeeId = employeeAttendanceSalary?.employee?.id;
      if (!employeeId) throw new Error('Employee వివరాలు లోడ్ కాలేదు. Refresh నొక్కి మళ్లీ ప్రయత్నించండి.');
      const uploadMime = selfieMime === 'image/jpg' ? 'image/jpeg' : selfieMime;
      const ext = uploadMime === 'image/png' ? 'png' : uploadMime === 'image/webp' ? 'webp' : 'jpg';
      const filePath = `${employeeId}/${new Date().toISOString().replace(/[:.]/g,'-')}-${punchType}.${ext}`;
      const {error: uploadError} = await supabase.storage.from('attendance-selfies').upload(filePath, attendanceSelfieFile, {contentType:uploadMime, upsert:false});
      if (uploadError) throw uploadError;
      // Save the boundary GPS point as the route start/end as well as the attendance punch.
      if (punchType === 'check_out') {
        const {error:routeEndError} = await supabase.rpc('employee_record_gps_route_point',{
          p_latitude:position.coords.latitude,p_longitude:position.coords.longitude,
          p_accuracy_m:position.coords.accuracy,p_captured_at:new Date(position.timestamp||Date.now()).toISOString()
        });
        if (routeEndError) console.warn('Final GPS route point was not saved:',routeEndError.message);
      }
      const {data, error} = await supabase.rpc('employee_submit_attendance_punch', {
        p_punch_type:punchType,
        p_latitude:position.coords.latitude,
        p_longitude:position.coords.longitude,
        p_accuracy_m:position.coords.accuracy,
        p_selfie_path:filePath,
        p_work_mode:punchWorkMode
      });
      if (error) {
        await supabase.storage.from('attendance-selfies').remove([filePath]);
        throw error;
      }
      if (punchType === 'check_in') {
        const {error:routeStartError} = await supabase.rpc('employee_record_gps_route_point',{
          p_latitude:position.coords.latitude,p_longitude:position.coords.longitude,
          p_accuracy_m:position.coords.accuracy,p_captured_at:new Date(position.timestamp||Date.now()).toISOString()
        });
        if (routeStartError) console.warn('Initial GPS route point was not saved:',routeStartError.message);
        gpsRouteLastCaptureRef.current = Date.now();
      }
      setAttendancePunchNotice(`${punchType==='check_in'?'Check-In':'Check-Out'} విజయవంతంగా నమోదు అయింది. GPS దూరం: ${data?.distance_meters ?? '—'} మీటర్లు.`);
      setAttendanceSelfieFile(null);
      setAttendanceSelfiePreview('');
      const {data: refreshed, error: refreshError} = await supabase.rpc('employee_get_my_attendance_salary');
      if (!refreshError) setEmployeeAttendanceSalary(v=>({...v,loading:false,error:'',employee:refreshed?.employee||v.employee,attendance:refreshed?.attendance||[],salaries:refreshed?.salaries||[]}));
    } catch (error) {
      const msg = error?.code === 1 ? 'Camera / GPS Location Permission ఇవ్వండి.' : error?.code === 2 ? 'GPS Location దొరకలేదు. బయట ప్రదేశంలో మళ్లీ ప్రయత్నించండి.' : error?.code === 3 ? 'GPS సమయం ముగిసింది. మళ్లీ ప్రయత్నించండి.' : (error?.message || 'Attendance నమోదు కాలేదు.');
      setAttendancePunchError(msg);
    } finally {
      setAttendancePunchBusy(false);
      setAttendancePunchType('');
    }
  };


  const [teamChatMessages, setTeamChatMessages] = useState([]);
  const [teamChatDraft, setTeamChatDraft] = useState('');
  const [teamChatImage, setTeamChatImage] = useState(null);
  const [teamChatBusy, setTeamChatBusy] = useState(false);
  const [teamChatNotice, setTeamChatNotice] = useState('');
  const [querySubject, setQuerySubject] = useState('');
  const [queryMessage, setQueryMessage] = useState('');
  const emptyLeadForm = {surname:'', name:'', mobile:'', alternate:'', address:'', category:'TV', product_master_id:'', brand:'', details:'', source:'field_visit', expected:'', expectedTime:'', budget:'', priority:'medium', remarks:''};
  const [leadForm, setLeadForm] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_lead_form`, emptyLeadForm);
  const splitCustomerName = (value='') => { const parts=String(value||'').trim().split(/\s+/).filter(Boolean); return {surname:parts.length>1?parts[0]:'', name:parts.length>1?parts.slice(1).join(' '):(parts[0]||'')}; };
  const combinedLeadCustomerName = `${String(leadForm.surname||'').trim()} ${String(leadForm.name||'').trim()}`.trim();
  const [myLeadSearch, setMyLeadSearch] = useState('');
  const [myLeadCategory, setMyLeadCategory] = useState('all');
  const [myLeadFromDate, setMyLeadFromDate] = useState('');
  const [myLeadToDate, setMyLeadToDate] = useState('');
  const [myLeadStatus, setMyLeadStatus] = useState('all');
  const [leadMobileChecked, setLeadMobileChecked] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_lead_mobile_checked`, false);
  const [leadCustomerMatch, setLeadCustomerMatch] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_lead_customer_match`, null);
  const [leadCustomerHistory, setLeadCustomerHistory] = useState(null);
  const [customerPopupOpen, setCustomerPopupOpen] = useState(false);
  const [customerPhotoFile, setCustomerPhotoFile] = useState(null);
  const [customerPhotoPreview, setCustomerPhotoPreview] = useState('');
  const [customerPhotoUploading, setCustomerPhotoUploading] = useState(false);
  const [customerPhotoStatus, setCustomerPhotoStatus] = useState('');
  const [leadMobileSearching, setLeadMobileSearching] = useState(false);
  const emptyFollowForm = {lead_id:'', scheduled_at:'', response:'', notes:''};
  const [followForm, setFollowForm] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_quick_followup_form`, emptyFollowForm);
  const [rescheduleDrafts, setRescheduleDrafts] = useState({});
  const [rescheduleHistoryPreview, setRescheduleHistoryPreview] = useState(null);
  const [customerHistoryLeadId, setCustomerHistoryLeadId] = useState('');
  const [customerHistoryProofUrls, setCustomerHistoryProofUrls] = useState({});
  const [customerHistoryProofLoading, setCustomerHistoryProofLoading] = useState(false);
  // Lock the page behind the customer report so follow-up cards cannot scroll over it.
  useEffect(() => {
    if (!customerHistoryLeadId) return undefined;
    const previousBodyOverflow = document.body.style.overflow;
    const previousBodyOverscroll = document.body.style.overscrollBehavior;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    const previousHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';
    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.body.style.overscrollBehavior = previousBodyOverscroll;
      document.documentElement.style.overflow = previousHtmlOverflow;
      document.documentElement.style.overscrollBehavior = previousHtmlOverscroll;
    };
  }, [customerHistoryLeadId]);
  const [expandedFollowupLead, setExpandedFollowupLead] = usePersistentEmployeeDraft(`${employeeDraftPrefix}_expanded_quick_followup`, {});
  const [offerShareLeadId, setOfferShareLeadId] = useState('');
  const [offerShareCategoryByLead, setOfferShareCategoryByLead] = useState({});
  const emptySaleItem = () => ({category:'', product:'', product_master_id:'', brand:'', model:'', quantity:1, unit_price:'', down_payment:'0', installation:false, service_center_id:'', service_center_name:'', service_center_phone:'', serial:'', order_ref:'', contact:'', installation_address:'', remarks:'', exchange:false, old_product_name:'', old_brand_model:'', old_condition:'', old_description:'', old_received:false, exchange_due_at:'', wifi_required:false, wifi_provider:'', wifi_provider_name:'', wifi_provider_phone:'', wifi_price:'', wifi_location_url:'', wifi_remarks:''});
  const [saleLeadId, setSaleLeadId] = useState('');
  const [saleCustomerSearch, setSaleCustomerSearch] = useState('');
  const [saleHistoryLeads, setSaleHistoryLeads] = useState([]);
  const [saleHistorySearching, setSaleHistorySearching] = useState(false);
  const [saleHistoryError, setSaleHistoryError] = useState('');
  const saleHistoryRequestRef = useRef(0);
  const [saleItems, setSaleItems] = useState([emptySaleItem()]);
  const [wifiRequests, setWifiRequests] = useState([]);
  const [wifiFollowupDrafts, setWifiFollowupDrafts] = useState({});
  const [wifiDirectForm, setWifiDirectForm] = useState({name:'',mobile:'',address:'',provider:'',provider_name:'',provider_phone:'',quoted_price:'',location_url:'',remarks:''});
  const [wifiDirectLookup, setWifiDirectLookup] = useState(null);
  const [wifiDirectBusy, setWifiDirectBusy] = useState(false);
  const updateSaleItem = (index, patch) => setSaleItems(items => items.map((item, i) => i === index ? {...item, ...patch} : item));
  const addSaleItem = () => setSaleItems(items => [...items, {...emptySaleItem(), category: officialProductCategories[0] || ''}]);
  const removeSaleItem = (index) => setSaleItems(items => items.length > 1 ? items.filter((_, i) => i !== index) : items);
  const employeeId = profile?.id;
  const canLeads = permissions?.['leads.view_assigned'] || permissions?.['leads.manage'];
  const canSales = permissions?.['sales.create_closing'] === true || permissions?.['sales.manage'] === true || permissions?.['employees.manage'] === true;
  const canViewSales = canSales || permissions?.['sales.view_permitted'] === true || permissions?.['reports.view_permitted'] === true;
  const canInstall = permissions?.['installation.manage'] === true || permissions?.['employees.manage'] === true;
  const canService = permissions?.['service.manage'] === true || permissions?.['employees.manage'] === true;
  const canExchange = canSales || permissions?.['reports.view_permitted'] === true;
  const canIncentives = permissions?.['incentives.view_permitted'] === true || permissions?.['employees.manage'] === true;

  useEffect(() => {
    if (!leadSuccess) return undefined;
    const timer = window.setTimeout(() => setLeadSuccess(null), 4800);
    return () => window.clearTimeout(timer);
  }, [leadSuccess]);

  // Work progress is calculated only from records already loaded under the
  // employee's existing Supabase/RLS permissions; no new table or RPC is used.
  const progressTasks = [
    ...followups.map(x => ({ type: 'Follow-up', done: ['completed', 'done', 'closed'].includes(String(x.status || '').toLowerCase()) })),
    ...installations.map(x => ({ type: 'Installation', done: ['completed', 'done', 'closed'].includes(String(x.status || '').toLowerCase()) })),
    ...exchanges.map(x => ({ type: 'Exchange', done: ['received', 'completed', 'collected', 'closed'].includes(String(x.status || '').toLowerCase()) || !!x.received_at })),
    ...wifiRequests.flatMap(r => (r.followups || []).map(x => ({ type: 'WiFi Follow-up', done: true })))
  ];
  const workProgressTotal = progressTasks.length;
  const workProgressDone = progressTasks.filter(x => x.done).length;
  const workProgressPercent = workProgressTotal ? Math.round((workProgressDone / workProgressTotal) * 100) : 0;
  const workProgressByType = ['Follow-up', 'Installation', 'Exchange', 'WiFi Follow-up'].map(type => {
    const rows = progressTasks.filter(x => x.type === type);
    return { type, total: rows.length, done: rows.filter(x => x.done).length };
  });

  // Page-aware progress: show a relevant completion rate on task pages;
  // use overall work progress on pages without a completion workflow.
  const activeProgressType = active === 'followups' ? 'Follow-up'
    : active === 'installations' ? 'Installation'
    : active === 'exchanges' ? 'Exchange'
    : active === 'wifi' ? 'WiFi Follow-up' : null;
  const activeProgressItem = activeProgressType
    ? workProgressByType.find(x => x.type === activeProgressType)
    : null;
  const activeProgressPercent = activeProgressItem
    ? (activeProgressItem.total ? Math.round(activeProgressItem.done / activeProgressItem.total * 100) : 0)
    : workProgressPercent;
  const activeProgressLabel = activeProgressType || 'Overall Work';
  const activeProgressRemaining = activeProgressItem
    ? Math.max(0, activeProgressItem.total - activeProgressItem.done)
    : Math.max(0, workProgressTotal - workProgressDone);

  useEffect(() => {
    const allowedTabs = ['dashboard', 'offers', canLeads ? 'myleads' : null, canLeads ? 'leads' : null, canLeads ? 'followups' : null, canSales ? 'sales' : null, canInstall ? 'installations' : null, canService ? 'service' : null, canExchange ? 'exchanges' : null, 'wifi', 'attendance_salary', canIncentives ? 'incentives' : null, 'records', 'queries', 'chat', 'notifications'].filter(Boolean);
    if (!allowedTabs.includes(active)) setActive(allowedTabs[0]);
  }, [canLeads, canSales, canInstall, canService, canExchange, canIncentives, active]);

  useEffect(() => {
    try { window.localStorage.setItem(`dk_employee_active_tab_${profile?.id || profile?.employee_code || 'employee'}`, active); }
    catch { /* Storage may be unavailable; navigation still works in memory. */ }
  }, [active]);

  function navigateToTab(tab) {
    const allowed = { dashboard: true, offers: true, leads: !!canLeads, myleads: !!canLeads, followups: !!canLeads, sales: !!canSales, exchanges: !!canExchange, installations: !!canInstall, service: !!canService, incentives: !!canIncentives, wifi: true, attendance_salary: true, records: true, queries: true, chat: true, notifications: true };
    if (!allowed[tab]) return;
    setNotice('');
    setActive(tab);
    if (tab === 'leads') loadActiveProductMaster();
  }

  function openOfferShareForLead(lead) {
    if (!lead) return;
    const nextOpen = offerShareLeadId === lead.id ? '' : lead.id;
    setOfferShareLeadId(nextOpen);
    if (nextOpen) {
      // The employee must choose what this customer is asking for now.
      // Do not silently force the lead's original category or another category.
      setOfferShareCategoryByLead(current => ({ ...current, [lead.id]: '' }));
      if (!employeeOffersBusy) loadEmployeeOffers();
    }
  }

  function offerShareMessage(offer, customerName='Customer') {
    const clean = value => String(value || '').replace(/\\n/g, '\n').trim();
    const offerName = clean(offer.offer_name) || 'Special Offer';
    const offerDetails = clean(offer.offer_details) || 'మరిన్ని వివరాలకు మమ్మల్ని సంప్రదించండి.';
    const category = clean(offer.product_category) || 'Other';
    const formatOfferDate = value => {
      const raw = clean(value);
      const match = raw.match(/^(\\d{4})-(\\d{2})-(\\d{2})/);
      return match ? `${match[3]}-${match[2]}-${match[1]}` : raw;
    };
    const from = formatOfferDate(offer.valid_from);
    const to = formatOfferDate(offer.valid_to);
    return [
      '*🙏 నమస్కారం అండి,*',
      '',
      '*DIGI KART DIGITALS*',
      '*మీ కోసం ప్రత్యేక ఆఫర్!*',
      '',
      `🎁 *${offerName}*`,
      '',
      '*ఆఫర్ వివరాలు:*',
      offerDetails,
      '',
      `🏷️ *Category:* ${category}`,
      `📅 *Validity:* ${from}${from && to ? ' నుండి ' : ''}${to}`,
      '',
      '━━━━━━━━━━━━━━',
      '*📍 CONTACT DETAILS*',
      '*Digi Kart Digitals*',
      'నల్ల గాంధీ బొమ్మ ఎదురుగా, సంత బజార్, చీరాల-523155',
      
      '*📞 Phone:* 9347483456',
      '━━━━━━━━━━━━━━',
      '',
      'మరిన్ని వివరాల కోసం మమ్మల్ని సంప్రదించండి.',
      '*ధన్యవాదాలు!*',
      '*Digi Kart Digitals*'
    ].join('\n');
  }
  async function shareOfferPosterImage(offer, customerName='Customer') {
    const mediaItem = (offer?.media || []).slice().sort((a,b)=>(a.sort_order||0)-(b.sort_order||0))[0];
    const mediaUrl = mediaItem?.media_url || offer?.poster_url;
    if (!mediaUrl) {
      setNotice('ఈ Offerకు Photo లేదా Video లేదు.');
      return;
    }
    const text = offerShareMessage(offer, customerName);
    try {
      const response = await fetch(mediaUrl);
      if (!response.ok) throw new Error('Poster download failed');
      const blob = await response.blob();
      const mime = blob.type || 'image/jpeg';
      const ext = mime.includes('mp4') ? 'mp4' : mime.includes('webm') ? 'webm' : mime.includes('quicktime') ? 'mov' : mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
      const file = new File([blob], `DigiKart-Offer-${offer.id}.${ext}`, {type:mime});
      if (navigator.share && navigator.canShare && navigator.canShare({files:[file]})) {
        await navigator.share({files:[file],title:offer.offer_name || 'Digi Kart Digitals Offer',text});
      } else {
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl; anchor.download = file.name; anchor.click();
        setTimeout(()=>URL.revokeObjectURL(objectUrl),1500);
        setNotice('Media Download అయింది. WhatsAppలో Attach చేసి Description పంపండి.');
      }
    } catch (error) {
      if (error?.name !== 'AbortError') setNotice('Photo / Video Share కాలేదు. మళ్లీ ప్రయత్నించండి లేదా Download చేసి WhatsAppలో Attach చేయండి.');
    }
  }

  function shareOfferToPhone(offer, rawPhone, customerName='Customer') {
    const digits = phoneDigits(rawPhone || '');
    if (!/^\d{10}$/.test(digits)) {
      setNotice('దయచేసి సరైన 10 అంకెల Customer WhatsApp Number నమోదు చేయండి.');
      return;
    }
    const whatsappNumber = `91${digits}`;
    const message = offerShareMessage(offer, customerName);
    const url = `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(message)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    setNotice('Customer WhatsApp Chat తెరిచింది. అదే Offer Posterను క్రింది Share Poster Image బటన్ ద్వారా Attach చేసి పంపండి.');
  }

  function shareOfferWithFollowupCustomer(lead, customer, offer) {
    const rawPhone = phoneDigits(customer?.mobile_number || '');
    if (!rawPhone) {
      setNotice('ఈ Customer‌కు Mobile Number నమోదు కాలేదు. Number నమోదు చేసి Offer Share చేయండి.');
      return;
    }
    shareOfferToPhone(offer, rawPhone, customer?.full_name || 'Customer');
  }

  function shareCatalogProduct(product, rawPhone, customerName='Customer') {
    const phone = phoneDigits(rawPhone || '');
    if (!/^\d{10}$/.test(phone)) {
      setNotice('దయచేసి సరైన 10 అంకెల Customer WhatsApp Number నమోదు చేయండి.');
      return;
    }
    const message = offerShareMessage({
      offer_name:product.product_name,
      offer_details:[product.description,product.brand,product.model,product.condition_details ? `Condition: ${product.condition_details}` : '',product.warranty_details ? `Warranty: ${product.warranty_details}` : '',`Price: ₹${Number(product.selling_price||0).toLocaleString('en-IN')}`].filter(Boolean).join('\n'),
      product_category:product.category?.category_name || 'Other'
    },customerName);
    window.open(`https://wa.me/91${phone}?text=${encodeURIComponent(message)}`,'_blank','noopener,noreferrer');
  }

  async function shareCatalogProductMedia(product) {
    const mediaItems = [
      ...(product.media || []),
      ...(product.photos || []).map(photo=>({media_type:'image',media_url:photo.image_url,file_name:product.product_name}))
    ].sort((a,b)=>(a.sort_order||0)-(b.sort_order||0));
    const item = mediaItems[0];
    if (!item?.media_url) { setNotice('ఈ Product‌కు Photo / Video లేదు. Product Detailsను WhatsAppలో Share చేయవచ్చు.'); return; }
    await shareOfferPosterImage({
      id:product.id,offer_name:product.product_name,
      offer_details:[product.description,product.warranty_details].filter(Boolean).join('\n'),
      product_category:product.category?.category_name || 'Other',
      valid_from:'',valid_to:'',
      media:[item]
    });
  }

  // Offer-share category choices come only from currently active, in-date Admin offers.
  // Normalize keys to avoid duplicate entries such as AC / ac or TV / TV with spaces.
  const employeeOfferCategories = Array.from(new Map(
    [
      ...employeeOffers.map(offer => String(offer.product_category || '').trim()),
      ...employeeCatalogCategories.map(category => String(category.category_name || '').trim())
    ]
      .filter(Boolean)
      .map(category => [category.toLocaleLowerCase(), category])
  ).values()).sort((a, b) => a.localeCompare(b));

  function selectedOfferCategoryForLead(lead) {
    const requested = String(offerShareCategoryByLead[lead.id] || '').trim().toLocaleLowerCase();
    return employeeOfferCategories.find(category => category.toLocaleLowerCase() === requested) || '';
  }

  async function loadEmployeeOffers() {
    setEmployeeOffersBusy(true);
    setEmployeeOffersError('');
    try {
      const today = new Date();
      const todayKey = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
      const [offersResult,categoriesResult,productsResult] = await Promise.all([
        supabase.from('dk_promotional_offers')
          .select('id,offer_name,offer_details,product_category,valid_from,valid_to,status,poster_url,created_at,media:dk_promotional_offer_media(id,media_type,media_url,mime_type,file_name,sort_order)')
          .eq('status','active').lte('valid_from',todayKey).gte('valid_to',todayKey)
          .order('created_at',{ascending:false}).limit(100),
        supabase.from('dk_offer_categories')
          .select('id,category_name,is_active,is_visible_to_employees,sort_order')
          .eq('is_active',true).eq('is_visible_to_employees',true)
          .order('sort_order').order('category_name'),
        supabase.from('dk_offer_products')
          .select('id,category_id,product_name,brand,model,product_type,condition_details,description,selling_price,mrp,warranty_details,availability_status,is_active,is_visible_to_employees,category:dk_offer_categories(id,category_name,is_active,is_visible_to_employees),photos:dk_offer_product_photos(id,image_url,storage_path,sort_order),media:dk_offer_product_media(id,media_type,media_url,mime_type,file_name,sort_order),offer_links:dk_offer_product_links(offer_id)')
          .eq('is_active',true).eq('is_visible_to_employees',true).eq('availability_status','available')
          .order('created_at',{ascending:false}).limit(300)
      ]);
      if (offersResult.error) throw offersResult.error;
      if (categoriesResult.error) throw categoriesResult.error;
      if (productsResult.error) throw productsResult.error;
      setEmployeeOffers(offersResult.data || []);
      setEmployeeCatalogCategories(categoriesResult.data || []);
      setEmployeeCatalogProducts((productsResult.data || []).filter(product =>
        product.category?.is_active && product.category?.is_visible_to_employees
      ));
    } catch (error) {
      setEmployeeOffersError(error?.message || 'Offers చదవలేకపోయాం.');
      setEmployeeOffers([]);
    } finally { setEmployeeOffersBusy(false); }
  }

  useEffect(() => {
    if (active === 'offers') loadEmployeeOffers();
  }, [active]);

  async function loadData() {
    if (!employeeId) return;
    setBusy(true); setNotice('');
    const [l, f, contactResult, interactionResult, i, exchangeResult, reopenResult, queryResult, salesResult, allocationResult, serviceCenterResult, serviceComplaintResult] = await Promise.all([
      (canLeads || canSales) ? supabase.from('leads').select('id,lead_code,customer_id,product_category,product_brand_model,requirement_details,employee_remarks,status,priority,created_at,original_lead_owner_id,expected_purchase_date,approximate_budget,lead_source,customer:customers(id,full_name,mobile_number,address,photo_path)').order('created_at',{ascending:false}).limit(150) : Promise.resolve({data:[],error:null}),
      canLeads ? supabase.from('lead_followups').select('id,lead_id,scheduled_at,status,customer_response,followup_notes,task_assignee_id,created_at,completed_at').order('scheduled_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null}),
      canLeads ? supabase.from('lead_contact_attempts').select('id,lead_id,contact_method,contact_result,notes,attempted_at,performed_by').order('attempted_at',{ascending:false}).limit(500) : Promise.resolve({data:[],error:null}),
      canLeads ? supabase.from('lead_contact_interaction_details').select('*').order('created_at',{ascending:false}).limit(500) : Promise.resolve({data:[],error:null}),
      canInstall ? supabase.from('installation_tasks').select('id,task_code,status,created_at,current_assignee_id,sale_item_id,customer_id,customer:customers!installation_tasks_customer_id_fkey(id,full_name,mobile_number,address,photo_path),item:sale_items(product_name,product_category,brand,model,quantity,sale:sales(sale_code,sale_date,customer_id,customer:customers(id,full_name,mobile_number,address,photo_path)),detail:sale_installation_details(installation_address,customer_contact_number,serial_number,imei,order_reference,purchase_date,remarks)),service_case:installation_service_cases(id,service_center_name,service_center_phone,service_request_number,service_description,last_contacted_at,next_followup_at,customer_update,updated_at,followups:installation_service_followups(id,service_center_name,service_center_phone,service_request_number,call_result,notes,next_followup_at,customer_message,created_at,created_by))').order('created_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null}),
      canExchange ? supabase.from('exchange_records').select('id,exchange_code,sale_id,sale_item_id,customer_id,old_product_name,old_brand_model,old_product_condition,old_product_description,status,followup_due_at,current_assignee_id,received_at,received_by,created_at,customer:customers(id,full_name,mobile_number,address,photo_path),item:sale_items(id,product_name,product_category,brand,model,quantity),sale:sales(sale_code,items:sale_items(id,product_name,product_category,brand,model,quantity))').order('created_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null}),
      supabase.from('lead_reopen_requests').select('id,lead_id,status,requester_relation,new_cycle_lead_id,created_at').eq('requester_employee_id', employeeId).order('created_at',{ascending:false}).limit(100),
      supabase.from('employee_admin_queries').select('id,subject,message,status,admin_reply,created_at,replied_at').eq('employee_id', employeeId).order('created_at',{ascending:false}).limit(100),
      canViewSales ? supabase.from('sales').select('id,sale_code,lead_id,customer_id,sale_date,sale_closer_id,entered_by,status,remarks,created_at,customer:customers(id,full_name,mobile_number,address),items:sale_items(*)').order('created_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null}),
      canIncentives ? supabase.from('incentive_allocations').select('id,incentive_record_id,employee_id,allocation_type,percentage,amount,created_at').eq('employee_id', employeeId).order('created_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null}),
      (canInstall || canSales || canService) ? supabase.from('service_centers').select('id,company_name,phone_number,is_active').eq('is_active',true).order('company_name',{ascending:true}) : Promise.resolve({data:[],error:null}),
      (canService || permissions?.['reports.view_permitted'] === true) ? supabase.from('service_complaints').select('id,complaint_code,customer_id,customer:customers(id,full_name,mobile_number,address),customer_name,mobile_number,address,product_category,brand,model,product_source,purchase_date,warranty_status,serial_number,complaint_details,service_center_id,service_center_name,service_center_phone,status,next_followup_at,created_at,created_by,created_by_employee:employees!service_complaints_created_by_fkey(full_name,employee_code),assigned_to,completed_at,completed_by,completion_notes,completed_by_employee:employees!service_complaints_completed_by_fkey(full_name,employee_code),followups:service_complaint_followups(id,complaint_id,employee_id,employee:employees!service_complaint_followups_employee_id_fkey(full_name,employee_code),contact_method,call_result,notes,service_center_name,service_center_phone,service_request_number,repair_cost,next_followup_at,customer_update,status_after,created_at),edits:service_complaint_edit_audit(id,followup_id,record_type,edited_by,edited_at,old_values,new_values,editor:employees!service_complaint_edit_audit_edited_by_fkey(full_name,employee_code))').order('created_at',{ascending:false}).limit(500) : Promise.resolve({data:[],error:null})
    ]);
    // Read only opaque IDs of Admin-soft-deleted operational records. Details and reasons stay Admin-only.
    let deletedRefs = [];
    let deletedRefsAvailable = true;
    try {
      const deletedRefResult = await supabase.rpc('dk_employee_list_admin_deleted_refs');
      if (deletedRefResult.error) throw deletedRefResult.error;
      deletedRefs = deletedRefResult.data || [];
    } catch (deletedRefError) {
      deletedRefsAvailable = false;
      setNotice('కొన్ని వివరాలు ప్రస్తుతం లోడ్ కాలేదు. Refresh చేసి మళ్లీ ప్రయత్నించండి.');
    }
    const deletedIdSet = (table) => new Set(deletedRefs.filter(x => x.table_name === table).map(x => String(x.record_id)));
    const isDeleted = (table, id) => deletedIdSet(table).has(String(id));

    // WiFi installation requests and their repeated provider follow-ups. These tables are added by the separate WiFi migration.
    let wifiData = [];
    {
      const wifiResult = await supabase.from('wifi_requests')
        .select('id,sale_id,sale_item_id,customer_id,lead_id,provider,provider_name,provider_phone,quoted_price,location_url,remarks,status,assigned_to,claimed_at,created_at,updated_at,customer:customers(full_name,mobile_number,address),followups:wifi_followups(id,provider,provider_name,provider_phone,quoted_price,location_url,comments,installation_status,next_followup_at,created_at,created_by)')
        .order('created_at',{ascending:false}).limit(300);
      if (wifiResult.error) setNotice('WiFi Follow-up వివరాలు చదవలేకపోయాం. WiFi SQL Migration అమలైందో చూడండి: ' + wifiResult.error.message);
      wifiData = wifiResult.data || [];
    }
    // Employee's own correction requests. RLS limits this list to the signed-in employee.
    // Resolve original Lead Owner names for Sale Entry display. This is a
    // read-only lookup; existing RLS remains authoritative and failures are non-blocking.
    const leadOwnerIds = [...new Set((l.data || []).map(row => row.original_lead_owner_id).filter(Boolean))];
    if (leadOwnerIds.length) {
      const ownerResult = await supabase.from('employees')
        .select('id,full_name,employee_code').in('id', leadOwnerIds).limit(300);
      if (!ownerResult.error) {
        setLeadOwnersById(Object.fromEntries((ownerResult.data || []).map(row => [row.id, row])));
      } else {
        setLeadOwnersById({});
      }
    } else {
      setLeadOwnersById({});
    }
    const correctionResult = await supabase.from('correction_requests')
      .select('id,module,record_ref,field_name,old_value,new_value,reason,status,admin_note,created_at,reviewed_at')
      .eq('requested_by', employeeId).order('created_at',{ascending:false}).limit(200);
    if (correctionResult.error) setNotice('Correction Requests చదవలేకపోయాం: ' + correctionResult.error.message + ' · DEMOలో Global Correction SQL Migration అమలైందో చూడండి.');
    setCorrectionRequests(correctionResult.data || []);
    // Use the customer row joined through the lead foreign key as a fallback.
    let customerMap = Object.fromEntries((l.data || [])
      .filter(x => x.customer_id && x.customer)
      .map(x => [x.customer_id, Array.isArray(x.customer) ? (x.customer[0] || {}) : x.customer]));
    const customerIds = [...new Set((l.data || []).map(x => x.customer_id).filter(Boolean))];
    if (customerIds.length) {
      const c = await supabase.from('customers').select('id,full_name,mobile_number,address,photo_path').in('id', customerIds);
      if (c.error) {
        setNotice('Customer వివరాలు చదవడంలో సమస్య: ' + c.error.message);
      } else {
        customerMap = { ...customerMap, ...Object.fromEntries((c.data || []).map(x => [x.id, x])) };
      }
    }
    // Resolve private customer-photo paths into short-lived signed URLs for Lead cards.
    const photoPaths = [...new Set(Object.values(customerMap).map(x => x?.photo_path).filter(Boolean))];
    const signedPhotoByPath = {};
    await Promise.all(photoPaths.map(async path => {
      const { data, error } = await supabase.storage.from('customer-photos').createSignedUrl(path, 3600);
      if (!error && data?.signedUrl) signedPhotoByPath[path] = data.signedUrl;
    }));
    customerMap = Object.fromEntries(Object.entries(customerMap).map(([id, customer]) => [
      id, { ...customer, photo_signed_url: customer?.photo_path ? (signedPhotoByPath[customer.photo_path] || '') : '' }
    ]));
    let incentiveRecords = [];
    const incentiveIds = [...new Set((allocationResult.data || []).map(x => x.incentive_record_id).filter(Boolean))];
    if (incentiveIds.length) {
      const ir = await supabase.from('incentive_records').select('id,sale_item_id,rate_id,incentive_base,total_incentive,lead_owner_id,sale_closer_id,calculation_status,payment_status,calculated_at,reopen_incentive_mode,special_bonus_amount,item:sale_items(id,product_name,product_category,brand,model,quantity,sale:sales(sale_code,sale_date,lead_id,customer_id,customer:customers(full_name,mobile_number,address)))').in('id', incentiveIds).limit(300);
      if (!ir.error) incentiveRecords = ir.data || [];
      else setNotice('Incentive Records చదవడంలో సమస్య: ' + ir.error.message);
    }
    const errors = [l.error,f.error,i.error,exchangeResult.error,reopenResult.error,queryResult.error,salesResult.error,allocationResult.error,serviceCenterResult.error,serviceComplaintResult.error].filter(Boolean);
    if (errors.length) setNotice('డేటాబేస్ చదవడంలో సమస్య: '+errors.map(x=>x.message).join(' | '));
    if (canLeads && contactResult.error) setNotice('Contact Attempts పట్టిక చదవలేకపోయాం. Demoలో V4 SQL అమలైందో చూడాలి: ' + contactResult.error.message);
    if (canLeads && interactionResult.error) setNotice('Interaction Details చదవలేకపోయాం. DEMOలో Contact Interaction SQL అమలు చేయాలి: ' + interactionResult.error.message);
    // Employee workspace privacy: retain only Leads owned by this employee or
    // explicitly assigned to them for follow-up. RLS remains the real security
    // boundary; these client-side scopes prevent broad permitted queries from
    // mixing another employee's personal records into this workspace.
    const rawLeads = l.data || [];
    const rawFollowups = f.data || [];
    const scopedLeadRows = rawLeads.filter(row =>
      row.original_lead_owner_id === employeeId ||
      rawFollowups.some(task => task.lead_id === row.id && task.task_assignee_id === employeeId)
    );
    const scopedLeadIds = new Set(scopedLeadRows.map(row => row.id));

    const scopedFollowups = rawFollowups.filter(task =>
      scopedLeadIds.has(task.lead_id) &&
      (scopedLeadRows.some(row => row.id === task.lead_id && row.original_lead_owner_id === employeeId) ||
       task.task_assignee_id === employeeId)
    );
    const scopedContactAttempts = (contactResult.data || []).filter(row => scopedLeadIds.has(row.lead_id));
    const scopedAttemptIds = new Set(scopedContactAttempts.map(row => row.id));
    const scopedInteractionDetails = (interactionResult.data || []).filter(row => scopedAttemptIds.has(row.contact_attempt_id));

    // A Sale is visible to its closer/creator and to the original owner of its
    // Lead. This preserves the agreed owner/closer incentive split.
    const rawSales = salesResult.data || [];
    const scopedSales = rawSales.filter(sale => {
      const lead = rawLeads.find(row => row.id === sale.lead_id);
      return sale.sale_closer_id === employeeId ||
        sale.entered_by === employeeId ||
        lead?.original_lead_owner_id === employeeId;
    });
    const scopedSaleIds = new Set(scopedSales.map(row => row.id));
    const scopedExchanges = (exchangeResult.data || []).filter(row =>
      row.current_assignee_id === employeeId ||
      row.received_by === employeeId ||
      scopedSaleIds.has(row.sale_id)
    );
    const scopedWifiRequests = wifiData.filter(row =>
      row.assigned_to === employeeId ||
      scopedSaleIds.has(row.sale_id) ||
      scopedLeadIds.has(row.lead_id)
    );

    // Reversible soft-delete is enforced in employee views: records remain in the
    // database for safe restoration, but active tombstones hide them from employees.
    // If the tombstone RPC is unavailable, do not silently pretend filtering succeeded.
    const visibleLeads = deletedRefsAvailable ? scopedLeadRows.filter(row => !isDeleted('leads', row.id) && !isDeleted('customers', row.customer_id)) : [];
    const visibleLeadIds = new Set(visibleLeads.map(row => row.id));
    const visibleFollowups = deletedRefsAvailable ? scopedFollowups.filter(row => !isDeleted('lead_followups', row.id) && visibleLeadIds.has(row.lead_id)) : [];
    const visibleContactAttempts = deletedRefsAvailable ? scopedContactAttempts.filter(row => !isDeleted('lead_contact_attempts', row.id) && visibleLeadIds.has(row.lead_id)) : [];
    const visibleAttemptIds = new Set(visibleContactAttempts.map(row => row.id));
    const visibleInteractionDetails = scopedInteractionDetails.filter(row => visibleAttemptIds.has(row.contact_attempt_id));
    const visibleSales = deletedRefsAvailable ? scopedSales.filter(row => !isDeleted('sales', row.id) && !isDeleted('customers', row.customer_id)).map(sale => ({...sale, items:(sale.items||[]).filter(item => !isDeleted('sale_items', item.id))})) : [];
    // Keep only Lead IDs from all RLS-visible, non-deleted Sale headers.
    // This hides a sold Product Lead in Sale Entry without hiding the customer's
    // other unsold Leads. Admin soft-delete/undo automatically restores eligibility.
    const activeSoldLeadIds = deletedRefsAvailable
      ? [...new Set(rawSales.filter(sale => sale.lead_id && !isDeleted('sales', sale.id)).map(sale => sale.lead_id))]
      : [];
    const visibleSaleIds = new Set(visibleSales.map(row => row.id));
    const visibleExchanges = deletedRefsAvailable ? scopedExchanges.filter(row => !isDeleted('exchange_records', row.id) && !isDeleted('customers', row.customer_id) && (!row.sale_id || visibleSaleIds.has(row.sale_id))) : [];
    const visibleInstallations = deletedRefsAvailable ? (i.data || []).filter(row => !isDeleted('installation_tasks', row.id) && !isDeleted('customers', row.customer_id)).map(task => ({...task, service_case: isDeleted('installation_service_cases', task.service_case?.id) ? null : task.service_case})) : [];
    const visibleCustomerMap = deletedRefsAvailable ? Object.fromEntries(Object.entries(customerMap).filter(([id]) => !isDeleted('customers', id))) : {};

    setLeads(visibleLeads);
    setReopenRequests(reopenResult.data || []);
    setCustomersById(visibleCustomerMap);
    setFollowups(visibleFollowups);
    setContactAttempts(visibleContactAttempts);
    try {
      const { data: proofRows, error: proofError } = await supabase
        .from('lead_contact_attempt_proofs')
        .select('id,lead_id,contact_attempt_id,employee_id,storage_path,original_size_bytes,compressed_size_bytes,admin_review_status,admin_review_reason,uploaded_at')
        .eq('employee_id', employeeId)
        .order('uploaded_at', { ascending:false })
        .limit(500);
      if (proofError) throw proofError;
      setContactAttemptProofs(proofRows || []);
    } catch (proofLoadError) {
      console.warn('Call proof list unavailable:', proofLoadError?.message || proofLoadError);
    }
    setInteractionDetails(visibleInteractionDetails);
    setInstallations(visibleInstallations); // Authorized pending installation tasks remain shared/claimable.
    if (serviceComplaintResult.error) setNotice('Service & Repair Complaints లోడ్ కాలేదు: ' + serviceComplaintResult.error.message + ' · Service & Repair SQL Migration అమలు చేయండి.');
    setServiceComplaints(serviceComplaintResult.data || []);
    setServiceCenters(serviceCenterResult.data || []);
    setExchanges(visibleExchanges);
    setAdminQueries(queryResult.data || []);
    setSalesRecords(visibleSales);
    setSaleCompletedLeadIds(activeSoldLeadIds);
    setWifiRequests(scopedWifiRequests);
    setMyIncentiveAllocations(allocationResult.data || []);
    setMyIncentiveRecords(incentiveRecords);
    setBusy(false);
  }
  useEffect(() => { loadData(); loadEmployeeComms(); }, [employeeId]);
  useEffect(() => {
    if (!employeeId) return undefined;
    const channel = supabase.channel('dk-employee-comms-'+employeeId)
      .on('postgres_changes',{event:'*',schema:'public',table:'dk_team_chat_messages'},()=>loadEmployeeComms())
      .on('postgres_changes',{event:'INSERT',schema:'public',table:'dk_notifications'},()=>loadEmployeeComms())
      .on('postgres_changes',{event:'*',schema:'public',table:'dk_product_master'},()=>loadEmployeeComms())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [employeeId]);

  function customerFor(lead) {
    const joined = Array.isArray(lead?.customer) ? (lead.customer[0] || {}) : (lead?.customer || {});
    return customersById[lead?.customer_id] || joined;
  }

  // Sale Entry may receive a minimal mobile-history match from the restricted
  // RPC so an authorized closer can complete a sale for another Lead Owner.
  // These lookup-only rows are not added to the employee's Leads/Records lists.
  const saleEntryLeads = [...new Map([...leads, ...saleHistoryLeads].map(lead => [lead.id, lead])).values()];
  const saleCompletedLeadIdSet = new Set(saleCompletedLeadIds);
  const filteredSaleLeads = saleEntryLeads.filter(lead => {
    // A Lead that already has a non-deleted Sale must never be offered again.
    // Filter per Lead ID (not Customer ID), so the same customer can still buy
    // against a different Product Lead that has not yet been converted to Sale.
    if (saleCompletedLeadIdSet.has(lead.id)) return false;
    const customer = customerFor(lead);
    const q = String(saleCustomerSearch || '').trim().toLowerCase();
    if (!q) return leads.some(ownLead => ownLead.id === lead.id);
    const digits = q.replace(/\D/g, '');
    const fields = [customer?.full_name, customer?.mobile_number, lead?.lead_code, lead?.product_category, lead?.product_brand_model].map(x => String(x || '').toLowerCase());
    return fields.some(x => x.includes(q)) || (digits.length > 0 && String(customer?.mobile_number || '').replace(/\D/g, '').includes(digits));
  });
  const selectedSaleLead = filteredSaleLeads.find(lead => lead.id === saleLeadId) || null;

  useEffect(() => {
    if (saleLeadId && saleCompletedLeadIdSet.has(saleLeadId)) {
      setSaleLeadId('');
      setSaleItems([emptySaleItem()]);
      setNotice('ఈ Lead‌కు ఇప్పటికే Sale నమోదు అయింది. Sale చేసిన Lead మళ్లీ ఎంచుకోలేరు.');
    }
  }, [saleLeadId, saleCompletedLeadIds]);

  useEffect(() => {
    const digits = String(saleCustomerSearch || '').replace(/\D/g, '');
    const requestId = ++saleHistoryRequestRef.current;
    if (digits.length !== 10 || !canSales) {
      setSaleHistoryLeads([]);
      setSaleHistoryError('');
      setSaleHistorySearching(false);
      return undefined;
    }
    const timer = window.setTimeout(async () => {
      setSaleHistorySearching(true);
      setSaleHistoryError('');
      try {
        const { data, error } = await supabase.rpc('dk_search_customer_lead_history', { p_mobile_number: digits });
        if (requestId !== saleHistoryRequestRef.current) return;
        if (error) throw error;
        const customer = data?.found ? {
          id: data.customer_id || null,
          full_name: data.customer_name || '',
          mobile_number: data.mobile_number || digits,
          address: data.address || ''
        } : null;
        const mapped = (Array.isArray(data?.leads) ? data.leads : []).map(row => ({
          id: row.lead_id,
          lead_code: row.lead_code,
          customer_id: data.customer_id,
          customer,
          product_category: row.product_category || '',
          product_brand_model: row.brand_model || '',
          requirement_details: row.requirement_details || '',
          status: row.status || '',
          original_lead_owner_id: row.lead_owner_id || null,
          original_lead_owner_name: row.lead_owner_name || 'Owner details unavailable',
          created_at: row.created_at || null,
          updated_at: row.updated_at || null,
          closed_at: row.closed_at || null,
          parent_lead_id: row.parent_lead_id || null,
          reopen_cycle_type: row.reopen_cycle_type || null,
          lead_source: row.lead_source || ''
        })).filter(row => row.id);
        setSaleHistoryLeads(mapped);
      } catch (err) {
        if (requestId === saleHistoryRequestRef.current) {
          setSaleHistoryLeads([]);
          setSaleHistoryError('పాత Leads History చదవలేకపోయాం: ' + (err.message || 'Unknown error'));
        }
      } finally {
        if (requestId === saleHistoryRequestRef.current) setSaleHistorySearching(false);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [saleCustomerSearch, canSales]);
  function toggleSaleItemInstallation(index, checked) {
    const customer = selectedSaleLead ? (customerFor(selectedSaleLead) || {}) : {};
    updateSaleItem(index, {
      installation: checked,
      ...(checked ? {
        contact: customer.mobile_number || '',
        installation_address: customer.address || ''
      } : {})
    });
  }
  function matchLeadProductToMaster(lead) {
    const category = String(lead?.product_category || '').trim().toLowerCase();
    const savedText = String(lead?.product_brand_model || '').trim().toLowerCase();
    if (!category || !savedText) return null;
    const candidates = officialProducts.filter(p => String(p.product_category || '').trim().toLowerCase() === category);
    return candidates.find(p => {
      const name = String(p.product_name || '').trim().toLowerCase();
      const brand = String(p.brand || '').trim().toLowerCase();
      const model = String(p.model || '').trim().toLowerCase();
      const full = [p.product_name,p.brand,p.model].filter(Boolean).join(' · ').toLowerCase();
      return savedText === full || savedText.startsWith(name + ' ·') || savedText === name ||
        (brand && model && savedText.includes(brand) && savedText.includes(model) && savedText.includes(name));
    }) || null;
  }

  const saleApprovalState = (sale) => { const itemRecords = (sale?.items || []).map(it => myIncentiveRecords.find(r => r.sale_item_id === it.id)).filter(Boolean); if (!itemRecords.length) return 'unknown'; if (itemRecords.some(r => r.calculation_status === 'approved')) return 'approved'; if (itemRecords.every(r => r.calculation_status === 'pending_approval')) return 'pending'; return 'locked'; };
  const selectedSaleLeadOwner = selectedSaleLead?.original_lead_owner_id
    ? (leadOwnersById[selectedSaleLead.original_lead_owner_id] || (selectedSaleLead.original_lead_owner_name ? {full_name:selectedSaleLead.original_lead_owner_name} : null))
    : null;

  const myLeadCategories = [...new Set(leads.map(x => x.product_category).filter(Boolean))].sort();
  const filteredMyLeads = leads.filter(lead => {
    const saleStatusIsVoid = (status) => ['cancelled','canceled','reversed','void','rejected'].includes(String(status || '').trim().toLowerCase());
    const hasCompletedSale = salesRecords.some(sale =>
      sale.lead_id === lead.id && !saleStatusIsVoid(sale.status)
    );
    const leadStatus = String(lead.status || '').trim().toLowerCase();
    const leadAlreadyClosed = ['converted','sold'].includes(leadStatus);
    if (hasCompletedSale || leadAlreadyClosed) return false;
    const customer = customerFor(lead);
    const q = myLeadSearch.trim().toLowerCase();
    const haystack = [customer.full_name, customer.mobile_number, lead.lead_code, lead.product_category, lead.product_brand_model, lead.requirement_details, lead.employee_remarks].join(' ').toLowerCase();
    const created = lead.created_at ? new Date(lead.created_at) : null;
    const day = created && !Number.isNaN(created.getTime()) ? `${created.getFullYear()}-${String(created.getMonth()+1).padStart(2,'0')}-${String(created.getDate()).padStart(2,'0')}` : '';
    return (!q || haystack.includes(q)) && (myLeadCategory==='all' || lead.product_category===myLeadCategory) && (!myLeadFromDate || (day && day>=myLeadFromDate)) && (!myLeadToDate || (day && day<=myLeadToDate)) && (myLeadStatus==='all' || String(lead.status||'new').toLowerCase()===myLeadStatus);
  });
  function phoneDigits(value) { return String(value || '').replace(/\D/g, ''); }
  function whatsappHref(value) {
    let number = phoneDigits(value);
    if (number.length === 10) number = '91' + number;
    return number ? `https://wa.me/${number}` : '#';
  }
  function leadFollowups(leadId) { return followups.filter(x => String(x.lead_id) === String(leadId)); }
  function leadContactAttempts(leadId) { return contactAttempts.filter(x => String(x.lead_id) === String(leadId)); }
  function interactionForAttempt(attemptId) { return interactionDetails.find(x => String(x.contact_attempt_id) === String(attemptId)) || {}; }

  // The latest saved customer response is the source for the Not Interested
  // classification. Keep these Leads in the overall no-sale count, but separate
  // them from actionable Follow-up lists and show them in their own report.
  function latestLeadInteraction(leadId) {
    const attempts = leadContactAttempts(leadId).slice().sort((a,b) =>
      new Date(b.attempted_at || 0).getTime() - new Date(a.attempted_at || 0).getTime()
    );
    const latest = attempts[0];
    return latest ? { attempt: latest, detail: interactionForAttempt(latest.id) } : { attempt: null, detail: {} };
  }
  function isNotInterestedLead(lead) {
    if (!lead) return false;
    const status = String(lead.status || '').trim().toLowerCase();
    if (['not_interested','lost'].includes(status)) return true;
    const latest = latestLeadInteraction(lead.id);
    return String(latest.detail?.customer_response || latest.attempt?.contact_result || '').trim().toLowerCase() === 'not_interested';
  }
  function hasActiveSaleForLead(leadId) {
    const voidStatuses = ['cancelled','canceled','reversed','void','rejected'];
    return salesRecords.some(sale => sale.lead_id === leadId &&
      !sale.is_reversed && !voidStatuses.includes(String(sale.status || '').trim().toLowerCase()));
  }
  const openLeadNoSaleCount = leads.filter(lead => !hasActiveSaleForLead(lead.id)).length;
  const notInterestedLeadCount = leads.filter(isNotInterestedLead).length;
  const exchangeCategories = [...new Set(exchanges.map(x => String(x.old_product_name || '').trim()).filter(Boolean))].sort();
  const filteredExchanges = exchanges.filter(x => {
    const q = exchangeSearch.trim().toLowerCase();
    const haystack = [x.customer?.full_name, x.customer?.mobile_number, x.exchange_code, x.sale?.sale_code, x.old_product_name, x.old_brand_model, x.item?.product_name, x.item?.brand, x.item?.model].join(' ').toLowerCase();
    const createdDay = x.created_at ? new Date(x.created_at).toISOString().slice(0,10) : '';
    const status = String(x.status || 'pending').toLowerCase();
    return (!q || haystack.includes(q)) && (exchangeStatusFilter === 'all' || (exchangeStatusFilter === 'overdue' ? status === 'pending' && !!x.followup_due_at && new Date(x.followup_due_at) < new Date() : status === exchangeStatusFilter)) && (exchangeCategoryFilter === 'all' || String(x.old_product_name || '').trim() === exchangeCategoryFilter) && (!exchangeFromDate || (createdDay && createdDay >= exchangeFromDate)) && (!exchangeToDate || (createdDay && createdDay <= exchangeToDate));
  });
  const filteredInstallations = installations.filter(task => {
    const item = Array.isArray(task.item) ? (task.item[0] || {}) : (task.item || {});
    const sale = Array.isArray(item.sale) ? (item.sale[0] || {}) : (item.sale || {});
    const saleCustomer = Array.isArray(sale.customer) ? (sale.customer[0] || {}) : (sale.customer || {});
    const directCustomer = Array.isArray(task.customer) ? (task.customer[0] || {}) : (task.customer || {});
    const customer = directCustomer.id ? directCustomer : saleCustomer;
    const detail = Array.isArray(item.detail) ? (item.detail[0] || {}) : (item.detail || {});
    const q = installationSearch.trim().toLowerCase();
    const haystack = [
      task.task_code, task.status, customer.full_name, customer.mobile_number,
      customer.address, detail.installation_address, detail.customer_contact_number,
      item.product_name, item.brand, item.model
    ].join(' ').toLowerCase();
    const createdDay = task.created_at ? new Date(task.created_at).toISOString().slice(0,10) : '';
    return (!q || haystack.includes(q)) &&
      (installationStatusFilter === 'all' || String(task.status || '').toLowerCase() === installationStatusFilter) &&
      (!installationFromDate || (createdDay && createdDay >= installationFromDate)) &&
      (!installationToDate || (createdDay && createdDay <= installationToDate));
  });

  const emptyInteractionDraft = () => ({
    method:'call', result:'', customer_response:'', interest_level:'', objection_reason:'',
    required_product:'', required_brand_model:'', budget:'', purchase_timeline:'',
    finance_required:'no', finance_provider:'', exchange_required:'no', exchange_product_details:'', quotation_status:'not_sent',
    offer_shared:'no', home_visit_required:'no', demo_required:'no',
    next_action:'', lost_reason:'', next_followup_at:'', remarks:'', conversation_note:''
  });
  function attemptDraft(leadId) { return attemptDrafts[leadId] || emptyInteractionDraft(); }
  function updateAttemptDraft(leadId, patch) { setAttemptDrafts(current => ({ ...current, [leadId]: { ...attemptDraft(leadId), ...patch } })); }
  function openNotInterestedEntry(leadId) {
    setAttemptDrafts(current => ({
      ...current,
      [leadId]: {
        ...emptyInteractionDraft(),
        method: 'call',
        result: 'not_interested',
        customer_response: 'not_interested',
        next_action: 'no_followup'
      }
    }));
    setAttemptValidationErrors(current => ({ ...current, [leadId]: {} }));
    setExpandedFollowupLead(current => ({ ...current, [leadId]: true }));
    setNotice('Not Interested నమోదు చేయడానికి కారణం ఎంచుకుని Save Interaction & Schedule క్లిక్ చేయండి.');
  }
  function clearAttemptValidationError(leadId, fieldName) {
    setAttemptValidationErrors(current => {
      const existing = current[leadId] || {};
      if (!existing[fieldName]) return current;
      const next = { ...existing };
      delete next[fieldName];
      return { ...current, [leadId]: next };
    });
  }
  function attemptFieldError(leadId, fieldName) {
    return attemptValidationErrors[leadId]?.[fieldName] || '';
  }
  function attemptFieldStyle(leadId, fieldName) {
    return { ...field, ...(attemptFieldError(leadId, fieldName) ? { border: '1.5px solid #dc2626', boxShadow: '0 0 0 2px #fee2e2', background: '#fffafa' } : {}) };
  }
  function attemptFieldErrorText(leadId, fieldName) {
    const message = attemptFieldError(leadId, fieldName);
    return message ? <div role="alert" style={{ color:'#b91c1c',fontSize:11,fontWeight:750,marginTop:5 }}>{message}</div> : null;
  }
  async function requestLeadReopen(lead) {
    const reason = window.prompt('ఈ పాత Lead‌ను మళ్లీ ప్రారంభించడానికి కారణం నమోదు చేయండి:');
    if (reason === null) return;
    if (!reason.trim()) { setNotice('Reopen కారణం తప్పనిసరి.'); return; }
    setBusy(true); setNotice('');
    try {
      const { data, error } = await supabase.rpc('dk_request_lead_reopen', { p_lead_id: lead.id, p_reason: reason.trim() });
      if (error) throw error;
      setNotice(`Reopen Request పంపబడింది. Request ID: ${data?.request_id || '—'} · Admin Approval కోసం వేచి ఉండండి.`);
      await loadData();
    } catch (err) { setNotice('Reopen Request పంపలేకపోయాం: ' + (err.message || 'Unknown error')); }
    finally { setBusy(false); }
  }

  // Same-day self-undo is enforced by the SECURITY DEFINER RPC in Supabase.
  // The client never writes the Lead status directly and cannot bypass the
  // original-owner or India-local midnight checks.
  async function undoLeadStatus(lead) {
    const reason = window.prompt('ఈ Lead Status పొరపాటున మార్చారా? Undo చేయడానికి కారణం నమోదు చేయండి:', 'Accidental status update');
    if (reason === null) return;
    if (!reason.trim()) { setNotice('Undo కారణం తప్పనిసరి.'); return; }
    if (lead?.original_lead_owner_id !== employeeId) {
      setNotice('ఈ Lead‌ను Undo చేయడానికి Original Lead Owner మాత్రమే అనుమతించబడతారు.');
      return;
    }
    setBusy(true); setNotice('');
    try {
      let usedStatusUndo = false;
      const { data, error } = await supabase.rpc('dk_employee_undo_lead_status', {
        p_lead_id: lead.id,
        p_reason: reason.trim()
      });
      if (!error && data?.success) {
        usedStatusUndo = true;
      } else {
        const message = error?.message || data?.message || 'Undo పూర్తికాలేదు.';
        // Compatibility for older records marked only in Contact Interaction
        // before the Lead status audit was connected. Do not alter Lead status.
        const latest = latestLeadInteraction(lead.id);
        if (
          !['not_interested','lost'].includes(String(lead.status || '').trim().toLowerCase()) &&
          latest.detail?.id &&
          String(latest.detail?.customer_response || '').trim().toLowerCase() === 'not_interested' &&
          message.includes('No eligible status change')
        ) {
          const { error: detailUndoError } = await supabase
            .from('lead_contact_interaction_details')
            .update({
              customer_response:'no_response',
              remarks:[latest.detail.remarks, `Not Interested classification undone by Lead Owner: ${reason.trim()}`].filter(Boolean).join(' · '),
              updated_at:new Date().toISOString()
            })
            .eq('id', latest.detail.id);
          if (detailUndoError) throw detailUndoError;
        } else {
          if (message.includes('Same-day Undo expired')) throw new Error('ఈరోజు Undo సమయం ముగిసింది. Admin Approval కోసం Request పంపండి.');
          throw new Error(message);
        }
      }

      // Keep the contact-attempt audit intact, but neutralize its structured
      // Not Interested classification so it cannot reappear after a refresh.
      const latest = latestLeadInteraction(lead.id);
      if (latest.detail?.id && String(latest.detail?.customer_response || '').trim().toLowerCase() === 'not_interested') {
        const { error: detailUndoError } = await supabase
          .from('lead_contact_interaction_details')
          .update({
            customer_response:'no_response',
            remarks:[latest.detail.remarks, `Not Interested classification undone by Lead Owner: ${reason.trim()}`].filter(Boolean).join(' · '),
            updated_at:new Date().toISOString()
          })
          .eq('id', latest.detail.id);
        if (detailUndoError) throw detailUndoError;
      }
      const restoredStatus = usedStatusUndo ? (data?.restored_status || 'followup_required') : (lead.status || 'followup_required');
      setLeads(current => current.map(row => row.id === lead.id
        ? { ...row, status: restoredStatus, closed_at: ['not_interested','lost','closed'].includes(String(restoredStatus).toLowerCase()) ? row.closed_at : null }
        : row));
      setNotice(usedStatusUndo
        ? `Lead Status తిరిగి ${String(restoredStatus).replaceAll('_',' ')} గా మార్చబడింది.`
        : 'పాత Not Interested గుర్తింపు Undo అయింది. Contact Attempt History భద్రంగా ఉంది.');
      await loadData();
    } catch (err) {
      setNotice('Lead Undo కాలేదు: ' + (err?.message || 'Unknown error'));
      await loadData();
    } finally { setBusy(false); }
  }

  function leadReopenRequest(leadId) { return reopenRequests.find(r => r.lead_id === leadId && r.status === 'pending'); }

  function closeCustomer360() {
    setCustomerPopupOpen(false);
  }

  async function openCustomer360FromCustomer(inputCustomer = {}) {
    let customer = inputCustomer || {};
    const customerId = customer.id || null;
    let mobile = customer.mobile_number || '';

    // Open the profile immediately; then enrich it from the customer record and history.
    setLeadCustomerHistory(null);
    setLeadCustomerMatch({
      id: customerId,
      full_name: customer.full_name || '',
      mobile_number: mobile,
      address: customer.address || '',
      photo_path: customer.photo_path || ''
    });
    setLeadForm(current => ({...current, ...splitCustomerName(customer.full_name || ''), mobile, address: customer.address || ''}));
    setLeadMobileChecked(true);
    setCustomerPhotoFile(null);
    setCustomerPhotoStatus('');
    setCustomerPhotoPreview(customer.photo_signed_url || '');
    setCustomerPopupOpen(true);
    setNotice('');

    try {
      if (customerId && (!mobile || !customer.full_name || !customer.address || !customer.photo_path)) {
        const { data, error } = await supabase.from('customers')
          .select('id,full_name,mobile_number,address,photo_path')
          .eq('id', customerId).maybeSingle();
        if (error) throw error;
        if (data) customer = { ...customer, ...data };
        mobile = customer.mobile_number || mobile;
      }

      setLeadCustomerMatch({
        id: customer.id || customerId,
        full_name: customer.full_name || '',
        mobile_number: mobile,
        address: customer.address || '',
        photo_path: customer.photo_path || ''
      });
      setLeadForm(current => ({...current, ...splitCustomerName(customer.full_name || ''), mobile, address: customer.address || ''}));

      const { data: customerPhotoData } = customer.photo_path
        ? await supabase.storage.from('customer-photos').createSignedUrl(customer.photo_path, 3600)
        : { data: null };
      setCustomerPhotoPreview(customerPhotoData?.signedUrl || customer.photo_signed_url || '');

      if (!mobile) {
        setNotice('Customer Profile తెరుచుకుంది. కానీ Mobile Number అందుబాటులో లేదు కాబట్టి History చూపించలేకపోయాం.');
        return;
      }
      const { data, error } = await supabase.rpc('dk_search_customer_lead_history', { p_mobile_number: mobile });
      if (error) throw error;
      setLeadCustomerHistory(data || null);
    } catch (err) {
      setLeadCustomerHistory(null);
      setNotice('Customer Profile తెరుచుకుంది, కానీ History చదవలేకపోయాం: ' + (err.message || 'Unknown error'));
    }
  }

  async function openCustomer360FromLead(lead) {
    const customer = customerFor(lead) || {};
    await openCustomer360FromCustomer({ ...customer, id: customer.id || lead?.customer_id || null });
  }

  function isSystemOperationNote(note) {
    const value = String(note || '').trim().toLowerCase();
    return value.startsWith('auto-created from expected purchase date') || value.startsWith('[status') || value.startsWith('[correction') || value.startsWith('[auto-cancelled') || value.startsWith('[admin') || value.startsWith('[system');
  }


  async function compressCallProofImage(file) {
    if (!file || !file.type?.startsWith('image/')) throw new Error('Image screenshot మాత్రమే upload చేయండి.');
    const bitmap = await createImageBitmap(file);
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d', { alpha:false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    let quality = 0.88;
    let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    while (blob && blob.size > 220 * 1024 && quality > 0.52) {
      quality -= 0.08;
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    }
    if (!blob) throw new Error('Screenshot compression చేయలేకపోయాం.');
    return blob;
  }

  async function uploadContactAttemptProof(attempt, file) {
    if (!attempt?.id || !file) return;
    if (attempt.performed_by !== employeeId) {
      setNotice('మీరు నమోదు చేసిన Contact Attempt screenshot మాత్రమే upload చేయగలరు.');
      return;
    }
    if (proofForAttempt(attempt.id)) {
      setNotice('ఈ Contact Attempt‌కు Screenshot Proof ఇప్పటికే ఉంది. ఒక Attempt‌కు ఒక Proof మాత్రమే అనుమతి.');
      return;
    }
    setBusy(true); setNotice('');
    try {
      const compressed = await compressCallProofImage(file);
      const sizeMessage = `Screenshot Upload చేయాలా?\n\nOriginal: ${(file.size/1024).toFixed(1)} KB\nCompressed: ${(compressed.size/1024).toFixed(1)} KB\n\nImage readability కోసం compression తర్వాత కూడా అవసరమైన quality ఉంచబడింది.`;
      if (!window.confirm(sizeMessage)) return;
      const path = `${employeeId}/${attempt.lead_id}/${attempt.id}.jpg`;
      const { error: uploadError } = await supabase.storage
        .from('lead-call-proofs')
        .upload(path, compressed, { contentType:'image/jpeg', upsert:false, cacheControl:'3600' });
      if (uploadError) throw uploadError;
      const { error: insertError } = await supabase
        .from('lead_contact_attempt_proofs')
        .insert({
          lead_id:attempt.lead_id,
          contact_attempt_id:attempt.id,
          employee_id:employeeId,
          storage_path:path,
          original_size_bytes:file.size,
          compressed_size_bytes:compressed.size,
          mime_type:'image/jpeg'
        });
      if (insertError) throw insertError;
      setNotice(`Screenshot proof upload అయింది. Original: ${(file.size/1024).toFixed(1)} KB · Compressed: ${(compressed.size/1024).toFixed(1)} KB`);
      const { data: proofRows } = await supabase.from('lead_contact_attempt_proofs')
        .select('id,lead_id,contact_attempt_id,employee_id,storage_path,original_size_bytes,compressed_size_bytes,admin_review_status,admin_review_reason,uploaded_at')
        .eq('employee_id',employeeId).order('uploaded_at',{ascending:false}).limit(500);
      setContactAttemptProofs(proofRows || []);
    } catch (err) {
      setNotice('Screenshot upload కాలేదు: ' + (err?.message || 'Unknown error'));
    } finally { setBusy(false); }
  }

  function proofForAttempt(attemptId) {
    return contactAttemptProofs.find(row => row.contact_attempt_id === attemptId);
  }
  async function openCustomerInteractionHistory(leadId) {
    setCustomerHistoryLeadId(leadId);
    setCustomerHistoryProofUrls({});
    const attempts = leadContactAttempts(leadId);
    const proofs = attempts.map(attempt => proofForAttempt(attempt.id)).filter(Boolean);
    if (!proofs.length) return;
    setCustomerHistoryProofLoading(true);
    try {
      const entries = await Promise.all(proofs.map(async proof => {
        const { data, error } = await supabase.storage.from('lead-call-proofs').createSignedUrl(proof.storage_path, 3600);
        return [proof.contact_attempt_id, error ? '' : (data?.signedUrl || '')];
      }));
      setCustomerHistoryProofUrls(Object.fromEntries(entries));
    } catch (error) {
      console.warn('Customer interaction proof links could not be loaded:', error);
    } finally {
      setCustomerHistoryProofLoading(false);
    }
  }
  function verifiedProofAttemptCount(leadId) {
    const attemptIds = new Set(leadContactAttempts(leadId).map(row => row.id));
    return contactAttemptProofs.filter(row => attemptIds.has(row.contact_attempt_id) && row.admin_review_status === 'verified').length;
  }

  function leadCard(lead, forceInteractionOpen = false) {
    const customer = customerFor(lead);
    const phone = customer.mobile_number || '';
    const history = leadFollowups(lead.id);
    const ageHours = Math.max(0, (Date.now() - new Date(lead.created_at).getTime()) / 3600000);
    const actualAttempts = leadContactAttempts(lead.id);
    const attempts = verifiedProofAttemptCount(lead.id);
    const attemptIdSet = new Set(actualAttempts.map(row => row.id));
    const proofedAttempts = contactAttemptProofs.filter(row => attemptIdSet.has(row.contact_attempt_id)).length;
    // Direct Walk-in incentive visibility mirrors the existing Supabase rule:
    // 168 complete hours from lead creation AND 5 genuine contact-attempt rows.
    const isDirectWalkin = String(lead.lead_source || '').trim().toLowerCase() === 'direct_walkin';
    const incentiveHoursRemaining = Math.max(0, 168 - ageHours);
    const incentiveHoursRemainingLabel = incentiveHoursRemaining > 0
      ? `${Math.floor(incentiveHoursRemaining)}గం ${Math.floor((incentiveHoursRemaining % 1) * 60)}ని మిగిలి ఉంది`
      : '168 గంటలు పూర్తయ్యాయి';
    const incentiveEligible = isDirectWalkin && ageHours >= 168 && attempts >= 5;
    const draft = attemptDraft(lead.id);
    const resultOptions = draft.method === 'call'
      ? [['connected','Connected'],['not_answered','Not Answered'],['busy','Busy'],['switched_off','Switched Off'],['call_later','Customer Asked to Call Later'],['not_interested','Not Interested']]
      : [['whatsapp_replied','WhatsApp Replied'],['no_reply','No Reply']];
    const status = String(lead.status || 'new').replaceAll('_',' ');
    const priorityColor = lead.priority === 'high' ? '#b42318' : lead.priority === 'low' ? '#64748b' : '#9a6700';
    return <article key={lead.id} data-followup-lead={lead.id} style={{border:'1px solid #e2e8f0',borderRadius:18,padding:18,marginTop:14,background:'linear-gradient(145deg,#ffffff 0%,#f9fbff 100%)',boxShadow:'0 5px 18px rgba(15,35,75,.06)',minWidth:0}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:14,flexWrap:'wrap'}}>
        <div style={{display:'flex',alignItems:'center',gap:13,minWidth:0,flex:'1 1 280px'}}>
          <button type="button" onClick={()=>openCustomer360FromLead(lead)} title="Open Customer 360°" style={{padding:0,border:0,background:'transparent',cursor:'pointer',borderRadius:18,flex:'0 0 64px'}}>{customer.photo_signed_url ? <img src={customer.photo_signed_url} alt="Open customer profile" loading="lazy" style={{width:64,height:64,display:'block',borderRadius:18,objectFit:'cover',border:'2px solid #d7b66d',background:'#eef3fb'}}/> : <div aria-label="No customer photo" style={{width:64,height:64,borderRadius:18,display:'grid',placeItems:'center',background:'linear-gradient(145deg,#102d61,#2467b8)',color:'#f4d58a',fontSize:28}}>👤</div>}</button>
          <div style={{minWidth:0}}>
            <button type="button" onClick={()=>openCustomer360FromLead(lead)} style={{display:'block',padding:0,border:0,background:'transparent',textAlign:'left',fontSize:17,fontWeight:850,color:'#102d61',overflowWrap:'anywhere',cursor:'pointer',textDecoration:'underline',textDecorationColor:'#c6a45b',textUnderlineOffset:3}} title="View Customer 360°">{customer.full_name || 'Customer పేరు లేదు'}</button>
            <div style={{fontSize:12,color:'#64748b',marginTop:4}}>{lead.lead_code}</div>
            <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:7}}>
              <span style={{fontSize:11,fontWeight:800,textTransform:'uppercase',padding:'4px 8px',borderRadius:20,background:'#eaf1ff',color:'#24539a'}}>{status}</span>
              <span style={{fontSize:11,fontWeight:800,textTransform:'uppercase',padding:'4px 8px',borderRadius:20,background:lead.priority==='high'?'#fff0ee':'#f3f4f6',color:priorityColor}}>{lead.priority || 'medium'} priority</span>
            </div>
          </div>
        </div>
        <div style={{fontSize:12,color:'#64748b',textAlign:'right',flex:'0 1 auto'}}>Created<br/><b style={{color:'#344054'}}>{lead.created_at ? new Date(lead.created_at).toLocaleDateString('en-IN') : '—'}</b></div>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(155px,1fr))',gap:9,marginTop:16}}>
        <div style={{padding:11,borderRadius:12,background:'#f1f5fb'}}><div style={{fontSize:11,color:'#64748b'}}>MOBILE NUMBER</div><div style={{fontSize:14,fontWeight:750,color:'#1d2939',marginTop:4,overflowWrap:'anywhere'}}>{phone || 'Not available'}</div></div>
        <div style={{padding:11,borderRadius:12,background:'#f1f5fb'}}><div style={{fontSize:11,color:'#64748b'}}>PRODUCT</div><div style={{fontSize:14,fontWeight:750,color:'#1d2939',marginTop:4}}>{lead.product_category || '—'}{lead.product_brand_model ? ` · ${lead.product_brand_model}` : ''}</div></div>
        <div style={{padding:11,borderRadius:12,background:'#f1f5fb'}}><div style={{fontSize:11,color:'#64748b'}}>AREA</div><div style={{fontSize:14,fontWeight:750,color:'#1d2939',marginTop:4}}>{customer.address || 'Not provided'}</div></div>
        <div style={{padding:11,borderRadius:12,background:'#f1f5fb'}}><div style={{fontSize:11,color:'#64748b'}}>CONTACT ATTEMPTS</div><div style={{fontSize:14,fontWeight:750,color:'#1d2939',marginTop:4}}>{actualAttempts.length} recorded · {attempts} verified</div></div>
      </div>
      {(lead.requirement_details || lead.employee_remarks) && <div style={{marginTop:12,padding:'10px 12px',borderLeft:'3px solid #d1a64e',background:'#fffaf0',borderRadius:8,fontSize:13,color:'#475467'}}>{lead.requirement_details && <div><b>Requirement:</b> {lead.requirement_details}</div>}{lead.employee_remarks && <div><b>Remarks:</b> {lead.employee_remarks}</div>}</div>}
      {isDirectWalkin && <section aria-label="Direct Walk-in incentive eligibility" style={{marginTop:13,padding:'12px 13px',borderRadius:12,border:`1px solid ${incentiveEligible?'#9bd6b0':'#f0d49a'}`,background:incentiveEligible?'#effaf3':'#fffaf0'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}>
          <b style={{fontSize:13,color:'#18345c'}}>🎁 Direct Walk-in Incentive Eligibility</b>
          <span style={{fontSize:11,fontWeight:850,padding:'4px 9px',borderRadius:20,background:incentiveEligible?'#d9f5e3':'#ffedc2',color:incentiveEligible?'#17663a':'#8a5a00'}}>{incentiveEligible?'✓ ELIGIBLE':'NOT YET ELIGIBLE'}</span>
        </div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:9,marginTop:10}}>
          <div style={{padding:9,borderRadius:9,background:'#ffffff'}}>
            <div style={{fontSize:11,color:'#667085'}}>168 HOURS CONDITION</div>
            <div style={{fontSize:14,fontWeight:800,color:'#243b5a',marginTop:3}}>{Math.min(168,Math.floor(ageHours))} / 168 గంటలు</div>
            <div style={{height:6,background:'#e8edf3',borderRadius:10,overflow:'hidden',marginTop:7}}><div style={{height:'100%',width:`${Math.min(100,Math.max(0,ageHours/168*100))}%`,background:ageHours>=168?'#26965b':'#d69b28',borderRadius:10}}/></div>
            <div style={{fontSize:11,color:'#667085',marginTop:5}}>{incentiveHoursRemainingLabel}</div>
          </div>
          <div style={{padding:9,borderRadius:9,background:'#ffffff'}}>
            <div style={{fontSize:11,color:'#667085'}}>ADMIN-VERIFIED CALL PROOFS</div>
            <div style={{fontSize:14,fontWeight:800,color:'#243b5a',marginTop:3}}>{Math.min(5,attempts)} / 5 Completed</div>
            <div style={{height:6,background:'#e8edf3',borderRadius:10,overflow:'hidden',marginTop:7}}><div style={{height:'100%',width:`${Math.min(100,attempts/5*100)}%`,background:attempts>=5?'#26965b':'#2878bd',borderRadius:10}}/></div>
            <div style={{fontSize:11,color:'#667085',marginTop:5}}>{attempts>=5?'5 attempts completed':`${5-attempts} more Admin-verified proof(s) required`}</div>
          </div>
        </div>
        <div style={{fontSize:11,lineHeight:1.5,color:incentiveEligible?'#17663a':'#805b16',marginTop:9,fontWeight:650}}>{incentiveEligible?'రెండు షరతులు పూర్తయ్యాయి. Incentive నియమాల ప్రకారం పరిశీలనకు అర్హం.':'168 గంటలు పూర్తవ్వాలి; అలాగే 5 Call Screenshot Proofలను Admin Verify చేయాలి. అప్పుడే Incentive Eligibility వస్తుంది.'}</div>
      </section>}
      <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center',marginTop:14}}>
        {phone && <><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c',borderRadius:9}}>☎ Call Customer</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e',borderRadius:9}}>WhatsApp</a></>}
        {(['closed','not_interested','lost'].includes(String(lead.status||'').toLowerCase()) || isNotInterestedLead(lead)) && lead.original_lead_owner_id === employeeId && <button type="button" disabled={busy} onClick={()=>undoLeadStatus(lead)} title="Original Lead Owner మాత్రమే; Supabase same-day / India midnight rule‌ను verify చేస్తుంది" style={{...btn,background:'#0f766e',borderRadius:9}}>↶ Undo Status · Today Before 11:59 PM IST</button>}
        {['converted','closed','sold'].includes(String(lead.status||'').toLowerCase()) && (leadReopenRequest(lead.id) ? <span style={{...btn,background:'#fff4d6',color:'#8a5a00'}}>Reopen Approval Pending</span> : <button type="button" disabled={busy} onClick={()=>requestLeadReopen(lead)} style={{...btn,background:'#6b46c1',borderRadius:9}}>Request Reopen</button>)}
        <span style={{marginLeft:'auto',fontSize:11,color:ageHours<168?'#9a6700':'#667085',fontWeight:700}}>{ageHours<168?`${Math.ceil(168-ageHours)}h protection left`:'168h protection completed'}</span>
      </div>
      <details className="dk-followup-interaction" open={forceInteractionOpen} style={{marginTop:14,border:'1px solid #bfd2f5',borderRadius:14,background:'#f8fbff',overflow:'hidden'}}>
        <summary style={{cursor:'pointer',fontWeight:850,color:'#12356f',fontSize:14,padding:'13px 15px',background:'linear-gradient(90deg,#e6efff,#f4f8ff)'}}>＋ Record Customer Interaction <span style={{fontSize:11,fontWeight:600,color:'#64748b'}}>· Quick Select · 15–20 seconds</span></summary>
        <div className="dk-followup-interaction-body" style={{padding:14}}>
          <div style={{fontSize:12,color:'#64748b',marginBottom:10,lineHeight:1.55}}>Customer‌తో మాట్లాడిన తర్వాత dropdown options ఎంచుకోండి. Long message టైప్ చేయాల్సిన అవసరం లేదు.</div>
          <div className="dk-followup-interaction-grid" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(175px,1fr))',gap:10}}>
            <div>{label('Contact Type')}<select value={draft.method} onChange={e=>updateAttemptDraft(lead.id,{method:e.target.value,result:'',customer_response:''})} style={field}><option value='call'>📞 Phone Call</option><option value='whatsapp'>🟢 WhatsApp</option></select></div>
            <div data-validation-field="result">{label('Contact Result *')}<select required value={draft.result} aria-invalid={!!attemptFieldError(lead.id,'result')} onChange={e=>{updateAttemptDraft(lead.id,{result:e.target.value,customer_response:e.target.value==='not_answered'||e.target.value==='busy'||e.target.value==='switched_off'||e.target.value==='no_reply'?'no_response':e.target.value==='call_later'?'call_later':e.target.value==='not_interested'?'not_interested':e.target.value==='connected'?'interested':e.target.value==='whatsapp_replied'?'need_details':''});clearAttemptValidationError(lead.id,'result');}} style={attemptFieldStyle(lead.id,'result')}><option value=''>Select Result</option>{resultOptions.map(([v,t])=><option key={v} value={v}>{t}</option>)}</select>{attemptFieldErrorText(lead.id,'result')}</div>
            <div data-validation-field="customer_response">{label('Customer Response *')}<select value={draft.customer_response} aria-invalid={!!attemptFieldError(lead.id,'customer_response')} onChange={e=>{updateAttemptDraft(lead.id,{customer_response:e.target.value});clearAttemptValidationError(lead.id,'customer_response');}} style={attemptFieldStyle(lead.id,'customer_response')}><option value=''>Select Response</option>{[['interested','Interested – కొనాలి'],['different_product','Different Product కావాలి'],['call_later','Call Later'],['need_details','Details / Price కావాలి'],['not_interested','Not Interested'],['no_response','No Response']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select>{attemptFieldErrorText(lead.id,'customer_response')}</div>
            <div>{label('Interest Level')}<select value={draft.interest_level} onChange={e=>updateAttemptDraft(lead.id,{interest_level:e.target.value})} style={field}><option value=''>Select</option><option value='hot'>🔥 Hot – వెంటనే కొనాలి</option><option value='warm'>🟠 Warm – ఆలోచిస్తున్నారు</option><option value='cold'>🔵 Cold – ఆసక్తి తక్కువ</option></select></div>
            {['interested','different_product','need_details'].includes(draft.customer_response) && <>
              <div>{label('Required Product')}<select value={draft.required_product} onChange={e=>updateAttemptDraft(lead.id,{required_product:e.target.value})} style={field}><option value=''>Select Product</option>{['TV','AC','Refrigerator','Washing Machine','Cooler','Fan','Mixer Grinder','Microwave Oven','Geyser','Other'].map(x=><option key={x}>{x}</option>)}</select></div>
              <div>{label('Brand / Model')}<select value={draft.required_brand_model} onChange={e=>updateAttemptDraft(lead.id,{required_brand_model:e.target.value})} style={field}><option value=''>Select / Not Decided</option>{['Samsung','LG','Sony','Panasonic','TCL','Xiaomi','Haier','Whirlpool','Godrej','IFB','Voltas','Daikin','Blue Star','Other / Not Decided'].map(x=><option key={x}>{x}</option>)}</select></div>
              <div>{label('Approx. Budget')}<select value={draft.budget} onChange={e=>updateAttemptDraft(lead.id,{budget:e.target.value})} style={field}><option value=''>Select Budget</option>{['Below ₹10,000','₹10,000–₹15,000','₹15,000–₹20,000','₹20,000–₹30,000','₹30,000–₹40,000','₹40,000–₹60,000','₹60,000–₹1,00,000','Above ₹1,00,000','Not Decided'].map(x=><option key={x}>{x}</option>)}</select></div>
              <div>{label('Purchase Plan')}<select value={draft.purchase_timeline} onChange={e=>updateAttemptDraft(lead.id,{purchase_timeline:e.target.value})} style={field}><option value=''>Select Time</option><option value='immediate'>Immediately</option><option value='within_week'>Within 1 Week</option><option value='within_month'>Within 1 Month</option><option value='later'>After 1 Month</option><option value='undecided'>Not Decided</option></select></div>
              <div>{label('Finance Required?')}<select value={draft.finance_required} onChange={e=>updateAttemptDraft(lead.id,{finance_required:e.target.value})} style={field}><option value='no'>No</option><option value='yes'>Yes</option><option value='maybe'>Need Details</option></select></div>
              {draft.finance_required!=='no' && <div>{label('Finance Provider')}<select value={draft.finance_provider} onChange={e=>updateAttemptDraft(lead.id,{finance_provider:e.target.value})} style={field}><option value=''>Not Decided</option>{['Bajaj Finance','IDFC First','TVS Credit','Other'].map(x=><option key={x}>{x}</option>)}</select></div>}
              <div>{label('Exchange Required?')}<select value={draft.exchange_required} onChange={e=>updateAttemptDraft(lead.id,{exchange_required:e.target.value})} style={field}><option value='no'>No</option><option value='yes'>Yes</option><option value='maybe'>Need Valuation</option></select></div>
              {draft.exchange_required!=='no' && <div>{label('Old Product for Exchange')}<select value={draft.exchange_product_details} onChange={e=>updateAttemptDraft(lead.id,{exchange_product_details:e.target.value})} style={field}><option value=''>Select Old Product</option>{['TV','AC','Refrigerator','Washing Machine','Cooler','Other'].map(x=><option key={x}>{x}</option>)}</select></div>}
            </>}
            {['interested','need_details'].includes(draft.customer_response) && <>
              <div>{label('Quotation')}<select value={draft.quotation_status} onChange={e=>updateAttemptDraft(lead.id,{quotation_status:e.target.value})} style={field}><option value='not_sent'>Not Sent</option><option value='sent'>Sent</option><option value='requested'>Customer Requested</option></select></div>
              <div>{label('Offer Shared?')}<select value={draft.offer_shared} onChange={e=>updateAttemptDraft(lead.id,{offer_shared:e.target.value})} style={field}><option value='no'>No</option><option value='yes'>Yes</option></select></div>
              <div>{label('Home Visit')}<select value={draft.home_visit_required} onChange={e=>updateAttemptDraft(lead.id,{home_visit_required:e.target.value})} style={field}><option value='no'>Not Required</option><option value='yes'>Required</option></select></div>
              <div>{label('Product Demo')}<select value={draft.demo_required} onChange={e=>updateAttemptDraft(lead.id,{demo_required:e.target.value})} style={field}><option value='no'>Not Required</option><option value='yes'>Required</option></select></div>
            </>}
            {['interested','different_product','need_details','call_later'].includes(draft.customer_response) && <div>{label('Objection / Delay Reason')}<select value={draft.objection_reason} onChange={e=>updateAttemptDraft(lead.id,{objection_reason:e.target.value})} style={field}><option value=''>No Objection / Not Mentioned</option>{[['price_high','Price High'],['finance_issue','Finance Issue'],['family_approval','Family Approval'],['competitor_price','Other Shop Price'],['stock_check','Stock Availability'],['purchase_postponed','Purchase Postponed'],['other','Other']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>}
            {draft.customer_response==='not_interested' && <div>{label('Lost / Objection Reason')}<select value={draft.lost_reason} onChange={e=>updateAttemptDraft(lead.id,{lost_reason:e.target.value,objection_reason:e.target.value})} style={field}><option value=''>Select Reason</option>{[['price_high','Price High'],['finance_issue','Finance Issue'],['family_approval','Family Approval'],['competitor_price','Other Shop Price'],['no_requirement','No Requirement'],['purchase_postponed','Purchase Postponed'],['product_unavailable','Product Unavailable'],['other','Other']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>}
            {draft.customer_response==='call_later' && <div>{label('Call Later Reason')}<select value={draft.objection_reason} onChange={e=>updateAttemptDraft(lead.id,{objection_reason:e.target.value})} style={field}><option value=''>Select Reason</option><option value='busy'>Customer Busy</option><option value='family_approval'>Family Discussion</option><option value='salary_date'>After Salary Date</option><option value='purchase_postponed'>Purchase Later</option><option value='other'>Other</option></select></div>}
            <div data-validation-field="next_action">{label('Next Action *')}<select value={draft.next_action} aria-invalid={!!attemptFieldError(lead.id,'next_action')} onChange={e=>{updateAttemptDraft(lead.id,{next_action:e.target.value});clearAttemptValidationError(lead.id,'next_action');if(e.target.value==='no_followup')clearAttemptValidationError(lead.id,'next_followup_at');}} style={attemptFieldStyle(lead.id,'next_action')}><option value=''>Select Next Action</option>{[['call_again','Call Again'],['whatsapp_details','Send WhatsApp Details'],['send_quotation','Send Quotation'],['home_visit','Home Visit'],['product_demo','Product Demo'],['finance_explain','Explain Finance'],['exchange_valuation','Exchange Valuation'],['no_followup','No Further Follow-up']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select>{attemptFieldErrorText(lead.id,'next_action')}</div>
            {draft.next_action && draft.next_action!=='no_followup' && <div data-validation-field="next_followup_at">{label('Next Follow-up Date & Time *')}<input type='datetime-local' required value={draft.next_followup_at} aria-invalid={!!attemptFieldError(lead.id,'next_followup_at')} onChange={e=>{updateAttemptDraft(lead.id,{next_followup_at:e.target.value});clearAttemptValidationError(lead.id,'next_followup_at');}} style={attemptFieldStyle(lead.id,'next_followup_at')}/>{attemptFieldErrorText(lead.id,'next_followup_at')}</div>}
            <div>{label('Additional Remarks (Optional)')}<select value={draft.remarks} onChange={e=>updateAttemptDraft(lead.id,{remarks:e.target.value})} style={field}><option value=''>No Additional Remarks</option>{['Customer asked for best price','Asked to compare models','Family approval pending','Finance details shared','Offer details shared','Stock availability to confirm','Customer will visit store','Other – add note separately'].map(x=><option key={x}>{x}</option>)}</select></div>
            <div style={{gridColumn:'1/-1'}}>{label('Employee Note / Conversation Details (Optional)')}<textarea rows={3} value={draft.conversation_note||''} onChange={e=>updateAttemptDraft(lead.id,{conversation_note:e.target.value})} placeholder='కస్టమర్ ఏమన్నారు? ఏ Product గురించి మాట్లాడారు? ధర / Offer / Objection / తదుపరి చేయాల్సిన పని వివరాలు ఇక్కడ రాయండి…' style={{...field,minHeight:76,resize:'vertical'}}/></div>
          </div>
          {isDirectWalkin && proofedAttempts < 5 && <div style={{marginTop:12,padding:12,border:'1px solid #e8c77b',borderRadius:11,background:'#fffaf0'}}>
            <label htmlFor={`required-call-proof-${lead.id}`} style={{display:'block',fontSize:12,fontWeight:850,color:'#80520a',marginBottom:6}}>📷 Screenshot Proof తప్పనిసరి · {proofedAttempts+1} / 5</label>
            <input id={`required-call-proof-${lead.id}`} type='file' accept='.jpg,.jpeg,.png,image/jpeg,image/png' onChange={e=>setAttemptProofFiles(v=>({...v,[lead.id]:e.target.files?.[0]||null}))} style={{display:'block',width:'100%',fontSize:12}} />
            <div style={{fontSize:11,color:'#80520a',marginTop:5}}>{attemptProofFiles[lead.id] ? `ఎంచుకున్న Screenshot: ${attemptProofFiles[lead.id].name} · ${(attemptProofFiles[lead.id].size/1024).toFixed(1)} KB` : 'మొదటి 5 Attemptsలో ప్రతి దానికి Call Screenshot తప్పనిసరిగా ఎంచుకోండి.'}</div>
          </div>}
          {isDirectWalkin && proofedAttempts >= 5 && <div style={{marginTop:10,fontSize:11,color:'#17663a'}}>✓ మొదటి 5 Attemptsకు Screenshot Proofలు ఉన్నాయి. ఇకపై Screenshot Upload Optional.</div>}
          <button className="dk-followup-save" type='button' disabled={busy} onClick={()=>createContactAttempt(lead.id)} style={{...btn,marginTop:12,background:'linear-gradient(90deg,#1557c0,#0875df)',borderRadius:10,padding:'10px 18px'}}>{busy?'Saving…':'✓ Save Interaction & Schedule'}</button>
          {attemptSaveSuccess[lead.id] && <div role='status' aria-live='polite' style={{marginTop:12,padding:'12px 14px',border:'1px solid #86d6a0',borderLeft:'5px solid #16a34a',borderRadius:10,background:'#effcf3',color:'#166534',fontSize:13,fontWeight:800,lineHeight:1.55}}>{attemptSaveSuccess[lead.id]}</div>}
        </div>
      </details>
      {actualAttempts.length>0 && (() => {
        const showAll = !!expandedAttemptHistory[lead.id];
        const visibleAttempts = showAll ? actualAttempts : actualAttempts.slice(0,5);
        const resultInfo = value => {
          const map = {
            connected:['మాట్లాడారు','success'], not_answered:['స్పందించలేదు','danger'], busy:['Line Busy','warning'], switched_off:['Phone Off','muted'],
            call_later:['తర్వాత Call చేయమన్నారు','warning'], not_interested:['Interest లేదు','muted'],
            whatsapp_replied:['Reply వచ్చింది','success'], no_reply:['Reply రాలేదు','danger']
          };
          return map[value] || [String(value||'—').replaceAll('_',' '),'muted'];
        };
        const tone = kind => ({success:{bg:'#dcfce7',color:'#166534'},danger:{bg:'#fee2e2',color:'#b42318'},warning:{bg:'#fef3c7',color:'#92400e'},muted:{bg:'#edf2f7',color:'#475467'}}[kind]);
        return <section style={{marginTop:14,border:'1px solid #cbdaf2',borderRadius:15,overflow:'hidden',background:'#fff',boxShadow:'0 4px 16px rgba(25,55,105,.05)'}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',padding:'13px 15px',background:'linear-gradient(90deg,#e6efff,#f7faff)'}}>
            <div><div style={{fontWeight:900,color:'#102d61',fontSize:15}}>📋 Contact History <span style={{fontSize:12,color:'#64748b'}}>({actualAttempts.length})</span></div><div style={{fontSize:11,color:'#64748b',marginTop:3}}>Call / WhatsApp సంక్షిప్త Report</div></div>
            {actualAttempts.length>5&&<button type='button' onClick={()=>setExpandedAttemptHistory(v=>({...v,[lead.id]:!v[lead.id]}))} style={{...btn,background:'#fff',color:'#174b91',border:'1px solid #b9cdf1',borderRadius:9,padding:'8px 11px'}}>{showAll?'Show Less':'Full History చూడండి'} {showAll?'↑':'→'}</button>}
          </div>
          <div style={{overflowX:'auto'}}><table style={{width:'100%',minWidth:650,borderCollapse:'collapse',fontSize:12}}>
            <thead><tr style={{background:'#173d75',color:'#fff',textAlign:'left'}}>{['Date & Time','Attempt','Result','Notes','Action'].map(x=><th key={x} style={{padding:'10px 11px',fontWeight:800,whiteSpace:'nowrap'}}>{x}</th>)}</tr></thead>
            <tbody>{visibleAttempts.map((a,index)=>{const [resultText,resultTone]=resultInfo(a.contact_result);const colors=tone(resultTone);return <tr key={a.id} style={{background:index%2?'#f8fbff':'#fff',borderBottom:'1px solid #e6edf7'}}>
              <td style={{padding:'10px 11px',whiteSpace:'nowrap',color:'#263b5e',fontWeight:700}}>{new Date(a.attempted_at).toLocaleDateString('en-IN')}<div style={{fontSize:11,color:'#718096',fontWeight:500}}>{new Date(a.attempted_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}</div></td>
              <td style={{padding:'10px 11px',whiteSpace:'nowrap',fontWeight:750,color:a.contact_method==='call'?'#24539a':'#12805c'}}>{a.contact_method==='call'?'📞 Call':'🟢 WhatsApp'}</td>
              <td style={{padding:'10px 11px'}}><span style={{display:'inline-block',padding:'5px 9px',borderRadius:20,background:colors.bg,color:colors.color,fontWeight:850,whiteSpace:'nowrap'}}>{resultText}</span></td>
              <td style={{padding:'10px 11px',color:'#475467',maxWidth:260}}>{interactionForAttempt(a.id).customer_response ? `${interactionForAttempt(a.id).customer_response.replaceAll('_',' ')} · ${interactionForAttempt(a.id).required_product||''} · ${interactionForAttempt(a.id).next_action||''}` : (a.notes||'—')}</td>
              <td style={{padding:'10px 11px',minWidth:150}}>
                <button type='button' disabled={busy || a.performed_by!==employeeId || !!proofForAttempt(a.id)} onClick={()=>document.getElementById(`call-proof-${a.id}`)?.click()} style={{border:'1px solid #b9cdf1',background:'#edf4ff',color:'#174b91',borderRadius:9,padding:'7px 9px',fontWeight:850,cursor:'pointer'}}>📷 {'Upload Proof'}</button>
                <input id={`call-proof-${a.id}`} type='file' accept='.jpg,.jpeg,.png,image/jpeg,image/png' style={{display:'none'}} onChange={e=>{const file=e.target.files?.[0];if(file)uploadContactAttemptProof(a,file);e.target.value='';}}/>
                {proofForAttempt(a.id) && <div style={{fontSize:10,marginTop:5,color:proofForAttempt(a.id).admin_review_status==='verified'?'#16803c':proofForAttempt(a.id).admin_review_status==='rejected'?'#b42318':'#8a5a00',fontWeight:800}}>{proofForAttempt(a.id).admin_review_status==='verified'?'✓ Admin Verified':proofForAttempt(a.id).admin_review_status==='rejected'?'Rejected':'Proof Uploaded · Pending'}</div>}
              </td>
            </tr>})}</tbody>
          </table></div>
        </section>;
      })()}
      {history.length>0 && <details style={{marginTop:10,border:'1px solid #e2e8f0',borderRadius:12,background:'#fbfcfe',padding:12}}><summary style={{cursor:'pointer',fontSize:13,fontWeight:800,color:'#344767'}}>🗓 Previous Follow-up Records ({history.length}) · View when needed</summary>{history.map(h=><div key={h.id} style={{padding:'8px 2px',borderBottom:'1px solid #edf0f4',fontSize:12,display:'flex',gap:10,flexWrap:'wrap'}}><b>{new Date(h.scheduled_at).toLocaleString('en-IN')}</b><span>{h.status==='completed'?'Completed':h.status==='cancelled'?'Cancelled':h.status==='pending'?'Pending':h.status}</span><span>{h.customer_response||''}</span>{h.followup_notes&&!isSystemOperationNote(h.followup_notes)&&<span>{h.followup_notes}</span>}</div>)}</details>}
    </article>;
  }

  async function searchLeadCustomer() {
    const mobile = phoneDigits(leadForm.mobile).slice(-10);
    if (mobile.length !== 10) { setNotice('ముందుగా సరైన 10 అంకెల Mobile Number నమోదు చేయండి.'); return; }
    setLeadMobileSearching(true); setLeadMobileChecked(false); setLeadCustomerMatch(null); setLeadCustomerHistory(null); setNotice('');
    try {
      // Detect duplicate customer rows before using the normalized history RPC.
      const { data: customerRows, error: customerError } = await supabase.from('customers')
        .select('id,full_name,mobile_number,address,photo_path')
        .ilike('mobile_number', `%${mobile}`)
        .limit(2);
      if (customerError) throw customerError;
      if ((customerRows || []).length > 1) throw new Error('ఈ Mobile Number‌కు ఒకటి కంటే ఎక్కువ Customer Records కనిపిస్తున్నాయి. Admin‌తో పరిశీలించండి.');

      const { data: historyData, error: historyError } = await supabase.rpc('dk_search_customer_lead_history', {
        p_mobile_number: mobile
      });
      if (historyError) throw historyError;
      if (!historyData || typeof historyData !== 'object') throw new Error('Customer History వివరాలు సరైన రూపంలో రాలేదు.');

      const row = customerRows?.[0] || null;
      const match = historyData.found ? {
        id: historyData.customer_id || row?.id || null,
        full_name: historyData.customer_name || row?.full_name || '',
        mobile_number: historyData.mobile_number || row?.mobile_number || mobile,
        address: historyData.address || row?.address || '',
        photo_path: historyData.photo_path || row?.photo_path || ''
      } : null;

      setLeadCustomerMatch(match);
      setLeadCustomerHistory(historyData);
      setCustomerPhotoFile(null);
      if (match?.photo_path) {
        const { data: signedPhoto } = await supabase.storage.from('customer-photos').createSignedUrl(match.photo_path, 3600);
        setCustomerPhotoPreview(signedPhoto?.signedUrl || '');
      } else setCustomerPhotoPreview('');
      setCustomerPopupOpen(true);
      setLeadMobileChecked(true);
      if (match) {
        setLeadForm(current => ({...current, ...splitCustomerName(match.full_name || ''), address: match.address || current.address, mobile}));
        setNotice(`పాత Customer దొరికారు: ${match.full_name || 'పేరు లేదు'}. Lead History పరిశీలించి సరైన Category ఎంచుకోండి.`);
      } else {
        setLeadForm(current => ({...current, surname:'', name:'', mobile}));
        setNotice('ఈ నంబర్‌తో Customer Record లేదు. కొత్త Customer + Lead నమోదు చేయవచ్చు.');
      }
    } catch (err) {
      setNotice('Mobile / Lead History Search కాలేదు: ' + (err.message || 'Unknown error'));
    } finally { setLeadMobileSearching(false); }
  }

  async function uploadCustomerPhoto() {
    if (!leadCustomerMatch?.id) {
      setNotice('ముందుగా Customer Record సృష్టించాలి. కొత్త Customer కోసం Lead Save చేసిన తర్వాత Mobile Search చేసి Photo Upload చేయండి.');
      return;
    }
    if (!customerPhotoFile) { setNotice('ముందుగా Customer Photo ఎంచుకోండి.'); return; }
    if (!customerPhotoFile.type.startsWith('image/')) { setNotice('JPG, PNG లేదా WEBP Image మాత్రమే ఎంచుకోండి.'); return; }
    if (customerPhotoFile.size > 5 * 1024 * 1024) { setNotice('Photo 5 MB కంటే తక్కువగా ఉండాలి.'); return; }
    setCustomerPhotoUploading(true); setNotice('');
    setCustomerPhotoStatus('Photo Upload ప్రారంభమైంది...');
    try {
      const ext = (customerPhotoFile.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
      // Keep one replaceable profile-photo object per customer; repeated uploads overwrite it.
      const path = `${leadCustomerMatch.id}/profile.${ext}`;
      setCustomerPhotoStatus('1/3 · Photo Storageలో Upload అవుతోంది...');
      const { error: uploadError } = await supabase.storage.from('customer-photos').upload(path, customerPhotoFile, { upsert: true, contentType: customerPhotoFile.type });
      if (uploadError) throw new Error('Storage Upload: ' + uploadError.message);

      setCustomerPhotoStatus('2/3 · Customer Recordలో Photo Path Save అవుతోంది...');
      const { data: savedCustomer, error: updateError } = await supabase.rpc('dk_update_customer_photo_path', {
        p_customer_id: leadCustomerMatch.id,
        p_photo_path: path
      });
      if (updateError) throw new Error('Customer Photo Path Save: ' + updateError.message);
      if (!savedCustomer?.success || savedCustomer.photo_path !== path) {
        throw new Error(savedCustomer?.message || 'Customer Recordలో Photo Path Save కాలేదు.');
      }

      setCustomerPhotoStatus('3/3 · Photo Preview తయారవుతోంది...');
      const { data: signedData, error: signedError } = await supabase.storage.from('customer-photos').createSignedUrl(path, 3600);
      if (signedError) throw new Error('Photo Preview: ' + signedError.message);
      const photoUrl = signedData?.signedUrl;
      if (!photoUrl) throw new Error('Photo Preview URL పొందలేకపోయాం.');

      setLeadCustomerMatch(current => ({ ...current, photo_path: path }));
      setCustomerPhotoPreview(photoUrl);
      setCustomerPhotoFile(null);
      setCustomerPhotoStatus('✓ Customer Photo విజయవంతంగా Save అయింది. Desktopలో కూడా కనిపిస్తుంది.');
      setNotice('Customer Photo విజయవంతంగా Upload & Save అయింది.');
    } catch (err) {
      const message = err.message || 'Unknown error';
      setCustomerPhotoStatus('✕ Save కాలేదు: ' + message);
      setNotice('Photo Upload / Save కాలేదు: ' + message);
    } finally { setCustomerPhotoUploading(false); }
  }

  async function loadActiveProductMaster() {
    setOfficialProductsLoading(true);
    setOfficialProductsError('');
    try {
      const { data, error } = await supabase
        .from('dk_product_master')
        .select('id,product_name,product_category,brand,model')
        .eq('is_active', true)
        .order('product_category', { ascending: true })
        .order('product_name', { ascending: true });
      if (error) throw error;
      const rows = Array.isArray(data) ? data : [];
      setOfficialProducts(rows);
      if (!rows.length) setOfficialProductsError('Admin Product Master‌లో Active Products లేవు. Admin‌ను సంప్రదించండి.');
      return rows;
    } catch (error) {
      setOfficialProducts([]);
      setOfficialProductsError('Product Master Load కాలేదు: ' + (error.message || 'Unknown error') + ' · dk_product_master SELECT RLS Policy తనిఖీ చేయండి.');
      return [];
    } finally {
      setOfficialProductsLoading(false);
    }
  }

  async function loadEmployeeComms() {
    const [n,c] = await Promise.all([
      supabase.from('dk_notifications').select('id,title,message,notification_type,created_at,expires_at').order('created_at',{ascending:false}).limit(100),
      supabase.from('dk_team_chat_messages').select('id,employee_id,message_text,image_path,created_at,employee:employees(full_name,employee_code)').gte('created_at',new Date(Date.now()-7*86400000).toISOString()).order('created_at',{ascending:true}).limit(300)
    ]);
    if (!n.error) setEmployeeNotifications(n.data||[]);
    if (!c.error) {
      const rows = c.data||[];
      const paths = rows.filter(x=>x.image_path).map(x=>x.image_path);
      const signed = {};
      await Promise.all(paths.map(async path=>{const {data}=await supabase.storage.from('dk-team-chat').createSignedUrl(path,3600);if(data?.signedUrl)signed[path]=data.signedUrl;}));
      setTeamChatMessages(rows.map(x=>({...x,image_url:signed[x.image_path]||''})));
    }
    await loadActiveProductMaster();
  }

  const officialProductCategories = Array.from(new Map(
    officialProducts
      .map(p => String(p.product_category || '').trim())
      .filter(Boolean)
      .map(category => [category.toLowerCase(), category])
  ).values());
  const saleProductsForCategory = (category) => officialProducts.filter(p => String(p.product_category || '').trim().toLowerCase() === String(category || '').trim().toLowerCase());
  const chooseSaleProduct = (index, productId) => {
    const product = officialProducts.find(p => p.id === productId);
    updateSaleItem(index, { product_master_id: product?.id || '', product: product?.product_name || '', brand: product?.brand || '', model: product?.model || '' });
  };

  useEffect(() => {
    if (!officialProductCategories.length) return;
    const currentIsActive = officialProductCategories.some(
      category => category.toLowerCase() === String(leadForm.category || '').trim().toLowerCase()
    );
    if (!currentIsActive) {
      setLeadForm(current => ({ ...current, category: officialProductCategories[0], product_master_id: '', brand: '' }));
    }
  }, [officialProducts]);

  async function compressTeamChatImage(file) {
    if (!file) return null;
    if (!file.type.startsWith('image/')) throw new Error('Image files మాత్రమే అనుమతి.');
    if (typeof createImageBitmap !== 'function') return file;
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!blob) throw new Error('Photo compression విఫలమైంది.');
    return new File([blob], `chat-${Date.now()}.jpg`, { type: 'image/jpeg' });
  }

  async function sendTeamChatMessage(e) {
    e.preventDefault();
    if (!teamChatDraft.trim() && !teamChatImage) return;
    if (teamChatImage && !['image/jpeg','image/png','image/webp'].includes(teamChatImage.type)) { setTeamChatNotice('JPG / PNG / WEBP Photo మాత్రమే. Video Upload అనుమతి లేదు.'); return; }
    setTeamChatBusy(true); setTeamChatNotice('');
    try {
      let imagePath=null;
      if (teamChatImage) {
        const compressedImage=await compressTeamChatImage(teamChatImage);
        if(compressedImage.size>2*1024*1024) throw new Error('Compression తర్వాత కూడా Photo 2 MB కంటే ఎక్కువగా ఉంది. చిన్న Photo ఎంచుకోండి.');
        imagePath=`${employeeId}/${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`;
        const {error:uploadError}=await supabase.storage.from('dk-team-chat').upload(imagePath,compressedImage,{contentType:'image/jpeg',upsert:false});
        if(uploadError) throw uploadError;
      }
      const {error}=await supabase.from('dk_team_chat_messages').insert({employee_id:employeeId,message_text:teamChatDraft.trim()||null,image_path:imagePath});
      if(error) { if(imagePath) await supabase.storage.from('dk-team-chat').remove([imagePath]); throw error; }
      setTeamChatDraft('');setTeamChatImage(null);setTeamChatNotice('Message పంపబడింది.');await loadEmployeeComms();
    } catch(error){setTeamChatNotice('పంపలేకపోయాం: '+error.message);}
    finally{setTeamChatBusy(false);}
  }

  async function createLead(e) {
    e.preventDefault();
    if (!leadMobileChecked) { setNotice('ముందుగా Mobile Number Search చేయండి.'); return; }
    const selectedMasterProduct = officialProducts.find(p => p.id === leadForm.product_master_id && p.is_active !== false);
    if (!selectedMasterProduct) { setNotice('Admin Product Master‌లోని Active Product‌ను తప్పనిసరిగా ఎంచుకోండి. Product List కనిపించకపోతే Refresh చేసి Admin‌ను సంప్రదించండి.'); return; }
    if (String(selectedMasterProduct.product_category || '').trim().toLowerCase() !== String(leadForm.category || '').trim().toLowerCase()) {
      setNotice('ఎంచుకున్న Product Category సరిపోలడం లేదు. Category మరియు Product‌ను మళ్లీ ఎంచుకోండి.'); return;
    }
    if (leadForm.expected && !leadForm.expectedTime) { setNotice('Expected Purchase Date ఇచ్చినప్పుడు Time కూడా తప్పనిసరిగా ఎంచుకోండి.'); return; }
    if (!String(leadForm.surname||'').trim() || !String(leadForm.name||'').trim()) { setNotice('Surname మరియు Customer Full Name రెండూ నమోదు చేయండి.'); return; }
    const alternateDigits = phoneDigits(leadForm.alternate).slice(-10);
    if (leadForm.alternate && alternateDigits.length !== 10) { setNotice('Alternate Mobile Number 10 అంకెలు ఉండాలి.'); return; }
    setBusy(true); setNotice('');
    try {
      const { data, error } = await supabase.rpc('dk_create_lead', {
        p_customer_name: combinedLeadCustomerName,
        p_mobile_number: leadForm.mobile.trim(),
        p_address: leadForm.address.trim() || null,
        p_product_category: leadForm.category,
        p_brand_model: leadForm.brand.trim() || null,
        p_requirement_details: leadForm.details.trim() || null,
        p_lead_source: leadForm.source,
        p_expected_purchase_date: leadForm.expected || null,
        p_approximate_budget: leadForm.budget ? Number(leadForm.budget) : null,
        p_priority: leadForm.priority,
        p_employee_remarks: leadForm.remarks.trim() || null
      });
      if (error) throw error;
      const rpcResult = Array.isArray(data) ? (data[0] || {}) : (data || {});
      let alternateSaveMessage = '';
      if (alternateDigits && rpcResult.customer_id) {
        const { data: alternateSaved, error: alternateError } = await supabase.rpc('dk_set_customer_alternate_number', { p_customer_id: rpcResult.customer_id, p_alternate_number: alternateDigits });
        if (alternateError) alternateSaveMessage = `Lead Save అయింది, కానీ Alternate Number Save కాలేదు: ${alternateError.message}`;
        else if (!alternateSaved?.success) alternateSaveMessage = 'Lead Save అయింది, కానీ Alternate Number నిర్ధారించబడలేదు. Admin‌ను సంప్రదించండి.';
      }
      let autoFollowupMessage = '';
      let productLinkMessage = '';
      let createdLeadId = rpcResult.lead_id || rpcResult.id || rpcResult.lead?.id || null;
      if (!createdLeadId && rpcResult.lead_code) {
        const { data: matchedLead, error: lookupError } = await supabase
          .from('leads').select('id').eq('lead_code', rpcResult.lead_code).maybeSingle();
        if (!lookupError && matchedLead?.id) createdLeadId = matchedLead.id;
        else if (lookupError) productLinkMessage = `Product Link చేయలేకపోయాం: ${lookupError.message}`;
      }
      if (leadForm.product_master_id) {
        if (!createdLeadId) {
          productLinkMessage = 'Lead Save అయింది, కానీ Product ID Link చేయడానికి Lead ID దొరకలేదు. Admin‌ను సంప్రదించండి.';
        } else {
          const { data: linkResult, error: linkError } = await supabase.rpc('dk_link_lead_product_master', {
            p_lead_id: createdLeadId,
            p_product_master_id: leadForm.product_master_id
          });
          if (linkError || linkResult?.success !== true) {
            productLinkMessage = `Lead Save అయింది, కానీ Product Link కాలేదు: ${linkError?.message || linkResult?.message || 'Unknown error'}`;
          }
        }
      }
      if (leadForm.expected && leadForm.expectedTime) {
        // The RPC may return only lead_code; resolve the saved Lead ID from that code.
        let newLeadId = rpcResult.lead_id || rpcResult.id || rpcResult.lead?.id || null;
        if (!newLeadId && rpcResult.lead_code) {
          const { data: matchedLead, error: lookupError } = await supabase
            .from('leads').select('id').eq('lead_code', rpcResult.lead_code).maybeSingle();
          if (!lookupError && matchedLead?.id) newLeadId = matchedLead.id;
          else if (lookupError) autoFollowupMessage = ` కానీ Lead ID వెతకడంలో సమస్య: ${lookupError.message}`;
        }
        if (newLeadId) {
          const scheduledAt = new Date(`${leadForm.expected}T${leadForm.expectedTime}:00`);
          if (Number.isNaN(scheduledAt.getTime())) throw new Error('Follow-up Date & Time సరైనది కాదు.');
          const scheduledIso = scheduledAt.toISOString();
          // Prevent an accidental duplicate for the same Lead and exact schedule.
          const { data: existingFollowup, error: duplicateCheckError } = await supabase
            .from('lead_followups').select('id').eq('lead_id', newLeadId).eq('scheduled_at', scheduledIso).limit(1).maybeSingle();
          if (duplicateCheckError) {
            autoFollowupMessage = ` కానీ Duplicate Check విఫలమైంది: ${duplicateCheckError.message}`;
          } else if (existingFollowup?.id) {
            autoFollowupMessage = ' ఈ తేదీ/సమయానికి Follow-up ఇప్పటికే ఉంది.';
          } else {
            const { error: followupError } = await supabase.from('lead_followups').insert({
              lead_id: newLeadId,
              scheduled_at: scheduledIso,
              task_assignee_id: employeeId,
              created_by: employeeId,
              followup_notes: 'Auto-created from Expected Purchase Date & Time during Lead registration.',
              status: 'pending'
            });
            if (followupError) autoFollowupMessage = ` కానీ Follow-up Schedule సృష్టించలేదు: ${followupError.message}`;
            else autoFollowupMessage = ' Follow-up కూడా ఆటోమేటిక్‌గా Schedule అయింది.';
          }
        } else if (!autoFollowupMessage) {
          autoFollowupMessage = ' Lead Save అయింది, కానీ Lead ID దొరకలేదు. Follow-up సృష్టించలేదు.';
        }
      }
      autoFollowupMessage = [alternateSaveMessage, productLinkMessage, autoFollowupMessage].filter(Boolean).join(' ');
      setLeadForm({...emptyLeadForm, category:officialProductCategories[0] || ''});
      setLeadMobileChecked(false); setLeadCustomerMatch(null);
      setLeadCustomerHistory(null); closeCustomer360(); setCustomerPhotoFile(null); setCustomerPhotoPreview('');
      setNotice('');
      setLeadSuccess({
        leadCode: rpcResult.lead_code || '',
        customerName: combinedLeadCustomerName,
        mobile: leadForm.mobile.trim(),
        category: leadForm.category,
        customerReused: !!rpcResult.customer_reused,
        followupMessage: autoFollowupMessage
      });
      await loadData();
    } catch(err) {
      const message = err.message || 'Unknown error';
      if (message.includes('DUPLICATE_LEAD')) setNotice('ఈ Mobile Number + Product Categoryకు ఇప్పటికే Active Lead ఉంది. క్రింది Customer Lead Historyలో పాత Lead‌ను చూడండి.');
      else if (message.includes('ADMIN_APPROVAL_REQUIRED')) setNotice('ఈ Customer Lead‌ను మళ్లీ ప్రారంభించడానికి Admin Approval అవసరం. పాత Leadపై Request Reopen ఉపయోగించండి.');
      else setNotice('Lead సేవ్ కాలేదు: ' + message);
    }
    finally { setBusy(false); }
  }

  async function refreshAttendanceCorrectionRequests() {
    const {data,error} = await supabase.from('attendance_correction_requests')
      .select('id,attendance_record_id,attendance_date,field_name,old_value,requested_value,reason,status,admin_note,created_at,reviewed_at')
      .order('created_at',{ascending:false}).limit(100);
    if (!error) setAttendanceCorrectionRequests(data || []);
    return {data,error};
  }
  useEffect(() => {
    if (active === 'attendance_salary') refreshAttendanceCorrectionRequests();
  }, [active]);
  function openAttendanceCorrection(row, fieldName) {
    const oldValue = row?.[fieldName] || '';
    setAttendanceCorrectionDraft({attendance_id:row.id,attendance_date:row.attendance_date,field_name:fieldName,old_value:oldValue,new_value:toLocalDateTimeInput(oldValue),reason:''});
    setAttendanceCorrectionNotice('');
    setAttendanceCorrectionRemovePunch(false);
    setAttendanceCorrectionOpen(true);
  }
  async function submitAttendanceCorrectionRequest(e) {
    e.preventDefault();
    const d = attendanceCorrectionDraft;
    if (!d.attendance_id || (!attendanceCorrectionRemovePunch && !d.new_value) || !d.reason.trim()) { setAttendanceCorrectionNotice('సరైన సమయం లేదా Punch తొలగింపు ఎంపిక మరియు కారణం నమోదు చేయండి.'); return; }
    const requested = attendanceCorrectionRemovePunch ? null : new Date(d.new_value);
    if (!attendanceCorrectionRemovePunch && Number.isNaN(requested.getTime())) { setAttendanceCorrectionNotice('సమయం సరైనది కాదు.'); return; }
    if (attendanceCorrectionRemovePunch && !d.old_value) { setAttendanceCorrectionNotice('ఈ Fieldలో ఇప్పటికే Punch లేదు.'); return; }
    if (!attendanceCorrectionRemovePunch && d.old_value && requested.getTime() === new Date(d.old_value).getTime()) { setAttendanceCorrectionNotice('కొత్త సమయం పాత సమయంతో ఒకేలా ఉంది.'); return; }
    setAttendanceCorrectionBusy(true); setAttendanceCorrectionNotice('');
    try {
      const {error} = await supabase.from('attendance_correction_requests').insert({
        attendance_record_id:d.attendance_id, employee_id:employeeId, attendance_date:d.attendance_date, field_name:d.field_name,
        old_value:d.old_value || null, requested_value:requested ? requested.toISOString() : null, reason:(attendanceCorrectionRemovePunch?'REMOVE PUNCH: ':'')+d.reason.trim(), status:'pending'
      });
      if (error) throw error;
      setAttendanceCorrectionNotice('✓ Admin‌కు Correction Request పంపబడింది. Approval వచ్చే వరకు Attendance మారదు.');
      setAttendanceCorrectionOpen(false);
      await refreshAttendanceCorrectionRequests();
    } catch(err) { setAttendanceCorrectionNotice('Request పంపలేకపోయాం: '+(err.message||'Unknown error')+' · Attendance Correction SQL అమలైందో చూడండి.'); }
    finally { setAttendanceCorrectionBusy(false); }
  }

  async function submitCorrectionRequest(e) {
    e.preventDefault();
    const d = correctionDraft;
    if (!d.record_ref.trim() || !d.field_name.trim() || !d.reason.trim()) {
      setNotice('Record Reference, Field Name మరియు Correction Reason తప్పనిసరి.');
      return;
    }
    if (d.old_value === d.new_value) {
      setNotice('పాత విలువ మరియు కొత్త విలువ ఒకేలా ఉన్నాయి.');
      return;
    }
    setBusy(true); setNotice('');
    try {
      const { error } = await supabase.from('correction_requests').insert({
        module: d.module,
        record_ref: d.record_ref.trim(),
        field_name: d.field_name.trim(),
        old_value: d.old_value,
        new_value: d.new_value,
        reason: d.reason.trim(),
        requested_by: employeeId,
        status: 'pending'
      });
      if (error) throw error;
      setCorrectionDraft({module:'leads',record_ref:'',field_name:'',old_value:'',new_value:'',reason:''});
      setCorrectionOpen(false);
      setNotice('Correction Request Admin‌కు పంపబడింది. Approval వచ్చే వరకు అసలు Record మారదు.');
      await loadData();
    } catch (err) {
      setNotice('Correction Request పంపలేకపోయాం: ' + (err.message || 'Unknown error') + ' · Correction SQL Migration అమలైందో చూడండి.');
    } finally { setBusy(false); }
  }


  async function submitAdminQuery(e) {
    e.preventDefault();
    const subject = querySubject.trim();
    const message = queryMessage.trim();
    if (!subject || !message) { setNotice('Subject మరియు Query వివరాలు తప్పనిసరి.'); return; }
    setBusy(true); setNotice('');
    try {
      const { error } = await supabase.from('employee_admin_queries').insert({
        employee_id: employeeId,
        subject,
        message,
        status: 'pending'
      });
      if (error) throw error;
      setQuerySubject('');
      setQueryMessage('');
      setNotice('మీ Request Admin‌కు విజయవంతంగా పంపబడింది.');
      await loadData();
    } catch (err) {
      setNotice('Request పంపలేకపోయాం: ' + (err.message || 'Unknown error') + ' · అవసరమైన SQL Migration అమలైందో చూడండి.');
    } finally { setBusy(false); }
  }

  // Mark the Lead itself as Not Interested so every active Follow-up bucket
  // immediately excludes it. The status audit trigger enables same-day Undo.
  async function markLeadNotInterestedFromFollowup(lead) {
    if (!lead?.id) return;
    if (lead.original_lead_owner_id !== employeeId) {
      setNotice('ఈ Lead యొక్క Original Lead Owner మాత్రమే Not Interested status మార్చగలరు.');
      return;
    }
    const customer = customerFor(lead) || {};
    const confirmed = window.confirm(
      `${customer.full_name || 'ఈ Customer'} ను Not Interested గా నమోదు చేయాలా?\n\n` +
      'ఈ Lead Active Follow-ups నుంచి తొలగి Reports లో Not Interested Leads కింద కనిపిస్తుంది.\n' +
      'ఈరోజు రాత్రి 11:59 PM IST లోపు Undo చేయవచ్చు.'
    );
    if (!confirmed) return;
    setBusy(true); setNotice('');
    try {
      // Use the SECURITY DEFINER RPC for the lifecycle update. This avoids a
      // client-side RLS update silently leaving the Lead active and missing in Reports.
      const { data: statusData, error: statusError } = await supabase.rpc('dk_employee_mark_lead_not_interested', {
        p_lead_id: lead.id,
        p_reason: 'Marked Not Interested from Follow-up task'
      });
      if (statusError) throw statusError;
      if (statusData?.success === false) throw new Error(statusData?.message || 'Lead status update కాలేదు.');

      // Reflect the confirmed database status immediately in this workspace.
      // This moves the same Lead out of active buckets and into the Not Interested
      // section without waiting for a second render or a report-page refresh.
      setLeads(current => current.map(row => row.id === lead.id
        ? { ...row, status: 'not_interested', closed_at: statusData?.updated_at || new Date().toISOString() }
        : row));

      // This is a Lead status action, not a recorded phone attempt.
      // Do not create a synthetic contact_attempt here; genuine calls must be
      // entered through the interaction form, which enforces screenshot proof
      // for the first five Direct Walk-in attempts.

      setNotice('Lead Not Interested Reportలో నమోదు అయింది. Active Follow-ups నుంచి తొలగించబడింది. పొరపాటైతే ఈరోజే Undo చేయండి.' + interactionWarning);
      await loadData();
    } catch (err) {
      setNotice('Not Interested నమోదు కాలేదు: ' + (err?.message || 'Unknown error') + ' · Not Interested SQL Migration మరియు permissions తనిఖీ చేయండి.');
      await loadData();
    } finally { setBusy(false); }
  }

  async function createContactAttempt(leadId) {
    const draft = attemptDraft(leadId);
    // One customer-level contact per local calendar day, even when the
    // customer has multiple Product Leads. Keep each Lead/Sale/Owner separate.
    const targetLead = leads.find(row => row.id === leadId);
    const targetCustomer = targetLead ? customerFor(targetLead) : {};
    const targetMobile = phoneDigits(targetCustomer?.mobile_number || '');
    if (targetMobile) {
      const localDayKey = value => {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '';
        return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
      };
      const todayKey = localDayKey(new Date());
      const sameCustomerAttempt = contactAttempts.find(attempt => {
        if (localDayKey(attempt.attempted_at) !== todayKey) return false;
        const otherLead = leads.find(row => row.id === attempt.lead_id);
        const otherCustomer = otherLead ? customerFor(otherLead) : {};
        return phoneDigits(otherCustomer?.mobile_number || '') === targetMobile;
      });
      if (sameCustomerAttempt) {
        const priorLead = leads.find(row => row.id === sameCustomerAttempt.lead_id);
        setNotice(`ఈ Customer‌కు ఈరోజు ఇప్పటికే Follow-up నమోదు అయింది (${priorLead?.lead_code || 'Lead'}). అదే కాల్‌లో మిగతా Products వివరాలు చర్చించండి. రెండోసారి Contact Attempt నమోదు చేయకండి.`);
        setAttemptSaveSuccess(current => ({...current, [leadId]: null}));
        return;
      }
    }
    const errors = {};
    if (!draft.result) errors.result = 'Contact Result తప్పనిసరిగా ఎంచుకోండి.';
    if (!draft.customer_response) errors.customer_response = 'Customer Response తప్పనిసరిగా ఎంచుకోండి.';
    if (!draft.next_action) errors.next_action = 'Next Action తప్పనిసరిగా ఎంచుకోండి.';
    if (draft.next_action && draft.next_action !== 'no_followup' && !draft.next_followup_at) {
      errors.next_followup_at = 'ఈ Action కోసం Follow-up Date & Time అవసరం.';
    }
    setAttemptValidationErrors(current => ({ ...current, [leadId]: errors }));
    if (Object.keys(errors).length) {
      setNotice('');
      const firstInvalid = Object.keys(errors)[0];
      window.setTimeout(() => {
        const target = document.querySelector(`[data-followup-lead="${leadId}"] [data-validation-field="${firstInvalid}"]`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const control = target.querySelector('select, input, textarea') || target;
          if (typeof control.focus === 'function') control.focus({ preventScroll: true });
      }
      }, 60);
      return;
    }
    const isDirectWalkinAttempt = String(targetLead?.lead_source || '').trim().toLowerCase() === 'direct_walkin';
    const currentLeadAttemptIds = new Set(leadContactAttempts(leadId).map(row => row.id));
    const proofedAttemptsBeforeSave = isDirectWalkinAttempt
      ? contactAttemptProofs.filter(row => currentLeadAttemptIds.has(row.contact_attempt_id)).length
      : 5;
    const screenshotRequired = isDirectWalkinAttempt && proofedAttemptsBeforeSave < 5;
    const proofFile = attemptProofFiles[leadId] || null;
    if (screenshotRequired && !proofFile) {
      setNotice(`ఈ Direct Walk-in Leadలో మొదటి 5 Attemptsలో ఇది ${proofedAttemptsBeforeSave+1}వ Attempt. Save చేయడానికి ముందుగా Screenshot ఎంచుకోండి.`);
      return;
    }
    setBusy(true); setNotice('');
    setAttemptSaveSuccess(current => ({ ...current, [leadId]: null }));
    let pendingProofPath = null;
    let compressedProofSize = null;
    try {
      if (proofFile) {
        const compressed = await compressCallProofImage(proofFile);
        compressedProofSize = compressed.size;
        const confirmText = `Screenshot Proof Upload చేయాలా?\nOriginal: ${(proofFile.size/1024).toFixed(1)} KB\nCompressed: ${(compressed.size/1024).toFixed(1)} KB`;
        if (!window.confirm(confirmText)) return;
        pendingProofPath = `${employeeId}/${leadId}/pending-${crypto.randomUUID()}.jpg`;
        const {error:proofUploadError} = await supabase.storage.from('lead-call-proofs').upload(pendingProofPath,compressed,{contentType:'image/jpeg',upsert:false,cacheControl:'3600'});
        if (proofUploadError) throw proofUploadError;
      }
      const payload = {
        customer_response:draft.customer_response, interest_level:draft.interest_level || null,
        objection_reason:draft.objection_reason || null, required_product:draft.required_product || null,
        required_brand_model:draft.required_brand_model || null, budget:draft.budget || null,
        purchase_timeline:draft.purchase_timeline || null, finance_required:draft.finance_required || 'no', finance_provider:draft.finance_provider || null,
        exchange_product_details:draft.exchange_product_details || null, exchange_required:draft.exchange_required || 'no', quotation_status:draft.quotation_status || 'not_sent',
        offer_shared:draft.offer_shared === 'yes', home_visit_required:draft.home_visit_required === 'yes',
        demo_required:draft.demo_required === 'yes', next_action:draft.next_action,
        lost_reason:draft.lost_reason || null, remarks:draft.remarks || null,
        next_followup_at:draft.next_followup_at ? new Date(draft.next_followup_at).toISOString() : null
      };
      const { data, error } = await supabase.rpc('dk_save_contact_interaction', {
        p_lead_id:leadId, p_contact_method:draft.method, p_contact_result:draft.result,
        p_notes:[draft.remarks,draft.conversation_note].map(value=>String(value||'').trim()).filter(Boolean).join('\n') || null, p_client_event_id:crypto.randomUUID(), p_details:payload
      });
      if (error) throw error;
      if (pendingProofPath) {
        const attemptStartedAt = new Date(Date.now()-60000).toISOString();
        const {data:createdAttempt,error:attemptLookupError} = await supabase.from('lead_contact_attempts')
          .select('id,lead_id,performed_by,attempted_at')
          .eq('lead_id',leadId).eq('performed_by',employeeId)
          .gte('attempted_at',attemptStartedAt)
          .order('attempted_at',{ascending:false}).limit(1).maybeSingle();
        if (attemptLookupError) throw attemptLookupError;
        if (!createdAttempt?.id) throw new Error('Call Attempt Save అయింది, కానీ దానికి Screenshot Proof link చేయలేకపోయాం. Adminను సంప్రదించండి.');
        const {error:proofRowError} = await supabase.from('lead_contact_attempt_proofs').insert({
          lead_id:leadId,contact_attempt_id:createdAttempt.id,employee_id:employeeId,storage_path:pendingProofPath,
          original_size_bytes:proofFile.size,compressed_size_bytes:compressedProofSize,mime_type:'image/jpeg'
        });
        if (proofRowError) throw proofRowError;
        setAttemptProofFiles(current=>({...current,[leadId]:null}));
      }
      setAttemptDrafts(current => ({ ...current, [leadId]: emptyInteractionDraft() }));
      setAttemptValidationErrors(current => ({ ...current, [leadId]: {} }));
      await loadData();
      const scheduledLabel = draft.next_action !== 'no_followup' && draft.next_followup_at
        ? new Date(draft.next_followup_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
        : '';
      setAttemptSaveSuccess(current => ({
        ...current,
        [leadId]: data?.followup_created
          ? `✓ Follow-up Saved Successfully! ${scheduledLabel ? `Next Follow-up: ${scheduledLabel}. ` : ''}Records లిస్ట్ మరియు Pending కౌంట్ Refresh అయ్యాయి.`
          : '✓ Interaction Saved Successfully! ఈ Customer‌కు Next Follow-up అవసరం లేదు. Records Refresh అయ్యాయి.'
      }));
    } catch (err) {
      setAttemptSaveSuccess(current => ({ ...current, [leadId]: null }));
      setNotice('Interaction / Screenshot Saveలో సమస్య: ' + (err.message || 'DEMO SQL Migration అమలు చేశారా చూడండి.') + (pendingProofPath ? ' · Screenshot Storageలో pendingగా ఉండవచ్చు; Adminతో తనిఖీ చేయండి.' : ''));
    } finally { setBusy(false); }
  }

  function startEditContactAttempt(attempt) {
    setEditingAttempt(attempt);
    const detail = interactionForAttempt(attempt.id);
    setAttemptEditDraft({
      method:attempt.contact_method || 'call', result:attempt.contact_result || '', notes:attempt.notes || '',
      customer_response:detail.customer_response || '', interest_level:detail.interest_level || '',
      objection_reason:detail.objection_reason || '', required_product:detail.required_product || '',
      required_brand_model:detail.required_brand_model || '', budget:detail.budget || '',
      purchase_timeline:detail.purchase_timeline || '', finance_required:detail.finance_required || 'no', finance_provider:detail.finance_provider || '',
      exchange_product_details:detail.exchange_product_details || '', exchange_required:detail.exchange_required || 'no', quotation_status:detail.quotation_status || 'not_sent',
      offer_shared:detail.offer_shared ? 'yes':'no', home_visit_required:detail.home_visit_required ? 'yes':'no',
      demo_required:detail.demo_required ? 'yes':'no', next_action:detail.next_action || '',
      lost_reason:detail.lost_reason || '', remarks:detail.remarks || ''
    });
  }

  async function saveContactAttemptEdit() {
    if (!editingAttempt || !attemptEditDraft.result) { setNotice('Call Result ఎంచుకోండి.'); return; }
    setBusy(true); setNotice('');
    try {
      const { error } = await supabase.from('lead_contact_attempts').update({
        contact_method: attemptEditDraft.method,
        contact_result: attemptEditDraft.result,
        notes: attemptEditDraft.notes.trim() || null
      }).eq('id', editingAttempt.id);
      if (error) throw error;
      const detail = interactionForAttempt(editingAttempt.id);
      if (detail.id) {
        const { error: detailError } = await supabase.from('lead_contact_interaction_details').update({
          customer_response:attemptEditDraft.customer_response || null,
          interest_level:attemptEditDraft.interest_level || null,
          objection_reason:attemptEditDraft.objection_reason || null,
          required_product:attemptEditDraft.required_product || null,
          required_brand_model:attemptEditDraft.required_brand_model || null,
          budget:attemptEditDraft.budget || null,
          purchase_timeline:attemptEditDraft.purchase_timeline || null,
          finance_required:attemptEditDraft.finance_required || 'no', finance_provider:attemptEditDraft.finance_provider || null,
          exchange_product_details:attemptEditDraft.exchange_product_details || null,
          exchange_required:attemptEditDraft.exchange_required || 'no',
          quotation_status:attemptEditDraft.quotation_status || 'not_sent',
          offer_shared:attemptEditDraft.offer_shared === 'yes',
          home_visit_required:attemptEditDraft.home_visit_required === 'yes',
          demo_required:attemptEditDraft.demo_required === 'yes',
          next_action:attemptEditDraft.next_action || null,
          lost_reason:attemptEditDraft.lost_reason || null,
          remarks:attemptEditDraft.remarks || null,
          updated_at:new Date().toISOString()
        }).eq('id',detail.id);
        if (detailError) throw detailError;
      }
      setEditingAttempt(null);
      setNotice('Contact History update అయింది.');
      await loadData();
    } catch (err) {
      setNotice('Update కాలేదు: ' + (err.message || 'Permission / RLS policy check చేయండి.'));
    } finally { setBusy(false); }
  }

  function followupBucket(item) {
    if (item.status === 'completed') return 'completed';
    const when = new Date(item.scheduled_at).getTime();
    if (!Number.isFinite(when)) return 'upcoming';
    const now = Date.now();
    const todayStart = new Date(); todayStart.setHours(0,0,0,0);
    const tomorrowStart = new Date(todayStart); tomorrowStart.setDate(tomorrowStart.getDate()+1);
    if (when < now) return 'overdue';
    if (when >= todayStart.getTime() && when < tomorrowStart.getTime()) return 'today';
    return 'upcoming';
  }
  async function rescheduleFollowup(item) {
    const value = rescheduleDrafts[item.id];
    if (!value) { setNotice('కొత్త Follow-up Date & Time ఎంచుకోండి.'); return; }
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) { setNotice('సరైన Date & Time ఎంచుకోండి.'); return; }
    setBusy(true); setNotice('');
    const { error } = await supabase.from('lead_followups').update({
      scheduled_at: parsed.toISOString(),
      status: 'pending',
      completed_at: null,
      task_assignee_id: employeeId
    }).eq('id', item.id);
    if (error) setNotice('Reschedule చేయలేకపోయాం: ' + error.message);
    else { setNotice(item.status === 'completed' ? 'Completed History నుంచి అదే Follow-up Record Pendingలోకి మార్చబడింది. Duplicate Record సృష్టించలేదు.' : 'Follow-up కొత్త తేదీ మరియు సమయానికి Reschedule అయింది.'); setRescheduleDrafts(v=>({...v,[item.id]:''})); }
    await loadData(); setBusy(false);
  }

  async function createFollowup(e) {
    e.preventDefault(); setBusy(true); setNotice('');
    const {error} = await supabase.from('lead_followups').insert({lead_id:followForm.lead_id,scheduled_at:new Date(followForm.scheduled_at).toISOString(),task_assignee_id:employeeId,created_by:employeeId,customer_response:followForm.response.trim()||null,followup_notes:followForm.notes.trim()||null,status:'pending'});
    setBusy(false);
    if(error) setNotice('Follow-up సేవ్ కాలేదు: '+error.message); else {setNotice('Follow-up నమోదు అయింది.');setFollowForm({lead_id:'',scheduled_at:'',response:'',notes:''});await loadData();}
  }
  async function updateFollowupStatus(followupId, status) {
    setBusy(true); setNotice('');
    const updates = { status, completed_at: status === 'completed' ? new Date().toISOString() : null };
    const { error } = await supabase.from('lead_followups').update(updates).eq('id', followupId);
    if (error) setNotice('Follow-up Status మార్చలేకపోయాం: ' + error.message);
    else setNotice(status === 'completed' ? 'Follow-up పూర్తయినట్లు నమోదు అయింది.' : 'Follow-up మళ్లీ Pendingలోకి మార్చబడింది.');
    await loadData();
    setBusy(false);
  }


  async function searchServiceCustomer() {
    const mobile = phoneDigits(serviceComplaintDraft.mobile_number).slice(-10);
    if (mobile.length !== 10) { setNotice('ముందుగా సరైన 10 అంకెల Mobile Number నమోదు చేయండి.'); return; }
    setServiceCustomerSearching(true); setServiceCustomerLookup(null); setNotice('Customer Masterలో నేరుగా Mobile Numberతో వెతుకుతున్నాం…');
    try {
      // Do not download/scan the first page of the whole Customer Master. The
      // previous 10,000-row request could still be capped by PostgREST's server
      // row limit, hiding older customers from Service Entry search.
      const columns = 'id,full_name,mobile_number,address,photo_path';
      const [exactResult, suffixResult] = await Promise.all([
        supabase.from('customers').select(columns).eq('mobile_number', mobile).limit(5),
        // Also support stored numbers such as +91XXXXXXXXXX.
        supabase.from('customers').select(columns).ilike('mobile_number', `%${mobile}`).limit(5)
      ]);
      if (exactResult.error) throw exactResult.error;
      if (suffixResult.error) throw suffixResult.error;
      const byId = new Map();
      for (const row of [...(exactResult.data || []), ...(suffixResult.data || [])]) {
        if (phoneDigits(row.mobile_number).slice(-10) === mobile) byId.set(row.id, row);
      }
      const matches = [...byId.values()];
      if (matches.length > 1) throw new Error('ఈ Mobile Number‌తో Duplicate Customer Records ఉన్నాయి. Admin పరిశీలన అవసరం.');
      const customer = matches[0] || null;
      if (customer) {
        setServiceCustomerLookup({status:'existing',customer});
        setServiceComplaintDraft(v=>({...v,customer_name:customer.full_name||v.customer_name,mobile_number:customer.mobile_number||mobile,address:customer.address||v.address}));
        setNotice(`✓ Customer Masterలో పాత Customer గుర్తించారు: ${customer.full_name||'పేరు లేదు'}. అదే Customer IDకి Service Complaint లింక్ అవుతుంది.`);
      } else {
        setServiceCustomerLookup({status:'new',customer:null});
        setServiceComplaintDraft(v=>({...v,mobile_number:mobile,customer_name:'',address:''}));
        setNotice('ఈ Mobile Number Customer Masterలో కనిపించలేదు. కొత్త Customer వివరాలు నమోదు చేయండి.');
      }
    } catch(err) {
      setNotice('Customer Search కాలేదు: '+(err?.message||'Unknown error')+' · Customers SELECT Permission / RLS తనిఖీ చేయండి.');
    } finally { setServiceCustomerSearching(false); }
  }

  async function createServiceComplaint(event) {
    event?.preventDefault?.();
    if (serviceComplaintBusy) return;
    const d = serviceComplaintDraft;
    const currentMobile = phoneDigits(d.mobile_number).slice(-10);
    const searchedMobile = phoneDigits(serviceCustomerLookup?.customer?.mobile_number || d.mobile_number).slice(-10);
    if (!serviceCustomerLookup || currentMobile.length!==10 || searchedMobile!==currentMobile) {
      setNotice('Complaint Save చేయడానికి ముందు Mobile Number నమోదు చేసి Search Customer నొక్కండి.'); return;
    }
    if (!String(d.customer_name||'').trim() || !String(d.mobile_number||'').replace(/\D/g,'').trim() || !String(d.complaint_details||'').trim() || !String(d.service_center_name||'').trim() || !phoneDigits(d.service_center_phone||'')) {
      setNotice('Customer Name, Mobile Number, Service Provider పేరు, Phone Number, Complaint వివరాలు తప్పనిసరి.'); return;
    }
    setServiceComplaintBusy(true); setNotice('');
    try {
      const {data,error}=await supabase.rpc('dk_create_service_complaint',{
        p_customer_name:String(d.customer_name).trim(),p_mobile_number:phoneDigits(d.mobile_number),p_address:String(d.address||'').trim()||null,
        p_product_category:d.product_category,p_brand:String(d.brand||'').trim()||null,p_model:String(d.model||'').trim()||null,
        p_product_source:d.product_source,p_purchase_date:d.purchase_date||null,p_warranty_status:d.warranty_status,
        p_serial_number:String(d.serial_number||'').trim()||null,p_complaint_details:String(d.complaint_details).trim(),
        p_service_center_id:(d.service_center_id&&d.service_center_id!=='other')?d.service_center_id:null,p_service_center_name:String(d.service_center_name||'').trim()||null,p_service_center_phone:phoneDigits(d.service_center_phone||'')||null
      });
      if(error) throw error;
      setServiceComplaintDraft({customer_name:'',mobile_number:'',address:'',product_category:'TV',brand:'',model:'',product_source:'outside',purchase_date:'',warranty_status:'unknown',serial_number:'',complaint_details:'',service_center_id:'',service_center_name:'',service_center_phone:'',status:'pending',next_followup_at:''});
      setServiceCustomerLookup(null);
      try { window.localStorage.removeItem(`${serviceDraftStorageKey}_new`); } catch {}
      await loadData(); setNotice(`✓ Complaint నమోదు అయింది: ${data?.complaint_code||'Saved'}`);
    } catch(err) { setNotice('Complaint Save కాలేదు: '+(err?.message||'Unknown error')+' · Service & Repair SQL Migration అమలు చేయండి.'); }
    finally { setServiceComplaintBusy(false); }
  }
  async function completeServiceComplaint(complaint) {
    if (serviceComplaintBusy || complaint.status === 'completed') return;
    const resolutionNotes = window.prompt('Repair / Complaint పరిష్కార వివరాలు నమోదు చేయండి (optional):', complaint.completion_notes || '');
    if (resolutionNotes === null) return;
    setServiceComplaintBusy(true); setNotice('');
    try {
      const { error } = await supabase.rpc('dk_complete_service_complaint', {
        p_complaint_id: complaint.id,
        p_resolution_notes: String(resolutionNotes || '').trim() || null
      });
      if (error) throw error;
      await loadData();
      setNotice('✓ Complaint Completedగా నమోదు అయింది. Employee Reports మరియు Admin Reportsలో కనిపిస్తుంది.');
    } catch (err) {
      setNotice('Complaint Complete కాలేదు: ' + (err?.message || 'Unknown error') + ' · Completion SQL Migration అమలు చేయండి.');
    } finally { setServiceComplaintBusy(false); }
  }

  async function saveServiceComplaintFollowup(complaint) {
    const d=serviceComplaintFollowupDrafts[complaint.id]||{};
    if(!String(d.notes||'').trim() && !String(d.call_result||'').trim()) { setNotice('Follow-up Notes లేదా Call Result నమోదు చేయండి.'); return; }
    setServiceComplaintBusy(true); setNotice('');
    try {
      const {error}=await supabase.rpc('dk_save_service_complaint_followup',{
        p_complaint_id:complaint.id,p_contact_method:d.contact_method||'call',p_call_result:d.call_result||'update',p_notes:String(d.notes||'').trim(),
        p_service_center_name:String(d.service_center_name||'').trim()||null,p_service_center_phone:phoneDigits(d.service_center_phone||'')||null,
        p_service_request_number:String(d.service_request_number||'').trim()||null,p_repair_cost:d.repair_cost===''||d.repair_cost==null?null:Number(d.repair_cost),
        p_next_followup_at:d.next_followup_at?new Date(d.next_followup_at).toISOString():null,p_customer_update:String(d.customer_update||'').trim()||null,
        p_new_status:d.status||complaint.status
      });
      if(error) throw error;
      setServiceComplaintFollowupDrafts(v=>{const next={...v};delete next[complaint.id];return next;});
      await loadData(); setNotice('✓ Follow-up History Save అయింది.');
    } catch(err) { setNotice('Follow-up Save కాలేదు: '+(err?.message||'Unknown error')); }
    finally { setServiceComplaintBusy(false); }
  }

  async function refreshServiceComplaintRows() {
    const { data, error } = await supabase.from('service_complaints')
      .select('id,complaint_code,customer_id,customer:customers(id,full_name,mobile_number,address),customer_name,mobile_number,address,product_category,brand,model,product_source,purchase_date,warranty_status,serial_number,complaint_details,service_center_id,service_center_name,service_center_phone,status,next_followup_at,created_at,created_by,created_by_employee:employees!service_complaints_created_by_fkey(full_name,employee_code),assigned_to,completed_at,completed_by,completion_notes,completed_by_employee:employees!service_complaints_completed_by_fkey(full_name,employee_code),followups:service_complaint_followups(id,complaint_id,employee_id,employee:employees!service_complaint_followups_employee_id_fkey(full_name,employee_code),contact_method,call_result,notes,service_center_name,service_center_phone,service_request_number,repair_cost,next_followup_at,customer_update,status_after,created_at),edits:service_complaint_edit_audit(id,followup_id,record_type,edited_by,edited_at,old_values,new_values,editor:employees!service_complaint_edit_audit_edited_by_fkey(full_name,employee_code))')
      .order('created_at', { ascending: false }).limit(500);
    if (error) throw error;
    setServiceComplaints(data || []);
    return data || [];
  }

  async function updateServiceComplaint(complaint) {
    const d = serviceComplaintEditDrafts[complaint.id];
    if (!d || serviceComplaintBusy) return;
    if (!String(d.customer_name || '').trim() || !String(d.mobile_number || '').trim() || !String(d.product_category || '').trim() || !String(d.complaint_details || '').trim()) {
      setNotice('Customer Name, Mobile, Product Category, Complaint Details తప్పనిసరి.');
      return;
    }
    setServiceComplaintBusy(true);
    setNotice('Complaint వివరాలు Save అవుతున్నాయి…');
    try {
      const fields = {
        customer_name: String(d.customer_name).trim(), mobile_number: phoneDigits(d.mobile_number), address: String(d.address || '').trim() || null,
        product_category: d.product_category, brand: String(d.brand || '').trim() || null, model: String(d.model || '').trim() || null,
        product_source: d.product_source, purchase_date: d.purchase_date || null, warranty_status: d.warranty_status,
        serial_number: String(d.serial_number || '').trim() || null, complaint_details: String(d.complaint_details).trim(),
        service_center_name: String(d.service_center_name || '').trim() || null, service_center_phone: phoneDigits(d.service_center_phone || '') || null,
        status: d.status, next_followup_at: d.next_followup_at ? new Date(d.next_followup_at).toISOString() : null
      };
      const { data, error } = await supabase.rpc('dk_update_service_complaint', { p_complaint_id: complaint.id, p_fields: fields });
      if (error) throw error;
      if (data && data.success === false) throw new Error(data.message || 'Database update was not confirmed.');
      const refreshedRows = await refreshServiceComplaintRows();
      const savedRow = (refreshedRows || []).find(row => row.id === complaint.id);
      if (!savedRow) throw new Error('Save అయింది కానీ తాజా Complaint వివరాలు మళ్లీ చదవలేకపోయాం. Refresh నొక్కండి.');
      setServiceComplaints(current => current.map(row => row.id === complaint.id ? savedRow : row));
      setServiceComplaintEditDrafts(v => { const n = { ...v }; delete n[complaint.id]; return n; });
      setNotice('✓ Complaint వివరాలు Databaseలో Save అయ్యాయి. తాజా వివరాలు కింద Complaint Reportలో Update అయ్యాయి.');
    } catch (e) {
      console.error('Service complaint edit failed:', e);
      const message = e?.message || e?.details || 'Unknown database error';
      setNotice('Complaint Save కాలేదు: ' + message + ' · dk_update_service_complaint SQL Function మరియు Service Edit Migration అమలైందో తనిఖీ చేయండి.');
    } finally { setServiceComplaintBusy(false); }
  }

  async function updateServiceFollowup(followup) {
    const d = serviceFollowupEditDrafts[followup.id];
    if (!d || serviceComplaintBusy) return;
    if (!String(d.notes || '').trim() && !String(d.call_result || '').trim()) { setNotice('Notes లేదా Call Result అవసరం.'); return; }
    setServiceComplaintBusy(true);
    setNotice('Follow-up వివరాలు Save అవుతున్నాయి…');
    try {
      const fields = {
        contact_method: d.contact_method, call_result: d.call_result, notes: String(d.notes || '').trim(),
        service_center_name: String(d.service_center_name || '').trim() || null, service_center_phone: phoneDigits(d.service_center_phone || '') || null,
        service_request_number: String(d.service_request_number || '').trim() || null,
        repair_cost: d.repair_cost === '' || d.repair_cost == null ? null : Number(d.repair_cost),
        next_followup_at: d.next_followup_at ? new Date(d.next_followup_at).toISOString() : null,
        customer_update: String(d.customer_update || '').trim() || null, status_after: d.status_after
      };
      const { data, error } = await supabase.rpc('dk_update_service_complaint_followup', { p_followup_id: followup.id, p_fields: fields });
      if (error) throw error;
      if (data && data.success === false) throw new Error(data.message || 'Database update was not confirmed.');
      await refreshServiceComplaintRows();
      setServiceFollowupEditDrafts(v => { const n = { ...v }; delete n[followup.id]; return n; });
      setNotice('✓ Follow-up Entry Save అయింది. తాజా History Pageలో Update అయింది.');
    } catch (e) {
      console.error('Service follow-up edit failed:', e);
      const message = e?.message || e?.details || 'Unknown database error';
      setNotice('Follow-up Save కాలేదు: ' + message + ' · dk_update_service_complaint_followup SQL Function అమలైందో తనిఖీ చేయండి.');
    } finally { setServiceComplaintBusy(false); }
  }

  function setServiceQuickFollowup(complaint, preset) {
    const presets = {
      no_answer: {call_result:'no_answer',status:complaint.status,notes:'Provider call చేశారు. సమాధానం రాలేదు. మళ్లీ సంప్రదించాలి.',customer_update:'మీ Service Request గురించి Provider‌ను సంప్రదించడానికి ప్రయత్నించాము. మళ్లీ Update ఇస్తాము.'},
      provider_checking: {call_result:'request_raised',status:'in_progress',notes:'Provider complaint వివరాలు పరిశీలిస్తున్నారు.',customer_update:'మీ Complaint వివరాలను Service Centre పరిశీలిస్తోంది.'},
      parts_pending: {call_result:'parts_pending',status:'waiting_parts',notes:'Required spare parts కోసం వేచి ఉన్నారు.',customer_update:'మీ ఉత్పత్తికి అవసరమైన Spare Parts కోసం వేచి ఉన్నాము.'},
      estimate_pending: {call_result:'other',status:'in_progress',notes:'Provider Repair Estimate ఇవ్వాల్సి ఉంది.',customer_update:'Repair Estimate కోసం Service Centre నుంచి నిర్ధారణ రావాల్సి ఉంది.'},
      repair_progress: {call_result:'technician_scheduled',status:'in_progress',notes:'Repair పని కొనసాగుతోంది.',customer_update:'మీ ఉత్పత్తి Repair పని కొనసాగుతోంది.'},
      ready: {call_result:'repaired',status:'completed',notes:'Provider Repair పూర్తయిందని తెలిపింది. Customer‌కు నిర్ధారించాలి.',customer_update:'Service Centre ప్రకారం Repair పూర్తయింది. దయచేసి Collection / Delivery కోసం మమ్మల్ని సంప్రదించండి.'}
    };
    const chosen = presets[preset];
    if (!chosen) return;
    setServiceComplaintFollowupDrafts(v=>({...v,[complaint.id]:{...(v[complaint.id]||{}),contact_method:'service_center',...chosen}}));
    setNotice('Quick Follow-up ఎంపిక అయింది. Providerతో మాట్లాడిన వివరాలు, Next Follow-up Date నమోదు చేసి Save చేయండి.');
  }
  function serviceComplaintWhatsAppText(complaint, draft = {}) {
    const employeeName = profile?.full_name || profile?.employee_name || 'Digi Kart Employee';
    const employeeCode = profile?.employee_code || '';
    const employeePhone = profile?.mobile_number || profile?.phone_number || profile?.phone || profile?.contact_number || '';
    const latest = (complaint.followups || [])[0];
    const status = String(draft.status || latest?.status_after || complaint.status || 'pending').replaceAll('_',' ').toUpperCase();
    const update = draft.customer_update || latest?.customer_update || latest?.notes || 'మీ Service Request పై మా టీమ్ Follow-up చేస్తోంది.';
    const next = draft.next_followup_at || latest?.next_followup_at || complaint.next_followup_at;
    return [
      `నమస్కారం ${complaint.customer_name || complaint.customer?.full_name || 'Customer'} గారు,`,
      'Digi Kart Digitals – Service / Repair Update',
      `Complaint ID: ${complaint.complaint_code || '—'}`,
      `Product: ${[complaint.product_category,complaint.brand,complaint.model].filter(Boolean).join(' ')}`,
      `Service Provider: ${draft.service_center_name || latest?.service_center_name || complaint.service_center_name || '—'}`,
      `Service Status: ${status}`,
      `Update: ${update}`,
      `Next Follow-up: ${next ? new Date(next).toLocaleString('en-IN') : 'తదుపరి సమాచారం వచ్చిన వెంటనే తెలియజేస్తాము.'}`,
      'మీకు ఏమైనా సందేహాలుంటే ఈ మెసేజ్‌కు Reply ఇవ్వండి.',
      'ధన్యవాదాలు, Digi Kart Digitals',
      `మీతో మాట్లాడిన Employee: ${employeeName}${employeeCode ? ` (${employeeCode})` : ''}`,
      `Employee Mobile: ${employeePhone || 'Digi Kart Digitals Store Contact'}`,
    ].join('\\n');
  }
  function openServiceComplaintWhatsApp(complaint, draft = {}) {
    const phone = phoneDigits(complaint.mobile_number || complaint.customer?.mobile_number || '').slice(-10);
    if (phone.length !== 10) { setNotice('Customer WhatsApp నంబర్ సరైన 10 అంకెలతో లేదు.'); return; }
    const url = `https://wa.me/91${phone}?text=${encodeURIComponent(serviceComplaintWhatsAppText(complaint,draft))}`;
    window.open(url,'_blank','noopener,noreferrer');
  }

  function installationServiceCase(task) {
    const value = Array.isArray(task?.service_case) ? task.service_case[0] : (task?.service_case || {});
    return value || {};
  }
  function installationServiceDraft(task) {
    const saved = installationServiceCase(task);
    return installationServiceDrafts[task.id] || {
      service_center_name: saved.service_center_name || '',
      service_center_phone: saved.service_center_phone || '',
      service_request_number: saved.service_request_number || '',
      service_description: saved.service_description || '',
      call_result: '',
      followup_notes: '',
      next_followup_at: saved.next_followup_at ? new Date(saved.next_followup_at).toISOString().slice(0,16) : '',
      customer_update: saved.customer_update || ''
    };
  }
  function updateInstallationServiceDraft(taskId, patch) {
    const task = installations.find(row => row.id === taskId);
    const saved = installationServiceCase(task);
    const base = installationServiceDrafts[taskId] || {
      service_center_name: saved.service_center_name || '',
      service_center_phone: saved.service_center_phone || '',
      service_request_number: saved.service_request_number || '',
      service_description: saved.service_description || '',
      call_result: '',
      followup_notes: '',
      next_followup_at: saved.next_followup_at ? new Date(saved.next_followup_at).toISOString().slice(0,16) : '',
      customer_update: saved.customer_update || ''
    };
    setInstallationServiceDrafts(current => ({
      ...current,
      [taskId]: { ...base, ...(current[taskId] || {}), ...patch }
    }));
  }
  function installationCustomerAndDetails(task) {
    const item = Array.isArray(task?.item) ? (task.item[0] || {}) : (task?.item || {});
    const sale = Array.isArray(item.sale) ? (item.sale[0] || {}) : (item.sale || {});
    const saleCustomer = Array.isArray(sale.customer) ? (sale.customer[0] || {}) : (sale.customer || {});
    const directCustomer = Array.isArray(task?.customer) ? (task.customer[0] || {}) : (task.customer || {});
    const customer = directCustomer.id ? directCustomer : saleCustomer;
    const detail = Array.isArray(item.detail) ? (item.detail[0] || {}) : (item.detail || {});
    return { item, sale, customer, detail };
  }
  function installationCustomerWhatsAppText(task) {
    const { item, sale, customer, detail } = installationCustomerAndDetails(task);
    const saved = installationServiceCase(task);
    const draft = installationServiceDraft(task);
    const center = draft.service_center_name || saved.service_center_name || 'Service Center';
    const requestNo = draft.service_request_number || saved.service_request_number || 'Not yet provided';
    const next = draft.next_followup_at || saved.next_followup_at;
    const nextText = next ? new Date(next).toLocaleString('en-IN') : 'Will update you';
    return [
      `Hello ${customer.full_name || 'Customer'},`,
      'Digi Kart Digitals installation request update:',
      `Product: ${[item.product_name || item.product_category, item.brand, item.model].filter(Boolean).join(' ') || '—'}`,
      `Order / Sale: ${detail.order_reference || sale.sale_code || '—'}`,
      `Service Center: ${center}`,
      `Service Request Number: ${requestNo}`,
      `Update: ${draft.customer_update || saved.customer_update || draft.followup_notes || 'Your installation request is being followed up.'}`,
      `Next Follow-up: ${nextText}`,
      'We will keep you updated.'
    ].join('\n');
  }
  async function saveInstallationServiceUpdate(task) {
    const draft = installationServiceDraft(task);
    if (!String(draft.service_center_name || '').trim()) {
      setNotice('Service Center పేరు నమోదు చేయండి.');
      return;
    }
    if (!String(draft.service_center_phone || '').replace(/\D/g,'').trim()) {
      setNotice('Service Center Phone Number నమోదు చేయండి.');
      return;
    }
    if (!String(draft.followup_notes || '').trim() && !String(draft.service_request_number || '').trim() && !String(draft.customer_update || '').trim()) {
      setNotice('Service Centerతో మాట్లాడిన వివరాలు లేదా Request Number లేదా Customer Update నమోదు చేయండి.');
      return;
    }
    setInstallationServiceBusyId(task.id);
    setNotice('');
    try {
      const { data, error } = await supabase.rpc('dk_save_installation_service_update', {
        p_task_id: task.id,
        p_service_center_name: String(draft.service_center_name || '').trim(),
        p_service_center_phone: phoneDigits(draft.service_center_phone),
        p_service_request_number: String(draft.service_request_number || '').trim() || null,
        p_service_description: String(draft.service_description || '').trim() || null,
        p_call_result: String(draft.call_result || '').trim() || null,
        p_followup_notes: String(draft.followup_notes || '').trim() || null,
        p_next_followup_at: draft.next_followup_at ? new Date(draft.next_followup_at).toISOString() : null,
        p_customer_update: String(draft.customer_update || '').trim() || null
      });
      if (error) throw error;
      setInstallationServiceDrafts(current => {
        const next = { ...current };
        delete next[task.id];
        return next;
      });
      await loadData();
      setNotice(data?.message || 'Installation Service వివరాలు సేవ్ అయ్యాయి. Follow-up Historyలో నమోదు అయింది.');
    } catch (err) {
      setNotice('Installation Service వివరాలు Save కాలేదు: ' + (err?.message || 'Unknown Supabase error') + ' · Installation Service Follow-up SQL Migration అమలైందో చూడండి.');
    } finally {
      setInstallationServiceBusyId('');
    }
  }

  async function claimInstallation(taskId) {
    setBusy(true);
    setNotice('');
    try {
      const { data, error } = await supabase.rpc('dk_claim_installation_task', {
        p_task_id: taskId,
        p_notes: null
      });
      if (error) throw error;
      // Reload first: loadData clears the previous notice, so set the success
      // message only after refresh has completed.
      await loadData();
      setNotice(data?.message || 'Installation Task మీకు కేటాయించబడింది.');
    } catch (err) {
      setNotice('Installation Task claim కాలేదు: ' + (err?.message || 'Unknown Supabase error'));
    } finally {
      setBusy(false);
    }
  }

  async function claimExchange(exchangeId) {
    setBusy(true); setNotice('');
    const { error } = await supabase.rpc('dk_claim_exchange_task', { p_exchange_id: exchangeId, p_notes: null });
    if (error) setNotice('Exchange Task Claim కాలేదు: ' + error.message);
    else setNotice('Exchange Follow-up మీకు కేటాయించబడింది.');
    await loadData(); setBusy(false);
  }

  async function addExchangeFollowup(exchangeId) {
    const draft = exchangeFollowupDrafts[exchangeId] || {};
    if (!String(draft.notes || '').trim()) { setNotice('Follow-up Remarks నమోదు చేయండి.'); return; }
    setBusy(true); setNotice('');
    const { error } = await supabase.rpc('dk_add_exchange_followup', { p_exchange_id: exchangeId, p_notes: draft.notes.trim(), p_next_followup_at: draft.next_at ? new Date(draft.next_at).toISOString() : null });
    if (error) setNotice('Exchange Follow-up Save కాలేదు: ' + error.message);
    else { setNotice('Exchange Follow-up నమోదు అయింది.'); setExchangeFollowupDrafts(v => ({...v, [exchangeId]: {notes:'',next_at:''}})); }
    await loadData(); setBusy(false);
  }

  async function markExchangeReceived(exchangeId) {
    if (!window.confirm('పాత Product అందిందని నిర్ధారిస్తున్నారా?')) return;
    setBusy(true); setNotice('');
    const { error } = await supabase.rpc('dk_mark_exchange_received', { p_exchange_id: exchangeId, p_remarks: null });
    if (error) setNotice('Received Status మార్చలేకపోయాం: ' + error.message);
    else setNotice('పాత Product Receivedగా నమోదు అయింది.');
    await loadData(); setBusy(false);
  }


  function wifiDraftFor(requestId) {
    return wifiFollowupDrafts[requestId] || {
      provider: '', provider_name: '', provider_phone: '', quoted_price: '', location_url: '',
      comments: '', installation_status: 'pending', next_followup_at: ''
    };
  }

  async function lookupDirectWifiCustomer() {
    const mobile = phoneDigits(wifiDirectForm.mobile).slice(-10);
    if (mobile.length !== 10) { setNotice('Customer Mobile Number 10 అంకెలు నమోదు చేయండి.'); return; }
    setWifiDirectBusy(true); setNotice(''); setWifiDirectLookup(null);
    try {
      const { data: customersFound, error: customerError } = await supabase
        .from('customers').select('id,full_name,mobile_number,address').eq('mobile_number', mobile).limit(2);
      if (customerError) throw customerError;
      if ((customersFound || []).length > 1) throw new Error('ఈ నంబర్‌తో ఒకటి కంటే ఎక్కువ Customer Records ఉన్నాయి. Admin పరిశీలన అవసరం.');
      const customer = customersFound?.[0] || null;
      if (customer) {
        const { data: existing, error: wifiError } = await supabase.from('wifi_requests')
          .select('id,status,sale_id,sale_item_id,created_at,provider,provider_name')
          .eq('customer_id', customer.id).in('status',['pending','installed']).order('created_at',{ascending:false}).limit(5);
        if (wifiError) throw wifiError;
        setWifiDirectLookup({customer, existing:existing||[]});
        setWifiDirectForm(v=>({...v,name:customer.full_name||v.name,mobile,address:customer.address||v.address}));
        if ((existing||[]).length) setNotice('ఈ Customer Mobile Number‌కు ఇప్పటికే WiFi Booking ఉంది. Duplicate Booking చేయకుండా Existing Record చూడండి. రెండో Connection కోసం Admin Approval Request పంపాలి.');
        else setNotice('Existing Customer గుర్తించారు. WiFi Direct Booking నమోదు చేయవచ్చు.');
      } else {
        setWifiDirectLookup({customer:null,existing:[]});
        setWifiDirectForm(v=>({...v,mobile}));
        setNotice('ఈ నంబర్‌తో Customer Record లేదు. పేరు, చిరునామా పూర్తి చేసి Direct WiFi Booking నమోదు చేయవచ్చు.');
      }
    } catch(err) { setNotice('Customer / Duplicate Check కాలేదు: '+(err.message||'Unknown error')); }
    finally { setWifiDirectBusy(false); }
  }

  async function createDirectWifiBooking(e) {
    e.preventDefault();
    const mobile=phoneDigits(wifiDirectForm.mobile).slice(-10);
    if(mobile.length!==10) { setNotice('Customer Mobile Number 10 అంకెలు ఉండాలి.'); return; }
    if(!wifiDirectLookup || phoneDigits(wifiDirectLookup.customer?.mobile_number || wifiDirectLookup.customer?.mobile || mobile).slice(-10)!==mobile) {
      setNotice('ముందుగా Check Customer / Duplicate నొక్కండి.'); return;
    }
    if((wifiDirectLookup.existing||[]).length) {
      setNotice('ఈ Customer‌కు WiFi Booking ఇప్పటికే ఉంది. రెండో Connection కోసం Admin Approval Request ఉపయోగించండి.'); return;
    }
    if(!wifiDirectForm.name.trim() || !wifiDirectForm.provider || phoneDigits(wifiDirectForm.provider_phone).length!==10) {
      setNotice('Customer పేరు, WiFi Provider, Provider Phone Number తప్పనిసరి.'); return;
    }
    setBusy(true); setNotice('');
    try {
      let customer=wifiDirectLookup.customer;
      if(!customer) {
        const {data:createdCustomer,error:customerInsertError}=await supabase.from('customers')
          .insert({full_name:wifiDirectForm.name.trim(),mobile_number:mobile,address:wifiDirectForm.address.trim()||null})
          .select('id,full_name,mobile_number,address').single();
        if(customerInsertError) throw customerInsertError;
        customer=createdCustomer;
      }
      const {data:duplicate,error:duplicateError}=await supabase.from('wifi_requests')
        .select('id,status').eq('customer_id',customer.id).in('status',['pending','installed']).limit(1);
      if(duplicateError) throw duplicateError;
      if(duplicate?.length) throw new Error('ఈ Customer‌కు ఇప్పటికే WiFi Booking ఉంది. Duplicate నిరోధించబడింది.');
      const price=wifiDirectForm.quoted_price===''?null:Number(wifiDirectForm.quoted_price);
      if(price!==null&&(!Number.isFinite(price)||price<0)) throw new Error('Quoted Price సరైనదిగా నమోదు చేయండి.');
      const {error:insertError}=await supabase.from('wifi_requests').insert({
        sale_id:null,sale_item_id:null,customer_id:customer.id,lead_id:null,
        provider:wifiDirectForm.provider,provider_name:wifiDirectForm.provider_name.trim()||null,
        provider_phone:phoneDigits(wifiDirectForm.provider_phone),quoted_price:price,
        location_url:wifiDirectForm.location_url.trim()||null,remarks:wifiDirectForm.remarks.trim()||'Direct WiFi Service Entry',
        status:'pending',created_by:employeeId
      });
      if(insertError) throw insertError;
      setWifiDirectForm({name:'',mobile:'',address:'',provider:'',provider_name:'',provider_phone:'',quoted_price:'',location_url:'',remarks:''});
      setWifiDirectLookup(null);
      setNotice('Direct WiFi Booking విజయవంతంగా నమోదు అయింది. ఇప్పుడు అందరి Pending WiFi Bookingsలో కనిపిస్తుంది.');
      await loadData();
    } catch(err) {
      setNotice('Direct WiFi Booking Save కాలేదు: '+(err.message||'Unknown error')+' · అవసరమైన WiFi Direct Entry SQL Migration అమలైందో చూడండి.');
    } finally { setBusy(false); }
  }

  async function requestWifiClose(request) {
    const reason=window.prompt('WiFi Booking Close చేయడానికి కారణం నమోదు చేయండి:');
    if(reason===null) return;
    if(!reason.trim()) { setNotice('Close Request కారణం తప్పనిసరి.'); return; }
    setBusy(true); setNotice('');
    try {
      const {error}=await supabase.rpc('dk_request_wifi_close',{p_wifi_request_id:request.id,p_reason:reason.trim()});
      if(error) throw error;
      setNotice('WiFi Close Request Admin Approval‌కు పంపబడింది. Approval వచ్చే వరకు Booking Pendingగానే ఉంటుంది.');
      await loadData();
    } catch(err) { setNotice('Close Request పంపలేకపోయాం: '+(err.message||'Unknown error')+' · WiFi Approval SQL Migration అవసరం.'); }
    finally { setBusy(false); }
  }

  async function requestSecondWifiConnection(request) {
    const reason=window.prompt('రెండో WiFi Connection ఎందుకు కావాలి? కొత్త Address / Connection వివరాలు కూడా నమోదు చేయండి:');
    if(reason===null) return;
    if(!reason.trim()) { setNotice('Second Connection కారణం తప్పనిసరి.'); return; }
    setBusy(true); setNotice('');
    try {
      const {error}=await supabase.rpc('dk_request_wifi_second_connection',{p_existing_wifi_request_id:request.id,p_reason:reason.trim()});
      if(error) throw error;
      setNotice('Second Connection Request Admin Approval‌కు పంపబడింది. Approval వచ్చే వరకు కొత్త Booking సృష్టించబడదు.');
      await loadData();
    } catch(err) { setNotice('Second Connection Request పంపలేకపోయాం: '+(err.message||'Unknown error')+' · WiFi Approval SQL Migration అవసరం.'); }
    finally { setBusy(false); }
  }

  async function claimWifiRequest(request) {
    setBusy(true); setNotice('');
    try {
      const { data, error } = await supabase.from('wifi_requests')
        .update({assigned_to:employeeId, claimed_at:new Date().toISOString(), updated_at:new Date().toISOString()})
        .eq('id',request.id).is('assigned_to',null).select('id').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('ఈ WiFi Booking ఇప్పటికే మరొక ఉద్యోగి Claim చేశారు. Refresh చేసి చూడండి.');
      setNotice('WiFi Booking మీరు Claim చేశారు. ఇప్పుడు Follow-up చేయవచ్చు.');
      await loadData();
    } catch(err) { setNotice('WiFi Claim కాలేదు: '+(err.message||'Unknown error')); }
    finally { setBusy(false); }
  }

  async function saveWifiFollowup(request) {
    const draft = wifiDraftFor(request.id);
    if (!String(draft.comments || '').trim() && !String(draft.provider_name || '').trim() && !String(draft.quoted_price || '').trim() && !String(draft.location_url || '').trim()) {
      setNotice('WiFi Follow-up కోసం కనీసం ఒక వివరమైనా నమోదు చేయండి.');
      return;
    }
    setBusy(true); setNotice('');
    try {
      const payload = {
        wifi_request_id: request.id,
        provider: draft.provider || request.provider || 'local',
        provider_name: String(draft.provider_name || request.provider_name || '').trim() || null,
        provider_phone: String(draft.provider_phone || request.provider_phone || '').replace(/\D/g,'') || null,
        quoted_price: draft.quoted_price === '' ? null : Number(draft.quoted_price),
        location_url: String(draft.location_url || request.location_url || '').trim() || null,
        comments: String(draft.comments || '').trim() || null,
        installation_status: draft.installation_status || 'pending',
        next_followup_at: draft.next_followup_at ? new Date(draft.next_followup_at).toISOString() : null,
        created_by: employeeId
      };
      if (payload.quoted_price !== null && (!Number.isFinite(payload.quoted_price) || payload.quoted_price < 0)) {
        throw new Error('WiFi Price సరైన మొత్తంగా నమోదు చేయండి.');
      }
      const { error: followupError } = await supabase.from('wifi_followups').insert(payload);
      if (followupError) throw followupError;

      const updatePayload = {
        provider: payload.provider,
        provider_name: payload.provider_name,
        provider_phone: payload.provider_phone,
        quoted_price: payload.quoted_price,
        location_url: payload.location_url,
        status: payload.installation_status,
        updated_at: new Date().toISOString()
      };
      const { error: updateError } = await supabase.from('wifi_requests')
        .update(updatePayload).eq('id', request.id);
      if (updateError) throw updateError;

      setWifiFollowupDrafts(current => ({...current, [request.id]: {
        provider: '', provider_name: '', provider_phone: '', quoted_price: '', location_url: '',
        comments: '', installation_status: payload.installation_status, next_followup_at: ''
      }}));
      setNotice('WiFi Follow-up History విజయవంతంగా Save అయింది.');
      await loadData();
    } catch (err) {
      setNotice('WiFi Follow-up Save కాలేదు: ' + (err.message || 'Unknown error') + ' · WiFi SQL Migration అమలైందో తనిఖీ చేయండి.');
    } finally { setBusy(false); }
  }

  async function updateWifiRequestStatus(request, status) {
    setBusy(true); setNotice('');
    const { error } = await supabase.from('wifi_requests')
      .update({status, updated_at:new Date().toISOString()}).eq('id', request.id);
    if (error) setNotice('WiFi Status మార్చలేకపోయాం: ' + error.message);
    else setNotice(status === 'installed' ? 'WiFi Installation పూర్తయినట్లు నమోదు అయింది.' : 'WiFi Query Close అయింది.');
    await loadData();
    setBusy(false);
  }

  async function createSale(e) {
    e.preventDefault();
    if (saleSubmitLockRef.current) return;
    saleSubmitLockRef.current = true;
    setBusy(true); setNotice('');
    try {
      const chosenLead = saleEntryLeads.find(x => x.id === saleLeadId);
      if (!chosenLead) throw new Error('దయచేసి సరైన Lead ఎంచుకోండి.');
      if (saleCompletedLeadIds.includes(chosenLead.id)) throw new Error('ఈ Lead‌కు ఇప్పటికే Sale నమోదు అయింది. Duplicate Sale చేయలేరు.');
      if (!saleItems.length) throw new Error('కనీసం ఒక Product జోడించండి.');
      const items = saleItems.map((item, index) => {
        if (!item.category.trim() || !item.product.trim() || !item.product_master_id) throw new Error(`Product ${index + 1}: Admin Product Master నుంచి Category మరియు Product Name ఎంచుకోండి.`);
        if (Number(item.quantity) < 1 || !Number.isFinite(Number(item.unit_price)) || Number(item.unit_price) < 0) throw new Error(`Product ${index + 1}: Quantity / Price సరిచూడండి.`);
        if (!Number.isFinite(Number(item.down_payment || 0)) || Number(item.down_payment || 0) < 0) throw new Error(`Product ${index + 1}: Down Payment సరిగా నమోదు చేయండి.`);
        if (item.installation && (!item.installation_address.trim() || !item.contact.trim())) throw new Error(`Product ${index + 1}: Installation కోసం Address మరియు Contact తప్పనిసరి.`);
        if (item.installation && (!item.service_center_name.trim() || !item.service_center_phone.trim())) throw new Error(`Product ${index + 1}: Installation కోసం Service Center మరియు Phone Number ఎంచుకోండి.`);
        if (item.exchange && (!item.old_product_name.trim() || !item.old_brand_model.trim() || !item.old_condition.trim() || !item.old_description.trim())) throw new Error(`Product ${index + 1}: Exchange పాత Product వివరాలన్నీ తప్పనిసరి.`);
        if (item.wifi_required && !['jio','airtel','local'].includes(item.wifi_provider)) throw new Error(`Product ${index + 1}: WiFi Provider ఎంచుకోండి.`);
        if (item.wifi_required && !/^\d{10}$/.test(String(item.wifi_provider_phone || '').replace(/\D/g,''))) throw new Error(`Product ${index + 1}: Provider 10-digit Phone Number తప్పనిసరి.`);
        if (item.wifi_required && item.wifi_price !== '' && (!Number.isFinite(Number(item.wifi_price)) || Number(item.wifi_price) < 0)) throw new Error(`Product ${index + 1}: WiFi Price సరిచూడండి.`);
        return {
          product_master_id: item.product_master_id,
          product_category: item.category.trim(), product_name: item.product.trim(),
          brand: item.brand.trim() || null, model: item.model.trim() || null,
          quantity: Number(item.quantity), unit_price: Number(item.unit_price), down_payment: Number(item.down_payment || 0),
          installation_required: !!item.installation, serial_number: item.serial.trim() || null,
          order_reference: item.order_ref.trim() || null, customer_contact_number: item.contact.trim() || null,
          installation_address: item.installation_address.trim() || null, remarks: item.remarks.trim() || null,
          exchange_required: !!item.exchange, old_product_name: item.exchange ? item.old_product_name.trim() : null,
          old_brand_model: item.exchange ? item.old_brand_model.trim() : null,
          old_product_condition: item.exchange ? item.old_condition.trim() : null,
          old_product_description: item.exchange ? item.old_description.trim() : null,
          old_product_received: item.exchange ? !!item.old_received : false,
          exchange_followup_due_at: item.exchange && !item.old_received && item.exchange_due_at ? new Date(item.exchange_due_at).toISOString() : null
        };
      });
      // A lead can be closed through one multi-product sale only.
      // Check existing sales before calling the RPC to avoid duplicate sale headers.
      const { data: priorSales, error: priorSalesError } = await supabase
        .from('sales').select('id,sale_code').eq('lead_id', chosenLead.id).limit(1);
      if (priorSalesError) throw new Error('ఈ Lead‌కు ఇప్పటికే Sale ఉందో నిర్ధారించలేకపోయాం. Duplicate కాకుండా Sale ఆపబడింది: ' + priorSalesError.message);
      if (Array.isArray(priorSales) && priorSales.length) {
        throw new Error(`ఈ Lead‌కు ఇప్పటికే Sale నమోదు అయింది (${priorSales[0].sale_code || priorSales[0].id}). కొత్త Sale చేయకుండా Admin‌ను సంప్రదించండి.`);
      }
      const { data, error } = await supabase.rpc('dk_create_sale_multi', {
        p_lead_id: chosenLead.id,
        p_remarks: null,
        p_items: items
      });
      if (error) throw error;
      const resultItems = Array.isArray(data?.items) ? data.items : [];
      let installationServiceWarning = '';
      const selectedServiceItems = resultItems.map((resultItem, index) => ({
        resultItem, draft: saleItems[index]
      })).filter(({resultItem, draft}) => draft?.installation && draft?.service_center_name && resultItem?.sale_item_id);
      if (selectedServiceItems.length) {
        try {
          const saleItemIds = selectedServiceItems.map(x => x.resultItem.sale_item_id);
          const { data: taskRows, error: taskLookupError } = await supabase
            .from('installation_tasks').select('id,sale_item_id').in('sale_item_id', saleItemIds);
          if (taskLookupError) throw taskLookupError;
          const taskBySaleItem = Object.fromEntries((taskRows || []).map(task => [task.sale_item_id, task]));
          const serviceCasePayload = selectedServiceItems.map(({resultItem, draft}) => {
            const task = taskBySaleItem[resultItem.sale_item_id];
            if (!task) return null;
            return {
              task_id: task.id,
              service_center_name: draft.service_center_name.trim(),
              service_center_phone: String(draft.service_center_phone || '').trim(),
              updated_by: employeeId,
              updated_at: new Date().toISOString()
            };
          }).filter(Boolean);
          if (serviceCasePayload.length !== selectedServiceItems.length) {
            throw new Error('కొన్ని Installation Tasks ఇంకా Create కాలేదు. Admin‌తో తనిఖీ చేయండి.');
          }
          const { error: serviceCaseError } = await supabase
            .from('installation_service_cases')
            .upsert(serviceCasePayload, { onConflict: 'task_id' });
          if (serviceCaseError) throw serviceCaseError;
        } catch (serviceError) {
          installationServiceWarning = ` Installation Task Service Center వివరాలు Save కాలేదు: ${serviceError.message}. Sale మాత్రం Save అయింది. Installation Deskలో వివరాలు నమోదు చేయండి.`;
        }
      }
      let wifiSaveWarning = '';
      const wifiPayload = resultItems.map((resultItem, index) => {
        const draft = saleItems[index];
        if (!draft?.wifi_required) return null;
        if (!resultItem?.sale_item_id || !data?.sale_id) throw new Error('Sale సేవ్ అయింది, కానీ WiFi కోసం Sale Item ID రాలేదు. Admin‌తో తనిఖీ చేయండి.');
        return {
          sale_id: data.sale_id,
          sale_item_id: resultItem.sale_item_id,
          customer_id: chosenLead.customer_id,
          lead_id: chosenLead.id,
          provider: draft.wifi_provider,
          provider_name: draft.wifi_provider_name.trim() || null,
          provider_phone: String(draft.wifi_provider_phone || '').replace(/\D/g,''),
          quoted_price: draft.wifi_price === '' ? null : Number(draft.wifi_price),
          location_url: draft.wifi_location_url.trim() || null,
          remarks: draft.wifi_remarks.trim() || null,
          status: 'pending',
          created_by: employeeId
        };
      }).filter(Boolean);
      if (wifiPayload.length) {
        const { error: wifiInsertError } = await supabase.from('wifi_requests').insert(wifiPayload);
        if (wifiInsertError) {
          wifiSaveWarning = ` WiFi Request మాత్రం Save కాలేదు: ${wifiInsertError.message}. WiFi SQL Migration / Permissions తనిఖీ చేయండి.`;
        }
      }
      const installCount = resultItems.filter(x => x.installation_task_created).length;
      const exchangeCount = resultItems.filter(x => x.exchange_status === 'pending').length;
      const receivedCount = resultItems.filter(x => x.exchange_status === 'received').length;
      let incentiveSummary = { total: 0, rows: [], status: 'pending', message: 'Incentive ఇంకా Calculate కాలేదు. Admin approval / calculation కోసం My Incentives‌లో చూడండి.' };
      const saleItemIds = resultItems.map(x => x.sale_item_id).filter(Boolean);
      if (saleItemIds.length) {
        const { data: incentiveRows, error: incentiveReadError } = await supabase
          .from('incentive_records')
          .select('sale_item_id,total_incentive,calculation_status,payment_status')
          .in('sale_item_id', saleItemIds);
        if (!incentiveReadError && Array.isArray(incentiveRows) && incentiveRows.length) {
          const bySaleItem = Object.fromEntries(incentiveRows.map(row => [row.sale_item_id, row]));
          const rows = resultItems.map((resultItem, index) => {
            const record = bySaleItem[resultItem.sale_item_id];
            return {
              product: saleItems[index]?.product || resultItem.product_name || `Product ${index + 1}`,
              amount: Number(record?.total_incentive || 0),
              calculationStatus: record?.calculation_status || 'not_calculated',
              paymentStatus: record?.payment_status || 'not_paid'
            };
          });
          const total = rows.reduce((sum, row) => sum + row.amount, 0);
          const pending = rows.some(row => row.calculationStatus === 'pending_approval');
          incentiveSummary = {
            total, rows,
            status: rows.every(row => row.calculationStatus !== 'not_calculated') ? (pending ? 'pending_approval' : 'calculated') : 'pending',
            message: rows.every(row => row.calculationStatus !== 'not_calculated')
              ? (pending ? 'ఈ Incentive Admin Approval కోసం Pending‌లో ఉంది.' : 'Incentive వివరాలు నమోదు అయ్యాయి.')
              : 'కొన్ని Products‌కు Incentive ఇంకా Calculate కాలేదు. Admin‌ను సంప్రదించండి.'
          };
        } else if (incentiveReadError) {
          incentiveSummary.message = 'Incentive వివరాలు చదవలేకపోయాం: ' + incentiveReadError.message;
        }
      }
      setSaleSuccess({saleCode:data?.sale_code || 'Saved',customerName:customerFor(chosenLead)?.full_name || 'Customer',mobile:customerFor(chosenLead)?.mobile_number || '—',products:resultItems.length,productNames:saleItems.map(x=>x.product).filter(Boolean),incentiveSummary,installationCount:installCount,exchangeCount,receivedCount,wifiCount:wifiPayload.length-(wifiSaveWarning?wifiPayload.length:0),warning:[installationServiceWarning,wifiSaveWarning].filter(Boolean).join(' ')});
      setSaleLeadId(''); setSaleCustomerSearch(''); setSaleItems([emptySaleItem()]);
      await loadData();
    } catch(err) {
      setNotice('Sale సేవ్ కాలేదు: ' + (err.message || 'Unknown error'));
    } finally { saleSubmitLockRef.current = false; setBusy(false); }
  }

  const field = {width:'100%',padding:11,border:'1px solid #ccd4e0',borderRadius:8,boxSizing:'border-box',fontSize:14};
  const btn = {padding:'11px 16px',border:0,borderRadius:8,background:'#e87518',color:'#fff',fontWeight:700,cursor:'pointer'};
  const panel = {background:'#fff',border:'1px solid #e5eaf2',borderRadius:13,padding:18,marginBottom:14};
  const label = (s) => <label style={{display:'block',fontSize:13,fontWeight:700,marginBottom:6,color:'#344054'}}>{s}</label>;
  // Dashboard trend uses only records already loaded under existing RLS.
  const nowForDashboard = new Date();
  const monthStartForDashboard = new Date(nowForDashboard.getFullYear(), nowForDashboard.getMonth(), 1);
  const previousMonthStartForDashboard = new Date(nowForDashboard.getFullYear(), nowForDashboard.getMonth()-1, 1);
  const dashboardActivityRecords = [
    ...leads.map(x=>x.created_at),
    ...followups.map(x=>x.created_at||x.scheduled_at),
    ...installations.map(x=>x.created_at),
    ...exchanges.map(x=>x.created_at)
  ].filter(Boolean).map(value=>new Date(value)).filter(date=>!Number.isNaN(date.getTime()));
  const dashboardThisMonthCount = dashboardActivityRecords.filter(date=>date>=monthStartForDashboard && date<=nowForDashboard).length;
  const dashboardLastMonthCount = dashboardActivityRecords.filter(date=>date>=previousMonthStartForDashboard && date<monthStartForDashboard).length;
  const dashboardWeeklyCounts = Array.from({length:5},(_,index)=>{
    const start = new Date(monthStartForDashboard); start.setDate(1 + index*7);
    const end = new Date(monthStartForDashboard); end.setDate(1 + (index+1)*7);
    return dashboardActivityRecords.filter(date=>date>=start && date<end && date<=nowForDashboard).length;
  });
  const dashboardMaxWeekly = Math.max(1,...dashboardWeeklyCounts);
  const dashboardPoints = dashboardWeeklyCounts.map((value,index)=>`${28+index*76},${94-(value/dashboardMaxWeekly)*70}`).join(' ');
  return <>
    {font_tags}
    <style>{`
      .dk-shell{min-height:100vh;background:#eef3ff;color:#122044;display:flex;font-family:'Noto Sans Telugu','Nirmala UI',Gautami,sans-serif}
      .dk-side{width:252px;flex:0 0 252px;background:linear-gradient(180deg,#08285f,#061d49);color:#fff;padding:20px 14px;box-sizing:border-box;min-height:100vh;position:sticky;top:0;height:100vh;overflow:auto}
      .dk-brand{font-size:19px;font-weight:800;padding:4px 10px 20px;border-bottom:1px solid #ffffff24}
      .dk-person{padding:20px 10px;display:flex;align-items:center;gap:12px;border-bottom:1px solid #ffffff24;margin-bottom:14px}
      .dk-avatar{width:54px;height:54px;border-radius:50%;background:linear-gradient(135deg,#36a3ff,#7c4dff);display:grid;place-items:center;font-weight:800;font-size:20px;border:3px solid #49d69a;flex:none}
      .dk-nav{width:100%;display:flex;align-items:center;gap:12px;text-align:left;padding:12px 13px;border:0;border-radius:10px;margin:4px 0;background:transparent;color:#e8efff;font:600 14px inherit;cursor:pointer}
      .dk-nav.active{background:linear-gradient(90deg,#0878ff,#2866df);color:#fff;box-shadow:0 6px 16px #001a503d}
      .dk-main{min-width:0;flex:1}
      .dk-top{height:68px;background:#fff;border-bottom:1px solid #e2e9f7;display:flex;align-items:center;justify-content:space-between;padding:0 26px;gap:12px}
      .dk-content{max-width:1500px;margin:auto;padding:24px}
      .dk-welcome{background:linear-gradient(110deg,#08265f,#1755bc 70%,#7040ce);color:white;border-radius:18px;padding:24px 28px;margin:18px 0;box-shadow:0 10px 26px #133a7620}
      .dk-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:12px;margin:16px 0}
      .dk-kpi{background:linear-gradient(145deg,#fff 0%,#f4fffc 100%);border:1px solid #d8eee8;border-radius:17px;padding:16px;box-shadow:0 7px 20px #0b766b12;position:relative;overflow:hidden}
      .dk-kpi:after{content:'';position:absolute;width:92px;height:92px;border-radius:50%;right:-38px;top:-42px;background:radial-gradient(circle,#c9f5e8 0%,#e9fbf6 58%,transparent 70%);pointer-events:none}
      .dk-trend-panel{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(210px,1fr);gap:14px;margin-top:14px}
      .dk-trend-chart{width:100%;height:150px;display:block;overflow:visible}
      .dk-trend-gridline{stroke:#e6edf4;stroke-width:1;stroke-dasharray:4 5}
      .dk-trend-line{fill:none;stroke:#10a981;stroke-width:3.5;stroke-linecap:round;stroke-linejoin:round}
      .dk-trend-dot{fill:#fff;stroke:#10a981;stroke-width:3}
      .dk-month-compare{height:10px;background:#e8eef3;border-radius:99px;overflow:hidden;margin-top:7px}
      .dk-month-compare>div{height:100%;border-radius:99px;background:linear-gradient(90deg,#21c7a0,#087f69)}
      @media(max-width:720px){.dk-trend-panel{grid-template-columns:1fr}.dk-trend-chart{height:130px}}
      .dk-panel{background:#fff!important;border:1px solid #e1e9f7!important;border-radius:16px!important;padding:20px!important;box-shadow:0 6px 20px #18365e0c!important}
      .dk-shell input,.dk-shell select,.dk-shell textarea{border-color:#d6dfef!important;border-radius:9px!important}
      .dk-shell button{transition:filter .15s,transform .15s}.dk-shell button:hover{filter:brightness(1.04)}
      .dk-mobile-nav{display:none;background:#fff;border-bottom:1px solid #dce5f5;padding:8px 10px;gap:6px;overflow-x:auto;white-space:nowrap;scrollbar-width:thin;position:sticky;top:0;z-index:20}
      .dk-mobile-nav button{flex:0 0 auto;display:flex;align-items:center;gap:7px;border:0;border-radius:12px;padding:10px 12px;background:#edf3ff;color:#17366f;font:600 13px 'Noto Sans Telugu','Nirmala UI',sans-serif}
      .dk-mobile-nav button.active{background:linear-gradient(100deg,#0878ff,#2866df);color:#fff;box-shadow:0 4px 12px #1454a633}
      .dk-mobile-nav::-webkit-scrollbar{height:3px}.dk-mobile-nav::-webkit-scrollbar-thumb{background:#b8c9e8;border-radius:5px}
      @media(max-width:850px){.dk-side{display:none}.dk-mobile-nav{display:flex}.dk-content-tabs{display:none!important}.dk-content{padding:14px}.dk-top{padding:0 14px}}
      .dk-progress-strip{position:sticky;top:0;z-index:19;background:rgba(255,255,255,.96);backdrop-filter:blur(10px);border-bottom:1px solid #e3eaf5;padding:7px 24px}
      .dk-progress-strip-inner{max-width:1500px;margin:0 auto;display:flex;align-items:center;gap:12px}
      .dk-progress-strip-label{display:flex;align-items:center;gap:7px;white-space:nowrap;font-size:11px;color:#52627d}
      .dk-progress-strip-label b{color:#17366f}.dk-progress-pulse{width:8px;height:8px;border-radius:50%;background:#16a36a;box-shadow:0 0 0 4px #16a36a1a}
      .dk-progress-strip-track{height:7px;flex:1;min-width:50px;background:#e8eef8;border-radius:99px;overflow:hidden}
      .dk-progress-strip-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,#1684d8,#16a36a);transition:width .3s ease}
      .dk-progress-strip-left{font-size:11px;color:#78869c;white-space:nowrap}
      .dk-progress-heading{display:flex;justify-content:space-between;align-items:center;gap:16px}
      .dk-progress-ring{width:82px;height:82px;flex:none;border-radius:50%;display:grid;place-items:center;background:conic-gradient(#16a36a var(--progress-value),#e5edf7 0);position:relative}
      .dk-progress-ring:before{content:'';position:absolute;inset:7px;background:#fff;border-radius:50%}
      .dk-progress-ring-center{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center;line-height:1.15}
      .dk-progress-ring-center b{font-size:19px;color:#17366f}.dk-progress-ring-center span{font-size:9px;color:#78869c;margin-top:3px}
      .dk-progress-main-track{height:11px;background:#e5edf7;border-radius:99px;overflow:hidden;margin-top:14px}
      .dk-progress-main-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,#1684d8,#16a36a);transition:width .35s ease}
      .dk-progress-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:12px}
      .dk-progress-stats>div{background:#fff;border:1px solid #e7edf6;border-radius:11px;padding:9px;text-align:center;display:flex;flex-direction:column;gap:2px}
      .dk-progress-stats b{font-size:19px;color:#17366f}.dk-progress-stats span{font-size:10px;color:#78869c}
      .dk-progress-type-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px;margin-top:11px}
      .dk-progress-type-card{background:#fff;border:1px solid #e4ebf5;border-radius:12px;padding:11px;min-width:0}
      .dk-progress-type-top,.dk-progress-type-count{display:flex;justify-content:space-between;align-items:center;gap:6px}
      .dk-progress-type-top{font-size:11px;color:#52627d;font-weight:700}.dk-progress-type-top b{font-size:13px}
      .dk-progress-type-track{height:6px;background:#edf1f7;border-radius:99px;overflow:hidden;margin:9px 0 7px}
      .dk-progress-type-track>div{height:100%;border-radius:99px;transition:width .3s ease}
      .dk-progress-type-count{font-size:10px;color:#78869c}.dk-progress-type-count b{color:#17366f;font-size:11px}
      @media(max-width:850px){.dk-progress-strip{padding:7px 12px}.dk-progress-type-grid{grid-template-columns:1fr}}
      @media(max-width:560px){.dk-avatar{width:42px;height:42px}.dk-content{padding:10px}.dk-welcome{padding:18px}.dk-top{height:58px}.dk-top> b{font-size:12px}.dk-top button{padding:8px 10px!important}.dk-mobile-nav button{padding:9px 11px;font-size:12px}.dk-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.dk-kpi{padding:13px}.dk-welcome{font-size:14px}.dk-content h2{font-size:20px!important}}

      /* Commerce-style responsive refinement */
      .dk-shell { background:#f4f6fa; color:#172b4d; }
      .dk-side { box-shadow:4px 0 22px rgba(12,35,75,.08); }
      .dk-main { background:#f4f6fa; }
      .dk-top { box-shadow:0 2px 10px rgba(20,43,77,.035); }
      .dk-content { padding-top:22px; }
      .dk-welcome { border-radius:16px; }
      .dk-kpi { background:#fff; border:1px solid #e7edf5; box-shadow:0 3px 12px rgba(22,45,78,.045); }
      .dk-panel { border-radius:14px!important; box-shadow:0 3px 14px rgba(22,45,78,.045)!important; }
      .dk-enterprise-followup-card { background:#fff; border:1px solid #e5ebf3; border-radius:14px; }
      .dk-enterprise-customer-group { background:#fff; border:1px solid #e5ebf3; border-radius:16px; margin-bottom:14px; }
      .dk-mobile-nav { box-shadow:0 3px 12px rgba(22,45,78,.05); }
      @media(max-width:850px){
        .dk-shell { display:block; width:100%; min-height:100dvh; overflow-x:clip; }
        .dk-side { display:none!important; }
        .dk-main { width:100%; min-width:0; }
        .dk-top { position:sticky; top:0; z-index:30; height:60px; padding:0 14px; }
        .dk-mobile-nav { display:flex!important; position:sticky; top:60px; z-index:29; width:100%; }
        .dk-content { width:100%; max-width:none; padding:14px; }
        .dk-trend-panel { grid-template-columns:minmax(0,1fr); }
        .dk-progress-strip { top:0; }
      }
      @media(max-width:560px){
        .dk-content { padding:11px!important; }
        .dk-welcome { margin:10px 0 14px; padding:16px!important; border-radius:14px; }
        .dk-kpis { grid-template-columns:repeat(2,minmax(0,1fr))!important; gap:9px; }
        .dk-kpi { padding:12px!important; border-radius:13px; }
        .dk-panel { padding:13px!important; border-radius:13px!important; }
        .dk-enterprise-customer-group { border-radius:13px; margin-bottom:12px; }
        .dk-enterprise-followup-card { border-radius:12px; }
        .dk-followup-actions { display:grid!important; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
        .dk-followup-actions button,.dk-followup-actions a { width:100%; min-width:0; justify-content:center; white-space:normal; }
        .dk-followup-filter-panel { padding:11px!important; }
        .dk-followup-search-row { display:grid!important; grid-template-columns:minmax(0,1fr)!important; gap:8px!important; }
        .dk-followup-search-row input,.dk-followup-search-row select,.dk-followup-search-row button { width:100%!important; min-width:0!important; min-height:45px; }
        .dk-progress-type-grid { grid-template-columns:repeat(2,minmax(0,1fr))!important; }
        .dk-top { height:56px; }
        .dk-mobile-nav { top:56px; }
      }
      @media(max-width:380px){
        .dk-followup-actions { grid-template-columns:minmax(0,1fr); }
        .dk-progress-type-grid { grid-template-columns:minmax(0,1fr)!important; }
      }
      /* Compact mobile workspace header: prevent the Correction Center control from stretching the header. */
      @media(max-width:850px){
        .dk-top{height:54px!important;min-height:54px;padding:0 12px!important;gap:8px!important;position:relative!important;top:auto!important;}
        .dk-top-title{font-size:11px!important;line-height:1.2;white-space:nowrap;letter-spacing:.15px;}
        .dk-top-actions{gap:6px!important;min-width:0;flex:0 0 auto;}
        .dk-top-username{font-size:11px!important;max-width:76px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .dk-correction-button{background:#eaf1fb!important;color:#244a79!important;border:1px solid #d7e3f3!important;border-radius:9px!important;padding:7px 8px!important;font-size:10px!important;line-height:1!important;white-space:nowrap!important;min-height:32px;box-shadow:none!important;}
        .dk-correction-button span{display:inline!important;}
        .dk-logout-button{padding:7px 9px!important;font-size:10px!important;min-height:32px;white-space:nowrap;}
        .dk-mobile-nav{position:sticky!important;top:0!important;z-index:40!important;padding:7px 9px!important;gap:7px!important;}
        .dk-mobile-nav button{font-size:12px!important;padding:9px 11px!important;min-height:38px;}
        .dk-progress-strip{position:relative!important;top:auto!important;z-index:1!important;}
      }
      @media(max-width:560px){
        .dk-top{height:50px!important;min-height:50px;padding:0 9px!important;}
        .dk-top-title{font-size:10px!important;}
        .dk-top-actions{gap:5px!important;}
        .dk-top-username{max-width:58px;font-size:10px!important;}
        .dk-correction-button{padding:6px 7px!important;font-size:9px!important;}
        .dk-logout-button{padding:6px 7px!important;font-size:9px!important;}
        .dk-mobile-nav{top:0!important;}
      }
      @media(max-width:380px){
        .dk-top-title{font-size:9px!important;}
        .dk-top-username{display:none!important;}
        .dk-correction-button span{font-size:9px!important;}
      }

            @keyframes dkSuccessBackdrop{from{opacity:0}to{opacity:1}}
      @keyframes dkSuccessPop{0%{opacity:0;transform:translateY(22px) scale(.88)}65%{opacity:1;transform:translateY(-3px) scale(1.015)}100%{opacity:1;transform:translateY(0) scale(1)}}
      @keyframes dkSuccessCheck{0%{stroke-dashoffset:52}100%{stroke-dashoffset:0}}
      @keyframes dkSuccessShine{0%{transform:translateX(-130%) rotate(18deg)}100%{transform:translateX(230%) rotate(18deg)}}
      .dk-success-backdrop{position:fixed;inset:0;z-index:2000;display:grid;place-items:center;padding:18px;background:rgba(5,20,48,.62);backdrop-filter:blur(7px);animation:dkSuccessBackdrop .22s ease-out}
      .dk-success-card{position:relative;width:min(640px,100%);max-height:calc(100vh - 36px);overflow-y:auto;overflow-x:hidden;border:1px solid rgba(255,255,255,.8);border-radius:26px;background:linear-gradient(145deg,#ffffff 0%,#e8f7ff 28%,#f4edff 62%,#e7fff4 100%);box-shadow:0 30px 100px rgba(2,16,45,.48);text-align:center;padding:30px 30px 24px;animation:dkSuccessPop .48s cubic-bezier(.2,.85,.25,1)}
      .dk-sale-success-card{border:2px solid #ffffff!important;background:linear-gradient(135deg,#e4f6ff 0%,#f1eaff 42%,#e2fff2 100%)!important}
      .dk-sale-success-card .dk-success-meta>div{background:linear-gradient(145deg,#fff,#f5fbff);border-color:#b9d8f5;box-shadow:0 4px 12px #1d5da00c}
      .dk-sale-success-card .dk-success-meta>div:nth-child(4n+1){border-left:4px solid #0787d9}
      .dk-sale-success-card .dk-success-meta>div:nth-child(4n+2){border-left:4px solid #7c4de3}
      .dk-sale-success-card .dk-success-meta>div:nth-child(4n+3){border-left:4px solid #e58a21}
      .dk-sale-success-card .dk-success-meta>div:nth-child(4n){border-left:4px solid #08a477}
      .dk-sale-success-card h2{background:linear-gradient(90deg,#123b85,#7438bb,#087c69);-webkit-background-clip:text;background-clip:text;color:transparent!important}
      .dk-success-card:before{content:'';position:absolute;inset:-40% auto -40% -35%;width:35%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.75),transparent);animation:dkSuccessShine 1.15s .25s ease-out both;pointer-events:none}
      .dk-success-icon{width:86px;height:86px;margin:0 auto 14px;border-radius:26px;display:grid;place-items:center;background:linear-gradient(145deg,#00b77a,#00d5a0);box-shadow:0 12px 28px rgba(0,183,122,.28);transform:rotate(-5deg)}
      .dk-success-check{width:48px;height:48px;fill:none;stroke:#fff;stroke-width:5;stroke-linecap:round;stroke-linejoin:round}
      .dk-success-check path{stroke-dasharray:52;stroke-dashoffset:52;animation:dkSuccessCheck .42s .25s ease-out forwards}
      .dk-success-meta{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin:18px 0;text-align:left}
      .dk-success-meta>div{min-width:0;padding:11px 12px;border:1px solid #dceee8;border-radius:13px;background:rgba(255,255,255,.82)}
      .dk-success-meta small{display:block;color:#728198;font-size:10px;font-weight:800;letter-spacing:.5px;text-transform:uppercase}
      .dk-success-meta b{display:block;margin-top:4px;color:#17366f;font-size:13px;overflow-wrap:anywhere}
      @media(max-width:480px){.dk-success-card{max-height:calc(100vh - 20px);padding:25px 17px 19px;border-radius:22px}.dk-success-meta{gap:7px}.dk-success-meta>div{padding:9px}}
      @media(prefers-reduced-motion:reduce){.dk-success-backdrop,.dk-success-card,.dk-success-card:before,.dk-success-check path{animation:none!important}}
      /* Vivid premium dashboard palette: stronger contrast without changing data or actions */
      .dk-shell{background:linear-gradient(135deg,#e8f2ff 0%,#f3edff 48%,#e8fbf5 100%)}
      .dk-side{background:linear-gradient(180deg,#071f52 0%,#123f83 58%,#075b72 100%)}
      .dk-nav.active{background:linear-gradient(100deg,#00a6d7,#315be8 58%,#7b3fe4)!important;box-shadow:0 8px 22px #2764e955!important}
      .dk-top{background:linear-gradient(90deg,#ffffff,#f0f7ff)!important;border-bottom:1px solid #c8dcf7!important}
      .dk-content{background:radial-gradient(ellipse at 85% 0%,#e0f5ff80,transparent 38%)}
      .dk-welcome{background:linear-gradient(110deg,#092b70 0%,#087eae 48%,#6b35c9 100%)!important;box-shadow:0 12px 30px #1456a640!important;border:1px solid #6eb9ff66;position:relative;overflow:hidden}
      .dk-welcome:after{content:'';position:absolute;width:210px;height:210px;right:-65px;top:-105px;border:26px solid #ffffff18;border-radius:50%;box-shadow:0 0 0 24px #ffffff0d,0 0 0 52px #ffffff08;pointer-events:none}
      .dk-kpi{background:linear-gradient(145deg,#ffffff 0%,#edf8ff 100%)!important;border:1px solid #b9d8f7!important;box-shadow:0 9px 24px #1e5aa51c!important;transition:transform .2s,box-shadow .2s!important}
      .dk-kpi:nth-child(1){background:linear-gradient(145deg,#e5f6ff,#ffffff 72%)!important;border-color:#8bcdf4!important}
      .dk-kpi:nth-child(2){background:linear-gradient(145deg,#f0eaff,#ffffff 72%)!important;border-color:#c4a6fa!important}
      .dk-kpi:nth-child(3){background:linear-gradient(145deg,#fff3df,#ffffff 72%)!important;border-color:#f3c27c!important}
      .dk-kpi:nth-child(4){background:linear-gradient(145deg,#ffe9ed,#ffffff 72%)!important;border-color:#f4a8bb!important}
      .dk-kpi:nth-child(5){background:linear-gradient(145deg,#e6fff1,#ffffff 72%)!important;border-color:#8adbb0!important}
      .dk-kpi:hover{transform:translateY(-3px);box-shadow:0 14px 28px #174d8730!important}
      .dk-kpi>div:first-child{color:#405879!important;font-weight:800!important}
      .dk-kpi>b{color:#102f69!important;text-shadow:0 1px #fff}
      .dk-kpi>div:last-child{color:#1765c7!important}
      .dk-progress-dashboard{background:linear-gradient(135deg,#ffffff 0%,#eaf4ff 48%,#e7fff5 100%)!important;border:1px solid #a9c9ee!important;box-shadow:0 12px 28px #1c4d8420!important}
      .dk-progress-ring{background:conic-gradient(#00b894 0%,#11a8e8 48%,#7654e8 var(--progress-value),#dce9f7 0)!important;box-shadow:0 5px 18px #1e9bc533}
      .dk-progress-main-fill{background:linear-gradient(90deg,#08a9df,#00bd91 55%,#7555e8)!important}
      .dk-progress-stats>div:nth-child(1){background:linear-gradient(135deg,#e3fff1,#fff)!important;border-color:#9cdec0!important}
      .dk-progress-stats>div:nth-child(2){background:linear-gradient(135deg,#fff1df,#fff)!important;border-color:#f1c78e!important}
      .dk-progress-stats>div:nth-child(3){background:linear-gradient(135deg,#eeeaff,#fff)!important;border-color:#c7b5f5!important}
      .dk-progress-type-card:nth-child(1){background:linear-gradient(145deg,#e8f7ff,#fff)!important;border-color:#a5d7f4!important}
      .dk-progress-type-card:nth-child(2){background:linear-gradient(145deg,#e8fff4,#fff)!important;border-color:#9fe0bd!important}
      .dk-progress-type-card:nth-child(3){background:linear-gradient(145deg,#fff4e5,#fff)!important;border-color:#f0cd98!important}
      .dk-trend-panel>.dk-panel:first-child{background:linear-gradient(145deg,#e8f7ff,#fff 75%)!important;border:1px solid #9ccff2!important;box-shadow:0 10px 26px #0879b51c!important}
      .dk-trend-panel>.dk-panel:last-child{background:linear-gradient(145deg,#fff1e3,#fff 75%)!important;border:1px solid #f1c58d!important;box-shadow:0 10px 26px #c77b2018!important}
      .dk-trend-line{stroke:#087fe2!important;stroke-width:4!important;filter:drop-shadow(0 2px 3px #087fe255)}
      .dk-trend-dot{stroke:#087fe2!important;stroke-width:3.5!important;fill:#fff!important}
      .dk-trend-gridline{stroke:#b8d2ec!important;stroke-dasharray:3 4!important}
      .dk-month-compare>div{background:linear-gradient(90deg,#00b894,#0787df,#7654e8)!important}
      .dk-month-compare{background:#dce8f5!important}
      .dk-month-compare:first-of-type>div{background:linear-gradient(90deg,#f3a43b,#ec6b46)!important}
      .dk-trend-panel h3{color:#123b78!important}
      .dk-progress-strip{background:linear-gradient(90deg,#f4fbffed,#f5f0ffed)!important;border-bottom:1px solid #cbdcf1!important}
      .dk-monthly-personal{background:linear-gradient(120deg,#eaf3ff 0%,#f2edff 48%,#e7fff5 100%)!important;border:1px solid #b6c9f1!important;box-shadow:0 12px 28px #5142a51c!important}
      @media(max-width:560px){.dk-kpi{min-height:92px}.dk-progress-dashboard{padding:14px!important}.dk-trend-panel{gap:10px}}
    `}</style>
    <div className="dk-shell">
      {saleSuccess && <div className="dk-success-backdrop" role="presentation">
        <section className="dk-success-card dk-sale-success-card" role="dialog" aria-modal="true" aria-labelledby="dk-sale-success-title">
          <div style={{position:'absolute',top:13,right:15,color:'#16805f',fontSize:11,fontWeight:800}}>మీరు Continue నొక్కే వరకు ఇక్కడే ఉంటుంది</div>
          <div className="dk-success-icon"><svg className="dk-success-check" viewBox="0 0 52 52" aria-hidden="true"><path d="M11 27 L21 37 L42 15"/></svg></div>
          <div style={{fontSize:11,fontWeight:900,letterSpacing:1.7,color:'#07966c'}}>SALE SUCCESSFULLY SAVED</div>
          <h2 id="dk-sale-success-title" style={{margin:'7px 0 5px',fontSize:25,fontWeight:900,color:'#12346a'}}>Congratulations! Sale Saved 🎉</h2>
          <div style={{fontSize:15,fontWeight:700,color:'#16805f'}}>విక్రయం విజయవంతంగా నమోదు అయింది</div>
          <div className="dk-success-meta">
            <div><small>Sale ID</small><b>{saleSuccess.saleCode}</b></div><div><small>Customer</small><b>{saleSuccess.customerName}</b></div>
            <div><small>Mobile</small><b>{saleSuccess.mobile}</b></div><div><small>Products</small><b>{saleSuccess.products}</b></div>
            <div><small>Installations</small><b>{saleSuccess.installationCount}</b></div><div><small>WiFi Bookings</small><b>{saleSuccess.wifiCount}</b></div>
            <div><small>Exchange Pending</small><b>{saleSuccess.exchangeCount}</b></div><div><small>Exchange Received</small><b>{saleSuccess.receivedCount}</b></div>
          </div>
          <div style={{padding:'10px 12px',borderRadius:12,background:'#f5f8ff',border:'1px solid #dbe7fb',color:'#183b70',fontSize:12,lineHeight:1.6,marginBottom:10}}>
            <b>Sale Products</b>
            {(saleSuccess.productNames||[]).map((name,index)=><div key={index}>• {name}</div>)}
          </div>
          <div style={{padding:'12px',borderRadius:12,background:'#fff8e8',border:'1px solid #f2d59a',color:'#754b08',fontSize:12,lineHeight:1.6,marginBottom:10}}>
            <b>Incentive Summary</b>
            <div style={{fontSize:20,fontWeight:900,margin:'5px 0'}}>₹{Number(saleSuccess.incentiveSummary?.total||0).toLocaleString('en-IN')}</div>
            {(saleSuccess.incentiveSummary?.rows||[]).map((row,index)=><div key={index}>{row.product}: ₹{Number(row.amount||0).toLocaleString('en-IN')} · {row.calculationStatus}</div>)}
            <div style={{marginTop:5,fontWeight:750}}>{saleSuccess.incentiveSummary?.message||'Incentive calculation status unavailable.'}</div>
          </div>
          <div style={{padding:'10px 12px',borderRadius:12,background:saleSuccess.warning?'#fff7e8':'#edfbf4',color:saleSuccess.warning?'#80520a':'#16734f',fontSize:12,fontWeight:750,lineHeight:1.55}}>
            ✓ Sale Record Saved · Incentive approval Admin పరిశీలనకు లోబడి ఉంటుంది.
            {saleSuccess.warning&&<div style={{marginTop:5}}>{saleSuccess.warning}</div>}
          </div>
          <button type="button" onClick={()=>setSaleSuccess(null)} style={{...btn,width:'100%',marginTop:17,padding:'12px 18px',borderRadius:12,background:'linear-gradient(100deg,#087bdb,#00a978)'}}>✓ Continue</button>
          <div style={{fontSize:10,color:'#8996a8',marginTop:10}}>Digi Kart Digitals · Sales Management</div>
        </section>
      </div>}
      {leadSuccess && <div className="dk-success-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setLeadSuccess(null);}}>
        <section className="dk-success-card" role="dialog" aria-modal="true" aria-labelledby="dk-lead-success-title">
          <div style={{position:'absolute',top:13,right:15,color:'#8a9ab0',fontSize:11,fontWeight:800}}>AUTO CLOSE · 5s</div>
          <div className="dk-success-icon"><svg className="dk-success-check" viewBox="0 0 52 52" aria-hidden="true"><path d="M11 27 L21 37 L42 15"/></svg></div>
          <div style={{fontSize:11,fontWeight:900,letterSpacing:1.7,color:'#07966c'}}>SUCCESSFULLY SAVED</div>
          <h2 id="dk-lead-success-title" style={{margin:'7px 0 5px',fontSize:25,fontWeight:900,color:'#12346a'}}>Lead Saved Successfully!</h2>
          <div style={{fontSize:15,fontWeight:700,color:'#16805f'}}>కొత్త Lead విజయవంతంగా నమోదు అయింది 🎉</div>
          <div className="dk-success-meta">
            <div><small>Lead ID</small><b>{leadSuccess.leadCode || 'Saved'}</b></div>
            <div><small>Product</small><b>{leadSuccess.category}</b></div>
            <div><small>Customer</small><b>{leadSuccess.customerName || '—'}</b></div>
            <div><small>Mobile Number</small><b>{leadSuccess.mobile || '—'}</b></div>
          </div>
          <div style={{padding:'10px 12px',borderRadius:12,background:leadSuccess.customerReused?'#eef5ff':'#edfbf4',color:leadSuccess.customerReused?'#24539a':'#16734f',fontSize:12,fontWeight:750,lineHeight:1.55}}>
            {leadSuccess.customerReused?'✓ Existing Customer Record linked':'✓ New Customer Record created'}
            {leadSuccess.followupMessage && <div style={{marginTop:4,fontWeight:650}}>{leadSuccess.followupMessage}</div>}
          </div>
          <button type="button" onClick={()=>setLeadSuccess(null)} style={{...btn,width:'100%',marginTop:17,padding:'12px 18px',borderRadius:12,background:'linear-gradient(100deg,#087bdb,#00a978)',boxShadow:'0 7px 18px rgba(0,145,130,.2)'}}>✓ సరే · Continue</button>
          <div style={{fontSize:10,color:'#8996a8',marginTop:10}}>Digi Kart Digitals · Lead Management</div>
        </section>
      </div>}
      <aside className="dk-side">
        <div className="dk-brand">🔷 Digi Kart Digitals <span style={{display:'block',fontSize:11,fontWeight:500,opacity:.8}}>Lead & Sales Management</span></div>
        <div className="dk-person"><div className="dk-avatar">{String(profile?.full_name||'E').split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase()}</div><div className="dk-person-meta"><b>{profile?.full_name||'Employee'}</b><div style={{fontSize:12,opacity:.8}}>{profile?.role||'Employee'}</div><div style={{fontSize:11,opacity:.7}}>ID: {profile?.employee_code||'—'}</div></div></div>
        {[['dashboard','▦','Dashboard',true],['offers','🎁','Offer Zone',true],['leads','＋','New Lead',canLeads],['followups','▣','Follow-ups',canLeads],['sales','🛒','Sale Entry',canSales],['installations','⚒','Installations',canInstall],['service','🛠','Service & Repair',canService],['exchanges','↻','Exchange Follow-ups',canExchange],['wifi','📶','WiFi Bookings',true],['attendance_salary','🗓','Attendance & Salary',true],['incentives','₹','My Incentives',canIncentives],['records','▤','Reports',true],['queries','✉','Request to Admin',true],['chat','☏','Team Chat',true],['notifications','♧','Notifications',true]].filter(x=>x[3]).map(([key,ic,title])=><button type="button" key={key} className={'dk-nav '+(active===key?'active':'')} aria-current={active===key?'page':undefined} onClick={(event)=>{event.preventDefault();event.stopPropagation();navigateToTab(key);}}><span style={{fontSize:18}}>{ic}</span><span className="dk-nav-label">{title}</span></button>)}
        <button className="dk-nav" onClick={onLogout}><span>↪</span><span className="dk-nav-label">Logout</span></button>
      </aside>
      <div className="dk-main">
        <header className="dk-top"><b className="dk-top-title" style={{color:'#17366f'}}>EMPLOYEE WORKSPACE</b><div className="dk-top-actions" style={{display:'flex',alignItems:'center',gap:14}}><span className="dk-top-username" style={{fontSize:13,color:'#65738d'}}>{profile?.full_name||'Employee'}</span><button className="dk-correction-button" type="button" onClick={()=>setCorrectionOpen(true)} style={{...btn,padding:'8px 11px',background:'#315b91'}}>✎ <span>Correction Center</span></button><button className="dk-logout-button" onClick={onLogout} style={{...btn,background:'#eaf0fc',color:'#16356c',padding:'9px 14px'}}>Logout</button></div></header>
        <nav className="dk-mobile-nav" aria-label="Employee navigation">{[['dashboard','▦','Dashboard',true],['offers','🎁','Offer Zone',true],['leads','＋','New Lead',canLeads],['followups','▣','Follow-ups',canLeads],['sales','🛒','Sale Entry',canSales],['installations','⚒','Installations',canInstall],['service','🛠','Service & Repair',canService],['exchanges','↻','Exchange Follow-ups',canExchange],['wifi','📶','WiFi Bookings',true],['attendance_salary','🗓','Attendance & Salary',true],['incentives','₹','My Incentives',canIncentives],['records','▤','Reports',true],['queries','✉','Request to Admin',true],['chat','☏','Team Chat',true],['notifications','♧','Notifications',true]].filter(x=>x[3]).map(([key,ic,title])=><button type="button" key={`${key}-${title}`} className={active===key?'active':''} onClick={(event)=>{event.preventDefault();event.stopPropagation();navigateToTab(key);}}><span>{ic}</span><span>{title}</span></button>)}</nav> 
        <div className="dk-progress-strip" role="status" aria-label="Current work progress">
          <div className="dk-progress-strip-inner">
            <div className="dk-progress-strip-label"><span className="dk-progress-pulse"></span><b>{activeProgressLabel}</b><span>{activeProgressPercent}% complete</span></div>
            <div className="dk-progress-strip-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={activeProgressPercent} aria-label={`${activeProgressLabel} completion`}>
              <div className="dk-progress-strip-fill" style={{width:`${activeProgressPercent}%`}} />
            </div>
            <span className="dk-progress-strip-left">{activeProgressRemaining} pending</span>
          </div>
        </div>
        <main className="dk-content">
          {active==='dashboard' && <>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}><div><div style={{fontSize:12,fontWeight:800,color:'#5373a8'}}>DIGI KART DIGITALS · EMPLOYEE PORTAL</div><h2 style={{margin:'5px 0 0',fontSize:25}}>{getTimeGreeting(currentTime)}, {profile?.full_name||'Employee'} 👋</h2></div><div style={{fontSize:13,color:'#687995'}}>{currentTime.toLocaleDateString('en-IN',{weekday:'short',day:'2-digit',month:'short',year:'numeric'})}</div></div>
          <section className="dk-welcome"><div style={{fontSize:25,fontWeight:800}}>ఈరోజు మీ లక్ష్యాలను సాధిద్దాం!</div><div style={{marginTop:8,opacity:.9}}>Generate Leads · Follow-up · Close Sales · Serve Customers</div></section>
          <div className="dk-kpis">
            <button type="button" className="dk-kpi" onClick={()=>navigateToTab('myleads')} style={{cursor:'pointer',border:'1px solid #dbe5f3',textAlign:'center'}} title="Open My Leads"><div style={{color:'#71809b',fontSize:13}}>Total Leads</div><b style={{fontSize:27}}>{leads.length}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW RECORDS ↗</div></button>
            <button type="button" className="dk-kpi" onClick={()=>navigateToTab('followups')} style={{cursor:'pointer',border:'1px solid #dbe5f3',textAlign:'center'}} title="Open Follow-up Records"><div style={{color:'#71809b',fontSize:13}}>My Follow-ups</div><b style={{fontSize:27}}>{followups.length}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW FOLLOW-UPS ↗</div></button>
            <button type="button" className="dk-kpi" onClick={()=>navigateToTab('installations')} disabled={!canInstall} style={{cursor:canInstall?'pointer':'not-allowed',border:'1px solid #dbe5f3',textAlign:'center',opacity:canInstall?1:.55}} title="Open Pending Installations"><div style={{color:'#71809b',fontSize:13}}>Pending Installations</div><b style={{fontSize:27}}>{installations.filter(x=>x.status!=='completed').length}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW TASKS ↗</div></button>
            <button type="button" className="dk-kpi" onClick={()=>navigateToTab('exchanges')} disabled={!canExchange} style={{cursor:canExchange?'pointer':'not-allowed',border:'1px solid #dbe5f3',textAlign:'center',opacity:canExchange?1:.55}} title="Open Pending Exchanges"><div style={{color:'#71809b',fontSize:13}}>Pending Exchanges</div><b style={{fontSize:27}}>{exchanges.filter(x=>x.status==='pending').length}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW EXCHANGES ↗</div></button>
            <button type="button" className="dk-kpi" onClick={()=>setActive('incentives')} disabled={!canIncentives} style={{cursor:canIncentives?'pointer':'not-allowed',border:'1px solid #dbe5f3',textAlign:'center',opacity:canIncentives?1:.55}} title="Open My Incentives"><div style={{color:'#71809b',fontSize:13}}>My Incentives</div><b style={{fontSize:24}}>₹{myIncentiveAllocations.reduce((sum,x)=>sum+Number(x.amount||0),0).toLocaleString('en-IN')}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW INCENTIVES ↗</div></button>
          </div>
          <section className="dk-panel dk-progress-dashboard" aria-label="Employee Work Progress" style={{marginTop:16,background:'linear-gradient(135deg,#ffffff 0%,#f4f8ff 58%,#f1fbf6 100%)',border:'1px solid #dce6f5',borderRadius:18,padding:18,boxShadow:'0 8px 24px #18365e12'}}>
            <div className="dk-progress-heading">
              <div><div style={{fontSize:12,fontWeight:800,color:'#5373a8',letterSpacing:.6}}>EMPLOYEE WORK PROGRESS</div><h3 style={{margin:'5px 0 0',color:'#17366f'}}>పని పూర్తి శాతం</h3><div style={{fontSize:11,color:'#71809b',marginTop:3}}>పూర్తయిన పనులు · ఇంకా చేయాల్సిన పనులు</div></div>
              <div className="dk-progress-ring" style={{'--progress-value':`${workProgressPercent}%`}}>
                <div className="dk-progress-ring-center"><b>{workProgressPercent}%</b><span>Completed</span></div>
              </div>
            </div>
            <div className="dk-progress-main-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={workProgressPercent} aria-label="Overall work completion">
              <div className="dk-progress-main-fill" style={{width:`${workProgressPercent}%`}}/>
            </div>
            <div className="dk-progress-stats">
              <div><b>{workProgressDone}</b><span>Completed</span></div>
              <div><b>{Math.max(0,workProgressTotal-workProgressDone)}</b><span>Pending</span></div>
              <div><b>{workProgressTotal}</b><span>Total Tasks</span></div>
            </div>
            <div className="dk-progress-type-grid">
              {workProgressByType.map((item,index)=>{
                const percent=item.total?Math.round(item.done/item.total*100):0;
                const tone=['#1684d8','#16a36a','#d58a19','#0e7490'][index];
                return <div key={item.type} className="dk-progress-type-card">
                  <div className="dk-progress-type-top"><span>{item.type}</span><b style={{color:tone}}>{percent}%</b></div>
                  <div className="dk-progress-type-track"><div style={{width:`${percent}%`,background:tone}}/></div>
                  <div className="dk-progress-type-count"><b>{item.done} / {item.total}</b><span>{Math.max(0,item.total-item.done)} pending</span></div>
                </div>;
              })}
            </div>
            <div style={{fontSize:11,color:'#7b8798',marginTop:12}}>గమనిక: Employee‌కు అందుబాటులో ఉన్న Follow-up, Installation, Exchange మరియు WiFi Follow-up రికార్డుల ఆధారంగా లెక్కించబడింది. అనుమతులు లేదా Database మార్పులు చేయలేదు.</div>
          </section>
          <div className="dk-trend-panel">
            <section className="dk-panel" style={{minWidth:0,background:'linear-gradient(145deg,#ffffff,#f2fffb)',border:'1px solid #d9eee8',borderRadius:18,padding:18}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                <div><div style={{fontSize:12,fontWeight:850,color:'#0d8a70'}}>MONTHLY ACTIVITY TREND</div><h3 style={{margin:'5px 0',color:'#17366f'}}>ఈ నెల పనుల ట్రెండ్</h3><div style={{fontSize:11,color:'#71809b'}}>Leads · Follow-ups · Installations · Exchanges · WiFi</div></div>
                <div style={{fontSize:23,fontWeight:900,color:'#07866c'}}>{dashboardThisMonthCount}<span style={{fontSize:11,fontWeight:700,color:'#7b8798'}}> records</span></div>
              </div>
              <svg className="dk-trend-chart" viewBox="0 0 360 125" role="img" aria-label="Current month weekly activity trend">
                {[24,59,94].map(y=><line key={y} x1="20" y1={y} x2="340" y2={y} className="dk-trend-gridline"/>)}
                <polyline points={dashboardPoints} className="dk-trend-line"/>
                {dashboardWeeklyCounts.map((value,index)=><circle key={index} cx={28+index*76} cy={94-(value/dashboardMaxWeekly)*70} r="5" className="dk-trend-dot"/>)}
                {dashboardWeeklyCounts.map((value,index)=><text key={`label-${index}`} x={28+index*76} y="118" textAnchor="middle" fontSize="10" fill="#71809b">W{index+1}</text>)}
              </svg>
            </section>
            <section className="dk-panel" style={{background:'linear-gradient(145deg,#fff,#fff9ed)',border:'1px solid #f2e5c9',borderRadius:18,padding:18}}>
              <div style={{fontSize:12,fontWeight:850,color:'#bd7915'}}>MONTHLY COMPARISON</div><h3 style={{margin:'5px 0 16px',color:'#17366f'}}>ఈ నెల vs గత నెల</h3>
              <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'#667085'}}><span>Last Month</span><b>{dashboardLastMonthCount} records</b></div>
              <div className="dk-month-compare"><div style={{width:`${dashboardLastMonthCount?Math.max(4,dashboardLastMonthCount/Math.max(1,dashboardThisMonthCount,dashboardLastMonthCount)*100):0}%`,background:'linear-gradient(90deg,#a9b8c9,#7f91a8)'}}/></div>
              <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'#667085',marginTop:16}}><span>This Month</span><b>{dashboardThisMonthCount} records</b></div>
              <div className="dk-month-compare"><div style={{width:`${dashboardThisMonthCount?Math.max(4,dashboardThisMonthCount/Math.max(1,dashboardThisMonthCount,dashboardLastMonthCount)*100):0}%`}}/></div>
              <div style={{marginTop:16,fontSize:11,color:'#71809b'}}>రికార్డులు మాత్రమే పోల్చబడతాయి; ఇది Sales Incentive లేదా Performance Rank కాదు.</div>
            </section>
          </div>
          <section className="dk-panel dk-monthly-personal" style={{marginTop:14,border:'1px solid #dce6f5',borderRadius:18,padding:18,background:'#fff'}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}>
              <div><div style={{fontSize:12,fontWeight:800,color:'#5373a8'}}>MY MONTHLY ACTIVITY · PERSONAL INDICATOR</div><h3 style={{margin:'5px 0',color:'#17366f'}}>నా నెలవారీ పనితీరు</h3><div style={{fontSize:11,color:'#71809b'}}>మీ Role: {profile?.role||'Employee'} · ఈ నెలలో లోడ్ అయిన Records ఆధారంగా</div></div>
              <div style={{fontSize:26,fontWeight:900,color:'#1765e8'}}>{(() => {
                const isService = /service|technician|install/i.test(String(profile?.role||''));
                const thisMonth = (v) => { const d=new Date(v||0); const n=new Date(); return d.getFullYear()===n.getFullYear() && d.getMonth()===n.getMonth(); };
                const monthLeads=leads.filter(x=>thisMonth(x.created_at));
                const monthFollow=followups.filter(x=>thisMonth(x.created_at||x.scheduled_at));
                const monthSales=salesRecords.filter(x=>thisMonth(x.sale_date||x.created_at));
                const monthInst=installations.filter(x=>thisMonth(x.created_at));
                const monthEx=exchanges.filter(x=>thisMonth(x.created_at));
                const ratio=(done,total)=>total?done/total:0;
                const doneFollow=monthFollow.filter(x=>['completed','done','closed'].includes(String(x.status||'').toLowerCase())).length;
                const assignedWifi=wifiRequests.filter(r=>r.assigned_to===employeeId);
                const monthWifi=assignedWifi.flatMap(r=>(r.followups||[]).filter(f=>f.created_by===employeeId && thisMonth(f.created_at)));
                const doneWifiRequests=new Set(monthWifi.map(x=>x.wifi_request_id));
                const doneWifi=doneWifiRequests.size;
                const doneInst=monthInst.filter(x=>['completed','done','closed'].includes(String(x.status||'').toLowerCase())).length;
                const doneEx=monthEx.filter(x=>['received','completed','collected','closed'].includes(String(x.status||'').toLowerCase())||!!x.received_at).length;
                const salesRatio=ratio(monthSales.length,Math.max(monthSales.length,monthLeads.length));
                const score=isService
                  ? Math.round(ratio(doneInst,monthInst.length)*55 + ratio(doneEx,monthEx.length)*25 + ratio(doneFollow,monthFollow.length)*15 + ratio(doneWifi,assignedWifi.length)*5)
                  : Math.round(ratio(doneFollow,monthFollow.length)*20 + ratio(doneWifi,assignedWifi.length)*5 + salesRatio*45 + ratio(doneInst+doneEx,monthInst.length+monthEx.length)*10 + (monthLeads.length?20:0));
                return `${score}/100`;
              })()}</div>
            </div>
            <div style={{marginTop:12,background:'#e9eff7',height:10,borderRadius:99,overflow:'hidden'}}><div style={{height:'100%',width:(() => {
              const isService=/service|technician|install/i.test(String(profile?.role||''));
              const m=(v)=>{const d=new Date(v||0),n=new Date();return d.getFullYear()===n.getFullYear()&&d.getMonth()===n.getMonth()};
              const f=followups.filter(x=>m(x.created_at||x.scheduled_at)),s=salesRecords.filter(x=>m(x.sale_date||x.created_at)),i=installations.filter(x=>m(x.created_at)),e=exchanges.filter(x=>m(x.created_at)),assignedWifi=wifiRequests.filter(r=>r.assigned_to===employeeId),w=assignedWifi.flatMap(r=>(r.followups||[]).filter(x=>x.created_by===employeeId&&m(x.created_at)));
              const wd=new Set(w.map(x=>x.wifi_request_id)).size;
              const r=(d,t)=>t?d/t:0,fd=f.filter(x=>['completed','done','closed'].includes(String(x.status||'').toLowerCase())).length,id=i.filter(x=>['completed','done','closed'].includes(String(x.status||'').toLowerCase())).length,ed=e.filter(x=>['received','completed','collected','closed'].includes(String(x.status||'').toLowerCase())||!!x.received_at).length;
              return `${Math.round(isService?r(id,i.length)*55+r(ed,e.length)*25+r(fd,f.length)*15+r(wd,assignedWifi.length)*5:r(fd,f.length)*20+r(wd,assignedWifi.length)*5+r(s.length,Math.max(s.length,leads.filter(x=>m(x.created_at)).length))*45+r(id+ed,i.length+e.length)*10+(leads.some(x=>m(x.created_at))?20:0))}%`;
            })(),background:'linear-gradient(90deg,#1765e8,#16a36a)',borderRadius:99}}/></div>
            <div style={{fontSize:11,color:'#78869c',marginTop:9}}>గమనిక: ఇది వ్యక్తిగత ప్రాథమిక సూచిక మాత్రమే; WiFi Follow-ups 5 Marksలో పరిగణించబడతాయి. Admin Team Score / Rank‌కు సమానం కాదు. ఉద్యోగులందరికీ పూర్తి Ranking చూపించడానికి RLS‌ను దాటకుండా సురక్షితమైన read-only RPC అవసరం.</div>
          </section>
          </>}
      {editingAttempt && <div role='dialog' aria-modal='true' aria-label='Edit Contact History' style={{position:'fixed',inset:0,zIndex:1000,background:'rgba(9,25,54,.55)',display:'grid',placeItems:'center',padding:16}}>
        <section style={{width:'min(520px,100%)',background:'#fff',borderRadius:18,boxShadow:'0 20px 60px #06173555',overflow:'hidden'}}>
          <div style={{padding:'16px 19px',background:'linear-gradient(90deg,#173d75,#2468c7)',color:'#fff'}}><div style={{fontWeight:900,fontSize:17}}>✎ Edit Contact Record</div><div style={{fontSize:12,opacity:.85,marginTop:3}}>Contact History details సవరించండి</div></div>
          <div style={{padding:18,display:'grid',gap:12}}>
            <div>{label('Contact Type')}<select value={attemptEditDraft.method} onChange={e=>setAttemptEditDraft(v=>({...v,method:e.target.value,result:''}))} style={field}><option value='call'>📞 Phone Call</option><option value='whatsapp'>🟢 WhatsApp</option></select></div>
            <div>{label('Call Result *')}<select value={attemptEditDraft.result} onChange={e=>setAttemptEditDraft(v=>({...v,result:e.target.value}))} style={field}>{(attemptEditDraft.method==='call'?[['connected','Connected'],['not_answered','Not Answered'],['busy','Busy'],['switched_off','Switched Off'],['call_later','Customer Asked to Call Later'],['not_interested','Not Interested']]:[['whatsapp_replied','WhatsApp Replied'],['no_reply','No Reply']]).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
            <div>{label('Customer Response')}<select value={attemptEditDraft.customer_response||''} onChange={e=>setAttemptEditDraft(v=>({...v,customer_response:e.target.value}))} style={field}><option value=''>Not Recorded</option>{[['interested','Interested'],['different_product','Different Product'],['call_later','Call Later'],['need_details','Need Details'],['not_interested','Not Interested'],['no_response','No Response']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
            <div>{label('Interest Level')}<select value={attemptEditDraft.interest_level||''} onChange={e=>setAttemptEditDraft(v=>({...v,interest_level:e.target.value}))} style={field}><option value=''>Not Set</option><option value='hot'>Hot</option><option value='warm'>Warm</option><option value='cold'>Cold</option></select></div>
            <div>{label('Next Action')}<select value={attemptEditDraft.next_action||''} onChange={e=>setAttemptEditDraft(v=>({...v,next_action:e.target.value}))} style={field}><option value=''>Not Set</option>{[['call_again','Call Again'],['whatsapp_details','WhatsApp Details'],['send_quotation','Send Quotation'],['home_visit','Home Visit'],['product_demo','Product Demo'],['finance_explain','Finance Explanation'],['exchange_valuation','Exchange Valuation'],['no_followup','No Further Follow-up']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
            <div>{label('Product Requirement')}<select value={attemptEditDraft.required_product||''} onChange={e=>setAttemptEditDraft(v=>({...v,required_product:e.target.value}))} style={field}><option value=''>Not Set</option>{['TV','AC','Refrigerator','Washing Machine','Cooler','Fan','Mixer Grinder','Microwave Oven','Geyser','Other'].map(x=><option key={x}>{x}</option>)}</select></div>
            <div>{label('Lost / Objection Reason')}<select value={attemptEditDraft.lost_reason||''} onChange={e=>setAttemptEditDraft(v=>({...v,lost_reason:e.target.value,objection_reason:e.target.value}))} style={field}><option value=''>Not Set</option>{[['price_high','Price High'],['finance_issue','Finance Issue'],['family_approval','Family Approval'],['competitor_price','Other Shop Price'],['no_requirement','No Requirement'],['purchase_postponed','Purchase Postponed'],['product_unavailable','Product Unavailable'],['other','Other']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
            <div>{label('Additional Remarks')}<select value={attemptEditDraft.remarks||''} onChange={e=>setAttemptEditDraft(v=>({...v,remarks:e.target.value}))} style={field}><option value=''>None</option>{['Customer asked for best price','Asked to compare models','Family approval pending','Finance details shared','Offer details shared','Stock availability to confirm','Customer will visit store'].map(x=><option key={x}>{x}</option>)}</select></div>
            <div style={{display:'flex',justifyContent:'flex-end',gap:9,flexWrap:'wrap'}}><button type='button' disabled={busy} onClick={()=>setEditingAttempt(null)} style={{...btn,background:'#eef2f7',color:'#344054'}}>Cancel</button><button type='button' disabled={busy||!attemptEditDraft.result} onClick={saveContactAttemptEdit} style={{...btn,background:'linear-gradient(90deg,#1557c0,#0875df)'}}>✓ Save Changes</button></div>
          </div>
        </section>
      </div>}
      {notice && <div role="status" style={{...panel,background:'#fff8e8',borderColor:'#f0d49b',lineHeight:1.5}}>{notice}</div>}
      {active==='offers' && <section style={{...panel,padding:20,background:'linear-gradient(145deg,#fffaf0,#ffffff)',border:'1px solid #f4dfb2',borderRadius:18}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}>
          <div><div style={{fontSize:11,fontWeight:800,color:'#b7791f',letterSpacing:.8}}>DIGI KART DIGITALS · CUSTOMER OFFERS</div><h3 style={{margin:'5px 0'}}>🎁 Offer Zone & Customer Sales Support</h3><p style={{margin:0,fontSize:12,color:'#667085'}}>ప్రస్తుతం అమలులో ఉన్న Offers మరియు Promotional Posters.</p></div>
          <button type='button' onClick={loadEmployeeOffers} disabled={employeeOffersBusy} style={{...btn,background:'#173f80'}}>{employeeOffersBusy?'Loading…':'↻ Refresh Offers'}</button>
        </div>
        {employeeOffersError && <div role='alert' style={{marginTop:14,padding:12,borderRadius:9,background:'#fff0f0',color:'#9b2525',fontSize:13}}>Offers లోడ్ కాలేదు: {employeeOffersError}</div>}
        {employeeOffersBusy && <p style={{color:'#667085',marginTop:16}}>Offers లోడ్ అవుతున్నాయి…</p>}
        {!employeeOffersBusy && !employeeOffersError && employeeOffers.length===0 && <div style={{marginTop:16,padding:20,textAlign:'center',border:'1px dashed #e5c77e',borderRadius:12,color:'#667085'}}>ప్రస్తుతం Active Offers ఏవీ లేవు.</div>}
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(245px,1fr))',gap:14,marginTop:16}}>
          {employeeOffers.map(offer=>{
            const shareText = `Digi Kart Digitals Offer\n${offer.offer_name}\n${offer.offer_details||''}\nCategory: ${offer.product_category||'Other'}\nValid: ${offer.valid_from||''} to ${offer.valid_to||''}${offer.poster_url?'\nPoster: '+offer.poster_url:''}`;
            return <article key={offer.id} style={{background:'#fff',border:'1px solid #e7eaf0',borderRadius:14,padding:12,boxShadow:'0 5px 16px #14213d0b'}}>
              {offer.poster_url && <a href={offer.poster_url} target='_blank' rel='noopener noreferrer' aria-label={`Open ${offer.offer_name} poster`}><img src={offer.poster_url} alt={`${offer.offer_name} poster`} loading='lazy' style={{display:'block',width:'100%',height:250,objectFit:'contain',background:'#f7f9fc',borderRadius:10}}/></a>}
              {(offer.media||[]).slice().sort((a,b)=>(a.sort_order||0)-(b.sort_order||0)).map(media=>media.media_type==='video' ? <video key={media.id} src={media.media_url} controls preload='metadata' style={{display:'block',width:'100%',maxHeight:250,background:'#111',borderRadius:10,marginTop:8}}/> : <img key={media.id} src={media.media_url} alt={media.file_name||offer.offer_name} loading='lazy' style={{display:'block',width:'100%',maxHeight:250,objectFit:'contain',background:'#f7f9fc',borderRadius:10,marginTop:8}}/>)}
              {!offer.poster_url && !(offer.media||[]).length && <div style={{height:170,display:'grid',placeItems:'center',background:'#f7f9fc',borderRadius:10,color:'#98a2b3'}}>Media లేదు</div>}
              <h4 style={{margin:'12px 0 6px',color:'#17366f',fontSize:16}}>{offer.offer_name}</h4>
              <p style={{whiteSpace:'pre-wrap',fontSize:13,lineHeight:1.6,color:'#475467',margin:'5px 0 10px'}}>{offer.offer_details}</p>
              <div style={{display:'flex',gap:6,flexWrap:'wrap',fontSize:11,color:'#52627c'}}><span style={{background:'#eef4ff',padding:'5px 8px',borderRadius:20}}>{offer.product_category||'Other'}</span><span style={{background:'#eef4ff',padding:'5px 8px',borderRadius:20}}>Valid: {offer.valid_from} – {offer.valid_to}</span></div>
              <button type='button' onClick={()=>shareOfferPosterImage(offer)} style={{display:'block',width:'100%',textAlign:'center',marginTop:12,padding:'10px 12px',border:0,borderRadius:9,background:'#16834a',color:'#fff',fontWeight:800}}>📤 Direct Share Poster + Description</button>
              <div style={{marginTop:10}}>
                <label style={{display:'block',fontSize:12,fontWeight:800,color:'#344054',marginBottom:5}}>Customer WhatsApp Number</label>
                <input inputMode='numeric' maxLength={10} placeholder='Enter 10 digit mobile number' value={offerSharePhones[offer.id]||''} onChange={e=>setOfferSharePhones(v=>({...v,[offer.id]:e.target.value.replace(/\D/g,'').slice(0,10)}))} style={{...field,width:'100%',boxSizing:'border-box'}}/>
                <button type='button' onClick={()=>shareOfferToPhone(offer,offerSharePhones[offer.id])} style={{display:'block',width:'100%',textAlign:'center',marginTop:7,padding:'10px 12px',border:0,borderRadius:9,background:'#0b8065',color:'#fff',fontWeight:800}}>📱 Open Customer WhatsApp & Send Offer</button>
                <button type='button' onClick={()=>shareOfferPosterImage(offer)} style={{display:'block',width:'100%',textAlign:'center',marginTop:7,padding:'9px 12px',border:0,borderRadius:9,background:'#475569',color:'#fff',fontWeight:800}}>🖼️ Share Poster Image</button>
              </div>
            </article>;
          })}
        </div>
        <div style={{marginTop:22}}>
          <h3 style={{color:'#17366f'}}>🛍 Admin Product Catalog</h3>
          <p style={{fontSize:12,color:'#667085'}}>Admin Visibleగా ఉంచిన Available Products మాత్రమే ఇక్కడ కనిపిస్తాయి.</p>
          {employeeCatalogProducts.length===0
            ? <div style={{padding:14,border:'1px dashed #d8e0eb',borderRadius:10,color:'#667085'}}>ప్రస్తుతం Employeeలకు కనిపించే Catalog Products లేవు.</div>
            : <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(230px,1fr))',gap:12}}>
              {employeeCatalogProducts.map(product=><article key={product.id} style={{background:'#fff',border:'1px solid #e7eaf0',borderRadius:14,padding:12}}>
                {product.photos?.[0]?.image_url&&<img src={product.photos[0].image_url} alt={product.product_name} loading='lazy' style={{width:'100%',height:180,objectFit:'contain',background:'#f7f9fc',borderRadius:9}}/>}
                {(product.media||[]).map(media=>media.media_type==='video'?<video key={media.id} src={media.media_url} controls preload='metadata' style={{width:'100%',maxHeight:190,marginTop:7,background:'#111',borderRadius:9}}/>:<img key={media.id} src={media.media_url} alt={media.file_name||product.product_name} loading='lazy' style={{width:'100%',maxHeight:180,objectFit:'contain',marginTop:7,background:'#f7f9fc',borderRadius:9}}/>)}
                <h4 style={{margin:'9px 0 4px',color:'#17366f'}}>{product.product_name}</h4>
                <div style={{fontSize:12,color:'#667085'}}>{product.category?.category_name} · {(product.product_type||'new').toUpperCase()}</div>
                <b style={{display:'block',fontSize:17,color:'#087e70',marginTop:6}}>₹{Number(product.selling_price||0).toLocaleString('en-IN')}</b>
                {product.description&&<p style={{fontSize:13,color:'#475467',whiteSpace:'pre-wrap'}}>{product.description}</p>}
                {product.warranty_details&&<div style={{fontSize:12,color:'#667085'}}>Warranty: {product.warranty_details}</div>}
                <button type='button' onClick={()=>shareCatalogProductMedia(product)} style={{...btn,display:'block',width:'100%',marginTop:9,background:'#16834a'}}>📤 Share Product Photo / Video</button>
                <label style={{display:'block',fontSize:11,fontWeight:800,color:'#344054',marginTop:8}}>Customer WhatsApp Number</label>
                <input inputMode='numeric' maxLength={10} placeholder='Enter 10 digit mobile number' value={offerSharePhones[product.id]||''} onChange={e=>setOfferSharePhones(v=>({...v,[product.id]:e.target.value.replace(/\D/g,'').slice(0,10)}))} style={{...field,width:'100%',boxSizing:'border-box'}}/>
                <button type='button' onClick={()=>shareCatalogProduct(product,offerSharePhones[product.id]||'','Customer')} style={{...btn,display:'block',width:'100%',marginTop:6,background:'#0b8065'}}>📱 Open Customer WhatsApp & Send Details</button>
              </article>)}
            </div>}
        </div>
      </section>}
      {active==='leads' && canLeads && <>
        <form onSubmit={createLead} style={panel}><h3>కొత్త Lead నమోదు</h3>
        <div style={{display:'grid',gridTemplateColumns:'minmax(180px,1fr) auto',gap:10,alignItems:'end',marginBottom:14}}>
          <div>{label('ముందుగా Mobile Number Search చేయండి *')}<input required inputMode="numeric" pattern="[0-9]{10}" maxLength={10} value={leadForm.mobile} onChange={e=>{setLeadForm({...leadForm,surname:'',name:'',mobile:e.target.value.replace(/\D/g,'').slice(0,10)});setLeadMobileChecked(false);setLeadCustomerMatch(null);setLeadCustomerHistory(null);}} style={field} placeholder="10 అంకెల Mobile Number"/></div>
          <button type="button" disabled={leadMobileSearching || busy} onClick={searchLeadCustomer} style={{...btn,background:'#174b91',minHeight:42}}>{leadMobileSearching?'Searching...':'Search Customer'}</button>
        </div>
        {leadMobileChecked && <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap',padding:13,borderRadius:12,marginBottom:14,background:leadCustomerMatch?'#edf8f1':'#eef5ff',border:`1px solid ${leadCustomerMatch?'#b8dfc5':'#c8d9f2'}`}}>
          <div style={{display:'flex',alignItems:'center',gap:12}}>
            {customerPhotoPreview ? <img src={customerPhotoPreview} alt="Customer" style={{width:54,height:54,borderRadius:'50%',objectFit:'cover',border:'2px solid #d7b66d'}}/> : <div style={{width:54,height:54,borderRadius:'50%',background:'#102d61',color:'#f4d58a',display:'grid',placeItems:'center',fontSize:22,fontWeight:800}}>👤</div>}
            <div><b>{leadCustomerMatch ? 'Existing Customer Found' : 'New Customer'}</b><div style={{fontSize:13}}>{leadCustomerMatch?.full_name || combinedLeadCustomerName || 'కొత్త Customer'} · {leadForm.mobile}</div><div style={{fontSize:12,color:'#667085'}}>{leadCustomerMatch?.address || 'Customer details నమోదు చేయండి'}</div></div>
          </div>
          <button type="button" onClick={()=>setCustomerPopupOpen(true)} style={{...btn,background:'#102d61',color:'#fff'}}>View Customer 360°</button>
        </div>}
        
        <fieldset disabled={!leadMobileChecked || busy} style={{border:0,padding:0,margin:0,minWidth:0,opacity:leadMobileChecked?1:.55}}><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(210px,1fr))',gap:12}}>
          <div>{label('Surname (ఇంటిపేరు) *')}<input required value={leadForm.surname} onChange={e=>setLeadForm(v=>({...v,surname:e.target.value}))} style={field} readOnly={!!leadCustomerMatch} placeholder='ఉదా: Shaik'/></div>
          <div>{label('Customer Full Name *')}<input required value={leadForm.name} onChange={e=>setLeadForm(v=>({...v,name:e.target.value}))} style={field} readOnly={!!leadCustomerMatch} placeholder='ఉదా: Samdhani'/></div>
          <div>{label('Mobile Number')}<input value={leadForm.mobile} readOnly style={field}/></div>
          <div>{label('Alternate Mobile Number (Optional)')}<input inputMode="numeric" maxLength={10} value={leadForm.alternate||''} onChange={e=>setLeadForm(v=>({...v,alternate:e.target.value.replace(/\D/g,'').slice(0,10)}))} style={field} placeholder="10 అంకెల Alternate Number"/></div>
          <div>{label('Address / Area')}<input value={leadForm.address} onChange={e=>setLeadForm({...leadForm,address:e.target.value})} style={field} readOnly={!!leadCustomerMatch}/></div>
          <div>{label('Product Category *')}<select required value={leadForm.category} disabled={officialProductsLoading || !officialProductCategories.length} onChange={e=>setLeadForm(v=>({...v,category:e.target.value,product_master_id:'',brand:''}))} style={field}><option value=''>{officialProductsLoading?'Loading Admin Products…':'Select Admin Product Category'}</option>{officialProductCategories.map(x=><option key={x} value={x}>{x}</option>)}</select></div>
          <div>{label('Product Master Selection *')}<select required value={leadForm.product_master_id||''} disabled={officialProductsLoading || !officialProducts.some(p=>String(p.product_category||'').trim().toLowerCase()===String(leadForm.category||'').trim().toLowerCase())} onChange={e=>{const p=officialProducts.find(x=>x.id===e.target.value);setLeadForm(v=>({...v,product_master_id:p?.id||'',brand:p?[p.product_name,p.brand,p.model].filter(Boolean).join(' · '):''}));}} style={field}><option value=''>Select Product from Admin Master</option>{officialProducts.filter(p=>String(p.product_category||'').trim().toLowerCase()===String(leadForm.category||'').trim().toLowerCase()).map(p=><option key={p.id} value={p.id}>{p.product_name}{p.brand?' · '+p.brand:''}{p.model?' · '+p.model:''}</option>)}</select></div>
          {officialProductsError && <div style={{gridColumn:'1/-1',padding:10,borderRadius:8,background:'#fff4e5',color:'#8a4b08',fontSize:13}}>{officialProductsError} <button type="button" onClick={loadActiveProductMaster} style={{...btn,marginLeft:8}}>↻ Refresh Products</button></div>}
          <div>{label('Brand / Model')}<input value={leadForm.brand} onChange={e=>setLeadForm({...leadForm,brand:e.target.value})} style={field}/></div>
          <div>{label('Lead Source *')}<select value={leadForm.source} onChange={e=>setLeadForm({...leadForm,source:e.target.value})} style={field}>{[['field_visit','Field Visit'],['direct_walkin','Direct Walk-in'],['reference','Reference'],['whatsapp','WhatsApp'],['phone_call','Phone Call'],['outside_lead','Outside Lead'],['other','Other']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
          <div>{label('Expected Purchase Date')}<input type="date" value={leadForm.expected} onChange={e=>setLeadForm({...leadForm,expected:e.target.value,expectedTime:e.target.value?leadForm.expectedTime:''})} style={field}/></div>
          <div>{label('Expected Purchase Time')}<input type="time" value={leadForm.expectedTime} onChange={e=>setLeadForm({...leadForm,expectedTime:e.target.value})} style={field} disabled={!leadForm.expected} required={!!leadForm.expected}/><small style={{color:'#667085'}}>Date ఎంచుకున్నప్పుడు Time కూడా ఇవ్వండి.</small></div>
          <div>{label('Approx. Budget')}<input type="number" min="0" value={leadForm.budget} onChange={e=>setLeadForm({...leadForm,budget:e.target.value})} style={field}/></div>
          <div>{label('Priority')}<select value={leadForm.priority} onChange={e=>setLeadForm({...leadForm,priority:e.target.value})} style={field}><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></div>
          <div style={{gridColumn:'1/-1'}}>{label('Requirement / Remarks')}<textarea value={leadForm.details} onChange={e=>setLeadForm({...leadForm,details:e.target.value})} style={{...field,minHeight:70}}/></div>
        </div><button disabled={busy || !leadMobileChecked} style={{...btn,marginTop:14}}>{busy?'Saving...':'Lead Save'}</button></fieldset></form>
      </>}
      {active==='followups' && (() => {
        // Search by customer name/mobile/Lead ID and independently filter the
        // follow-up creation date and the scheduled (due) date. Date comparison
        // uses the employee's local calendar date, inclusive of both endpoints.
        const dateKey = value => {
          if (!value) return '';
          const d = new Date(value);
          if (Number.isNaN(d.getTime())) return '';
          return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        };
        const inDateRange = (value, from, to) => {
          if (!from && !to) return true;
          const key = dateKey(value);
          if (!key) return false;
          return (!from || key >= from) && (!to || key <= to);
        };
        const searchText = followupSearch.trim().toLowerCase();
        const searchDigits = followupSearch.replace(/\D/g,'');
        const brandModelText = followupBrandModelFilter.trim().toLowerCase();
        // Keep one operational Follow-up card per Lead.
        // If duplicate active rows exist for a Lead, show the most recently
        // scheduled one; break ties using the latest created_at timestamp.
        // Older rows remain in Supabase and are not deleted.
        const latestActiveFollowupByLead = new Map();
        followups
          .filter(f => !['completed', 'cancelled'].includes(String(f.status || '').toLowerCase()))
          .forEach(f => {
            const existing = latestActiveFollowupByLead.get(f.lead_id);
            const currentSchedule = new Date(f.scheduled_at || 0).getTime();
            const existingSchedule = existing ? new Date(existing.scheduled_at || 0).getTime() : -Infinity;
            const currentCreated = new Date(f.created_at || 0).getTime();
            const existingCreated = existing ? new Date(existing.created_at || 0).getTime() : -Infinity;
            if (!existing || currentSchedule > existingSchedule ||
                (currentSchedule === existingSchedule && currentCreated > existingCreated)) {
              latestActiveFollowupByLead.set(f.lead_id, f);
            }
          });
        const uniqueActiveFollowups = [...latestActiveFollowupByLead.values()];
        const filteredFollowups = uniqueActiveFollowups.filter(f => {
          const lead = leads.find(x=>x.id===f.lead_id);
          // Completed/cancelled rows are retained in the database but hidden
          // from the operational screen. Not Interested / converted Leads are hidden too.
          if (lead && (isNotInterestedLead(lead) || hasActiveSaleForLead(lead.id))) return false;
          const customer = lead ? customerFor(lead) : {};
          const textMatch = !searchText || [customer.full_name, customer.mobile_number, lead?.lead_code, lead?.product_category, lead?.product_brand_model]
            .some(value => String(value||'').toLowerCase().includes(searchText));
          const phoneMatch = !/^\\d+$/.test(searchText) || phoneDigits(customer.mobile_number||'').includes(searchDigits);
          const categoryMatch = followupCategoryFilter === 'all' || String(lead?.product_category||'').trim().toLowerCase() === followupCategoryFilter.trim().toLowerCase();
          const brandModelMatch = !brandModelText || String(lead?.product_brand_model||'').toLowerCase().includes(brandModelText);
          return textMatch && phoneMatch && categoryMatch && brandModelMatch &&
            inDateRange(f.created_at, followupCreatedFrom, followupCreatedTo) &&
            inDateRange(f.scheduled_at, followupDueFrom, followupDueTo);
        });
        const clearFollowupFilters = () => {
          setFollowupSearch(''); setFollowupCategoryFilter('all'); setFollowupBrandModelFilter('');
          setFollowupCreatedFrom(''); setFollowupCreatedTo('');
          setFollowupDueFrom(''); setFollowupDueTo('');
        };
        // Keep the three time buckets as the primary ordering, then group
        // multiple Leads for the same customer (normalized mobile number)
        // inside each bucket. Lead rows and ownership remain independent.
        const sortByDueTime = rows => [...rows].sort((a,b) =>
          new Date(a.scheduled_at || 0).getTime() - new Date(b.scheduled_at || 0).getTime()
        );
        const buckets = {
          overdue: sortByDueTime(filteredFollowups.filter(f=>followupBucket(f)==='overdue')),
          today: sortByDueTime(filteredFollowups.filter(f=>followupBucket(f)==='today')),
          upcoming: sortByDueTime(filteredFollowups.filter(f=>followupBucket(f)==='upcoming'))
        };
        const groupFollowupsByCustomer = rows => {
          const groups = new Map();
          rows.forEach(f => {
            const lead = leads.find(x=>x.id===f.lead_id);
            const customer = lead ? customerFor(lead) : {};
            const mobile = phoneDigits(customer?.mobile_number || '');
            const key = mobile ? `mobile:${mobile}` : `customer:${lead?.customer_id || lead?.id || f.lead_id}`;
            if (!groups.has(key)) groups.set(key, {key, customer, mobile, items:[]});
            groups.get(key).items.push(f);
          });
          return [...groups.values()]
            .map(group => ({...group, items:sortByDueTime(group.items), firstDue:new Date(group.items[0]?.scheduled_at || 0).getTime()}))
            .sort((a,b)=>a.firstDue-b.firstDue);
        };
        const groupedBuckets = {
          overdue: groupFollowupsByCustomer(buckets.overdue),
          today: groupFollowupsByCustomer(buckets.today),
          upcoming: groupFollowupsByCustomer(buckets.upcoming)
        };
        const ordered = [...buckets.overdue,...buckets.today,...buckets.upcoming];
        const renderFollowup = (f, groupMeta = null) => {
          const lead = leads.find(x=>x.id===f.lead_id);
          const customer = lead ? customerFor(lead) : {};
          const phone = customer.mobile_number || '';
          const bucket = followupBucket(f);
          const overdue = bucket==='overdue';
          const accent = overdue ? '#b42318' : bucket==='today' ? '#b7791f' : bucket==='completed' ? '#16803c' : '#24539a';
          const draft = rescheduleDrafts[f.id] || '';
          return <article key={f.id} className="dk-enterprise-followup-card" style={{background:'#fff',border:`1px solid ${overdue?'#e8b4b4':'#e5eaf1'}`,borderLeft:`4px solid ${accent}`,borderRadius:14,padding:16,marginTop:12,boxShadow:overdue?'0 8px 24px rgba(180,35,24,.09)':'0 5px 18px rgba(16,42,80,.045)',transition:'box-shadow .18s ease,border-color .18s ease'}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:10,flexWrap:'wrap'}}>
              <div style={{display:'flex',flexDirection:'column',alignItems:'flex-start',gap:5,minWidth:0,flex:'1 1 230px'}}>
                {!groupMeta&&<div style={{display:'flex',alignItems:'baseline',gap:9,flexWrap:'wrap',minWidth:0}}>
                  <span style={{fontSize:14,fontWeight:800,color:'#24364b',lineHeight:1.35,overflowWrap:'anywhere'}}>👤 {customer.full_name||'Customer'}</span>
                  <span style={{fontSize:10,fontWeight:650,letterSpacing:.25,color:'#7b8794',lineHeight:1.3}}>Lead ID: {lead?.lead_code||'Unavailable'}</span>
                </div>}
                {groupMeta&&<div style={{fontSize:10,fontWeight:850,letterSpacing:.35,color:'#64748b'}}>LEAD ID: {lead?.lead_code||'Unavailable'}</div>}
                <div style={{display:'flex',alignItems:'center',gap:7,minWidth:0,maxWidth:'100%',padding:'3px 0 3px 9px',borderLeft:'3px solid #9aaec4',lineHeight:1.35,overflowWrap:'anywhere'}}>
                  <span style={{fontSize:14,fontWeight:750,color:'#344b63'}}>🛍️ {lead?.product_category||'Product'}{lead?.product_brand_model?` · ${lead.product_brand_model}`:''}</span>
                </div>
                {!groupMeta&&<span style={{fontSize:12,fontWeight:600,color:'#667587',lineHeight:1.35}}>☎ {phone||'Mobile unavailable'}</span>}
                {groupMeta&&<span style={{fontSize:10,fontWeight:900,color:'#fff',background:'#475569',borderRadius:999,padding:'3px 8px'}}>LEAD {String(groupMeta.index).padStart(2,'0')} / {String(groupMeta.total).padStart(2,'0')}</span>}
              </div>
              <span className={overdue?'dk-overdue-pulse':''} style={{fontSize:11,fontWeight:900,letterSpacing:.5,color:overdue?'#fff':accent,background:overdue?'#b42318':bucket==='today'?'#fff4db':bucket==='completed'?'#e8f7ee':'#edf3ff',padding:'7px 10px',borderRadius:999}}>{overdue?'● OVERDUE':bucket==='today'?'TODAY':bucket==='completed'?'COMPLETED':'UPCOMING'}</span>
            </div>
            <div style={{display:'flex',gap:12,flexWrap:'wrap',fontSize:13,color:'#475467',marginTop:10}}>
              <span>🗓 Due: {new Date(f.scheduled_at).toLocaleDateString('en-IN')}</span><b style={{color:accent}}>⏰ {new Date(f.scheduled_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}</b>
              <span style={{fontSize:11,color:'#718096'}}>Created: {f.created_at?new Date(f.created_at).toLocaleDateString('en-IN'):'—'}</span>
              {overdue&&<b style={{color:'#b42318'}}>Time Missed · Action Required</b>}
            </div>
            {(f.customer_response||(f.followup_notes&&!isSystemOperationNote(f.followup_notes)))&&<div style={{fontSize:13,color:'#667085',marginTop:8,whiteSpace:'pre-wrap'}}>{f.customer_response||''}{f.followup_notes&&!isSystemOperationNote(f.followup_notes)?` · ${f.followup_notes}`:''}</div>}
            <div className="dk-followup-actions" style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:9,alignItems:'center'}}>
              <style>{`.dk-followup-actions button,.dk-followup-actions a{font-size:11px!important;padding:7px 10px!important;min-height:30px!important;line-height:1.2!important;border-radius:7px!important}`}</style>
              {!groupMeta&&phone&&<><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call Now</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></>}
              {lead&&f.status!=='completed'&&<button className="dk-followup-wide" type="button" onClick={()=>setExpandedFollowupLead(v=>({...v,[lead.id]:!v[lead.id]}))} style={{...btn,background:expandedFollowupLead[lead.id]?'#64748b':'#1557c0'}}>{expandedFollowupLead[lead.id]?'Close Quick Follow-up':'＋ Quick Follow-up Entry'}</button>}
              {lead&&phone&&<button className="dk-followup-wide" type="button" onClick={()=>openOfferShareForLead(lead)} style={{...btn,background:offerShareLeadId===lead.id?'#64748b':'#0b8065'}}>🎁 {offerShareLeadId===lead.id?'Close Offer Share':'Share Category Offer'}</button>}
              {lead&&f.status!=='completed'&&!isNotInterestedLead(lead)&&!hasActiveSaleForLead(lead.id)&&lead.original_lead_owner_id===employeeId&&<button type="button" disabled={busy} onClick={()=>markLeadNotInterestedFromFollowup(lead)} style={{...btn,background:'#b42318'}}>👎 Not Interested</button>}
            </div>
            {lead&&expandedFollowupLead[lead.id]&&<div style={{marginTop:12,padding:10,border:'1px solid #bfd2f5',borderRadius:14,background:'#f8fbff'}}>
              <div style={{fontSize:13,fontWeight:850,color:'#12356f',marginBottom:6}}>Customer Interaction · Quick Select</div>
              {leadCard(lead, true)}
            </div>}
            {lead&&offerShareLeadId===lead.id&&<div style={{marginTop:12,padding:12,border:'1px solid #a7dfcf',borderRadius:14,background:'#f0fdf8'}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                <div><b style={{color:'#075e49'}}>🎁 Share Offer to This Customer</b><div style={{fontSize:12,color:'#47675f',marginTop:3}}>Customer: {customer.full_name||'Customer'} · WhatsApp: {phone}</div></div>
                <button type='button' onClick={loadEmployeeOffers} disabled={employeeOffersBusy} style={{...btn,background:'#176b58',padding:'7px 10px'}}>{employeeOffersBusy?'Loading…':'↻ Refresh Offers'}</button>
              </div>
              <div style={{marginTop:10}}><label style={{display:'block',fontSize:12,fontWeight:800,color:'#24594d',marginBottom:5}}>Product Category · కస్టమర్ అడిగిన Category</label>
                <select value={selectedOfferCategoryForLead(lead)} disabled={employeeOffersBusy || !employeeOfferCategories.length} onChange={e=>setOfferShareCategoryByLead(v=>({...v,[lead.id]:e.target.value}))} style={{...field,maxWidth:360}}>
                  <option value=''>{employeeOffersBusy ? 'Loading Offer Categories…' : employeeOfferCategories.length ? 'Customer అడిగిన Product Category ఎంచుకోండి' : 'No Active Offer Categories'}</option>
                  {employeeOfferCategories.map(category=><option key={category.toLocaleLowerCase()} value={category}>{category}</option>)}
                </select>
              </div>
              {employeeOffersError&&<div role='alert' style={{marginTop:8,color:'#9b2525',fontSize:12}}>{employeeOffersError}</div>}
              {employeeOffersBusy&&<div style={{marginTop:9,fontSize:12,color:'#47675f'}}>Offers లోడ్ అవుతున్నాయి…</div>}
              {!employeeOffersBusy&&(()=>{
                const chosenCategory=selectedOfferCategoryForLead(lead).trim().toLocaleLowerCase();
                // Show only Admin-saved active/in-date offers in the exact category the customer asked for.
                const matchingOffers=chosenCategory ? employeeOffers.filter(o=>String(o.product_category||'').trim().toLocaleLowerCase()===chosenCategory) : [];
                const matchingProducts=chosenCategory ? employeeCatalogProducts.filter(p=>String(p.category?.category_name||'').trim().toLocaleLowerCase()===chosenCategory) : [];
                return !chosenCategory
                  ? <div style={{marginTop:9,padding:10,background:'#fff',borderRadius:9,color:'#52675f',fontSize:12}}>Customer ఏ Product అడిగారో ఆ Category పై Dropdown‌లో ఎంచుకోండి. Admin Catalog Products మరియు Offers ఇక్కడ కనిపిస్తాయి.</div>
                  : (matchingOffers.length || matchingProducts.length) ? <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(210px,1fr))',gap:9,marginTop:10}}>
                  {matchingProducts.map(product=><article key={`product-${product.id}`} style={{background:'#fff',border:'1px solid #cce9df',borderRadius:10,padding:9}}>
                    {product.photos?.[0]?.image_url && <img src={product.photos[0].image_url} alt={product.product_name} loading='lazy' style={{width:'100%',height:125,objectFit:'contain',background:'#f8fafc',borderRadius:7}}/>}
                    {(product.media||[]).map(media=>media.media_type==='video'?<video key={media.id} src={media.media_url} controls preload='metadata' style={{width:'100%',maxHeight:150,marginTop:6,background:'#111',borderRadius:7}}/>:<img key={media.id} src={media.media_url} alt={media.file_name||product.product_name} loading='lazy' style={{width:'100%',maxHeight:125,objectFit:'contain',marginTop:6,background:'#f8fafc',borderRadius:7}}/>)}
                    <b style={{display:'block',fontSize:13,color:'#174b3e',marginTop:6}}>{product.product_name}</b>
                    <div style={{fontSize:11,color:'#52675f'}}>{product.brand||''} {product.model||''} · {(product.product_type||'new').toUpperCase()}</div>
                    <b style={{display:'block',marginTop:5,color:'#0b8065'}}>₹{Number(product.selling_price||0).toLocaleString('en-IN')}</b>
                    {product.description&&<p style={{fontSize:12,color:'#52675f',whiteSpace:'pre-wrap',margin:'5px 0'}}>{product.description}</p>}
                    {product.warranty_details&&<div style={{fontSize:11,color:'#52675f'}}>Warranty: {product.warranty_details}</div>}
                    <button type='button' onClick={()=>shareCatalogProductMedia(product)} style={{...btn,display:'block',width:'100%',marginTop:8,background:'#16834a'}}>📤 Share Product Photo / Video</button>
                    <button type='button' onClick={()=>shareCatalogProduct(product,phone,customer.full_name||'Customer')} style={{...btn,display:'block',width:'100%',marginTop:6,background:'#0b8065'}}>📱 Open Customer WhatsApp & Send Details</button>
                  </article>)}
                  {matchingOffers.map(offer=><article key={offer.id} style={{background:'#fff',border:'1px solid #cce9df',borderRadius:10,padding:9}}>
                  {offer.poster_url&&<a href={offer.poster_url} target='_blank' rel='noreferrer'><img src={offer.poster_url} alt={`${offer.offer_name} poster`} loading='lazy' style={{width:'100%',height:125,objectFit:'contain',background:'#f8fafc',borderRadius:7}}/></a>}
                  <b style={{display:'block',fontSize:13,color:'#174b3e',marginTop:5}}>{offer.offer_name}</b>
                  <p style={{fontSize:12,color:'#52675f',whiteSpace:'pre-wrap',margin:'5px 0'}}>{offer.offer_details}</p>
                  <div style={{fontSize:10,color:'#64756f',marginBottom:8}}>{offer.product_category||'Other'} · {offer.valid_from} to {offer.valid_to}</div>
                  <button type='button' onClick={()=>shareOfferPosterImage(offer,customer.full_name||'Customer')} style={{...btn,display:'block',width:'100%',background:'#16834a'}}>📤 Direct Share Poster + Description</button>
                  <div style={{marginTop:8}}>
                    <label style={{display:'block',fontSize:11,fontWeight:800,color:'#24594d',marginBottom:4}}>Customer WhatsApp Number</label>
                    <input inputMode='numeric' maxLength={10} placeholder='10 digit mobile number' value={offerSharePhones[offer.id] ?? phoneDigits(phone)} onChange={e=>setOfferSharePhones(v=>({...v,[offer.id]:e.target.value.replace(/\D/g,'').slice(0,10)}))} style={{...field,width:'100%',boxSizing:'border-box'}}/>
                    <button type='button' onClick={()=>shareOfferToPhone(offer,offerSharePhones[offer.id] ?? phoneDigits(phone),customer.full_name||'Customer')} style={{...btn,display:'block',width:'100%',marginTop:6,background:'#0b8065'}}>📱 Open Customer WhatsApp & Send Offer</button>
                    <button type='button' onClick={()=>shareOfferPosterImage(offer,customer.full_name||'Customer')} style={{...btn,display:'block',width:'100%',marginTop:6,background:'#475569'}}>🖼️ Share Poster Image</button>
                  </div>
                </article>)}</div> : <div style={{marginTop:9,padding:10,background:'#fff',borderRadius:9,color:'#667085',fontSize:12}}>ఈ Categoryకి ప్రస్తుతం Employee Visible Product లేదా Active Offer లేదు. Admin Catalogలో ఈ Category Productను Active + Available + Employee Visibleగా ఉంచండి; Offers & Postersలో Offerను Activeగా, సరైన Validity తేదీలతో ఉంచండి. అవి కనిపించిన వెంటనే ప్రతి Card కింద WhatsApp Share బటన్ వస్తుంది.</div>;
              })()}
            </div>}
            <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:11,alignItems:'center',paddingTop:10,borderTop:'1px solid #edf0f4'}}>
              <button type="button" onClick={()=>openCustomerInteractionHistory(f.lead_id)} style={{...btn,background:'#244f91',fontSize:11,padding:'7px 10px',minHeight:30}}>📋 View Full Customer History</button>
              <input type="datetime-local" value={draft} onChange={e=>setRescheduleDrafts(v=>({...v,[f.id]:e.target.value}))} style={{...field,maxWidth:220,fontSize:12,padding:'7px 8px',minHeight:30}} aria-label="Reschedule date and time"/>
              <button type="button" disabled={busy||!draft} onClick={()=>rescheduleFollowup(f)} style={{...btn,background:f.status==='completed'?'#087e70':'#475569',fontSize:11,padding:'7px 10px',minHeight:30}}>↻ Reschedule</button>
              {f.status==='completed'&&<span style={{fontSize:11,color:'#64748b'}}>పాత Follow-up Recordనే Update చేస్తుంది; Duplicate Record సృష్టించదు.</span>}
            </div>
            {String(customerHistoryLeadId)===String(f.lead_id)&&(()=>{
              // The quick text shown on a Follow-up card can come from lead_followups,
              // while the detailed call form writes to lead_contact_attempts. Include
              // both sources so the report does not incorrectly show zero history.
              const historyAttempts=leadContactAttempts(f.lead_id).slice().sort((a,b)=>new Date(a.attempted_at||0)-new Date(b.attempted_at||0));
              const historyFollowups=leadFollowups(f.lead_id).filter(row =>
                [row.customer_response,row.followup_notes].some(value=>value!==null&&value!==undefined&&String(value).trim()!=='')
              );
              const historyItems=[
                ...historyAttempts.map(row=>({kind:'interaction',id:row.id,at:row.attempted_at,row})),
                ...historyFollowups.map(row=>({kind:'followup',id:row.id,at:row.completed_at||row.created_at||row.scheduled_at,row}))
              ].sort((a,b)=>new Date(a.at||0)-new Date(b.at||0));
              const customerName=customerFor(f.lead||leads.find(x=>String(x.id)===String(f.lead_id))||{}).full_name||'Customer';
              const historyValueLabels={
                interested:'Interested',different_product:'Different Product Required',call_later:'Call Later',need_details:'Needs Details / Price',not_interested:'Not Interested',no_response:'No Response',
                hot:'Hot',warm:'Warm',cold:'Cold',immediate:'Immediately',within_week:'Within 1 Week',within_month:'Within 1 Month',later:'After 1 Month',undecided:'Not Decided',
                yes:'Yes',no:'No',maybe:'Need Details',not_sent:'Not Sent',sent:'Sent',requested:'Customer Requested',
                call_again:'Call Again',whatsapp_details:'Send WhatsApp Details',send_quotation:'Send Quotation',home_visit:'Home Visit',product_demo:'Product Demo',finance_explain:'Explain Finance',exchange_valuation:'Exchange Valuation',no_followup:'No Further Follow-up',
                price_high:'Price High',finance_issue:'Finance Issue',family_approval:'Family Approval',competitor_price:'Other Shop Price',stock_check:'Stock Availability',purchase_postponed:'Purchase Postponed',no_requirement:'No Requirement',product_unavailable:'Product Unavailable',other:'Other',
                connected:'Connected',not_answered:'Not Answered',busy:'Busy',switched_off:'Switched Off',whatsapp_replied:'WhatsApp Replied',no_reply:'No Reply',pending:'Pending',completed:'Completed'
              };
              const showHistoryValue=value=>{
                if(value===null||value===undefined||String(value).trim()==='') return '—';
                if(typeof value==='boolean') return value?'Yes':'No';
                const raw=String(value).trim();
                return historyValueLabels[raw]||raw.replaceAll('_',' ').replace(/\\b\\w/g,ch=>ch.toUpperCase());
              };
              const historyFields=[
                ['Customer Response','customer_response'],['Interest Level','interest_level'],['Required Product','required_product'],['Brand / Model','required_brand_model'],['Approx. Budget','budget'],['Purchase Plan','purchase_timeline'],['Finance Required','finance_required'],['Finance Provider','finance_provider'],['Exchange Required','exchange_required'],['Old Product Details','exchange_product_details'],['Quotation Status','quotation_status'],['Offer Shared','offer_shared'],['Home Visit','home_visit_required'],['Product Demo','demo_required'],['Next Action','next_action'],['Objection / Delay Reason','objection_reason'],['Lost Reason','lost_reason'],['Additional Remarks','remarks']
              ];
              return createPortal(<div role="dialog" aria-modal="true" aria-label="Full customer interaction history" style={{position:'fixed',inset:0,zIndex:2147483000,background:'rgba(15,23,42,.68)',display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden',overscrollBehavior:'contain',padding:'16px 12px',isolation:'isolate'}} onClick={()=>setCustomerHistoryLeadId('')}>
                <section style={{width:'min(760px,100%)',maxHeight:'calc(100dvh - 32px)',overflowY:'auto',overscrollBehavior:'contain',position:'relative',zIndex:1,background:'#f7f9fc',borderRadius:14,boxShadow:'0 20px 55px rgba(0,0,0,.28)',padding:14,margin:'auto'}} onClick={e=>e.stopPropagation()}>
                  <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}>
                    <div><div style={{fontSize:10,fontWeight:900,letterSpacing:1.3,color:'#5473a6'}}>DIGI KART DIGITALS · CUSTOMER REPORT</div><h2 style={{margin:'4px 0',fontSize:18,color:'#12356f'}}>📋 {customerName} — Interaction History</h2><div style={{fontSize:12,color:'#64748b'}}>Lead ID: {f.lead_id} · మొత్తం సేవ్ చేసిన సంభాషణ / Follow-up రికార్డులు: {historyItems.length}</div></div>
                    <button type="button" onClick={()=>setCustomerHistoryLeadId('')} style={{...btn,background:'#e2e8f0',color:'#263b5e',fontSize:11,padding:'7px 10px'}}>✕ Close</button>
                  </div>
                  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:7,marginTop:10}}>
                    <div style={{background:'#fff',border:'1px solid #dbe5f3',borderRadius:11,padding:11}}><div style={{fontSize:10,color:'#64748b',fontWeight:800}}>TOTAL INTERACTIONS</div><b style={{fontSize:22,color:'#174b91'}}>{historyItems.length}</b></div>
                    <div style={{background:'#fff',border:'1px solid #dbe5f3',borderRadius:11,padding:11}}><div style={{fontSize:10,color:'#64748b',fontWeight:800}}>LATEST CONTACT</div><b style={{fontSize:13,color:'#263b5e'}}>{historyItems.length?new Date(historyItems[historyItems.length-1].at).toLocaleString('en-IN'):'No record'}</b></div>
                  </div>
                  {historyItems.length>0&&(()=>{
                    const latestInteraction=[...historyItems].reverse().find(item=>item.kind==='interaction');
                    const latestDetail=latestInteraction?interactionForAttempt(latestInteraction.id)||{}:{};
                    const highlights=[
                      ['చివరి Customer Response',latestDetail.customer_response],
                      ['ప్రస్తుతం కావాల్సిన Product',latestDetail.required_product],
                      ['Brand / Model',latestDetail.required_brand_model],
                      ['Budget',latestDetail.budget],
                      ['Purchase Plan',latestDetail.purchase_timeline],
                      ['Next Action',latestDetail.next_action],
                      ['Objection / Delay',latestDetail.objection_reason||latestDetail.lost_reason]
                    ].filter(([,value])=>value!==null&&value!==undefined&&String(value).trim()!=='');
                    return highlights.length?<section style={{marginTop:10,padding:11,background:'#eaf7f2',border:'1px solid #b9e3d3',borderRadius:11}}>
                      <b style={{display:'block',fontSize:12,color:'#17634d',marginBottom:8}}>🧭 Latest Customer Position — తదుపరి కాల్‌కు ముందు చూడండి</b>
                      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:6}}>
                        {highlights.map(([label,value])=><div key={label} style={{background:'#fff',borderRadius:8,padding:8}}>
                          <div style={{fontSize:9,fontWeight:850,color:'#648176'}}>{label}</div>
                          <div style={{fontSize:11,fontWeight:750,color:'#174b3e',marginTop:3}}>{showHistoryValue(value)}</div>
                        </div>)}
                      </div>
                    </section>:null;
                  })()}
                  {!historyItems.length?<div style={{marginTop:14,padding:18,textAlign:'center',background:'#fff',borderRadius:12,color:'#64748b'}}>ఈ కస్టమర్‌తో ఇప్పటివరకు వివరాలతో కూడిన Call / WhatsApp / Follow-up రికార్డులు సేవ్ కాలేదు.</div>:<div style={{display:'grid',gap:9,marginTop:10}}>{historyItems.map((item,index)=>{
                    const attempt=item.kind==='interaction'?item.row:null;
                    const followup=item.kind==='followup'?item.row:null;
                    const detail=attempt?(interactionForAttempt(attempt.id)||{}):{};
                    const proof=attempt?proofForAttempt(attempt.id):null;
                    const fields=attempt?[
                      ['Contact Type',attempt.contact_method==='whatsapp'?'WhatsApp':'Phone Call'],
                      ['Contact Result',attempt.contact_result],
                      ...historyFields.map(([label,key])=>[label,detail[key]])
                    ].filter(([,value])=>value!==null&&value!==undefined&&String(value).trim()!==''):[
                      ['Customer Response',followup?.customer_response],['Follow-up Notes',followup?.followup_notes],
                      ['Status',followup?.status],['Scheduled For',followup?.scheduled_at],
                      ['Next Action',followup?.next_action],['Remarks',followup?.remarks]
                    ].filter(([,value])=>value!==null&&value!==undefined&&String(value).trim()!=='');
                    return <article key={`${item.kind}-${item.id}`} style={{background:'#fff',border:'1px solid #dbe5f3',borderLeft:'4px solid #3975bd',borderRadius:10,padding:10}}>
                      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}><b style={{color:'#12356f'}}>{item.kind==='interaction'?`Interaction ${index+1} · ${attempt.contact_method==='whatsapp'?'WhatsApp':'Phone Call'}`:`Follow-up Record ${index+1}`}</b><span style={{fontSize:11,fontWeight:800,color:'#475467',background:'#eef3fb',padding:'5px 8px',borderRadius:20}}>{item.at?new Date(item.at).toLocaleString('en-IN'):'Date not recorded'}</span></div>
                      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:6,marginTop:8}}>
                        {attempt&&<div style={{background:'#f8fafc',borderRadius:8,padding:7}}><div style={{fontSize:9,color:'#64748b',fontWeight:800}}>CONTACT RESULT</div><b style={{fontSize:12,color:'#263b5e'}}>{showHistoryValue(attempt.contact_result)}</b></div>}
                        {fields.map(([label,value])=><div key={label} style={{background:'#f8fafc',borderRadius:8,padding:7}}><div style={{fontSize:9,color:'#64748b',fontWeight:800}}>{label.toUpperCase()}</div><div style={{fontSize:11,color:'#263b5e',fontWeight:650,marginTop:3,whiteSpace:'pre-wrap'}}>{typeof value==='boolean'?(value?'Yes':'No'):showHistoryValue(value)}</div></div>)}
                        {attempt?.notes&&<div style={{gridColumn:'1/-1',background:'#fffaf0',border:'1px solid #f3e4bd',borderRadius:8,padding:10}}><div style={{fontSize:10,color:'#946200',fontWeight:800}}>CALL NOTES / EMPLOYEE REMARKS</div><div style={{fontSize:12,color:'#5b4630',whiteSpace:'pre-wrap',marginTop:3}}>{attempt.notes}</div></div>}
                      </div>
                      {proof&&<div style={{marginTop:9,padding:9,background:'#f0f7ff',borderRadius:8,fontSize:12}}><b>📎 Call Proof:</b> {customerHistoryProofLoading?'Loading proof…':customerHistoryProofUrls[attempt.id]?<a href={customerHistoryProofUrls[attempt.id]} target="_blank" rel="noreferrer" style={{color:'#1759a6',fontWeight:800}}>View attached screenshot</a>:'Proof attached (preview link unavailable)'} <span style={{color:'#64748b'}}>· Admin Review: {showHistoryValue(proof.admin_review_status||'pending')}</span></div>}
                    </article>;
                  })}</div>}
                  <div style={{marginTop:14,padding:12,background:'#eaf2ff',borderRadius:10,color:'#244b7d',fontSize:12}}>తదుపరి కాల్‌కు ముందు ప్రతి Interactionలోని Customer Opinion, Interest Level, Budget, Objection మరియు Next Action పరిశీలించండి. ఈ రిపోర్ట్‌లో సేవ్ చేసిన వివరాలే చూపబడతాయి.</div>
                  <div style={{display:'flex',justifyContent:'flex-end',marginTop:14}}><button type="button" onClick={()=>setCustomerHistoryLeadId('')} style={{...btn,background:'#244f91',fontSize:11,padding:'7px 11px'}}>Close Report</button></div>
                </section>
              </div>, document.body);
            })()}
          </article>;
        };
        return <section style={{...panel,padding:18,background:'linear-gradient(145deg,#f7faff,#eef3fb)',border:'1px solid #dbe5f3',borderRadius:20}}>
          <style>{`@keyframes dkPulseUrgent{0%,100%{opacity:1;box-shadow:0 0 0 0 #b4231840}50%{opacity:.62;box-shadow:0 0 0 5px #b4231800}}.dk-overdue-pulse{animation:dkPulseUrgent 1.25s infinite}@media(prefers-reduced-motion:reduce){.dk-overdue-pulse{animation:none}}`}</style>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap',marginBottom:15}}>
            <div><div style={{fontSize:11,fontWeight:900,letterSpacing:1.6,color:'#5473a6'}}>DIGI KART DIGITALS · SALES TEAM</div><h2 style={{margin:'4px 0',color:'#102d61'}}>Follow-up Control Center</h2><div style={{fontSize:13,color:'#667085'}}>ప్రతి Customer Follow-upను సమయానికి పూర్తి చేయండి</div></div>
            <button type="button" onClick={loadData} disabled={busy} style={{...btn,background:'#102d61'}}>↻ Refresh</button>
          </div>
          <style>{`
            .dk-followup-filter-panel{min-width:0;width:100%;box-sizing:border-box}
            .dk-followup-filter-panel *{box-sizing:border-box}
            .dk-followup-search-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:9px;align-items:center}
            .dk-followup-drawer-backdrop{position:fixed;inset:0;z-index:9999;background:#071a36a8;display:flex;justify-content:flex-end}
            .dk-followup-drawer{width:min(420px,92vw);height:100%;background:#fff;box-shadow:-12px 0 35px #071a3630;display:flex;flex-direction:column;overflow:hidden}
            .dk-followup-drawer-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:18px;border-bottom:1px solid #e5eaf2}
            .dk-followup-drawer-body{padding:16px;display:grid;gap:15px;overflow-y:auto;flex:1}
            .dk-followup-drawer-body input,.dk-followup-drawer-body select{width:100%;max-width:100%;min-width:0;box-sizing:border-box}
            .dk-followup-date-card{min-width:0;padding:12px;border-radius:10px}
            .dk-followup-drawer-foot{display:flex;gap:10px;padding:14px 16px calc(14px + env(safe-area-inset-bottom));border-top:1px solid #e5eaf2;background:#fff}
            .dk-followup-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
            .dk-followup-actions>*{max-width:100%;min-width:0}
            @media(max-width:600px){
              .dk-followup-search-row{grid-template-columns:minmax(0,1fr) auto;gap:7px}
              .dk-followup-filter-toggle{padding:10px 11px!important;font-size:12px}
              .dk-followup-drawer{width:min(390px,94vw)}
              .dk-followup-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
              .dk-followup-actions button,.dk-followup-actions a{width:100%;min-width:0;text-align:center;justify-content:center;padding:11px 8px!important;font-size:13px;white-space:normal}
              .dk-followup-actions .dk-followup-wide{grid-column:1/-1}
            }
          `}</style>
          <section className="dk-followup-filter-panel" style={{margin:'14px 0 12px',padding:12,background:'#fff',border:'1px solid #dce5f2',borderRadius:14}}>
            <div className="dk-followup-search-row">
              <input type='search' value={followupSearch} onChange={e=>setFollowupSearch(e.target.value)} placeholder='Search mobile / customer / Lead ID' aria-label='Search follow-ups by customer mobile, name or lead ID' style={{...field,width:'100%',minHeight:46,margin:0}}/>
              <button type='button' className="dk-followup-filter-toggle" onClick={()=>setFollowupFiltersOpen(true)} style={{...btn,background:'#173d75',minHeight:46,whiteSpace:'nowrap'}}>☷ Filters {([followupCategoryFilter!=='all',!!followupBrandModelFilter,!!followupCreatedFrom,!!followupCreatedTo,!!followupDueFrom,!!followupDueTo].filter(Boolean).length>0)&&<span style={{marginLeft:4,background:'#fff',color:'#173d75',borderRadius:20,padding:'1px 6px'}}>{[followupCategoryFilter!=='all',!!followupBrandModelFilter,!!followupCreatedFrom,!!followupCreatedTo,!!followupDueFrom,!!followupDueTo].filter(Boolean).length}</span>}</button>
            </div>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap',marginTop:9}}>
              <div style={{fontSize:12,color:'#52627a'}}>Matching Follow-ups: <b>{filteredFollowups.length}</b> / {followups.length}</div>
              <button type='button' onClick={clearFollowupFilters} style={{...btn,background:'#64748b',padding:'7px 11px'}}>Clear All</button>
            </div>
          </section>
          {followupFiltersOpen&&<div className="dk-followup-drawer-backdrop" onClick={()=>setFollowupFiltersOpen(false)}>
            <aside className="dk-followup-drawer" role="dialog" aria-modal="true" aria-label="Follow-up filters" onClick={e=>e.stopPropagation()}>
              <div className="dk-followup-drawer-head">
                <div><b style={{fontSize:18,color:'#17366f'}}>🔎 Follow-up Filters</b><div style={{fontSize:12,color:'#667085',marginTop:3}}>అవసరమైన Filter మాత్రమే ఎంచుకోండి</div></div>
                <button type="button" aria-label="Close filters" onClick={()=>setFollowupFiltersOpen(false)} style={{border:0,borderRadius:9,padding:'8px 12px',background:'#eef2f7',fontSize:20,cursor:'pointer'}}>×</button>
              </div>
              <div className="dk-followup-drawer-body">
                <div><label style={{display:'block',fontSize:12,color:'#52627a',marginBottom:5}}>Product Category</label><select value={followupCategoryFilter} onChange={e=>setFollowupCategoryFilter(e.target.value)} style={{...field,width:'100%'}}><option value='all'>All Categories</option>{[...new Set(leads.map(x=>String(x.product_category||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b)).map(category=><option key={category} value={category}>{category}</option>)}</select></div>
                <div><label style={{display:'block',fontSize:12,color:'#52627a',marginBottom:5}}>Brand / Model</label><input value={followupBrandModelFilter} onChange={e=>setFollowupBrandModelFilter(e.target.value)} placeholder='Enter Brand or Model' style={{...field,width:'100%'}}/></div>
                <div className="dk-followup-date-card" style={{background:'#f5f8ff',border:'1px solid #dbe7fb'}}>
                  <b style={{fontSize:13,color:'#174b91'}}>Created Date · నమోదు చేసిన తేదీ</b>
                  <label style={{display:'block',fontSize:11,color:'#667085',margin:'9px 0 4px'}}>From</label><input type='date' value={followupCreatedFrom} onChange={e=>setFollowupCreatedFrom(e.target.value)} style={{...field,width:'100%',background:'#fff',height:46,minHeight:46}}/>
                  <label style={{display:'block',fontSize:11,color:'#667085',margin:'9px 0 4px'}}>To</label><input type='date' value={followupCreatedTo} onChange={e=>setFollowupCreatedTo(e.target.value)} style={{...field,width:'100%',background:'#fff',height:46,minHeight:46}}/>
                </div>
                <div className="dk-followup-date-card" style={{background:'#f0fdfa',border:'1px solid #c8eee6'}}>
                  <b style={{fontSize:13,color:'#087e70'}}>Follow-up Due Date · చేయాల్సిన తేదీ</b>
                  <label style={{display:'block',fontSize:11,color:'#667085',margin:'9px 0 4px'}}>From</label><input type='date' value={followupDueFrom} onChange={e=>setFollowupDueFrom(e.target.value)} style={{...field,width:'100%',background:'#fff',height:46,minHeight:46}}/>
                  <label style={{display:'block',fontSize:11,color:'#667085',margin:'9px 0 4px'}}>To</label><input type='date' value={followupDueTo} onChange={e=>setFollowupDueTo(e.target.value)} style={{...field,width:'100%',background:'#fff',height:46,minHeight:46}}/>
                </div>
              </div>
              <div className="dk-followup-drawer-foot">
                <button type='button' onClick={clearFollowupFilters} style={{...btn,background:'#64748b',flex:1}}>Reset</button>
                <button type='button' onClick={()=>setFollowupFiltersOpen(false)} style={{...btn,background:'#173d75',flex:1}}>Apply Filters</button>
              </div>
            </aside>
          </div>}
          <ExistingCustomerClaimPanel onClaimed={loadData} />
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10}}>
            {[['TODAY','today',buckets.today.length,'ఈరోజు చేయాల్సినవి','#173d75'],['OVERDUE','overdue',buckets.overdue.length,'సమయం దాటినవి','#8f2630'],['UPCOMING','upcoming',buckets.upcoming.length,'రాబోయే Follow-ups','#24539a']].map(([title,key,count,sub,bg])=><button type="button" key={title} onClick={()=>document.getElementById(`dk-followup-${key}`)?.scrollIntoView({behavior:'smooth',block:'start'})} aria-label={`${title} Follow-ups కు వెళ్లండి`} style={{background:bg,color:'#fff',padding:15,border:0,borderRadius:15,boxShadow:'0 5px 16px #102d6115',cursor:'pointer',textAlign:'left',width:'100%'}}><div style={{fontSize:11,fontWeight:900,letterSpacing:1}}>{title}</div><div style={{fontSize:30,fontWeight:900,lineHeight:1.25,marginTop:5}}>{count}</div><div style={{fontSize:11,opacity:.88}}>{sub}</div></button>)}
            <button type="button" onClick={()=>document.getElementById('dk-followup-not-interested')?.scrollIntoView({behavior:'smooth',block:'start'})} aria-label="Not Interested Leads కు వెళ్లండి" style={{background:'#a12626',color:'#fff',padding:15,border:0,borderRadius:15,boxShadow:'0 5px 16px #102d6115',cursor:'pointer',textAlign:'left',width:'100%'}}><div style={{fontSize:11,fontWeight:900,letterSpacing:1}}>NOT INTERESTED</div><div style={{fontSize:30,fontWeight:900,lineHeight:1.25,marginTop:5}}>{leads.filter(lead=>isNotInterestedLead(lead)&&!hasActiveSaleForLead(lead.id)).length}</div><div style={{fontSize:11,opacity:.9}}>Undo చేయడానికి ఇక్కడ చూడండి</div></button>
          </div>
          {[
            ['overdue','🔴 URGENT · OVERDUE FOLLOW-UPS',buckets.overdue],
            ['today','🟠 TODAY’S FOLLOW-UPS',buckets.today],
            ['upcoming','🔵 UPCOMING FOLLOW-UPS',buckets.upcoming]
          ].map(([key,title,items])=><section id={`dk-followup-${key}`} key={key} style={{marginTop:18,scrollMarginTop:18}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}><h3 style={{margin:0,color:key==='overdue'?'#a12626':'#17366f',fontSize:15}}>{title}</h3><b style={{fontSize:13,color:'#667085'}}>{groupedBuckets[key].length} Customers · {items.length} Leads</b></div>
            {groupedBuckets[key].map(group => {
              const grouped = group.items.length > 1;
              const firstLead = leads.find(x=>x.id===group.items[0]?.lead_id);
              const groupCustomer = firstLead ? customerFor(firstLead) : group.customer || {};
              const groupPhone = group.mobile || phoneDigits(groupCustomer?.mobile_number || '');
              if (!grouped) return renderFollowup(group.items[0]);
              const groupPalette = ['#19365b','#49305f','#174f4b','#5b3b25'];
              const groupColor = groupPalette[Math.abs(String(group.key).split('').reduce((n,ch)=>n+ch.charCodeAt(0),0)) % groupPalette.length];
              return <section key={group.key} style={{marginTop:12,padding:12,borderRadius:17,background:groupColor,border:'1px solid #ffffff35',boxShadow:'0 7px 20px #102d6125'}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',padding:'3px 3px 10px'}}>
                  <div style={{minWidth:0}}>
                    <div style={{fontSize:16,fontWeight:900,color:'#fff',overflowWrap:'anywhere'}}>👤 {groupCustomer?.full_name || 'Same Customer'}</div>
                    <div style={{fontSize:12,fontWeight:650,color:'#e2e8f0',marginTop:3}}>☎ {groupPhone || 'Mobile unavailable'} · {group.items.length} Related Leads</div>
                  </div>
                  <span style={{fontSize:11,fontWeight:900,color:groupColor,background:'#fff',borderRadius:999,padding:'7px 10px'}}>SAME CUSTOMER</span>
                </div>
                {groupPhone&&<div style={{display:'flex',gap:7,flexWrap:'wrap',padding:'0 3px 9px'}}>
                  <a href={`tel:${phoneDigits(groupPhone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call Customer</a>
                  <a href={whatsappHref(groupPhone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp Customer</a>
                </div>}
                <div style={{display:'grid',gap:8}}>
                  {group.items.map((item,index)=><div key={item.id} style={{position:'relative',background:index%2===0?'#f8fafc':'#eef2f7',borderRadius:12,padding:3,overflow:'hidden'}}>
                    <div style={{position:'absolute',right:12,top:4,fontSize:46,fontWeight:950,lineHeight:1,color:groupColor,opacity:.13,pointerEvents:'none',zIndex:0}}>{String(index+1).padStart(2,'0')}</div>
                    <div style={{position:'relative',zIndex:1}}>{renderFollowup(item,{index:index+1,total:group.items.length})}</div>
                  </div>)}
                </div>
              </section>;
            })}
            {!items.length&&<div style={{marginTop:9,padding:16,borderRadius:12,background:'#fff',border:'1px dashed #d5deeb',color:'#7b8799',fontSize:13}}>ఈ విభాగంలో Follow-ups లేవు.</div>}
          </section>)}
          {(() => {
            const notInterestedLeads = leads.filter(lead => isNotInterestedLead(lead) && !hasActiveSaleForLead(lead.id));
            return <section id="dk-followup-not-interested" style={{marginTop:18,scrollMarginTop:18}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                <h3 style={{margin:0,color:'#b42318',fontSize:15}}>👎 NOT INTERESTED LEADS</h3>
                <b style={{fontSize:13,color:'#667085'}}>{notInterestedLeads.length}</b>
              </div>
              {notInterestedLeads.map(lead => {
                const customer = customerFor(lead) || {};
                return <article key={lead.id} style={{marginTop:10,padding:14,background:'#fff',border:'1px solid #f2c5c5',borderLeft:'5px solid #b42318',borderRadius:13}}>
                  <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap',alignItems:'flex-start'}}>
                    <div style={{minWidth:220,flex:'1 1 240px'}}><b style={{color:'#17366f'}}>{customer.full_name || 'Customer'} · {lead.lead_code || 'Lead'}</b>
                      <div style={{fontSize:12,color:'#667085',marginTop:4}}>{lead.product_category || 'Product'} · {lead.product_brand_model || ''} · {customer.mobile_number || 'Mobile unavailable'}</div>
                      <div style={{fontSize:12,color:'#52627a',marginTop:5}}>Lead Date: {lead.created_at ? new Date(lead.created_at).toLocaleDateString('en-IN') : '—'}</div>
                      <span style={{display:'inline-block',marginTop:7,padding:'5px 9px',borderRadius:20,background:'#fee2e2',color:'#b42318',fontSize:11,fontWeight:850}}>NOT INTERESTED</span>
                    </div>
                  </div>
                  {lead.original_lead_owner_id===employeeId && isNotInterestedLead(lead)
                    ? <button type="button" disabled={busy} onClick={()=>undoLeadStatus(lead)} style={{...btn,background:'#1557c0',marginTop:11,width:'100%'}}>↶ Undo Not Interested · తిరిగి Active Follow-up చేయండి</button>
                    : <div style={{fontSize:11,color:'#7b8799',marginTop:8}}>Undo చేయడానికి Original Lead Owner‌ను సంప్రదించండి.</div>}
                </article>;
              })}
              {!notInterestedLeads.length&&<div style={{marginTop:9,padding:16,borderRadius:12,background:'#fff',border:'1px dashed #d5deeb',color:'#7b8799',fontSize:13}}>Not Interested Leads లేవు.</div>}
            </section>;
          })()}
          <div style={{marginTop:20,padding:14,borderRadius:13,background:'#fff',border:'1px solid #dce5f2'}}>
            <b style={{color:'#17366f'}}>+ Manual Follow-up Schedule</b>
            <form onSubmit={createFollowup} style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',gap:10,marginTop:10}}>
              <select required value={followForm.lead_id} onChange={e=>setFollowForm({...followForm,lead_id:e.target.value})} style={field}><option value="">Lead ఎంచుకోండి</option>{leads.map(l=><option key={l.id} value={l.id}>{l.lead_code} · {customerFor(l)?.full_name||l.product_category}</option>)}</select>
              <input required type="datetime-local" value={followForm.scheduled_at} onChange={e=>setFollowForm({...followForm,scheduled_at:e.target.value})} style={field}/>
              <input value={followForm.response} onChange={e=>setFollowForm({...followForm,response:e.target.value})} style={field} placeholder="Customer Response (optional)"/>
              <input value={followForm.notes} onChange={e=>setFollowForm({...followForm,notes:e.target.value})} style={field} placeholder="Notes (optional)"/>
              <button disabled={busy} style={{...btn,background:'#173d75'}}>Save Follow-up</button>
            </form>
          </div>
        </section>;
      })()}
      {active==='sales' && canSales && <form onSubmit={createSale} style={panel}>
        <h3>Sale Entry – Multiple Products</h3>
        <section style={{marginBottom:16,padding:14,border:'1px solid #bfdbfe',background:'#eff6ff',borderRadius:13}}>
          <div style={{fontWeight:850,color:'#17366f',marginBottom:8}}>1. Customer Search · ముందుగా Mobile Number ద్వారా వెతకండి</div>
          <input type="search" inputMode="search" value={saleCustomerSearch} onChange={e=>{setSaleCustomerSearch(e.target.value);setSaleLeadId('');}} placeholder="Customer Mobile Number / Name / Lead ID Search" aria-label="Search customer by mobile number, name or lead ID" style={{...field,minHeight:50,border:'2px solid #2563eb',background:'#fff',fontSize:15,fontWeight:650}} />
          <div style={{fontSize:12,color:'#52627a',margin:'7px 0 10px'}}>Matching Leads: {filteredSaleLeads.length}{saleHistorySearching?' · పాత Leads వెతుకుతున్నాం...':''}. ఇతర ఉద్యోగులు నమోదు చేసిన Leads కూడా ఇక్కడ కనిపిస్తాయి; సరైన Product Lead ఎంచుకోండి.</div>
          {saleHistoryError && <div role="alert" style={{marginBottom:9,padding:9,borderRadius:8,background:'#fff1f2',color:'#9f1239',fontSize:12}}>{saleHistoryError}</div>}
          <div>{label('Select Customer / Converted Lead *')}<select required value={saleLeadId} onChange={e=>{const nextId=e.target.value;setSaleLeadId(nextId);const nextLead=saleEntryLeads.find(lead=>lead.id===nextId);const nextCustomer=nextLead?(customerFor(nextLead)||{}):{};setSaleItems(items=>items.map((item,i)=>{const leadCategory=String(nextLead?.product_category||'').trim();const category=officialProductCategories.find(x=>x.toLowerCase()===leadCategory.toLowerCase())||'';const linkedProduct=matchLeadProductToMaster(nextLead);return {...item,...(i===0?{category,product:linkedProduct?.product_name||'',product_master_id:linkedProduct?.id||'',brand:linkedProduct?.brand||'',model:linkedProduct?.model||''}:{}),...(item.installation?{contact:nextCustomer.mobile_number||'',installation_address:nextCustomer.address||''}:{})};}));}} style={field}><option value="">Customer & Lead ఎంచుకోండి</option>{filteredSaleLeads.map(l=>{const c=customerFor(l)||{};const owner=leadOwnersById[l.original_lead_owner_id];return <option key={l.id} value={l.id}>{c.full_name||'Customer'} · {c.mobile_number||'No Mobile'} · {l.lead_code} · {l.product_category} · Owner: {owner?.full_name||l.original_lead_owner_name||'Owner details unavailable'}{l.product_brand_model?' · '+l.product_brand_model:''}</option>})}</select></div>
          {selectedSaleLead && (() => { const saleCustomer = customerFor(selectedSaleLead) || {}; const owner = selectedSaleLeadOwner; return <div style={{marginTop:10,padding:14,background:'linear-gradient(135deg,#ffffff 0%,#eff6ff 55%,#f0fdf4 100%)',border:'1px solid #93c5fd',borderRadius:14,boxShadow:'0 8px 22px #1d4ed814'}}>
            <div style={{display:'flex',alignItems:'center',gap:14,marginBottom:13}}>
              {saleCustomer.photo_signed_url ? <img src={saleCustomer.photo_signed_url} alt={`${saleCustomer.full_name || 'Customer'} profile`} loading="lazy" style={{width:72,height:72,flex:'0 0 72px',borderRadius:16,objectFit:'cover',border:'2px solid #d7b66d',background:'#eef3fb'}} onError={e=>{e.currentTarget.style.display='none';}}/> : <div aria-label="Customer photo not available" style={{width:72,height:72,flex:'0 0 72px',borderRadius:16,display:'grid',placeItems:'center',background:'linear-gradient(145deg,#102d61,#2467b8)',color:'#f4d58a',fontSize:32,border:'2px solid #d7b66d'}}>👤</div>}
              <div style={{minWidth:0,flex:1}}><div style={{fontSize:10,fontWeight:900,letterSpacing:1,color:'#2563eb'}}>SELECTED CUSTOMER & LEAD</div><b style={{fontSize:17,color:'#102d61'}}>{saleCustomer.full_name||'Customer'}</b><div style={{fontSize:13,color:'#52627a',marginTop:4}}>Mobile: {saleCustomer.mobile_number||'—'} · Lead: {selectedSaleLead.lead_code}</div><div style={{fontSize:13,color:'#52627a',marginTop:3}}>Product Interest: {selectedSaleLead.product_category} · {selectedSaleLead.product_brand_model||'Model not specified'}</div></div>
            </div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:9}}>
              <div style={{background:'#fff',border:'1px solid #bfdbfe',borderRadius:10,padding:11}}><div style={{fontSize:10,fontWeight:900,color:'#1d4ed8',letterSpacing:.7}}>ORIGINAL LEAD OWNER</div><div style={{fontWeight:850,color:'#12356f',marginTop:5}}>{owner?.full_name||'Owner details unavailable'}</div><div style={{fontSize:11,color:'#64748b',marginTop:3}}>Employee ID: {owner?.employee_code||'—'}</div></div>
              <div style={{background:'#fff',border:'1px solid #bbf7d0',borderRadius:10,padding:11}}><div style={{fontSize:10,fontWeight:900,color:'#15803d',letterSpacing:.7}}>SALE CLOSER</div><div style={{fontWeight:850,color:'#14532d',marginTop:5}}>{profile?.full_name||'Logged-in Employee'}</div><div style={{fontSize:11,color:'#64748b',marginTop:3}}>Employee ID: {profile?.employee_code||'—'}</div></div>
              <div style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:10,padding:11}}><div style={{fontSize:10,fontWeight:900,color:'#475569',letterSpacing:.7}}>LEAD DETAILS</div><div style={{fontWeight:800,color:'#334155',marginTop:5}}>{selectedSaleLead.lead_source||'Source not recorded'}</div><div style={{fontSize:11,color:'#64748b',marginTop:3}}>Created: {selectedSaleLead.created_at?new Date(selectedSaleLead.created_at).toLocaleDateString('en-IN'):'—'} · Status: {selectedSaleLead.status||'—'}</div></div>
            </div>
            <div style={{marginTop:10,padding:'9px 11px',borderRadius:9,background:'#fff7ed',border:'1px solid #fed7aa',fontSize:12,color:'#9a3412',lineHeight:1.5}}>Sale Save చేసినప్పుడు Original Lead Owner వివరాలు అలాగే ఉంటాయి. Sale Closer‌గా ప్రస్తుతం Login అయిన Employee నమోదు అవుతారు. Incentive Split ప్రస్తుత Database నియమాల ప్రకారమే లెక్కించబడుతుంది.</div>
          </div>; })()}
          {!filteredSaleLeads.length && saleCustomerSearch.trim() && <div style={{marginTop:9,padding:10,background:'#fff7ed',border:'1px solid #fed7aa',borderRadius:9,color:'#9a3412',fontSize:13}}>ఈ Search కి సంబంధించిన Lead దొరకలేదు. ప్రస్తుతం Sale Save చేయడానికి Converted Lead తప్పనిసరి. Walk-in / Lead లేని Customer Sale కోసం Database RPC లో Customer-based Sale support విడిగా జోడించాలి; Duplicate Customer సృష్టించవద్దు.</div>}
        </section>
        <div style={{fontWeight:850,color:'#17366f',marginBottom:10}}>2. Sale Products</div>
        {officialProductsError && <div role='alert' style={{marginBottom:10,padding:10,borderRadius:8,background:'#fff4e5',color:'#8a4b08',fontSize:13}}>{officialProductsError} <button type='button' onClick={loadActiveProductMaster} style={{...btn,marginLeft:8}}>↻ Refresh Products</button></div>}
        {saleItems.map((item,index)=><section key={index} style={{border:'1px solid #d8e0eb',borderRadius:12,padding:14,marginBottom:14,background:'#fbfcfe'}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}><h4 style={{margin:'0 0 10px'}}>Product {index+1} {index===0?'(Lead Product)':'(Additional Product)'}</h4>{saleItems.length>1&&<button type="button" onClick={()=>removeSaleItem(index)} style={{...btn,background:'#b42318',padding:'7px 10px'}}>Remove Item</button>}</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}>
            <div>{label('Category *')}<select required value={item.category} disabled={officialProductsLoading || !officialProductCategories.length} onChange={e=>{const category=e.target.value;const first=saleProductsForCategory(category)[0];updateSaleItem(index,{category,product:first?.product_name||'',product_master_id:first?.id||'',brand:first?.brand||'',model:first?.model||''});}} style={field}><option value=''>{officialProductsLoading?'Loading Admin Products…':'Select Admin Product Category'}</option>{officialProductCategories.map(category=><option key={category} value={category}>{category}</option>)}</select></div>
            <div>{label('Product Name *')}<select required value={item.product_master_id||''} disabled={officialProductsLoading || !saleProductsForCategory(item.category).length} onChange={e=>chooseSaleProduct(index,e.target.value)} style={field}><option value=''>Select Product from Admin Master</option>{saleProductsForCategory(item.category).map(product=><option key={product.id} value={product.id}>{product.product_name}{product.brand?' · '+product.brand:''}{product.model?' · '+product.model:''}</option>)}</select></div>
            <div>{label('Brand')}<input value={item.brand} onChange={e=>updateSaleItem(index,{brand:e.target.value})} style={field}/></div>
            <div>{label('Model')}<input value={item.model} onChange={e=>updateSaleItem(index,{model:e.target.value})} style={field}/></div>
            <div>{label('Quantity *')}<input type="number" min="1" required value={item.quantity} onChange={e=>updateSaleItem(index,{quantity:e.target.value})} style={field}/></div>
            <div>{label('Unit Price *')}<input type="number" min="0" step="0.01" required value={item.unit_price} onChange={e=>updateSaleItem(index,{unit_price:e.target.value})} style={field}/></div>
            <div>{label('Down Payment')}<input type="number" min="0" step="0.01" value={item.down_payment} onChange={e=>updateSaleItem(index,{down_payment:e.target.value})} style={field}/></div>
          </div>
          <div style={{display:'flex',gap:18,flexWrap:'wrap',margin:'13px 0'}}><label><input type="checkbox" checked={item.installation} onChange={e=>toggleSaleItemInstallation(index,e.target.checked)}/> Installation Required</label><label><input type="checkbox" checked={item.exchange} onChange={e=>updateSaleItem(index,{exchange:e.target.checked,old_received:false})}/> Old Product Exchange?</label><label style={{fontWeight:800,color:'#087e8b'}}><input type="checkbox" checked={item.wifi_required} onChange={e=>updateSaleItem(index,{wifi_required:e.target.checked})}/> 📶 WiFi Required?</label></div>
          {item.installation&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10,marginBottom:12}}>
            <div>{label('Service Center Company *')}<select required value={item.service_center_id} onChange={e=>{const center=serviceCenters.find(x=>x.id===e.target.value);updateSaleItem(index,{service_center_id:e.target.value,service_center_name:center?.company_name||'',service_center_phone:center?.phone_number||''});}} style={field}><option value=''>Service Center ఎంచుకోండి</option>{serviceCenters.map(center=><option key={center.id} value={center.id}>{center.company_name}</option>)}</select></div>
            <div>{label('Service Center Phone *')}<input required type='tel' inputMode='tel' maxLength={15} value={item.service_center_phone} onChange={e=>updateSaleItem(index,{service_center_phone:e.target.value.replace(/[^0-9+]/g,'').slice(0,15)})} placeholder='Default Number · మార్చుకోవచ్చు' style={field}/></div>
            <div>{label('Serial Number')}<input value={item.serial} onChange={e=>updateSaleItem(index,{serial:e.target.value})} style={field}/></div><div>{label('Order Reference')}<input value={item.order_ref} onChange={e=>updateSaleItem(index,{order_ref:e.target.value})} style={field}/></div><div>{label('Customer Contact *')}<input required value={item.contact} onChange={e=>updateSaleItem(index,{contact:e.target.value})} style={field}/></div><div style={{gridColumn:'1/-1'}}>{label('Installation Address *')}<textarea required value={item.installation_address} onChange={e=>updateSaleItem(index,{installation_address:e.target.value})} style={{...field,minHeight:60}}/></div></div>}
          {item.exchange&&<section style={{background:'#fff9ed',border:'1px solid #f1d6a8',borderRadius:9,padding:12,marginTop:10}}><h4 style={{margin:'0 0 10px'}}>Old Product Exchange Details</h4><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}><div>{label('Old Product Name *')}<input required value={item.old_product_name} onChange={e=>updateSaleItem(index,{old_product_name:e.target.value})} style={field}/></div><div>{label('Brand / Model *')}<input required value={item.old_brand_model} onChange={e=>updateSaleItem(index,{old_brand_model:e.target.value})} style={field}/></div><div>{label('Product Condition *')}<select required value={item.old_condition} onChange={e=>updateSaleItem(index,{old_condition:e.target.value})} style={field}><option value="">Condition ఎంచుకోండి</option><option value="working">Working</option><option value="minor_issue">Minor Issue</option><option value="not_working">Not Working</option><option value="damaged">Damaged</option><option value="other">Other</option></select></div><div style={{gridColumn:'1/-1'}}>{label('Description / Remarks *')}<textarea required value={item.old_description} onChange={e=>updateSaleItem(index,{old_description:e.target.value})} style={{...field,minHeight:60}}/></div></div><div style={{marginTop:10}}><label><input type="checkbox" checked={item.old_received} onChange={e=>updateSaleItem(index,{old_received:e.target.checked})}/> Old Product Received at Sale Time</label>{!item.old_received&&<div style={{marginTop:8}}>{label('Follow-up Due Date (optional)')}<input type="datetime-local" value={item.exchange_due_at} onChange={e=>updateSaleItem(index,{exchange_due_at:e.target.value})} style={field}/></div>}</div></section>}

          {item.wifi_required&&<section style={{background:'linear-gradient(135deg,#ecfeff,#f0fdfa)',border:'1px solid #67e8f9',borderRadius:12,padding:13,marginTop:10}}>
            <h4 style={{margin:'0 0 10px',color:'#0e7490'}}>📶 WiFi Provider & Installation Details</h4>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}>
              <div>{label('WiFi Provider *')}<select required value={item.wifi_provider} onChange={e=>updateSaleItem(index,{wifi_provider:e.target.value})} style={field}><option value=''>Provider ఎంచుకోండి</option><option value='jio'>Jio</option><option value='airtel'>Airtel</option><option value='local'>Local Provider</option></select></div>
              <div>{label('Provider Name')}<input value={item.wifi_provider_name} onChange={e=>updateSaleItem(index,{wifi_provider_name:e.target.value})} placeholder='Provider / Contact Person పేరు' style={field}/></div>
              <div>{label('Provider Phone Number *')}<input type='tel' inputMode='numeric' maxLength={10} required value={item.wifi_provider_phone} onChange={e=>updateSaleItem(index,{wifi_provider_phone:e.target.value.replace(/\D/g,'').slice(0,10)})} placeholder='10-digit mobile number' style={field}/></div>
              <div>{label('WiFi Price (₹)')}<input type='number' min='0' step='0.01' value={item.wifi_price} onChange={e=>updateSaleItem(index,{wifi_price:e.target.value})} placeholder='Provider చెప్పిన ధర' style={field}/></div>
              <div style={{gridColumn:'1/-1'}}>{label('Customer WhatsApp Location Link')}<input type='url' value={item.wifi_location_url} onChange={e=>updateSaleItem(index,{wifi_location_url:e.target.value})} placeholder='WhatsApp location link paste చేయండి' style={field}/></div>
              <div style={{gridColumn:'1/-1'}}>{label('WiFi Comments / Provider Discussion')}<textarea value={item.wifi_remarks} onChange={e=>updateSaleItem(index,{wifi_remarks:e.target.value})} placeholder='Providerతో మాట్లాడిన వివరాలు, availability, plan...' style={{...field,minHeight:65}}/></div>
            </div>
            <div style={{fontSize:11,color:'#0e7490',marginTop:8}}>WiFi Query ప్రత్యేకంగా Pendingగా ట్రాక్ అవుతుంది. Providerతో తదుపరి చర్చలను WiFi Follow-up Historyలో ఎన్నిసార్లయినా నమోదు చేయవచ్చు.</div>
          </section>}
          <div style={{marginTop:10}}>{label('Product Remarks')}<input value={item.remarks} onChange={e=>updateSaleItem(index,{remarks:e.target.value})} style={field}/></div>
        </section>)}
        <div style={{display:'flex',gap:10,flexWrap:'wrap'}}><button type="button" onClick={addSaleItem} disabled={busy} style={{...btn,background:'#176b43'}}>+ Add Item</button><button type="submit" disabled={busy} style={btn}>{busy?'Saving...':'Save Complete Sale'}</button></div>
      </form>}

      {active==='wifi' && <section style={{...panel,marginTop:16,border:'1px solid #a5f3fc',background:'linear-gradient(145deg,#f0fdff,#ffffff)',borderRadius:16}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}>
          <div><div style={{fontSize:11,fontWeight:900,color:'#0e7490',letterSpacing:1}}>DIGI KART DIGITALS · WIFI DESK</div><h3 style={{margin:'5px 0',color:'#164e63'}}>📶 WiFi Installation & Provider Follow-ups</h3><div style={{fontSize:12,color:'#64748b'}}>Provider discussion, customer location, quoted price మరియు ప్రతి Follow-up History</div></div>
          <button type='button' disabled={busy} onClick={loadData} style={{...btn,background:'#0e7490'}}>↻ Refresh</button>
        </div>
        <details open style={{marginTop:14,padding:14,background:'#fff',border:'1px solid #bae6fd',borderRadius:13}}>
          <summary style={{cursor:'pointer',fontWeight:900,color:'#155e75'}}>＋ Direct WiFi Service Entry · Sale లేకుండానే Customer నమోదు</summary>
          <form onSubmit={createDirectWifiBooking} style={{marginTop:12}}>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:9}}>
              <div>{label('Customer Mobile Number *')}<input required type='tel' inputMode='numeric' maxLength={10} value={wifiDirectForm.mobile} onChange={e=>{setWifiDirectForm(v=>({...v,mobile:e.target.value.replace(/\D/g,'').slice(0,10)}));setWifiDirectLookup(null);}} style={field} placeholder='10-digit mobile'/></div>
              <div style={{display:'flex',alignItems:'end'}}><button type='button' disabled={wifiDirectBusy||!wifiDirectForm.mobile} onClick={lookupDirectWifiCustomer} style={{...btn,background:'#155e75',width:'100%'}}>Check Customer / Duplicate</button></div>
              <div>{label('Customer Name *')}<input required value={wifiDirectForm.name} onChange={e=>setWifiDirectForm(v=>({...v,name:e.target.value}))} style={field}/></div>
              <div>{label('Customer Address')}<input value={wifiDirectForm.address} onChange={e=>setWifiDirectForm(v=>({...v,address:e.target.value}))} style={field}/></div>
              <div>{label('WiFi Provider *')}<select required value={wifiDirectForm.provider} onChange={e=>setWifiDirectForm(v=>({...v,provider:e.target.value}))} style={field}><option value=''>Select Provider</option><option value='jio'>Jio</option><option value='airtel'>Airtel</option><option value='local'>Local Provider</option></select></div>
              <div>{label('Provider Name')}<input value={wifiDirectForm.provider_name} onChange={e=>setWifiDirectForm(v=>({...v,provider_name:e.target.value}))} style={field}/></div>
              <div>{label('Provider Phone Number *')}<input required type='tel' inputMode='numeric' maxLength={10} value={wifiDirectForm.provider_phone} onChange={e=>setWifiDirectForm(v=>({...v,provider_phone:e.target.value.replace(/\D/g,'').slice(0,10)}))} style={field}/></div>
              <div>{label('Quoted Price (₹)')}<input type='number' min='0' step='0.01' value={wifiDirectForm.quoted_price} onChange={e=>setWifiDirectForm(v=>({...v,quoted_price:e.target.value}))} style={field}/></div>
              <div style={{gridColumn:'1/-1'}}>{label('Customer WhatsApp Location Link')}<input type='url' value={wifiDirectForm.location_url} onChange={e=>setWifiDirectForm(v=>({...v,location_url:e.target.value}))} style={field}/></div>
              <div style={{gridColumn:'1/-1'}}>{label('Initial Service Notes')}<textarea value={wifiDirectForm.remarks} onChange={e=>setWifiDirectForm(v=>({...v,remarks:e.target.value}))} style={{...field,minHeight:55}}/></div>
            </div>
            {wifiDirectLookup?.existing?.length>0 && <div style={{marginTop:10,padding:11,border:'1px solid #fbbf24',background:'#fffbeb',borderRadius:10,color:'#92400e',fontSize:12}}>
              <b>Duplicate Booking గుర్తించబడింది.</b> ఈ Customer‌కు ఇప్పటికే WiFi Booking ఉంది. కొత్త Direct Booking సృష్టించలేరు. రెండో Connection కావాలంటే క్రింది Existing Bookingలో Admin Approval Request పంపండి.
            </div>}
            <button type='submit' disabled={busy||!wifiDirectLookup||(wifiDirectLookup.existing||[]).length>0} style={{...btn,background:'#0e7490',marginTop:10}}>＋ Save Direct WiFi Booking</button>
          </form>
        </details>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(125px,1fr))',gap:9,margin:'12px 0'}}>
          {[['TOTAL',wifiRequests.length,'#155e75'],['PENDING',wifiRequests.filter(x=>x.status==='pending').length,'#b7791f'],['INSTALLED',wifiRequests.filter(x=>x.status==='installed').length,'#16803c'],['CLOSED',wifiRequests.filter(x=>x.status==='closed'||x.status==='not_required').length,'#64748b']].map(([k,v,c])=><div key={k} style={{background:c,color:'#fff',padding:11,borderRadius:10}}><div style={{fontSize:10,fontWeight:850}}>{k}</div><b style={{fontSize:23}}>{v}</b></div>)}
        </div>
        {[...wifiRequests].sort((a,b)=>(a.status==='pending'?0:1)-(b.status==='pending'?0:1)||new Date(b.created_at)-new Date(a.created_at)).map(request=>{
          const draft=wifiDraftFor(request.id);
          const requestLead=leads.find(x=>x.id===request.lead_id);
          const customer=requestLead ? customerFor(requestLead) : (Array.isArray(request.customer)?request.customer[0]:request.customer||{});
          const history=[...(request.followups||[])].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
          return <article key={request.id} style={{background:'#fff',border:'1px solid #ccecf1',borderRadius:13,padding:13,marginTop:11,boxShadow:'0 4px 14px #0e749010'}}>
            <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}>
              <div><b style={{color:'#164e63'}}>{customer.full_name||'Customer'} · {customer.mobile_number||'Mobile unavailable'}</b><div style={{fontSize:12,color:'#64748b',marginTop:4}}>{request.sale_id?'Sale-linked Booking':'Direct Service Booking'} · {request.sale_item_id?'Sale Item: '+request.sale_item_id:'No Sale Link'} · Provider: {request.provider?.toUpperCase()||'—'} {request.provider_name?`· ${request.provider_name}`:''} · Provider Phone: {request.provider_phone||'—'}</div><div style={{fontSize:12,color:'#64748b'}}>Claim: {request.assigned_to===employeeId?'మీరు Claim చేశారు':request.assigned_to?'ఇతర ఉద్యోగి Claim చేశారు':'ఇంకా Claim కాలేదు'}</div><div style={{fontSize:12,color:'#64748b'}}>Quoted Price: {request.quoted_price==null?'Not recorded':`₹${request.quoted_price}`} · Follow-ups: {history.length}</div>{request.provider_phone&&<a href={`tel:${phoneDigits(request.provider_phone)}`} style={{display:'inline-block',fontSize:12,color:'#16803c',marginTop:5}}>Call Provider · {request.provider_phone}</a>} {request.location_url&&<a href={request.location_url} target='_blank' rel='noreferrer' style={{fontSize:12,color:'#0e7490'}}>Open Customer Location ↗</a>}</div>
              <span style={{alignSelf:'flex-start',padding:'6px 10px',borderRadius:99,fontSize:11,fontWeight:900,background:request.status==='installed'?'#dcfce7':request.status==='pending'?'#fef3c7':'#edf2f7',color:request.status==='installed'?'#166534':request.status==='pending'?'#92400e':'#475467'}}>{String(request.status||'pending').toUpperCase()}</span>
            </div>
            {request.status==='pending'&&!request.assigned_to&&<button type='button' disabled={busy} onClick={()=>claimWifiRequest(request)} style={{...btn,background:'#176b43',marginTop:10}}>✓ Claim This WiFi Booking</button>}
            {request.remarks&&<div style={{marginTop:8,padding:9,background:'#f0fdfa',borderRadius:8,fontSize:12,color:'#475569'}}>Initial Notes: {request.remarks}</div>}
            <details style={{marginTop:10}}><summary style={{cursor:'pointer',fontSize:12,fontWeight:850,color:'#0e7490'}}>＋ Add Provider Follow-up / Update</summary>
              <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:9,marginTop:10}}>
                <div>{label('Provider')}<select value={draft.provider} onChange={e=>setWifiFollowupDrafts(v=>({...v,[request.id]:{...wifiDraftFor(request.id),provider:e.target.value}}))} style={field}><option value=''>Keep Current</option><option value='jio'>Jio</option><option value='airtel'>Airtel</option><option value='local'>Local Provider</option></select></div>
                <div>{label('Provider Name')}<input value={draft.provider_name} onChange={e=>setWifiFollowupDrafts(v=>({...v,[request.id]:{...wifiDraftFor(request.id),provider_name:e.target.value}}))} style={field}/></div>
                <div>{label('Provider Phone')}<input type='tel' inputMode='numeric' maxLength={10} value={draft.provider_phone} onChange={e=>setWifiFollowupDrafts(v=>({...v,[request.id]:{...wifiDraftFor(request.id),provider_phone:e.target.value.replace(/\D/g,'').slice(0,10)}}))} style={field}/></div>
                <div>{label('Latest WiFi Price (₹)')}<input type='number' min='0' step='0.01' value={draft.quoted_price} onChange={e=>setWifiFollowupDrafts(v=>({...v,[request.id]:{...wifiDraftFor(request.id),quoted_price:e.target.value}}))} style={field}/></div>
                <div style={{gridColumn:'1/-1'}}>{label('Customer WhatsApp Location Link')}<input type='url' value={draft.location_url} onChange={e=>setWifiFollowupDrafts(v=>({...v,[request.id]:{...wifiDraftFor(request.id),location_url:e.target.value}}))} style={field}/></div>
                <div>{label('Installation Status')}<select value={draft.installation_status} onChange={e=>setWifiFollowupDrafts(v=>({...v,[request.id]:{...wifiDraftFor(request.id),installation_status:e.target.value}}))} style={field}><option value='pending'>Pending / Provider Discussion</option><option value='installed'>Installed Successfully</option><option value='closed'>Query Closed – Not Installed</option></select></div>
                <div>{label('Next Follow-up Date & Time')}<input type='datetime-local' value={draft.next_followup_at} onChange={e=>setWifiFollowupDrafts(v=>({...v,[request.id]:{...wifiDraftFor(request.id),next_followup_at:e.target.value}}))} style={field}/></div>
                <div style={{gridColumn:'1/-1'}}>{label('Follow-up Comments *')}<textarea value={draft.comments} onChange={e=>setWifiFollowupDrafts(v=>({...v,[request.id]:{...wifiDraftFor(request.id),comments:e.target.value}}))} placeholder='Providerతో ఎప్పుడు మాట్లాడారు? ధర / Coverage / Installation తేదీ / Customer response...' style={{...field,minHeight:65}}/></div>
              </div>
              <button type='button' disabled={busy} onClick={()=>saveWifiFollowup(request)} style={{...btn,background:'linear-gradient(90deg,#0e7490,#0f9d8a)',marginTop:10}}>✓ Save New Follow-up</button>
            </details>
            {history.length>0&&<details style={{marginTop:10}}><summary style={{cursor:'pointer',fontSize:12,fontWeight:850,color:'#164e63'}}>📋 Full WiFi Follow-up History ({history.length})</summary>{history.map((h,index)=><div key={h.id} style={{padding:'9px 2px',borderTop:'1px solid #e6f3f5',fontSize:12,color:'#475569'}}><b>{new Date(h.created_at).toLocaleString('en-IN')}</b> · {String(h.installation_status||'pending').toUpperCase()}<div>Provider: {h.provider?.toUpperCase()||'—'} {h.provider_name||''} · Phone: {h.provider_phone||request.provider_phone||'—'} · Price: {h.quoted_price==null?'—':`₹${h.quoted_price}`}</div>{h.comments&&<div style={{whiteSpace:'pre-wrap'}}>Notes: {h.comments}</div>}{h.location_url&&<a href={h.location_url} target='_blank' rel='noreferrer' style={{color:'#0e7490'}}>Customer Location ↗</a>}{h.next_followup_at&&<div>Next Follow-up: {new Date(h.next_followup_at).toLocaleString('en-IN')}</div>}</div>)}</details>}
            {request.status==='pending'&&<div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:10}}><button type='button' disabled={busy} onClick={()=>updateWifiRequestStatus(request,'installed')} style={{...btn,background:'#16803c'}}>✓ Mark Installed</button><button type='button' disabled={busy} onClick={()=>requestWifiClose(request)} style={{...btn,background:'#64748b'}}>Request Admin Approval to Close</button></div>}
            {request.status==='installed'&&<button type='button' disabled={busy} onClick={()=>requestSecondWifiConnection(request)} style={{...btn,background:'#7c3aed',marginTop:10}}>＋ Request Second WiFi Connection (Admin Approval)</button>}
          </article>;
        })}
        {!wifiRequests.length&&<div style={{padding:14,marginTop:10,borderRadius:10,background:'#fff',color:'#64748b',fontSize:13}}>ఇంకా WiFi Requests లేవు. Sale Entryలో WiFi Required ఎంచుకుని Sale Save చేసిన తర్వాత ఇక్కడ కనిపిస్తాయి.</div>}
      </section>}

      {active==='service' && canService && <section style={{...panel,padding:20,background:'#f8faff',border:'1px solid #dbe5f3',borderRadius:18}}>
        <div style={{display:'flex',justifyContent:'space-between',gap:10,alignItems:'center',flexWrap:'wrap'}}><div><div style={{fontSize:11,fontWeight:850,letterSpacing:1.2,color:'#b1842d'}}>DIGI KART DIGITALS · SERVICE & REPAIR DESK</div><h2 style={{margin:'5px 0',color:'#102d61'}}>Service / Repair Complaints</h2><div style={{fontSize:13,color:'#667085'}}>Digi Kartలో అమ్మినవి మరియు బయట కొనుగోలు చేసిన వస్తువుల Complaints ఇక్కడ నమోదు చేయండి.</div></div><button type="button" onClick={loadData} style={btn}>↻ Refresh</button></div>
        <form onSubmit={createServiceComplaint} style={{background:'#fff',padding:15,border:'1px solid #dbe5f3',borderRadius:13,marginTop:14}}><h3 style={{margin:'0 0 12px',color:'#173d75'}}>＋ New Complaint Entry</h3><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}>
          <div><label style={{display:'block',fontSize:12,fontWeight:750,marginBottom:4}}>Mobile Number * · ముందుగా Search చేయండి</label><div style={{display:'flex',gap:7}}><input inputMode='numeric' maxLength={10} value={serviceComplaintDraft.mobile_number} onChange={e=>{setServiceComplaintDraft(v=>({...v,mobile_number:e.target.value.replace(/\D/g,'').slice(0,10),customer_name:'',address:''}));setServiceCustomerLookup(null);}} placeholder='10 digit mobile number' style={{...field,minWidth:0,flex:1}}/><button type='button' disabled={serviceCustomerSearching} onClick={searchServiceCustomer} style={{...btn,whiteSpace:'nowrap',background:'#174b91'}}>{serviceCustomerSearching?'Searching…':'Search'}</button></div>{serviceCustomerLookup&&<div style={{fontSize:11,fontWeight:800,marginTop:5,color:serviceCustomerLookup.status==='existing'?'#16803c':'#a15c00'}}>{serviceCustomerLookup.status==='existing'?'✓ Existing Customer · Customer Master Name / Address Read Only · Same Customer ID is reused':'＋ New Customer · Enter new customer details below; Customer record will be created on Save'}</div>}{!serviceCustomerLookup&&<small style={{display:'block',marginTop:5,color:'#667085'}}>Search చేసిన తర్వాత మాత్రమే Customer వివరాల ఫీల్డ్స్ కనిపిస్తాయి.</small>}</div>
          {serviceCustomerLookup && <>
            {[['Customer Name *','customer_name'],['Address','address']].map(([labelText,key])=><div key={key}><label style={{display:'block',fontSize:12,fontWeight:750,marginBottom:4}}>{labelText}{serviceCustomerLookup.status==='existing'?' · Customer Master':''}</label><input value={serviceComplaintDraft[key]} readOnly={serviceCustomerLookup.status==='existing'} onChange={e=>setServiceComplaintDraft(v=>({...v,[key]:e.target.value}))} style={{...field,background:serviceCustomerLookup.status==='existing'?'#f1f5f9':'#fff',cursor:serviceCustomerLookup.status==='existing'?'not-allowed':'text'}}/></div>)}
            {[['Brand','brand'],['Model','model'],['Serial Number','serial_number']].map(([labelText,key])=><div key={key}><label style={{display:'block',fontSize:12,fontWeight:750,marginBottom:4}}>{labelText}</label><input value={serviceComplaintDraft[key]} onChange={e=>setServiceComplaintDraft(v=>({...v,[key]:e.target.value}))} style={field}/></div>)}
          </>}
          <div><label style={{fontSize:12,fontWeight:750}}>Product Category *</label><select value={serviceComplaintDraft.product_category} onChange={e=>setServiceComplaintDraft(v=>({...v,product_category:e.target.value}))} style={field}>{['TV','Refrigerator','Washing Machine','AC','Cooler','Fan','Microwave Oven','Mixer / Grinder','Geyser','Other'].map(x=><option key={x}>{x}</option>)}</select></div>
          <div><label style={{fontSize:12,fontWeight:750}}>Product Source *</label><select value={serviceComplaintDraft.product_source} onChange={e=>setServiceComplaintDraft(v=>({...v,product_source:e.target.value}))} style={field}><option value="digikart">Digi Kartలో కొనుగోలు</option><option value="outside">బయట కొనుగోలు</option></select></div>
          <div><label style={{fontSize:12,fontWeight:750}}>Purchase Date</label><input type="date" value={serviceComplaintDraft.purchase_date} onChange={e=>setServiceComplaintDraft(v=>({...v,purchase_date:e.target.value}))} style={field}/></div>
          <div><label style={{fontSize:12,fontWeight:750}}>Warranty Status</label><select value={serviceComplaintDraft.warranty_status} onChange={e=>setServiceComplaintDraft(v=>({...v,warranty_status:e.target.value}))} style={field}><option value="unknown">తెలియదు</option><option value="in_warranty">Warrantyలో ఉంది</option><option value="out_of_warranty">Warranty ముగిసింది</option><option value="extended_warranty">Extended Warranty</option></select></div>
          <div><label style={{fontSize:12,fontWeight:750}}>Service Provider / Service Centre *</label><select required value={serviceComplaintDraft.service_center_id||''} onChange={e=>{const center=serviceCenters.find(x=>x.id===e.target.value);setServiceComplaintDraft(v=>({...v,service_center_id:e.target.value,service_center_name:center?.company_name||'',service_center_phone:center?.phone_number||''}));}} style={field}><option value=''>Service Provider ఎంచుకోండి</option>{serviceCenters.map(center=><option key={center.id} value={center.id}>{center.company_name}</option>)}<option value='other'>Other / Not Listed</option></select></div>
          <div><label style={{fontSize:12,fontWeight:750}}>Service Centre Name *</label><input required value={serviceComplaintDraft.service_center_name||''} onChange={e=>setServiceComplaintDraft(v=>({...v,service_center_name:e.target.value,service_center_id:v.service_center_id==='other'?'other':v.service_center_id}))} style={field} placeholder='Selected provider name'/></div>
          <div><label style={{fontSize:12,fontWeight:750}}>Service Centre Phone *</label><input required type='tel' inputMode='tel' maxLength={15} value={serviceComplaintDraft.service_center_phone||''} onChange={e=>setServiceComplaintDraft(v=>({...v,service_center_phone:e.target.value.replace(/[^0-9+]/g,'').slice(0,15)}))} style={field} placeholder='Default number · మార్చుకోవచ్చు'/></div>
          <div style={{gridColumn:'1/-1'}}><label style={{fontSize:12,fontWeight:750}}>Complaint Details *</label><textarea rows={3} value={serviceComplaintDraft.complaint_details} onChange={e=>setServiceComplaintDraft(v=>({...v,complaint_details:e.target.value}))} style={{...field,minHeight:75}} placeholder="ఏ సమస్య వచ్చింది? ఎప్పుడు మొదలైంది?"/></div>
        </div><div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:12}}><button disabled={serviceComplaintBusy} style={{...btn,background:'#174a8b'}}>{serviceComplaintBusy?'Saving…':'Save New Complaint'}</button><button type="button" disabled={serviceComplaintBusy} onClick={()=>{if(window.confirm('New Complaintలో నమోదు చేసిన అన్ని వివరాలను Clear చేయాలా?')){const empty=createEmptyServiceComplaintDraft();setServiceComplaintDraft(empty);setServiceCustomerLookup(null);try{window.localStorage.removeItem(`${serviceDraftStorageKey}_new`);}catch{}setNotice('New Complaint Form ఖాళీ చేయబడింది.');}}} style={{...btn,background:'#b42318'}}>✕ Clear Form</button></div></form>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:9,margin:'14px 0'}}><input value={serviceComplaintSearch} onChange={e=>setServiceComplaintSearch(e.target.value)} placeholder="Search Complaint ID / Customer / Mobile / Product" style={field}/><select value={serviceComplaintStatus} onChange={e=>setServiceComplaintStatus(e.target.value)} style={field}><option value="all">All Statuses</option>{['pending','in_progress','waiting_parts','completed','cancelled'].map(x=><option key={x} value={x}>{x.replaceAll('_',' ').toUpperCase()}</option>)}</select></div>
        {serviceComplaints.filter(c=>{const q=serviceComplaintSearch.toLowerCase();return (!q||[c.complaint_code,c.customer_name,c.mobile_number,c.product_category,c.brand,c.model].join(' ').toLowerCase().includes(q))&&(serviceComplaintStatus==='all'||c.status===serviceComplaintStatus);}).map(c=>{const d=serviceComplaintFollowupDrafts[c.id]||{service_center_name:c.service_center_name||'',service_center_phone:c.service_center_phone||''};const history=c.followups||[];return <article key={c.id} style={{background:'#fff',border:'1px solid #cbd9ea',borderRadius:14,padding:16,marginTop:12,boxShadow:'0 3px 12px rgba(16,42,80,.06)'}}><div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><div><b style={{color:'#173d75'}}>{c.complaint_code}</b> · <b>{c.customer_name}</b><div style={{fontSize:14,color:'#344054',lineHeight:1.7,marginTop:4}}>{c.mobile_number} · {c.product_category} {c.brand||''} {c.model||''} · {c.product_source==='digikart'?'Digi Kart Purchase':'Outside Purchase'} · Service: {c.service_center_name||'—'} · {c.service_center_phone||'—'}</div><div style={{display:'flex',gap:7,flexWrap:'wrap',marginTop:8}}><a href={`tel:${phoneDigits(c.service_center_phone||'')}`} style={{...btn,background:'#0f766e',textDecoration:'none'}}>📞 Provider Call</a><a href={`tel:${phoneDigits(c.mobile_number||'')}`} style={{...btn,background:'#174b91',textDecoration:'none'}}>📞 Customer Call</a><button type="button" onClick={()=>openServiceComplaintWhatsApp(c)} style={{...btn,background:'#16803c'}}>WhatsApp Status</button>{c.status!=='completed'&&c.status!=='cancelled'&&<button type="button" disabled={serviceComplaintBusy} onClick={()=>completeServiceComplaint(c)} style={{...btn,background:'#16803c'}}>✓ Complete Complaint</button>}</div></div><b style={{color:c.status==='completed'?'#16803c':'#a15c00'}}>{String(c.status).replaceAll('_',' ').toUpperCase()}</b></div><section style={{marginTop:12,padding:13,background:'#f8fbff',border:'1px solid #d7e5f5',borderRadius:11}}><div style={{fontSize:15,fontWeight:850,color:'#173d75',marginBottom:8}}>📋 ప్రస్తుత Complaint Report · Customer సమస్య</div><div style={{fontSize:16,lineHeight:1.8,color:'#172b4d',whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontWeight:550}}>{String(c.complaint_details||'వివరాలు నమోదు కాలేదు').trim()}</div><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:8,marginTop:12}}><div style={{fontSize:14,lineHeight:1.6}}><b>Product:</b> {c.product_category||'—'} · {c.brand||'Brand లేదు'} · {c.model||'Model లేదు'}</div><div style={{fontSize:14,lineHeight:1.6}}><b>Purchase:</b> {c.product_source==='digikart'?'Digi Kartలో కొనుగోలు':'బయట కొనుగోలు'} · <b>Warranty:</b> {({unknown:'తెలియదు',in_warranty:'Warrantyలో ఉంది',out_of_warranty:'Warranty ముగిసింది',extended_warranty:'Extended Warranty'})[c.warranty_status]||c.warranty_status||'—'}</div><div style={{fontSize:14,lineHeight:1.6}}><b>Serial Number:</b> {c.serial_number||'నమోదు కాలేదు'}</div><div style={{fontSize:14,lineHeight:1.6}}><b>Service Centre:</b> {c.service_center_name||'—'} · {c.service_center_phone||'—'}</div></div></section><div style={{fontSize:13,color:'#475467',lineHeight:1.7,marginTop:9}}><b>నమోదు చేసినవారు:</b> {c.created_by_employee?.full_name||c.created_by||'—'} · <b>నమోదు తేదీ:</b> {new Date(c.created_at).toLocaleString('en-IN')}{c.status==='completed'&&<> · <b>పూర్తి చేసిన తేదీ:</b> {c.completed_at?new Date(c.completed_at).toLocaleString('en-IN'):'—'} · <b>పూర్తి చేసినవారు:</b> {c.completed_by_employee?.full_name||c.completed_by||'—'}</>}</div>{c.status==='completed'&&c.completion_notes&&<div style={{fontSize:14,lineHeight:1.7,marginTop:8,color:'#166534',background:'#f0fdf4',padding:11,borderRadius:8}}><b>పరిష్కార వివరాలు:</b> {c.completion_notes}</div>}<details style={{marginTop:9,border:'1px solid #f1d59a',borderRadius:9,padding:9}}><summary style={{cursor:'pointer',fontWeight:800,color:'#9a5b00'}}>✏️ Edit Complaint · అన్ని వివరాలు</summary>{(()=>{const ed=serviceComplaintEditDrafts[c.id]||c;const set=(k,v)=>setServiceComplaintEditDrafts(x=>({...x,[c.id]:{...(x[c.id]||c),[k]:v}}));return <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:8,marginTop:10}}><input style={field} placeholder="Customer Name" value={ed.customer_name||''} onChange={e=>set('customer_name',e.target.value)}/><input style={field} placeholder="Mobile Number" value={ed.mobile_number||''} onChange={e=>set('mobile_number',e.target.value)}/><input style={field} placeholder="Address" value={ed.address||''} onChange={e=>set('address',e.target.value)}/><select style={field} aria-label="Product Category" value={ed.product_category||'TV'} onChange={e=>set('product_category',e.target.value)}><option value="">Product Category ఎంచుకోండి</option>{['TV','Refrigerator','Washing Machine','AC','Cooler','Fan','Microwave Oven','Mixer / Grinder','Geyser','Other'].map(x=><option key={x} value={x}>{x}</option>)}</select><input style={field} placeholder="Brand" value={ed.brand||''} onChange={e=>set('brand',e.target.value)}/><input style={field} placeholder="Model" value={ed.model||''} onChange={e=>set('model',e.target.value)}/><select style={field} value={ed.product_source||'outside'} onChange={e=>set('product_source',e.target.value)}><option value="digikart">Digi Kart Purchase</option><option value="outside">Outside Purchase</option></select><input style={field} type="date" value={ed.purchase_date||''} onChange={e=>set('purchase_date',e.target.value)}/><select style={field} value={ed.warranty_status||'unknown'} onChange={e=>set('warranty_status',e.target.value)}>{['unknown','in_warranty','out_of_warranty','extended_warranty'].map(x=><option key={x} value={x}>{x}</option>)}</select><input style={field} placeholder="Serial Number" value={ed.serial_number||''} onChange={e=>set('serial_number',e.target.value)}/><input style={field} placeholder="Service Centre Name" value={ed.service_center_name||''} onChange={e=>set('service_center_name',e.target.value)}/><input style={field} placeholder="Service Centre Phone" value={ed.service_center_phone||''} onChange={e=>set('service_center_phone',e.target.value)}/><select style={field} value={ed.status||'pending'} onChange={e=>set('status',e.target.value)}>{['pending','in_progress','waiting_parts','completed','cancelled'].map(x=><option key={x} value={x}>{x}</option>)}</select><input style={field} type="datetime-local" value={ed.next_followup_at?String(ed.next_followup_at).slice(0,16):''} onChange={e=>set('next_followup_at',e.target.value)}/><textarea style={{...field,gridColumn:'1/-1'}} rows={3} placeholder="Complaint Details" value={ed.complaint_details||''} onChange={e=>set('complaint_details',e.target.value)}/><div style={{gridColumn:'1/-1',display:'flex',gap:8}}><button type="button" disabled={serviceComplaintBusy} onClick={()=>updateServiceComplaint(c)} style={btn}>Save Complaint Changes</button><button type="button" onClick={()=>setServiceComplaintEditDrafts(v=>{const n={...v};delete n[c.id];return n;})} style={{...btn,background:'#64748b'}}>Cancel</button></div></div>})()}</details><details style={{marginTop:10}}><summary style={{cursor:'pointer',fontWeight:800,color:'#174a8b'}}>＋ Provider Conversation · Quick Follow-up · Full History ({history.length})</summary><div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:10}}>{[['no_answer','No Answer'],['provider_checking','Provider Checking'],['parts_pending','Parts Pending'],['estimate_pending','Estimate Pending'],['repair_progress','Repair In Progress'],['ready','Repair Ready']].map(([key,title])=><button key={key} type="button" onClick={()=>setServiceQuickFollowup(c,key)} style={{...btn,background:'#e8f0fb',color:'#174a8b',padding:'7px 9px'}}>{title}</button>)}</div><div style={{display:'flex',gap:7,flexWrap:'wrap',marginTop:9}}><a href={`tel:${phoneDigits(d.service_center_phone||c.service_center_phone||'')}`} style={{...btn,background:'#0f766e',textDecoration:'none'}}>📞 Call Provider</a><button type="button" onClick={()=>openServiceComplaintWhatsApp(c,d)} style={{...btn,background:'#16803c'}}>Send Current Update on WhatsApp</button></div><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(175px,1fr))',gap:9,marginTop:10}}>
          <div style={{gridColumn:'1/-1',fontSize:12,color:'#64748b'}}>Provider‌తో మాట్లాడిన ప్రతిసారి Call Result, Notes, Estimate / Parts / Request Number, Next Follow-up నమోదు చేసి Save చేయండి. ప్రతి Save కొత్త History Entryగా ఉంటుంది.</div><select value={d.contact_method||'call'} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],contact_method:e.target.value}}))} style={field}><option value="call">Phone Call</option><option value="visit">Direct Visit</option><option value="whatsapp">WhatsApp</option><option value="service_center">Service Center</option></select>
          <select value={d.call_result||''} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],call_result:e.target.value}}))} style={field}><option value="">Select Call Result</option>{['connected','no_answer','busy','technician_scheduled','request_raised','parts_pending','repaired','other'].map(x=><option key={x} value={x}>{x.replaceAll('_',' ')}</option>)}</select>
          <input placeholder="Service Center Name" value={d.service_center_name||''} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],service_center_name:e.target.value}}))} style={field}/><input placeholder="Service Center Phone" value={d.service_center_phone||''} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],service_center_phone:e.target.value}}))} style={field}/><input placeholder="Service Request Number" value={d.service_request_number||''} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],service_request_number:e.target.value}}))} style={field}/><input type="number" min="0" step="0.01" placeholder="Repair Cost ₹" value={d.repair_cost??''} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],repair_cost:e.target.value}}))} style={field}/><input type="datetime-local" value={d.next_followup_at||''} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],next_followup_at:e.target.value}}))} style={field}/><select value={d.status||c.status} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],status:e.target.value}}))} style={field}>{['pending','in_progress','waiting_parts','completed','cancelled'].map(x=><option key={x} value={x}>{x.replaceAll('_',' ')}</option>)}</select><div style={{gridColumn:'1/-1'}}><textarea rows={3} placeholder="Follow-upలో ఏమి జరిగింది? ఎవరితో మాట్లాడారు?" value={d.notes||''} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],notes:e.target.value}}))} style={{...field,minHeight:70}}/></div><div style={{gridColumn:'1/-1'}}><textarea rows={2} placeholder="Customerకు చెప్పిన Update (optional)" value={d.customer_update||''} onChange={e=>setServiceComplaintFollowupDrafts(v=>({...v,[c.id]:{...v[c.id],customer_update:e.target.value}}))} style={field}/></div></div><div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:9}}><button type="button" disabled={serviceComplaintBusy} onClick={()=>saveServiceComplaintFollowup(c)} style={btn}>Save Follow-up</button><button type="button" disabled={serviceComplaintBusy} onClick={()=>{if(window.confirm('ఈ Complaint Follow-up Formలో టైప్ చేసిన వివరాలను Clear చేయాలా?')){setServiceComplaintFollowupDrafts(v=>{const next={...v};delete next[c.id];return next;});setNotice('ఈ Complaint Follow-up Form ఖాళీ చేయబడింది.');}}} style={{...btn,background:'#b42318'}}>✕ Clear Follow-up</button></div><div style={{marginTop:12}}><b>Complete Follow-up History</b>{history.map(h=><div key={h.id} style={{borderTop:'1px solid #e5eaf2',padding:'9px 0',fontSize:12}}><b>{new Date(h.created_at).toLocaleString('en-IN')}</b> · {h.employee?.full_name||h.employee?.employee_code||h.employee_id||'Employee'} · {String(h.call_result||'').toUpperCase()}<div>{h.notes}</div><div>Service Center: {h.service_center_name||'—'} · Request: {h.service_request_number||'—'} · Cost: {h.repair_cost==null?'—':`₹${h.repair_cost}`}</div><div>Next Follow-up: {h.next_followup_at?new Date(h.next_followup_at).toLocaleString('en-IN'):'—'} · Status After Follow-up: {String(h.status_after||c.status).replaceAll('_',' ')}</div><details style={{marginTop:6}}><summary style={{cursor:'pointer',color:'#9a5b00',fontWeight:800}}>✏️ Edit ఈ Follow-up Entry</summary>{(()=>{const ed=serviceFollowupEditDrafts[h.id]||h;const set=(k,v)=>setServiceFollowupEditDrafts(x=>({...x,[h.id]:{...(x[h.id]||h),[k]:v}}));return <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:7,marginTop:8}}><select style={field} value={ed.contact_method||'call'} onChange={e=>set('contact_method',e.target.value)}>{['call','visit','whatsapp','service_center'].map(x=><option key={x} value={x}>{x}</option>)}</select><select style={field} value={ed.call_result||'update'} onChange={e=>set('call_result',e.target.value)}>{['connected','no_answer','busy','technician_scheduled','request_raised','parts_pending','repaired','other','update'].map(x=><option key={x} value={x}>{x}</option>)}</select><input style={field} placeholder="Service Centre" value={ed.service_center_name||''} onChange={e=>set('service_center_name',e.target.value)}/><input style={field} placeholder="Service Centre Phone" value={ed.service_center_phone||''} onChange={e=>set('service_center_phone',e.target.value)}/><input style={field} placeholder="Request Number" value={ed.service_request_number||''} onChange={e=>set('service_request_number',e.target.value)}/><input style={field} type="number" min="0" step="0.01" placeholder="Repair Cost" value={ed.repair_cost??''} onChange={e=>set('repair_cost',e.target.value)}/><input style={field} type="datetime-local" value={ed.next_followup_at?String(ed.next_followup_at).slice(0,16):''} onChange={e=>set('next_followup_at',e.target.value)}/><select style={field} value={ed.status_after||c.status} onChange={e=>set('status_after',e.target.value)}>{['pending','in_progress','waiting_parts','completed','cancelled'].map(x=><option key={x} value={x}>{x}</option>)}</select><textarea style={{...field,gridColumn:'1/-1'}} rows={2} placeholder="Notes" value={ed.notes||''} onChange={e=>set('notes',e.target.value)}/><textarea style={{...field,gridColumn:'1/-1'}} rows={2} placeholder="Customer Update" value={ed.customer_update||''} onChange={e=>set('customer_update',e.target.value)}/><div style={{gridColumn:'1/-1',display:'flex',gap:8}}><button type="button" disabled={serviceComplaintBusy} style={btn} onClick={()=>updateServiceFollowup(h)}>Update Follow-up</button><button type="button" style={{...btn,background:'#64748b'}} onClick={()=>setServiceFollowupEditDrafts(v=>{const n={...v};delete n[h.id];return n;})}>Cancel</button></div></div>})()}</details></div>)}</div></details></article>;})}
        {!serviceComplaints.length&&<div style={{padding:15,background:'#fff',borderRadius:10,marginTop:10,color:'#667085'}}>ఇంకా Service / Repair Complaints నమోదు కాలేదు.</div>}
      </section>}

      {active==='installations' && canInstall && <section style={{...panel,padding:20}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginBottom:14}}>
          <div>
            <div style={{fontSize:11,fontWeight:850,letterSpacing:1.2,color:'#b1842d'}}>DIGI KART DIGITALS · SERVICE DESK</div>
            <h3 style={{margin:'5px 0',fontSize:22,color:'#102d61'}}>Pending Installation Tasks ({filteredInstallations.length} / {installations.length})</h3>
            <div style={{fontSize:13,color:'#667085'}}>Customer, Mobile, Product, Address, Status మరియు Date ద్వారా వెతకండి</div>
          </div>
          <button type="button" onClick={loadData} disabled={busy} style={btn}>{busy?'Refreshing...':'↻ Refresh'}</button>
        </div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10,marginBottom:14}}>
          {[['TOTAL',installations.length,'#173d75','all'],['PENDING',installations.filter(x=>String(x.status||'').toLowerCase()==='pending').length,'#a15c00','pending'],['IN PROGRESS',installations.filter(x=>String(x.status||'').toLowerCase()==='in_progress').length,'#24539a','in_progress'],['COMPLETED',installations.filter(x=>['completed','done','closed'].includes(String(x.status||'').toLowerCase())).length,'#176b43','completed']].map(([k,v,c,status])=><button type="button" key={k} onClick={()=>{setInstallationStatusFilter(status);document.getElementById('dk-installation-task-list')?.scrollIntoView({behavior:'smooth',block:'start'});}} style={{background:c,color:'#fff',padding:12,borderRadius:11,border:installationStatusFilter===status?'3px solid #fbbf24':'2px solid transparent',cursor:'pointer',textAlign:'center'}} title={`${k} tasks చూపించు`}><div style={{fontSize:10,fontWeight:800,opacity:.85}}>{k} · VIEW</div><div style={{fontSize:22,fontWeight:900,marginTop:3}}>{v}</div></button>)}
        </div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(155px,1fr))',gap:10,marginBottom:14}}>
          <div style={{gridColumn:'span 2',minWidth:0}}>{label('Search Customer / Mobile / Task ID / Product / Address')}<input value={installationSearch} onChange={e=>setInstallationSearch(e.target.value)} placeholder="పేరు, మొబైల్, Task ID, Product లేదా Address" style={field}/></div>
          <div>{label('Status')}<select value={installationStatusFilter} onChange={e=>setInstallationStatusFilter(e.target.value)} style={field}><option value="all">All Statuses</option><option value="pending">Pending</option><option value="in_progress">In Progress</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></div>
          <div>{label('Created From')}<input type="date" value={installationFromDate} onChange={e=>setInstallationFromDate(e.target.value)} style={field}/></div>
          <div>{label('Created To')}<input type="date" value={installationToDate} onChange={e=>setInstallationToDate(e.target.value)} style={field}/></div>
          <div style={{display:'flex',alignItems:'end'}}><button type="button" onClick={()=>{setInstallationSearch('');setInstallationStatusFilter('all');setInstallationFromDate('');setInstallationToDate('');}} style={{...btn,background:'#64748b',width:'100%'}}>Clear Filters</button></div>
        </div>
        <div id='dk-installation-task-list' style={{scrollMarginTop:18}} />
        {filteredInstallations.map(t=>{
          const { item, sale, customer, detail } = installationCustomerAndDetails(t);
          const phone = detail.customer_contact_number || customer.mobile_number || '';
          const address = detail.installation_address || customer.address || '';
          const saved = installationServiceCase(t);
          const history = Array.isArray(saved.followups) ? saved.followups : [];
          const draft = installationServiceDraft(t);
          const open = expandedInstallationId === t.id;
          const servicePhone = draft.service_center_phone || saved.service_center_phone || '';
          const whatsappMessage = installationCustomerWhatsAppText(t);
          return <article key={t.id} style={{padding:15,marginTop:11,border:'1px solid #d7e2f0',borderRadius:14,background:'#fff',boxShadow:open?'0 8px 24px #173d7512':'0 2px 8px #173d7508'}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:12,flexWrap:'wrap'}}>
              <div style={{minWidth:0,flex:'1 1 320px'}}>
                <div style={{display:'flex',gap:9,alignItems:'center',flexWrap:'wrap'}}>
                  <b style={{color:'#102d61',fontSize:15}}>{t.task_code || t.id}</b>
                  <span style={{fontSize:11,fontWeight:850,padding:'4px 9px',borderRadius:20,background:String(t.status).toLowerCase()==='pending'?'#fff3df':String(t.status).toLowerCase()==='in_progress'?'#eaf1ff':'#e7f7ed',color:String(t.status).toLowerCase()==='pending'?'#9a5700':String(t.status).toLowerCase()==='in_progress'?'#24539a':'#176b43'}}>{String(t.status||'pending').replaceAll('_',' ').toUpperCase()}</span>
                  {saved.service_request_number&&<span style={{fontSize:11,fontWeight:800,padding:'4px 8px',borderRadius:18,background:'#e8f7ee',color:'#176b43'}}>Request: {saved.service_request_number}</span>}
                </div>
                <div style={{fontSize:14,fontWeight:850,color:'#344054',marginTop:9}}>🛠️ {item.product_name || item.product_category || 'Installation'} {item.brand || ''} {item.model || ''} {item.quantity ? `× ${item.quantity}` : ''}</div>
                <div style={{fontSize:13,color:'#344054',marginTop:7}}>👤 Customer: <b>{customer.full_name || 'Customer details not linked'}</b></div>
                {phone&&<div style={{fontSize:13,color:'#475467',marginTop:4}}>📱 Customer: {phone}</div>}
                {address&&<div style={{fontSize:13,color:'#475467',marginTop:4}}>📍 Installation Address: <b>{address}</b></div>}
                <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:'5px 12px',marginTop:8,fontSize:12,color:'#475467'}}>
                  <div>Order / Sale: <b>{detail.order_reference || sale.sale_code || '—'}</b></div>
                  <div>Serial Number: <b>{detail.serial_number || '—'}</b></div>
                  <div>IMEI: <b>{detail.imei || '—'}</b></div>
                  <div>Purchase Date: <b>{detail.purchase_date ? new Date(detail.purchase_date).toLocaleDateString('en-IN') : '—'}</b></div>
                </div>
                {detail.remarks&&<div style={{fontSize:12,color:'#475467',marginTop:5}}>Sale Installation Notes: {detail.remarks}</div>}
                <div style={{fontSize:11,color:'#667085',marginTop:7}}>Created: {t.created_at ? new Date(t.created_at).toLocaleString('en-IN') : '—'} {sale.sale_code?` · Sale ${sale.sale_code}`:''}</div>
              </div>
              <div style={{display:'flex',gap:7,flexWrap:'wrap',alignItems:'center'}}>
                {phone&&<a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c',padding:'8px 11px'}}>☎ Customer Call</a>}
                {phone&&<a href={`${whatsappHref(phone)}?text=${encodeURIComponent(whatsappMessage)}`} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e',padding:'8px 11px'}}>WhatsApp Customer</a>}
                {String(t.status||'').toLowerCase()==='pending'&&<button type="button" disabled={busy} onClick={()=>claimInstallation(t.id)} style={{...btn,padding:'9px 13px'}}>{busy?'Please wait...':'Claim Task'}</button>}
                {String(t.status||'').toLowerCase()==='in_progress'&&<span style={{fontSize:11,fontWeight:750,color:'#475467'}}>{t.current_assignee_id===employeeId?'✓ మీరు Claim చేశారు':'ఇప్పటికే Claim అయింది'}</span>}
                <button type="button" onClick={()=>setExpandedInstallationId(open?'':t.id)} style={{...btn,background:open?'#475569':'#173d75',padding:'9px 12px'}}>{open?'Close Service Desk ▲':'Open Installation Desk ▼'}</button>
              </div>
            </div>
            {customer.id&&<button type="button" onClick={()=>openCustomer360FromCustomer(customer)} style={{...btn,background:'#24539a',padding:'7px 11px',marginTop:9}}>👤 Customer Profile</button>}
            {open&&<section style={{marginTop:14,padding:14,borderRadius:12,border:'1px solid #cbdcf0',background:'#f5f9ff'}}>
              <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap',alignItems:'center'}}>
                <div><b style={{color:'#12356f',fontSize:15}}>Installation Service Desk</b><div style={{fontSize:12,color:'#52627a',marginTop:3}}>Service Center‌కు Call చేసి Installation Request Raise చేసిన వివరాలు ఇక్కడ Save చేయండి.</div></div>
                {servicePhone&&<a href={`tel:${phoneDigits(servicePhone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>☎ Call Service Center</a>}
              </div>
              <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',gap:10,marginTop:12}}>
                <div><div style={{fontSize:11,fontWeight:800,color:'#52627a',marginBottom:4}}>Service Center Name *</div><select value={draft.service_center_name||''} onChange={e=>{const selected=serviceCenters.find(x=>x.company_name===e.target.value);updateInstallationServiceDraft(t.id,{service_center_name:e.target.value,service_center_phone:selected?.phone_number||draft.service_center_phone||''});}} style={field}><option value="">Service Center ఎంచుకోండి</option>{draft.service_center_name&&!serviceCenters.some(x=>x.company_name===draft.service_center_name)&&<option value={draft.service_center_name}>{draft.service_center_name} (Saved)</option>}{serviceCenters.map(center=><option key={center.id} value={center.company_name}>{center.company_name}</option>)}</select></div>
                <div><div style={{fontSize:11,fontWeight:800,color:'#52627a',marginBottom:4}}>Service Center Phone *</div><input type="tel" inputMode="numeric" maxLength={15} value={draft.service_center_phone||''} onChange={e=>updateInstallationServiceDraft(t.id,{service_center_phone:e.target.value.replace(/[^0-9+]/g,'').slice(0,15)})} placeholder="Service Center Number" style={field}/></div>
                <div><div style={{fontSize:11,fontWeight:800,color:'#52627a',marginBottom:4}}>Service Request / Complaint No.</div><input value={draft.service_request_number||''} onChange={e=>updateInstallationServiceDraft(t.id,{service_request_number:e.target.value})} placeholder="Service Center ఇచ్చిన Request No." style={field}/></div>
                <div><div style={{fontSize:11,fontWeight:800,color:'#52627a',marginBottom:4}}>Call Result</div><select value={draft.call_result||''} onChange={e=>updateInstallationServiceDraft(t.id,{call_result:e.target.value})} style={field}><option value="">Select Result</option><option value="connected">Connected</option><option value="no_answer">No Answer</option><option value="busy">Busy</option><option value="request_raised">Request Raised</option><option value="technician_scheduled">Technician Scheduled</option><option value="callback_requested">Callback Requested</option><option value="other">Other</option></select></div>
                <div style={{gridColumn:'1/-1'}}><div style={{fontSize:11,fontWeight:800,color:'#52627a',marginBottom:4}}>Installation / Service Description</div><textarea rows={2} value={draft.service_description||''} onChange={e=>updateInstallationServiceDraft(t.id,{service_description:e.target.value})} placeholder="Installation కోసం Service Center అడిగిన వివరాలు, product / order / serial / IMEI confirmation..." style={{...field,minHeight:58}}/></div>
                <div style={{gridColumn:'1/-1'}}><div style={{fontSize:11,fontWeight:800,color:'#52627a',marginBottom:4}}>Call Conversation / Follow-up Notes *</div><textarea rows={3} value={draft.followup_notes||''} onChange={e=>updateInstallationServiceDraft(t.id,{followup_notes:e.target.value})} placeholder="ఎవరితో మాట్లాడారు? వారు ఏమన్నారు? Request number / technician details / pending reason..." style={{...field,minHeight:75}}/></div>
                <div><div style={{fontSize:11,fontWeight:800,color:'#52627a',marginBottom:4}}>Next Follow-up Date & Time</div><input type="datetime-local" value={draft.next_followup_at||''} onChange={e=>updateInstallationServiceDraft(t.id,{next_followup_at:e.target.value})} style={field}/></div>
                <div style={{gridColumn:'span 2',minWidth:0}}><div style={{fontSize:11,fontWeight:800,color:'#52627a',marginBottom:4}}>Customer‌కు WhatsAppలో పంపే Update</div><textarea rows={2} value={draft.customer_update||''} onChange={e=>updateInstallationServiceDraft(t.id,{customer_update:e.target.value})} placeholder="Customer‌కు పంపాల్సిన సులభమైన update..." style={{...field,minHeight:58}}/></div>
              </div>
              <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:11}}>
                <button type="button" disabled={installationServiceBusyId===t.id} onClick={()=>saveInstallationServiceUpdate(t)} style={{...btn,background:'#174a8b'}}>{installationServiceBusyId===t.id?'Saving...':'💾 Save / Update Service Details'}</button>
                {servicePhone&&<a href={`tel:${phoneDigits(servicePhone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>☎ Call Service Center</a>}
                {phone&&<a href={`${whatsappHref(phone)}?text=${encodeURIComponent(whatsappMessage)}`} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>Send Update to Customer WhatsApp</a>}
              </div>
              <div style={{marginTop:14,padding:11,borderRadius:10,background:'#fff',border:'1px solid #dce5f2'}}>
                <b style={{fontSize:13,color:'#173d75'}}>Saved Service Details</b>
                <div style={{fontSize:12,color:'#475467',marginTop:6}}>Service Center: <b>{saved.service_center_name||'Not entered'}</b> · Phone: <b>{saved.service_center_phone||'—'}</b></div>
                <div style={{fontSize:12,color:'#475467',marginTop:4}}>Request Number: <b>{saved.service_request_number||'Not received yet'}</b></div>
                {saved.service_description&&<div style={{fontSize:12,color:'#475467',marginTop:4}}>Description: {saved.service_description}</div>}
                {saved.next_followup_at&&<div style={{fontSize:12,color:'#475467',marginTop:4}}>Next Follow-up: {new Date(saved.next_followup_at).toLocaleString('en-IN')}</div>}
              </div>
              <div style={{marginTop:12}}>
                <b style={{fontSize:13,color:'#173d75'}}>Service Center Call & Follow-up History ({history.length})</b>
                {history.length===0&&<div style={{fontSize:12,color:'#667085',marginTop:6}}>ఇంకా Follow-up History లేదు. మొదటి Call వివరాలు Save చేయండి.</div>}
                {history.map((h,index)=><div key={h.id||index} style={{padding:'10px 2px',borderTop:'1px solid #dce5f2',marginTop:7,fontSize:12,color:'#475467'}}>
                  <div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><b>{new Date(h.created_at).toLocaleString('en-IN')}</b><b>{String(h.call_result||'update').replaceAll('_',' ').toUpperCase()}</b></div>
                  <div>Service Center: {h.service_center_name||'—'} · Phone: {h.service_center_phone||'—'}</div>
                  <div>Request Number: <b>{h.service_request_number||'Not received'}</b></div>
                  {h.notes&&<div style={{whiteSpace:'pre-wrap',marginTop:3}}>Notes: {h.notes}</div>}
                  {h.next_followup_at&&<div>Next Follow-up: {new Date(h.next_followup_at).toLocaleString('en-IN')}</div>}
                  {h.customer_message&&<div style={{whiteSpace:'pre-wrap',marginTop:3}}>Customer Update: {h.customer_message}</div>}
                  {customer.mobile_number&&<a href={`${whatsappHref(customer.mobile_number)}?text=${encodeURIComponent([`Hello ${customer.full_name||'Customer'},`,`Installation update: ${h.customer_message||h.notes||'Your request is being followed up.'}`,`Service Center: ${h.service_center_name||saved.service_center_name||'—'}`,`Request Number: ${h.service_request_number||saved.service_request_number||'Pending'}`,h.next_followup_at?`Next Follow-up: ${new Date(h.next_followup_at).toLocaleString('en-IN')}`:''].filter(Boolean).join('\n'))}`} target="_blank" rel="noreferrer" style={{display:'inline-block',marginTop:5,color:'#128c7e',fontWeight:800}}>WhatsApp this update ↗</a>}
                </div>)}
              </div>
            </section>}
          </article>;
        })}
        {!filteredInstallations.length&&<div style={{padding:18,marginTop:10,borderRadius:10,background:'#f8fafc',color:'#64748b',fontSize:13}}>{installations.length?'ఈ Filters‌కు సరిపోయే Installation Tasks లేవు.':'Pending Installation Tasks లేవు.'}</div>}
      </section>}
      {active==='exchanges' && canExchange && <section style={{...panel,padding:20,background:'#f8faff',border:'1px solid #e1e8f3',borderRadius:18}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginBottom:12}}><div><div style={{fontSize:11,fontWeight:850,letterSpacing:1.4,color:'#b1842d'}}>DIGI KART DIGITALS · EXCHANGE DESK</div><h3 style={{margin:'5px 0',fontSize:22,color:'#102d61'}}>Exchange Collection Follow-ups</h3><div style={{fontSize:13,color:'#667085'}}>Customer / Mobile / Product / Date ద్వారా Pending Exchange వెతకండి</div></div><button type="button" onClick={loadData} disabled={busy} style={btn}>{busy?'Refreshing...':'↻ Refresh'}</button></div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(130px,1fr))',gap:10,marginBottom:14}}>{[['TOTAL',exchanges.length,'#173d75','all'],['PENDING',exchanges.filter(x=>x.status==='pending').length,'#a15c00','pending'],['RECEIVED',exchanges.filter(x=>x.status==='received').length,'#176b43','received'],['OVERDUE',exchanges.filter(x=>x.status==='pending' && x.followup_due_at && new Date(x.followup_due_at)<new Date()).length,'#a12626','overdue']].map(([k,v,c,filter])=><button type="button" key={k} aria-pressed={exchangeStatusFilter===filter} onClick={()=>{setExchangeStatusFilter(filter);setTimeout(()=>document.getElementById('exchange-record-list')?.scrollIntoView({behavior:'smooth',block:'start'}),50);}} style={{background:c,color:'#fff',padding:13,borderRadius:12,border:exchangeStatusFilter===filter?'3px solid #fbbf24':'2px solid transparent',cursor:'pointer',textAlign:'left',boxShadow:exchangeStatusFilter===filter?'0 0 0 2px #fff inset':'none'}}><div style={{fontSize:11,fontWeight:800}}>{k} · VIEW</div><b style={{fontSize:25}}>{v}</b><div style={{fontSize:10,opacity:.9}}>Click to filter records</div></button>)}</div>
        <div style={{padding:14,background:'#fff',border:'1px solid #dce5f2',borderRadius:14,marginBottom:14}}><div style={{fontWeight:850,color:'#17366f',marginBottom:10}}>Search & Filters · Exchange Records వెతకండి</div><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:9}}>
          <div style={{gridColumn:'1 / -1',position:'relative',padding:3,borderRadius:13,background:'linear-gradient(110deg,#dbeafe,#bfdbfe)'}}><span aria-hidden="true" style={{position:'absolute',left:16,top:'50%',transform:'translateY(-50%)',fontSize:20,color:'#1d4ed8',pointerEvents:'none'}}>⌕</span><input type="search" value={exchangeSearch} onChange={e=>setExchangeSearch(e.target.value)} placeholder="Search Customer Name / Mobile / Exchange ID / Sale ID / Old Product / Brand" style={{...field,width:'100%',minHeight:52,padding:'13px 16px 13px 48px',border:'2px solid #2563eb',borderRadius:11,background:'#eff6ff',color:'#102d61',fontSize:14,fontWeight:650}}/></div>
          <select value={exchangeCategoryFilter} onChange={e=>setExchangeCategoryFilter(e.target.value)} style={field}><option value="all">All Old Products</option>{exchangeCategories.map(c=><option key={c} value={c}>{c}</option>)}</select>
          <select value={exchangeStatusFilter} onChange={e=>setExchangeStatusFilter(e.target.value)} style={field}><option value="all">All Status</option><option value="pending">Pending</option><option value="received">Received</option><option value="completed">Completed</option><option value="overdue">Overdue</option></select>
          <div><div style={{fontSize:11,fontWeight:700,color:'#667085',marginBottom:4}}>Created From</div><input type="date" value={exchangeFromDate} onChange={e=>setExchangeFromDate(e.target.value)} style={field}/></div>
          <div><div style={{fontSize:11,fontWeight:700,color:'#667085',marginBottom:4}}>Created To</div><input type="date" value={exchangeToDate} onChange={e=>setExchangeToDate(e.target.value)} style={field}/></div>
          <button type="button" onClick={()=>{setExchangeSearch('');setExchangeCategoryFilter('all');setExchangeStatusFilter('all');setExchangeFromDate('');setExchangeToDate('');}} style={{...btn,background:'#64748b'}}>Clear Filters</button>
        </div><div style={{fontSize:12,color:'#667085',marginTop:9}}>Showing {filteredExchanges.length} of {exchanges.length} Exchange Records</div></div>
        <div id="exchange-record-list" style={{scrollMarginTop:90}}><div style={{fontWeight:850,color:'#17366f',margin:'8px 0 10px'}}>Exchange Customer Records · {filteredExchanges.length}</div></div>
        {filteredExchanges.map(x=>{const draft=exchangeFollowupDrafts[x.id]||{notes:'',next_at:''};const phone=x.customer?.mobile_number||'';const saleItems=Array.isArray(x.sale?.items)?x.sale.items:[];const saleItemMatch=saleItems.find(item=>item.id===x.sale_item_id)||null;const exchangeProduct=(Array.isArray(x.item)?x.item[0]:x.item)||saleItemMatch||{};return <article key={x.id} style={{background:'#fff',border:'1px solid #d9e4f2',borderRadius:14,padding:16,marginBottom:12,boxShadow:'0 2px 8px #16366f0a'}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap',alignItems:'center'}}><div><div style={{fontSize:11,color:'#667085',fontWeight:750}}>CUSTOMER DETAILS</div><b style={{fontSize:17,color:'#17366f'}}>{x.customer?.full_name||'Customer name unavailable'}</b><div style={{fontSize:13,color:'#475467',marginTop:3}}>Mobile: <b>{phone||'—'}</b> · Address: {x.customer?.address||'—'}</div></div><b style={{color:x.status==='received'?'#16803c':'#b54708',background:x.status==='received'?'#e9f8ef':'#fff4e5',padding:'7px 11px',borderRadius:20}}>{String(x.status||'pending').toUpperCase()}</b></div><div style={{marginTop:12,padding:12,background:'#f6f8fc',borderRadius:10}}><div style={{fontSize:11,color:'#667085',fontWeight:800}}>EXCHANGE REFERENCE · {x.exchange_code||'—'} · SALE {x.sale?.sale_code||'—'}</div><div style={{fontSize:13,lineHeight:1.8,marginTop:5}}><b>Old Product:</b> {x.old_product_name||'—'} · {x.old_brand_model||'—'}<br/><b>New Product:</b> {exchangeProduct.product_name||exchangeProduct.product_category||'Product details not linked'} · {exchangeProduct.brand||''} {exchangeProduct.model||''} {exchangeProduct.quantity?`· Qty: ${exchangeProduct.quantity}`:''}<br/><b>Old Product Condition:</b> {x.old_product_condition||'—'}<br/><b>Old Product Description:</b> {x.old_product_description||'—'}<br/><b>Exchange Follow-up Due:</b> {x.followup_due_at?new Date(x.followup_due_at).toLocaleString('en-IN'):'Not scheduled'}<br/>{x.received_at&&<><b>Received Date:</b> {new Date(x.received_at).toLocaleString('en-IN')}<br/></>}</div></div>
          <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:10}}><button type="button" onClick={()=>openCustomer360FromCustomer(x.customer||{})} style={{...btn,background:'#173d75'}}>👤 Customer Profile</button>{phone&&<><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>☎ Call Customer</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></>}{x.status==='pending'&&(x.current_assignee_id===employeeId?<b style={{fontSize:12,color:'#067647',alignSelf:'center'}}>Claimed by you</b>:<button type="button" disabled={busy} onClick={()=>claimExchange(x.id)} style={btn}>Claim Follow-up</button>)}{x.status==='pending'&&<button type="button" disabled={busy} onClick={()=>markExchangeReceived(x.id)} style={{...btn,background:'#16803c'}}>Mark Received</button>}</div>
          {x.status==='pending'&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:6,marginTop:8,paddingTop:10,borderTop:'1px solid #edf0f4'}}><input placeholder="Follow-up remarks *" value={draft.notes} onChange={e=>setExchangeFollowupDrafts(v=>({...v,[x.id]:{...draft,notes:e.target.value}}))} style={field}/><input type="datetime-local" value={draft.next_at} onChange={e=>setExchangeFollowupDrafts(v=>({...v,[x.id]:{...draft,next_at:e.target.value}}))} style={field}/><button type="button" disabled={busy} onClick={()=>addExchangeFollowup(x.id)} style={btn}>Save Follow-up</button></div>}
        </article>})}{!filteredExchanges.length&&<p style={{padding:20,textAlign:'center',color:'#667085',background:'#fff',borderRadius:12}}>{exchanges.length?'ఈ Filters కు సరిపోయే Exchange Records లేవు.':'Exchange Records లేవు.'}</p>}</section>}
      {active==='incentives' && canIncentives && (() => {
        const amountFor = (recordId) => myIncentiveAllocations.filter(a=>a.incentive_record_id===recordId).reduce((sum,a)=>sum+Number(a.amount||0),0);
        const pending = myIncentiveRecords.filter(r=>r.calculation_status==='pending_approval');
        const approved = myIncentiveRecords.filter(r=>r.calculation_status==='approved' && r.payment_status!=='paid');
        const paid = myIncentiveRecords.filter(r=>r.payment_status==='paid');
        const total = myIncentiveRecords.reduce((sum,r)=>sum+amountFor(r.id),0);
        const money = value => '₹' + Number(value||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
        return <section style={{...panel,padding:18,borderRadius:18}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}><div><h3 style={{margin:'0 0 5px'}}>My Incentives · నా Incentives</h3><p style={{margin:0,color:'#667085',fontSize:13}}>మీ Employee ID కి కేటాయించిన Incentive వివరాలు మాత్రమే</p></div><button type="button" disabled={busy} onClick={loadData} style={{...btn,background:'#174b91'}}>↻ Refresh</button></div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10,marginTop:16}}>
            {[['Pending Approval',pending.reduce((s,r)=>s+amountFor(r.id),0),'#a15c00'],['Approved · Unpaid',approved.reduce((s,r)=>s+amountFor(r.id),0),'#1756a9'],['Paid',paid.reduce((s,r)=>s+amountFor(r.id),0),'#16803c'],['Total Incentive',total,'#102d61']].map(([title,value,color])=><div key={title} style={{background:'#f5f8ff',border:'1px solid #e2e9f5',borderRadius:12,padding:14}}><div style={{fontSize:12,color:'#667085'}}>{title}</div><b style={{display:'block',fontSize:22,color,marginTop:5}}>{money(value)}</b></div>)}
          </div>
          <h3 style={{marginTop:22}}>Incentive History ({myIncentiveRecords.length})</h3>
          {myIncentiveRecords.map(r=>{const item=Array.isArray(r.item)?r.item[0]:r.item;const sale=Array.isArray(item?.sale)?item.sale[0]:item?.sale;const customer=Array.isArray(sale?.customer)?sale.customer[0]:(sale?.customer||{});const allocation=myIncentiveAllocations.filter(a=>a.incentive_record_id===r.id);const personal=amountFor(r.id);return <article key={r.id} style={{border:'1px solid #dce5f2',borderRadius:14,padding:15,marginTop:10,background:'linear-gradient(145deg,#fff,#f8fbff)'}}>
            <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap',alignItems:'center'}}><div><div style={{fontSize:11,fontWeight:800,color:'#667085'}}>CUSTOMER · {sale?.sale_code||'SALE CODE UNAVAILABLE'}</div><b style={{fontSize:17,color:'#17366f'}}>{customer.full_name||'Customer details unavailable'}</b><div style={{fontSize:13,color:'#475467',marginTop:3}}>Mobile: {customer.mobile_number||'—'}</div></div><b style={{color:r.calculation_status==='approved'?'#16803c':r.calculation_status==='rejected'?'#b42318':'#a15c00',background:r.calculation_status==='approved'?'#eaf8ef':'#fff6e8',padding:'7px 10px',borderRadius:18}}>{String(r.calculation_status||'pending_approval').replaceAll('_',' ').toUpperCase()}</b></div>
            <div style={{marginTop:12,padding:12,borderRadius:10,background:'#f1f5fb',lineHeight:1.8,fontSize:13,color:'#344054'}}><b style={{color:'#17366f'}}>PRODUCT DETAILS</b><br/><b>Product:</b> {item?.product_name||item?.product_category||'Product details unavailable'}<br/><b>Category:</b> {item?.product_category||'—'}<br/><b>Brand / Model:</b> {[item?.brand,item?.model].filter(Boolean).join(' · ')||'—'}<br/><b>Sale Date:</b> {sale?.sale_date?new Date(sale.sale_date).toLocaleDateString('en-IN'):'—'} · <b>Quantity:</b> {item?.quantity||1}</div>
            <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap',marginTop:12,alignItems:'center'}}><div><div style={{fontSize:11,color:'#667085'}}>YOUR INCENTIVE ALLOCATION</div><b style={{fontSize:22,color:'#102d61'}}>{money(personal)}</b></div><div style={{fontSize:12,color:'#475467'}}>Payment: <b>{String(r.payment_status||'pending').toUpperCase()}</b></div></div>
            {allocation.map(a=><div key={a.id} style={{fontSize:12,color:'#667085',marginTop:5}}>{String(a.allocation_type||'').replaceAll('_',' ')} · {a.percentage}% · {money(a.amount)}</div>)}
            {r.reopen_incentive_mode&&<div style={{fontSize:11,color:'#667085',marginTop:5}}>Reopen Rule: {r.reopen_incentive_mode}</div>}{Number(r.special_bonus_amount||0)>0&&<div style={{fontSize:11,color:'#667085',marginTop:5}}>Includes special bonus: {money(r.special_bonus_amount)}</div>}
          </article>})}
          {!myIncentiveRecords.length && <div style={{padding:18,marginTop:10,borderRadius:10,background:'#f6f8fc',color:'#667085'}}>ఇంకా Incentive Records లేవు. Sale పూర్తయి Admin Incentive Rate అమలులోకి వచ్చిన తర్వాత ఇక్కడ కనిపిస్తాయి.</div>}
          <p style={{fontSize:11,color:'#8a94a6',marginTop:14}}>గమనిక: Pending Approval మొత్తం చెల్లించదగిన మొత్తం కాదు. Admin Approval మరియు Payment నమోదు అయిన తర్వాతే Paid స్థితి మారుతుంది.</p>
        </section>;
      })()}
      {active==='myleads' && canLeads && <section style={{...panel,padding:20,background:'#f8faff',border:'1px solid #e1e8f3',borderRadius:18}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginBottom:4}}>
          <div><div style={{fontSize:11,fontWeight:850,letterSpacing:1.5,color:'#b1842d'}}>DIGI KART DIGITALS · SALES PIPELINE</div><h3 style={{margin:'5px 0 0',fontSize:22,color:'#102d61'}}>My Leads</h3><div style={{fontSize:13,color:'#667085',marginTop:4}}>మీరు నమోదు చేసిన Leads మరియు Customer Follow-up వివరాలు</div></div>
          <div style={{padding:'10px 16px',borderRadius:13,background:'#102d61',color:'#fff',textAlign:'center',minWidth:76}}><div style={{fontSize:24,fontWeight:850,lineHeight:1.1}}>{leads.length}</div><div style={{fontSize:10,letterSpacing:1}}>TOTAL LEADS</div></div>
          <button type="button" onClick={loadData} disabled={busy} style={btn}>{busy?'Refreshing...':'Refresh Leads'}</button>
        </div>
        <div style={{marginTop:16,padding:14,background:'#fff',border:'1px solid #dce5f2',borderRadius:14}}>
          <div style={{fontWeight:850,color:'#17366f',marginBottom:10}}>Search & Filters · Leads వెతకండి</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:9}}>
            <div style={{gridColumn:'1 / -1',position:'relative',padding:3,borderRadius:13,background:'linear-gradient(110deg,#dbeafe,#bfdbfe)',boxShadow:'0 3px 12px #2563eb18'}}>
              <span aria-hidden="true" style={{position:'absolute',left:16,top:'50%',transform:'translateY(-50%)',fontSize:20,color:'#1d4ed8',fontWeight:800,pointerEvents:'none'}}>⌕</span>
              <input type="search" value={myLeadSearch} onChange={e=>setMyLeadSearch(e.target.value)} placeholder="Search Customer Name / Mobile Number / Lead ID / Brand / Model" aria-label="Search leads by customer name, mobile number, lead ID, brand or model" style={{...field,width:'100%',minHeight:54,padding:'14px 16px 14px 48px',border:'2px solid #2563eb',borderRadius:11,background:'#eff6ff',color:'#102d61',fontSize:15,fontWeight:650,boxShadow:'inset 0 1px 3px #1e40af12',outlineColor:'#1d4ed8'}}/>
            </div>
            <select value={myLeadCategory} onChange={e=>setMyLeadCategory(e.target.value)} style={field}><option value="all">All Categories</option>{myLeadCategories.map(category=><option key={category} value={category}>{category}</option>)}</select>
            <select value={myLeadStatus} onChange={e=>setMyLeadStatus(e.target.value)} style={field}><option value="all">All Status</option>{['new','contacted','qualified','converted','closed','sold','lost'].map(status=><option key={status} value={status}>{status.replaceAll('_',' ').toUpperCase()}</option>)}</select>
            <div><div style={{fontSize:11,fontWeight:700,color:'#667085',marginBottom:4}}>Created From</div><input type="date" value={myLeadFromDate} onChange={e=>setMyLeadFromDate(e.target.value)} style={field}/></div>
            <div><div style={{fontSize:11,fontWeight:700,color:'#667085',marginBottom:4}}>Created To</div><input type="date" value={myLeadToDate} onChange={e=>setMyLeadToDate(e.target.value)} style={field}/></div>
            <button type="button" onClick={()=>{setMyLeadSearch('');setMyLeadCategory('all');setMyLeadFromDate('');setMyLeadToDate('');setMyLeadStatus('all');}} style={{...btn,background:'#64748b'}}>Clear Filters</button>
          </div>
          <div style={{fontSize:12,color:'#667085',marginTop:9}}>Showing {filteredMyLeads.length} of {leads.length} Leads</div>
        </div>
        {filteredMyLeads.map(leadCard)}
        {leads.length>0&&!filteredMyLeads.length&&<div style={{padding:24,textAlign:'center',color:'#667085',background:'#fff',borderRadius:14,marginTop:14}}>Matching Leads దొరకలేదు. Search / Filters మార్చండి.</div>}
        {!leads.length&&<div style={{padding:24,textAlign:'center',color:'#667085',background:'#fff',borderRadius:14,marginTop:14}}>ఇంకా Leads లేవు. New Lead ద్వారా నమోదు చేయండి.</div>}
      </section>}
      {active==='records' && <>
        <section style={panel}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}><div><h3 style={{margin:'0 0 5px'}}>Reports · పూర్తి నివేదికలు</h3><p style={{margin:0,color:'#667085',fontSize:13}}>Summary, పూర్తి Records, Search, Filters మరియు CSV Export ఒకేచోట</p></div><button type="button" onClick={loadData} disabled={busy} style={btn}>{busy?'Refreshing...':'↻ Refresh Records'}</button></div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(135px,1fr))',gap:9,marginTop:14}}>
            {[
              ['Total Leads',leads.length,'leads'],
              ['Open Leads · No Sale',openLeadNoSaleCount,'openleads'],
              ['Sales',salesRecords.length,'sales'],
              ['Active Follow-up Tasks',followups.filter(f=>{const l=leads.find(z=>z.id===f.lead_id);return !l || !isNotInterestedLead(l);}).length,'followups'],
              ['Not Interested Leads',notInterestedLeadCount,'not_interested'],
              ['Pending Installations',installations.filter(x=>!['completed','done','closed'].includes(String(x.status||'').toLowerCase())).length,'installations'],
              ['Service & Repair Complaints',serviceComplaints.length,'service_complaints'],
              ['Completed Service Complaints',serviceComplaints.filter(x=>x.status==='completed').length,'service_completed'],
              ['Service & Repair Follow-ups',serviceComplaints.reduce((n,x)=>n+(x.followups||[]).length,0),'service_complaint_followups'],
              ['Exchange Records',exchanges.length,'exchanges'],
              ['WiFi Bookings',wifiRequests.length,'wifi'],
              ['My Incentives',myIncentiveAllocations.length,'incentives']
            ].map(([title,count,key])=><button key={key} type='button' onClick={()=>{setRecordsTypeFilter(key);setRecordsSearch('');setRecordsFromDate('');setRecordsToDate('');}} style={{textAlign:'left',background:'#f7faff',border:'1px solid #dce7f5',borderRadius:11,padding:12,cursor:'pointer',color:'#17366f'}}><div style={{fontSize:11,color:'#667085',fontWeight:750}}>{title}</div><div style={{fontSize:24,fontWeight:900,marginTop:4}}>{count}</div><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>OPEN DETAILS ↗</div></button>)}
          </div>
          <div style={{display:'grid',gridTemplateColumns:'minmax(0,2fr) repeat(3,minmax(0,1fr))',gap:9,marginTop:14}}>
            <input value={recordsSearch} onChange={e=>setRecordsSearch(e.target.value)} placeholder="Search Name / Mobile / Lead ID / Sale ID / Product" style={{...field,border:'2px solid #8bb8f5',background:'#f4f9ff',fontWeight:600}} />
            <select value={recordsTypeFilter} onChange={e=>setRecordsTypeFilter(e.target.value)} style={field}><option value="all">All Record Types</option><option value="leads">Leads</option><option value="openleads">Open Leads · No Sale</option><option value="not_interested">Not Interested Leads</option><option value="sales">Sales</option><option value="followups">Follow-up Tasks</option><option value="installations">Installations</option><option value="service_complaints">Service & Repair Complaints</option><option value="service_completed">Completed Service Complaints</option><option value="service_complaint_followups">Service & Repair Follow-ups</option><option value="exchanges">Exchanges</option><option value="incentives">Incentives</option><option value="wifi">WiFi Follow-ups</option></select>
            <input type="date" aria-label="From Date" value={recordsFromDate} onChange={e=>setRecordsFromDate(e.target.value)} style={field}/>
            <input type="date" aria-label="To Date" value={recordsToDate} onChange={e=>setRecordsToDate(e.target.value)} style={field}/>
          </div>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap',marginTop:8}}><small style={{color:'#667085'}}>Search + Record Type + Date Range filters apply to each section.</small><button type="button" onClick={()=>{setRecordsSearch('');setRecordsTypeFilter('all');setRecordsFromDate('');setRecordsToDate('');}} style={{...btn,background:'#667085'}}>Clear Filters</button></div>
        </section>
        {(() => {
          const q=recordsSearch.trim().toLowerCase(), digits=q.replace(/\D/g,'');
          const inDate=(value)=>{const d=String(value||'').slice(0,10);return (!recordsFromDate||d>=recordsFromDate)&&(!recordsToDate||d<=recordsToDate);};
          const match=(values)=>!q||values.some(v=>String(v||'').toLowerCase().includes(q))||(digits.length>0&&values.some(v=>String(v||'').replace(/\D/g,'').includes(digits)));
          const show=(type)=>recordsTypeFilter==='all'||recordsTypeFilter===type;
          const sectionTitle=(title,count)=> <h3 style={{margin:'0 0 12px',color:'#17366f'}}>{title} ({count})</h3>;
          const recordRow=(key,title,sub,meta,phone)=> <article key={key} style={{border:'1px solid #e4eaf3',borderRadius:11,padding:12,marginTop:8,background:'#fff'}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{title}</b><small style={{color:'#667085'}}>{meta}</small></div><div style={{fontSize:13,color:'#475467',marginTop:5}}>{sub}</div>{phone&&<div style={{display:'flex',gap:7,marginTop:8,flexWrap:'wrap'}}><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></div>}</article>;
          const allLeadRows=leads.filter(x=>{const c=customerFor(x);return inDate(x.created_at)&&match([c.full_name,c.mobile_number,x.lead_code,x.product_category,x.product_brand_model,x.status]);});
          const leadRows=allLeadRows;
          // Reports use the Lead's persisted lifecycle status first; the latest
          // interaction is a compatibility fallback for older records. This is the
          // same Lead row rendered in the Follow-ups Not Interested section.
          const notInterestedRows=allLeadRows.filter(x => String(x.status || '').trim().toLowerCase() === 'not_interested' || isNotInterestedLead(x));
          const openLeadRows=allLeadRows.filter(x=>!hasActiveSaleForLead(x.id));
          const saleRows=salesRecords.filter(x=>{const c=Array.isArray(x.customer)?x.customer[0]:x.customer||{};return inDate(x.sale_date||x.created_at)&&match([c.full_name,c.mobile_number,x.sale_code,x.id,x.status,...(x.items||[]).flatMap(it=>[it.product_name,it.brand,it.model,it.product_category])]);});
          const followRows=followups.filter(x=>{const l=leads.find(z=>z.id===x.lead_id),c=l?customerFor(l):{};return (!l||!isNotInterestedLead(l))&&inDate(x.scheduled_at||x.created_at)&&match([c.full_name,c.mobile_number,l?.lead_code,x.status,x.customer_response,x.followup_notes]);});
          const installRows=installations.filter(x=>{const it=Array.isArray(x.item)?x.item[0]:x.item||{};return inDate(x.created_at)&&match([x.task_code,x.status,it.product_name,it.brand,it.model,it.detail?.customer_contact_number]);});
          const serviceRows=serviceComplaints.filter(x=>(recordsTypeFilter!=='service_completed'||x.status==='completed')&&inDate(x.status==='completed'?(x.completed_at||x.created_at):x.created_at)&&match([x.complaint_code,x.customer_name,x.mobile_number,x.product_category,x.brand,x.model,x.service_center_name,x.service_center_phone,x.complaint_details,x.completion_notes,x.status,...(x.followups||[]).flatMap(h=>[h.notes,h.customer_update,h.service_request_number,h.service_center_name]) ]));
          const exchangeRows=exchanges.filter(x=>{const c=Array.isArray(x.customer)?x.customer[0]:x.customer||{};return inDate(x.created_at)&&match([c.full_name,c.mobile_number,x.exchange_code,x.old_product_name,x.old_brand_model,x.status,x.sale?.sale_code]);});
          const wifiRows=wifiRequests.flatMap(r=>(r.followups||[]).map(h=>({...h,wifi_request:r}))).filter(h=>{const r=h.wifi_request;return inDate(h.created_at)&&match([r.provider,r.provider_name,r.provider_phone,r.sale_id,h.comments,h.installation_status]);});
          const incentiveRows=myIncentiveAllocations.filter(x=>{const rec=myIncentiveRecords.find(r=>r.id===x.incentive_record_id);const item=Array.isArray(rec?.item)?rec.item[0]:rec?.item;const sale=Array.isArray(item?.sale)?item.sale[0]:item?.sale;const customer=Array.isArray(sale?.customer)?sale.customer[0]:(sale?.customer||{});return inDate(x.created_at)&&match([customer.full_name,customer.mobile_number,sale?.sale_code,item?.product_name,item?.brand,item?.model,x.allocation_type,x.amount,x.percentage,rec?.calculation_status,rec?.payment_status,rec?.total_incentive]);});
          const reportRows = [
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='leads')?leadRows.map(x=>({type:'Lead',id:x.lead_code,date:x.created_at,customer:customerFor(x).full_name,mobile:customerFor(x).mobile_number,details:[x.product_category,x.product_brand_model].filter(Boolean).join(' · '),status:x.status})):[]),
            ...(recordsTypeFilter==='openleads'?openLeadRows.map(x=>({type:'Open Lead · No Sale',id:x.lead_code,date:x.created_at,customer:customerFor(x).full_name,mobile:customerFor(x).mobile_number,details:[x.product_category,x.product_brand_model].filter(Boolean).join(' · '),status:isNotInterestedLead(x)?'Not Interested':'Follow-up'})):[]),
            ...(recordsTypeFilter==='not_interested'?notInterestedRows.map(x=>({type:'Not Interested',id:x.lead_code,date:x.created_at,customer:customerFor(x).full_name,mobile:customerFor(x).mobile_number,details:[x.product_category,x.product_brand_model,latestLeadInteraction(x.id).detail?.lost_reason,latestLeadInteraction(x.id).detail?.remarks].filter(Boolean).join(' · '),status:'not_interested'})):[]),
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='sales')?saleRows.map(x=>({type:'Sale',id:x.sale_code,date:x.sale_date||x.created_at,customer:(Array.isArray(x.customer)?x.customer[0]:x.customer||{}).full_name,mobile:(Array.isArray(x.customer)?x.customer[0]:x.customer||{}).mobile_number,details:(x.items||[]).map(i=>i.product_name).join('; '),status:x.status})):[]),
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='followups')?followRows.map(x=>{const l=leads.find(z=>z.id===x.lead_id),c=l?customerFor(l):{};return {type:'Follow-up',id:l?.lead_code||x.id,date:x.scheduled_at||x.created_at,customer:c.full_name||'',mobile:c.mobile_number||'',details:[x.customer_response,x.followup_notes].filter(Boolean).join(' | '),status:x.status};}):[]),
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='installations')?installRows.map(x=>({type:'Installation',id:x.task_code,date:x.created_at,customer:'',mobile:'',details:x.item?.product_name||'',status:x.status})):[]),
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='service_complaints'||recordsTypeFilter==='service_completed')?serviceRows.map(x=>({type:'Service / Repair',id:x.complaint_code,date:x.status==='completed'?(x.completed_at||x.created_at):x.created_at,customer:x.customer_name,mobile:x.mobile_number,details:[x.product_category,x.brand,x.model,x.service_center_name,x.complaint_details,x.completion_notes,x.completed_by_employee?.full_name?'Completed By: '+x.completed_by_employee.full_name:'',...(x.followups||[]).map(h=>h.notes||h.customer_update)].filter(Boolean).join(' · '),status:x.status})):[]),
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='service_complaint_followups')?serviceRows.flatMap(x=>(x.followups||[]).map(h=>({type:'Service / Repair Follow-up',id:x.complaint_code,date:h.created_at,customer:x.customer_name,mobile:x.mobile_number,details:[h.employee?.full_name||h.employee_id,h.contact_method,h.call_result,h.notes,h.customer_update,h.service_center_name,h.service_center_phone,h.service_request_number,h.repair_cost==null?'':`₹${h.repair_cost}`,h.next_followup_at].filter(Boolean).join(' · '),status:h.status_after||x.status}))):[]),
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='exchanges')?exchangeRows.map(x=>({type:'Exchange',id:x.exchange_code,date:x.created_at,customer:x.customer?.full_name,mobile:x.customer?.mobile_number,details:x.old_product_name,status:x.status})):[]),
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='wifi')?wifiRows.map(x=>({type:'WiFi Follow-up',id:x.id,date:x.created_at,customer:'',mobile:x.wifi_request.provider_phone,details:x.comments,status:x.installation_status})):[]),
            ...((recordsTypeFilter==='all'||recordsTypeFilter==='incentives')?incentiveRows.map(x=>{const rec=myIncentiveRecords.find(r=>r.id===x.incentive_record_id)||{};const item=Array.isArray(rec.item)?rec.item[0]:rec.item;const sale=Array.isArray(item?.sale)?item.sale[0]:item?.sale;const customer=Array.isArray(sale?.customer)?sale.customer[0]:(sale?.customer||{});return {type:'Incentive',id:sale?.sale_code||x.id,date:x.created_at,customer:customer.full_name||'',mobile:customer.mobile_number||'',details:`${item?.product_name||item?.product_category||'Product'} ${item?.brand||''} ${item?.model||''} · ${x.percentage}% · ₹${x.amount}`,status:`${x.allocation_type} · ${rec.calculation_status||'pending'}/${rec.payment_status||'pending'}`};}):[])
          ];
          const downloadReport = () => {
            const cols=['type','id','date','customer','mobile','details','status'];
            const csv=[cols.join(','),...reportRows.map(row=>cols.map(k=>'"'+String(row[k]??'').replace(/"/g,'""')+'"').join(','))].join('\r\n');
            const blob=new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8;'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`DigiKart_${recordsTypeFilter}_Report_${new Date().toISOString().slice(0,10)}.csv`;document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
          };
          return <>
            <section style={{...panel,display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}><div><b>Filtered Report · {reportRows.length} Records</b><div style={{fontSize:11,color:'#667085'}}>Selected type + search + date filters ప్రకారం CSV Download</div></div><button type='button' onClick={downloadReport} disabled={!reportRows.length} style={{...btn,background:'#176b43'}}>⬇ Download Selected Report (CSV)</button></section>
            {show('leads')&&<section style={panel}>{sectionTitle('Lead Records · Lead వివరాలు',leadRows.length)}{leadRows.map(x=>leadCard(x))}{!leadRows.length&&<p style={{color:'#667085'}}>ఈ Filter కి Lead Records లేవు.</p>}</section>}
            {show('openleads')&&<section style={panel}>{sectionTitle('Open Leads · Sale కాని Leads',openLeadRows.length)}<p style={{fontSize:12,color:'#667085'}}>Sale కాని Leads మొత్తం. Not Interested Leads ఈ సంఖ్యలో ఉంటాయి; వాటి వివరాలు వేరే Not Interested Reportలో కూడా కనిపిస్తాయి.</p>{openLeadRows.map(x=>leadCard(x))}{!openLeadRows.length&&<p style={{color:'#667085'}}>Open Leads లేవు.</p>}</section>}
            {show('not_interested')&&<section style={panel}>{sectionTitle('Not Interested Leads · ప్రత్యేక నివేదిక',notInterestedRows.length)}<p style={{fontSize:12,color:'#667085'}}>ఇక్కడ Not Interested‌గా నమోదు చేసిన అదే Lead వివరాలు కనిపిస్తాయి. పొరపాటున నమోదు అయితే Follow-ups పేజీలోని Not Interested విభాగంలో Undo చేయండి.</p>{notInterestedRows.map(x=><div key={x.id} style={{marginBottom:12}}>{leadCard(x)}</div>)}{!notInterestedRows.length&&<p style={{color:'#667085'}}>Not Interested Leads లేవు.</p>}</section>}
            {recordsTypeFilter==='all'&&<section style={panel}>{sectionTitle('Not Interested Leads · ప్రత్యేక నివేదిక',notInterestedRows.length)}<p style={{fontSize:12,color:'#667085'}}>ఇక్కడ Not Interested‌గా నమోదు చేసిన అదే Lead వివరాలు కనిపిస్తాయి. Undo చేయడానికి Follow-ups పేజీకి వెళ్లండి.</p>{notInterestedRows.map(x=><div key={x.id} style={{marginBottom:12}}>{leadCard(x)}</div>)}{!notInterestedRows.length&&<p style={{color:'#667085'}}>Not Interested Leads లేవు.</p>}</section>}
            {show('sales')&&<section style={panel}>{sectionTitle('Sales Records · Sale వివరాలు',saleRows.length)}{saleRows.map(x=>{const joined=Array.isArray(x.customer)?x.customer[0]:x.customer||{};const linkedLead=leads.find(lead=>lead.id===x.lead_id);const leadCustomer=linkedLead?customerFor(linkedLead):{};const c={...leadCustomer,...joined,full_name:joined.full_name||leadCustomer.full_name,mobile_number:joined.mobile_number||leadCustomer.mobile_number,address:joined.address||leadCustomer.address};const products=(x.items||[]).map(it=>`${it.product_name||it.product_category||'Product'} ${it.brand||''} ${it.model||''} × ${it.quantity||1} · ₹${Number(it.line_amount??(Number(it.unit_price||0)*Number(it.quantity||1))).toLocaleString('en-IN')}`).join(' | ');return <article key={x.id} style={{border:'1px solid #e4eaf3',borderRadius:11,padding:12,marginTop:8,background:'#fff'}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{c.full_name||'Customer'} · {x.sale_code}</b><small style={{color:'#667085'}}>{x.sale_date||x.created_at?.slice(0,10)||''}</small></div><div style={{fontSize:13,color:'#475467',marginTop:5}}>{c.mobile_number||'Mobile unavailable'} · {products||'Product details unavailable'} · Status: {x.status}</div><div style={{display:'flex',gap:7,marginTop:9,flexWrap:'wrap'}}><button type='button' onClick={()=>setSelectedSaleForDetails(x)} style={{...btn,background:'#174a8b'}}>View Full Sale Details</button>{c.mobile_number&&<><a href={`tel:${phoneDigits(c.mobile_number)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call</a><a href={whatsappHref(c.mobile_number)} target='_blank' rel='noreferrer' style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></>}</div></article>;})}{!saleRows.length&&<p style={{color:'#667085'}}>Sales Records లేవు లేదా ఈ Filter కి Match కాలేదు. Sales permission / RLS కూడా తనిఖీ చేయండి.</p>}</section>}
            {show('followups')&&<section style={panel}>{sectionTitle('Follow-up Records · Follow-up History',followRows.length)}{followRows.map(x=>{const l=leads.find(z=>z.id===x.lead_id),c=l?customerFor(l):{};return <article key={x.id} style={{border:'1px solid #dce5f2',borderRadius:12,padding:14,marginTop:10,background:'#fff'}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><div><b style={{fontSize:16,color:'#17366f'}}>{c.full_name||'Customer details unavailable'}</b><div style={{fontSize:12,color:'#667085',marginTop:3}}>Lead: {l?.lead_code||x.lead_id||'—'}</div></div><b style={{fontSize:11,padding:'6px 9px',borderRadius:18,background:String(x.status).toLowerCase()==='completed'?'#eaf8ef':'#fff6e8',color:String(x.status).toLowerCase()==='completed'?'#16803c':'#9a6700'}}>{String(x.status||'pending').replaceAll('_',' ').toUpperCase()}</b></div><div style={{fontSize:13,lineHeight:1.8,color:'#344054',marginTop:9}}><b>Mobile:</b> {c.mobile_number||'—'}<br/><b>Scheduled:</b> {x.scheduled_at?new Date(x.scheduled_at).toLocaleString('en-IN'):'—'}<br/><b>Customer Response:</b> {x.customer_response||'Not recorded'}<br/><b>Follow-up Notes:</b> <span style={{whiteSpace:'pre-wrap'}}>{x.followup_notes||'No notes recorded'}</span><br/><b>Created:</b> {x.created_at?new Date(x.created_at).toLocaleString('en-IN'):'—'}</div>{c.mobile_number&&<div style={{display:'flex',gap:7,marginTop:10,flexWrap:'wrap'}}><a href={`tel:${phoneDigits(c.mobile_number)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call Customer</a><a href={whatsappHref(c.mobile_number)} target='_blank' rel='noreferrer' style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></div>}</article>;})}{!followRows.length&&<p style={{color:'#667085'}}>Follow-up Tasks లేవు.</p>}</section>}
            {show('installations')&&<section style={panel}>{sectionTitle('Installation / Service Records',installRows.length)}{installRows.map(x=>{const it=Array.isArray(x.item)?x.item[0]:x.item||{};const direct=Array.isArray(x.customer)?x.customer[0]:(x.customer||{});const sale=Array.isArray(it.sale)?it.sale[0]:(it.sale||{});const saleCustomer=Array.isArray(sale.customer)?sale.customer[0]:(sale.customer||{});const c=direct.full_name?direct:saleCustomer;const detail=Array.isArray(it.detail)?it.detail[0]:(it.detail||{});return <article key={x.id} style={{border:'1px solid #dce5f2',borderRadius:12,padding:14,marginTop:10,background:'#fff'}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b style={{color:'#17366f'}}>{c.full_name||'Customer details unavailable'} · {x.task_code||'Installation'}</b><b>{String(x.status||'pending').replaceAll('_',' ').toUpperCase()}</b></div><div style={{fontSize:13,lineHeight:1.8,color:'#344054',marginTop:8}}><b>Mobile:</b> {c.mobile_number||detail.customer_contact_number||'—'}<br/><b>Sale:</b> {sale.sale_code||'—'} · <b>Sale Date:</b> {sale.sale_date||'—'}<br/><b>Product:</b> {[it.product_name||it.product_category,it.brand,it.model].filter(Boolean).join(' · ')||'—'} · <b>Qty:</b> {it.quantity||1}<br/><b>Installation Address:</b> {detail.installation_address||c.address||'—'}<br/><b>Serial / IMEI:</b> {detail.serial_number||detail.imei||'—'}<br/><b>Created:</b> {x.created_at?new Date(x.created_at).toLocaleString('en-IN'):'—'}</div>{c.mobile_number&&<div style={{display:'flex',gap:7,marginTop:9}}><a href={`tel:${phoneDigits(c.mobile_number)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call Customer</a><a href={whatsappHref(c.mobile_number)} target='_blank' rel='noreferrer' style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></div>}</article>;})}{!installRows.length&&<p style={{color:'#667085'}}>Installation Records లేవు / Permission లేదు.</p>}</section>}
            {show('exchanges')&&<section style={panel}>{sectionTitle('Exchange Records',exchangeRows.length)}{exchangeRows.map(x=>{const c=Array.isArray(x.customer)?x.customer[0]:x.customer||{};return recordRow(x.id,`${c.full_name||'Customer'} · ${x.exchange_code}`,`${c.mobile_number||''} · Old Product: ${x.old_product_name||''} ${x.old_brand_model||''} · ${x.status}`,x.created_at?.slice(0,10),c.mobile_number);})}{!exchangeRows.length&&<p style={{color:'#667085'}}>Exchange Records లేవు / Permission లేదు.</p>}</section>}
            {show('wifi')&&<section style={panel}>{sectionTitle('WiFi Follow-up History',wifiRows.length)}{wifiRows.map(h=>{const r=h.wifi_request||{};const c=Array.isArray(r.customer)?r.customer[0]:(r.customer||{});return <article key={h.id} style={{border:'1px solid #dce5f2',borderRadius:12,padding:14,marginTop:10,background:'#fff'}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b style={{color:'#17366f'}}>{c.full_name||'Customer details unavailable'} · {r.provider_name||r.provider||'WiFi Provider'}</b><b>{String(h.installation_status||'pending').replaceAll('_',' ').toUpperCase()}</b></div><div style={{fontSize:13,lineHeight:1.8,color:'#344054',marginTop:8}}><b>Customer Mobile:</b> {c.mobile_number||'—'}<br/><b>Provider Phone:</b> {r.provider_phone||'—'}<br/><b>Sale ID:</b> {r.sale_id||'—'}<br/><b>Quoted Price:</b> ₹{Number(r.quoted_price||0).toLocaleString('en-IN')}<br/><b>Follow-up Notes:</b> <span style={{whiteSpace:'pre-wrap'}}>{h.comments||'No notes recorded'}</span><br/><b>Next Status:</b> {h.installation_status||'—'}<br/><b>Updated:</b> {h.created_at?new Date(h.created_at).toLocaleString('en-IN'):'—'}</div>{c.mobile_number&&<div style={{display:'flex',gap:7,marginTop:9}}><a href={`tel:${phoneDigits(c.mobile_number)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call Customer</a><a href={whatsappHref(c.mobile_number)} target='_blank' rel='noreferrer' style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></div>}</article>;})}{!wifiRows.length&&<p style={{color:'#667085'}}>WiFi Follow-up Records లేవు.</p>}</section>}
            {show('incentives')&&<section style={panel}>{sectionTitle('My Incentive Records',incentiveRows.length)}{incentiveRows.map(x=>{const rec=myIncentiveRecords.find(r=>r.id===x.incentive_record_id)||{};const item=Array.isArray(rec.item)?rec.item[0]:rec.item;const sale=Array.isArray(item?.sale)?item.sale[0]:item?.sale;const customer=Array.isArray(sale?.customer)?sale.customer[0]:(sale?.customer||{});return <article key={x.id} style={{border:'1px solid #dce5f2',borderRadius:12,padding:13,marginTop:9,background:'#fff'}}><b style={{color:'#17366f'}}>{customer.full_name||'Customer details unavailable'} · {sale?.sale_code||'Sale'}</b><div style={{fontSize:13,lineHeight:1.8,color:'#344054',marginTop:6}}><b>Mobile:</b> {customer.mobile_number||'—'}<br/><b>Product:</b> {[item?.product_name||item?.product_category,item?.brand,item?.model].filter(Boolean).join(' · ')||'—'} · <b>Qty:</b> {item?.quantity||1}<br/><b>Your Share:</b> {x.percentage}% · <b>Allocation:</b> ₹{Number(x.amount||0).toLocaleString('en-IN')}<br/><b>Total Incentive:</b> ₹{Number(rec.total_incentive||0).toLocaleString('en-IN')}<br/><b>Approval:</b> {rec.calculation_status||'—'} · <b>Payment:</b> {rec.payment_status||'—'}<br/><b>Date:</b> {x.created_at?new Date(x.created_at).toLocaleDateString('en-IN'):'—'}</div></article>;})}{!incentiveRows.length&&<p style={{color:'#667085'}}>Incentive Records లేవు / ఇంకా Allocation కాలేదు.</p>}</section>}
          </>;
        })()}
      </>}
      {active==='queries' && <section style={panel}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}>
          <div><h3 style={{margin:'0 0 5px'}}>Request to Admin</h3><p style={{margin:0,color:'#667085',fontSize:13}}>మీకు ఏదైనా సందేహం, సమస్య లేదా సహాయం అవసరమైతే Admin‌కు పంపండి.</p></div>
          <button type="button" onClick={loadData} disabled={busy} style={{...btn,background:'#174b91'}}>Refresh</button>
        </div>
        <form onSubmit={submitAdminQuery} style={{marginTop:16,background:'#f8faff',padding:15,borderRadius:12,border:'1px solid #e1e8f3'}}>
          <div>{label('Subject / విషయం *')}<input required maxLength={140} value={querySubject} onChange={e=>setQuerySubject(e.target.value)} style={field} placeholder='ఉదా: Incentive వివరాలపై సందేహం'/></div>
          <div style={{marginTop:12}}>{label('మీ Query / సమస్య వివరాలు *')}<textarea required maxLength={5000} rows={5} value={queryMessage} onChange={e=>setQueryMessage(e.target.value)} style={{...field,minHeight:110,resize:'vertical'}} placeholder='మీ సమస్యను స్పష్టంగా వివరించండి...'/></div>
          <button type="submit" disabled={busy || !querySubject.trim() || !queryMessage.trim()} style={{...btn,marginTop:12}}>{busy?'Sending...':'Send Request to Admin'}</button>
        </form>
        <h3 style={{marginTop:22}}>My Requests ({adminQueries.length})</h3>
        {adminQueries.map(q=><article key={q.id} style={{border:'1px solid #e2e8f0',borderRadius:12,padding:14,marginTop:10,background:'#fff'}}>
          <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{q.subject}</b><span style={{fontSize:12,fontWeight:800,color:q.status==='replied'?'#16803c':q.status==='closed'?'#667085':'#a15c00'}}>{String(q.status||'pending').replaceAll('_',' ').toUpperCase()}</span></div>
          <p style={{whiteSpace:'pre-wrap',fontSize:13,color:'#475467',margin:'9px 0'}}>{q.message}</p>
          <div style={{fontSize:11,color:'#98a2b3'}}>Submitted: {new Date(q.created_at).toLocaleString('en-IN')}</div>
          {q.admin_reply && <div style={{marginTop:12,padding:12,borderRadius:9,background:'#edf8f1',borderLeft:'3px solid #16803c'}}><b style={{fontSize:13,color:'#176b43'}}>Admin Reply</b><p style={{whiteSpace:'pre-wrap',margin:'6px 0 0',fontSize:13}}>{q.admin_reply}</p>{q.replied_at&&<div style={{fontSize:11,color:'#667085',marginTop:6}}>{new Date(q.replied_at).toLocaleString('en-IN')}</div>}</div>}
        </article>)}
        {!adminQueries.length && <p style={{color:'#667085'}}>ఇంకా Requests పంపలేదు.</p>}
      </section>}
      {active==='attendance_salary' && <section style={{...panel,padding:18}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}>
          <div><h3 style={{margin:'0 0 5px'}}>నా Attendance & Salary</h3><p style={{margin:0,fontSize:12,color:'#667085'}}>మీ హాజరు మరియు జీతం వివరాలు</p></div>
          <button type="button" disabled={employeeAttendanceSalary.loading} onClick={async()=>{setEmployeeAttendanceSalary(v=>({...v,loading:true,error:''}));const {data,error}=await supabase.rpc('employee_get_my_attendance_salary');if(error)setEmployeeAttendanceSalary(v=>({...v,loading:false,error:error.message||'వివరాలు లోడ్ కాలేదు.'}));else{const attendanceRows=Array.isArray(data?.attendance)?data.attendance:(typeof data?.attendance==='string'?(()=>{try{return JSON.parse(data.attendance)}catch{return []}})():[]);const salaryRows=Array.isArray(data?.salaries)?data.salaries:(typeof data?.salaries==='string'?(()=>{try{return JSON.parse(data.salaries)}catch{return []}})():[]);setEmployeeAttendanceSalary(v=>({...v,loading:false,error:'',employee:data?.employee||v.employee,attendance:attendanceRows.slice().sort((a,b)=>String(b.attendance_date||'').localeCompare(String(a.attendance_date||''))),salaries:salaryRows}));}}} style={btn}>{employeeAttendanceSalary.loading?'Loading…':'↻ Refresh'}</button>
        </div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap',margin:'14px 0'}}>
          <button type="button" onClick={()=>setEmployeeAttendanceSalary(v=>({...v,tab:'attendance'}))} style={{...btn,background:employeeAttendanceSalary.tab!=='salary'?'#1769d2':'#667085'}}>Attendance</button>
          <button type="button" onClick={()=>setEmployeeAttendanceSalary(v=>({...v,tab:'salary'}))} style={{...btn,background:employeeAttendanceSalary.tab==='salary'?'#1769d2':'#667085'}}>Salary</button>
        </div>
        {employeeAttendanceSalary.tab!=='salary' && !employeeAttendanceSalary.error && (hourlySelfieRequests.some(r=>r.status==='pending'||r.status==='overdue') || !!hourlySelfieRequestMessage) && <div style={{border:'1px solid #f0d59a',borderRadius:12,padding:12,margin:'12px 0',background:'#fffbeb'}}>
          <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center',flexWrap:'wrap'}}><b style={{color:'#92400e'}}>📸 Selfie Request</b><button type="button" onClick={loadHourlySelfieRequests} style={{...btn,background:'#b7791f',padding:'7px 10px'}}>↻ Refresh</button></div>
          {hourlySelfieRequests.filter(r=>r.status==='pending').map(r=><div key={r.id} style={{background:'#fff',border:'1px solid #f2d49a',borderRadius:10,padding:12,marginTop:9}}>
            <b>Selfie Submit చేయండి</b><div style={{fontSize:12,color:'#667085',marginTop:5}}>చివరి సమయం: {new Date(r.due_at).toLocaleString('en-IN')}</div>
            {attendanceCameraActive ? <div style={{marginTop:9}}><video ref={attendanceVideoRef} autoPlay playsInline muted style={{width:'100%',maxWidth:300,aspectRatio:'1/1',objectFit:'cover',borderRadius:10,background:'#111',transform:'scaleX(-1)'}}/><div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:8}}><button type="button" onClick={captureAttendanceLiveSelfie} style={{...btn,background:'#16803c'}}>Capture Selfie</button><button type="button" onClick={stopAttendanceCamera} style={{...btn,background:'#667085'}}>Close Camera</button></div></div> : <button type="button" onClick={startAttendanceCamera} style={{...btn,marginTop:9}}>📷 Open Camera</button>}
            {attendanceSelfieFile&&<div style={{marginTop:8,fontSize:12,color:'#16803c'}}>Live Selfie Captured ✓</div>}
            <button type="button" disabled={!attendanceSelfieFile||hourlySelfieRequestBusy} onClick={()=>submitHourlySelfieRequest(r)} style={{...btn,background:'#16803c',marginTop:9,opacity:(!attendanceSelfieFile||hourlySelfieRequestBusy)?0.5:1}}>{hourlySelfieRequestBusy?'Submitting…':'Submit Selfie + GPS'}</button>
          </div>)}
          {hourlySelfieRequests.filter(r=>r.status==='overdue').map(r=><div key={'overdue-'+r.id} style={{marginTop:8,padding:9,borderRadius:8,background:'#fff1f2',color:'#b42318',fontSize:12}}>Selfie Request గడువు ముగిసింది · {new Date(r.requested_at).toLocaleString('en-IN')}</div>)}
          {hourlySelfieRequestMessage&&<p role="status" style={{fontSize:12,marginBottom:0,color:hourlySelfieRequestMessage.startsWith('✓')?'#16803c':'#b54708'}}>{hourlySelfieRequestMessage}</p>}
        </div>}
        {employeeAttendanceSalary.tab!=='salary' && !employeeAttendanceSalary.error && (()=>{
          const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
          const todayRow = employeeAttendanceSalary.attendance.find(x=>x.attendance_date===today);
          const checkedIn = !!todayRow?.check_in_at;
          const checkedOut = !!todayRow?.check_out_at;
          return <div style={{border:'1px solid #d8e5f5',borderRadius:13,padding:15,margin:'10px 0 16px',background:'#f8fbff'}}>
            <h3 style={{margin:'0 0 5px',fontSize:16,color:'#17366f'}}>రోజువారీ Attendance Punch</h3>
            <p style={{margin:'0 0 12px',fontSize:12,color:'#667085'}}>Check-In / Check-Out సమయంలో Live Selfie మరియు GPS అవసరం.</p>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:9,marginBottom:12}}>
              <div style={{padding:11,borderRadius:10,background:'#fff',border:'1px solid #e4eaf3'}}><small style={{color:'#667085'}}>Today Check-In</small><b style={{display:'block',marginTop:4,color:checkedIn?'#16803c':'#667085'}}>{checkedIn?new Date(todayRow.check_in_at).toLocaleTimeString('en-IN'):'Not Yet'}</b></div>
              <div style={{padding:11,borderRadius:10,background:'#fff',border:'1px solid #e4eaf3'}}><small style={{color:'#667085'}}>Today Check-Out</small><b style={{display:'block',marginTop:4,color:checkedOut?'#16803c':'#667085'}}>{checkedOut?new Date(todayRow.check_out_at).toLocaleTimeString('en-IN'):'Not Yet'}</b></div>
            </div>
            {!checkedOut && <>
              {String(employeeAttendanceSalary.employee?.duty_type_override||employeeAttendanceSalary.employee?.default_duty_type||'').toLowerCase()==='hybrid' && <div style={{margin:'0 0 14px',padding:12,border:'1px solid #c7d7f4',borderRadius:10,background:'#fff'}}>
                <label style={{display:'block',fontSize:13,fontWeight:800,marginBottom:7}}>ఈ రోజు మీ Work Mode ఎంచుకోండి</label>
                <select value={checkedIn?(todayRow?.work_mode||attendanceWorkMode):attendanceWorkMode} onChange={e=>setAttendanceWorkMode(e.target.value)} disabled={checkedIn} style={{width:'100%',padding:10,border:'1px solid #cbd5e1',borderRadius:8}}>
                  <option value="store_work">Store Work — Store GPS Radius వర్తిస్తుంది</option>
                  <option value="field_work">Field Work — GPS + Live Selfie తప్పనిసరి</option>
                </select>
                {checkedIn&&<small style={{display:'block',marginTop:6,color:'#667085'}}>Check-In తర్వాత Work Mode మార్చలేరు.</small>}
              </div>}
              <label style={{display:'block',fontSize:13,fontWeight:800,marginBottom:7}}>1. Live Selfie తీసుకోండి</label>
              <p style={{fontSize:11,color:'#667085',lineHeight:1.55,margin:'0 0 8px'}}>App Cameraలో ఇప్పుడే తీసిన Selfie మాత్రమే అంగీకరించబడుతుంది.</p>
              {hourlySelfieRequests.some(r=>r.status==='pending') ? (attendanceCameraActive ? <p style={{fontSize:11,color:'#667085',margin:'0 0 10px'}}>Selfie Request కోసం Camera పైన తెరిచి ఉంది.</p> : <button type="button" onClick={startAttendanceCamera} style={{...btn,background:'#1769d2',marginBottom:10}}>📷 Open Live Camera</button>) : (attendanceCameraActive ? <div style={{marginBottom:10}}><video ref={attendanceVideoRef} autoPlay playsInline muted style={{width:'100%',maxWidth:360,aspectRatio:'1/1',objectFit:'cover',borderRadius:12,background:'#111',transform:'scaleX(-1)'}}/><div style={{display:'flex',gap:8,marginTop:8,flexWrap:'wrap'}}><button type="button" onClick={captureAttendanceLiveSelfie} style={{...btn,background:'#16803c'}}>📸 Capture Selfie</button><button type="button" onClick={stopAttendanceCamera} style={{...btn,background:'#667085'}}>Camera Close</button></div></div> : <button type="button" onClick={startAttendanceCamera} style={{...btn,background:'#1769d2',marginBottom:10}}>📷 Open Live Camera</button>)}
              {attendanceCameraError&&<p role="alert" style={{color:'#b42318',fontSize:12,margin:'0 0 10px'}}>{attendanceCameraError}</p>}
              {attendanceSelfieFile&&<div style={{display:'flex',gap:12,alignItems:'center',flexWrap:'wrap',padding:10,border:'1px solid #b8e2c8',borderRadius:10,background:'#f0fff5',marginBottom:10}}>{attendanceSelfiePreview&&<img src={attendanceSelfiePreview} alt="Selected attendance selfie preview" style={{width:88,height:88,objectFit:'cover',borderRadius:9,border:'1px solid #cbd5e1'}}/>}<div style={{flex:'1 1 150px',minWidth:0}}><b style={{display:'block',color:'#16803c',fontSize:12}}>Selfie ఎంపిక అయింది ✓</b><small style={{display:'block',color:'#475467',overflowWrap:'anywhere',marginTop:4}}>{attendanceSelfieFile.name} · {(attendanceSelfieFile.size/1024/1024).toFixed(2)} MB</small><button type="button" onClick={()=>{setAttendanceSelfieFile(null);setAttendanceSelfiePreview('');}} style={{...btn,background:'#e8eef7',color:'#344054',padding:'6px 10px',marginTop:7}}>మళ్లీ Selfie తీసుకోండి</button></div></div>}
              {!attendanceSelfieFile&&<p style={{fontSize:11,color:'#b54708',margin:'0 0 10px'}}>ఇంకా Live Selfie Capture చేయలేదు. Open Live Camera నొక్కి ఫోటో తీయండి.</p>}
              <div style={{display:'flex',gap:9,flexWrap:'wrap'}}>
                {!checkedIn && <button type="button" disabled={attendancePunchBusy||!attendanceSelfieFile} onClick={()=>submitEmployeeAttendancePunch('check_in')} style={{...btn,background:'#16803c',opacity:(attendancePunchBusy||!attendanceSelfieFile)?0.5:1}}>{attendancePunchBusy&&attendancePunchType==='check_in'?'Selfie & GPS Save అవుతున్నాయి…':'2. 📍 Check-In నమోదు చేయండి'}</button>}
                {checkedIn && <button type="button" disabled={attendancePunchBusy||!attendanceSelfieFile} onClick={()=>submitEmployeeAttendancePunch('check_out')} style={{...btn,background:'#1769d2',opacity:(attendancePunchBusy||!attendanceSelfieFile)?0.5:1}}>{attendancePunchBusy&&attendancePunchType==='check_out'?'Selfie & GPS Save అవుతున్నాయి…':'2. 📍 Check-Out నమోదు చేయండి'}</button>}
              </div>
            </>}
            {checkedOut&&<p style={{margin:'8px 0 0',color:'#16803c',fontWeight:750,fontSize:13}}>ఈరోజు Check-In & Check-Out రెండూ పూర్తయ్యాయి.</p>}
            {attendancePunchError&&<p role="alert" style={{margin:'10px 0 0',padding:10,borderRadius:8,background:'#fff0f0',color:'#a12626',fontSize:12}}>{attendancePunchError}</p>}
            {attendancePunchNotice&&<p role="status" style={{margin:'10px 0 0',padding:10,borderRadius:8,background:'#e9f9ef',color:'#176b43',fontSize:12}}>{attendancePunchNotice}</p>}
          </div>;
        })()}
        {employeeAttendanceSalary.loading?<p>వివరాలు లోడ్ అవుతున్నాయి...</p>:employeeAttendanceSalary.error?<p role="alert" style={{color:'#b42318',background:'#fff1f0',padding:12,borderRadius:9}}>మీ Attendance / Salary వివరాలు ప్రస్తుతం లోడ్ కాలేదు. Refresh చేసి మళ్లీ ప్రయత్నించండి.</p>:employeeAttendanceSalary.tab==='salary'?<div style={{overflowX:'auto'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
            <thead><tr style={{background:'#edf3fb',textAlign:'left'}}>{['Month','Monthly Salary','LOP','Weekly Off Extra','Deductions','Incentive','Net Salary','Status'].map(x=><th key={x} style={{padding:9}}>{x}</th>)}</tr></thead>
            <tbody>{employeeAttendanceSalary.salaries.map(row=><tr key={row.id} style={{borderBottom:'1px solid #e8edf4'}}><td style={{padding:9}}>{row.salary_month?new Date(row.salary_month+'T00:00:00').toLocaleDateString('en-IN',{month:'short',year:'numeric'}):'—'}</td><td style={{padding:9}}>₹{Number(row.base_salary||0).toLocaleString('en-IN')}</td><td style={{padding:9}}>{row.approved_lop_days||0}</td><td style={{padding:9}}>₹{Number(row.weekly_off_extra||0).toLocaleString('en-IN')}</td><td style={{padding:9}}>₹{(Number(row.advances_deducted||0)+Number(row.other_deductions||0)+Number(row.late_penalty_amount||0)).toLocaleString('en-IN')}</td><td style={{padding:9}}>₹{Number(row.incentive_display_amount||0).toLocaleString('en-IN')}</td><td style={{padding:9,fontWeight:800}}>₹{Number(row.net_salary||0).toLocaleString('en-IN')}</td><td style={{padding:9}}>{String(row.status||'draft').replaceAll('_',' ').toUpperCase()}</td></tr>)}{!employeeAttendanceSalary.salaries.length&&<tr><td colSpan={8} style={{padding:18,textAlign:'center',color:'#667085'}}>Salary Sheet ఇంకా Generate కాలేదు.</td></tr>}</tbody>
          </table><p style={{fontSize:12,color:'#667085'}}>Incentive విడిగా చూపించబడుతుంది. Salary Admin Generate చేసిన తర్వాత మాత్రమే కనిపిస్తుంది.</p>
        </div>:<div style={{overflowX:'auto'}}>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(120px,1fr))',gap:9,marginBottom:12}}>{[['Total Records',null],['Present','present'],['Half Day','half_day'],['Absent','absent'],['Weekly Off','week_off']].map(([label,key])=><div key={label} style={{background:'#f4f7fb',borderRadius:10,padding:11}}><small style={{color:'#667085'}}>{label}</small><b style={{display:'block',fontSize:21}}>{key?employeeAttendanceSalary.attendance.filter(x=>x.attendance_status===key).length:employeeAttendanceSalary.attendance.length}</b></div>)}</div>
          <div style={{padding:'10px 12px',marginBottom:10,border:'1px solid #cbdcf3',borderRadius:10,background:'#f8fbff',fontSize:12,color:'#24456f'}}><b>పూర్తి Attendance History</b><div style={{marginTop:4}}>పాత తేదీల రికార్డులు కూడా చూపబడతాయి. మొత్తం {employeeAttendanceSalary.attendance.length} రికార్డులు · తాజా తేదీ పైభాగంలో ఉంటాయి.</div>{employeeAttendanceSalary.attendance.length>0&&<div style={{marginTop:3}}>Record Range: {new Date(String(employeeAttendanceSalary.attendance[employeeAttendanceSalary.attendance.length-1].attendance_date)+'T00:00:00').toLocaleDateString('en-IN')} నుండి {new Date(String(employeeAttendanceSalary.attendance[0].attendance_date)+'T00:00:00').toLocaleDateString('en-IN')} వరకు</div>}</div>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:13,minWidth:760}}><thead><tr style={{background:'#edf3fb',textAlign:'left'}}>{['Date','Status','Check-In','Check-Out','Late Minutes','Approved LOP','Remarks','Correction'].map(x=><th key={x} style={{padding:9,whiteSpace:'nowrap'}}>{x}</th>)}</tr></thead><tbody>{employeeAttendanceSalary.attendance.map(row=><tr key={row.id} style={{borderBottom:'1px solid #e8edf4'}}><td style={{padding:9,whiteSpace:'nowrap'}}>{row.attendance_date?new Date(String(row.attendance_date)+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}):'—'}</td><td style={{padding:9}}>{String(row.attendance_status||'').replaceAll('_',' ').toUpperCase()}</td><td style={{padding:9,whiteSpace:'nowrap'}}><b style={{color:row.check_in_at?'#16803c':'#667085'}}>{row.check_in_at?new Date(row.check_in_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}):'—'}</b>{row.check_in_verified&&<small style={{display:'block',color:'#16803c'}}>GPS + Selfie ✓</small>}</td><td style={{padding:9,whiteSpace:'nowrap'}}><b style={{color:row.check_out_at?'#16803c':'#667085'}}>{row.check_out_at?new Date(row.check_out_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}):'—'}</b>{row.check_out_verified&&<small style={{display:'block',color:'#16803c'}}>GPS + Selfie ✓</small>}</td><td style={{padding:9}}>{row.late_minutes||0}</td><td style={{padding:9}}>{row.approved_lop?'Yes':'No'}</td><td style={{padding:9}}>{row.remarks||'—'}</td><td style={{padding:9,whiteSpace:'nowrap'}}><div style={{display:'flex',gap:5,flexWrap:'wrap'}}><button type="button" onClick={()=>openAttendanceCorrection(row,'check_in_at')} style={{...btn,padding:'6px 8px',fontSize:11,background:'#6d3cc3'}}>Check-In</button><button type="button" onClick={()=>openAttendanceCorrection(row,'check_out_at')} style={{...btn,padding:'6px 8px',fontSize:11,background:'#6d3cc3'}}>Check-Out</button></div></td></tr>)}{!employeeAttendanceSalary.attendance.length&&<tr><td colSpan={8} style={{padding:18,textAlign:'center',color:'#667085'}}>ఈ Employee IDకి Attendance రికార్డులు అందుబాటులో లేవు. Refresh చేసి మళ్లీ ప్రయత్నించండి.</td></tr>}</tbody></table>
          
          <section style={{marginTop:16,padding:13,border:'1px solid #d9dff0',borderRadius:12,background:'#fbfcff'}}>
            <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center',flexWrap:'wrap'}}><b style={{color:'#17366f'}}>నా Attendance Correction Requests</b><button type="button" onClick={refreshAttendanceCorrectionRequests} style={{...btn,padding:'7px 10px'}}>Refresh</button></div>
            {attendanceCorrectionRequests.map(r=><article key={r.id} style={{background:'#fff',border:'1px solid #e5eaf2',borderRadius:9,padding:10,marginTop:8,fontSize:12}}><div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><b>{r.attendance_date} · {r.field_name==='check_in_at'?'Check-In':'Check-Out'}</b><b style={{color:r.status==='approved'?'#16803c':r.status==='rejected'?'#b42318':'#a15c00'}}>{String(r.status).toUpperCase()}</b></div><div style={{marginTop:5}}>Before: {r.old_value?new Date(r.old_value).toLocaleString('en-IN'):'Not recorded'} → Requested: {r.requested_value?new Date(r.requested_value).toLocaleString('en-IN'):'Punch తొలగించాలి'}</div><div>Reason: {r.reason}</div>{r.admin_note&&<div>Reply: {r.admin_note}</div>}</article>)}
            {!attendanceCorrectionRequests.length&&<p style={{fontSize:12,color:'#667085'}}>ఇంకా Attendance Correction Requests లేవు.</p>}
          </section>
        </div>}
      </section>}
      {active==='notifications' && <section style={{...panel,padding:20}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><h3 style={{marginTop:0}}>♧ Notifications & App Updates</h3><button type="button" onClick={loadEmployeeComms} style={btn}>Refresh</button></div><p style={{fontSize:12,color:'#667085'}}>గత 30 రోజుల Notifications మాత్రమే చూపబడతాయి.</p>{employeeNotifications.map(n=><article key={n.id} style={{border:'1px solid #e5eaf2',borderRadius:10,padding:12,marginTop:9}}><b>{n.title}</b><p style={{whiteSpace:'pre-wrap',fontSize:13,margin:'6px 0'}}>{n.message}</p><small style={{color:'#667085'}}>{new Date(n.created_at).toLocaleString('en-IN')}</small></article>)}{!employeeNotifications.length&&<p style={{color:'#667085'}}>Notifications లేవు.</p>}</section>}
      {active==='chat' && <section style={{...panel,padding:16}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><h3 style={{marginTop:0}}>☏ Team Chat</h3><button type="button" onClick={loadEmployeeComms} style={btn}>Refresh</button></div><p style={{fontSize:12,color:'#667085'}}>Messages & Photos 7 రోజులు మాత్రమే ఉంటాయి. JPG / PNG / WEBP · 2 MB గరిష్టం · Videos Blocked.</p><div style={{maxHeight:430,overflowY:'auto',background:'#f5f7fb',borderRadius:12,padding:10}}>{teamChatMessages.map(m=><article key={m.id} style={{background:'#fff',border:'1px solid #e5eaf2',borderRadius:10,padding:10,margin:'7px 0',maxWidth:'92%'}}><b style={{fontSize:12}}>{m.employee?.full_name||m.employee?.employee_code||'Employee'}</b>{m.message_text&&<p style={{whiteSpace:'pre-wrap',margin:'5px 0',fontSize:13}}>{m.message_text}</p>}{m.image_url&&<img src={m.image_url} alt="Team chat attachment" style={{display:'block',maxWidth:'min(100%,360px)',maxHeight:280,objectFit:'contain',borderRadius:8,marginTop:7}}/>}<small style={{color:'#98a2b3'}}>{new Date(m.created_at).toLocaleString('en-IN')}</small></article>)}{!teamChatMessages.length&&<p style={{textAlign:'center',color:'#667085'}}>ఇంకా Messages లేవు.</p>}</div><form onSubmit={sendTeamChatMessage} style={{display:'grid',gap:9,marginTop:12}}><textarea rows={2} maxLength={2000} value={teamChatDraft} onChange={e=>setTeamChatDraft(e.target.value)} placeholder="Message టైప్ చేయండి…" style={field}/><input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>setTeamChatImage(e.target.files?.[0]||null)} /><div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button disabled={teamChatBusy||(!teamChatDraft.trim()&&!teamChatImage)} style={btn}>{teamChatBusy?'Sending…':'Send Message'}</button><button type="button" onClick={()=>{setActive('dashboard');}} style={{...btn,background:'#667085'}}>Back</button></div>{teamChatNotice&&<small role="status">{teamChatNotice}</small>}</form></section>}
      {busy && <p style={{color:'#667085'}}>దయచేసి వేచి ఉండండి…</p>}
          </main>
      {selectedSaleForDetails && <div role='dialog' aria-modal='true' aria-label='Sale Details' onClick={()=>setSelectedSaleForDetails(null)} style={{position:'fixed',inset:0,zIndex:9998,background:'#07152dcc',display:'flex',alignItems:'center',justifyContent:'center',padding:14}}><section onClick={e=>e.stopPropagation()} style={{width:'min(760px,100%)',maxHeight:'90vh',overflowY:'auto',background:'#fff',borderRadius:18,padding:20,boxShadow:'0 20px 70px #0006'}}><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10}}><div><div style={{fontSize:11,fontWeight:800,color:'#a87922'}}>DIGI KART DIGITALS · SALE REPORT</div><h3 style={{margin:'5px 0'}}>Sale Details · {selectedSaleForDetails.sale_code}</h3></div><button type='button' onClick={()=>setSelectedSaleForDetails(null)} style={{border:0,background:'#eef2f7',borderRadius:9,padding:'8px 12px',fontSize:20}}>×</button></div>{(()=>{const sale=selectedSaleForDetails;const c=Array.isArray(sale.customer)?sale.customer[0]:sale.customer||{};const approval=saleApprovalState(sale);return <><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:9,marginTop:12}}>{[['Customer',c.full_name||'—'],['Mobile',c.mobile_number||'—'],['Sale Date',sale.sale_date||sale.created_at?.slice(0,10)||'—'],['Sale Status',sale.status||'—'],['Sale Closer',sale.sale_closer_id||'—'],['Incentive Approval',approval==='pending'?'Pending Approval':approval==='approved'?'Approved — Employee Edit Locked':approval==='unknown'?'Status unavailable — Contact Admin':'Not editable — Contact Admin']].map(([k,v])=><div key={k} style={{background:'#f6f8fc',borderRadius:10,padding:11}}><small style={{color:'#667085'}}>{k}</small><div style={{fontWeight:750,marginTop:4,overflowWrap:'anywhere'}}>{v}</div></div>)}</div><h4 style={{margin:'18px 0 8px'}}>Products / Sale Items ({(sale.items||[]).length})</h4>{(sale.items||[]).map((it,i)=><article key={it.id||i} style={{border:'1px solid #e4eaf3',borderRadius:10,padding:12,marginTop:8}}><b>{it.product_name||it.product_category||'Product'} · {it.brand||''} {it.model||''}</b><div style={{fontSize:13,color:'#475467',marginTop:5}}>Qty: {it.quantity||1} · Unit Price: ₹{Number(it.unit_price||0).toLocaleString('en-IN')} · Line Amount: ₹{Number(it.line_amount??(Number(it.unit_price||0)*Number(it.quantity||1))).toLocaleString('en-IN')}</div><div style={{fontSize:12,color:'#667085',marginTop:5}}>Installation: {it.installation_required?'Yes':'No'} · Exchange: {it.exchange_required?'Yes':'No'} · WiFi: {it.wifi_required?'Yes':'No'}</div>{it.remarks&&<div style={{fontSize:12,marginTop:5}}>Remarks: {it.remarks}</div>}</article>)}{sale.remarks&&<p style={{fontSize:13,whiteSpace:'pre-wrap'}}>Sale Remarks: {sale.remarks}</p>}<div style={{display:'flex',gap:9,flexWrap:'wrap',marginTop:16}}>{approval==='pending'?<button type='button' onClick={()=>{setCorrectionDraft({module:'sales',record_ref:sale.sale_code||sale.id,field_name:'',old_value:'',new_value:'',reason:''});setSelectedSaleForDetails(null);setCorrectionOpen(true);}} style={{...btn,background:'#6d3cc3'}}>Request Sale Correction</button>:<div style={{fontSize:12,color:'#80520a',background:'#fff7e8',padding:11,borderRadius:9}}>Employee Correction Request అందుబాటులో లేదు. Incentive Approval స్థితి Pending అని నిర్ధారించిన తర్వాత మాత్రమే Request పంపవచ్చు. Approved Sale మార్పులు Admin ద్వారానే చేయాలి.</div>}</div></>})()}</section></div>}
      {attendanceCorrectionOpen && <div role="dialog" aria-modal="true" aria-label="Attendance Correction Request" onClick={()=>setAttendanceCorrectionOpen(false)} style={{position:'fixed',inset:0,zIndex:10002,background:'#07152dcc',display:'flex',alignItems:'center',justifyContent:'center',padding:14}}>
        <section onClick={e=>e.stopPropagation()} style={{width:'min(520px,100%)',maxHeight:'90vh',overflowY:'auto',background:'#fff',borderRadius:16,padding:18,boxShadow:'0 20px 70px #0006'}}>
          <h3 style={{margin:'0 0 6px',color:'#17366f'}}>Attendance Punch Correction</h3><p style={{fontSize:12,color:'#667085'}}>తప్పుగా నమోదైన Punch సమయాన్ని సరిచేయడానికి Admin‌కు Request పంపండి. Admin Approval వరకు అసలు రికార్డు మారదు.</p>
          <form onSubmit={submitAttendanceCorrectionRequest} style={{display:'grid',gap:10}}>
            <div style={{fontSize:13}}><b>Date:</b> {attendanceCorrectionDraft.attendance_date} · <b>Field:</b> {attendanceCorrectionDraft.field_name==='check_in_at'?'Check-In':'Check-Out'}</div>
            <label style={{fontSize:12,fontWeight:700}}>ప్రస్తుత సమయం</label><div style={{padding:10,background:'#f4f6fa',borderRadius:8,fontSize:13}}>{attendanceCorrectionDraft.old_value?new Date(attendanceCorrectionDraft.old_value).toLocaleString('en-IN'):'Punch నమోదు కాలేదు'}</div>
            <label style={{fontSize:12,fontWeight:700}}>సరైన సమయం *</label><input required={!attendanceCorrectionRemovePunch} disabled={attendanceCorrectionRemovePunch} type="datetime-local" value={attendanceCorrectionDraft.new_value} onChange={e=>setAttendanceCorrectionDraft(v=>({...v,new_value:e.target.value}))} style={{width:'100%',padding:11,border:'1px solid #cbd5e1',borderRadius:8,boxSizing:'border-box',opacity:attendanceCorrectionRemovePunch?0.5:1}}/>
            <label style={{display:'flex',gap:8,alignItems:'center',fontSize:13,color:'#9b2c2c'}}><input type="checkbox" checked={attendanceCorrectionRemovePunch} onChange={e=>setAttendanceCorrectionRemovePunch(e.target.checked)}/> పొరపాటున పడిన ఈ Punch‌ను తొలగించాలి (Admin Approval అవసరం)</label>
            <label style={{fontSize:12,fontWeight:700}}>Correction కారణం *</label><textarea required maxLength={1000} rows={3} value={attendanceCorrectionDraft.reason} onChange={e=>setAttendanceCorrectionDraft(v=>({...v,reason:e.target.value}))} placeholder="ఉదా: పొరపాటున Check-Out బటన్ నొక్కాను" style={{width:'100%',padding:10,border:'1px solid #cbd5e1',borderRadius:8,boxSizing:'border-box'}}/>
            {attendanceCorrectionNotice&&<p role="status" style={{fontSize:12,color:attendanceCorrectionNotice.startsWith('✓')?'#16803c':'#b42318'}}>{attendanceCorrectionNotice}</p>}
            <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button disabled={attendanceCorrectionBusy} style={{...btn,background:'#6d3cc3'}}>{attendanceCorrectionBusy?'Sending…':'Send to Admin'}</button><button type="button" onClick={()=>setAttendanceCorrectionOpen(false)} style={{...btn,background:'#667085'}}>Cancel</button></div>
          </form>
        </section>
      </div>}
      {correctionOpen && <div role="dialog" aria-modal="true" aria-label="Global Correction Request" onClick={()=>setCorrectionOpen(false)} style={{position:'fixed',inset:0,zIndex:10000,background:'#07152dcc',display:'flex',alignItems:'center',justifyContent:'center',padding:14}}>
        <section onClick={e=>e.stopPropagation()} style={{width:'min(680px,100%)',maxHeight:'90vh',overflowY:'auto',background:'#fff',borderRadius:18,padding:20,boxShadow:'0 20px 70px #0006'}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10}}><div><div style={{fontSize:11,fontWeight:800,color:'#a87922',letterSpacing:1}}>DIGI KART DIGITALS · GLOBAL CONTROL</div><h3 style={{margin:'5px 0'}}>Request a Correction</h3><p style={{margin:0,fontSize:12,color:'#667085'}}>అన్ని Modulesలోని తప్పు వివరాల సవరణ కోసం Admin‌కు Request పంపండి.</p></div><button type="button" onClick={()=>setCorrectionOpen(false)} style={{border:0,background:'#eef2f7',borderRadius:9,padding:'8px 12px',fontSize:20}}>×</button></div>
          <form onSubmit={submitCorrectionRequest} style={{marginTop:16,display:'grid',gap:11}}>
            <div>{label('Module *')}<select value={correctionDraft.module} onChange={e=>setCorrectionDraft(v=>({...v,module:e.target.value}))} style={field}><option value="leads">Leads / Customers</option><option value="followups">Follow-ups</option><option value="sales">Sales Entry</option><option value="exchanges">Exchange</option><option value="installations">Installations / Service</option><option value="attendance">Attendance</option><option value="incentives">Incentives</option><option value="employees">Employee Records</option><option value="other">Other</option></select></div>
            <div>{label('Record Reference / Code / ID *')}<input required value={correctionDraft.record_ref} onChange={e=>setCorrectionDraft(v=>({...v,record_ref:e.target.value}))} style={field} placeholder="ఉదా: LED-... / Sale Code / Task Code"/></div>
            <div>{label('ఏ Field తప్పుగా ఉంది? *')}<input required value={correctionDraft.field_name} onChange={e=>setCorrectionDraft(v=>({...v,field_name:e.target.value}))} style={field} placeholder="ఉదా: Customer Name / Date / Status"/></div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}><div>{label('ప్రస్తుత విలువ')}<textarea value={correctionDraft.old_value} onChange={e=>setCorrectionDraft(v=>({...v,old_value:e.target.value}))} rows={3} style={field}/></div><div>{label('సరైన విలువ *')}<textarea required value={correctionDraft.new_value} onChange={e=>setCorrectionDraft(v=>({...v,new_value:e.target.value}))} rows={3} style={field}/></div></div>
            <div>{label('Correction ఎందుకు కావాలి? *')}<textarea required maxLength={3000} value={correctionDraft.reason} onChange={e=>setCorrectionDraft(v=>({...v,reason:e.target.value}))} rows={3} style={field} placeholder="తప్పు ఎలా జరిగింది, ఎందుకు సరిచేయాలి వివరించండి"/></div>
            <div style={{background:'#fff7e8',border:'1px solid #f0d7a7',padding:11,borderRadius:10,fontSize:12,color:'#80520a'}}>గమనిక: Request పంపిన వెంటనే అసలు Record మారదు. Admin పరిశీలించి Approve / Reject చేస్తారు. Before / After వివరాలు Correction Historyలో భద్రపరచబడతాయి.</div>
            <div style={{display:'flex',gap:9,flexWrap:'wrap'}}><button type="submit" disabled={busy} style={{...btn,background:'#6d3cc3'}}>{busy?'Sending...':'Submit Correction Request'}</button><button type="button" onClick={()=>setCorrectionOpen(false)} style={{...btn,background:'#667085'}}>Cancel</button></div>
          </form>
          <h4 style={{margin:'22px 0 8px'}}>My Correction Requests ({correctionRequests.length})</h4>
          {correctionRequests.map(r=><article key={r.id} style={{border:'1px solid #e5eaf2',borderRadius:10,padding:11,marginTop:8}}><div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><b>{String(r.module).toUpperCase()} · {r.record_ref}</b><b style={{fontSize:11,color:r.status==='approved'?'#16803c':r.status==='rejected'?'#b42318':'#a15c00'}}>{String(r.status).toUpperCase()}</b></div><div style={{fontSize:12,color:'#475467',marginTop:5}}>{r.field_name}: {r.old_value||'—'} → {r.new_value}</div><div style={{fontSize:11,color:'#667085',marginTop:4}}>Reason: {r.reason} · {new Date(r.created_at).toLocaleString('en-IN')}</div>{r.admin_note&&<div style={{fontSize:12,marginTop:5}}>Admin Note: {r.admin_note}</div>}</article>)}
          {!correctionRequests.length&&<p style={{fontSize:12,color:'#667085'}}>ఇంకా Correction Requests లేవు.</p>}
        </section>
      </div>}
      {customerPopupOpen && <div role="dialog" aria-modal="true" aria-label="Customer 360 profile" onClick={()=>closeCustomer360()} style={{position:'fixed',inset:0,zIndex:9999,background:'rgba(5,16,39,.76)',backdropFilter:'blur(7px)',display:'flex',alignItems:'center',justifyContent:'center',padding:16}}>
          <section className="dk-c360-modal" onClick={e=>e.stopPropagation()} style={{width:'min(980px, calc(100vw - 24px))',maxWidth:'calc(100vw - 24px)',maxHeight:'calc(100dvh - 24px)',overflowY:'auto',overflowX:'hidden',borderRadius:22,background:'linear-gradient(145deg,#fff 0%,#f4f7ff 60%,#fffaf0 100%)',boxShadow:'0 24px 80px #0008',border:'1px solid #d7b66d',boxSizing:'border-box'}}>
            <style>{`
              .dk-c360-modal, .dk-c360-modal * { box-sizing: border-box; }
              .dk-c360-grid { display:grid; grid-template-columns:minmax(0,.8fr) minmax(0,2fr); gap:18px; }
              .dk-c360-grid > * { min-width:0; }
              .dk-c360-info-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:10px; }
              .dk-c360-history-card { overflow-wrap:anywhere; word-break:break-word; }
              @media (max-width:700px) {
                .dk-c360-modal { width:calc(100vw - 16px)!important; max-width:calc(100vw - 16px)!important; max-height:calc(100dvh - 16px)!important; border-radius:16px!important; }
                .dk-c360-modal header { padding:14px 15px!important; }
                .dk-c360-modal header div[style*="font-size: 22px"] { font-size:19px!important; }
                .dk-c360-modal > div { padding:12px!important; }
                .dk-c360-grid { grid-template-columns:minmax(0,1fr)!important; gap:12px!important; }
                .dk-c360-grid > div { width:100%; }
                .dk-c360-info-grid { grid-template-columns:minmax(0,1fr)!important; }
                .dk-c360-modal article { padding:10px!important; }
                .dk-c360-modal button { max-width:100%; }
              }
            `}</style>
            <header style={{padding:'18px 22px',background:'linear-gradient(110deg,#071d49,#123d83 68%,#1b5598)',color:'#fff',display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}>
              <div><div style={{fontSize:11,letterSpacing:2,color:'#f2d48c',fontWeight:800}}>DIGI KART DIGITALS · CUSTOMER 360°</div><div style={{fontSize:22,fontWeight:800,marginTop:4}}>Customer Profile</div><div style={{fontSize:12,opacity:.8}}>Customer History · Leads · Follow-ups</div></div>
              <button type="button" onClick={()=>closeCustomer360()} aria-label="Close" style={{border:'1px solid #ffffff55',background:'#ffffff18',color:'#fff',borderRadius:10,width:40,height:40,fontSize:22,cursor:'pointer'}}>×</button>
            </header>
            <div style={{padding:20}}>
              <div className="dk-c360-grid">
                <div style={{background:'#fff',border:'1px solid #e4e8f0',borderRadius:16,padding:16,textAlign:'center'}}>
                  {customerPhotoPreview ? <img src={customerPhotoPreview} alt="Customer profile" style={{width:124,height:124,borderRadius:'50%',objectFit:'cover',border:'4px solid #f0d58e',boxShadow:'0 5px 20px #102d6120'}}/> : <div style={{width:124,height:124,borderRadius:'50%',margin:'0 auto',display:'grid',placeItems:'center',fontSize:48,background:'linear-gradient(135deg,#102d61,#2670c9)',color:'#f5d991'}}>👤</div>}
                  <div style={{fontWeight:800,fontSize:18,color:'#102d61',marginTop:12}}>{leadCustomerMatch?.full_name || combinedLeadCustomerName || 'New Customer'}</div>
                  <div style={{fontSize:13,color:'#64748b',marginTop:4}}>{leadForm.mobile}</div>
                  <div style={{fontSize:12,color:'#64748b',marginTop:5}}>{leadCustomerMatch?.address || leadForm.address || 'Address not added'}</div>
                  <div style={{marginTop:16,textAlign:'left',paddingTop:14,borderTop:'1px solid #edf0f5'}}>
                    <label style={{fontSize:12,fontWeight:800,color:'#344767'}}>Customer Photo Upload</label>
                    <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{const f=e.target.files?.[0];setCustomerPhotoFile(f||null);setCustomerPhotoStatus(f ? `ఎంచుకున్న Photo: ${f.name} · Save చేయడానికి Upload Photo నొక్కండి.` : '');if(f)setCustomerPhotoPreview(URL.createObjectURL(f));}} style={{display:'block',width:'100%',fontSize:12,marginTop:8}}/>
                    {customerPhotoStatus && <div role="status" aria-live="polite" style={{marginTop:9,padding:10,borderRadius:9,background:customerPhotoStatus.startsWith('✓')?'#e9f8ee':customerPhotoStatus.startsWith('✕')?'#fff0f0':'#eef5ff',color:customerPhotoStatus.startsWith('✓')?'#176b36':customerPhotoStatus.startsWith('✕')?'#a12626':'#174a83',fontSize:12,fontWeight:700,lineHeight:1.5,overflowWrap:'anywhere'}}>{customerPhotoStatus}</div>}
                    <button type="button" disabled={customerPhotoUploading || !customerPhotoFile || !leadCustomerMatch?.id} onClick={uploadCustomerPhoto} style={{...btn,width:'100%',marginTop:9,background:'#c59a42',color:'#14213d'}}>{customerPhotoUploading?'Uploading...':'Upload Photo'}</button>
                    {!leadCustomerMatch?.id && <div style={{fontSize:11,color:'#8a5a12',marginTop:7}}>కొత్త Customer Photoను Lead Save చేసిన తర్వాత మళ్లీ Search చేసి Upload చేయండి.</div>}
                  </div>
                </div>
                <div style={{display:'flex',flexDirection:'column',gap:12}}>
                  <div style={{background:'#fff',border:'1px solid #e4e8f0',borderRadius:16,padding:16}}>
                    <div style={{fontWeight:800,color:'#102d61',marginBottom:10}}>Customer Information</div>
                    <div className="dk-c360-info-grid" style={{fontSize:13}}>
                      <div><div style={{color:'#7a8495'}}>Customer Name</div><b>{leadCustomerMatch?.full_name || combinedLeadCustomerName || '—'}</b></div>
                      <div><div style={{color:'#7a8495'}}>Mobile Number</div><b>{leadForm.mobile}</b></div>
                      <div style={{gridColumn:'1/-1'}}><div style={{color:'#7a8495'}}>Address / Area</div><b>{leadCustomerMatch?.address || leadForm.address || '—'}</b></div>
                    </div>
                  </div>
                  <div style={{background:'#fff',border:'1px solid #e4e8f0',borderRadius:16,padding:16}}>
                    <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center',flexWrap:'wrap'}}><b style={{color:'#102d61'}}>Lead & Follow-up Timeline</b><span style={{fontSize:11,color:'#8a6a2a'}}>READ ONLY HISTORY</span></div>
                    {(leadCustomerHistory?.leads || []).length ? leadCustomerHistory.leads.map((item,index)=><article className="dk-c360-history-card" key={item.lead_id||index} style={{marginTop:10,padding:12,borderRadius:12,border:'1px solid #e6eaf1',background:'#f9fbff'}}>
                      <div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><b>{item.lead_code || 'Lead'} · {item.product_category || '—'}</b><span style={{fontSize:11,fontWeight:800,color:['converted','closed','sold'].includes(String(item.status||'').toLowerCase())?'#16803c':'#1756a9'}}>{String(item.status||'—').replaceAll('_',' ').toUpperCase()}</span></div>
                      <div style={{fontSize:12,lineHeight:1.7,color:'#526078',marginTop:5}}>Lead Owner: {item.lead_owner_name||'—'}<br/>Created: {item.created_at?new Date(item.created_at).toLocaleString('en-IN'):'—'}{item.closed_at?` · Closed: ${new Date(item.closed_at).toLocaleString('en-IN')}`:''}<br/>Sale Completed: {item.has_completed_sale?'Yes':'No'}{item.reopen_cycle_type?` · Reopen Cycle: ${item.reopen_cycle_type}`:''}{item.brand_model?` · ${item.brand_model}`:''}</div>
                      {(item.followups||[]).length>0 && <details style={{marginTop:7}}><summary style={{cursor:'pointer',fontSize:12,fontWeight:700}}>Follow-ups ({item.followups.length})</summary>{item.followups.map((f,fi)=><div key={fi} style={{fontSize:12,padding:'6px 0',borderTop:'1px solid #edf0f4'}}>{f.scheduled_at?new Date(f.scheduled_at).toLocaleString('en-IN'):'—'} · {f.status||'—'} · {f.customer_response||f.notes||'—'}</div>)}</details>}
                    </article>) : <div style={{padding:14,marginTop:10,borderRadius:10,background:'#f6f8fc',fontSize:13,color:'#667085'}}>ఈ Customer‌కు పాత Lead History లేదు.</div>}
                  </div>
                  <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:8}}>
                    {['Purchases','Finance','Service & Installations'].map(t=><div key={t} style={{borderRadius:11,padding:12,background:'#eef3fb',textAlign:'center',fontSize:12,fontWeight:800,color:'#526078'}}>{t}<div style={{fontSize:10,fontWeight:500,marginTop:4}}>ఈ డేటా ఈ స్క్రీన్‌కు ఇంకా అనుసంధానం కాలేదు</div></div>)}
                  </div>
                </div>
              </div>
            </div>
            <footer style={{padding:'12px 20px',borderTop:'1px solid #e8ebf2',display:'flex',justifyContent:'flex-end'}}><button type="button" onClick={()=>closeCustomer360()} style={{...btn,background:'#102d61'}}>Close Profile</button></footer>
          </section>
        </div>}
      </div>
    </div>
  </>;
}


function AdminCustomerMaster({ onClose, customerId = null }) {
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [selected, setSelected] = useState(null);
  const [draft, setDraft] = useState({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const immutableFields = new Set(['id','created_at','updated_at','created_by','created_by_employee_id','lead_owner_id','original_lead_owner_id','owner_id','photo_path']);
  const editableEntries = Object.entries(draft).filter(([key,value]) => !immutableFields.has(key) && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'));
  useEffect(() => {
    if (!customerId) return;
    let active = true;
    setLoading(true); setError(''); setMessage('');
    (async () => {
      try {
        const { data, error: queryError } = await supabase.from('customers').select('*').eq('id', customerId).single();
        if (queryError) throw queryError;
        if (!active) return;
        setRows([data]);
        setSelected(data);
        const values = {};
        Object.entries(data || {}).forEach(([key,value]) => { if (!immutableFields.has(key) && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) values[key] = value; });
        setDraft(values);
      } catch (e) { if (active) setError(e?.message || 'Customer వివరాలు లోడ్ కాలేదు.'); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [customerId]);

  async function findCustomers(event) {
    event?.preventDefault?.();
    const q = search.trim();
    if (!q) { setError('Customer పేరు లేదా Mobile Number నమోదు చేయండి.'); return; }
    setLoading(true); setError(''); setMessage(''); setSelected(null); setDraft({});
    try {
      const safe = q.replace(/[%,]/g, ' ').trim();
      const { data, error: queryError } = await supabase.from('customers').select('*')
        .or(`full_name.ilike.%${safe}%,mobile_number.ilike.%${safe}%`)
        .order('created_at', { ascending: false }).limit(50);
      if (queryError) throw queryError;
      setRows(data || []);
      if (!(data || []).length) setMessage('ఈ Searchకు Customer రికార్డులు దొరకలేదు.');
    } catch (e) { setError(e?.message || 'Customer Search విఫలమైంది.'); }
    finally { setLoading(false); }
  }

  function chooseCustomer(row) {
    setSelected(row);
    const values = {};
    Object.entries(row || {}).forEach(([key,value]) => {
      if (!immutableFields.has(key) && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) values[key] = value;
    });
    setDraft(values); setError(''); setMessage('');
  }

  async function saveCustomer() {
    if (!selected?.id || saving) return;
    const mobile = String(draft.mobile_number || '').replace(/\D/g,'');
    if (mobile && mobile.length !== 10) { setError('Mobile Number తప్పనిసరిగా 10 అంకెలు ఉండాలి.'); return; }
    setSaving(true); setError(''); setMessage('');
    try {
      if (mobile) {
        const { data: duplicates, error: duplicateError } = await supabase.from('customers').select('id').eq('mobile_number', mobile).neq('id', selected.id).limit(1);
        if (duplicateError) throw duplicateError;
        if ((duplicates || []).length) throw new Error('ఈ Mobile Number ఇప్పటికే మరో Customerకి ఉంది. Duplicate కాకుండా వేరే Number నమోదు చేయండి.');
      }
      const updates = {};
      for (const [key,value] of editableEntries) if (draft[key] !== selected[key]) updates[key] = value;
      if (!Object.keys(updates).length) { setMessage('మార్పులు ఏవీ లేవు.'); return; }
      // Only the customers row is updated. Lead ownership and all lead/sale/service records remain untouched.
      const { data, error: updateError } = await supabase.from('customers').update(updates).eq('id', selected.id).select('*').single();
      if (updateError) throw updateError;
      chooseCustomer(data);
      setRows(current => current.map(row => row.id === data.id ? data : row));
      setMessage('✓ Customer వివరాలు Update అయ్యాయి. Lead Owner / Lead History మారలేదు.');
    } catch (e) { setError(e?.message || 'Customer వివరాలు Save కాలేదు.'); }
    finally { setSaving(false); }
  }

  return <div style={{position:'fixed',inset:0,zIndex:100020,background:'#071b49aa',display:'grid',placeItems:'center',padding:14}}>
    <section style={{background:'#fff',borderRadius:16,padding:20,width:'min(980px,98vw)',maxHeight:'92vh',overflow:'auto',boxShadow:'0 18px 60px #0004'}}>
      <header style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}><div><h2 style={{margin:'0 0 4px',color:'#17366f'}}>Customer Details · Master Management</h2><div style={{fontSize:12,color:'#667085'}}>Admin Only · Selected Customer వివరాలు · Customer ID / Lead Owner మార్చలేరు</div></div><button type="button" onClick={onClose} style={{padding:'9px 14px'}}>Close</button></header>
      <form onSubmit={findCustomers} style={{display:'flex',gap:8,marginTop:16,flexWrap:'wrap'}}><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Customer Name / Mobile Number" style={{flex:'1 1 260px',padding:12,border:'1px solid #cbd5e1',borderRadius:9}}/><button disabled={loading} type="submit" style={{background:'#174b91',color:'#fff',border:0,borderRadius:9,padding:'11px 18px',fontWeight:800}}>{loading?'Searching…':'Search Customer'}</button></form>
      {error&&<div role="alert" style={{marginTop:12,padding:11,background:'#fff1f2',color:'#b42318',borderRadius:8}}>{error}</div>}
      {message&&<div role="status" style={{marginTop:12,padding:11,background:'#ecfdf3',color:'#067647',borderRadius:8}}>{message}</div>}
      {rows.length>0&&<div style={{marginTop:14,display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:8}}>{rows.map(row=><button type="button" key={row.id} onClick={()=>chooseCustomer(row)} style={{textAlign:'left',padding:12,border:selected?.id===row.id?'2px solid #174b91':'1px solid #dce4ef',borderRadius:9,background:selected?.id===row.id?'#eff6ff':'#fff'}}><b>{row.full_name||'Name unavailable'}</b><div style={{fontSize:12,color:'#667085',marginTop:4}}>{row.mobile_number||'No Mobile'} · {row.address||'No Address'}</div></button>)}</div>}
      {selected&&<div style={{marginTop:18,border:'1px solid #dce4ef',borderRadius:12,padding:14}}><h3 style={{margin:'0 0 12px',color:'#17366f'}}>Customer Information · View / Edit</h3><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12}}>{editableEntries.map(([key,value])=><label key={key} style={{display:'grid',gap:5,fontSize:12,fontWeight:750,color:'#344054'}}><span>{key.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase())}</span>{typeof value==='boolean'?<input type="checkbox" checked={!!draft[key]} onChange={e=>setDraft(v=>({...v,[key]:e.target.checked}))}/>:<input value={draft[key]??''} onChange={e=>setDraft(v=>({...v,[key]:typeof value==='number'?(e.target.value===''?'':Number(e.target.value)):e.target.value}))} style={{padding:10,border:'1px solid #cbd5e1',borderRadius:8,minWidth:0}}/>}</label>)}</div><div style={{marginTop:14,display:'flex',gap:9,flexWrap:'wrap'}}><button type="button" disabled={saving} onClick={saveCustomer} style={{background:'#087e70',color:'#fff',border:0,borderRadius:9,padding:'11px 18px',fontWeight:800}}>{saving?'Saving…':'Save Customer Changes'}</button><span style={{fontSize:11,color:'#667085',alignSelf:'center'}}>Customer row మాత్రమే Update అవుతుంది. Original Lead Owner మారదు.</span></div></div>}
    </section>
  </div>;
}


function AdminCorrectionInbox({ onClose }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [noteDrafts, setNoteDrafts] = useState({});
  const [error, setError] = useState('');
  const [attendanceRows, setAttendanceRows] = useState([]);
  const [attendanceNotes, setAttendanceNotes] = useState({});
  async function refresh() {
    setLoading(true); setError('');
    const attendanceResult = await supabase.from('attendance_correction_requests').select('id,attendance_record_id,attendance_date,field_name,old_value,requested_value,reason,status,admin_note,created_at,employee:employees!attendance_correction_requests_employee_id_fkey(full_name,employee_code)').order('created_at',{ascending:false}).limit(300);
    if (attendanceResult.error) setError('Attendance Requests: '+attendanceResult.error.message); else setAttendanceRows(attendanceResult.data || []);
    const { data, error } = await supabase.from('correction_requests')
      .select('id,module,record_ref,field_name,old_value,new_value,reason,status,admin_note,requested_by,created_at')
      .order('created_at',{ascending:false}).limit(300);
    if (error) setError(error.message); else setRows(data || []);
    setLoading(false);
  }
  useEffect(()=>{refresh();},[]);
  async function decide(row,status) {
    const note = (noteDrafts[row.id] || '').trim();
    if (status === 'rejected' && !note) { setError('Reject చేయడానికి కారణం తప్పనిసరి.'); return; }
    setLoading(true); setError('');
    const { error } = await supabase.from('correction_requests').update({
      status, admin_note: note || null, reviewed_at: new Date().toISOString()
    }).eq('id',row.id).eq('status','pending');
    if (error) setError(error.message);
    await refresh();
  }
  async function decideAttendance(row, decision) {
    const note = String(attendanceNotes[row.id] || '').trim();
    if (decision === 'rejected' && !note) { setError('Reject చేయడానికి కారణం తప్పనిసరి.'); return; }
    setLoading(true); setError('');
    const {error} = await supabase.rpc('admin_decide_attendance_correction',{p_request_id:row.id,p_decision:decision,p_admin_note:note||null});
    if (error) setError(error.message);
    await refresh();
  }
  return <div style={{position:'fixed',inset:0,zIndex:100001,background:'#07152de8',display:'flex',justifyContent:'center',alignItems:'center',padding:12}}>
    <section style={{width:'min(1000px,100%)',maxHeight:'92vh',overflow:'auto',background:'#f7f9fd',borderRadius:16,padding:18}}>
      <div style={{display:'flex',justifyContent:'space-between',gap:10,alignItems:'center',flexWrap:'wrap'}}><div><h2 style={{margin:0,color:'#102d61'}}>Global Correction Center</h2><p style={{margin:'5px 0',fontSize:13,color:'#667085'}}>All Modules · Before / After · Approval History</p></div><div style={{display:'flex',gap:8}}><button onClick={refresh} style={{padding:9}}>Refresh</button><button onClick={onClose} style={{padding:9}}>Close</button></div></div>
      {error&&<p style={{background:'#fff0f0',color:'#a12626',padding:10,borderRadius:8}}>{error}</p>}
      {loading&&<p>Loading...</p>}
      <section style={{marginTop:14,padding:13,border:'1px solid #d7c9f5',borderRadius:12,background:'#faf8ff'}}>
        <h3 style={{margin:'0 0 8px',color:'#55349a'}}>Attendance Punch Corrections ({attendanceRows.filter(x=>x.status==='pending').length} Pending)</h3>
        {attendanceRows.map(r=><article key={r.id} style={{background:'#fff',border:'1px solid #e5e0f1',borderRadius:10,padding:12,marginTop:8}}>
          <div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><b>{r.employee?.full_name||'Employee'} ({r.employee?.employee_code||'—'}) · {r.attendance_date} · {r.field_name==='check_in_at'?'Check-In':'Check-Out'}</b><b style={{color:r.status==='approved'?'#16803c':r.status==='rejected'?'#b42318':'#a15c00'}}>{String(r.status).toUpperCase()}</b></div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:8,marginTop:8}}><div style={{padding:9,background:'#fff2f0',borderRadius:8}}><b>Before</b><div>{r.old_value?new Date(r.old_value).toLocaleString('en-IN'):'Not recorded'}</div></div><div style={{padding:9,background:'#eefaf2',borderRadius:8}}><b>Requested Time</b><div>{r.requested_value?new Date(r.requested_value).toLocaleString('en-IN'):'REMOVE PUNCH (clear time)'}</div></div></div>
          <p style={{fontSize:13,margin:'8px 0'}}>Reason: {r.reason}</p><small style={{color:'#667085'}}>Requested: {new Date(r.created_at).toLocaleString('en-IN')}</small>
          {r.admin_note&&<p style={{fontSize:12}}>Admin Note: {r.admin_note}</p>}
          {r.status==='pending'&&<><textarea rows={2} value={attendanceNotes[r.id]||''} onChange={e=>setAttendanceNotes(v=>({...v,[r.id]:e.target.value}))} placeholder="Admin note / Reject reason" style={{width:'100%',marginTop:8,padding:9,border:'1px solid #ccd4e0',borderRadius:8,boxSizing:'border-box'}}/><div style={{display:'flex',gap:8,marginTop:8}}><button disabled={loading} onClick={()=>decideAttendance(r,'approved')} style={{background:'#16803c',color:'#fff',border:0,borderRadius:8,padding:'9px 13px'}}>Approve & Apply Time</button><button disabled={loading} onClick={()=>decideAttendance(r,'rejected')} style={{background:'#b42318',color:'#fff',border:0,borderRadius:8,padding:'9px 13px'}}>Reject</button></div></>}
        </article>)}
        {!attendanceRows.length&&<p style={{fontSize:12,color:'#667085'}}>Attendance Punch Correction Requests లేవు.</p>}
      </section>
      {rows.map(r=><article key={r.id} style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:12,padding:14,marginTop:10}}>
        <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{String(r.module).toUpperCase()} · {r.record_ref} · {r.field_name}</b><b style={{color:r.status==='approved'?'#16803c':r.status==='rejected'?'#b42318':'#a15c00'}}>{String(r.status).toUpperCase()}</b></div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:8,marginTop:10}}><div style={{background:'#fff4f1',padding:10,borderRadius:8}}><b>Before</b><p style={{whiteSpace:'pre-wrap',margin:'5px 0'}}>{r.old_value||'—'}</p></div><div style={{background:'#effaf3',padding:10,borderRadius:8}}><b>Requested After</b><p style={{whiteSpace:'pre-wrap',margin:'5px 0'}}>{r.new_value}</p></div></div>
        <p style={{fontSize:13,color:'#475467'}}>Reason: {r.reason}</p><div style={{fontSize:11,color:'#667085'}}>Requested: {new Date(r.created_at).toLocaleString('en-IN')} · Employee ID: {r.requested_by}</div>
        {r.admin_note&&<p style={{fontSize:12}}>Admin Note: {r.admin_note}</p>}
        {r.status==='pending'&&<><textarea value={noteDrafts[r.id]||''} onChange={e=>setNoteDrafts(v=>({...v,[r.id]:e.target.value}))} placeholder="Admin note / rejection reason" rows={2} style={{width:'100%',marginTop:9,padding:9,border:'1px solid #ccd4e0',borderRadius:8,boxSizing:'border-box'}}/><div style={{display:'flex',gap:8,marginTop:8}}><button onClick={()=>decide(r,'approved')} style={{background:'#16803c',color:'#fff',border:0,borderRadius:8,padding:'9px 13px'}}>Approve</button><button onClick={()=>decide(r,'rejected')} style={{background:'#b42318',color:'#fff',border:0,borderRadius:8,padding:'9px 13px'}}>Reject</button></div></>}
      </article>)}
      {!loading&&!rows.length&&<p>No correction requests found.</p>}
      <p style={{fontSize:11,color:'#8a94a6'}}>Attendance Correction కోసం Approve & Apply Time నొక్కితే Punch సమయం RPC ద్వారా Audit Logతో కలిపి మారుతుంది. ఇతర Modules‌కు సాధారణ Approval మాత్రమే వర్తిస్తుంది.</p>
    </section>
  </div>;
}


function AdminQueryInbox({ onClose }) {
  const [rows, setRows] = useState([]);
  const [replyDrafts, setReplyDrafts] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  async function refresh() {
    setLoading(true); setError('');
    const { data, error } = await supabase.from('employee_admin_queries')
      .select('id,subject,message,status,admin_reply,created_at,replied_at,employee:employees(employee_code,full_name)')
      .order('created_at', { ascending: false }).limit(200);
    if (error) setError(error.message); else setRows(data || []);
    setLoading(false);
  }
  useEffect(() => { refresh(); }, []);
  async function reply(row) {
    const value = String(replyDrafts[row.id] || '').trim();
    if (!value) { setError('Reply నమోదు చేయండి.'); return; }
    setLoading(true); setError('');
    const { error } = await supabase.from('employee_admin_queries').update({
      admin_reply: value, status: 'replied', replied_at: new Date().toISOString()
    }).eq('id', row.id);
    if (error) setError(error.message);
    else { setReplyDrafts(v => ({...v, [row.id]: ''})); await refresh(); }
    setLoading(false);
  }
  async function setStatus(row, status) {
    setLoading(true); setError('');
    const { error } = await supabase.from('employee_admin_queries').update({ status }).eq('id', row.id);
    if (error) setError(error.message); else await refresh();
    setLoading(false);
  }
  return <div style={{position:'fixed',inset:0,zIndex:100000,background:'#07152dcc',display:'flex',justifyContent:'center',alignItems:'center',padding:12}}>
    <section style={{background:'#f6f8fc',width:'min(900px,100%)',maxHeight:'92vh',overflow:'auto',borderRadius:16,padding:18,boxShadow:'0 20px 70px #0006'}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10}}><div><h2 style={{margin:0,color:'#102d61'}}>Employee Requests</h2><p style={{margin:'4px 0 0',fontSize:13,color:'#667085'}}>సిబ్బంది పంపిన Queries మరియు Admin Replies</p></div><button onClick={onClose} style={{border:0,borderRadius:8,padding:'9px 14px',cursor:'pointer'}}>Close ✕</button></div>
      {error && <p style={{background:'#fff0f0',color:'#a12626',padding:10,borderRadius:8}}>{error}</p>}
      <button onClick={refresh} disabled={loading} style={{marginTop:12,padding:'9px 14px',border:0,borderRadius:8,background:'#174b91',color:'#fff'}}>Refresh Requests</button>
      {rows.map(row=><article key={row.id} style={{background:'#fff',border:'1px solid #e1e8f0',borderRadius:12,padding:14,marginTop:12}}>
        <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{row.subject}</b><b style={{fontSize:12,color:row.status==='closed'?'#667085':row.status==='replied'?'#16803c':'#a15c00'}}>{String(row.status).toUpperCase()}</b></div>
        <div style={{fontSize:12,color:'#667085',marginTop:5}}>{row.employee?.full_name || 'Employee'} · {row.employee?.employee_code || ''} · {new Date(row.created_at).toLocaleString('en-IN')}</div>
        <p style={{whiteSpace:'pre-wrap',fontSize:13,lineHeight:1.6}}>{row.message}</p>
        {row.admin_reply && <div style={{padding:10,background:'#edf8f1',borderRadius:8,whiteSpace:'pre-wrap',fontSize:13}}><b>Previous Reply:</b> {row.admin_reply}</div>}
        <textarea rows={3} value={replyDrafts[row.id] ?? row.admin_reply ?? ''} onChange={e=>setReplyDrafts(v=>({...v,[row.id]:e.target.value}))} placeholder="Admin Reply..." style={{width:'100%',boxSizing:'border-box',padding:10,border:'1px solid #ccd4e0',borderRadius:8,marginTop:10}}/>
        <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:8}}><button disabled={loading} onClick={()=>reply(row)} style={{padding:'9px 13px',border:0,borderRadius:8,background:'#16803c',color:'#fff'}}>Send Reply</button><button disabled={loading} onClick={()=>setStatus(row,'in_progress')} style={{padding:'9px 13px',border:0,borderRadius:8,background:'#e8effb'}}>In Progress</button><button disabled={loading} onClick={()=>setStatus(row,'closed')} style={{padding:'9px 13px',border:0,borderRadius:8,background:'#e8effb'}}>Close Request</button></div>
      </article>)}
      {!rows.length && !loading && <p style={{padding:20,textAlign:'center',color:'#667085'}}>Requests లేవు.</p>}
    </section>
  </div>;
}


function AdminPermissionManager({ onClose, initialEmployeeId = '' }) {
  const [employees, setEmployees] = useState([]);
  const [permissions, setPermissions] = useState([]);
  const [roles, setRoles] = useState([]);
  const [grants, setGrants] = useState([]);
  const [rolePermissions, setRolePermissions] = useState([]);
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const [selectedRoleIds, setSelectedRoleIds] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [draft, setDraft] = useState({});

  async function loadEmployeeAccess(employeeId, permissionList = permissions, rolePermissionList = rolePermissions, roleList = roles) {
    const [roleRes, grantRes] = await Promise.all([
      supabase.from('employee_roles').select('role_id,expires_at').eq('employee_id', employeeId),
      supabase.from('employee_permissions')
        .select('id,employee_id,permission_id,granted,starts_at,expires_at,reason')
        .eq('employee_id', employeeId)
    ]);
    if (roleRes.error) throw roleRes.error;
    if (grantRes.error) throw grantRes.error;
    const activeRoles = (roleRes.data || []).filter(x => !x.expires_at || new Date(x.expires_at) > new Date());
    let chosenRoleIds = activeRoles.map(x => x.role_id);
    if (!chosenRoleIds.length) {
      chosenRoleIds = (roleList || []).filter(r => ['sales','service'].includes(String(r.role_code || '').toLowerCase())).map(r => r.id);
    }
    setSelectedRoleIds(chosenRoleIds);
    setGrants(grantRes.data || []);
    const next = {};
    (permissionList || []).forEach(p => {
      const direct = (grantRes.data || []).find(g =>
        g.permission_id === p.id &&
        (!g.starts_at || new Date(g.starts_at) <= new Date()) &&
        (!g.expires_at || new Date(g.expires_at) > new Date())
      );
      const inherited = chosenRoleIds.some(roleId =>
        (rolePermissionList || []).some(rp => rp.role_id === roleId && rp.permission_id === p.id)
      );
      next[p.id] = direct ? direct.granted === true : inherited;
    });
    setDraft(next);
  }

  async function refresh() {
    setLoading(true); setError(''); setMessage('');
    try {
      const [empRes, permRes, roleRes, rolePermRes] = await Promise.all([
        supabase.from('employees').select('id,employee_code,full_name,role,status,hourly_selfie_tracking,default_duty_type,duty_type_override,duty_type_override_date,monthly_salary,duty_start_time,duty_end_time,weekly_off_day,bonus_amount').order('full_name'),
        supabase.from('permissions').select('id,permission_code').order('permission_code'),
        supabase.from('roles').select('id,role_code,role_name,is_system_role').order('role_name'),
        supabase.from('role_permissions').select('role_id,permission_id')
      ]);
      if (empRes.error) throw empRes.error;
      if (permRes.error) throw permRes.error;
      if (roleRes.error) throw roleRes.error;
      if (rolePermRes.error) throw rolePermRes.error;
      setEmployees(empRes.data || []);
      setPermissions(permRes.data || []);
      setRoles(roleRes.data || []);
      setRolePermissions(rolePermRes.data || []);
      const chosen = initialEmployeeId || selectedEmployee || (empRes.data || []).find(x => x.employee_code === 'DKEMP001')?.id || empRes.data?.[0]?.id || '';
      setSelectedEmployee(chosen);
      if (chosen) await loadEmployeeAccess(chosen, permRes.data || [], rolePermRes.data || [], roleRes.data || []);
    } catch (e) {
      setError('Permission వివరాలు Load కాలేదు: ' + (e.message || 'Unknown error'));
    } finally { setLoading(false); }
  }

  useEffect(() => { refresh(); }, []);

  async function chooseEmployee(id) {
    setSelectedEmployee(id); setLoading(true); setError(''); setMessage('');
    try { await loadEmployeeAccess(id); }
    catch (e) { setError('Employee వివరాలు Load కాలేదు: ' + e.message); }
    finally { setLoading(false); }
  }

  async function savePermissions() {
    if (!selectedEmployee) { setError('ముందుగా Employee ఎంచుకోండి.'); return; }
    if (!selectedRoleIds.length) { setError('కనీసం ఒక Role ఎంచుకోండి.'); return; }
    setLoading(true); setError(''); setMessage(''); setSaveSuccess(false);
    try {
      const changes = permissions.map(p => ({
        permission_id: p.id,
        granted: draft[p.id] === true
      }));
      const { data, error: rpcError } = await supabase.rpc('admin_update_employee_access', {
        p_employee_id: selectedEmployee,
        p_role_ids: selectedRoleIds,
        p_permission_changes: changes,
        p_reason: 'Updated from Admin Employee Role & Permission Manager'
      });
      if (rpcError) throw rpcError;
      if (data?.success === false) throw new Error(data.message || 'Database update failed');
      await refresh();
      setMessage('Role మరియు Permissions విజయవంతంగా Save అయ్యాయి!');
      setSaveSuccess(true);
    } catch (e) {
      setSaveSuccess(false);
      setError('Save కాలేదు: ' + (e.message || 'Unknown error') + ' · SQL Migration అమలైందో తనిఖీ చేయండి.');
    } finally { setLoading(false); }
  }

  const current = employees.find(e => e.id === selectedEmployee);
  const chosenRoles = roles.filter(r => selectedRoleIds.includes(r.id));
  const roleHelp = {
    manager: 'టీమ్ పనులు, Leads, Attendance మరియు Service పనుల పర్యవేక్షణ',
    sales: 'Customers, Leads Follow-up మరియు Sales Closing',
    service: 'Customer Service, Service Requests మరియు Installations',
    accounts: 'Accounts, Salary మరియు Finance Reports చూడటం',
  };
  const permissionHelp = {
    'announcements.manage':['Announcements','ప్రకటనలు సృష్టించడం / మార్చడం'],
    'attendance.approve':['Attendance','Leave, Attendance Corrections ఆమోదించడం'],
    'attendance.manage':['Attendance','Attendance రికార్డులు నిర్వహించడం'],
    'backup.manage':['System & Security','Database Backup నిర్వహించడం'],
    'chat.use':['Team Chat','టీమ్ చాట్ ఉపయోగించడం'],
    'customers.manage':['Customers','Customer వివరాలు జోడించడం / మార్చడం'],
    'customers.view':['Customers','Customer వివరాలు చూడటం'],
    'employees.manage':['Employees','ఉద్యోగుల ఖాతాలు నిర్వహించడం'],
    'incentives.approve':['Incentives','Incentive లెక్కలు ఆమోదించడం'],
    'incentives.manage_rates':['Incentives','Incentive Rates మార్చడం'],
    'incentives.view_permitted':['Incentives','అనుమతి ఉన్న Incentive వివరాలు చూడటం'],
    'installation.manage':['Service & Installation','Installation పనులు నిర్వహించడం'],
    'leads.approve':['Leads','Lead Reopen / Approval నిర్ణయాలు'],
    'leads.manage':['Leads','Leads మరియు Follow-ups నిర్వహించడం'],
    'leads.view_assigned':['Leads','తనకు Assign అయిన Leads చూడటం'],
    'reports.export':['Reports','Reports Export చేయడం'],
    'reports.incentives_view':['Reports','Incentive Reports చూడటం'],
    'reports.salary_view':['Reports','Salary Reports చూడటం'],
    'reports.view_permitted':['Reports','అనుమతి ఉన్న Reports చూడటం'],
    'roles.manage':['System & Security','Roles మరియు Permissions మార్చడం'],
    'salary.approve':['Salary','Salary Approve / Lock చేయడం'],
    'salary.view_permitted':['Salary','అనుమతి ఉన్న Salary వివరాలు చూడటం'],
    'sales.create_closing':['Sales','Sales Closing నమోదు చేయడం'],
    'sales.view_permitted':['Sales','Sales వివరాలు చూడటం'],
    'service.manage':['Service & Installation','Service Requests నిర్వహించడం'],
    'settings.manage':['System & Security','System Settings మార్చడం'],
  };
  const permissionGroups = Object.entries(permissions.reduce((acc, p) => {
    const info = permissionHelp[p.permission_code] || [ 'Other Permissions', p.permission_code.replace(/[._]/g,' ').replace(/\b\w/g, c => c.toUpperCase()) ];
    (acc[info[0]] ||= []).push({ ...p, friendlyLabel: info[1] });
    return acc;
  }, {}));
  return <div style={{position:'fixed',inset:0,zIndex:100002,background:'#07152de8',display:'flex',justifyContent:'center',alignItems:'center',padding:12}}>
    <section style={{width:'min(960px,100%)',maxHeight:'94vh',overflow:'auto',background:'#f7f9fd',borderRadius:18,padding:18,boxShadow:'0 20px 70px #0006'}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}>
        <div><h2 style={{margin:0,color:'#102d61'}}>HR · Employee Roles & Permissions</h2><p style={{margin:'5px 0',fontSize:13,color:'#667085'}}>Sales + Service Roles మరియు Permissions ఎప్పుడైనా మార్చండి</p></div>
        <button onClick={onClose} style={{border:0,borderRadius:8,padding:'9px 14px'}}>Close ✕</button>
      </div>
      {error && <p role="alert" style={{background:'#fff0f0',color:'#a12626',padding:11,borderRadius:9}}>{error}</p>}
      {message && <div role="status" aria-live="polite" style={{display:'flex',alignItems:'center',gap:12,background:'#e9f9ef',border:'1px solid #9bd9b2',color:'#176b43',padding:'13px 15px',borderRadius:12,marginTop:12,boxShadow:'0 5px 18px #176b4320',animation:'dkSavePop .42s cubic-bezier(.2,.8,.2,1) both'}}>
        <style>{`@keyframes dkSavePop{0%{opacity:0;transform:translateY(-12px) scale(.96)}65%{opacity:1;transform:translateY(2px) scale(1.02)}100%{opacity:1;transform:translateY(0) scale(1)}}@keyframes dkSaveRing{0%{transform:scale(.55);opacity:.2}70%{transform:scale(1.12);opacity:1}100%{transform:scale(1)}}@keyframes dkSaveTick{0%{stroke-dashoffset:30}100%{stroke-dashoffset:0}}`}</style>
        <span style={{width:38,height:38,minWidth:38,borderRadius:'50%',background:'#1c9b58',display:'grid',placeItems:'center',animation:'dkSaveRing .5s ease-out both'}}>
          <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 12.5 4.2 4.2L19 7" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="30" style={{animation:'dkSaveTick .45s .15s ease-out both'}}/></svg>
        </span>
        <span><b style={{display:'block',fontSize:14}}>SAVE SUCCESS</b><span style={{fontSize:13}}>{message}</span></span>
      </div>}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:10,marginTop:12}}>
        <div><label style={{display:'block',fontWeight:700,fontSize:13,marginBottom:6}}>Select Employee</label>
          <select value={selectedEmployee} onChange={e=>chooseEmployee(e.target.value)} style={{width:'100%',padding:12,border:'1px solid #cbd5e1',borderRadius:9,background:'#fff'}}>
            <option value="">Employee ఎంచుకోండి</option>{employees.map(e=><option key={e.id} value={e.id}>{e.employee_code} · {e.full_name} · {e.role || 'No Role'}</option>)}
          </select>
        </div>
        <div><label style={{display:'block',fontWeight:800,fontSize:13,marginBottom:6}}>ఉద్యోగి పని బాధ్యత (Role) ఎంచుకోండి</label>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',gap:8,background:'#fff',padding:10,border:'1px solid #cbd5e1',borderRadius:10}}>
            {roles.filter(r => ['manager','sales','service','accounts'].includes(String(r.role_code||'').toLowerCase())).map(r=>{
              const code=String(r.role_code||'').toLowerCase();
              const checked=selectedRoleIds.includes(r.id);
              return <label key={r.id} style={{display:'flex',alignItems:'flex-start',gap:9,padding:10,border:checked?'2px solid #176b43':'1px solid #dbe3ee',borderRadius:9,background:checked?'#effaf3':'#fff',cursor:'pointer'}}>
                <input type="checkbox" checked={checked} onChange={e=>{
                  const nextIds=e.target.checked?[...selectedRoleIds,r.id]:selectedRoleIds.filter(id=>id!==r.id);
                  setSelectedRoleIds(nextIds);
                  const nextDraft={};
                  permissions.forEach(p=>{
                    const direct=grants.find(g=>g.permission_id===p.id&&(!g.starts_at||new Date(g.starts_at)<=new Date())&&(!g.expires_at||new Date(g.expires_at)>new Date()));
                    nextDraft[p.id]=direct?direct.granted===true:nextIds.some(roleId=>rolePermissions.some(rp=>rp.role_id===roleId&&rp.permission_id===p.id));
                  });
                  setDraft(nextDraft);
                }} style={{marginTop:2,width:18,height:18,accentColor:'#176b43'}} />
                <span><b style={{display:'block',fontSize:13,color:'#17366f'}}>{r.role_name}</b><small style={{display:'block',fontSize:11,color:'#667085',lineHeight:1.4,marginTop:3}}>{roleHelp[code]||'ఈ Roleకి సంబంధించిన అనుమతులు'}</small></span>
              </label>;
            })}
          </div>
          <small style={{display:'block',color:'#667085',marginTop:6}}>ఒక ఉద్యోగికి ఒకటి లేదా అవసరమైతే అంతకంటే ఎక్కువ Roles ఇవ్వవచ్చు. Admin Role ఈ జాబితాలో చూపించబడదు.</small>
        </div>
      </div>
      <div style={{padding:12,borderRadius:10,background:'#eaf1fb',fontSize:13,marginTop:10}}>
        <b>Selected Employee:</b> {current?.full_name || '—'} ({current?.employee_code || '—'})
        <div style={{color:'#52627a',marginTop:3}}>Current Role: {current?.role || '—'} · Selected Roles: {chosenRoles.map(r=>r.role_name).join(' + ') || '—'}</div>
      </div>
      <h3 style={{margin:'18px 0 5px',color:'#17366f'}}>ప్రత్యేక అనుమతులు — ON / OFF</h3>
      <p style={{fontSize:12,color:'#667085',marginTop:0,lineHeight:1.5}}>పై Role ద్వారా వచ్చే అనుమతులు ఆటోమేటిక్‌గా ON అవుతాయి. ఇక్కడ Admin అవసరాన్ని బట్టి ఒక్కో అనుమతిని అదనంగా ON లేదా OFF చేయవచ్చు. Role Permission నుంచి వచ్చిన ONను OFF చేస్తే ఆ ఉద్యోగికి మాత్రమే నిరాకరణ వర్తిస్తుంది.</p>
      <div style={{display:'grid',gap:12}}>
        {permissionGroups.map(([group, items])=><section key={group} style={{background:'#f0f4fa',border:'1px solid #dce5f0',borderRadius:11,padding:10}}>
          <h4 style={{margin:'2px 2px 8px',fontSize:13,color:'#17366f'}}>{group}</h4>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(245px,1fr))',gap:7}}>
            {items.map(p=>{
              const direct=grants.find(g=>g.permission_id===p.id&&(!g.starts_at||new Date(g.starts_at)<=new Date())&&(!g.expires_at||new Date(g.expires_at)>new Date()));
              const inherited=rolePermissions.some(rp=>selectedRoleIds.includes(rp.role_id)&&rp.permission_id===p.id);
              const enabled=draft[p.id]===true;
              return <label key={p.id} style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:9,background:'#fff',border:enabled?'1px solid #9bcbb0':'1px solid #e1e8f0',borderRadius:9,padding:10,cursor:'pointer'}}>
                <span style={{minWidth:0}}><b style={{display:'block',fontSize:12,color:'#243b5a'}}>{p.friendlyLabel}</b><small style={{display:'block',fontSize:10,color:'#8491a3',marginTop:3}}>{p.permission_code}</small><small style={{display:'block',fontSize:10,color:direct?'#8a5a12':inherited?'#176b43':'#778397',marginTop:3}}>{direct?(direct.granted?'Admin ప్రత్యేకంగా ON చేశారు':'Admin ప్రత్యేకంగా OFF చేశారు'):inherited?'ఎంచుకున్న Role ద్వారా అనుమతి':'Role ద్వారా అనుమతి లేదు'}</small></span>
                <span style={{display:'flex',alignItems:'center',gap:5,whiteSpace:'nowrap'}}><b style={{fontSize:11,color:enabled?'#176b43':'#7b8794'}}>{enabled?'ON':'OFF'}</b><input type="checkbox" checked={enabled} onChange={e=>setDraft(v=>({...v,[p.id]:e.target.checked}))} style={{width:20,height:20,accentColor:'#176b43'}}/></span>
              </label>;
            })}
          </div>
        </section>)}
      </div>
      <div style={{display:'flex',gap:9,justifyContent:'flex-end',flexWrap:'wrap',marginTop:18}}>
        <button onClick={refresh} disabled={loading} style={{padding:'11px 15px',border:0,borderRadius:9,background:'#e6edf7',color:'#17366f'}}>Refresh</button>
        <button onClick={savePermissions} disabled={loading||!selectedEmployee||!selectedRoleIds.length} style={{padding:'11px 18px',border:0,borderRadius:9,background:'#176b43',color:'#fff',fontWeight:800}}>{loading?'Saving... Please wait':'✓ Save Role & Permissions'}</button>
      </div>
      <p style={{fontSize:11,color:'#7b8794',lineHeight:1.55,marginTop:14}}>గమనిక: ఈ Manager Database RPC ద్వారా Role మరియు Permission మార్పులను ఒకే transaction‌లో Save చేస్తుంది. RPC అమలు చేసే ముందు SQL Migration‌ను Supabase SQL Editor‌లో Run చేయాలి.</p>
    </section>
  </div>;
}

function AdminDeviceApprovals({ onClose }) {
  const [rows,setRows] = useState([]); const [busy,setBusy] = useState(false); const [note,setNote] = useState('');
  async function load(){ setBusy(true); const {data,error}=await supabase.rpc('admin_list_device_approval_requests'); if(error) setNote(error.message); else {setRows(Array.isArray(data)?data:[]);setNote('');} setBusy(false); }
  useEffect(()=>{load();},[]);
  async function decide(id, approve){ setBusy(true); const {error}=await supabase.rpc('admin_decide_device_approval',{p_request_id:id,p_approve:approve}); if(error)setNote(error.message); else {setNote(approve?'Device Approved.':'Request Rejected.'); await load();} setBusy(false); }
  return <div style={{position:'fixed',inset:0,zIndex:100010,background:'#071b49aa',display:'grid',placeItems:'center',padding:16}}><section style={{background:'#fff',borderRadius:16,padding:20,width:'min(760px,96vw)',maxHeight:'85vh',overflow:'auto'}}><div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}><h2>📱 Employee Device Approval Requests</h2><button onClick={onClose}>Close</button></div><p>కొత్త మొబైల్‌లో Employee Login‌ను Admin Approval వచ్చే వరకు అనుమతించరు.</p><button disabled={busy} onClick={load}>↻ Refresh</button>{note&&<p>{note}</p>}{rows.length===0?<p>Pending Device Requests లేవు.</p>:rows.map(r=><div key={r.id} style={{border:'1px solid #dce4ef',borderRadius:10,padding:12,marginTop:10}}><b>{r.full_name} · {r.employee_code}</b><div>Device: {r.device_label||'Unknown'} </div><small>Requested: {r.created_at?new Date(r.created_at).toLocaleString():'—'}</small><div style={{display:'flex',gap:8,marginTop:10}}><button disabled={busy} onClick={()=>decide(r.id,true)} style={{background:'#16803c',color:'#fff',border:0,padding:'9px 14px',borderRadius:8}}>Approve</button><button disabled={busy} onClick={()=>decide(r.id,false)} style={{background:'#b42318',color:'#fff',border:0,padding:'9px 14px',borderRadius:8}}>Reject</button></div></div>)}</section></div>;
}

export default function App() {
  const [session, setSession] = useState(null);
  const [employeeId, setEmployeeId] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [profileState, setProfileState] = useState({ loading: false, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "" });
  const [passkeyGate, setPasskeyGate] = useState(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState("");
  const [passkeyApprovalConfirm, setPasskeyApprovalConfirm] = useState(false);
  const dashboardFrame = useRef(null);
  const [adminQueryOpen, setAdminQueryOpen] = useState(false);
  const [adminCorrectionOpen, setAdminCorrectionOpen] = useState(false);
  const [adminDeviceApprovalsOpen, setAdminDeviceApprovalsOpen] = useState(false);
  const [adminCustomerMasterOpen, setAdminCustomerMasterOpen] = useState(false);
  const [adminCustomerMasterTargetId, setAdminCustomerMasterTargetId] = useState(null);
  const [adminPermissionOpen, setAdminPermissionOpen] = useState(false);
  const [permissionTargetEmployeeId, setPermissionTargetEmployeeId] = useState('');

  async function completeEmployeeProfile(employee) {
    const permissionCodes = [...new Set(EMPLOYEE_MODULES.flatMap((item) => item.anyOf))];
    const permissionResults = await Promise.all(permissionCodes.map(async (permissionCode) => {
      const result = await supabase.rpc("has_permission", { required_permission: permissionCode });
      return { permissionCode, allowed: result.data === true && !result.error, error: !!result.error };
    }));
    const permissions = {};
    permissionResults.forEach(({ permissionCode, allowed }) => { permissions[permissionCode] = allowed; });
    const permissionWarning = permissionResults.some((item) => item.error);
    const anyPermission = Object.values(permissions).some(Boolean);
    setPasskeyGate(null);
    setPasskeyMessage("");
    setProfileState({
      loading: false,
      admin: false,
      profile: employee,
      permissions,
      rolePending: !anyPermission && !permissionWarning,
      permissionWarning,
      error: ""
    });
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => setSession(newSession));
    return () => listener.subscription.unsubscribe();
  }, []);

  // Resolve the signed-in employee through the existing SECURITY DEFINER RPC.
  // This avoids directly reading employee_auth, which is Admin-only under current RLS.
  useEffect(() => {
    let cancelled = false;

    async function loadProfile() {
      if (!session?.user) {
        setPasskeyGate(null);
        setPasskeyMessage("");
        setProfileState({ loading: false, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "" });
        return;
      }

      const email = (session.user.email || "").toLowerCase();
      if (session.user.id === ADMIN_AUTH_ID || email === ADMIN_EMAIL) {
        setProfileState({ loading: false, admin: true, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "" });
        return;
      }

      setPasskeyGate(null);
      setPasskeyMessage("");
      setProfileState({ loading: true, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "" });

      const { data: employeeIdFromAuth, error: employeeIdError } = await supabase.rpc("current_employee_id");
      if (cancelled) return;
      if (employeeIdError || !employeeIdFromAuth) {
        setProfileState({ loading: false, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "ఈ Login‌కు సంబంధించిన Active Employee Profile కనుగొనబడలేదు. Admin‌ను సంప్రదించండి." });
        return;
      }

      const { data: employee, error: employeeError } = await supabase
        .from("employees")
        .select("id, employee_code, full_name, role, status")
        .eq("id", employeeIdFromAuth)
        .maybeSingle();
      if (cancelled) return;
      if (employeeError || !employee) {
        setProfileState({ loading: false, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "Employee Profile చదవలేకపోయాం. Admin‌ను సంప్రదించండి." });
        return;
      }
      if (employee.status !== "active") {
        await supabase.auth.signOut();
        if (!cancelled) setProfileState({ loading: false, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "మీ Employee Account ప్రస్తుతం Active‌లో లేదు. Admin‌ను సంప్రదించండి." });
        return;
      }

      // Digi Kart employee access is restricted to Google Chrome. This is a browser policy,
      // not proof of physical-device identity.
      if (!dkIsApprovedBrowser()) {
        await supabase.auth.signOut();
        if (!cancelled) setProfileState({ loading:false,admin:false,profile:null,permissions:{},rolePending:false,permissionWarning:false,error:'Digi Kart Employee App కోసం Google Chrome మాత్రమే ఉపయోగించండి. Chromeలో తిరిగి Login చేయండి.' });
        return;
      }
      // If this employee already has a passkey bound to an Admin-approved device,
      // authenticate it first. This survives Chrome site-data clearing because the
      // private credential remains in the phone's platform authenticator.
      const { data: passkeyStatus, error: passkeyStatusError } = await supabase.functions.invoke('employee-device-passkey', { body: { action: 'status' } });
      if (cancelled) return;
      if (passkeyStatusError) {
        setProfileState({ loading:false,admin:false,profile:null,permissions:{},rolePending:false,permissionWarning:false,error:`Fingerprint Service అందుబాటులో లేదు: ${passkeyStatusError.message || 'Supabase Edge Function Deploy చేయండి.'}` });
        return;
      }
      if (passkeyStatus?.available === true) {
        if (passkeyStatus?.session_verified === true && passkeyStatus?.device_session_id) {
          const { data: restoredApproval, error: restoredApprovalError } = await supabase.rpc(
            'employee_confirm_device_session',
            { p_device_session_id: passkeyStatus.device_session_id }
          );
          if (!restoredApprovalError && restoredApproval?.status === 'approved') {
            await completeEmployeeProfile(employee);
            return;
          }
        }
        setPasskeyGate({ mode:'verify', employee });
        setProfileState({ loading:false,admin:false,profile:null,permissions:{},rolePending:false,permissionWarning:false,error:'' });
        return;
      }

      // First-time setup: continue using the existing Admin-approved device key,
      // then require the employee to register a platform passkey before workspace access.
      let deviceKey = '';
      try {
        if (navigator.storage?.persist) await navigator.storage.persist().catch(()=>false);
        deviceKey = await dkGetOrCreateDeviceKey();
      } catch (_) { deviceKey = ''; }
      if (!deviceKey) { await supabase.auth.signOut(); if (!cancelled) setProfileState({ loading:false,admin:false,profile:null,permissions:{},rolePending:false,permissionWarning:false,error:'Chromeలో Device Identity నిల్వ చేయలేకపోయాం. Chrome Storage అనుమతులు తనిఖీ చేసి మళ్లీ ప్రయత్నించండి.' }); return; }
      const deviceLabel = `Google Chrome · ${navigator.platform || 'Device'} · ${navigator.userAgent.slice(0,80)}`;
      const { data: deviceResult, error: deviceError } = await supabase.rpc('employee_check_device_approval', { p_device_key: deviceKey, p_device_label: deviceLabel });
      if (cancelled) return;
      if (deviceError || !deviceResult || deviceResult.status !== 'approved') {
        await supabase.auth.signOut();
        const statusText = deviceResult?.status === 'pending' ? 'మీ కొత్త మొబైల్‌కు Admin Approval ఇంకా రాలేదు.' : deviceResult?.status === 'rejected' ? 'ఈ Device Request Admin తిరస్కరించారు. Admin‌ను సంప్రదించండి.' : 'ఈ Device‌కు అనుమతి లేదు. Admin Approval అవసరం.';
        if (!cancelled) setProfileState({ loading:false,admin:false,profile:null,permissions:{},rolePending:false,permissionWarning:false,error:deviceError ? `Device Verification Error: ${deviceError.message}` : statusText });
        return;
      }

      if (!deviceResult.device_session_id) {
        setProfileState({ loading:false,admin:false,profile:null,permissions:{},rolePending:false,permissionWarning:false,error:'Device Approval RPC నుండి Device Session ID రాలేదు. Device Approval SQL Migration‌ను మళ్లీ అమలు చేయండి.' });
        return;
      }
      if (cancelled) return;
      setPasskeyGate({ mode:'register', employee, deviceSessionId:deviceResult.device_session_id });
      setProfileState({ loading:false,admin:false,profile:null,permissions:{},rolePending:false,permissionWarning:false,error:'' });
    }

    loadProfile();
    return () => { cancelled = true; };
  }, [session]);

  // Employee creation requests are accepted only in the Admin dashboard iframe.
  useEffect(() => {
    async function handleDashboardMessage(event) {
      if (event.origin !== window.location.origin) return;
      if (event.source !== dashboardFrame.current?.contentWindow) return;
      const request = event.data || {};
      if(request.type==='DK_OPEN_CUSTOMER_MASTER_EDITOR' && profileState.admin){setAdminCustomerMasterTargetId(request.customerId||null);setAdminCustomerMasterOpen(true);return;}
      const supported = ['DK_CREATE_EMPLOYEE','DK_LIST_REOPEN_REQUESTS','DK_DECIDE_REOPEN_REQUEST','DK_DECIDE_INCENTIVE','DK_GET_LEAD_HISTORY','DK_GET_INCENTIVE_LEAD_HISTORY','DK_REVIEW_CONTACT_ATTEMPT_PROOF','DK_LIST_LEAD_HISTORY_LEADS','DK_GET_PERFORMANCE','DK_OPEN_EMPLOYEE_PERMISSIONS','DK_LIST_EMPLOYEES','DK_UPDATE_EMPLOYEE_SELFIE_SETTING','DK_HR_SELFIE_HISTORY','DK_HR_CREATE_SELFIE_REQUEST','DK_HR_GPS_ROUTE_HISTORY','DK_HR_GPS_TRACKING_STATUS','DK_UPDATE_EMPLOYEE_DUTY_TYPE','DK_UPDATE_EMPLOYEE_HR_SETTINGS','DK_HR_LIST_STORES','DK_HR_SAVE_STORE','DK_HR_DEACTIVATE_STORE','DK_RESET_EMPLOYEE_PASSWORD','DK_LIST_OFFERS','DK_SAVE_OFFER','DK_DELETE_OFFER','DK_LIST_OFFER_CATEGORIES','DK_SAVE_OFFER_CATEGORY','DK_LIST_OFFER_PRODUCTS','DK_SAVE_OFFER_PRODUCT','DK_LIST_OFFER_SHARES','DK_LIST_OFFER_ENQUIRIES','DK_LIST_SERVICE_CENTERS','DK_SAVE_SERVICE_CENTER','DK_DELETE_SERVICE_CENTER','DK_LIST_CUSTOMERS_MASTER','DK_LIST_PRODUCTS','DK_SAVE_PRODUCT','DK_LIST_PRODUCT_CATEGORIES','DK_SAVE_PRODUCT_CATEGORY','DK_LIST_RATE_AUDIT','DK_SEND_NOTIFICATION','DK_LIST_NOTIFICATIONS','DK_UPDATE_PRODUCT_RATE','DK_LIST_TEAM_CHAT','DK_DELETE_TEAM_CHAT','DK_GET_ADMIN_MENU_SETTINGS','DK_SAVE_ADMIN_MENU_SETTINGS','DK_LIST_DELETE_CANDIDATES','DK_ADMIN_SOFT_DELETE_RECORD','DK_LIST_DELETED_RECORDS','DK_ADMIN_RESTORE_RECORD','DK_AUCTION_ADMIN_LIST','DK_AUCTION_PENDING_DEPOSITS','DK_AUCTION_CREATE','DK_AUCTION_VERIFY_DEPOSIT','DK_AUCTION_CLOSE','DK_ATTENDANCE_LOAD','DK_ATTENDANCE_SAVE','DK_SALARY_GENERATE','DK_SALARY_LIST','DK_SALARY_APPROVE','DK_SALARY_MARK_PAID','DK_SALARY_SETTINGS_GET','DK_SALARY_SETTINGS_SAVE','DK_LATE_PENALTY_APPLY','DK_ADMIN_IMPORT_EXISTING_CUSTOMERS'];
      if (!supported.includes(request.type)) return;


      // Admin-only Attendance & Salary bridge. All writes are restricted to Admin sessions.
      const attendanceSalaryTypes = ['DK_ATTENDANCE_LOAD','DK_ATTENDANCE_SAVE','DK_SALARY_GENERATE','DK_SALARY_LIST','DK_SALARY_APPROVE','DK_SALARY_MARK_PAID','DK_SALARY_SETTINGS_GET','DK_SALARY_SETTINGS_SAVE','DK_LATE_PENALTY_APPLY'];
      if (attendanceSalaryTypes.includes(request.type)) {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({type:request.type+'_RESULT',requestId:request.requestId,success,data:data ?? null,error:error||null},window.location.origin);
        if (!session || !profileState.admin) { reply(false,null,'Admin అనుమతి అవసరం.'); return; }
        const p = request.payload || {};
        const month = /^\d{4}-\d{2}$/.test(String(p.month||'')) ? p.month : new Date().toISOString().slice(0,7);
        const monthStart = `${month}-01`;
        const monthEndDate = new Date(Number(month.slice(0,4)), Number(month.slice(5,7)), 0).getDate();
        const monthEnd = `${month}-${String(monthEndDate).padStart(2,'0')}`;
        try {
          let data = null;
          if (request.type === 'DK_ATTENDANCE_LOAD') {
            // Load employee options independently so a missing optional attendance/photo column
            // cannot leave the Employee selector empty.
            const {data:employeeRows,error:employeeError} = await supabase
              .from('employees')
              .select('id,employee_code,full_name,joining_date,monthly_salary,status')
              .eq('status','active')
              .order('full_name');
            if (employeeError) throw employeeError;

            let attendanceRowsRaw = [];
            let attendanceWarning = null;
            let attendanceResult = await supabase.from('attendance_records')
              .select('id,employee_id,attendance_date,attendance_status,late_minutes,approved_lop,weekly_off_worked,remarks,check_in_at,check_out_at,check_in_selfie_path,check_out_selfie_path,check_in_verified,check_out_verified')
              .gte('attendance_date',monthStart).lte('attendance_date',monthEnd).order('attendance_date');
            if (attendanceResult.error) {
              attendanceWarning = attendanceResult.error.message || 'Attendance details could not be loaded';
              attendanceResult = await supabase.from('attendance_records')
                .select('id,employee_id,attendance_date,attendance_status,late_minutes,approved_lop,weekly_off_worked,remarks,check_in_at,check_out_at')
                .gte('attendance_date',monthStart).lte('attendance_date',monthEnd).order('attendance_date');
            }
            if (attendanceResult.error) attendanceWarning = attendanceResult.error.message || attendanceWarning;
            else attendanceRowsRaw = attendanceResult.data || [];

            const [setting, penalties] = await Promise.all([
              supabase.from('dk_salary_settings').select('id,late_penalty_enabled,late_penalty_amount').eq('id',1).maybeSingle(),
              supabase.from('late_penalty_records').select('id,employee_id,attendance_date,amount,reason,created_at').gte('attendance_date',monthStart).lte('attendance_date',monthEnd).order('created_at',{ascending:false})
            ]);
            const signedAttendanceRows = await Promise.all(attendanceRowsRaw.map(async row => {
              const signed = {};
              for (const [pathKey,urlKey] of [['check_in_selfie_path','check_in_selfie_url'],['check_out_selfie_path','check_out_selfie_url']]) {
                const path = row[pathKey];
                if (path) {
                  const {data:photo,error:photoError} = await supabase.storage.from('attendance-selfies').createSignedUrl(path,600);
                  if (!photoError && photo?.signedUrl) signed[urlKey] = photo.signedUrl;
                }
              }
              return {...row,...signed};
            }));
            data = {
              employees: employeeRows || [],
              attendance: signedAttendanceRows,
              settings: setting.data || {id:1,late_penalty_enabled:false,late_penalty_amount:0},
              penalties: penalties.data || [],
              warnings: [attendanceWarning, setting.error?.message, penalties.error?.message].filter(Boolean)
            };
          } else if (request.type === 'DK_ATTENDANCE_SAVE') {
            if (!p.employee_id || !p.attendance_date) throw new Error('Employee మరియు Date తప్పనిసరి.');
            const status = ['present','half_day','absent','week_off'].includes(p.attendance_status) ? p.attendance_status : 'present';
            const values = {employee_id:p.employee_id,attendance_date:p.attendance_date,attendance_status:status,late_minutes:Math.max(0,Math.floor(Number(p.late_minutes)||0)),approved_lop:p.approved_lop===true,approved_lop_by:p.approved_lop===true?session.user.id:null,weekly_off_worked:p.weekly_off_worked===true,remarks:String(p.remarks||'').trim()||null};
            const {data:row,error} = await supabase.from('attendance_records').upsert(values,{onConflict:'employee_id,attendance_date'}).select().single();
            if(error) throw error; data=row;
          } else if (request.type === 'DK_SALARY_SETTINGS_GET') {
            const {data:row,error}=await supabase.from('dk_salary_settings').select('*').eq('id',1).maybeSingle(); if(error)throw error;
            data=row||{id:1,late_penalty_enabled:false,late_penalty_amount:0};
          } else if (request.type === 'DK_SALARY_SETTINGS_SAVE') {
            const values={id:1,late_penalty_enabled:p.late_penalty_enabled===true,late_penalty_amount:Math.max(0,Number(p.late_penalty_amount)||0),updated_by:session.user.id,updated_at:new Date().toISOString()};
            const {data:row,error}=await supabase.from('dk_salary_settings').upsert(values,{onConflict:'id'}).select().single();if(error)throw error;data=row;
          } else if (request.type === 'DK_LATE_PENALTY_APPLY') {
            const {data:setting,error:se}=await supabase.from('dk_salary_settings').select('late_penalty_enabled').eq('id',1).maybeSingle();if(se)throw se;
            if(!setting?.late_penalty_enabled) throw new Error('Late Penalty OFFలో ఉంది. ముందుగా Admin ON చేయాలి.');
            const amount=Number(p.amount); if(!p.employee_id||!p.attendance_date||!Number.isFinite(amount)||amount<=0)throw new Error('Employee, Date, Penalty Amount నమోదు చేయండి.');
            const {data:pen,error}=await supabase.from('late_penalty_records').insert({employee_id:p.employee_id,attendance_date:p.attendance_date,amount,reason:String(p.reason||'').trim()||null,created_by:session.user.id}).select().single();if(error)throw error;
            const {error:ne}=await supabase.from('notifications').insert({employee_id:p.employee_id,notification_type:'late_penalty',title:'Late Penalty Applied',message:`${p.attendance_date} తేదీకి ₹${amount.toFixed(2)} Late Penalty అమలు చేశారు.${p.reason?' కారణం: '+p.reason:''}`,related_table:'late_penalty_records',related_record_id:pen.id});if(ne)throw ne;data=pen;
          } else if (request.type === 'DK_SALARY_GENERATE') {
            const [{data:employees,error:ee},{data:attendance,error:ae},{data:penalties,error:pe},{data:advances,error:ave}] = await Promise.all([
              supabase.from('employees').select('id,employee_code,full_name,joining_date,monthly_salary,status').eq('status','active'),
              supabase.from('attendance_records').select('employee_id,attendance_date,attendance_status,approved_lop').gte('attendance_date',monthStart).lte('attendance_date',monthEnd),
              supabase.from('late_penalty_records').select('employee_id,amount').gte('attendance_date',monthStart).lte('attendance_date',monthEnd),
              supabase.from('salary_advances').select('employee_id,amount,status').eq('status','approved')
            ]);
            for(const e of [ee,ae,pe,ave])if(e)throw e;
            const {data:settings,error:ste}=await supabase.from('dk_salary_settings').select('late_penalty_enabled').eq('id',1).maybeSingle();if(ste)throw ste;
            const enabled=settings?.late_penalty_enabled===true;
            const {data:existing,error:xe}=await supabase.from('salary_records').select('employee_id,advances_deducted,other_deductions,incentive_display_amount,status').eq('salary_month',monthStart);if(xe)throw xe;
            const rows=[];
            for(const emp of employees||[]){
              const joined=emp.joining_date?new Date(emp.joining_date+'T00:00:00'):null;
              const startDay=joined&&emp.joining_date.slice(0,7)===month?Math.min(joined.getDate(),30):1;
              const eligibleDays=Math.max(0,30-startDay+1);
              const perDay=Number(globalThis.DigiKartSalaryRules?.dailySalary(emp.monthly_salary) ?? (Number(emp.monthly_salary||0)/30));
              const own=(attendance||[]).filter(x=>x.employee_id===emp.id);
              const lop=own.filter(x=>x.approved_lop===true||x.attendance_status==='absent'&&x.approved_lop===true).length;
              const weekOff=own.filter(x=>x.attendance_status==='week_off'&&x.weekly_off_worked===true).length;
              const penalty=(penalties||[]).filter(x=>x.employee_id===emp.id).reduce((s,x)=>s+Number(x.amount||0),0);
              const old=(existing||[]).find(x=>x.employee_id===emp.id);
              const advancesAmount=old?Number(old.advances_deducted||0):(advances||[]).filter(x=>x.employee_id===emp.id&&x.recovery_month===monthStart).reduce((sum,x)=>sum+Number(x.amount||0),0);
              const other=Number(old?.other_deductions||0);
              const incentive=Number(old?.incentive_display_amount||0);
              const base=perDay*Math.max(0,eligibleDays-lop);
              const extra=perDay*weekOff;
              const net=Math.max(0,base+extra-advancesAmount-other-penalty);
              if(old && ['approved','paid','locked'].includes(old.status)) continue;
              rows.push({employee_id:emp.id,salary_month:monthStart,base_salary:Number(emp.monthly_salary||0),eligible_days:eligibleDays,approved_lop_days:lop,advances_deducted:advancesAmount,other_deductions:other,incentive_display_amount:incentive,weekly_off_days:weekOff,weekly_off_extra:Number(extra.toFixed(2)),late_penalty_amount:Number(penalty.toFixed(2)),net_salary:Number(net.toFixed(2)),status:'draft'});
            }
            const {data:saved,error}=rows.length?await supabase.from('salary_records').upsert(rows,{onConflict:'employee_id,salary_month'}).select():{data:[],error:null};if(error)throw error;data=saved||[];
          } else if (request.type === 'DK_SALARY_LIST') {
            const {data:rows,error}=await supabase.from('salary_records').select('*').eq('salary_month',monthStart).order('created_at');if(error)throw error;data=rows||[];
          } else if (request.type === 'DK_SALARY_APPROVE') {
            if(!p.id)throw new Error('Salary record ఎంచుకోండి.');const {data:row,error}=await supabase.from('salary_records').update({status:'approved',approved_by:session.user.id}).eq('id',p.id).eq('status','draft').select().single();if(error)throw error;data=row;
          } else if (request.type === 'DK_SALARY_MARK_PAID') {
            if(!p.id)throw new Error('Salary record ఎంచుకోండి.');const {data:row,error}=await supabase.from('salary_records').update({status:'paid'}).eq('id',p.id).eq('status','approved').select().single();if(error)throw error;
            const {error:payError}=await supabase.from('salary_payment_records').insert({salary_record_id:p.id,payment_status:'paid',payment_date:p.payment_date||new Date().toISOString().slice(0,10),recorded_by:session.user.id});if(payError)throw payError;data=row;
          }
          reply(true,data,null);
        } catch(error) { reply(false,null,error.message||'Attendance & Salary operation failed'); }
        return;
      }

      // Admin-only Data Management bridge. The database RPCs perform the final
      // permission checks as well; this iframe bridge is an additional boundary.
      const dataManagementTypes = ['DK_LIST_DELETE_CANDIDATES','DK_ADMIN_SOFT_DELETE_RECORD','DK_LIST_DELETED_RECORDS','DK_ADMIN_RESTORE_RECORD'];
      if (dataManagementTypes.includes(request.type)) {
        const resultType = request.type + '_RESULT';
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({type:resultType,requestId:request.requestId,success,data:data ?? null,error:error||null},window.location.origin);
        if (!session || !profileState.admin) { reply(false,null,'Admin అనుమతి అవసరం.'); return; }
        const allowedTables = new Set(['customers','leads','lead_followups','lead_contact_attempts','sales','sale_items','exchange_records','installation_tasks','installation_service_cases','installation_service_followups','service_tasks','service_complaints','service_complaint_followups']);
        try {
          const p = request.payload || {};
          if (request.type === 'DK_LIST_DELETE_CANDIDATES') {
            const tableName = String(p.table_name || '');
            if (!allowedTables.has(tableName)) throw new Error('ఈ Record Type‌ను Delete చేయడానికి అనుమతి లేదు.');
            const {data,error} = await supabase.from(tableName).select('*').limit(300);
            if (error) throw error;
            const rows = (data || []).map(row => ({...row, _table_name:tableName}));
            reply(true,rows,null);
          } else if (request.type === 'DK_ADMIN_SOFT_DELETE_RECORD') {
            const tableName = String(p.table_name || '');
            if (!allowedTables.has(tableName)) throw new Error('ఈ Record Type‌ను Delete చేయడానికి అనుమతి లేదు.');
            if (!p.record_id) throw new Error('Record ఎంచుకోండి.');
            if (!String(p.reason || '').trim()) throw new Error('Delete కారణం తప్పనిసరి.');
            const {data,error} = await supabase.rpc('dk_admin_soft_delete_record',{p_table_name:tableName,p_record_id:p.record_id,p_reason:String(p.reason).trim()});
            if (error) throw error;
            reply(true,data,null);
          } else if (request.type === 'DK_LIST_DELETED_RECORDS') {
            const {data,error} = await supabase.rpc('dk_admin_list_deleted_records',{p_include_restored:p.include_restored===true});
            if (error) throw error;
            reply(true,data || [],null);
          } else if (request.type === 'DK_ADMIN_RESTORE_RECORD') {
            if (!p.deletion_id) throw new Error('Deleted Record ఎంచుకోండి.');
            const {data,error} = await supabase.rpc('dk_admin_restore_record',{p_deletion_id:p.deletion_id,p_reason:String(p.reason || 'Restored by Admin').trim()});
            if (error) throw error;
            reply(true,data,null);
          }
        } catch(error) { reply(false,null,error.message || 'Data Management operation failed'); }
        return;
      }


      if (request.type === 'DK_GET_ADMIN_MENU_SETTINGS' || request.type === 'DK_SAVE_ADMIN_MENU_SETTINGS') {
        const resultType = request.type + '_RESULT';
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({type:resultType,requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if (!session || !profileState.admin) { reply(false,null,'Admin అనుమతి అవసరం.'); return; }
        try {
          if (request.type === 'DK_GET_ADMIN_MENU_SETTINGS') {
            const {data,error} = await supabase.from('dk_admin_ui_preferences').select('hidden_menu_keys,sidebar_groups,sidebar_group_assignments').eq('user_id',session.user.id).maybeSingle();
            if (error) throw error;
            reply(true,{hidden_menu_keys:data?.hidden_menu_keys||[],sidebar_groups:Array.isArray(data?.sidebar_groups)?data.sidebar_groups:[],sidebar_group_assignments:data?.sidebar_group_assignments&&typeof data.sidebar_group_assignments==='object'?data.sidebar_group_assignments:{}},null);
          } else {
            const allowed = new Set(['customers','existing-customers','leads','followups','sales','incentives','service-records','installation','service-centers','campaigns','offers','offer-catalog','auction-zone','employees','reopens','lead-history','data-management','products','notifications-history','team-chat-moderation','reports','training','notifications']);
            const hidden = Array.isArray(request.payload?.hidden_menu_keys) ? [...new Set(request.payload.hidden_menu_keys.filter(k=>allowed.has(k)))] : [];
            const rawGroups=Array.isArray(request.payload?.sidebar_groups)?request.payload.sidebar_groups:[];
            const groups=rawGroups.filter(g=>g&&typeof g.id==='string'&&typeof g.name==='string'&&g.id.trim()&&g.name.trim()).slice(0,100).map(g=>({id:g.id.trim().slice(0,80),name:g.name.trim().slice(0,40)}));
            const groupIds=new Set(groups.map(g=>g.id));
            const rawAssignments=request.payload?.sidebar_group_assignments&&typeof request.payload.sidebar_group_assignments==='object'?request.payload.sidebar_group_assignments:{};
            const assignments={};
            for (const [key,value] of Object.entries(rawAssignments)) {
              if (allowed.has(key)&&typeof value==='string'&&groupIds.has(value)) assignments[key]=value;
            }
            const {data,error} = await supabase.from('dk_admin_ui_preferences').upsert({user_id:session.user.id,hidden_menu_keys:hidden,sidebar_groups:groups,sidebar_group_assignments:assignments,updated_at:new Date().toISOString()},{onConflict:'user_id'}).select('hidden_menu_keys,sidebar_groups,sidebar_group_assignments').single();
            if (error) throw error;
            reply(true,{hidden_menu_keys:data.hidden_menu_keys||[],sidebar_groups:Array.isArray(data.sidebar_groups)?data.sidebar_groups:[],sidebar_group_assignments:data.sidebar_group_assignments&&typeof data.sidebar_group_assignments==='object'?data.sidebar_group_assignments:{}},null);
          }
        } catch(error) { reply(false,null,error.message||'Menu Settings operation failed'); }
        return;
      }

      // Auction Zone: Admin-only calls to the protected Auction RPC functions.
      const auctionAdminTypes = ['DK_AUCTION_ADMIN_LIST','DK_AUCTION_PENDING_DEPOSITS','DK_AUCTION_CREATE','DK_AUCTION_VERIFY_DEPOSIT','DK_AUCTION_CLOSE'];
      if (auctionAdminTypes.includes(request.type)) {
        const resultType = request.type + '_RESULT';
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({type:resultType,requestId:request.requestId,success,data:data ?? null,error:error||null},window.location.origin);
        if (!session || !profileState.admin) { reply(false,null,'Admin అనుమతి అవసరం.'); return; }
        try {
          const p = request.payload || {};
          let data, error;
          if (request.type === 'DK_AUCTION_ADMIN_LIST') {
            ({data,error} = await supabase.rpc('dk_admin_list_auctions'));
          } else if (request.type === 'DK_AUCTION_PENDING_DEPOSITS') {
            ({data,error} = await supabase.rpc('dk_admin_pending_deposits'));
          } else if (request.type === 'DK_AUCTION_CREATE') {
            ({data,error} = await supabase.rpc('dk_admin_create_auction', {
              p_product_name:p.product_name,p_brand:p.brand,p_model:p.model,
              p_condition:p.condition,p_condition_details:p.condition_details,
              p_repair_details:p.repair_details,p_description:p.description,
              p_starting_price:p.starting_price,p_reserve_price:p.reserve_price,
              p_minimum_increment:p.minimum_increment,p_buy_now_price:p.buy_now_price,
              p_start_at:p.start_at,p_end_at:p.end_at
            }));
          } else if (request.type === 'DK_AUCTION_VERIFY_DEPOSIT') {
            ({data,error} = await supabase.rpc('dk_admin_verify_auction_deposit', {
              p_deposit_id:p.deposit_id,p_approve:p.approve===true,p_admin_note:p.admin_note||null
            }));
          } else if (request.type === 'DK_AUCTION_CLOSE') {
            ({data,error} = await supabase.rpc('dk_admin_close_auction',{p_auction_id:p.auction_id}));
          }
          if (error) throw error;
          reply(true,data,null);
        } catch(error) { reply(false,null,error.message || 'Auction operation failed'); }
        return;
      }

      // Offers & Posters: Admin-only bridge to the dedicated offers table and poster bucket.
      if (['DK_LIST_OFFERS','DK_SAVE_OFFER','DK_DELETE_OFFER'].includes(request.type)) {
        const resultType = request.type + '_RESULT';
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({type:resultType,requestId:request.requestId,success,data:data ?? null,error:error||null},window.location.origin);
        if (!session || !profileState.admin) { reply(false, null, 'Admin అనుమతి అవసరం.'); return; }
        const bucket = 'dk-offer-posters';
        let uploadedPosterPath = null;
        try {
          const p = request.payload || {};
          if (request.type === 'DK_LIST_OFFERS') {
            const {data,error} = await supabase.from('dk_promotional_offers')
              .select('id,offer_name,offer_details,product_category,product_master_ids,valid_from,valid_to,status,poster_url,poster_path,created_at,updated_at,media:dk_promotional_offer_media(id,media_type,media_url,storage_path,mime_type,file_name,sort_order)')
              .order('created_at',{ascending:false}).limit(300);
            if (error) throw error;
            const rows=data||[];
            const linkedIds=[...new Set(rows.flatMap(row=>Array.isArray(row.product_master_ids)?row.product_master_ids:[]).map(String))];
            let masterProducts=[];
            if(linkedIds.length){
              const {data:masterData,error:masterError}=await supabase.from('dk_product_master')
                .select('id,product_name,product_category,brand,model,is_active').in('id',linkedIds);
              if(masterError)throw masterError;
              masterProducts=masterData||[];
            }
            const enriched=rows.map(row=>({...row,linked_products:masterProducts.filter(product=>(row.product_master_ids||[]).includes(product.id))}));
            reply(true,enriched,null);
            return;
          }
          if (request.type === 'DK_SAVE_OFFER') {
            const offerName = String(p.offer_name||'').trim();
            const offerDetails = String(p.offer_details||'').trim();
            const requestedProductIds = [...new Set((Array.isArray(p.product_master_ids)?p.product_master_ids:[]).map(String).filter(Boolean))];
            if (!requestedProductIds.length) throw new Error('Product Master నుంచి కనీసం ఒక Active Product ఎంచుకోండి.');
            const {data:masterProducts,error:masterError}=await supabase.from('dk_product_master')
              .select('id,product_name,product_category,is_active').in('id',requestedProductIds);
            if(masterError)throw masterError;
            if((masterProducts||[]).length!==requestedProductIds.length)throw new Error('ఎంచుకున్న Product Masterలో ఒకటి లేదా అంతకంటే ఎక్కువ Products కనిపించలేదు. Refresh చేసి మళ్లీ ఎంచుకోండి.');
            const inactiveProduct=(masterProducts||[]).find(product=>product.is_active===false);
            if(inactiveProduct)throw new Error(`${inactiveProduct.product_name} Inactiveలో ఉంది. Active Product మాత్రమే Offer‌కు Link చేయండి.`);
            const linkedCategories=[...new Set((masterProducts||[]).map(product=>String(product.product_category||'').trim()).filter(Boolean))];
            const productCategory = linkedCategories.length===1?linkedCategories[0]:linkedCategories.join(' + ');
            const validFrom = String(p.valid_from||'');
            const validTo = String(p.valid_to||'');
            const status = p.status === 'inactive' ? 'inactive' : 'active';
            if (!offerName || !offerDetails || !productCategory || !validFrom || !validTo) throw new Error('Offer Name, Details, Product Master Selection, Validity తప్పనిసరి.');
            if (validTo < validFrom) throw new Error('Validity End Date, Start Date కంటే ముందు ఉండకూడదు.');
            let existing = null;
            if (p.id) {
              const {data,error} = await supabase.from('dk_promotional_offers').select('id,poster_path,product_master_ids,media:dk_promotional_offer_media(id,sort_order)').eq('id',p.id).maybeSingle();
              if (error) throw error;
              if (!data) throw new Error('Edit చేయాల్సిన Offer కనిపించలేదు. Refresh చేసి మళ్లీ ప్రయత్నించండి.');
              existing = data;
            }
            let posterPath = existing?.poster_path || null;
            let posterUrl = null;
            if (p.poster_data_url) {
              const match = String(p.poster_data_url).match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
              if (!match) throw new Error('PNG, JPG లేదా WEBP Poster మాత్రమే అనుమతి.');
              const mimeType = match[1];
              const base64 = match[2];
              const binary = atob(base64);
              if (binary.length > 5 * 1024 * 1024) throw new Error('Poster Image 5 MB కంటే తక్కువగా ఉండాలి.');
              const bytes = new Uint8Array(binary.length);
              for (let i=0;i<binary.length;i++) bytes[i] = binary.charCodeAt(i);
              const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1];
              const randomPart = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now());
              uploadedPosterPath = `${session.user.id}/${Date.now()}-${randomPart}.${extension}`;
              const {error:uploadError} = await supabase.storage.from(bucket).upload(uploadedPosterPath,new Blob([bytes],{type:mimeType}),{contentType:mimeType,upsert:false});
              if (uploadError) throw uploadError;
              posterPath = uploadedPosterPath;
            }
            if (posterPath) {
              const {data:publicData} = supabase.storage.from(bucket).getPublicUrl(posterPath);
              posterUrl = publicData?.publicUrl || null;
              if (!posterUrl) throw new Error('Poster URL తయారు కాలేదు.');
            }
            const values = {offer_name:offerName,offer_details:offerDetails,product_category:productCategory,product_master_ids:requestedProductIds,valid_from:validFrom,valid_to:validTo,status,poster_url:posterUrl,poster_path:posterPath,updated_at:new Date().toISOString()};
            let query = p.id
              ? supabase.from('dk_promotional_offers').update(values).eq('id',p.id)
              : supabase.from('dk_promotional_offers').insert({...values,created_by:session.user.id});
            const {data,error} = await query.select('id,offer_name,offer_details,product_category,product_master_ids,valid_from,valid_to,status,poster_url,poster_path,created_at,updated_at').single();
            if (error) throw error;
            if (p.id && uploadedPosterPath && existing?.poster_path && existing.poster_path !== uploadedPosterPath) {
              await supabase.storage.from(bucket).remove([existing.poster_path]);
            }
            const offerMedia = Array.isArray(p.media) ? p.media : [];
            if(offerMedia.length>10) throw new Error('ఒక Offer‌కు గరిష్ఠంగా 10 Photos / Videos మాత్రమే అనుమతి.');
            const mediaTotalBytes=offerMedia.reduce((sum,item)=>sum+Math.floor((String(item.data_url||'').length*3)/4),0);
            if(mediaTotalBytes>100*1024*1024) throw new Error('అన్ని Photos / Videos కలిపి 100 MB లోపు ఉండాలి.');
            const mediaSortOffset=Array.isArray(existing?.media)&&existing.media.length?Math.max(-1,...existing.media.map(item=>Number(item.sort_order)||0))+1:0;
            for (let i=0;i<offerMedia.length;i++) {
              const item=offerMedia[i];
              const match=String(item.data_url||'').match(/^data:(image\/(?:png|jpeg|webp)|video\/(?:mp4|webm|quicktime));base64,([A-Za-z0-9+/=]+)$/);
              if(!match) throw new Error((item.file_name||'Media File')+' ఫైల్ Format సరైంది కాదు.');
              const mimeType=match[1], binary=atob(match[2]);
              if(binary.length>50*1024*1024) throw new Error((item.file_name||'Media File')+' 50 MB కంటే ఎక్కువగా ఉంది.');
              const bytes=new Uint8Array(binary.length); for(let j=0;j<binary.length;j++) bytes[j]=binary.charCodeAt(j);
              const ext=mimeType==='image/jpeg'?'jpg':mimeType==='video/quicktime'?'mov':mimeType.split('/')[1];
              const rand=(typeof crypto!=='undefined'&&crypto.randomUUID)?crypto.randomUUID():String(Date.now());
              const path=`${session.user.id}/offers/${data.id}/${Date.now()}-${i}-${rand}.${ext}`;
              const {error:upErr}=await supabase.storage.from(bucket).upload(path,new Blob([bytes],{type:mimeType}),{contentType:mimeType,upsert:false});
              if(upErr) throw upErr;
              const {data:pub}=supabase.storage.from(bucket).getPublicUrl(path);
              if(!pub?.publicUrl) throw new Error('Offer media URL తయారు కాలేదు.');
              const {error:mediaErr}=await supabase.from('dk_promotional_offer_media').insert({offer_id:data.id,media_type:mimeType.startsWith('video/')?'video':'image',media_url:pub.publicUrl,storage_path:path,mime_type:mimeType,file_name:item.file_name||null,sort_order:mediaSortOffset+i});
              if(mediaErr) throw mediaErr;
            }
            reply(true,data,null);
            return;
          }
          if (request.type === 'DK_DELETE_OFFER') {
            if (!p.id) throw new Error('Delete చేయాల్సిన Offer ఎంచుకోండి.');
            const {data:existing,error:readError} = await supabase.from('dk_promotional_offers').select('id,poster_path').eq('id',p.id).maybeSingle();
            if (readError) throw readError;
            if (!existing) throw new Error('Offer ఇప్పటికే Delete అయింది లేదా కనిపించడం లేదు.');
            const {error} = await supabase.from('dk_promotional_offers').delete().eq('id',p.id);
            if (error) throw error;
            if (existing.poster_path) {
              const {error:storageError} = await supabase.storage.from(bucket).remove([existing.poster_path]);
              if (storageError) console.warn('Offer deleted; poster cleanup needs attention:',storageError.message);
            }
            reply(true,{id:p.id},null);
            return;
          }
        } catch (error) {
          if (uploadedPosterPath) {
            try { await supabase.storage.from(bucket).remove([uploadedPosterPath]); } catch (_) {}
          }
          reply(false,null,error.message||'Offers operation failed');
          return;
        }
      }


      // Product Offer Catalog: additive Admin bridge for the six catalog tables.
      const offerCatalogTypes = ['DK_LIST_OFFER_CATEGORIES','DK_SAVE_OFFER_CATEGORY','DK_LIST_OFFER_PRODUCTS','DK_SAVE_OFFER_PRODUCT','DK_LIST_OFFER_SHARES','DK_LIST_OFFER_ENQUIRIES'];
      if (offerCatalogTypes.includes(request.type)) {
        const resultType = request.type + '_RESULT';
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({type:resultType,requestId:request.requestId,success,data:data ?? null,error:error||null},window.location.origin);
        if (!session || !profileState.admin) { reply(false,null,'Admin అనుమతి అవసరం.'); return; }
        const bucket = 'dk-offer-posters';
        const uploadedPaths = [];
        try {
          const p = request.payload || {};
          if (request.type === 'DK_LIST_OFFER_CATEGORIES') {
            const {data,error} = await supabase.from('dk_offer_categories').select('id,category_name,sort_order,is_active,is_visible_to_employees,created_at,updated_at').order('sort_order').order('category_name');
            if (error) throw error;
            reply(true,data || [],null); return;
          }
          if (request.type === 'DK_SAVE_OFFER_CATEGORY') {
            const categoryName = String(p.category_name || '').trim();
            if (!categoryName) throw new Error('Category పేరు తప్పనిసరి.');
            const values = {category_name:categoryName,is_visible_to_employees:p.is_visible_to_employees !== false,is_active:p.is_active !== false,updated_at:new Date().toISOString()};
            const query = p.id
              ? supabase.from('dk_offer_categories').update(values).eq('id',p.id)
              : supabase.from('dk_offer_categories').insert(values);
            const {data,error} = await query.select('id,category_name,sort_order,is_active,is_visible_to_employees,created_at,updated_at').single();
            if (error) throw error;
            reply(true,data,null); return;
          }
          if (request.type === 'DK_LIST_OFFER_PRODUCTS') {
            const {data,error} = await supabase.from('dk_offer_products')
              .select('id,product_master_id,category_id,product_name,brand,model,product_type,condition_details,description,selling_price,mrp,warranty_details,availability_status,is_active,is_visible_to_employees,created_at,updated_at,category:dk_offer_categories(id,category_name,is_active,is_visible_to_employees),photos:dk_offer_product_photos(id,image_url,storage_path,sort_order),media:dk_offer_product_media(id,media_type,media_url,storage_path,mime_type,file_name,sort_order),offer_links:dk_offer_product_links(offer_id)')
              .order('created_at',{ascending:false}).limit(500);
            if (error) throw error;
            const rows = (data || []).map(row => ({...row,offer_ids:(row.offer_links || []).map(link => link.offer_id)}));
            reply(true,rows,null); return;
          }
          if (request.type === 'DK_SAVE_OFFER_PRODUCT') {
            throw new Error('Catalog‌లో Product Create / Edit నిలిపివేయబడింది. Product & Incentive Setupలో మాత్రమే Product నమోదు చేయండి.');
            const productName = String(p.product_name || '').trim();
            if (!productName || !p.category_id) throw new Error('Product పేరు మరియు Category తప్పనిసరి.');
            const productType = p.product_type === 'used' ? 'used' : 'new';
            const condition = String(p.condition_details || '').trim();
            if (productType === 'used' && !condition) throw new Error('Used Product Condition తప్పనిసరి.');
            const availability = ['available','reserved','sold'].includes(p.availability_status) ? p.availability_status : 'available';
            const values = {
              category_id:p.category_id, product_name:productName,
              brand:String(p.brand || '').trim() || null, model:String(p.model || '').trim() || null,
              product_type:productType, condition_details:condition || null,
              description:String(p.description || '').trim() || null,
              selling_price:p.selling_price === '' || p.selling_price == null ? null : Number(p.selling_price),
              mrp:p.mrp === '' || p.mrp == null ? null : Number(p.mrp),
              warranty_details:String(p.warranty_details || '').trim() || null,
              availability_status:availability,
              is_visible_to_employees:p.is_visible_to_employees !== false,
              is_active:p.is_active !== false, updated_at:new Date().toISOString()
            };
            let productId = p.id || null;
            if (productId) {
              const {data,error} = await supabase.from('dk_offer_products').update(values).eq('id',productId).select('id').single();
              if (error) throw error;
              productId = data.id;
            } else {
              const {data,error} = await supabase.from('dk_offer_products').insert(values).select('id').single();
              if (error) throw error;
              productId = data.id;
            }
            const offerIds = [...new Set(Array.isArray(p.offer_ids) ? p.offer_ids.filter(Boolean) : [])];
            const {error:linkDeleteError} = await supabase.from('dk_offer_product_links').delete().eq('product_id',productId);
            if (linkDeleteError) throw linkDeleteError;
            if (offerIds.length) {
              const {error:linkInsertError} = await supabase.from('dk_offer_product_links').insert(offerIds.map(offer_id=>({product_id:productId,offer_id})));
              if (linkInsertError) throw linkInsertError;
            }
            const photos = Array.isArray(p.photos) ? p.photos : [];
            for (let i=0;i<photos.length;i++) {
              const photo = photos[i];
              const match = String(photo.data_url || '').match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
              if (!match) continue;
              const mimeType = match[1], binary = atob(match[2]);
              if (binary.length > 5 * 1024 * 1024) throw new Error('ప్రతి Product Photo 5 MB కంటే తక్కువగా ఉండాలి.');
              const bytes = new Uint8Array(binary.length);
              for (let j=0;j<binary.length;j++) bytes[j] = binary.charCodeAt(j);
              const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1];
              const randomPart = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now());
              const path = `${session.user.id}/catalog/${productId}/${Date.now()}-${i}-${randomPart}.${ext}`;
              const {error:uploadError} = await supabase.storage.from(bucket).upload(path,new Blob([bytes],{type:mimeType}),{contentType:mimeType,upsert:false});
              if (uploadError) throw uploadError;
              uploadedPaths.push(path);
              const {data:publicData} = supabase.storage.from(bucket).getPublicUrl(path);
              const imageUrl = publicData?.publicUrl;
              if (!imageUrl) throw new Error('Product Photo URL తయారు కాలేదు.');
              const {error:photoError} = await supabase.from('dk_offer_product_photos').insert({product_id:productId,image_url:imageUrl,storage_path:path,sort_order:i});
              if (photoError) throw photoError;
            }
            const productMedia = Array.isArray(p.media) ? p.media : [];
            for(let i=0;i<productMedia.length;i++){
              const item=productMedia[i];
              const match=String(item.data_url||'').match(/^data:(image\/(?:png|jpeg|webp)|video\/(?:mp4|webm|quicktime));base64,([A-Za-z0-9+/=]+)$/);
              if(!match) continue;
              const mimeType=match[1],binary=atob(match[2]);
              if(binary.length>50*1024*1024) throw new Error('ప్రతి Product Media 50 MB కంటే తక్కువగా ఉండాలి.');
              const bytes=new Uint8Array(binary.length);for(let j=0;j<binary.length;j++)bytes[j]=binary.charCodeAt(j);
              const ext=mimeType==='image/jpeg'?'jpg':mimeType==='video/quicktime'?'mov':mimeType.split('/')[1];
              const rand=(typeof crypto!=='undefined'&&crypto.randomUUID)?crypto.randomUUID():String(Date.now());
              const path=`${session.user.id}/catalog/${productId}/media-${Date.now()}-${i}-${rand}.${ext}`;
              const {error:upErr}=await supabase.storage.from(bucket).upload(path,new Blob([bytes],{type:mimeType}),{contentType:mimeType,upsert:false});
              if(upErr)throw upErr;uploadedPaths.push(path);
              const {data:pub}=supabase.storage.from(bucket).getPublicUrl(path);if(!pub?.publicUrl)throw new Error('Product Media URL తయారు కాలేదు.');
              const {error:mediaErr}=await supabase.from('dk_offer_product_media').insert({product_id:productId,media_type:mimeType.startsWith('video/')?'video':'image',media_url:pub.publicUrl,storage_path:path,mime_type:mimeType,file_name:item.file_name||null,sort_order:i});
              if(mediaErr)throw mediaErr;
            }
            reply(true,{id:productId},null); return;
          }
          if (request.type === 'DK_LIST_OFFER_SHARES') {
            const {data,error} = await supabase.from('dk_offer_share_history')
              .select('id,employee_id,product_id,offer_id,customer_name,customer_mobile,share_channel,shared_at,employee:employees(full_name,employee_code),product:dk_offer_products(product_name)')
              .order('shared_at',{ascending:false}).limit(500);
            if (error) throw error;
            reply(true,data || [],null); return;
          }
          if (request.type === 'DK_LIST_OFFER_ENQUIRIES') {
            const {data,error} = await supabase.from('dk_offer_enquiries')
              .select('id,employee_id,product_id,offer_id,customer_name,customer_mobile,enquiry_note,enquiry_status,created_at,employee:employees(full_name,employee_code),product:dk_offer_products(product_name)')
              .order('created_at',{ascending:false}).limit(500);
            if (error) throw error;
            reply(true,data || [],null); return;
          }
        } catch(error) {
          if (uploadedPaths.length) { try { await supabase.storage.from(bucket).remove(uploadedPaths); } catch (_) {} }
          reply(false,null,error?.message || 'Offer Catalog operation failed');
          return;
        }
      }

      if (request.type === 'DK_LIST_SERVICE_CENTERS') {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({ type:'DK_LIST_SERVICE_CENTERS_RESULT', requestId:request.requestId, success, data:data||[], error:error||null }, window.location.origin);
        if (!session || !profileState.admin) { reply(false, [], 'Admin అనుమతి అవసరం.'); return; }
        try {
          const { data, error } = await supabase.from('service_centers').select('id,company_name,phone_number,is_active,created_at,updated_at').order('company_name',{ascending:true});
          if (error) throw error;
          reply(true, data||[], null);
        } catch (error) { reply(false, [], error.message||'Service Centers load failed'); }
        return;
      }

      if (request.type === 'DK_SAVE_SERVICE_CENTER') {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({ type:'DK_SAVE_SERVICE_CENTER_RESULT', requestId:request.requestId, success, data:data||null, error:error||null }, window.location.origin);
        if (!session || !profileState.admin) { reply(false, null, 'Admin అనుమతి అవసరం.'); return; }
        const payload = request.payload || {};
        const companyName = String(payload.company_name||'').trim();
        const phoneNumber = String(payload.phone_number||'').replace(/[^0-9+]/g,'').slice(0,15);
        if (!companyName) { reply(false, null, 'Service Center పేరు నమోదు చేయండి.'); return; }
        if (!phoneNumber) { reply(false, null, 'Phone Number నమోదు చేయండి.'); return; }
        try {
          const values = { company_name:companyName, phone_number:phoneNumber, is_active:payload.is_active!==false, updated_at:new Date().toISOString() };
          const query = payload.id
            ? supabase.from('service_centers').update(values).eq('id',payload.id).select('id,company_name,phone_number,is_active').single()
            : supabase.from('service_centers').insert(values).select('id,company_name,phone_number,is_active').single();
          const { data, error } = await query;
          if (error) throw error;
          reply(true, data, null);
        } catch (error) { reply(false, null, error.message||'Service Center save failed'); }
        return;
      }

      if (request.type === 'DK_DELETE_SERVICE_CENTER') {
        const reply = (success, error) => dashboardFrame.current?.contentWindow?.postMessage({ type:'DK_DELETE_SERVICE_CENTER_RESULT', requestId:request.requestId, success, error:error||null }, window.location.origin);
        if (!session || !profileState.admin) { reply(false, 'Admin అనుమతి అవసరం.'); return; }
        try {
          const { error } = await supabase.from('service_centers').delete().eq('id',request.payload?.id);
          if (error) throw error;
          reply(true, null);
        } catch (error) { reply(false, error.message||'Service Center delete failed'); }
        return;
      }

      if(request.type==='DK_LIST_TEAM_CHAT'){
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_LIST_TEAM_CHAT_RESULT',requestId:request.requestId,success,data:data||[],error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,[],'Admin permission required');return;}
        try{const {data,error}=await supabase.from('dk_team_chat_messages').select('id,employee_id,message_text,image_path,created_at,employee:employees(full_name,employee_code)').gte('created_at',new Date(Date.now()-7*86400000).toISOString()).order('created_at',{ascending:false}).limit(500);if(error)throw error;const rows=data||[];await Promise.all(rows.map(async row=>{if(row.image_path){const {data:signed}=await supabase.storage.from('dk-team-chat').createSignedUrl(row.image_path,1800);row.image_url=signed?.signedUrl||'';}}));reply(true,rows,null);}catch(error){reply(false,[],error.message||'Chat load failed');}return;
      }
      if(request.type==='DK_DELETE_TEAM_CHAT'){
        const reply=(success,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_DELETE_TEAM_CHAT_RESULT',requestId:request.requestId,success,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,'Admin permission required');return;}
        try{const id=request.payload?.id;const imagePath=request.payload?.imagePath||null;const {error}=await supabase.from('dk_team_chat_messages').delete().eq('id',id);if(error)throw error;if(imagePath){const {error:storageError}=await supabase.storage.from('dk-team-chat').remove([imagePath]);if(storageError)throw storageError;}reply(true,null);}catch(error){reply(false,error.message||'Delete failed');}return;
      }

      if (request.type === 'DK_LIST_RATE_AUDIT' || request.type === 'DK_LIST_NOTIFICATIONS') {
        const replyType=request.type+'_RESULT';
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:replyType,requestId:request.requestId,success,data:data||[],error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,[],'Admin అనుమతి అవసరం.');return;}
        try {
          const table=request.type==='DK_LIST_RATE_AUDIT'?'dk_incentive_rate_audit':'dk_notifications';
          const select=request.type==='DK_LIST_RATE_AUDIT'?'id,product_category,product_name,old_amount,new_amount,changed_at,action,employee:employees(full_name,employee_code)':'id,title,message,notification_type,target_employee_id,created_at,expires_at';
          let query=supabase.from(table).select(select).order(request.type==='DK_LIST_RATE_AUDIT'?'changed_at':'created_at',{ascending:false}).limit(300);
          const {data,error}=await query;if(error)throw error;reply(true,data||[],null);
        }catch(error){reply(false,[],error.message||'Load failed');} return;
      }
      if (request.type === 'DK_LIST_PRODUCT_CATEGORIES') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_LIST_PRODUCT_CATEGORIES_RESULT',requestId:request.requestId,success,data:data||[],error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,[],'Admin అనుమతి అవసరం.');return;}
        try { const {data,error}=await supabase.from('dk_product_categories').select('id,category_name,is_active').order('category_name',{ascending:true}); if(error)throw error; reply(true,data||[],null); }
        catch(error){reply(false,[],error.message||'Category Load failed');} return;
      }
      if (request.type === 'DK_SAVE_PRODUCT_CATEGORY') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_SAVE_PRODUCT_CATEGORY_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,null,'Admin అనుమతి అవసరం.');return;}
        try {
          const p=request.payload||{}; const name=String(p.category_name||'').trim();
          if(!name)throw new Error('Category Name తప్పనిసరి.');
          const duplicateQuery=await supabase.from('dk_product_categories').select('id').ilike('category_name',name).neq('id',p.id||'00000000-0000-0000-0000-000000000000').limit(1);
          if(duplicateQuery.error)throw duplicateQuery.error;
          if((duplicateQuery.data||[]).length)throw new Error('ఈ Category ఇప్పటికే ఉంది.');
          const values={category_name:name,is_active:p.is_active!==false};
          if(p.id){
            const {data:old,error:oldError}=await supabase.from('dk_product_categories').select('category_name').eq('id',p.id).single();if(oldError)throw oldError;
            const {data,error}=await supabase.from('dk_product_categories').update(values).eq('id',p.id).select('id,category_name,is_active').single();if(error)throw error;
            if(old.category_name!==name){const {error:productsError}=await supabase.from('dk_product_master').update({product_category:name}).eq('product_category',old.category_name);if(productsError)throw productsError;}
            reply(true,data,null);
          } else {const {data,error}=await supabase.from('dk_product_categories').insert(values).select('id,category_name,is_active').single();if(error)throw error;reply(true,data,null);}
        } catch(error){reply(false,null,error.message||'Category Save failed');} return;
      }
      if (request.type === 'DK_LIST_CUSTOMERS_MASTER') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_LIST_CUSTOMERS_MASTER_RESULT',requestId:request.requestId,success,data:data||[],error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,[],'Admin అనుమతి అవసరం.');return;}
        try {
          const allRows=[]; const batchSize=1000; let offset=0;
          while(true){
            const {data,error}=await supabase.from('customers').select('*').order('created_at',{ascending:false}).range(offset,offset+batchSize-1);
            if(error)throw error;
            const batch=data||[]; allRows.push(...batch);
            if(batch.length<batchSize)break;
            offset+=batchSize;
            if(offset>100000)throw new Error('Customer records 100,000 దాటాయి. Admin pagination అవసరం.');
          }
          reply(true,allRows,null);
        }
        catch(error){reply(false,[],error.message||'Customers Load failed');} return;
      }
      if (request.type === 'DK_LIST_PRODUCTS') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_LIST_PRODUCTS_RESULT',requestId:request.requestId,success,data:data||[],error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,[],'Admin అనుమతి అవసరం.');return;}
        try {
          const {data,error}=await supabase.from('dk_product_master').select('id,product_name,product_category,brand,model,is_active').order('product_name',{ascending:true});
          if(error)throw error;reply(true,data||[],null);
        } catch(error) { reply(false,[],error.message||'Product Master load failed'); }
        return;
      }
      if (request.type === 'DK_SAVE_PRODUCT') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_SAVE_PRODUCT_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,null,'Admin అనుమతి అవసరం.');return;}
        try {
          const p=request.payload||{};
          const productName=String(p.product_name||'').trim();
          const productCategory=String(p.product_category||'').trim();
          if(!productName||!productCategory)throw new Error('Product Name మరియు Category తప్పనిసరి.');
          const {data:category,error:categoryError}=await supabase.from('dk_product_categories').select('id').eq('category_name',productCategory).eq('is_active',true).maybeSingle();
          if(categoryError)throw categoryError;if(!category)throw new Error('ముందుగా Product Category Managementలో Active Category Create చేయండి.');
          const values={product_name:productName,product_category:productCategory,brand:String(p.brand||'').trim()||null,model:String(p.model||'').trim()||null,is_active:p.is_active!==false};
          const query=p.id
            ? supabase.from('dk_product_master').update(values).eq('id',p.id).select('id,product_name,product_category,brand,model,is_active').single()
            : supabase.from('dk_product_master').insert(values).select('id,product_name,product_category,brand,model,is_active').single();
          const {data,error}=await query;if(error)throw error;reply(true,data,null);
        } catch(error) { reply(false,null,error.message||'Product Save failed'); }
        return;
      }
      if(request.type==='DK_UPDATE_PRODUCT_RATE'){
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_UPDATE_PRODUCT_RATE_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,null,'Admin అనుమతి అవసరం.');return;}
        try{const p=request.payload||{};if(!p.productId)throw new Error('Product Master నుంచి Product Select చేయండి.');const {data:product,error:productError}=await supabase.from('dk_product_master').select('id,product_name,product_category').eq('id',p.productId).maybeSingle();if(productError)throw productError;if(!product)throw new Error('ఎంచుకున్న Product Master‌లో లేదు.');if(product.product_name!==p.productName||product.product_category!==p.category)throw new Error('Product వివరాలు మారాయి. Refresh చేసి మళ్లీ Select చేయండి.');const {data,error}=await supabase.rpc('dk_admin_update_product_rate',{p_product_category:product.product_category,p_product_name:product.product_name,p_incentive_amount:Number(p.amount),p_effective_from:p.effectiveFrom,p_effective_to:p.effectiveTo});if(error)throw error;reply(true,data,null);}catch(error){reply(false,null,error.message||'Rate update failed');}return;
      }
      if(request.type==='DK_SEND_NOTIFICATION'){
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_SEND_NOTIFICATION_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,null,'Admin అనుమతి అవసరం.');return;}
        try{const p=request.payload||{};const {data,error}=await supabase.rpc('dk_admin_send_notification',{p_title:p.title,p_message:p.message,p_target_employee_id:p.targetEmployeeId||null});if(error)throw error;reply(true,data,null);}catch(error){reply(false,null,error.message||'Notification failed');}return;
      }

      if (request.type === 'DK_OPEN_EMPLOYEE_PERMISSIONS') {
        if (!session || !profileState.admin) return;
        setPermissionTargetEmployeeId(request.payload?.employeeId || '');
        setAdminPermissionOpen(true);
        return;
      }

      if (request.type === 'DK_UPDATE_EMPLOYEE_DUTY_TYPE') {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({
          type: 'DK_UPDATE_EMPLOYEE_DUTY_TYPE_RESULT',
          requestId: request.requestId,
          success,
          data: data || null,
          error: error || null
        }, window.location.origin);
        if (!session || !profileState.admin) { reply(false, null, 'Admin అనుమతి అవసరం.'); return; }
        try {
          const employeeCode = String(request.payload?.employeeCode || '').trim().toUpperCase();
          const dutyType = String(request.payload?.dutyType || '').trim().toLowerCase();
          const overrideDate = request.payload?.overrideDate || null;
          if (!employeeCode) throw new Error('Employee ID కనిపించలేదు. Refresh చేసి మళ్లీ ప్రయత్నించండి.');
          if (!['store', 'hybrid'].includes(dutyType)) throw new Error('Duty Type Store లేదా Hybrid మాత్రమే ఉండాలి.');
          if (overrideDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(overrideDate))) throw new Error('సరైన తేదీ ఎంచుకోండి.');
          const { data, error } = await supabase.rpc('admin_set_employee_duty_type', {
            p_employee_code: employeeCode,
            p_duty_type: dutyType,
            p_override_date: overrideDate
          });
          if (error) throw error;
          if (data !== true) throw new Error('Duty Type Update కాలేదు. Supabase RPC ఫలితాన్ని తనిఖీ చేయండి.');
          reply(true, { employeeCode, dutyType, overrideDate }, null);
        } catch (error) {
          reply(false, null, error?.message || 'Duty Type Save కాలేదు.');
        }
        return;
      }

      if (request.type === 'DK_UPDATE_EMPLOYEE_HR_SETTINGS') {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({
          type: 'DK_UPDATE_EMPLOYEE_HR_SETTINGS_RESULT',
          requestId: request.requestId,
          success,
          data: data || null,
          error: error || null
        }, window.location.origin);
        if (!session || !profileState.admin) { reply(false, null, 'Admin అనుమతి అవసరం.'); return; }
        try {
          const p = request.payload || {};
          const employeeCode = String(p.employeeCode || '').trim().toUpperCase();
          const dutyStartTime = String(p.dutyStartTime || '');
          const dutyEndTime = String(p.dutyEndTime || '');
          const monthlySalary = Number(p.monthlySalary);
          const weeklyOffDay = String(p.weeklyOffDay || 'Sunday').trim();
          const bonusAmount = Number(p.bonusAmount ?? 0);
          const allowedWeekDays = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
          if (!employeeCode) throw new Error('Employee ID కనిపించలేదు.');
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dutyStartTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(dutyEndTime)) throw new Error('Duty Start / End Time సరైన విధంగా ఎంచుకోండి.');
          if (!Number.isFinite(monthlySalary) || monthlySalary < 0) throw new Error('Monthly Salary 0 లేదా అంతకంటే ఎక్కువ ఉండాలి.');
          if (!allowedWeekDays.includes(weeklyOffDay)) throw new Error('సరైన Weekly Off Day ఎంచుకోండి.');
          if (!Number.isFinite(bonusAmount) || bonusAmount < 0) throw new Error('Bonus Amount 0 లేదా అంతకంటే ఎక్కువ ఉండాలి.');
          const { data, error } = await supabase.rpc('admin_update_employee_hr_settings', {
            p_employee_code: employeeCode,
            p_duty_start_time: dutyStartTime,
            p_duty_end_time: dutyEndTime,
            p_monthly_salary: monthlySalary,
            p_weekly_off_day: weeklyOffDay,
            p_bonus_amount: bonusAmount
          });
          if (error) throw error;
          if (data !== true) throw new Error('HR Settings Save కాలేదు.');
          reply(true, { employeeCode, dutyStartTime, dutyEndTime, monthlySalary, weeklyOffDay, bonusAmount }, null);
        } catch (error) {
          reply(false, null, error?.message || 'HR Settings Save కాలేదు.');
        }
        return;
      }

      if (request.type === 'DK_LIST_EMPLOYEES') {
        if (!session || !profileState.admin) {
          dashboardFrame.current?.contentWindow?.postMessage({
            type: 'DK_LIST_EMPLOYEES_RESULT',
            requestId: request.requestId,
            success: false,
            error: 'Admin అనుమతి అవసరం. మళ్లీ Admin Login చేయండి.'
          }, window.location.origin);
          return;
        }
        try {
          const { data, error } = await supabase
            .from('employees')
            .select('id,employee_code,full_name,role,status,hourly_selfie_tracking,default_duty_type,duty_type_override,duty_type_override_date,monthly_salary,duty_start_time,duty_end_time')
            .order('full_name', { ascending: true });
          if (error) throw error;
          dashboardFrame.current?.contentWindow?.postMessage({
            type: 'DK_LIST_EMPLOYEES_RESULT',
            requestId: request.requestId,
            success: true,
            data: data || []
          }, window.location.origin);
        } catch (error) {
          dashboardFrame.current?.contentWindow?.postMessage({
            type: 'DK_LIST_EMPLOYEES_RESULT',
            requestId: request.requestId,
            success: false,
            error: error.message || 'Employee list load failed'
          }, window.location.origin);
        }
        return;
      }

      if (!session || !profileState.admin) {
        const resultType = request.type + '_RESULT';
        dashboardFrame.current?.contentWindow?.postMessage({ type: resultType, requestId: request.requestId, success: false, error: 'Admin అనుమతి అవసరం. మళ్లీ Admin Login చేయండి.' }, window.location.origin);
        return;
      }

      if (request.type === 'DK_LIST_LEAD_HISTORY_LEADS') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_LIST_LEAD_HISTORY_LEADS_RESULT',requestId:request.requestId,success,data:data||[],error:error||null},window.location.origin);
        try {
          const {data,error}=await supabase.from('leads').select('id,lead_code,customer_id,product_category,product_brand_model,status,created_at,original_lead_owner_id,customer:customers(full_name,mobile_number)').order('created_at',{ascending:false}).limit(5000);
          if(error)throw error; reply(true,data||[],null);
        } catch(error){reply(false,[],error.message||'Lead list load failed');}
        return;
      }
      if (request.type === 'DK_GET_LEAD_HISTORY' || request.type === 'DK_GET_INCENTIVE_LEAD_HISTORY') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:request.type+'_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        try {
          const leadId=request.payload?.leadId;if(!leadId)throw new Error('Lead ఎంచుకోండి.');
          const [leadResult,employeesResult,followupsResult,attemptsResult,detailsResult,statusResult,reopenResult,salesResult]=await Promise.all([
            supabase.from('leads').select('id,lead_code,customer_id,product_category,product_brand_model,requirement_details,employee_remarks,status,priority,created_at,original_lead_owner_id,expected_purchase_date,approximate_budget,lead_source,customer:customers(id,full_name,mobile_number,address)').eq('id',leadId).maybeSingle(),
            supabase.from('employees').select('id,employee_code,full_name,role,status').limit(1000),
            supabase.from('lead_followups').select('id,lead_id,scheduled_at,status,customer_response,followup_notes,task_assignee_id,created_at,completed_at').eq('lead_id',leadId).order('created_at',{ascending:false}).limit(1000),
            supabase.from('lead_contact_attempts').select('id,lead_id,contact_method,contact_result,notes,attempted_at,performed_by').eq('lead_id',leadId).order('attempted_at',{ascending:false}).limit(1000),
            Promise.resolve({data:[],error:null}),
            supabase.from('lead_status_history').select('id,lead_id,changed_by,old_status,new_status,reason,created_at').eq('lead_id',leadId).order('created_at',{ascending:false}).limit(1000),
            supabase.from('lead_reopen_requests').select('id,lead_id,requester_employee_id,requester_relation,reason,status,created_at,new_cycle_lead_id').eq('lead_id',leadId).order('created_at',{ascending:false}).limit(500),
            supabase.from('sales').select('id,sale_code,lead_id,customer_id,sale_date,sale_closer_id,entered_by,status,remarks,created_at,items:sale_items(*)').eq('lead_id',leadId).order('created_at',{ascending:false}).limit(100)
          ]);
          const failed=[leadResult,employeesResult,followupsResult,attemptsResult,statusResult,reopenResult,salesResult].find(x=>x.error);
          if(failed)throw failed.error;if(!leadResult.data)throw new Error('ఈ Lead IDకి రికార్డు దొరకలేదు.');
          const attemptIds=(attemptsResult.data||[]).map(x=>x.id).filter(Boolean);
          let interactionDetails=[];
          if(attemptIds.length){
            const {data,error}=await supabase.from('lead_contact_interaction_details').select('*').in('contact_attempt_id',attemptIds).order('created_at',{ascending:false}).limit(1000);
            if(error)throw error;interactionDetails=data||[];
          }
          const proofRowsResult = await supabase.from('lead_contact_attempt_proofs')
            .select('id,lead_id,contact_attempt_id,employee_id,storage_path,original_size_bytes,compressed_size_bytes,mime_type,admin_review_status,admin_review_reason,uploaded_at,admin_reviewed_at,admin_reviewed_by')
            .eq('lead_id',leadId).order('uploaded_at',{ascending:false}).limit(1000);
          if(proofRowsResult.error) throw proofRowsResult.error;
          const proofRows = await Promise.all((proofRowsResult.data||[]).map(async proof => {
            const {data: signed, error: signedError} = await supabase.storage.from('lead-call-proofs').createSignedUrl(proof.storage_path, 3600);
            if(signedError) throw signedError;
            return {...proof, signed_url:signed?.signedUrl||null};
          }));
          reply(true,{lead:leadResult.data,employees:employeesResult.data||[],followups:followupsResult.data||[],contactAttempts:attemptsResult.data||[],contactAttemptProofs:proofRows,interactionDetails,statusHistory:statusResult.data||[],reopenRequests:reopenResult.data||[],sales:salesResult.data||[],incentiveId:request.payload?.incentiveId||null},null);
        } catch(error){reply(false,null,error.message||'Lead History load failed');}
        return;
      }
      if (request.type === 'DK_REVIEW_CONTACT_ATTEMPT_PROOF') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_REVIEW_CONTACT_ATTEMPT_PROOF_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        try {
          if (!profileState.admin) throw new Error('Admin permission అవసరం.');
          const proofId=request.payload?.proofId;
          const decision=request.payload?.decision;
          const reason=String(request.payload?.reason||'').trim();
          if(!proofId || !['verified','rejected'].includes(decision)) throw new Error('Review details సరైనవి కావు.');
          if(decision==='rejected' && !reason) throw new Error('Reject చేయడానికి కారణం తప్పనిసరి.');
          const {data,error}=await supabase.from('lead_contact_attempt_proofs').update({
            admin_review_status:decision,
            admin_review_reason:decision==='rejected'?reason:null,
            admin_reviewed_by:employeeId,
            admin_reviewed_at:new Date().toISOString()
          }).eq('id',proofId).select('id,admin_review_status,admin_review_reason,admin_reviewed_at,admin_reviewed_by').single();
          if(error) throw error;
          reply(true,data,null);
        } catch(error){reply(false,null,error.message||'Proof review failed');}
        return;
      }
      if (request.type === 'DK_LIST_REOPEN_REQUESTS') {
        try {
          const { data, error } = await supabase.from('lead_reopen_requests').select('id,lead_id,requester_employee_id,requester_relation,reason,status,created_at').eq('status','pending').order('created_at',{ascending:true});
          if (error) throw error;
          dashboardFrame.current?.contentWindow?.postMessage({ type: 'DK_LIST_REOPEN_REQUESTS_RESULT', requestId: request.requestId, success: true, data: data || [] }, window.location.origin);
        } catch (error) { dashboardFrame.current?.contentWindow?.postMessage({ type: 'DK_LIST_REOPEN_REQUESTS_RESULT', requestId: request.requestId, success: false, error: error.message || 'Load failed' }, window.location.origin); }
        return;
      }

      if (request.type === 'DK_DECIDE_REOPEN_REQUEST') {
        try {
          const { data, error } = await supabase.rpc('dk_decide_lead_reopen', { p_request_id: request.payload?.requestId, p_decision: request.payload?.decision, p_decision_reason: request.payload?.reason || null, p_assigned_employee_id: request.payload?.assignedEmployeeId || null });
          if (error) throw error;
          dashboardFrame.current?.contentWindow?.postMessage({ type: 'DK_DECIDE_REOPEN_REQUEST_RESULT', requestId: request.requestId, success: true, data }, window.location.origin);
        } catch (error) { dashboardFrame.current?.contentWindow?.postMessage({ type: 'DK_DECIDE_REOPEN_REQUEST_RESULT', requestId: request.requestId, success: false, error: error.message || 'Decision failed' }, window.location.origin); }
        return;
      }

      if (request.type === 'DK_DECIDE_INCENTIVE') {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({type:'DK_DECIDE_INCENTIVE_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if (!session || !profileState.admin) { reply(false,null,'Admin అనుమతి అవసరం.'); return; }
        try {
          const p=request.payload||{};
          if (!p.id || !['approved','rejected'].includes(p.decision)) throw new Error('సరైన Incentive మరియు Decision ఎంచుకోండి.');
          if (p.decision==='rejected' && !String(p.reason||'').trim()) throw new Error('Reject Reason తప్పనిసరి.');
          const {data,error}=await supabase.from('incentive_records')
            .update({calculation_status:p.decision})
            .eq('id',p.id)
            .eq('calculation_status','pending_approval')
            .select('id,calculation_status,payment_status,total_incentive')
            .maybeSingle();
          if(error) throw error;
          if(!data) throw new Error('ఈ Incentive ఇప్పటికే Review అయింది లేదా Pending Approval‌లో లేదు. Refresh చేసి చూడండి.');
          reply(true,data,null);
        } catch(error) { reply(false,null,error.message||'Incentive decision failed'); }
        return;
      }

      if (request.type === 'DK_GET_PERFORMANCE') {
        try {
          const [employeesResult, leadsResult, followupsResult, salesResult, installationsResult, exchangesResult, serviceComplaintsResult, serviceComplaintFollowupsResult, historyResult, contactAttemptsResult, interactionDetailsResult, incentiveRecordsResult, customersResult, serviceCasesResult, wifiRequestsResult, wifiFollowupsResult, reopenRequestsResult, offersResult, offerCategoriesResult, offerProductsResult, offerSharesResult, offerEnquiriesResult, notificationsResult, correctionsResult, adminQueriesResult, incentiveAllocationsResult] = await Promise.all([
            supabase.from('employees').select('*').order('full_name').limit(1000),
            supabase.from('leads').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('lead_followups').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('sales').select('*,items:sale_items(*)').order('created_at',{ascending:false}).limit(10000),
            supabase.from('installation_tasks').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('exchange_records').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('service_complaints').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('service_complaint_followups').select('*').order('created_at',{ascending:false}).limit(20000),
            supabase.from('lead_status_history').select('*').order('created_at',{ascending:false}).limit(20000),
            supabase.from('lead_contact_attempts').select('*').order('attempted_at',{ascending:false}).limit(20000),
            supabase.from('lead_contact_interaction_details').select('*').order('created_at',{ascending:false}).limit(20000),
            supabase.from('incentive_records').select('*,item:sale_items(*,sale:sales(*))').order('calculated_at',{ascending:false}).limit(20000),
            supabase.from('customers').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('installation_service_cases').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('wifi_requests').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('wifi_followups').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('lead_reopen_requests').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('dk_promotional_offers').select('*').order('created_at',{ascending:false}).limit(5000),
            supabase.from('dk_offer_categories').select('*').order('created_at',{ascending:false}).limit(5000),
            supabase.from('dk_offer_products').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('dk_offer_share_history').select('*').order('shared_at',{ascending:false}).limit(10000),
            supabase.from('dk_offer_enquiries').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('dk_notifications').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('correction_requests').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('employee_admin_queries').select('*').order('created_at',{ascending:false}).limit(10000),
            supabase.from('incentive_allocations').select('*').limit(20000)
          ]);
          // A missing/renamed optional table must not block every report.
          // Return each successfully loaded table and expose per-table errors to the Admin UI.
          const reportResults = {employees:employeesResult,leads:leadsResult,followups:followupsResult,sales:salesResult,installations:installationsResult,exchanges:exchangesResult,serviceComplaints:serviceComplaintsResult,serviceComplaintFollowups:serviceComplaintFollowupsResult,leadStatusHistory:historyResult,contactAttempts:contactAttemptsResult,interactionDetails:interactionDetailsResult,incentiveRecords:incentiveRecordsResult,customers:customersResult,serviceCases:serviceCasesResult,wifiRequests:wifiRequestsResult,wifiFollowups:wifiFollowupsResult,reopenRequests:reopenRequestsResult,offers:offersResult,offerCategories:offerCategoriesResult,offerProducts:offerProductsResult,offerShares:offerSharesResult,offerEnquiries:offerEnquiriesResult,notifications:notificationsResult,correctionRequests:correctionsResult,adminQueries:adminQueriesResult,incentiveAllocations:incentiveAllocationsResult};
          const reportErrors = Object.entries(reportResults).filter(([,result])=>result?.error).map(([name,result])=>({table:name,message:result.error.message||String(result.error)}));
          const data = Object.fromEntries(Object.entries(reportResults).map(([name,result])=>[name,result?.error?[]:(result?.data||[])]));
          data.reportErrors = reportErrors;
          dashboardFrame.current?.contentWindow?.postMessage({type:'DK_GET_PERFORMANCE_RESULT',requestId:request.requestId,success:true,data},window.location.origin);
        } catch (error) {
          dashboardFrame.current?.contentWindow?.postMessage({type:'DK_GET_PERFORMANCE_RESULT',requestId:request.requestId,success:false,error:error.message||'Performance data load failed'},window.location.origin);
        }
        return;
      }

      if (request.type === 'DK_RESET_EMPLOYEE_PASSWORD') {
        const reply = (success, error) => dashboardFrame.current?.contentWindow?.postMessage({
          type: 'DK_RESET_EMPLOYEE_PASSWORD_RESULT',
          requestId: request.requestId,
          success,
          error: error || null
        }, window.location.origin);
        if (!session || !profileState.admin) { reply(false, 'Admin అనుమతి అవసరం.'); return; }
        try {
          const { data, error } = await supabase.functions.invoke('admin-reset-employee-password', {
            body: {
              employeeId: request.payload?.employeeId,
              newPassword: request.payload?.newPassword
            }
          });
          if (error) throw error;
          if (data?.success !== true) throw new Error(data?.error || 'Password reset failed');
          reply(true, null);
        } catch (error) {
          reply(false, error.message || 'Password reset failed');
        }
        return;
      }

      if (request.type === 'DK_HR_CREATE_SELFIE_REQUEST') {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({type:'DK_HR_CREATE_SELFIE_REQUEST_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if (!session || !profileState.admin) { reply(false,null,'Admin అనుమతి అవసరం.'); return; }
        try {
          const employeeIds = Array.isArray(request.payload?.employeeIds) ? request.payload.employeeIds.filter(Boolean) : [];
          if (!employeeIds.length) throw new Error('Employee ఎంపిక కాలేదు.');
          const {data,error} = await supabase.rpc('admin_create_selfie_requests',{p_employee_ids:employeeIds,p_request_type:request.payload?.requestType==='hourly'?'hourly':'manual'});
          if (error) throw error;
          reply(true,{created:Number(data||0)},null);
        } catch(error) { reply(false,null,error.message||'Selfie Request పంపలేకపోయాం.'); }
        return;
      }

      if (request.type === 'DK_HR_SELFIE_HISTORY') {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({ type: 'DK_HR_SELFIE_HISTORY_RESULT', requestId: request.requestId, success, data: data || null, error: error || null }, window.location.origin);
        if (!session || !profileState.admin) { reply(false, null, 'Admin అనుమతి అవసరం.'); return; }
        try {
          const { data, error } = await supabase.rpc('admin_get_selfie_request_history');
          if (error) throw error;
          const rows = Array.isArray(data) ? data : (Array.isArray(data?.rows) ? data.rows : []);
          const enriched = await Promise.all(rows.map(async (row) => {
            if (!row.selfie_path) return { ...row, selfie_url: null };
            const { data: signed, error: signError } = await supabase.storage.from('attendance-selfies').createSignedUrl(row.selfie_path, 60 * 10);
            return { ...row, selfie_url: signError ? null : signed?.signedUrl || null };
          }));
          reply(true, enriched, null);
        } catch (error) { reply(false, null, error.message || 'Hourly Selfie History లోడ్ కాలేదు.'); }
        return;
      }

      if (request.type === 'DK_UPDATE_EMPLOYEE_SELFIE_SETTING') {
        const reply = (success, data, error) => dashboardFrame.current?.contentWindow?.postMessage({ type: 'DK_UPDATE_EMPLOYEE_SELFIE_SETTING_RESULT', requestId: request.requestId, success, data: data || null, error: error || null }, window.location.origin);
        if (!session || !profileState.admin) { reply(false, null, 'Admin అనుమతి అవసరం.'); return; }
        try {
          const employeeCode = String(request.payload?.employeeCode || '').trim().toUpperCase();
          if (!employeeCode) throw new Error('Employee ID కనిపించలేదు. Refresh చేసి మళ్లీ ప్రయత్నించండి.');
          const { data, error } = await supabase.rpc('admin_set_employee_hourly_selfie_tracking', {
            p_employee_code: employeeCode,
            p_enabled: request.payload?.enabled === true
          });
          if (error) throw error;
          if (data !== true) throw new Error('Setting Update కాలేదు. Employee ID మరియు SQL Migration తనిఖీ చేయండి.');
          reply(true, { employeeCode, enabled: request.payload?.enabled === true }, null);
        } catch (error) { reply(false, null, error.message || 'Hourly Selfie Setting Update కాలేదు.'); }
        return;
      }

      if (request.type === 'DK_HR_GPS_ROUTE_HISTORY') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_HR_GPS_ROUTE_HISTORY_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,null,'Admin permission required');return;}
        try {
          const p=request.payload||{};
          const {data,error}=await supabase.rpc('admin_get_employee_gps_route_history',{
            p_employee_id:p.employeeId||null,
            p_from_date:p.fromDate||null,
            p_to_date:p.toDate||null
          });
          if(error)throw error;
          reply(true,Array.isArray(data)?data:(Array.isArray(data?.points)?data.points:[]),null);
        } catch(error){reply(false,null,error.message||'GPS Route History లోడ్ కాలేదు.');}
        return;
      }

      if (request.type === 'DK_HR_GPS_TRACKING_STATUS') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_HR_GPS_TRACKING_STATUS_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,null,'Admin అనుమతి అవసరం.');return;}
        try {
          const {data,error}=await supabase.rpc('admin_get_gps_tracking_status');
          if(error)throw error;
          reply(true,data||{current:[],history:[]},null);
        } catch(error){reply(false,null,error.message||'GPS Tracking Status లోడ్ కాలేదు.');}
        return;
      }

      if (['DK_HR_LIST_STORES','DK_HR_SAVE_STORE','DK_HR_DEACTIVATE_STORE'].includes(request.type)) {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:request.type==='DK_HR_LIST_STORES'?'DK_HR_LIST_STORES_RESULT':'DK_HR_STORE_MUTATION_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,null,'Admin అనుమతి అవసరం.');return;}
        try {
          if(request.type==='DK_HR_LIST_STORES'){const {data,error}=await supabase.from('dk_store_locations').select('*').order('is_default',{ascending:false}).order('store_name');if(error)throw error;reply(true,data||[],null);return;}
          if(request.type==='DK_HR_DEACTIVATE_STORE'){const {error}=await supabase.from('dk_store_locations').update({is_active:false,updated_at:new Date().toISOString()}).eq('id',request.payload?.id);if(error)throw error;reply(true,{id:request.payload?.id},null);return;}
          const p=request.payload||{};if(!p.storeName||!p.googleMapsUrl)throw new Error('Store Name మరియు Google Maps Link తప్పనిసరి.');
          if(!Number.isFinite(Number(p.latitude))||Math.abs(Number(p.latitude))>90||!Number.isFinite(Number(p.longitude))||Math.abs(Number(p.longitude))>180)throw new Error('Latitude / Longitude సరైనవి కావు.');
          if(!Number.isInteger(Number(p.radiusMeters))||Number(p.radiusMeters)<20||Number(p.radiusMeters)>1000)throw new Error('GPS Radius 20–1000 మీటర్ల మధ్య ఉండాలి.');
          if(p.isDefault){const {error:clearError}=await supabase.from('dk_store_locations').update({is_default:false,updated_at:new Date().toISOString()}).neq('id',p.id||'00000000-0000-0000-0000-000000000000');if(clearError)throw clearError;}
          const row={store_name:String(p.storeName).trim(),google_maps_url:String(p.googleMapsUrl).trim(),latitude:Number(p.latitude),longitude:Number(p.longitude),radius_meters:Number(p.radiusMeters),is_default:p.isDefault===true,is_active:p.isActive===true,updated_at:new Date().toISOString()};
          const q=p.id?supabase.from('dk_store_locations').update(row).eq('id',p.id):supabase.from('dk_store_locations').insert(row);const {data,error}=await q.select().single();if(error)throw error;reply(true,data,null);
        } catch(error){reply(false,null,error.message||'Store Location operation failed.');}return;
      }

      if (request.type === 'DK_ADMIN_IMPORT_EXISTING_CUSTOMERS') {
        const reply=(success,data,error)=>dashboardFrame.current?.contentWindow?.postMessage({type:'DK_ADMIN_IMPORT_EXISTING_CUSTOMERS_RESULT',requestId:request.requestId,success,data:data||null,error:error||null},window.location.origin);
        if(!session||!profileState.admin){reply(false,null,'Admin అనుమతి అవసరం.');return;}
        try {
          const rows=Array.isArray(request.payload?.rows)?request.payload.rows:[];
          if(!rows.length)throw new Error('Import చేయడానికి Customer rows లేవు.');
          if(rows.length>3000)throw new Error('ఒకసారి గరిష్ఠంగా 3,000 rows మాత్రమే Import చేయవచ్చు.');
          const cleanRows=rows.map(row=>({name:String(row?.name||'').trim(),phone:String(row?.phone||'').replace(/\D/g,'').slice(-10),product:String(row?.product||'').trim(),notes:String(row?.notes||'').trim()}));
          if(cleanRows.some(row=>row.phone.length!==10))throw new Error('Invalid mobile number ఉన్న rows ఉన్నాయి. Preview మళ్లీ చేయండి.');
          const {data,error}=await supabase.rpc('admin_import_existing_customers',{p_rows:cleanRows});
          if(error)throw error;
          if(!data||data.success!==true)throw new Error(data?.message||'Import RPC did not confirm success.');
          reply(true,data,null);
        } catch(error){reply(false,null,error.message||'Existing Customers Import failed.');}
        return;
      }


      if (request.type !== 'DK_CREATE_EMPLOYEE') return;

      if (request.type === 'DK_OPEN_EMPLOYEE_PERMISSIONS') {
        if (!session || !profileState.admin) return;
        setPermissionTargetEmployeeId(request.payload?.employeeId || '');
        setAdminPermissionOpen(true);
        return;
      }

      if (request.type === 'DK_LIST_EMPLOYEES') {
        if (!session || !profileState.admin) {
          dashboardFrame.current?.contentWindow?.postMessage({
            type: 'DK_LIST_EMPLOYEES_RESULT',
            requestId: request.requestId,
            success: false,
            error: 'Admin అనుమతి అవసరం. మళ్లీ Admin Login చేయండి.'
          }, window.location.origin);
          return;
        }
        try {
          const { data, error } = await supabase
            .from('employees')
            .select('id,employee_code,full_name,role,status')
            .order('full_name', { ascending: true });
          if (error) throw error;
          dashboardFrame.current?.contentWindow?.postMessage({
            type: 'DK_LIST_EMPLOYEES_RESULT',
            requestId: request.requestId,
            success: true,
            data: data || []
          }, window.location.origin);
        } catch (error) {
          dashboardFrame.current?.contentWindow?.postMessage({
            type: 'DK_LIST_EMPLOYEES_RESULT',
            requestId: request.requestId,
            success: false,
            error: error.message || 'Employee list load failed'
          }, window.location.origin);
        }
        return;
      }

      if (!session || !profileState.admin) {
        dashboardFrame.current?.contentWindow?.postMessage({ type: "DK_CREATE_EMPLOYEE_RESULT", requestId: request.requestId, success: false, error: "Admin అనుమతి అవసరం. మళ్లీ Admin Login చేయండి." }, window.location.origin);
        return;
      }

      try {
        const { data, error } = await supabase.functions.invoke("create-employee", { body: request.payload });
        if (error || data?.success !== true) {
          dashboardFrame.current?.contentWindow?.postMessage({ type: "DK_CREATE_EMPLOYEE_RESULT", requestId: request.requestId, success: false, data: data || null, error: error?.message || data?.error || "Employee creation failed" }, window.location.origin);
          return;
        }
        // Save the Admin-selected hourly selfie policy after the trusted Edge Function creates the account.
        // The SQL migration adds this Admin-only RPC and column.
        const { data: policySaved, error: policyError } = await supabase.rpc("admin_set_employee_hourly_selfie_tracking", {
          p_employee_code: String(request.payload?.employeeId || "").trim().toUpperCase(),
          p_enabled: request.payload?.hourlySelfieTracking === true
        });
        if (policyError || policySaved !== true) {
          dashboardFrame.current?.contentWindow?.postMessage({ type: "DK_CREATE_EMPLOYEE_RESULT", requestId: request.requestId, success: false, data: data || null, error: "Employee account create అయింది, కానీ Hourly Selfie Setting Save కాలేదు. SQL Migration అమలు చేసి Adminతో మళ్లీ verify చేయండి. వివరాలు: " + (policyError?.message || "Employee setting update failed") }, window.location.origin);
          return;
        }
        dashboardFrame.current?.contentWindow?.postMessage({ type: "DK_CREATE_EMPLOYEE_RESULT", requestId: request.requestId, success: true, data: { ...(data || {}), hourlySelfieTracking: request.payload?.hourlySelfieTracking === true }, error: null }, window.location.origin);
      } catch (error) {
        dashboardFrame.current?.contentWindow?.postMessage({ type: "DK_CREATE_EMPLOYEE_RESULT", requestId: request.requestId, success: false, error: error instanceof Error ? error.message : "Request failed" }, window.location.origin);
      }
    }

    window.addEventListener("message", handleDashboardMessage);
    return () => window.removeEventListener("message", handleDashboardMessage);
  }, [session, profileState.admin]);

  // 30-minute idle timeout. Persist last activity in sessionStorage so reloads
  // do not restart the countdown. Activity inside the dashboard iframe is observed too.
  useEffect(() => {
    if (!session?.user?.id) return;
    const activityKey = `dk_last_activity:${session.user.id}`;
    let timer = null;
    let signingOut = false;
    const logoutForIdle = async () => {
      if (signingOut) return;
      signingOut = true;
      await supabase.auth.signOut();
      setPassword("");
      sessionStorage.removeItem(activityKey);
      alert("30 నిమిషాలుగా ఎలాంటి Activity లేదు. భద్రత కోసం మీరు Logout అయ్యారు.");
    };
    const scheduleFromLastActivity = () => {
      if (signingOut) return;
      const last = Number(sessionStorage.getItem(activityKey) || 0);
      const elapsed = last ? Date.now() - last : 0;
      if (elapsed >= 30 * 60 * 1000) {
        void logoutForIdle();
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(logoutForIdle, 30 * 60 * 1000 - elapsed);
    };
    const recordActivity = () => {
      if (signingOut) return;
      sessionStorage.setItem(activityKey, String(Date.now()));
      scheduleFromLastActivity();
    };
    if (!sessionStorage.getItem(activityKey)) {
      sessionStorage.setItem(activityKey, String(Date.now()));
    }
    const events = ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "click"];
    events.forEach((event) => window.addEventListener(event, recordActivity, { passive: true }));
    const frameDocument = dashboardFrame.current?.contentDocument;
    if (frameDocument) events.forEach((event) => frameDocument.addEventListener(event, recordActivity, { passive: true }));
    scheduleFromLastActivity();
    const visibilityHandler = () => { if (!document.hidden) scheduleFromLastActivity(); };
    document.addEventListener("visibilitychange", visibilityHandler);
    return () => {
      clearTimeout(timer);
      events.forEach((event) => {
        window.removeEventListener(event, recordActivity);
        frameDocument?.removeEventListener(event, recordActivity);
      });
      document.removeEventListener("visibilitychange", visibilityHandler);
    };
  }, [session, profileState.admin]);

  // Re-check the server-side verified device session periodically so an Admin
  // revocation is enforced without waiting for a page refresh.
  useEffect(() => {
    if (!session || profileState.loading || passkeyGate || profileState.admin) return;
    let stopped = false;
    const check = async () => {
      const { data, error } = await supabase.functions.invoke('employee-device-passkey', { body: { action: 'status' } });
      if (stopped) return;
      if (error || data?.session_verified !== true) {
        await supabase.auth.signOut();
        setPassword("");
        alert("ఈ Device Approval లేదా Verification Session Active‌లో లేదు. మళ్లీ Login చేసి Admin‌ను సంప్రదించండి.");
      } else {
        const { data: approval, error: approvalError } = await supabase.rpc(
          'employee_confirm_device_session',
          { p_device_session_id: data.device_session_id }
        );
        if (approvalError || approval?.status !== 'approved') {
          await supabase.auth.signOut();
          setPassword("");
          alert("Admin ఈ Device Approval‌ను నిలిపివేశారు. భద్రత కోసం Logout చేశారు.");
        }
      }
    };
    const interval = setInterval(check, 60 * 1000);
    return () => { stopped = true; clearInterval(interval); };
  }, [session, profileState.loading, profileState.admin, passkeyGate]);

  async function handleLogin(e) {
    e.preventDefault();
    setMessage("");
    if (!employeeId.trim() || !password) {
      setMessage("Employee ID మరియు Password నమోదు చేయండి.");
      return;
    }
    setLoading(true);
    const email = `${employeeId.trim().toLowerCase()}@digikart.local`;
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setMessage("Login విఫలమైంది: Employee ID లేదా Password సరిచూడండి.");
    setLoading(false);
  }

  async function handlePasskeyVerify() {
    if (!passkeyGate?.employee || passkeyBusy) return;
    setPasskeyBusy(true); setPasskeyMessage('మీ ఫోన్ Fingerprint / Screen Lock verification‌ను పూర్తి చేయండి.');
    try {
      if (!window.isSecureContext || !navigator.credentials?.get) throw new Error('ఈ Browserలో Secure WebAuthn support లేదు. HTTPS Chrome ఉపయోగించండి.');
      const { data: optionsData, error: optionsError } = await supabase.functions.invoke('employee-device-passkey', { body: { action: 'authentication-options' } });
      if (optionsError) throw optionsError;
      if (!optionsData?.options) throw new Error(optionsData?.message || 'Fingerprint credential కనుగొనబడలేదు. Admin‌ను సంప్రదించండి.');
      const credential = await navigator.credentials.get({ publicKey: dkPrepareWebAuthnOptions(optionsData.options, 'get') });
      const response = dkSerializeWebAuthnCredential(credential, 'get');
      const { data: verifyData, error: verifyError } = await supabase.functions.invoke('employee-device-passkey', { body: { action: 'authentication-verify', response } });
      if (verifyError) throw verifyError;
      if (verifyData?.verified !== true || !verifyData?.device_session_id) throw new Error(verifyData?.message || 'Fingerprint verification విఫలమైంది.');
      const { data: approvalData, error: approvalError } = await supabase.rpc('employee_confirm_device_session', { p_device_session_id: verifyData.device_session_id });
      if (approvalError) throw approvalError;
      if (approvalData?.status !== 'approved') throw new Error('ఈ మొబైల్ Admin Approval ప్రస్తుతం Active‌లో లేదు. Admin‌ను సంప్రదించండి.');
      await completeEmployeeProfile(passkeyGate.employee);
    } catch (error) {
      setPasskeyMessage(error?.name === 'NotAllowedError' ? 'Fingerprint verification Cancel అయింది లేదా పూర్తి కాలేదు. మళ్లీ ప్రయత్నించండి.' : (error.message || 'Fingerprint verification విఫలమైంది.'));
    } finally { setPasskeyBusy(false); }
  }

  async function handleRequestNewDeviceApproval() {
    if (!passkeyGate?.employee || passkeyBusy) return;
    setPasskeyBusy(true); setPasskeyMessage('ఈ Browser Device‌ను Admin Approval కోసం నమోదు చేస్తున్నాం.');
    try {
      if (navigator.storage?.persist) await navigator.storage.persist().catch(() => false);
      const deviceKey = await dkGetOrCreateDeviceKey();
      if (!deviceKey) throw new Error('ఈ Browserలో Device Identity నిల్వ చేయలేకపోయాం.');
      const deviceLabel = `Google Chrome · ${navigator.platform || 'Device'} · ${navigator.userAgent.slice(0,80)}`;
      const { data, error } = await supabase.rpc('employee_check_device_approval', { p_device_key: deviceKey, p_device_label: deviceLabel });
      if (error) throw error;
      if (data?.status === 'approved' && data?.device_session_id) {
        setPasskeyGate({ mode:'register', employee:passkeyGate.employee, deviceSessionId:data.device_session_id });
        setPasskeyMessage('ఈ Device ఇప్పటికే Admin Approved. ఇప్పుడు Fingerprint నమోదు చేయండి.');
        return;
      }
      if (data?.status === 'pending') {
        setMessage('కొత్త Browser / Mobile Approval Request Admin‌కు పంపబడింది. Admin Approval వచ్చిన తర్వాత మళ్లీ Login చేయండి.');
        setPasskeyGate(null);
        await supabase.auth.signOut();
        return;
      }
      if (data?.status === 'rejected') throw new Error('ఈ Device Request Admin తిరస్కరించారు. Admin‌ను సంప్రదించండి.');
      throw new Error('Device Approval Request స్థితి తెలియలేదు.');
    } catch (error) {
      setPasskeyMessage(error.message || 'కొత్త Device Approval Request పంపలేకపోయాం.');
    } finally { setPasskeyBusy(false); }
  }

  async function handlePasskeyRegister() {
    if (!passkeyGate?.employee || !passkeyGate?.deviceSessionId || passkeyBusy) return;
    setPasskeyBusy(true); setPasskeyMessage('ఈ Admin Approved మొబైల్‌లో Fingerprint Passkey నమోదు చేయండి.');
    try {
      if (!window.isSecureContext || !navigator.credentials?.create) throw new Error('ఈ Browserలో Secure WebAuthn support లేదు. HTTPS Chrome ఉపయోగించండి.');
      if (window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable) {
        const available = await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
        if (!available) throw new Error('ఈ మొబైల్‌లో Fingerprint / Screen Lock Platform Authenticator అందుబాటులో లేదు.');
      }
      const { data: optionsData, error: optionsError } = await supabase.functions.invoke('employee-device-passkey', { body: { action: 'registration-options', device_session_id: passkeyGate.deviceSessionId } });
      if (optionsError) throw optionsError;
      if (!optionsData?.options) throw new Error(optionsData?.message || 'Passkey Registration Options అందలేదు.');
      const credential = await navigator.credentials.create({ publicKey: dkPrepareWebAuthnOptions(optionsData.options, 'create') });
      const response = dkSerializeWebAuthnCredential(credential, 'create');
      const { data: verifyData, error: verifyError } = await supabase.functions.invoke('employee-device-passkey', { body: { action: 'registration-verify', device_session_id: passkeyGate.deviceSessionId, response } });
      if (verifyError) throw verifyError;
      if (verifyData?.verified !== true) throw new Error(verifyData?.message || 'Fingerprint Registration విఫలమైంది.');
      const { data: approvalData, error: approvalError } = await supabase.rpc('employee_confirm_device_session', { p_device_session_id: passkeyGate.deviceSessionId });
      if (approvalError) throw approvalError;
      if (approvalData?.status !== 'approved') throw new Error('ఈ Device Approval Active‌లో లేదు. Admin‌ను సంప్రదించండి.');
      await completeEmployeeProfile(passkeyGate.employee);
    } catch (error) {
      setPasskeyMessage(error?.name === 'NotAllowedError' ? 'Fingerprint Registration Cancel అయింది. మళ్లీ ప్రయత్నించండి.' : (error.message || 'Fingerprint Registration విఫలమైంది.'));
    } finally { setPasskeyBusy(false); }
  }

  // Service Desk drafts are intentionally retained across manual and automatic logout.
  // Employees clear them explicitly with the Clear buttons on the relevant forms.
  async function handleLogout() {
    if (session?.user?.id) sessionStorage.removeItem(`dk_last_activity:${session.user.id}`);
    await supabase.auth.signOut();
    setPassword("");
  }

  if (session) {
    if (passkeyGate) return <div style={{ minHeight:'100vh',display:'grid',placeItems:'center',background:'linear-gradient(135deg,#071b49,#174b91,#e87518)',padding:20,fontFamily:'Noto Sans Telugu, Nirmala UI, Gautami, sans-serif' }}><section style={{width:'100%',maxWidth:430,background:'#fff',padding:26,borderRadius:18,boxShadow:'0 15px 45px #0004',boxSizing:'border-box',textAlign:'center'}}><div style={{fontSize:48,marginBottom:8}}>🫆</div><h2 style={{color:'#102653',margin:'4px 0 8px'}}>Digi Kart Fingerprint Verification</h2><p style={{color:'#52627a',fontSize:14,lineHeight:1.6}}>{passkeyGate.mode==='verify'?'ఈ Employee IDకు ఇప్పటికే Admin Approved Fingerprint Passkey ఉంది. అదే మొబైల్‌లో Verify చేయండి.':'మీ మొబైల్‌కు Admin Approval ఉంది. ఇకపై పునరావృత Admin Approval నివారించడానికి Fingerprint Passkey నమోదు చేయండి.'}</p><p style={{fontWeight:800,color:'#17366f',margin:'12px 0'}}>{passkeyGate.employee?.full_name || ''}</p>{passkeyMessage&&<p role="status" aria-live="polite" style={{background:'#fff7e8',color:'#8a4b08',padding:11,borderRadius:9,fontSize:13}}>{passkeyMessage}</p>}{passkeyGate.mode==='verify'?<><button disabled={passkeyBusy} onClick={handlePasskeyVerify} style={{width:'100%',padding:14,border:0,borderRadius:10,background:'#e87518',color:'#fff',fontSize:16,fontWeight:800}}>{passkeyBusy?'Verifying...':'☝️ Fingerprint తో Verify చేయండి'}</button><button type="button" disabled={passkeyBusy} onClick={()=>setPasskeyApprovalConfirm(true)} style={{display:'inline-block',width:'auto',padding:'4px 2px',marginTop:10,border:0,background:'transparent',color:'#2563eb',fontSize:12,fontWeight:600,textDecoration:'underline',cursor:passkeyBusy?'not-allowed':'pointer'}}>కొత్త మొబైల్? Admin Approval Request</button>{passkeyApprovalConfirm&&<div role="dialog" aria-modal="true" aria-labelledby="dk-device-approval-title" style={{position:'fixed',inset:0,zIndex:100000,display:'grid',placeItems:'center',padding:18,background:'#0b1738a8'}}><section style={{width:'100%',maxWidth:340,boxSizing:'border-box',background:'#fff',borderRadius:14,padding:20,textAlign:'left',boxShadow:'0 18px 50px #0005'}}><h3 id="dk-device-approval-title" style={{margin:'0 0 9px',color:'#102653',fontSize:17}}>Admin Approval Request</h3><p style={{fontSize:13,lineHeight:1.6,color:'#52627a',margin:'0 0 18px'}}>ఈ మొబైల్‌ను కొత్త Deviceగా Admin Approval కోసం పంపాలా? Admin అనుమతి ఇచ్చే వరకు ఈ Deviceలో App ఉపయోగించలేరు.</p><div style={{display:'flex',justifyContent:'flex-end',gap:8}}><button type="button" disabled={passkeyBusy} onClick={()=>setPasskeyApprovalConfirm(false)} style={{padding:'8px 13px',border:'1px solid #cbd5e1',borderRadius:8,background:'#fff',color:'#344054'}}>Cancel</button><button type="button" disabled={passkeyBusy} onClick={()=>{setPasskeyApprovalConfirm(false);handleRequestNewDeviceApproval();}} style={{padding:'8px 13px',border:0,borderRadius:8,background:'#174b91',color:'#fff',fontWeight:700}}>Yes, Send Request</button></div></section></div>}</>:<button disabled={passkeyBusy} onClick={handlePasskeyRegister} style={{width:'100%',padding:14,border:0,borderRadius:10,background:'#176b43',color:'#fff',fontSize:16,fontWeight:800}}>{passkeyBusy?'Registering...':'☝️ Fingerprint నమోదు చేయండి'}</button>}<p style={{fontSize:11,color:'#7b8794',lineHeight:1.5,marginTop:13}}>ఫోన్ Fingerprint లేదా Screen Lock ద్వారా Local Verification చేస్తుంది. మీ Fingerprint Data Digi Kart Server‌కు పంపబడదు.</p><button disabled={passkeyBusy} onClick={handleLogout} style={{marginTop:10,padding:'9px 16px',border:'1px solid #ccd4df',borderRadius:8,background:'#fff',color:'#344054'}}>Logout</button></section></div>;
    if (profileState.loading) return <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", fontFamily: "Noto Sans Telugu, Nirmala UI, Gautami, sans-serif" }}>మీ Account వివరాలు పరిశీలిస్తున్నాం...</div>;
    if (profileState.error) return <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f3f6fb", fontFamily: "Noto Sans Telugu, Nirmala UI, Gautami, sans-serif", padding: 20 }}><div style={{ background: "white", padding: 24, borderRadius: 14, maxWidth: 480 }}><h3>Login వివరాలు</h3><p>{profileState.error}</p><button onClick={handleLogout}>Logout</button></div></div>;
    if (profileState.admin) {
      return <>
        <div style={{ position: "fixed", top: 10, right: 10, zIndex: 99999, display: "flex", alignItems: "center", gap: 12, background: "white", padding: "8px 12px", borderRadius: 10, boxShadow: "0 2px 10px #0002" }}><span style={{ color: "#14213d", fontWeight: "bold" }}>Admin Logged In</span><button onClick={()=>setAdminQueryOpen(true)} style={{background:'#174b91',color:'#fff',border:0,borderRadius:7,padding:'8px 10px'}}>Employee Requests</button><button onClick={()=>setAdminDeviceApprovalsOpen(true)} style={{background:"#0f766e",color:"#fff",border:0,borderRadius:7,padding:"8px 10px"}}>Device Approvals</button><button onClick={()=>setAdminCorrectionOpen(true)} style={{background:'#6d3cc3',color:'#fff',border:0,borderRadius:7,padding:'8px 10px'}}>Correction Center</button><button onClick={handleLogout}>Logout</button></div>
        <iframe ref={dashboardFrame} src="/digi-kart-dashboard.html" title="Digi Kart Admin Dashboard" style={{ position: "fixed", inset: 0, width: "100%", height: "100%", border: "none" }} />
        {adminQueryOpen && <AdminQueryInbox onClose={()=>setAdminQueryOpen(false)} />}
        {adminCorrectionOpen && <AdminCorrectionInbox onClose={()=>setAdminCorrectionOpen(false)} />}
        {adminDeviceApprovalsOpen && <AdminDeviceApprovals onClose={()=>setAdminDeviceApprovalsOpen(false)} />}
        {adminCustomerMasterOpen && <AdminCustomerMaster customerId={adminCustomerMasterTargetId} onClose={()=>{setAdminCustomerMasterOpen(false);setAdminCustomerMasterTargetId(null);}} />}
        {adminPermissionOpen && <AdminPermissionManager initialEmployeeId={permissionTargetEmployeeId} onClose={()=>{setAdminPermissionOpen(false);setPermissionTargetEmployeeId('');}} />}
      </>;
    }
    return <EmployeeWorkspace profile={profileState.profile} permissions={profileState.permissions} onLogout={handleLogout} />;
  }

  return (
    <>
      {font_tags}
    <div style={{ minHeight: "100vh", display: "flex", justifyContent: "center", alignItems: "center", background: "linear-gradient(135deg, #071b49, #174b91, #e87518)", padding: 20, fontFamily: "Noto Sans Telugu, Nirmala UI, Gautami, sans-serif" }}>
      <form onSubmit={handleLogin} style={{ width: "100%", maxWidth: 410, background: "white", padding: 32, borderRadius: 20, boxShadow: "0 15px 45px #0004", boxSizing: "border-box" }}>
        <div style={{ textAlign: "center", marginBottom: 25 }}><div style={{ width: 65, height: 65, borderRadius: 18, background: "#0b285d", color: "white", display: "inline-flex", justifyContent: "center", alignItems: "center", fontSize: 25, fontWeight: "bold" }}>DK</div><h2 style={{ color: "#102653", marginBottom: 5 }}>Digi Kart Digitals</h2><p style={{ color: "#777", marginTop: 5 }}>Lead & Sales Management System</p></div>
        <h3 style={{ color: "#14213d" }}>Employee Login</h3>
        <label style={{ display: "block", marginBottom: 7 }}>Employee ID</label>
        <input value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} placeholder="ఉదా: DKADMIN1" autoComplete="username" style={{ width: "100%", padding: 13, border: "1px solid #ccc", borderRadius: 9, marginBottom: 18, boxSizing: "border-box" }} />
        <label style={{ display: "block", marginBottom: 7 }}>Password</label>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="మీ Password నమోదు చేయండి" autoComplete="current-password" style={{ width: "100%", padding: 13, border: "1px solid #ccc", borderRadius: 9, marginBottom: 18, boxSizing: "border-box" }} />
        {message && <p style={{ color: "#c62828", background: "#fff0f0", padding: 10, borderRadius: 8, fontSize: 14 }}>{message}</p>}
        <button type="submit" disabled={loading} style={{ width: "100%", padding: 14, border: "none", borderRadius: 9, background: "#e87518", color: "white", fontSize: 16, fontWeight: "bold", cursor: "pointer" }}>{loading ? "Logging in..." : "LOGIN"}</button>
        <p style={{ textAlign: "center", color: "#888", fontSize: 12, marginTop: 22 }}>Authorized Employees Only</p>
      </form>
    </div>
    </>
  );
}
