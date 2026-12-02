import { useEffect, useState, useRef } from "react";
import { supabase } from "./supabase";
import "./App.css";

const ADMIN_AUTH_ID = "bcc12aef-2827-471c-a0fe-4bab52377ec1";
const ADMIN_EMAIL = "dkadmin1@digikart.local";

const font_tags = (
  <>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
    <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Telugu:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <style>{`html, body, button, input, select, textarea { font-family: 'Noto Sans Telugu', 'Nirmala UI', 'Gautami', sans-serif !important; }`}</style>
  </>
);

// These permission codes already exist in the Supabase roles/permissions setup.
const EMPLOYEE_MODULES = [
  { key: "leads", title: "Leads & Enquiries", description: "మీకు కేటాయించిన Leads మరియు Enquiries", anyOf: ["leads.view_assigned", "leads.manage"] },
  { key: "customers", title: "Customers", description: "Customer వివరాలను చూడటం / నిర్వహించడం", anyOf: ["customers.view", "customers.manage"] },
  { key: "followups", title: "Follow-ups", description: "కస్టమర్ కాల్స్ మరియు Follow-up వివరాలు", anyOf: ["leads.view_assigned", "leads.manage"] },
  { key: "sales", title: "Sales Entry", description: "అనుమతించిన Sales వివరాల నమోదు", anyOf: ["sales.create_closing", "sales.manage", "sales.view_permitted"] },
  { key: "service", title: "Service Records", description: "Service పనులు మరియు కస్టమర్ వివరాలు", anyOf: ["service.manage"] },
  { key: "installation", title: "Installations", description: "Pending Installation పనులు", anyOf: ["installation.manage"] },
  { key: "incentives", title: "My Incentives", description: "మీకు అనుమతించిన Incentive వివరాలు", anyOf: ["incentives.view_permitted"] },
  { key: "reports", title: "Reports", description: "మీ Role‌కు అనుమతించిన Reports", anyOf: ["reports.view_permitted"] },
  { key: "chat", title: "Team Chat", description: "టీమ్‌తో అంతర్గత సంభాషణ", anyOf: ["chat.use"] },
  { key: "employees", title: "Employee Management", description: "సిబ్బంది వివరాల నిర్వహణ", anyOf: ["employees.manage"] }
];

