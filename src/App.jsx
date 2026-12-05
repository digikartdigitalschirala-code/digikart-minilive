import { useEffect, useState, useRef } from "react";
import { supabase } from "./supabase";
import "./App.css";

const ADMIN_AUTH_ID = "bcc12aef-2827-471c-a0fe-4bab52377ec1";
const ADMIN_EMAIL = "dkadmin1@digikart.local";

function formatRupees(value) { return '₹' + Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

function getTimeBasedGreeting() {
  const hour = new Date().getHours();
  if (hour >= 4 && hour < 12) return "శుభోదయం";
  if (hour >= 12 && hour < 17) return "శుభ మధ్యాహ్నం";
  if (hour >= 17 && hour < 21) return "శుభ సాయంత్రం";
  return "శుభరాత్రి";
}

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
          <h1 style={{ margin: "8px 0", fontSize: 25 }}>{getTimeBasedGreeting()}, {name} 👋</h1>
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
  const [active, setActive] = useState('leads');
  const [leads, setLeads] = useState([]);
  const [reopenRequests, setReopenRequests] = useState([]);
  const [customersById, setCustomersById] = useState({});
  const [followups, setFollowups] = useState([]);
  const [contactAttempts, setContactAttempts] = useState([]);
  const [attemptDrafts, setAttemptDrafts] = useState({});
  const [installations, setInstallations] = useState([]);
  const [exchanges, setExchanges] = useState([]);
  const [exchangeFollowupDrafts, setExchangeFollowupDrafts] = useState({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [adminQueries, setAdminQueries] = useState([]);
  const [incentiveRecords, setIncentiveRecords] = useState([]);
  const [incentiveAllocations, setIncentiveAllocations] = useState([]);
  const [correctionRequests, setCorrectionRequests] = useState([]);
  const [salesRecords, setSalesRecords] = useState([]);
  const [salesReportRange, setSalesReportRange] = useState('month');
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionDraft, setCorrectionDraft] = useState({module:'leads',record_ref:'',field_name:'',old_value:'',new_value:'',reason:''});
  const [querySubject, setQuerySubject] = useState('');
  const [queryMessage, setQueryMessage] = useState('');
  const [leadForm, setLeadForm] = useState({name:'', mobile:'', address:'', category:'TV', brand:'', details:'', source:'field_visit', expected:'', expectedTime:'', budget:'', priority:'medium', remarks:''});
  const [leadMobileChecked, setLeadMobileChecked] = useState(false);
  const [leadCustomerMatch, setLeadCustomerMatch] = useState(null);
  const [leadCustomerHistory, setLeadCustomerHistory] = useState(null);
  const [customerPopupOpen, setCustomerPopupOpen] = useState(false);
  const [customerPhotoFile, setCustomerPhotoFile] = useState(null);
  const [customerPhotoPreview, setCustomerPhotoPreview] = useState('');
  const [customerPhotoUploading, setCustomerPhotoUploading] = useState(false);
  const [customerPhotoStatus, setCustomerPhotoStatus] = useState('');
  const [leadMobileSearching, setLeadMobileSearching] = useState(false);
  const [followForm, setFollowForm] = useState({lead_id:'', scheduled_at:'', response:'', notes:''});
  const [rescheduleDrafts, setRescheduleDrafts] = useState({});
  const [selectedFollowupReport, setSelectedFollowupReport] = useState('all');
  const emptySaleItem = () => ({category:'TV', product:'', brand:'', model:'', quantity:1, unit_price:'', down_payment:'0', installation:false, serial:'', order_ref:'', contact:'', installation_address:'', remarks:'', exchange:false, old_product_name:'', old_brand_model:'', old_condition:'', old_description:'', old_received:false, exchange_due_at:''});
  const [saleLeadId, setSaleLeadId] = useState('');
  const [saleSearchMobile, setSaleSearchMobile] = useState('');
  const [saleLeadMatches, setSaleLeadMatches] = useState([]);
  const [saleLeadSearching, setSaleLeadSearching] = useState(false);
  const [saleLeadSelected, setSaleLeadSelected] = useState(null);
  const [saleItems, setSaleItems] = useState([emptySaleItem()]);
  const [saleSuccess, setSaleSuccess] = useState(null);
  const updateSaleItem = (index, patch) => setSaleItems(items => items.map((item, i) => i === index ? {...item, ...patch} : item));
  const addSaleItem = () => setSaleItems(items => [...items, emptySaleItem()]);
  const removeSaleItem = (index) => setSaleItems(items => items.length > 1 ? items.filter((_, i) => i !== index) : items);
  const employeeId = profile?.id;
  const canLeads = permissions?.['leads.view_assigned'] || permissions?.['leads.manage'];
  const canSales = permissions?.['sales.create_closing'] === true || permissions?.['sales.manage'] === true || permissions?.['employees.manage'] === true;
  const canInstall = permissions?.['installation.manage'] === true || permissions?.['employees.manage'] === true;
  const canExchange = canSales || permissions?.['reports.view_permitted'] === true;
  const canIncentives = permissions?.['incentives.view_permitted'] === true || permissions?.['employees.manage'] === true;

  useEffect(() => {
    const allowedTabs = [canLeads ? 'leads' : null, canLeads ? 'myleads' : null, canLeads ? 'followups' : null, canSales ? 'sales' : null, canInstall ? 'installations' : null, canExchange ? 'exchanges' : null, canIncentives ? 'incentives' : null, 'records'].filter(Boolean);
    if (!allowedTabs.includes(active)) setActive(allowedTabs[0]);
  }, [canLeads, canSales, canInstall, canIncentives, active]);

  async function loadData() {
    if (!employeeId) return;
    setBusy(true); setNotice('');
    const [l, f, contactResult, i, exchangeResult, reopenResult, queryResult, awaitCorrectionResult, salesResult] = await Promise.all([
      (canLeads || canSales) ? supabase.from('leads').select('id,lead_code,customer_id,product_category,product_brand_model,requirement_details,employee_remarks,status,priority,created_at,original_lead_owner_id,expected_purchase_date,approximate_budget,lead_source,customer:customers(id,full_name,mobile_number,address,photo_path)').order('created_at',{ascending:false}).limit(150) : Promise.resolve({data:[],error:null}),
      canLeads ? supabase.from('lead_followups').select('id,lead_id,scheduled_at,status,customer_response,followup_notes,task_assignee_id,created_by,created_at,completed_at').order('scheduled_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null}),
      canLeads ? supabase.from('lead_contact_attempts').select('id,lead_id,contact_method,contact_result,notes,attempted_at,performed_by').order('attempted_at',{ascending:false}).limit(500) : Promise.resolve({data:[],error:null}),
      canInstall ? supabase.from('installation_tasks').select('id,task_code,status,created_at,current_assignee_id,sale_item_id,item:sale_items(product_name,brand,model,detail:sale_installation_details(installation_address,customer_contact_number))').order('created_at',{ascending:false}).limit(100) : Promise.resolve({data:[],error:null}),
      canExchange ? supabase.from('exchange_records').select('id,exchange_code,sale_id,sale_item_id,customer_id,old_product_name,old_brand_model,old_product_condition,old_product_description,status,followup_due_at,current_assignee_id,received_at,received_by,created_at,customer:customers(full_name,mobile_number),item:sale_items(product_name,brand,model),sale:sales(sale_code)').order('created_at',{ascending:false}).limit(300) : Promise.resolve({data:[],error:null}),
      supabase.from('lead_reopen_requests').select('id,lead_id,status,requester_relation,new_cycle_lead_id,created_at').eq('requester_employee_id', employeeId).order('created_at',{ascending:false}).limit(100),
      supabase.from('employee_admin_queries').select('id,subject,message,status,admin_reply,created_at,replied_at').eq('employee_id', employeeId).order('created_at',{ascending:false}).limit(100),
      supabase.from('correction_requests').select('id,module,record_ref,field_name,old_value,new_value,reason,status,admin_note,created_at,reviewed_at').eq('requested_by', employeeId).order('created_at',{ascending:false}).limit(200),
      (canSales || canExchange) ? supabase.from('sales').select('id,sale_code,sale_date,status,customer_id,lead_id,sale_closer_id,entered_by,customer:customers(full_name,mobile_number),items:sale_items(id,product_name,product_category,quantity,unit_price)').order('sale_date',{ascending:false}).limit(500) : Promise.resolve({data:[],error:null})
    ]);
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
    let myAllocations = [];
    let myIncentives = [];
    if (canIncentives) {
      const allocationResult = await supabase.from('incentive_allocations')
        .select('id,incentive_record_id,employee_id,allocation_type,percentage,amount,created_at')
        .eq('employee_id', employeeId).order('created_at',{ascending:false}).limit(300);
      if (allocationResult.error) {
        setNotice('Incentive వివరాలు చదవలేకపోయాం: ' + allocationResult.error.message);
      } else {
        myAllocations = allocationResult.data || [];
        const recordIds = [...new Set(myAllocations.map(x=>x.incentive_record_id).filter(Boolean))];
        if (recordIds.length) {
          const incentiveResult = await supabase.from('incentive_records')
            .select('id,sale_item_id,rate_id,incentive_base,total_incentive,lead_owner_id,sale_closer_id,calculation_status,payment_status,calculated_at,reopen_incentive_mode,special_bonus_amount,item:sale_items(product_name,product_category,quantity,sale:sales(sale_code,sale_date))')
            .in('id', recordIds).order('calculated_at',{ascending:false});
          if (incentiveResult.error) setNotice('Incentive History చదవడంలో సమస్య: ' + incentiveResult.error.message);
          else myIncentives = incentiveResult.data || [];
        }
      }
    }
    const errors = [l.error,f.error,i.error,exchangeResult.error,reopenResult.error,queryResult.error,awaitCorrectionResult.error,salesResult.error].filter(Boolean);

    if (errors.length) setNotice('డేటాబేస్ చదవడంలో సమస్య: '+errors.map(x=>x.message).join(' | '));
    if (canLeads && contactResult.error) setNotice('Contact Attempts పట్టిక చదవలేకపోయాం. Demoలో V4 SQL అమలైందో చూడాలి: ' + contactResult.error.message);
    setLeads(l.data || []); setReopenRequests(reopenResult.data || []); setCustomersById(customerMap); setFollowups(f.data || []); setContactAttempts(contactResult.data || []); setInstallations(i.data || []); setExchanges(exchangeResult.data || []); setAdminQueries(queryResult.data || []); setCorrectionRequests(awaitCorrectionResult.data || []); setSalesRecords(salesResult.data || []); setIncentiveAllocations(myAllocations); setIncentiveRecords(myIncentives); setBusy(false);
  }
  useEffect(() => { loadData(); }, [employeeId]);

  function customerFor(lead) {
    const joined = Array.isArray(lead?.customer) ? (lead.customer[0] || {}) : (lead?.customer || {});
    return customersById[lead?.customer_id] || joined;
  }
  function phoneDigits(value) { return String(value || '').replace(/\D/g, ''); }
  function whatsappHref(value) {
    let number = phoneDigits(value);
    if (number.length === 10) number = '91' + number;
    return number ? `https://wa.me/${number}` : '#';
  }
  function leadFollowups(leadId) { return followups.filter(x => x.lead_id === leadId); }
  // Admin assignments are represented by follow-up rows created by Admin and assigned to this employee.
  const adminAssignedFollowups = followups.filter(f => f.task_assignee_id === employeeId && f.created_by && f.created_by !== employeeId);
  const adminAssignedLeadIds = new Set(adminAssignedFollowups.map(f => f.lead_id));
  const myOwnLeads = leads.filter(l => l.original_lead_owner_id === employeeId);
  const adminAssignedLeads = leads.filter(l => adminAssignedLeadIds.has(l.id) && l.original_lead_owner_id !== employeeId);
  const myOwnFollowups = followups.filter(f => {
    const lead = leads.find(l => l.id === f.lead_id);
    return lead?.original_lead_owner_id === employeeId && !adminAssignedFollowups.some(a => a.id === f.id);
  });
  function leadContactAttempts(leadId) { return contactAttempts.filter(x => x.lead_id === leadId); }
  function attemptDraft(leadId) { return attemptDrafts[leadId] || { method: 'call', result: '', notes: '' }; }
  function updateAttemptDraft(leadId, patch) { setAttemptDrafts(current => ({ ...current, [leadId]: { ...attemptDraft(leadId), ...patch } })); }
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

  function leadReopenRequest(leadId) { return reopenRequests.find(r => r.lead_id === leadId && r.status === 'pending'); }

  function closeCustomer360() {
    setCustomerPopupOpen(false);
  }

  async function openCustomer360FromLead(lead) {
    let customer = customerFor(lead) || {};
    const customerId = customer.id || lead?.customer_id || null;
    let mobile = customer.mobile_number || '';

    // Always open the profile shell first; a missing joined relation must not silently block the click.
    setLeadCustomerHistory(null);
    setLeadCustomerMatch({
      id: customerId,
      full_name: customer.full_name || '',
      mobile_number: mobile,
      address: customer.address || '',
      photo_path: customer.photo_path || ''
    });
    setLeadForm(current => ({
      ...current,
      name: customer.full_name || '',
      mobile,
      address: customer.address || ''
    }));
    setLeadMobileChecked(true);
    setCustomerPhotoFile(null);
    setCustomerPhotoStatus('');
    setCustomerPhotoPreview(customer.photo_signed_url || '');
    setCustomerPopupOpen(true);
    setNotice('');

    try {
      // Recover customer details by the lead's FK when the nested join/cache is missing.
      if ((!customer.id || !mobile) && customerId) {
        const { data, error } = await supabase
          .from('customers')
          .select('id,full_name,mobile_number,address,photo_path')
          .eq('id', customerId)
          .maybeSingle();
        if (error) throw error;
        if (data) customer = { ...customer, ...data };
        mobile = customer.mobile_number || mobile;
      }

      if (!customerId || !mobile) {
        setNotice('Customer Profile తెరుచుకుంది. కానీ Customer ID / Mobile Number వివరాలు అందుబాటులో లేవు.');
        setLeadCustomerMatch({
          id: customerId,
          full_name: customer.full_name || '',
          mobile_number: mobile,
          address: customer.address || '',
          photo_path: customer.photo_path || ''
        });
        setLeadForm(current => ({...current, name: customer.full_name || '', mobile, address: customer.address || ''}));
        return;
      }

      const { data: customerPhotoData } = customer.photo_path
        ? await supabase.storage.from('customer-photos').createSignedUrl(customer.photo_path, 3600)
        : { data: null };
      const signedUrl = customerPhotoData?.signedUrl || customer.photo_signed_url || '';
      setLeadCustomerMatch({
        id: customer.id || customerId,
        full_name: customer.full_name || '',
        mobile_number: mobile,
        address: customer.address || '',
        photo_path: customer.photo_path || ''
      });
      setLeadForm(current => ({...current, name: customer.full_name || '', mobile, address: customer.address || ''}));
      setCustomerPhotoPreview(signedUrl);

      const { data, error } = await supabase.rpc('dk_search_customer_lead_history', { p_mobile_number: mobile });
      if (error) throw error;
      setLeadCustomerHistory(data || null);
    } catch (err) {
      setLeadCustomerHistory(null);
      setNotice('Customer Profile తెరుచుకుంది, కానీ History చదవలేకపోయాం: ' + (err.message || 'Unknown error'));
    }
  }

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
    const status = String(lead.status || 'new').replaceAll('_',' ');
    const priorityColor = lead.priority === 'high' ? '#b42318' : lead.priority === 'low' ? '#64748b' : '#9a6700';
    return <article key={lead.id} style={{border:'1px solid #e2e8f0',borderRadius:18,padding:18,marginTop:14,background:'linear-gradient(145deg,#ffffff 0%,#f9fbff 100%)',boxShadow:'0 5px 18px rgba(15,35,75,.06)',minWidth:0}}>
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
        <div style={{padding:11,borderRadius:12,background:'#f1f5fb'}}><div style={{fontSize:11,color:'#64748b'}}>CONTACT ATTEMPTS</div><div style={{fontSize:14,fontWeight:750,color:'#1d2939',marginTop:4}}>{attempts} completed</div></div>
      </div>
      {(lead.requirement_details || lead.employee_remarks) && <div style={{marginTop:12,padding:'10px 12px',borderLeft:'3px solid #d1a64e',background:'#fffaf0',borderRadius:8,fontSize:13,color:'#475467'}}>{lead.requirement_details && <div><b>Requirement:</b> {lead.requirement_details}</div>}{lead.employee_remarks && <div><b>Remarks:</b> {lead.employee_remarks}</div>}</div>}
      <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center',marginTop:14}}>
        {phone && <><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c',borderRadius:9}}>☎ Call Customer</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e',borderRadius:9}}>WhatsApp</a></>}
        {['converted','closed','sold'].includes(String(lead.status||'').toLowerCase()) && (leadReopenRequest(lead.id) ? <span style={{...btn,background:'#fff4d6',color:'#8a5a00'}}>Reopen Approval Pending</span> : <button type="button" disabled={busy} onClick={()=>requestLeadReopen(lead)} style={{...btn,background:'#6b46c1',borderRadius:9}}>Request Reopen</button>)}
        <span style={{marginLeft:'auto',fontSize:11,color:ageHours<168?'#9a6700':'#667085',fontWeight:700}}>{ageHours<168?`${Math.ceil(168-ageHours)}h protection left`:'168h protection completed'}</span>
      </div>
      <details style={{marginTop:14,border:'1px solid #e6ebf2',borderRadius:12,background:'#fbfcfe',padding:12}}>
        <summary style={{cursor:'pointer',fontWeight:800,color:'#173b70',fontSize:13}}>＋ Record Call / WhatsApp Attempt</summary>
        <div style={{fontSize:12,color:'#64748b',marginTop:7}}>నిజంగా చేసిన Customer Contact వివరాలు నమోదు చేయండి.</div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:9,marginTop:10}}>
          <div>{label('Contact Type')}<select value={draft.method} onChange={e=>updateAttemptDraft(lead.id,{method:e.target.value,result:''})} style={field}><option value='call'>Phone Call</option><option value='whatsapp'>WhatsApp</option></select></div>
          <div>{label('Customer Result')}<select required value={draft.result} onChange={e=>updateAttemptDraft(lead.id,{result:e.target.value})} style={field}><option value=''>Result ఎంచుకోండి</option>{resultOptions.map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
          <div>{label('Notes')}<input value={draft.notes} onChange={e=>updateAttemptDraft(lead.id,{notes:e.target.value})} style={field} placeholder='మాట్లాడిన వివరాలు'/></div>
        </div>
        <button type='button' disabled={busy || !draft.result} onClick={()=>createContactAttempt(lead.id)} style={{...btn,marginTop:10}}>Save Contact Attempt</button>
      </details>
      {actualAttempts.length>0 && <details style={{marginTop:9}}><summary style={{cursor:'pointer',fontSize:13,fontWeight:750,color:'#344767'}}>Contact History ({actualAttempts.length})</summary>{actualAttempts.map(a=><div key={a.id} style={{padding:'7px 0',borderBottom:'1px solid #edf0f4',fontSize:12}}>{new Date(a.attempted_at).toLocaleString('en-IN')} · {a.contact_method==='call'?'Phone Call':'WhatsApp'} · {a.contact_result.replaceAll('_',' ')} · {a.notes || ''}</div>)}</details>}
      {history.length>0 && <details style={{marginTop:9}}><summary style={{cursor:'pointer',fontSize:13,fontWeight:750,color:'#344767'}}>Scheduled Follow-up History ({history.length})</summary>{history.map(h=><div key={h.id} style={{padding:'7px 0',borderBottom:'1px solid #edf0f4',fontSize:12}}>{new Date(h.scheduled_at).toLocaleString('en-IN')} · {h.status} · {h.customer_response || ''} · {h.followup_notes || ''}</div>)}</details>}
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
        photo_path: row?.photo_path || ''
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
        setLeadForm(current => ({...current, name: match.full_name || current.name, address: match.address || current.address, mobile}));
        setNotice(`పాత Customer దొరికారు: ${match.full_name || 'పేరు లేదు'}. Lead History పరిశీలించి సరైన Category ఎంచుకోండి.`);
      } else {
        setLeadForm(current => ({...current, mobile}));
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

  async function createLead(e) {
    e.preventDefault();
    if (!leadMobileChecked) { setNotice('ముందుగా Mobile Number Search చేయండి.'); return; }
    if (leadForm.expected && !leadForm.expectedTime) { setNotice('Expected Purchase Date ఇచ్చినప్పుడు Time కూడా తప్పనిసరిగా ఎంచుకోండి.'); return; }
    setBusy(true); setNotice('');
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
      const rpcResult = Array.isArray(data) ? (data[0] || {}) : (data || {});
      let autoFollowupMessage = '';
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
      setLeadForm({name:'',mobile:'',address:'',category:'TV',brand:'',details:'',source:'field_visit',expected:'',expectedTime:'',budget:'',priority:'medium',remarks:''});
      setLeadMobileChecked(false); setLeadCustomerMatch(null); setLeadCustomerHistory(null); closeCustomer360(); setCustomerPhotoFile(null); setCustomerPhotoPreview('');
      setNotice(`Lead ${rpcResult.lead_code || ''} విజయవంతంగా నమోదు అయింది.${rpcResult.customer_reused ? ' పాత Customer Recordనే ఉపయోగించాం.' : ' కొత్త Customer Record సృష్టించాం.'}${autoFollowupMessage}`); await loadData();
    } catch(err) {
      const message = err.message || 'Unknown error';
      if (message.includes('DUPLICATE_LEAD')) setNotice('ఈ Mobile Number + Product Categoryకు ఇప్పటికే Active Lead ఉంది. క్రింది Customer Lead Historyలో పాత Lead‌ను చూడండి.');
      else if (message.includes('ADMIN_APPROVAL_REQUIRED')) setNotice('ఈ Customer Lead‌ను మళ్లీ ప్రారంభించడానికి Admin Approval అవసరం. పాత Leadపై Request Reopen ఉపయోగించండి.');
      else setNotice('Lead సేవ్ కాలేదు: ' + message);
    }
    finally { setBusy(false); }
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
    else { setNotice('Follow-up కొత్త తేదీ మరియు సమయానికి Reschedule అయింది.'); setRescheduleDrafts(v=>({...v,[item.id]:''})); }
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

  async function searchSaleLeadByMobile() {
    const mobile = phoneDigits(saleSearchMobile);
    if (mobile.length !== 10) { setNotice('దయచేసి సరైన 10 అంకెల Customer Mobile Number ఇవ్వండి.'); return; }
    setSaleLeadSearching(true); setSaleLeadMatches([]); setSaleLeadId(''); setSaleLeadSelected(null); setNotice('');
    try {
      const { data, error } = await supabase
        .from('leads')
        .select('id,lead_code,customer_id,product_category,product_brand_model,status,created_at,original_lead_owner_id,customer:customers!inner(id,full_name,mobile_number,address)')
        .in('customer.mobile_number', [mobile, '91' + mobile, '+91' + mobile])
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      const matches = (data || []).filter(row => phoneDigits(row.customer?.mobile_number) === mobile);
      setSaleLeadMatches(matches);
      if (!matches.length) setNotice('ఈ Mobile Numberకు Leads కనబడలేదు. సరైన Numberతో మళ్లీ Search చేయండి.');
    } catch (err) {
      setNotice('Lead Search చేయలేకపోయాం: ' + (err.message || 'Unknown error'));
    } finally { setSaleLeadSearching(false); }
  }

  function chooseSaleLead(lead) {
    setSaleLeadId(lead.id);
    setSaleLeadSelected(lead);
    const category = lead.product_category || 'TV';
    setSaleItems(items => items.map((item,index)=>index===0 ? {...item,category,product:lead.product_brand_model || item.product} : item));
    setNotice('');
  }

  function saleLineTotal(sale) {
    const rows = Array.isArray(sale.items) ? sale.items : [];
    return rows.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unit_price || 0), 0);
  }

  async function requestSaleUndo(sale) {
    if (!sale?.id || !sale?.sale_code) return;
    const reason = window.prompt(`Sale ${sale.sale_code} ను Undo చేయమని Admin‌కు Request పంపడానికి కారణం నమోదు చేయండి:`);
    if (reason === null) return;
    if (!reason.trim()) { setNotice('Undo Request కారణం తప్పనిసరి.'); return; }
    setBusy(true); setNotice('');
    try {
      const { error } = await supabase.from('correction_requests').insert({
        module: 'sales_undo', record_ref: sale.sale_code, field_name: 'Sale Status',
        old_value: sale.status || 'completed', new_value: 'cancelled',
        reason: reason.trim(), requested_by: employeeId, status: 'pending'
      });
      if (error) throw error;
      setNotice(`Sale ${sale.sale_code} Undo Request Admin‌కు పంపబడింది. Approval వచ్చే వరకు Sale మరియు దాని లెక్కలు మారవు.`);
      await loadData();
    } catch (err) {
      setNotice('Undo Request పంపలేకపోయాం: ' + (err.message || 'Unknown error'));
    } finally { setBusy(false); }
  }

  async function createSale(e) {
    e.preventDefault();
    if (!saleLeadId || !saleLeadSelected) { setNotice('Sale Entry ముందు Customer Mobile Number Search చేసి సరైన Lead ఎంచుకోండి.'); return; }
    setBusy(true); setNotice(''); setSaleSuccess(null);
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
      const customerMobile = saleSearchMobile || saleLeadSelected.customer?.mobile_number || '';
      const { data, error } = await supabase.rpc('dk_create_sale_multi', {
        p_lead_id: chosenLead.id, p_remarks: null, p_items: items
      });
      if (error) throw error;

      // Read the employee's actual allocated incentive for this saved sale. Never estimate it in the UI.
      let employeeIncentive = 0;
      let incentiveStatus = 'ఇంకా Incentive Record తయారు కాలేదు';
      let saleCode = data?.sale_code || '';
      if (saleCode) {
        const saleLookup = await supabase.from('sales').select('id,sale_code').eq('sale_code', saleCode).maybeSingle();
        if (!saleLookup.error && saleLookup.data?.id) {
          const itemLookup = await supabase.from('sale_items').select('id').eq('sale_id', saleLookup.data.id);
          const itemIds = (itemLookup.data || []).map(x => x.id);
          if (itemIds.length) {
            const recordLookup = await supabase.from('incentive_records').select('id,calculation_status,payment_status').in('sale_item_id', itemIds);
            const recordIds = (recordLookup.data || []).map(x => x.id);
            if (recordIds.length) {
              const allocationLookup = await supabase.from('incentive_allocations').select('amount,incentive_record_id').eq('employee_id', employeeId).in('incentive_record_id', recordIds);
              employeeIncentive = (allocationLookup.data || []).reduce((sum, row) => sum + Number(row.amount || 0), 0);
              const statuses = recordLookup.data || [];
              incentiveStatus = statuses.some(x => x.calculation_status === 'pending_approval') ? 'Admin Approval Pending' : statuses.some(x => x.payment_status === 'paid') ? 'Paid' : statuses.some(x => x.calculation_status === 'approved') ? 'Approved · Payment Pending' : 'Incentive status update అవుతోంది';
            }
          }
        }
      }
      const resultItems = Array.isArray(data?.items) ? data.items : [];
      const installCount = resultItems.filter(x => x.installation_task_created).length;
      const exchangeCount = resultItems.filter(x => x.exchange_status === 'pending').length;
      const receivedCount = resultItems.filter(x => x.exchange_status === 'received').length;
      setSaleSuccess({ saleCode, mobile: customerMobile, customerName: saleLeadSelected.customer?.full_name || 'Customer', productCount: items.length, incentive: employeeIncentive, incentiveStatus, installCount, exchangeCount, receivedCount, createdAt: new Date().toLocaleString('en-IN') });
      setNotice('');
      setSaleLeadId(''); setSaleLeadSelected(null); setSaleLeadMatches([]); setSaleItems([emptySaleItem()]);
      await loadData();
    } catch(err) {
      setNotice('❌ SALE SAVE FAILED: ' + (err.message || 'Unknown error'));
    } finally { setBusy(false); }
  }

  const field = {width:'100%',padding:11,border:'1px solid #ccd4e0',borderRadius:8,boxSizing:'border-box',fontSize:14};
  const btn = {padding:'11px 16px',border:0,borderRadius:8,background:'#e87518',color:'#fff',fontWeight:700,cursor:'pointer'};
  const panel = {background:'#fff',border:'1px solid #e5eaf2',borderRadius:13,padding:18,marginBottom:14};
  const label = (s) => <label style={{display:'block',fontSize:13,fontWeight:700,marginBottom:6,color:'#344054'}}>{s}</label>;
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
      .dk-kpi{background:#fff;border:1px solid #e0e8f8;border-radius:15px;padding:16px;box-shadow:0 5px 15px #17396b0c}
      .dk-panel{background:#fff!important;border:1px solid #e1e9f7!important;border-radius:16px!important;padding:20px!important;box-shadow:0 6px 20px #18365e0c!important}
      .dk-shell input,.dk-shell select,.dk-shell textarea{border-color:#d6dfef!important;border-radius:9px!important}
      .dk-shell button{transition:filter .15s,transform .15s}.dk-shell button:hover{filter:brightness(1.04)}
      .dk-mobile-nav{display:none;background:#fff;border-bottom:1px solid #dce5f5;padding:8px 10px;gap:6px;overflow-x:auto;white-space:nowrap;scrollbar-width:thin;position:sticky;top:0;z-index:20}
      .dk-mobile-nav button{flex:0 0 auto;display:flex;align-items:center;gap:7px;border:0;border-radius:12px;padding:10px 12px;background:#edf3ff;color:#17366f;font:600 13px 'Noto Sans Telugu','Nirmala UI',sans-serif}
      .dk-mobile-nav button.active{background:linear-gradient(100deg,#0878ff,#2866df);color:#fff;box-shadow:0 4px 12px #1454a633}
      .dk-mobile-nav::-webkit-scrollbar{height:3px}.dk-mobile-nav::-webkit-scrollbar-thumb{background:#b8c9e8;border-radius:5px}
      @media(max-width:850px){.dk-side{display:none}.dk-mobile-nav{display:flex}.dk-content-tabs{display:none!important}.dk-content{padding:14px}.dk-top{padding:0 14px}}
      @media(max-width:560px){.dk-avatar{width:42px;height:42px}.dk-content{padding:10px}.dk-welcome{padding:18px}.dk-top{height:58px}.dk-top> b{font-size:12px}.dk-top button{padding:8px 10px!important}.dk-mobile-nav button{padding:9px 11px;font-size:12px}.dk-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.dk-kpi{padding:13px}.dk-welcome{font-size:14px}.dk-content h2{font-size:20px!important}}
    `}</style>
    <div className="dk-shell">
      <aside className="dk-side">
        <div className="dk-brand">🔷 Digi Kart Digitals <span style={{display:'block',fontSize:11,fontWeight:500,opacity:.8}}>Lead & Sales Management</span></div>
        <div className="dk-person"><div className="dk-avatar">{String(profile?.full_name||'E').split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase()}</div><div className="dk-person-meta"><b>{profile?.full_name||'Employee'}</b><div style={{fontSize:12,opacity:.8}}>{profile?.role||'Employee'}</div><div style={{fontSize:11,opacity:.7}}>ID: {profile?.employee_code||'—'}</div></div></div>
        {[['leads','＋','New Lead',canLeads],['followups','▣','Follow-ups',canLeads],['sales','🛒','Sale Entry',canSales],['exchanges','↻','Exchange Follow-ups',canExchange],['installations','⚒','Service & Installation',canInstall],['myleads','▤','My Leads',canLeads],['incentives','₹','My Incentives',canIncentives],['records','▱','My Records',true],['queries','✉','Request to Admin',true]].filter(x=>x[3]).map(([key,ic,title])=><button key={key} className={'dk-nav '+(active===key?'active':'')} onClick={()=>setActive(key)}><span style={{fontSize:18}}>{ic}</span><span className="dk-nav-label">{title}</span></button>)}
        <button className="dk-nav" onClick={onLogout}><span>↪</span><span className="dk-nav-label">Logout</span></button>
      </aside>
      <div className="dk-main">
        <header className="dk-top"><b style={{color:'#17366f'}}>EMPLOYEE WORKSPACE</b><div style={{display:'flex',alignItems:'center',gap:14}}><span style={{fontSize:13,color:'#65738d'}}>{profile?.full_name||'Employee'}</span><button type="button" onClick={()=>setCorrectionOpen(true)} style={{...btn,padding:'8px 11px',background:'#7c3aed'}}>✎ Correction Center</button><button onClick={onLogout} style={{...btn,background:'#eaf0fc',color:'#16356c',padding:'9px 14px'}}>Logout</button></div></header>
        <nav className="dk-mobile-nav" aria-label="Employee navigation">{[['leads','⌂','Home',canLeads],['leads','＋','New Lead',canLeads],['followups','▣','Follow-ups',canLeads],['sales','🛒','Sale Entry',canSales],['exchanges','↻','Exchange',canExchange],['installations','⚒','Service',canInstall],['myleads','▤','My Leads',canLeads],['incentives','₹','Incentives',canIncentives],['records','▱','My Records',true],['queries','✉','Request to Admin',true]].filter(x=>x[3]).map(([key,ic,title],index)=><button type="button" key={`${key}-${title}`} className={(active===key && !(title==='Home' && active!=='leads')?'active':'')} onClick={()=>setActive(key)}><span>{ic}</span><span>{title}</span></button>)}</nav>
        <main className="dk-content">
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}><div><div style={{fontSize:12,fontWeight:800,color:'#5373a8'}}>DIGI KART DIGITALS · EMPLOYEE PORTAL</div><h2 style={{margin:'5px 0 0',fontSize:25}}>{getTimeBasedGreeting()}, {profile?.full_name||'Employee'} 👋</h2></div><div style={{fontSize:13,color:'#687995'}}>{new Date().toLocaleDateString('en-IN',{weekday:'short',day:'2-digit',month:'short',year:'numeric'})}</div></div>
          <section className="dk-welcome"><div style={{fontSize:25,fontWeight:800}}>ఈరోజు మీ లక్ష్యాలను సాధిద్దాం!</div><div style={{marginTop:8,opacity:.9}}>Generate Leads · Follow-up · Close Sales · Serve Customers</div></section>
          <div className="dk-kpis">
            <button type="button" className="dk-kpi" onClick={()=>setActive('myleads')} style={{cursor:'pointer',border:'1px solid #dbe5f3',textAlign:'center'}} title="Open My Leads"><div style={{color:'#71809b',fontSize:13}}>My Leads</div><b style={{fontSize:27}}>{myOwnLeads.length}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW RECORDS ↗</div></button>
            <button type="button" className="dk-kpi" onClick={()=>setActive('followups')} style={{cursor:'pointer',border:'1px solid #dbe5f3',textAlign:'center'}} title="Open Follow-up Records"><div style={{color:'#71809b',fontSize:13}}>My Follow-ups</div><b style={{fontSize:27}}>{followups.length}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW FOLLOW-UPS ↗</div></button>
            <button type="button" className="dk-kpi" onClick={()=>setActive('installations')} disabled={!canInstall} style={{cursor:canInstall?'pointer':'not-allowed',border:'1px solid #dbe5f3',textAlign:'center',opacity:canInstall?1:.55}} title="Open Pending Installations"><div style={{color:'#71809b',fontSize:13}}>Pending Installations</div><b style={{fontSize:27}}>{installations.filter(x=>x.status!=='completed').length}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW TASKS ↗</div></button>
            <button type="button" className="dk-kpi" onClick={()=>setActive('exchanges')} disabled={!canExchange} style={{cursor:canExchange?'pointer':'not-allowed',border:'1px solid #dbe5f3',textAlign:'center',opacity:canExchange?1:.55}} title="Open Pending Exchanges"><div style={{color:'#71809b',fontSize:13}}>Pending Exchanges</div><b style={{fontSize:27}}>{exchanges.filter(x=>x.status==='pending').length}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW EXCHANGES ↗</div></button>
            <button type="button" className="dk-kpi" onClick={()=>setActive('incentives')} disabled={!canIncentives} style={{cursor:canIncentives?'pointer':'not-allowed',border:'1px solid #dbe5f3',textAlign:'center',opacity:canIncentives?1:.55}} title="Open My Incentives"><div style={{color:'#71809b',fontSize:13}}>My Incentives</div><b style={{fontSize:27}}>₹{incentiveAllocations.reduce((s,x)=>s+Number(x.amount||0),0).toLocaleString('en-IN')}</b><div style={{fontSize:10,color:'#24539a',fontWeight:800,marginTop:3}}>VIEW INCENTIVES ↗</div></button>
          </div>
          <nav className="dk-content-tabs" style={{display:'flex',gap:8,flexWrap:'wrap',marginBottom:16}}>{[['leads','New Lead',canLeads],['followups','Follow-ups',canLeads],['sales','Sale Entry',canSales],['installations','Installations',canInstall],['exchanges','Exchange Follow-ups',canExchange],['myleads','My Leads',canLeads],['incentives','My Incentives',canIncentives],['records','My Records',true]].filter(([, , allowed])=>allowed).map(([k,t])=><button key={k} onClick={()=>setActive(k)} style={{...btn,background:active===k?'#0b3b89':'#e4ecfb',color:active===k?'white':'#243d68'}}>{t}</button>)}</nav>
      {notice && <div role="status" style={{...panel,background:'#fff8e8',borderColor:'#f0d49b',lineHeight:1.5}}>{notice}</div>}
      {active==='leads' && canLeads && <>
        <form onSubmit={createLead} style={panel}><h3>కొత్త Lead నమోదు</h3>
        <div style={{display:'grid',gridTemplateColumns:'minmax(180px,1fr) auto',gap:10,alignItems:'end',marginBottom:14}}>
          <div>{label('ముందుగా Mobile Number Search చేయండి *')}<input required inputMode="numeric" pattern="[0-9]{10}" maxLength={10} value={leadForm.mobile} onChange={e=>{setLeadForm({...leadForm,mobile:e.target.value.replace(/\D/g,'').slice(0,10)});setLeadMobileChecked(false);setLeadCustomerMatch(null);setLeadCustomerHistory(null);}} style={field} placeholder="10 అంకెల Mobile Number"/></div>
          <button type="button" disabled={leadMobileSearching || busy} onClick={searchLeadCustomer} style={{...btn,background:'#174b91',minHeight:42}}>{leadMobileSearching?'Searching...':'Search Customer'}</button>
        </div>
        {leadMobileChecked && <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap',padding:13,borderRadius:12,marginBottom:14,background:leadCustomerMatch?'#edf8f1':'#eef5ff',border:`1px solid ${leadCustomerMatch?'#b8dfc5':'#c8d9f2'}`}}>
          <div style={{display:'flex',alignItems:'center',gap:12}}>
            {customerPhotoPreview ? <img src={customerPhotoPreview} alt="Customer" style={{width:54,height:54,borderRadius:'50%',objectFit:'cover',border:'2px solid #d7b66d'}}/> : <div style={{width:54,height:54,borderRadius:'50%',background:'#102d61',color:'#f4d58a',display:'grid',placeItems:'center',fontSize:22,fontWeight:800}}>👤</div>}
            <div><b>{leadCustomerMatch ? 'Existing Customer Found' : 'New Customer'}</b><div style={{fontSize:13}}>{leadCustomerMatch?.full_name || leadForm.name || 'కొత్త Customer'} · {leadForm.mobile}</div><div style={{fontSize:12,color:'#667085'}}>{leadCustomerMatch?.address || 'Customer details నమోదు చేయండి'}</div></div>
          </div>
          <button type="button" onClick={()=>setCustomerPopupOpen(true)} style={{...btn,background:'#102d61',color:'#fff'}}>View Customer 360°</button>
        </div>}
        
        <fieldset disabled={!leadMobileChecked || busy} style={{border:0,padding:0,margin:0,minWidth:0,opacity:leadMobileChecked?1:.55}}><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(210px,1fr))',gap:12}}>
          <div>{label('Customer Name *')}<input required value={leadForm.name} onChange={e=>setLeadForm({...leadForm,name:e.target.value})} style={field} readOnly={!!leadCustomerMatch}/></div>
          <div>{label('Mobile Number')}<input value={leadForm.mobile} readOnly style={field}/></div>
          <div>{label('Address / Area')}<input value={leadForm.address} onChange={e=>setLeadForm({...leadForm,address:e.target.value})} style={field} readOnly={!!leadCustomerMatch}/></div>
          <div>{label('Product Category *')}<select value={leadForm.category} onChange={e=>setLeadForm({...leadForm,category:e.target.value})} style={field}>{['TV','AC','Refrigerator','Washing Machine','Cooler','Fan','Other'].map(x=><option key={x}>{x}</option>)}</select></div>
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
        const buckets = {
          own: { overdue: myOwnFollowups.filter(f=>followupBucket(f)==='overdue'), today: myOwnFollowups.filter(f=>followupBucket(f)==='today'), upcoming: myOwnFollowups.filter(f=>followupBucket(f)==='upcoming'), completed: myOwnFollowups.filter(f=>followupBucket(f)==='completed') },
          assigned: { overdue: adminAssignedFollowups.filter(f=>followupBucket(f)==='overdue'), today: adminAssignedFollowups.filter(f=>followupBucket(f)==='today'), upcoming: adminAssignedFollowups.filter(f=>followupBucket(f)==='upcoming'), completed: adminAssignedFollowups.filter(f=>followupBucket(f)==='completed') }
        };
        const ownAll = Object.values(buckets.own).flat();
        const assignedAll = Object.values(buckets.assigned).flat();
        const totals = { overdue: ownAll.filter(f=>followupBucket(f)==='overdue').length + assignedAll.filter(f=>followupBucket(f)==='overdue').length, today: ownAll.filter(f=>followupBucket(f)==='today').length + assignedAll.filter(f=>followupBucket(f)==='today').length, upcoming: ownAll.filter(f=>followupBucket(f)==='upcoming').length + assignedAll.filter(f=>followupBucket(f)==='upcoming').length, completed: ownAll.filter(f=>followupBucket(f)==='completed').length + assignedAll.filter(f=>followupBucket(f)==='completed').length };
        const ordered = [...ownAll,...assignedAll];
        const renderFollowup = f => {
          const lead = leads.find(x=>x.id===f.lead_id);
          const customer = lead ? customerFor(lead) : {};
          const phone = customer.mobile_number || '';
          const bucket = followupBucket(f);
          const overdue = bucket==='overdue';
          const accent = overdue ? '#b42318' : bucket==='today' ? '#b7791f' : bucket==='completed' ? '#16803c' : '#24539a';
          const draft = rescheduleDrafts[f.id] || '';
          const actualAttempts = lead ? leadContactAttempts(lead.id) : [];
          const attemptDraftValue = lead ? attemptDraft(lead.id) : { method: 'call', result: '', notes: '' };
          const attemptResultOptions = attemptDraftValue.method === 'call'
            ? [['connected','Connected'],['not_answered','Not Answered'],['busy','Busy'],['switched_off','Switched Off'],['call_later','Customer Asked to Call Later'],['not_interested','Not Interested']]
            : [['whatsapp_replied','WhatsApp Replied'],['no_reply','No Reply']];
          const scheduledHistory = lead ? leadFollowups(lead.id) : [f];
          return <article key={f.id} style={{background:'#fff',border:`1px solid ${overdue?'#f2b8b8':'#e1e8f2'}`,borderLeft:`5px solid ${accent}`,borderRadius:15,padding:15,marginTop:11,boxShadow:overdue?'0 5px 20px #b4231818':'0 3px 12px #102d610a'}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:10,flexWrap:'wrap'}}>
              <div><div style={{fontWeight:850,fontSize:16,color:'#142d58'}}>{customer.full_name||'Customer'} · {lead?.lead_code||'Lead'}</div><div style={{fontSize:13,color:'#667085',marginTop:4}}>{lead?.product_category||'Product'} · {phone||'Mobile unavailable'}</div></div>
              <span className={overdue?'dk-overdue-pulse':''} style={{fontSize:11,fontWeight:900,letterSpacing:.5,color:overdue?'#fff':accent,background:overdue?'#b42318':bucket==='today'?'#fff4db':bucket==='completed'?'#e8f7ee':'#edf3ff',padding:'7px 10px',borderRadius:999}}>{overdue?'● OVERDUE':bucket==='today'?'TODAY':bucket==='completed'?'COMPLETED':'UPCOMING'}</span>
            </div>
            <div style={{display:'flex',gap:12,flexWrap:'wrap',fontSize:13,color:'#475467',marginTop:10}}>
              <span>🗓 {new Date(f.scheduled_at).toLocaleDateString('en-IN')}</span><b style={{color:accent}}>⏰ {new Date(f.scheduled_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}</b>
              {overdue&&<b style={{color:'#b42318'}}>Time Missed · Action Required</b>}
            </div>
            {(f.followup_notes||f.customer_response)&&<div style={{fontSize:13,color:'#667085',marginTop:8,whiteSpace:'pre-wrap'}}>{f.customer_response||''}{f.followup_notes?` · ${f.followup_notes}`:''}</div>}
            <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:12,alignItems:'center'}}>
              {phone&&<><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call Now</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></>}
              {f.status!=='completed'&&<button type="button" disabled={busy} onClick={()=>updateFollowupStatus(f.id,'completed')} style={{...btn,background:'#176b43'}}>Mark Completed</button>}
            </div>
            {f.status!=='completed'&&<div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:11,alignItems:'center',paddingTop:10,borderTop:'1px solid #edf0f4'}}>
              <input type="datetime-local" value={draft} onChange={e=>setRescheduleDrafts(v=>({...v,[f.id]:e.target.value}))} style={{...field,maxWidth:260}} aria-label="Reschedule date and time"/>
              <button type="button" disabled={busy||!draft} onClick={()=>rescheduleFollowup(f)} style={{...btn,background:'#244f91'}}>Reschedule</button>
            </div>}
            {lead && <details style={{marginTop:12,border:'1px solid #e6ebf2',borderRadius:12,background:'#fbfcfe',padding:12}}>
              <summary style={{cursor:'pointer',fontWeight:800,color:'#173b70',fontSize:13}}>＋ Record Call / WhatsApp Attempt</summary>
              <div style={{fontSize:12,color:'#64748b',marginTop:7}}>నిజంగా చేసిన Customer Contact వివరాలు నమోదు చేయండి.</div>
              <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:9,marginTop:10}}>
                <div>{label('Contact Type')}<select value={attemptDraftValue.method} onChange={e=>updateAttemptDraft(lead.id,{method:e.target.value,result:''})} style={field}><option value='call'>Phone Call</option><option value='whatsapp'>WhatsApp</option></select></div>
                <div>{label('Customer Result')}<select required value={attemptDraftValue.result} onChange={e=>updateAttemptDraft(lead.id,{result:e.target.value})} style={field}><option value=''>Result ఎంచుకోండి</option>{attemptResultOptions.map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></div>
                <div>{label('Notes')}<input value={attemptDraftValue.notes} onChange={e=>updateAttemptDraft(lead.id,{notes:e.target.value})} style={field} placeholder='మాట్లాడిన వివరాలు'/></div>
              </div>
              <button type='button' disabled={busy || !attemptDraftValue.result} onClick={()=>createContactAttempt(lead.id)} style={{...btn,marginTop:10}}>Save Contact Attempt</button>
            </details>}
            {actualAttempts.length>0 && <details style={{marginTop:9}}><summary style={{cursor:'pointer',fontSize:13,fontWeight:750,color:'#344767'}}>Contact History ({actualAttempts.length})</summary>{actualAttempts.map(a=><div key={a.id} style={{padding:'7px 0',borderBottom:'1px solid #edf0f4',fontSize:12}}>{new Date(a.attempted_at).toLocaleString('en-IN')} · {a.contact_method==='call'?'Phone Call':'WhatsApp'} · {String(a.contact_result||'').replaceAll('_',' ')} · {a.notes || ''}</div>)}</details>}
            {scheduledHistory.length>0 && <details style={{marginTop:9}}><summary style={{cursor:'pointer',fontSize:13,fontWeight:750,color:'#344767'}}>Scheduled Follow-up History ({scheduledHistory.length})</summary>{scheduledHistory.map(h=><div key={h.id} style={{padding:'7px 0',borderBottom:'1px solid #edf0f4',fontSize:12}}>{new Date(h.scheduled_at).toLocaleString('en-IN')} · {h.status} · {h.customer_response || ''} · {h.followup_notes || ''}</div>)}</details>}
          </article>;
        };
        return <section style={{...panel,padding:18,background:'linear-gradient(145deg,#f7faff,#eef3fb)',border:'1px solid #dbe5f3',borderRadius:20}}>
          <style>{`@keyframes dkPulseUrgent{0%,100%{opacity:1;box-shadow:0 0 0 0 #b4231840}50%{opacity:.62;box-shadow:0 0 0 5px #b4231800}}.dk-overdue-pulse{animation:dkPulseUrgent 1.25s infinite}@media(prefers-reduced-motion:reduce){.dk-overdue-pulse{animation:none}}`}</style>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap',marginBottom:15}}>
            <div><div style={{fontSize:11,fontWeight:900,letterSpacing:1.6,color:'#5473a6'}}>DIGI KART DIGITALS · SALES TEAM</div><h2 style={{margin:'4px 0',color:'#102d61'}}>Follow-up Control Center</h2><div style={{fontSize:13,color:'#667085'}}>ప్రతి Customer Follow-upను సమయానికి పూర్తి చేయండి</div></div>
            <button type="button" onClick={loadData} disabled={busy} style={{...btn,background:'#102d61'}}>↻ Refresh</button>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10}}>
            {[['today','TODAY',totals.today,'ఈరోజు చేయాల్సినవి','#173d75'],['overdue','OVERDUE',totals.overdue,'సమయం దాటినవి','#8f2630'],['upcoming','UPCOMING',totals.upcoming,'రాబోయే Follow-ups','#24539a'],['completed','COMPLETED',totals.completed,'పూర్తి చేసినవి','#176b43']].map(([key,title,count,sub,bg])=><button type="button" key={title} onClick={()=>setSelectedFollowupReport(key)} aria-pressed={selectedFollowupReport===key} style={{background:bg,color:'#fff',padding:15,borderRadius:15,border:selectedFollowupReport===key?'3px solid #f5c542':'2px solid transparent',boxShadow:'0 5px 16px #102d6115',cursor:'pointer',textAlign:'center'}}><div style={{fontSize:11,fontWeight:900,letterSpacing:1}}>{title}</div><div style={{fontSize:30,fontWeight:900,lineHeight:1.25,marginTop:5}}>{count}</div><div style={{fontSize:11,opacity:.88}}>{sub}</div></button>)}
          </div>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginTop:10}}>
            <b style={{fontSize:13,color:'#17366f'}}>{selectedFollowupReport==='all'?'అన్ని Follow-ups':selectedFollowupReport==='today'?'Today Follow-ups':selectedFollowupReport==='overdue'?'Overdue Follow-ups':selectedFollowupReport==='upcoming'?'Upcoming Follow-ups':'Completed Follow-ups'}</b>
            {selectedFollowupReport!=='all'&&<button type="button" onClick={()=>setSelectedFollowupReport('all')} style={{...btn,background:'#e8eef8',color:'#17366f'}}>Show All Follow-ups</button>}
          </div>
          {[
            ['own','MY OWN LEAD FOLLOW-UPS',buckets.own],
            ['assigned','ADMIN ASSIGNED LEAD FOLLOW-UPS',buckets.assigned]
          ].map(([group,title,groupBuckets])=><section key={group} style={{marginTop:20,paddingTop:14,borderTop:'2px solid #dce5f2'}}>
            <h3 style={{margin:'0 0 8px',color:group==='own'?'#17366f':'#176b43'}}>{group==='own'?'👤':'📌'} {title}</h3>
            {[
              ['overdue','🔴 URGENT · OVERDUE FOLLOW-UPS',groupBuckets.overdue],
              ['today','🟠 TODAY’S FOLLOW-UPS',groupBuckets.today],
              ['upcoming','🔵 UPCOMING FOLLOW-UPS',groupBuckets.upcoming],
              ['completed','🟢 COMPLETED HISTORY',groupBuckets.completed]
            ].filter(([key])=>selectedFollowupReport==='all'||key===selectedFollowupReport).map(([key,title,items])=><section id={`dk-followup-${group}-${key}`} key={key} style={{marginTop:18,scrollMarginTop:18}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}><h3 style={{margin:0,color:key==='overdue'?'#a12626':'#17366f',fontSize:15}}>{title}</h3><b style={{fontSize:13,color:'#667085'}}>{items.length}</b></div>
            {items.map(renderFollowup)}
            {!items.length&&<div style={{marginTop:9,padding:16,borderRadius:12,background:'#fff',border:'1px dashed #d5deeb',color:'#7b8799',fontSize:13}}>ఈ విభాగంలో Follow-ups లేవు.</div>}
          </section>)}
          </section>)}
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
      {saleSuccess && <div role="dialog" aria-modal="true" aria-label="Sale success celebration" style={{position:'fixed',inset:0,zIndex:9999,background:'radial-gradient(circle at 50% 35%,#263f9b 0%,#10184b 52%,#080d2b 100%)',display:'grid',placeItems:'center',padding:16,overflowY:'auto'}}>
        <style>{`
          @keyframes dkSalePop{0%{transform:scale(.45) rotate(-8deg);opacity:0}65%{transform:scale(1.08) rotate(2deg);opacity:1}100%{transform:scale(1);opacity:1}}
          @keyframes dkSaleGlow{0%,100%{filter:drop-shadow(0 0 8px #ffe66d)}50%{filter:drop-shadow(0 0 25px #ff4fd8)}}
          @keyframes dkSaleConfetti{0%{transform:translateY(-12vh) rotate(0deg);opacity:1}100%{transform:translateY(105vh) rotate(760deg);opacity:0}}
          @keyframes dkSaleShine{0%{background-position:-200% 0}100%{background-position:200% 0}}
          .dk-sale-confetti{position:fixed;top:-25px;left:var(--x);font-size:var(--s);animation:dkSaleConfetti var(--d) linear infinite;animation-delay:var(--delay);pointer-events:none}
          .dk-sale-hero{animation:dkSalePop .7s cubic-bezier(.2,.9,.2,1) both}
          .dk-sale-money{animation:dkSaleGlow 1.6s ease-in-out infinite;background:linear-gradient(90deg,#fff5a8,#ffd54a,#fff,#ffb7ec,#fff5a8);background-size:200% auto;background-clip:text;-webkit-background-clip:text;color:transparent}
          @media(prefers-reduced-motion:reduce){.dk-sale-confetti,.dk-sale-hero,.dk-sale-money{animation:none!important}}
        `}</style>
        {Array.from({length:34},(_,i)=><span key={i} className="dk-sale-confetti" style={{'--x':`${(i*37)%100}%`,'--s':`${16+(i%4)*7}px`,'--d':`${3.2+(i%5)*.65}s`,'--delay':`${-(i%7)*.7}s`}}>{['🎉','✨','🎊','💎','⭐','💰'][i%6]}</span>)}
        <div className="dk-sale-hero" style={{position:'relative',zIndex:1,width:'min(620px,100%)',borderRadius:30,padding:'clamp(22px,5vw,42px)',textAlign:'center',background:'linear-gradient(145deg,#fffdf0 0%,#fff 42%,#fff0fa 100%)',border:'4px solid #ffd95a',boxShadow:'0 0 0 7px #ffffff20,0 25px 90px #0008',color:'#18245a'}}>
          <div style={{fontSize:15,fontWeight:1000,letterSpacing:4,color:'#b36a00'}}>DIGI KART DIGITALS</div>
          <div style={{fontSize:62,lineHeight:1.2,margin:'8px 0'}}>🏆🎉💐</div>
          <div style={{fontSize:'clamp(34px,8vw,64px)',fontWeight:1000,letterSpacing:2,lineHeight:1.05,background:'linear-gradient(90deg,#ff6a00,#e6007e,#5b39d6)',backgroundClip:'text',WebkitBackgroundClip:'text',color:'transparent'}}>SALE!</div>
          <div style={{fontSize:'clamp(18px,4vw,27px)',fontWeight:900,marginTop:10,color:'#142d72'}}>అద్భుతమైన విజయం! మీరు Sale సాధించారు!</div>
          <div style={{fontSize:15,fontWeight:700,color:'#6b4a14',marginTop:8}}>మీ కష్టం… మీ విజయం… మీ EARNING! 🚀</div>
          <div style={{margin:'22px auto 14px',padding:'18px 12px',borderRadius:22,background:'linear-gradient(120deg,#101d62,#3822a8 55%,#9b1d91)',boxShadow:'0 12px 28px #4c36a744',color:'#fff'}}>
            <div style={{fontSize:13,fontWeight:800,letterSpacing:2,color:'#ffe99b'}}>YOUR INCENTIVE EARNING</div>
            <div className="dk-sale-money" style={{fontSize:'clamp(42px,10vw,68px)',fontWeight:1000,lineHeight:1.25}}>₹{Number(saleSuccess.incentive||0).toLocaleString('en-IN',{maximumFractionDigits:2})}</div>
            <div style={{fontSize:12,fontWeight:700,color:'#fff'}}>మీ ఈ Sale పై మీకు కేటాయించిన Incentive</div>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:9,textAlign:'left',fontSize:13,marginTop:14}}>
            <div style={{background:'#f0f5ff',padding:11,borderRadius:12}}><div style={{color:'#667085'}}>Sale Code</div><b>{saleSuccess.saleCode || 'Saved'}</b></div>
            <div style={{background:'#f0f5ff',padding:11,borderRadius:12}}><div style={{color:'#667085'}}>Customer Mobile</div><b>{saleSuccess.mobile || '—'}</b></div>
            <div style={{background:'#f0f5ff',padding:11,borderRadius:12}}><div style={{color:'#667085'}}>Products Sold</div><b>{saleSuccess.productCount}</b></div>
            <div style={{background:'#f0f5ff',padding:11,borderRadius:12}}><div style={{color:'#667085'}}>Incentive Status</div><b style={{color:'#9a5b00'}}>{saleSuccess.incentiveStatus}</b></div>
          </div>
          <div style={{marginTop:16,fontSize:14,fontWeight:900,color:'#13804a'}}>🔥 Keep Going! మరిన్ని Sales… మరింత Incentive… మరింత Success! 🔥</div>
          <button type="button" onClick={()=>{setSaleSuccess(null);setActive('sales');}} style={{marginTop:20,width:'100%',padding:'15px 20px',border:0,borderRadius:14,background:'linear-gradient(90deg,#ff7a00,#ed176b,#6539d7)',color:'#fff',fontSize:17,fontWeight:1000,letterSpacing:.5,cursor:'pointer',boxShadow:'0 8px 20px #d82c8055'}}>🚀 NEXT SALE START చేయండి</button>
        </div>
      </div>}
      {active==='sales' && canSales && <form onSubmit={createSale} style={panel}>
        <h3>Sale Entry – Multiple Products</h3>
        <section style={{background:'#f3f7ff',border:'1px solid #d6e2f5',borderRadius:12,padding:14,marginBottom:16}}>
          <h4 style={{margin:'0 0 10px',color:'#17366f'}}>ముందుగా Customer Mobile Numberతో Lead Search చేయండి</h4>
          <div style={{display:'grid',gridTemplateColumns:'minmax(180px,1fr) auto',gap:9,alignItems:'end'}}>
            <div>{label('Customer Mobile Number *')}<input inputMode="numeric" pattern="[0-9]{10}" maxLength={10} value={saleSearchMobile} onChange={e=>{setSaleSearchMobile(e.target.value.replace(/\D/g,'').slice(0,10));setSaleLeadMatches([]);setSaleLeadId('');setSaleLeadSelected(null);}} style={field} placeholder="10 అంకెల Mobile Number"/></div>
            <button type="button" disabled={saleLeadSearching || saleSearchMobile.length!==10} onClick={searchSaleLeadByMobile} style={{...btn,background:'#174b91',minHeight:42}}>{saleLeadSearching?'Searching...':'Search Leads'}</button>
          </div>
          {saleLeadMatches.length>0&&<div style={{marginTop:12,display:'grid',gap:8}}>
            <b style={{fontSize:13}}>ఈ Numberకు సంబంధించిన Leads ({saleLeadMatches.length})</b>
            {saleLeadMatches.map(lead=><button type="button" key={lead.id} onClick={()=>chooseSaleLead(lead)} style={{textAlign:'left',padding:12,borderRadius:10,border:saleLeadId===lead.id?'2px solid #16834b':'1px solid #d7e0ed',background:saleLeadId===lead.id?'#effaf3':'#fff',cursor:'pointer'}}>
              <div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><b>{lead.customer?.full_name || 'Customer'} · {lead.lead_code}</b><span style={{fontSize:11,fontWeight:700,color:saleLeadId===lead.id?'#16834b':'#667085'}}>{saleLeadId===lead.id?'SELECTED':'SELECT'}</span></div>
              <div style={{fontSize:12,color:'#475467',marginTop:4}}>📱 {lead.customer?.mobile_number} · Product: {lead.product_category || '—'} {lead.product_brand_model || ''}</div>
              <div style={{fontSize:11,color:'#667085',marginTop:3}}>Status: {lead.status} · Lead Date: {lead.created_at ? new Date(lead.created_at).toLocaleDateString('en-IN') : '—'}</div>
            </button>)}
          </div>}
          {saleLeadSelected&&<div style={{marginTop:10,padding:11,borderRadius:9,background:'#eaf8ef',border:'1px solid #b9dfc6',fontSize:13}}><b>Selected Lead:</b> {saleLeadSelected.customer?.full_name} · {saleLeadSelected.lead_code}<br/><b>Customer Mobile:</b> {saleSearchMobile || saleLeadSelected.customer?.mobile_number || '—'}<br/>Product: {saleLeadSelected.product_category} · Owner ID: {saleLeadSelected.original_lead_owner_id}</div>}
        </section>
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
      {active==='myleads' && canLeads && <section style={{...panel,padding:20,background:'#f8faff',border:'1px solid #e1e8f3',borderRadius:18}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginBottom:4}}>
          <div><div style={{fontSize:11,fontWeight:850,letterSpacing:1.5,color:'#b1842d'}}>DIGI KART DIGITALS · SALES PIPELINE</div><h3 style={{margin:'5px 0 0',fontSize:22,color:'#102d61'}}>My Leads</h3><div style={{fontSize:13,color:'#667085',marginTop:4}}>మీరు నమోదు చేసిన Leads మరియు Customer Follow-up వివరాలు</div></div>
          <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
            <span style={{padding:'10px 14px',borderRadius:12,background:'#102d61',color:'#fff',fontWeight:800}}>Own Leads: {myOwnLeads.length}</span>
            <span style={{padding:'10px 14px',borderRadius:12,background:'#176b43',color:'#fff',fontWeight:800}}>Admin Assigned: {adminAssignedLeads.length}</span>
          </div>
          <button type="button" onClick={loadData} disabled={busy} style={btn}>{busy?'Refreshing...':'Refresh Leads'}</button>
        </div>
        <section style={{marginTop:16}}><h3 style={{color:'#17366f'}}>1. My Own Leads ({myOwnLeads.length})</h3>{myOwnLeads.map(leadCard)}{!myOwnLeads.length&&<p style={{color:'#667085'}}>మీ స్వంత Leads లేవు.</p>}</section>
        <section style={{marginTop:22,borderTop:'1px solid #e1e8f3',paddingTop:14}}><h3 style={{color:'#176b43'}}>2. Admin Assigned Leads ({adminAssignedLeads.length})</h3><p style={{fontSize:13,color:'#667085'}}>Admin మీకు Follow-up కోసం కేటాయించిన ఇతర Employees Leads.</p>{adminAssignedLeads.map(leadCard)}{!adminAssignedLeads.length&&<p style={{color:'#667085'}}>Admin నుంచి మీకు Leads Assign కాలేదు.</p>}</section>
      </section>}
      {active==='incentives' && canIncentives && (() => {
        const amountFor = (recordId) => incentiveAllocations.filter(a=>a.incentive_record_id===recordId).reduce((sum,a)=>sum+Number(a.amount||0),0);
        const pending = incentiveRecords.filter(r=>r.calculation_status==='pending_approval');
        const approved = incentiveRecords.filter(r=>r.calculation_status==='approved' && r.payment_status!=='paid');
        const paid = incentiveRecords.filter(r=>r.payment_status==='paid');
        const total = incentiveRecords.reduce((sum,r)=>sum+amountFor(r.id),0);
        const money = value => '₹' + Number(value||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
        return <section style={panel}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}><div><h3 style={{margin:'0 0 5px'}}>My Incentives</h3><p style={{margin:0,color:'#667085',fontSize:13}}>మీకు కేటాయించిన Incentive వివరాలు మాత్రమే</p></div><button type="button" disabled={busy} onClick={loadData} style={{...btn,background:'#174b91'}}>Refresh</button></div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:10,marginTop:16}}>
            {[["Pending Approval",pending.reduce((s,r)=>s+amountFor(r.id),0),'#a15c00'],["Approved",approved.reduce((s,r)=>s+amountFor(r.id),0),'#1756a9'],["Paid",paid.reduce((s,r)=>s+amountFor(r.id),0),'#16803c'],["Total Incentive",total,'#102d61']].map(([title,value,color])=><div key={title} style={{background:'#f5f8ff',border:'1px solid #e2e9f5',borderRadius:12,padding:14}}><div style={{fontSize:12,color:'#667085'}}>{title}</div><b style={{display:'block',fontSize:22,color,marginTop:5}}>{money(value)}</b></div>)}
          </div>
          <h3 style={{marginTop:22}}>Incentive History ({incentiveRecords.length})</h3>
          {incentiveRecords.map(r=>{const item=Array.isArray(r.item)?r.item[0]:r.item;const sale=Array.isArray(item?.sale)?item.sale[0]:item?.sale;const allocation=incentiveAllocations.filter(a=>a.incentive_record_id===r.id);const personal=amountFor(r.id);return <article key={r.id} style={{border:'1px solid #e2e8f0',borderRadius:12,padding:14,marginTop:10,background:'#fff'}}>
            <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{sale?.sale_code||'Sale'} · {item?.product_name||item?.product_category||'Product'}</b><b style={{color:r.calculation_status==='approved'?'#16803c':r.calculation_status==='rejected'?'#b42318':'#a15c00'}}>{String(r.calculation_status||'pending_approval').replaceAll('_',' ').toUpperCase()}</b></div>
            <div style={{fontSize:13,color:'#667085',lineHeight:1.8,marginTop:6}}>Sale Date: {sale?.sale_date?new Date(sale.sale_date).toLocaleDateString('en-IN'):'—'} · Qty: {item?.quantity||1}<br/>Your Allocation: <b style={{color:'#102d61'}}>{money(personal)}</b><br/>Payment: <b>{String(r.payment_status||'pending').toUpperCase()}</b>{r.reopen_incentive_mode?` · Reopen Rule: ${r.reopen_incentive_mode}`:''}{Number(r.special_bonus_amount||0)>0?` · Includes special bonus: ${money(r.special_bonus_amount)}`:''}</div>
            {allocation.map(a=><div key={a.id} style={{fontSize:11,color:'#7a8495'}}>{a.allocation_type.replaceAll('_',' ')} · {a.percentage}% · {money(a.amount)}</div>)}
          </article>})}
          {!incentiveRecords.length && <div style={{padding:18,marginTop:10,borderRadius:10,background:'#f6f8fc',color:'#667085'}}>ఇంకా Incentive Records లేవు. Sale పూర్తయి Admin Incentive Rate అమలులోకి వచ్చిన తర్వాత ఇక్కడ కనిపిస్తాయి.</div>}
          <p style={{fontSize:11,color:'#8a94a6',marginTop:14}}>గమనిక: Pending Approval మొత్తం చెల్లించదగిన మొత్తం కాదు. Admin Approval మరియు Payment నమోదు అయిన తర్వాతే Paid స్థితి మారుతుంది.</p>
        </section>;
      })()}
      {active==='records' && <>
        <section style={panel}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap'}}><div><h3 style={{margin:'0 0 5px'}}>Sales Records & Reports</h3><p style={{margin:0,color:'#667085',fontSize:12}}>మీకు Database అనుమతి ఉన్న Sales మాత్రమే ఇక్కడ కనిపిస్తాయి.</p></div><button onClick={loadData} disabled={busy} style={btn}>{busy?'Refreshing...':'Refresh Records'}</button></div>
          <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:14}}>{[['today','Today'],['month','This Month'],['all','All Records']].map(([v,t])=><button type="button" key={v} onClick={()=>setSalesReportRange(v)} style={{...btn,background:salesReportRange===v?'#174b91':'#e8eef9',color:salesReportRange===v?'#fff':'#243d68'}}>{t}</button>)}</div>
          {(() => { const now=new Date(); const rows=salesRecords.filter(x=>{if(salesReportRange==='all')return true;const d=new Date(x.sale_date+'T00:00:00');return salesReportRange==='today'?d.toDateString()===now.toDateString():(d.getMonth()===now.getMonth()&&d.getFullYear()===now.getFullYear());}); const completed=rows.filter(x=>x.status==='completed'); const total=completed.reduce((a,x)=>a+saleLineTotal(x),0); const byEmployee=Object.values(completed.reduce((acc,x)=>{const key=x.sale_closer_id||x.entered_by||'unknown';if(!acc[key])acc[key]={id:key,count:0,total:0};acc[key].count++;acc[key].total+=saleLineTotal(x);return acc;},{})); return <><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:10,marginTop:14}}><div style={{padding:13,borderRadius:12,background:'#eef5ff'}}><div style={{fontSize:11,color:'#52627a'}}>SALES COUNT</div><b style={{fontSize:22,color:'#174b91'}}>{completed.length}</b></div><div style={{padding:13,borderRadius:12,background:'#ecfbf3'}}><div style={{fontSize:11,color:'#52627a'}}>SALES VALUE</div><b style={{fontSize:22,color:'#16803c'}}>{formatRupees(total)}</b></div><div style={{padding:13,borderRadius:12,background:'#fff6e8'}}><div style={{fontSize:11,color:'#52627a'}}>CANCELLED</div><b style={{fontSize:22,color:'#a15c00'}}>{rows.filter(x=>x.status==='cancelled').length}</b></div></div>{permissions?.['sales.manage']===true||permissions?.['employees.manage']===true?<div style={{marginTop:16}}><b>Employee-wise Sales (Employee ID)</b>{byEmployee.map(e=><div key={e.id} style={{display:'flex',justifyContent:'space-between',gap:10,padding:'8px 0',borderBottom:'1px solid #edf0f4',fontSize:12}}><span>{e.id}</span><b>{e.count} Sales · {formatRupees(e.total)}</b></div>)}</div>:null}</>; })()}
          <h4 style={{margin:'20px 0 8px'}}>Sales List ({salesRecords.length})</h4>
          {salesRecords.map(sale=>{const customer=Array.isArray(sale.customer)?sale.customer[0]:sale.customer;const items=Array.isArray(sale.items)?sale.items:[];const pendingUndo=correctionRequests.some(r=>r.module==='sales_undo'&&r.record_ref===sale.sale_code&&r.status==='pending');return <article key={sale.id} style={{border:'1px solid #e1e8f3',borderRadius:12,padding:13,marginTop:9,background:'#fff'}}><div style={{display:'flex',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}><b style={{color:'#12366e'}}>{sale.sale_code}</b><b style={{fontSize:11,color:sale.status==='completed'?'#16803c':sale.status==='cancelled'?'#b42318':'#9a6700'}}>{String(sale.status||'unknown').toUpperCase()}</b></div><div style={{fontSize:12,color:'#667085',marginTop:5}}>{new Date(sale.sale_date+'T00:00:00').toLocaleDateString('en-IN')} · {customer?.full_name||'Customer'} · {customer?.mobile_number||'Mobile N/A'}</div><div style={{fontSize:13,marginTop:7}}>{items.map((it,i)=><div key={it.id||i}>{it.product_name||it.product_category} × {it.quantity} · {formatRupees(Number(it.quantity||0)*Number(it.unit_price||0))}</div>)}</div><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap',marginTop:9}}><b>Sale Total: {formatRupees(saleLineTotal(sale))}</b>{sale.status==='completed'&&<button type="button" disabled={busy||pendingUndo} onClick={()=>requestSaleUndo(sale)} style={{...btn,background:pendingUndo?'#fff1cf':'#a83232',color:pendingUndo?'#80520a':'#fff'}}>{pendingUndo?'Undo Approval Pending':'Request Undo'}</button>}</div></article>})}
          {!salesRecords.length&&<p style={{color:'#667085'}}>Sales Records లేవు లేదా మీకు Sales View Permission లేదు.</p>}
          <p style={{fontSize:11,color:'#8a5a00',background:'#fff7e8',padding:10,borderRadius:9,marginTop:12}}>Undo Request పంపితే Sale వెంటనే Cancel కాదు. Admin పరిశీలించి, Payment, Incentive, Stock, Exchange, Installation, Follow-up ప్రభావాలను సరిచూసిన తర్వాతే రద్దు చేయాలి. పాత Sale రికార్డు Delete చేయకూడదు.</p>
        </section>
        <section style={panel}><h3>My Records</h3><p>Leads: {leads.length} · Follow-ups: {followups.length} · Sales: {salesRecords.length}</p></section>
        <section style={panel}><h3>నా Lead Records ({leads.length})</h3>{leads.map(leadCard)}{!leads.length&&<p>మీకు సంబంధించిన Leads లేవు.</p>}</section>
        <section style={panel}><h3>నా Follow-up Records ({followups.length})</h3>{followups.map(f=>{const lead=leads.find(x=>x.id===f.lead_id);const customer=lead?customerFor(lead):{};const phone=customer.mobile_number||'';return <div key={f.id} style={{padding:'10px 0',borderBottom:'1px solid #edf0f4'}}><b>{customer.full_name||'Customer'} · {lead?.lead_code||'Lead'}</b><div style={{fontSize:13,margin:'5px 0'}}>{new Date(f.scheduled_at).toLocaleString('en-IN')} · {f.status} · {f.followup_notes||f.customer_response||'—'}</div>{phone&&<div style={{display:'flex',gap:8}}><a href={`tel:${phoneDigits(phone)}`} style={{...btn,textDecoration:'none',background:'#16803c'}}>Call</a><a href={whatsappHref(phone)} target="_blank" rel="noreferrer" style={{...btn,textDecoration:'none',background:'#128c7e'}}>WhatsApp</a></div>}</div>})}{!followups.length&&<p>Follow-ups లేవు.</p>}</section>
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
      {busy && <p style={{color:'#667085'}}>దయచేసి వేచి ఉండండి…</p>}
          </main>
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
                  <div style={{fontWeight:800,fontSize:18,color:'#102d61',marginTop:12}}>{leadCustomerMatch?.full_name || leadForm.name || 'New Customer'}</div>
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
                      <div><div style={{color:'#7a8495'}}>Customer Name</div><b>{leadCustomerMatch?.full_name || leadForm.name || '—'}</b></div>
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


function AdminCorrectionInbox({ onClose }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [noteDrafts, setNoteDrafts] = useState({});
  const [error, setError] = useState('');
  async function refresh() {
    setLoading(true); setError('');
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
  return <div style={{position:'fixed',inset:0,zIndex:100001,background:'#07152de8',display:'flex',justifyContent:'center',alignItems:'center',padding:12}}>
    <section style={{width:'min(1000px,100%)',maxHeight:'92vh',overflow:'auto',background:'#f7f9fd',borderRadius:16,padding:18}}>
      <div style={{display:'flex',justifyContent:'space-between',gap:10,alignItems:'center',flexWrap:'wrap'}}><div><h2 style={{margin:0,color:'#102d61'}}>Global Correction Center</h2><p style={{margin:'5px 0',fontSize:13,color:'#667085'}}>All Modules · Before / After · Approval History</p></div><div style={{display:'flex',gap:8}}><button onClick={refresh} style={{padding:9}}>Refresh</button><button onClick={onClose} style={{padding:9}}>Close</button></div></div>
      {error&&<p style={{background:'#fff0f0',color:'#a12626',padding:10,borderRadius:8}}>{error}</p>}
      {loading&&<p>Loading...</p>}
      {rows.map(r=><article key={r.id} style={{background:'#fff',border:'1px solid #e2e8f0',borderRadius:12,padding:14,marginTop:10}}>
        <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap'}}><b>{String(r.module).toUpperCase()} · {r.record_ref} · {r.field_name}</b><b style={{color:r.status==='approved'?'#16803c':r.status==='rejected'?'#b42318':'#a15c00'}}>{String(r.status).toUpperCase()}</b></div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:8,marginTop:10}}><div style={{background:'#fff4f1',padding:10,borderRadius:8}}><b>Before</b><p style={{whiteSpace:'pre-wrap',margin:'5px 0'}}>{r.old_value||'—'}</p></div><div style={{background:'#effaf3',padding:10,borderRadius:8}}><b>Requested After</b><p style={{whiteSpace:'pre-wrap',margin:'5px 0'}}>{r.new_value}</p></div></div>
        <p style={{fontSize:13,color:'#475467'}}>Reason: {r.reason}</p><div style={{fontSize:11,color:'#667085'}}>Requested: {new Date(r.created_at).toLocaleString('en-IN')} · Employee ID: {r.requested_by}</div>
        {r.admin_note&&<p style={{fontSize:12}}>Admin Note: {r.admin_note}</p>}
        {r.status==='pending'&&<><textarea value={noteDrafts[r.id]||''} onChange={e=>setNoteDrafts(v=>({...v,[r.id]:e.target.value}))} placeholder="Admin note / rejection reason" rows={2} style={{width:'100%',marginTop:9,padding:9,border:'1px solid #ccd4e0',borderRadius:8,boxSizing:'border-box'}}/><div style={{display:'flex',gap:8,marginTop:8}}><button onClick={()=>decide(r,'approved')} style={{background:'#16803c',color:'#fff',border:0,borderRadius:8,padding:'9px 13px'}}>Approve</button><button onClick={()=>decide(r,'rejected')} style={{background:'#b42318',color:'#fff',border:0,borderRadius:8,padding:'9px 13px'}}>Reject</button></div></>}
      </article>)}
      {!loading&&!rows.length&&<p>No correction requests found.</p>}
      <p style={{fontSize:11,color:'#8a94a6'}}>Approval records the decision. It does not automatically modify the source record in this first release; approved corrections must be applied using the module's authorized edit workflow.</p>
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

export default function App() {
  const [session, setSession] = useState(null);
  const [employeeId, setEmployeeId] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [profileState, setProfileState] = useState({ loading: false, admin: false, profile: null, permissions: {}, rolePending: false, permissionWarning: false, error: "" });
  const dashboardFrame = useRef(null);
  const [adminQueryOpen, setAdminQueryOpen] = useState(false);
  const [adminCorrectionOpen, setAdminCorrectionOpen] = useState(false);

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
      const supported = ['DK_CREATE_EMPLOYEE','DK_LIST_REOPEN_REQUESTS','DK_DECIDE_REOPEN_REQUEST'];
      if (!supported.includes(request.type)) return;

      if (!session || !profileState.admin) {
        const resultType = request.type + '_RESULT';
        dashboardFrame.current?.contentWindow?.postMessage({ type: resultType, requestId: request.requestId, success: false, error: 'Admin అనుమతి అవసరం. మళ్లీ Admin Login చేయండి.' }, window.location.origin);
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
          const { data, error } = await supabase.rpc('dk_decide_lead_reopen', { p_request_id: request.payload?.requestId, p_decision: request.payload?.decision, p_decision_reason: request.payload?.reason || null });
          if (error) throw error;
          dashboardFrame.current?.contentWindow?.postMessage({ type: 'DK_DECIDE_REOPEN_REQUEST_RESULT', requestId: request.requestId, success: true, data }, window.location.origin);
        } catch (error) { dashboardFrame.current?.contentWindow?.postMessage({ type: 'DK_DECIDE_REOPEN_REQUEST_RESULT', requestId: request.requestId, success: false, error: error.message || 'Decision failed' }, window.location.origin); }
        return;
      }

      if (request.type !== 'DK_CREATE_EMPLOYEE') return;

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
        <div style={{ position: "fixed", top: 10, right: 10, zIndex: 99999, display: "flex", alignItems: "center", gap: 12, background: "white", padding: "8px 12px", borderRadius: 10, boxShadow: "0 2px 10px #0002" }}><span style={{ color: "#14213d", fontWeight: "bold" }}>Admin Logged In</span><button onClick={()=>setAdminQueryOpen(true)} style={{background:'#174b91',color:'#fff',border:0,borderRadius:7,padding:'8px 10px'}}>Employee Requests</button><button onClick={()=>setAdminCorrectionOpen(true)} style={{background:'#6d3cc3',color:'#fff',border:0,borderRadius:7,padding:'8px 10px'}}>Correction Center</button><button onClick={handleLogout}>Logout</button></div>
        <iframe ref={dashboardFrame} src="/digi-kart-dashboard.html" title="Digi Kart Admin Dashboard" style={{ position: "fixed", inset: 0, width: "100%", height: "100%", border: "none" }} />
        {adminQueryOpen && <AdminQueryInbox onClose={()=>setAdminQueryOpen(false)} />}
        {adminCorrectionOpen && <AdminCorrectionInbox onClose={()=>setAdminCorrectionOpen(false)} />}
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