function EmployeeHome({ profile, permissions, rolePending, permissionWarning, onLogout }) {
  const name = profile?.full_name || profile?.employee_code || "Employee";
  const role = profile?.role || "Employee";
  const visibleModules = EMPLOYEE_MODULES.filter((item) => item.anyOf.some((permission) => permissions?.[permission] === true));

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
          <h1 style={{ margin: "8px 0", fontSize: 25 }}>శుభోదయం, {name} 👋</h1>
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

function EmployeeWorkspace({ profile, permissions, onLogout }) {
  const [active, setActive] = useState('home');
  const [leads, setLeads] = useState([]);
  const [customersById, setCustomersById] = useState({});
  const [followups, setFollowups] = useState([]);
  const [contactAttempts, setContactAttempts] = useState([]);
  const [attemptDrafts, setAttemptDrafts] = useState({});
  const [installations, setInstallations] = useState([]);
  const [exchanges, setExchanges] = useState([]);
  const [exchangeFollowupDrafts, setExchangeFollowupDrafts] = useState({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [employeePhoto, setEmployeePhoto] = useState('');
  const photoInputRef = useRef(null);
  const [photoMessage, setPhotoMessage] = useState('');
  useEffect(() => {
    try {
      const savedPhoto = localStorage.getItem(`dk_employee_photo_${profile?.employee_code || profile?.id}`);
      if (savedPhoto) setEmployeePhoto(savedPhoto);
    } catch (_) {}
  }, [profile?.employee_code, profile?.id]);
  function handleEmployeePhoto(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { setPhotoMessage('దయచేసి Image ఫైల్ ఎంచుకోండి.'); return; }
    if (file.size > 2 * 1024 * 1024) { setPhotoMessage('Photo 2 MB లోపు ఉండాలి.'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || '');
      setEmployeePhoto(value);
      try { localStorage.setItem(`dk_employee_photo_${profile?.employee_code || profile?.id}`, value); setPhotoMessage('Photo ఈ Browserలో సేవ్ అయింది.'); }
      catch (_) { setPhotoMessage('Photo Preview మాత్రమే చూపబడుతుంది; Browser Storage సరిపోలేదు.'); }
    };
    reader.readAsDataURL(file);
  }
  const [leadForm, setLeadForm] = useState({name:'', mobile:'', address:'', category:'TV', brand:'', details:'', source:'field_visit', expected:'', budget:'', priority:'medium', remarks:''});
  const [followForm, setFollowForm] = useState({lead_id:'', scheduled_at:'', response:'', notes:''});
  const emptySaleItem = () => ({category:'TV', product:'', brand:'', model:'', quantity:1, unit_price:'', down_payment:'0', installation:false, serial:'', order_ref:'', contact:'', installation_address:'', remarks:'', exchange:false, old_product_name:'', old_brand_model:'', old_condition:'', old_description:'', old_received:false, exchange_due_at:''});
  const [saleLeadId, setSaleLeadId] = useState('');
  const [saleItems, setSaleItems] = useState([emptySaleItem()]);
  const updateSaleItem = (index, patch) => setSaleItems(items => items.map((item, i) => i === index ? {...item, ...patch} : item));
  const addSaleItem = () => setSaleItems(items => [...items, emptySaleItem()]);
  const removeSaleItem = (index) => setSaleItems(items => items.length > 1 ? items.filter((_, i) => i !== index) : items);
  const employeeId = profile?.id;
  const canLeads = permissions?.['leads.view_assigned'] || permissions?.['leads.manage'];
  const canSales = permissions?.['sales.create_closing'] === true || permissions?.['sales.manage'] === true || permissions?.['employees.manage'] === true;
  const canInstall = permissions?.['installation.manage'] === true || permissions?.['employees.manage'] === true;
  const canExchange = canSales || permissions?.['reports.view_permitted'] === true;

  useEffect(() => {
    const allowedTabs = ['home', canLeads ? 'leads' : null, canLeads ? 'followups' : null, canSales ? 'sales' : null, canInstall ? 'installations' : null, canExchange ? 'exchanges' : null, 'records'].filter(Boolean);
    if (!allowedTabs.includes(active)) setActive(allowedTabs[0]);
  }, [canLeads, canSales, canInstall, active]);

  async function loadData() {
    if (!employeeId) return;
    setBusy(true); setNotice('');
    const [l, f, contactResult, i, exchangeResult] = await Promise.all([
      (canLeads || canSales) ? supabase.from('leads').select('id,lead_code,customer_id,product_category,product_brand_model,requirement_details,employee_remarks,status,priority,created_at,original_lead_owner_id,expected_purchase_date,approximate_budget,lead_source').order('created_at',{ascending:false}).limit(150) : Promise.resolve({data:[],error:null}),
      canLeads ? supabase.from('lead_followups').select('id,lead_id,scheduled_at,status,customer_response,followup_notes,task_assignee_id,created_at,completed_at').order('scheduled_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null}),
      canLeads ? supabase.from('lead_contact_attempts').select('id,lead_id,contact_method,contact_result,notes,attempted_at,performed_by').order('attempted_at',{ascending:false}).limit(500) : Promise.resolve({data:[],error:null}),
      canInstall ? supabase.from('installation_tasks').select('id,task_code,status,created_at,current_assignee_id,sale_item_id,item:sale_items(product_name,brand,model,detail:sale_installation_details(installation_address,customer_contact_number))').order('created_at',{ascending:false}).limit(100) : Promise.resolve({data:[],error:null}),
      canExchange ? supabase.from('exchange_records').select('id,exchange_code,sale_id,sale_item_id,customer_id,old_product_name,old_brand_model,old_product_condition,old_product_description,status,followup_due_at,current_assignee_id,received_at,received_by,created_at,customer:customers(full_name,mobile_number),item:sale_items(product_name,brand,model),sale:sales(sale_code)').order('created_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null})
    ]);
    let customerMap = {};
    const customerIds = [...new Set((l.data || []).map(x => x.customer_id).filter(Boolean))];
    if (customerIds.length) {
      const c = await supabase.from('customers').select('id,full_name,mobile_number,address').in('id', customerIds);
      if (c.error) setNotice('Customer వివరాలు చదవడంలో సమస్య: ' + c.error.message);
      else customerMap = Object.fromEntries((c.data || []).map(x => [x.id, x]));
    }
    const errors = [l.error,f.error,i.error,exchangeResult.error].filter(Boolean);
    if (errors.length) setNotice('డేటాబేస్ చదవడంలో సమస్య: '+errors.map(x=>x.message).join(' | '));
    if (canLeads && contactResult.error) setNotice('Contact Attempts పట్టిక చదవలేకపోయాం. Demoలో V4 SQL అమలైందో చూడాలి: ' + contactResult.error.message);
    setLeads(l.data || []); setCustomersById(customerMap); setFollowups(f.data || []); setContactAttempts(contactResult.data || []); setInstallations(i.data || []); setExchanges(exchangeResult.data || []); setBusy(false);
  }
  useEffect(() => { loadData(); }, [employeeId]);

  function customerFor(lead) { return customersById[lead?.customer_id] || {}; }
  function phoneDigits(value) { return String(value || '').replace(/\D/g, ''); }
  function whatsappHref(value) {
    let number = phoneDigits(value);
    if (number.length === 10) number = '91' + number;
    return number ? `https://wa.me/${number}` : '#';
  }
  function leadFollowups(leadId) { return followups.filter(x => x.lead_id === leadId); }
  function leadContactAttempts(leadId) { return contactAttempts.filter(x => x.lead_id === leadId); }
  function attemptDraft(leadId) { return attemptDrafts[leadId] || { method: 'call', result: '', notes: '' }; }
  function updateAttemptDraft(leadId, patch) { setAttemptDrafts(current => ({ ...current, [leadId]: { ...attemptDraft(leadId), ...patch } })); }
  function leadCard(lead) {
    const customer = customerFor(lead);
    const phone = customer.mobile_number || '';
    const history = leadFollowups(lead.id);
    const ageHours = Math.max(0, (Date.now() - new Date(lead.created_at).getTime()) / 3600000);
    const actualAttempts = leadContactAttempts(lead.id);
    const attempts = actualAttempts.length;
    const draft = attemptDraft(lead.id);
    const resultOptions = draft.method === 'call'
      ? [['connected','Connected'],['not_answered','Not Answered'],['busy','Busy'],['switched_off','Switched Off'],['call_later','Customer Asked to Call Later'],['not_interested','Not Interested']]
      : [['whatsapp_replied','WhatsApp Replied'],['no_reply','No Reply']];
    return <article key={lead.id} style={{border:'1px solid #e5eaf2',borderRadius:12,padding:14,marginTop:10,background:'#fff'}}>
      <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{customer.full_name || 'Customer పేరు లేదు'} · {lead.lead_code}</b><span style={{fontSize:12,fontWeight:700,color:lead.priority==='high'?'#b42318':'#475467'}}>{String(lead.priority || 'medium').toUpperCase()} · {lead.status || 'new'}</span></div>
      <div style={{marginTop:7,fontSize:14,lineHeight:1.7}}><div>📞 {phone || 'Mobile number లేదు'}</div><div>📍 {customer.address || 'Address ఇవ్వలేదు'}</div><div>Product: {lead.product_category || '—'} {lead.product_brand_model ? `· ${lead.product_brand_model}` : ''}</div><div>Created: {lead.created_at ? new Date(lead.created_at).toLocaleString('en-IN') : '—'} · Actual contact attempts: {attempts}</div><div>Protected period: {ageHours < 168 ? `${Math.ceil(168-ageHours)} గంటలు మిగిలి ఉన్నాయి` : '168 గంటలు పూర్తయ్యాయి'} </div>{lead.requirement_details && <div>Requirement: {lead.requirement_details}</div>}{lead.employee_remarks && <div>Remarks: {lead.employee_remarks}</div>}</div>
      <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:10}}>{phone && <><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call Now</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></>}</div>
      <div style={{marginTop:12,padding:12,background:'#f7f9fc',borderRadius:9}}><b>నిజమైన Call / WhatsApp Attempt నమోదు</b><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:9,marginTop:9}}><div>{label('Contact Type')}<select value={draft.method} onChange={e=>updateAttemptDraft(lead.id,{method:e.target.value,result:''})} style={field}><option value='call'>Phone Call</option><option value='whatsapp'>WhatsApp</option></select></div><div>{label('Customer Result')}<select required value={draft.result} onChange={e=>updateAttemptDraft(lead.id,{result:e.target.value})} style={field}><option value=''>Result ఎంచుకోండి</option>{resultOptions.map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div><div>{label('Notes')}<input value={draft.notes} onChange={e=>updateAttemptDraft(lead.id,{notes:e.target.value})} style={field} placeholder='మాట్లాడిన వివరాలు'/></div></div><button type='button' disabled={busy || !draft.result} onClick={()=>createContactAttempt(lead.id)} style={{...btn,marginTop:10}}>Save Contact Attempt</button></div>
      {actualAttempts.length>0 && <details style={{marginTop:10}}><summary>Actual Contact History ({actualAttempts.length})</summary>{actualAttempts.map(a=><div key={a.id} style={{padding:'7px 0',borderBottom:'1px solid #edf0f4',fontSize:13}}>{new Date(a.attempted_at).toLocaleString('en-IN')} · {a.contact_method==='call'?'Phone Call':'WhatsApp'} · {a.contact_result.replaceAll('_',' ')} · {a.notes || ''}</div>)}</details>}
      {history.length>0 && <details style={{marginTop:10}}><summary>Scheduled Follow-up History ({history.length})</summary>{history.map(h=><div key={h.id} style={{padding:'7px 0',borderBottom:'1px solid #edf0f4',fontSize:13}}>{new Date(h.scheduled_at).toLocaleString('en-IN')} · {h.status} · {h.customer_response || ''} · {h.followup_notes || ''}</div>)}</details>}
    </article>;
  }

  async function createLead(e) {
    e.preventDefault(); setBusy(true); setNotice('');
    try {
      const { data, error } = await supabase.rpc('dk_create_lead', {
        p_customer_name: leadForm.name.trim(),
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
      setLeadForm({name:'',mobile:'',address:'',category:'TV',brand:'',details:'',source:'field_visit',expected:'',budget:'',priority:'medium',remarks:''});
      setNotice(`Lead ${data?.lead_code || ''} విజయవంతంగా నమోదు అయింది.`); await loadData();
    } catch(err) { setNotice('Lead సేవ్ కాలేదు: '+(err.message||'Unknown error')); }
    finally { setBusy(false); }
  }

  async function createContactAttempt(leadId) {
    const draft = attemptDraft(leadId);
    if (!draft.result) { setNotice('Customer Result ఎంచుకోండి.'); return; }
    setBusy(true); setNotice('');
    try {
      const { data, error } = await supabase.rpc('dk_record_contact_attempt', {
        p_lead_id: leadId,
        p_contact_method: draft.method,
        p_contact_result: draft.result,
        p_notes: draft.notes.trim() || null,
        p_client_event_id: crypto.randomUUID()
      });
      if (error) throw error;
      setAttemptDrafts(current => ({ ...current, [leadId]: { method: draft.method, result: '', notes: '' } }));
      setNotice(`Contact Attempt నమోదు అయింది. మొత్తం నిజమైన Attempts: ${data?.attempt_count ?? '—'}`);
      await loadData();
    } catch (err) {
      setNotice('Contact Attempt సేవ్ కాలేదు: ' + (err.message || 'Unknown error'));
    } finally { setBusy(false); }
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

  async function claimInstallation(taskId) {
    setBusy(true); setNotice('');
    const { error } = await supabase.rpc('dk_claim_installation_task', { p_task_id: taskId, p_notes: null });
    if (error) setNotice('Installation Task claim కాలేదు: ' + error.message);
    else setNotice('Installation Task మీకు కేటాయించబడింది.');
    await loadData();
    setBusy(false);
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

  async function createSale(e) {
    e.preventDefault(); setBusy(true); setNotice('');
    try {
      const chosenLead = leads.find(x => x.id === saleLeadId);
      if (!chosenLead) throw new Error('దయచేసి సరైన Lead ఎంచుకోండి.');
      if (!saleItems.length) throw new Error('కనీసం ఒక Product జోడించండి.');
      const items = saleItems.map((item, index) => {
        if (!item.category.trim() || !item.product.trim()) throw new Error(`Product ${index + 1}: Category మరియు Product Name తప్పనిసరి.`);
        if (Number(item.quantity) < 1 || !Number.isFinite(Number(item.unit_price)) || Number(item.unit_price) < 0) throw new Error(`Product ${index + 1}: Quantity / Price సరిచూడండి.`);
        if (!Number.isFinite(Number(item.down_payment || 0)) || Number(item.down_payment || 0) < 0) throw new Error(`Product ${index + 1}: Down Payment సరిగా నమోదు చేయండి.`);
        if (item.installation && (!item.installation_address.trim() || !item.contact.trim())) throw new Error(`Product ${index + 1}: Installation కోసం Address మరియు Contact తప్పనిసరి.`);
        if (item.exchange && (!item.old_product_name.trim() || !item.old_brand_model.trim() || !item.old_condition.trim() || !item.old_description.trim())) throw new Error(`Product ${index + 1}: Exchange పాత Product వివరాలన్నీ తప్పనిసరి.`);
        return {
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
      const { data, error } = await supabase.rpc('dk_create_sale_multi', {
        p_lead_id: chosenLead.id,
        p_remarks: null,
        p_items: items
      });
      if (error) throw error;
      const resultItems = Array.isArray(data?.items) ? data.items : [];
      const installCount = resultItems.filter(x => x.installation_task_created).length;
      const exchangeCount = resultItems.filter(x => x.exchange_status === 'pending').length;
      const receivedCount = resultItems.filter(x => x.exchange_status === 'received').length;
      setNotice(`Sale ${data?.sale_code || ''} విజయవంతంగా నమోదు అయింది. Products: ${resultItems.length}. Installation Tasks: ${installCount}. Exchange Pending: ${exchangeCount}. Exchange Received: ${receivedCount}. Incentive Approval Admin వద్ద తనిఖీ చేయాలి.`);
      setSaleLeadId(''); setSaleItems([emptySaleItem()]);
      await loadData();
    } catch(err) {
      setNotice('Sale సేవ్ కాలేదు: ' + (err.message || 'Unknown error'));
    } finally { setBusy(false); }
  }

  const field = {width:'100%',padding:11,border:'1px solid #ccd4e0',borderRadius:8,boxSizing:'border-box',fontSize:14};
  const btn = {padding:'11px 16px',border:0,borderRadius:8,background:'#e87518',color:'#fff',fontWeight:700,cursor:'pointer'};
  const panel = {background:'#fff',border:'1px solid #e5eaf2',borderRadius:13,padding:18,marginBottom:14};
  const label = (s) => <label style={{display:'block',fontSize:13,fontWeight:700,marginBottom:6,color:'#344054'}}>{s}</label>;
  return <>
    {font_tags}
    <style>{`
      *{box-sizing:border-box}
      .dk-shell{min-height:100vh;background:#f2f6ff;color:#102653;font-family:'Noto Sans Telugu','Nirmala UI',Gautami,sans-serif}
      .dk-main{min-width:0;width:100%}
      .dk-top{min-height:76px;background:linear-gradient(110deg,#06275f,#0d3d89);color:#fff;display:flex;align-items:center;justify-content:space-between;padding:12px clamp(14px,3vw,38px);gap:12px}
      .dk-brand{display:flex;align-items:center;gap:12px}
      .dk-logo{width:52px;height:52px;border-radius:15px;background:linear-gradient(135deg,#087cff,#7445db);display:grid;place-items:center;font-size:22px;font-weight:900;box-shadow:0 5px 15px #0003}
      .dk-brand-title{font-size:20px;font-weight:900;line-height:1.2}.dk-brand-sub{font-size:12px;opacity:.82;margin-top:4px}
      .dk-top-actions{display:flex;align-items:center;gap:14px}
      .dk-notification{position:relative;border:0;background:transparent;color:white;font-size:25px;cursor:pointer}
      .dk-notification-count{position:absolute;right:-5px;top:-5px;background:#f04452;color:white;border-radius:20px;min-width:19px;height:19px;font-size:11px;font-weight:800;display:grid;place-items:center}
      .dk-profile-pic{width:52px;height:52px;border-radius:50%;border:3px solid #dce8ff;object-fit:cover;background:#6a5be7;display:grid;place-items:center;color:white;font-weight:900;font-size:20px;cursor:pointer}
      .dk-workbar{background:white;border-bottom:1px solid #dfe7f6;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px clamp(14px,3vw,38px)}
      .dk-workbar strong{font-size:18px;letter-spacing:.2px}.dk-workbar-right{display:flex;align-items:center;gap:12px;color:#63728c;font-size:14px}
      .dk-nav{display:flex;align-items:stretch;justify-content:space-around;gap:4px;padding:8px 10px;background:#fff;border-bottom:1px solid #dfe7f6;overflow-x:auto;position:sticky;top:0;z-index:30;scrollbar-width:thin}
      .dk-nav button{flex:1 0 90px;max-width:150px;min-height:68px;border:0;border-radius:13px;background:transparent;color:#17366f;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font:700 12px 'Noto Sans Telugu','Nirmala UI',sans-serif;cursor:pointer}
      .dk-nav button .dk-nav-icon{font-size:23px;line-height:1.2}.dk-nav button.active{background:linear-gradient(145deg,#0878ff,#2254ce);color:#fff;box-shadow:0 5px 14px #1454a633}
      .dk-content{max-width:1500px;margin:auto;padding:22px clamp(12px,2.2vw,30px)}
      .dk-identity{display:flex;align-items:center;gap:14px;margin:4px 0 16px}
      .dk-identity-photo{width:66px;height:66px;border-radius:50%;object-fit:cover;border:3px solid #20b76c;background:linear-gradient(135deg,#168bff,#774be5);display:grid;place-items:center;color:#fff;font-size:23px;font-weight:900;flex:none}
      .dk-identity-name{font-size:25px;font-weight:900}.dk-identity-meta{font-size:14px;color:#65738d;margin-top:3px}
      .dk-online{margin-left:auto;border-radius:30px;padding:9px 15px;background:#dcfce7;color:#08783d;font-weight:800;font-size:13px;white-space:nowrap}
      .dk-welcome{background:linear-gradient(110deg,#06265f,#1558c1 68%,#7542cf);color:white;border-radius:20px;padding:23px 28px;margin:15px 0 18px;box-shadow:0 10px 26px #133a7620;display:flex;align-items:center;justify-content:space-between;gap:16px;overflow:hidden}
      .dk-welcome-title{font-size:25px;font-weight:900}.dk-welcome-sub{margin-top:8px;opacity:.92;font-size:16px;line-height:1.5}
      .dk-product-art{font-size:48px;white-space:nowrap;filter:drop-shadow(0 5px 4px #0004)}
      .dk-kpis{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px;margin:16px 0}
      .dk-kpi{background:#fff;border:1px solid #e0e8f8;border-radius:20px;padding:16px;box-shadow:0 5px 15px #17396b0c;display:flex;align-items:center;gap:13px;min-width:0}
      .dk-kpi-icon{width:58px;height:58px;border-radius:15px;display:grid;place-items:center;font-size:26px;flex:none}
      .dk-kpi-label{color:#53627e;font-size:14px;font-weight:700}.dk-kpi-value{font-size:27px;font-weight:900;line-height:1.3;overflow-wrap:anywhere}.dk-kpi-note{font-size:12px;color:#159447;font-weight:700}
      .dk-section-heading{display:flex;align-items:center;justify-content:space-between;margin:22px 4px 12px;font-size:19px;font-weight:900}
      .dk-quick-grid{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px}
      .dk-quick{border:0;border-radius:17px;min-height:100px;padding:12px 6px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font:800 13px 'Noto Sans Telugu','Nirmala UI',sans-serif;cursor:pointer}
      .dk-quick-icon{font-size:27px}
      .dk-tasks{background:#fff;border:1px solid #e0e8f8;border-radius:18px;padding:15px 18px;box-shadow:0 5px 15px #17396b0c;margin:18px 0}
      .dk-task-row{display:flex;align-items:center;gap:11px;padding:12px 3px;border-top:1px solid #edf0f6;font-size:14px}
      .dk-task-time{margin-left:auto;color:#c62828;font-weight:800;white-space:nowrap}
      .dk-panel{background:#fff!important;border:1px solid #e1e9f7!important;border-radius:18px!important;padding:20px!important;box-shadow:0 6px 20px #18365e0c!important;margin-top:18px}
      .dk-shell input,.dk-shell select,.dk-shell textarea{border-color:#d6dfef!important;border-radius:10px!important}
      .dk-shell button{transition:filter .15s,transform .15s}.dk-shell button:hover{filter:brightness(1.04)}
      .dk-content-tabs{display:none!important}
      @media(max-width:850px){.dk-content{padding:14px}.dk-nav{justify-content:flex-start}.dk-nav button{flex:0 0 91px}.dk-workbar{padding:10px 14px}}
      @media(max-width:560px){
        .dk-top{min-height:66px;padding:8px 12px}.dk-logo{width:44px;height:44px;font-size:19px}.dk-brand-title{font-size:16px}.dk-brand-sub{font-size:10px}.dk-profile-pic{width:42px;height:42px}
        .dk-workbar{min-height:54px}.dk-workbar strong{font-size:14px}.dk-workbar-right{font-size:12px;gap:7px}.dk-workbar button{padding:8px 10px!important;font-size:12px}
        .dk-nav{padding:6px 5px;gap:3px}.dk-nav button{flex-basis:76px;min-height:62px;font-size:10px;border-radius:10px}.dk-nav button .dk-nav-icon{font-size:20px}
        .dk-content{padding:11px}.dk-identity{gap:10px;margin:2px 0 12px}.dk-identity-photo{width:54px;height:54px}.dk-identity-name{font-size:19px}.dk-identity-meta{font-size:11px}.dk-online{padding:7px 9px;font-size:11px}
        .dk-welcome{padding:16px;border-radius:16px;margin:12px 0}.dk-welcome-title{font-size:19px}.dk-welcome-sub{font-size:12px}.dk-product-art{font-size:32px}
        .dk-kpis{gap:8px}.dk-kpi{padding:11px;border-radius:15px;gap:8px}.dk-kpi-icon{width:42px;height:42px;font-size:20px;border-radius:12px}.dk-kpi-label{font-size:11px}.dk-kpi-value{font-size:22px}.dk-kpi-note{font-size:10px}
        .dk-section-heading{font-size:16px;margin:18px 2px 10px}.dk-quick-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.dk-quick{min-height:82px;font-size:11px;border-radius:14px}.dk-quick-icon{font-size:24px}
        .dk-tasks{padding:12px;border-radius:15px}.dk-task-row{font-size:12px;gap:8px;padding:10px 0}.dk-task-time{font-size:11px}.dk-panel{padding:14px!important}
      }
    `}</style>
    <div className="dk-shell">
      <div className="dk-main">
        <header className="dk-top">
          <div className="dk-brand"><div className="dk-logo">DK</div><div><div className="dk-brand-title">Digi Kart Digitals</div><div className="dk-brand-sub">Lead & Sales Management System</div></div></div>
          <div className="dk-top-actions">
            <button type="button" className="dk-notification" title="Pending tasks" onClick={()=>setActive(canLeads?'followups':canInstall?'installations':'records')}>🔔<span className="dk-notification-count">{followups.filter(x=>x.status!=='completed').length+installations.filter(x=>x.status!=='completed').length+exchanges.filter(x=>x.status==='pending').length}</span></button>
            <button type="button" className="dk-profile-pic" title="Upload employee photo" onClick={()=>photoInputRef.current?.click()}>{employeePhoto?<img src={employeePhoto} alt="Employee profile" style={{width:'100%',height:'100%',borderRadius:'50%',objectFit:'cover'}}/>:String(profile?.full_name||'E').split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase()}</button>
            <input ref={photoInputRef} type="file" accept="image/*" style={{display:'none'}} onChange={handleEmployeePhoto}/>
          </div>
        </header>
        <div className="dk-workbar"><strong>EMPLOYEE WORKSPACE</strong><div className="dk-workbar-right"><span>{profile?.full_name||'Employee'} ({profile?.employee_code||'—'})</span><button onClick={onLogout} style={{...btn,background:'#eaf0fc',color:'#16356c',padding:'9px 14px'}}>Logout</button></div></div>
        <nav className="dk-nav" aria-label="Employee navigation">
          {[
            ['home','⌂','Home',true],['leads','♙','New Lead',canLeads],['followups','▣','Follow-ups',canLeads],
            ['sales','🛒','Sale Entry',canSales],['exchanges','↻','Exchange',canExchange],
            ['installations','🔧','Service',canInstall],['records','▱','My Records',true]
          ].filter(x=>x[3]).map(([key,ic,title])=><button type="button" key={key} className={active===key?'active':''} onClick={()=>setActive(key)}><span className="dk-nav-icon">{ic}</span><span>{title}</span></button>)}
          <button type="button" onClick={()=>setActive('records')}><span className="dk-nav-icon">▦</span><span>More</span></button>
        </nav>
        <main className="dk-content">
          <div className="dk-identity">
            <button type="button" className="dk-identity-photo" title="Change employee photo" onClick={()=>photoInputRef.current?.click()}>{employeePhoto?<img src={employeePhoto} alt="Employee" style={{width:'100%',height:'100%',borderRadius:'50%',objectFit:'cover'}}/>:String(profile?.full_name||'E').split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase()}</button>
            <div><div className="dk-identity-name">శుభోదయం, {profile?.full_name||'Employee'} 👋</div><div className="dk-identity-meta">{profile?.role||'Sales Executive'} &nbsp; | &nbsp; {profile?.employee_code||'—'} &nbsp; | &nbsp; Main Store</div>{photoMessage&&<div style={{fontSize:11,color:'#16803c'}}>{photoMessage}</div>}</div>
            <span className="dk-online">● Online</span>
          </div>
          {active==='home' && <>
            <section className="dk-welcome"><div><div className="dk-welcome-title">ఈరోజు మీ లక్ష్యాలను సాధిద్దాం!</div><div className="dk-welcome-sub">Generate Leads · Follow-up · Close Sales · Serve Customers</div></div><div className="dk-product-art" aria-hidden="true">📺 🧊 🧺</div></section>
            <div className="dk-kpis">
              <div className="dk-kpi"><div className="dk-kpi-icon" style={{background:'#e5f1ff',color:'#1265d8'}}>♙</div><div><div className="dk-kpi-label">My Leads</div><div className="dk-kpi-value">{leads.length}</div><div className="dk-kpi-note">Your lead records</div></div></div>
              <div className="dk-kpi"><div className="dk-kpi-icon" style={{background:'#f0eaff',color:'#7138c8'}}>▣</div><div><div className="dk-kpi-label">My Follow-ups</div><div className="dk-kpi-value">{followups.length}</div><div className="dk-kpi-note">{followups.filter(x=>x.status!=='completed').length} due / pending</div></div></div>
              <div className="dk-kpi"><div className="dk-kpi-icon" style={{background:'#e3faed',color:'#07843e'}}>🛒</div><div><div className="dk-kpi-label">My Sales</div><div className="dk-kpi-value">—</div><div className="dk-kpi-note">Sales summary not loaded</div></div></div>
              <div className="dk-kpi"><div className="dk-kpi-icon" style={{background:'#fff2d9',color:'#d77a00'}}>🎁</div><div><div className="dk-kpi-label">My Incentive</div><div className="dk-kpi-value">—</div><div className="dk-kpi-note">Admin-approved total not loaded</div></div></div>
            </div>
            <div className="dk-section-heading">Quick Actions <span style={{fontSize:12,color:'#60718f'}}>View All →</span></div>
            <div className="dk-quick-grid">
              {[
                ['leads','＋','New Lead','#e5f1ff','#0756c8',canLeads],['followups','▣','Follow-up','#f0eaff','#7138c8',canLeads],
                ['sales','🛒','Sale Entry','#e3faed','#08783d',canSales],['exchanges','↻','Exchange','#fff2d9','#d56c00',canExchange],
                ['installations','🔧','Service','#ffe8ef','#d42358',canInstall],['records','▱','My Records','#e5efff','#1642bb',true]
              ].filter(x=>x[5]).map(([key,ic,title,bg,fg])=><button type="button" className="dk-quick" key={key} style={{background:bg,color:fg}} onClick={()=>setActive(key)}><span className="dk-quick-icon">{ic}</span><span>{title}</span></button>)}
            </div>
            <section className="dk-tasks"><div className="dk-section-heading" style={{margin:'0 0 8px'}}>☑ Today's Tasks <span style={{fontSize:12,color:'#60718f'}}>{followups.filter(x=>x.status!=='completed').length+installations.filter(x=>x.status!=='completed').length+exchanges.filter(x=>x.status==='pending').length} Pending</span></div>
              {followups.filter(x=>x.status!=='completed').slice(0,3).map(f=><div className="dk-task-row" key={`f-${f.id}`}><span>□</span><span>Follow-up: {leads.find(l=>l.id===f.lead_id)?.lead_code||'Customer'}</span><span className="dk-task-time">{new Date(f.scheduled_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}</span></div>)}
              {exchanges.filter(x=>x.status==='pending').slice(0,2).map(x=><div className="dk-task-row" key={`e-${x.id}`}><span>□</span><span>Exchange Follow-up: {x.customer?.full_name||x.old_product_name}</span><span className="dk-task-time">Pending</span></div>)}
              {installations.filter(x=>x.status!=='completed').slice(0,2).map(x=><div className="dk-task-row" key={`i-${x.id}`}><span>□</span><span>Installation: {x.item?.product_name||x.task_code}</span><span className="dk-task-time">Pending</span></div>)}
              {!followups.some(x=>x.status!=='completed')&&!exchanges.some(x=>x.status==='pending')&&!installations.some(x=>x.status!=='completed')&&<div className="dk-task-row">ఈరోజుకు Pending Tasks లేవు.</div>}
            </section>
          </>}
          {active!=='home' && <div className="dk-section-heading" style={{marginTop:4}}>{({leads:'New Lead',followups:'Follow-ups',sales:'Sale Entry',exchanges:'Exchange Follow-ups',installations:'Service & Installation',records:'My Records'})[active]||'Employee Workspace'}</div>}
      {notice && <div role="status" style={{...panel,background:'#fff8e8',borderColor:'#f0d49b',lineHeight:1.5}}>{notice}</div>}
      {active==='leads' && canLeads && <>
        <form onSubmit={createLead} style={panel}><h3>కొత్త Lead నమోదు</h3><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(210px,1fr))',gap:12}}>
          <div>{label('Customer Name *')}<input required value={leadForm.name} onChange={e=>setLeadForm({...leadForm,name:e.target.value})} style={field}/></div>
          <div>{label('Mobile Number *')}<input required inputMode="numeric" pattern="[0-9]{10}" maxLength={10} value={leadForm.mobile} onChange={e=>setLeadForm({...leadForm,mobile:e.target.value.replace(/\D/g,'').slice(0,10)})} style={field}/></div>
          <div>{label('Address / Area')}<input value={leadForm.address} onChange={e=>setLeadForm({...leadForm,address:e.target.value})} style={field}/></div>
          <div>{label('Product Category *')}<select value={leadForm.category} onChange={e=>setLeadForm({...leadForm,category:e.target.value})} style={field}>{['TV','AC','Refrigerator','Washing Machine','Cooler','Fan','Other'].map(x=><option key={x}>{x}</option>)}</select></div>
          <div>{label('Brand / Model')}<input value={leadForm.brand} onChange={e=>setLeadForm({...leadForm,brand:e.target.value})} style={field}/></div>
          <div>{label('Lead Source *')}<select value={leadForm.source} onChange={e=>setLeadForm({...leadForm,source:e.target.value})} style={field}>{[['field_visit','Field Visit'],['direct_walkin','Direct Walk-in'],['reference','Reference'],['whatsapp','WhatsApp'],['phone_call','Phone Call'],['outside_lead','Outside Lead'],['other','Other']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
          <div>{label('Expected Purchase Date')}<input type="date" value={leadForm.expected} onChange={e=>setLeadForm({...leadForm,expected:e.target.value})} style={field}/></div>
          <div>{label('Approx. Budget')}<input type="number" min="0" value={leadForm.budget} onChange={e=>setLeadForm({...leadForm,budget:e.target.value})} style={field}/></div>
          <div>{label('Priority')}<select value={leadForm.priority} onChange={e=>setLeadForm({...leadForm,priority:e.target.value})} style={field}><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></div>
          <div style={{gridColumn:'1/-1'}}>{label('Requirement / Remarks')}<textarea value={leadForm.details} onChange={e=>setLeadForm({...leadForm,details:e.target.value})} style={{...field,minHeight:70}}/></div>
        </div><button disabled={busy} style={{...btn,marginTop:14}}>{busy?'Saving...':'Lead Save'}</button></form>
        <section style={panel}><h3>నా Leads ({leads.length})</h3>{leads.map(leadCard)}{!leads.length&&<p>Leads లేవు.</p>}</section>
      </>}
      {active==='followups' && <>
        <form onSubmit={createFollowup} style={panel}><h3>Follow-up Schedule నమోదు</h3><p style={{fontSize:13,color:'#667085'}}>ఇది భవిష్యత్ Follow-up సమయాన్ని మాత్రమే నమోదు చేస్తుంది. నిజంగా చేసిన Call / WhatsApp Attempt‌ను Lead Cardలో వేరుగా Save చేయండి.</p><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12}}><div>{label('Lead *')}<select required value={followForm.lead_id} onChange={e=>setFollowForm({...followForm,lead_id:e.target.value})} style={field}><option value="">Lead ఎంచుకోండి</option>{leads.map(l=><option value={l.id}>{l.lead_code} · {l.product_category}</option>)}</select></div><div>{label('Follow-up Date & Time *')}<input required type="datetime-local" value={followForm.scheduled_at} onChange={e=>setFollowForm({...followForm,scheduled_at:e.target.value})} style={field}/></div><div>{label('Customer Response')}<input value={followForm.response} onChange={e=>setFollowForm({...followForm,response:e.target.value})} style={field}/></div><div>{label('Notes')}<input value={followForm.notes} onChange={e=>setFollowForm({...followForm,notes:e.target.value})} style={field}/></div></div><button disabled={busy} style={{...btn,marginTop:14}}>Follow-up Save</button></form>
        <section style={panel}><h3>Follow-up History</h3>{followups.map(f=>{const lead=leads.find(x=>x.id===f.lead_id);const customer=lead?customerFor(lead):{};const phone=customer.mobile_number||'';return <div key={f.id} style={{padding:'10px 0',borderBottom:'1px solid #edf0f4'}}><b>{customer.full_name||'Customer'} · {lead?.lead_code||'Lead'}</b><div style={{fontSize:13,margin:'5px 0'}}>{new Date(f.scheduled_at).toLocaleString('en-IN')} · {f.status} · {f.followup_notes||f.customer_response||'—'}</div><div style={{display:'flex',gap:8,flexWrap:'wrap'}}>{phone&&<><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call Now</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></>}{f.status!=='completed'&&<button type="button" disabled={busy} onClick={()=>updateFollowupStatus(f.id,'completed')} style={{...btn,padding:'7px 10px'}}>Completed</button>}</div></div>})}{!followups.length&&<p>Follow-ups లేవు.</p>}</section>
      </>}
      {active==='sales' && canSales && <form onSubmit={createSale} style={panel}>
        <h3>Sale Entry – Multiple Products</h3>
        <div style={{marginBottom:14}}>{label('Converted Lead *')}<select required value={saleLeadId} onChange={e=>setSaleLeadId(e.target.value)} style={field}><option value="">Lead ఎంచుకోండి</option>{leads.map(l=><option key={l.id} value={l.id}>{l.lead_code} · {l.product_category}</option>)}</select></div>
        {saleItems.map((item,index)=><section key={index} style={{border:'1px solid #d8e0eb',borderRadius:12,padding:14,marginBottom:14,background:'#fbfcfe'}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}><h4 style={{margin:'0 0 10px'}}>Product {index+1} {index===0?'(Lead Product)':'(Additional Product)'}</h4>{saleItems.length>1&&<button type="button" onClick={()=>removeSaleItem(index)} style={{...btn,background:'#b42318',padding:'7px 10px'}}>Remove Item</button>}</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}>
            <div>{label('Category *')}<input required value={item.category} onChange={e=>updateSaleItem(index,{category:e.target.value})} style={field}/></div>
            <div>{label('Product Name *')}<input required value={item.product} onChange={e=>updateSaleItem(index,{product:e.target.value})} style={field}/></div>
            <div>{label('Brand')}<input value={item.brand} onChange={e=>updateSaleItem(index,{brand:e.target.value})} style={field}/></div>
            <div>{label('Model')}<input value={item.model} onChange={e=>updateSaleItem(index,{model:e.target.value})} style={field}/></div>
            <div>{label('Quantity *')}<input type="number" min="1" required value={item.quantity} onChange={e=>updateSaleItem(index,{quantity:e.target.value})} style={field}/></div>
            <div>{label('Unit Price *')}<input type="number" min="0" step="0.01" required value={item.unit_price} onChange={e=>updateSaleItem(index,{unit_price:e.target.value})} style={field}/></div>
            <div>{label('Down Payment')}<input type="number" min="0" step="0.01" value={item.down_payment} onChange={e=>updateSaleItem(index,{down_payment:e.target.value})} style={field}/></div>
          </div>
          <div style={{display:'flex',gap:18,flexWrap:'wrap',margin:'13px 0'}}><label><input type="checkbox" checked={item.installation} onChange={e=>updateSaleItem(index,{installation:e.target.checked})}/> Installation Required</label><label><input type="checkbox" checked={item.exchange} onChange={e=>updateSaleItem(index,{exchange:e.target.checked,old_received:false})}/> Old Product Exchange?</label></div>
          {item.installation&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10,marginBottom:12}}><div>{label('Serial Number')}<input value={item.serial} onChange={e=>updateSaleItem(index,{serial:e.target.value})} style={field}/></div><div>{label('Order Reference')}<input value={item.order_ref} onChange={e=>updateSaleItem(index,{order_ref:e.target.value})} style={field}/></div><div>{label('Customer Contact *')}<input required value={item.contact} onChange={e=>updateSaleItem(index,{contact:e.target.value})} style={field}/></div><div style={{gridColumn:'1/-1'}}>{label('Installation Address *')}<textarea required value={item.installation_address} onChange={e=>updateSaleItem(index,{installation_address:e.target.value})} style={{...field,minHeight:60}}/></div></div>}
          {item.exchange&&<section style={{background:'#fff9ed',border:'1px solid #f1d6a8',borderRadius:9,padding:12,marginTop:10}}><h4 style={{margin:'0 0 10px'}}>Old Product Exchange Details</h4><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}><div>{label('Old Product Name *')}<input required value={item.old_product_name} onChange={e=>updateSaleItem(index,{old_product_name:e.target.value})} style={field}/></div><div>{label('Brand / Model *')}<input required value={item.old_brand_model} onChange={e=>updateSaleItem(index,{old_brand_model:e.target.value})} style={field}/></div><div>{label('Product Condition *')}<select required value={item.old_condition} onChange={e=>updateSaleItem(index,{old_condition:e.target.value})} style={field}><option value="">Condition ఎంచుకోండి</option><option value="working">Working</option><option value="minor_issue">Minor Issue</option><option value="not_working">Not Working</option><option value="damaged">Damaged</option><option value="other">Other</option></select></div><div style={{gridColumn:'1/-1'}}>{label('Description / Remarks *')}<textarea required value={item.old_description} onChange={e=>updateSaleItem(index,{old_description:e.target.value})} style={{...field,minHeight:60}}/></div></div><div style={{marginTop:10}}><label><input type="checkbox" checked={item.old_received} onChange={e=>updateSaleItem(index,{old_received:e.target.checked})}/> Old Product Received at Sale Time</label>{!item.old_received&&<div style={{marginTop:8}}>{label('Follow-up Due Date (optional)')}<input type="datetime-local" value={item.exchange_due_at} onChange={e=>updateSaleItem(index,{exchange_due_at:e.target.value})} style={field}/></div>}</div></section>}
          <div style={{marginTop:10}}>{label('Product Remarks')}<input value={item.remarks} onChange={e=>updateSaleItem(index,{remarks:e.target.value})} style={field}/></div>
        </section>)}
        <div style={{display:'flex',gap:10,flexWrap:'wrap'}}><button type="button" onClick={addSaleItem} disabled={busy} style={{...btn,background:'#176b43'}}>+ Add Item</button><button type="submit" disabled={busy} style={btn}>{busy?'Saving...':'Save Complete Sale'}</button></div>
      </form>}
      {active==='installations' && canInstall && <section style={panel}><h3>Pending Installation Tasks ({installations.length})</h3>{installations.map(t=><div key={t.id} style={{padding:'12px 0',borderBottom:'1px solid #edf0f4',display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}><div><b>{t.task_code}</b><div style={{fontSize:13,color:'#344054'}}>{t.item?.product_name || 'Installation' } {t.item?.brand || ''} {t.item?.model || ''}</div><div style={{fontSize:13,color:'#667085'}}>Status: {t.status} · Created: {new Date(t.created_at).toLocaleString()}</div>{t.item?.detail?.[0]?.installation_address && <div style={{fontSize:12,color:'#475467'}}>Address: {t.item.detail[0].installation_address}</div>}{t.item?.detail?.[0]?.customer_contact_number && <div style={{fontSize:12,color:'#475467'}}>Contact: {t.item.detail[0].customer_contact_number}</div>}</div>{t.status==='pending' && <button disabled={busy} onClick={()=>claimInstallation(t.id)} style={btn}>Claim Task</button>}{t.status==='in_progress' && <span style={{fontSize:12,color:'#475467'}}>{t.current_assignee_id===employeeId?'మీరు Claim చేశారు':'ఇప్పటికే Claim అయింది'}</span>}</div>)}{!installations.length&&<p>Pending Installation Tasks లేవు.</p>}</section>}
      {active==='exchanges' && canExchange && <section style={panel}><h3>Exchange Collection Follow-ups</h3><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(140px,1fr))',gap:10,marginBottom:14}}>{[['Total',exchanges.length],['Pending',exchanges.filter(x=>x.status==='pending').length],['Received',exchanges.filter(x=>x.status==='received').length],['Overdue',exchanges.filter(x=>x.status==='pending' && x.followup_due_at && new Date(x.followup_due_at)<new Date()).length]].map(([k,v])=><div key={k} style={{background:'#f5f7fb',padding:12,borderRadius:9}}><div style={{fontSize:12,color:'#667085'}}>{k}</div><b style={{fontSize:22}}>{v}</b></div>)}</div>{exchanges.map(x=>{const draft=exchangeFollowupDrafts[x.id]||{notes:'',next_at:''};return <article key={x.id} style={{borderTop:'1px solid #e5eaf2',padding:'13px 0'}}><div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{x.exchange_code} · {x.customer?.full_name||'Customer'} · {x.sale?.sale_code||'Sale'}</b><b style={{color:x.status==='received'?'#16803c':'#b54708'}}>{x.status==='received'?'RECEIVED':'PENDING'}</b></div><div style={{fontSize:13,lineHeight:1.7,marginTop:6}}>Mobile: {x.customer?.mobile_number||'—'}<br/>Old Product: {x.old_product_name} · {x.old_brand_model}<br/>Condition: {x.old_product_condition}<br/>Description: {x.old_product_description}<br/>Follow-up Due: {x.followup_due_at?new Date(x.followup_due_at).toLocaleString('en-IN'):'Not set'}{x.received_at?` · Received: ${new Date(x.received_at).toLocaleString('en-IN')}`:''}</div>{x.status==='pending' && <><div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:8}}>{x.current_assignee_id===employeeId?<b style={{fontSize:12,color:'#067647'}}>Claimed by you</b>:<button disabled={busy} onClick={()=>claimExchange(x.id)} style={btn}>Claim Follow-up</button>}<button disabled={busy} onClick={()=>markExchangeReceived(x.id)} style={{...btn,background:'#16803c'}}>Mark Received</button></div><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(190px,1fr))',gap:8,marginTop:10}}><input placeholder="Follow-up remarks *" value={draft.notes} onChange={e=>setExchangeFollowupDrafts(v=>({...v,[x.id]:{...draft,notes:e.target.value}}))} style={field}/><input type="datetime-local" value={draft.next_at} onChange={e=>setExchangeFollowupDrafts(v=>({...v,[x.id]:{...draft,next_at:e.target.value}}))} style={field}/><button disabled={busy} onClick={()=>addExchangeFollowup(x.id)} style={btn}>Save Follow-up</button></div></>}</article>})}{!exchanges.length&&<p>Exchange Records లేవు.</p>}</section>}
      {active==='records' && <>
        <section style={panel}><h3>My Records</h3><p>Leads: {leads.length} · Follow-ups: {followups.length}</p><button onClick={loadData} disabled={busy} style={btn}>{busy?'Refreshing...':'Refresh Records'}</button></section>
        <section style={panel}><h3>నా Lead Records ({leads.length})</h3>{leads.map(leadCard)}{!leads.length&&<p>మీకు సంబంధించిన Leads లేవు.</p>}</section>
        <section style={panel}><h3>నా Follow-up Records ({followups.length})</h3>{followups.map(f=>{const lead=leads.find(x=>x.id===f.lead_id);const customer=lead?customerFor(lead):{};const phone=customer.mobile_number||'';return <div key={f.id} style={{padding:'10px 0',borderBottom:'1px solid #edf0f4'}}><b>{customer.full_name||'Customer'} · {lead?.lead_code||'Lead'}</b><div style={{fontSize:13,margin:'5px 0'}}>{new Date(f.scheduled_at).toLocaleString('en-IN')} · {f.status} · {f.followup_notes||f.customer_response||'—'}</div>{phone&&<div style={{display:'flex',gap:8}}><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></div>}</div>})}{!followups.length&&<p>Follow-ups లేవు.</p>}</section>
      </>}
      {busy && <p style={{color:'#667085'}}>దయచేసి వేచి ఉండండి…</p>}
          </main>
      </div>
    </div>
  </>;
}

export default function App() {
  const [session, setSession] = useState(null);
  const [employeeId, setEmployeeId] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [profileState, setProfileState] = useState({ loading: false, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "" });
  const dashboardFrame = useRef(null);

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
        setProfileState({ loading: false, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "" });
        return;
      }

      const email = (session.user.email || "").toLowerCase();
      if (session.user.id === ADMIN_AUTH_ID || email === ADMIN_EMAIL) {
        setProfileState({ loading: false, admin: true, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "" });
        return;
      }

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

      const permissionCodes = [...new Set(EMPLOYEE_MODULES.flatMap((item) => item.anyOf))];
      const permissionResults = await Promise.all(permissionCodes.map(async (permissionCode) => {
        const result = await supabase.rpc("has_permission", { required_permission: permissionCode });
        return { permissionCode, allowed: result.data === true && !result.error, error: !!result.error };
      }));
      if (cancelled) return;

      const permissions = {};
      permissionResults.forEach(({ permissionCode, allowed }) => { permissions[permissionCode] = allowed; });
      const permissionWarning = permissionResults.some((item) => item.error);
      const anyPermission = Object.values(permissions).some(Boolean);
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

    loadProfile();
    return () => { cancelled = true; };
  }, [session]);

  // Employee creation requests are accepted only in the Admin dashboard iframe.
  useEffect(() => {
    async function handleDashboardMessage(event) {
      if (event.origin !== window.location.origin) return;
      if (event.source !== dashboardFrame.current?.contentWindow) return;
      const request = event.data || {};
      if (request.type !== "DK_CREATE_EMPLOYEE") return;

      if (!session || !profileState.admin) {
        dashboardFrame.current?.contentWindow?.postMessage({ type: "DK_CREATE_EMPLOYEE_RESULT", requestId: request.requestId, success: false, error: "Admin అనుమతి అవసరం. మళ్లీ Admin Login చేయండి." }, window.location.origin);
        return;
      }

      try {
        const { data, error } = await supabase.functions.invoke("create-employee", { body: request.payload });
        dashboardFrame.current?.contentWindow?.postMessage({ type: "DK_CREATE_EMPLOYEE_RESULT", requestId: request.requestId, success: !error && data?.success === true, data: data || null, error: error?.message || data?.error || null }, window.location.origin);
      } catch (error) {
        dashboardFrame.current?.contentWindow?.postMessage({ type: "DK_CREATE_EMPLOYEE_RESULT", requestId: request.requestId, success: false, error: error instanceof Error ? error.message : "Request failed" }, window.location.origin);
      }
    }

    window.addEventListener("message", handleDashboardMessage);
    return () => window.removeEventListener("message", handleDashboardMessage);
  }, [session, profileState.admin]);

  // Keep the existing 15-minute inactivity logout behavior.
  useEffect(() => {
    if (!session) return;
    let inactivityTimer;
    const resetTimer = () => {
      clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(async () => {
        await supabase.auth.signOut();
        setPassword("");
        alert("15 నిమిషాలుగా ఎలాంటి Activity లేదు. భద్రత కోసం మీరు Logout అయ్యారు.");
      }, 15 * 60 * 1000);
    };
    const events = ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "click"];
    events.forEach((event) => window.addEventListener(event, resetTimer));
    const frameDocument = dashboardFrame.current?.contentDocument;
    if (frameDocument) events.forEach((event) => frameDocument.addEventListener(event, resetTimer));
    resetTimer();
    return () => {
      clearTimeout(inactivityTimer);
      events.forEach((event) => {
        window.removeEventListener(event, resetTimer);
        frameDocument?.removeEventListener(event, resetTimer);
      });
    };
  }, [session, profileState.admin]);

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

  async function handleLogout() {
    await supabase.auth.signOut();
    setPassword("");
  }

  if (session) {
    if (profileState.loading) return <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", fontFamily: "Noto Sans Telugu, Nirmala UI, Gautami, sans-serif" }}>మీ Account వివరాలు పరిశీలిస్తున్నాం...</div>;
    if (profileState.error) return <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f3f6fb", fontFamily: "Noto Sans Telugu, Nirmala UI, Gautami, sans-serif", padding: 20 }}><div style={{ background: "white", padding: 24, borderRadius: 14, maxWidth: 480 }}><h3>Login వివరాలు</h3><p>{profileState.error}</p><button onClick={handleLogout}>Logout</button></div></div>;
    if (profileState.admin) {
      return <>
        <div style={{ position: "fixed", top: 10, right: 10, zIndex: 99999, display: "flex", alignItems: "center", gap: 12, background: "white", padding: "8px 12px", borderRadius: 10, boxShadow: "0 2px 10px #0002" }}><span style={{ color: "#14213d", fontWeight: "bold" }}>Admin Logged In</span><button onClick={handleLogout}>Logout</button></div>
        <iframe ref={dashboardFrame} src="/digi-kart-dashboard.html" title="Digi Kart Admin Dashboard" style={{ position: "fixed", inset: 0, width: "100%", height: "100%", border: "none" }} />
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
