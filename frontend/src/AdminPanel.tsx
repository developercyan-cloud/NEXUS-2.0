import { useCallback, useEffect, useState } from "react";

type Props = { token:string; user:{first_name:string;last_name:string;email:string;role:string}; onLogout:()=>void };
type CaseRow = { application_id:number; status:string; updated_at:string|null; driver:{id:number;first_name:string;last_name:string;email:string;phone:string|null;is_active:boolean}|null; steps_total:number; steps_pending:number };
type Step = { id:number; number:number; title:string; key:string; status:string; data:Record<string,unknown>; updated_at:string|null };
type ManagedUser = {id:number;first_name:string;last_name:string;email:string;phone:string|null;role:string;is_active:boolean;platform:string|null;application_status:string|null;created_at:string|null;current_step:number|null;steps_completed:number;steps_total:number;progress_percent:number;last_activity:string|null};
type Dashboard = {metrics:Record<string,number>;alerts:{application_id:number;status:string;driver:string;updated_at:string|null}[]};
type DocumentRecord = {id:number;step_number:number;document_type:string;original_filename:string;review_status:string;uploaded_at:string|null;content_type:string|null;file_size:number|null;review_reason:string|null;is_current:boolean};
type Detail = { application_id:number; status:string; driver:CaseRow["driver"]; steps:Step[]; documents:DocumentRecord[]; audit:{id:number;actor_user_id:number|null;action:string;reason:string|null;created_at:string|null}[] };
const labels:Record<string,string>={superseded:"Versión sustituida",in_review:"En revisión administrativa",not_started:"No iniciada",pending:"En revisión",in_progress:"Borrador",approved:"Aprobada",rejected:"Rechazada",needs_correction:"Requiere corrección",external_pending:"Verificación externa pendiente",externally_verified:"Verificada externamente",completed:"Completada"};
const statusOptions=[{value:"approved",label:"Aprobar"},{value:"needs_correction",label:"Solicitar corrección"},{value:"rejected",label:"Rechazar"},{value:"pending",label:"Devolver a revisión"}];
async function api<T>(path:string,token:string,options:RequestInit={}):Promise<T>{
 const headers=new Headers(options.headers);headers.set("Accept","application/json");headers.set("Authorization","Bearer "+token);
 if(options.body)headers.set("Content-Type","application/json");
 const response=await fetch(path,{...options,headers});const data=await response.json().catch(()=>({}));
 if(!response.ok){const d=data.detail;throw new Error(typeof d==="string"?d:(d?.message||"No fue posible completar la solicitud."));}
 return data as T;
}
function pretty(value:unknown){if(value===true)return "Sí";if(value===false)return "No";if(value===null||value===undefined||value==="")return "—";return String(value).replaceAll("_"," ");}
export default function AdminPanel({token,user,onLogout}:Props){
 const [items,setItems]=useState<CaseRow[]>([]);const [selected,setSelected]=useState<Detail|null>(null);
 const [search,setSearch]=useState("");const [filter,setFilter]=useState("all");const [loading,setLoading]=useState(true);
 const [error,setError]=useState("");const [busy,setBusy]=useState(false);const [decision,setDecision]=useState<Record<number,string>>({});
 const [reasons,setReasons]=useState<Record<number,string>>({});const [message,setMessage]=useState("");
 const [documentDecision,setDocumentDecision]=useState<Record<number,string>>({});const [documentReasons,setDocumentReasons]=useState<Record<number,string>>({});
 const [managedUsers,setManagedUsers]=useState<ManagedUser[]>([]);const [userSearch,setUserSearch]=useState("");const [usersLoading,setUsersLoading]=useState(false);
 const [dashboard,setDashboard]=useState<Dashboard|null>(null);const [dashboardLoading,setDashboardLoading]=useState(true);
 const [telegramLinked,setTelegramLinked]=useState(false);const [telegramLink,setTelegramLink]=useState("");const [telegramLinkLoading,setTelegramLinkLoading]=useState(false);
 const isSuperadmin=user.role==="superadmin";
 const load=useCallback(async()=>{
  setLoading(true);setError("");
  try{const q=new URLSearchParams();if(search.trim())q.set("search",search.trim());if(filter!=="all")q.set("status",filter);
   const result=await api<{items:CaseRow[]}>("/api/admin/applications?"+q.toString(),token);setItems(result.items);
  }catch(e){setError(e instanceof Error?e.message:"Error cargando expedientes.");}
  finally{setLoading(false);}
 },[token,search,filter]);
 useEffect(()=>{void load();},[load]);
 const loadDashboard=useCallback(async()=>{
  setDashboardLoading(true);
  try{const result=await api<Dashboard>("/api/admin/dashboard",token);setDashboard(result);}
  catch(e){setError(e instanceof Error?e.message:"No se pudo cargar el resumen administrativo.");}
  finally{setDashboardLoading(false);}
 },[token]);
 useEffect(()=>{void loadDashboard();},[loadDashboard]);
 useEffect(()=>{void api<{linked:boolean}>("/api/telegram/link/status",token).then(result=>setTelegramLinked(result.linked)).catch(()=>setTelegramLinked(false));},[token]);
 async function createTelegramLink(){
  setTelegramLinkLoading(true);setError("");setTelegramLink("");
  try{const result=await api<{url:string}>("/api/telegram/link",token,{method:"POST"});setTelegramLink(result.url);}
  catch(e){setError(e instanceof Error?e.message:"No se pudo generar el enlace de Telegram.");}
  finally{setTelegramLinkLoading(false);}
 }
 const loadUsers=useCallback(async()=>{
  setUsersLoading(true);
  try{const q=new URLSearchParams();if(userSearch.trim())q.set("search",userSearch.trim());const result=await api<{items:ManagedUser[]}>("/api/admin/users?"+q.toString(),token);setManagedUsers(result.items);}
  catch(e){setError(e instanceof Error?e.message:"No se pudo cargar la lista de usuarios.");}
  finally{setUsersLoading(false);}
 },[token,userSearch]);
 useEffect(()=>{void loadUsers();},[loadUsers]);
 async function changeUserStatus(target:ManagedUser){
  const next=!target.is_active;const reason=window.prompt(next?"Motivo del desbloqueo:":"Motivo del bloqueo por actividad inusual:");
  if(!reason||reason.trim().length<5){setError("Debes indicar un motivo de al menos 5 caracteres.");return;}
  setBusy(true);setError("");setMessage("");
  try{await api("/api/admin/users/"+target.id+"/status",token,{method:"PATCH",body:JSON.stringify({is_active:next,reason:reason.trim()})});setMessage(next?"Cuenta desbloqueada.":"Cuenta bloqueada; el acceso quedó suspendido.");await loadUsers();}
  catch(e){setError(e instanceof Error?e.message:"No se pudo cambiar el estado de la cuenta.");}
  finally{setBusy(false);}
 }
 async function deleteUser(target:ManagedUser){
  if(!window.confirm("¿Eliminar permanentemente la cuenta de "+target.first_name+" "+target.last_name+"? También se eliminará su expediente. Esta acción no se puede deshacer."))return;
  const reason=window.prompt("Motivo de la eliminación:");
  if(!reason||reason.trim().length<5){setError("Debes indicar un motivo de al menos 5 caracteres.");return;}
  setBusy(true);setError("");setMessage("");
  try{await api("/api/admin/users/"+target.id,token,{method:"DELETE",body:JSON.stringify({reason:reason.trim()})});setMessage("Usuario y expediente eliminados.");await loadUsers();await load();}
  catch(e){setError(e instanceof Error?e.message:"No se pudo eliminar el usuario.");}
  finally{setBusy(false);}
 }
 async function openCase(id:number){setError("");setMessage("");try{const result=await api<Detail>("/api/admin/applications/"+id,token);setSelected(result);}catch(e){setError(e instanceof Error?e.message:"No se pudo abrir el expediente.");}}
 async function saveDecision(stepNumber:number){
  if(!selected)return;const status=decision[stepNumber]||"needs_correction";const reason=(reasons[stepNumber]||"").trim();
  if((status==="needs_correction"||status==="rejected")&&!reason){setError("Escribe el motivo antes de solicitar una corrección o rechazar.");return;}
  setBusy(true);setError("");setMessage("");
  try{await api("/api/admin/applications/"+selected.application_id+"/steps/"+stepNumber,token,{method:"PATCH",body:JSON.stringify({status,reason})});
   const fresh=await api<Detail>("/api/admin/applications/"+selected.application_id,token);setSelected(fresh);setMessage("La decisión quedó registrada en la auditoría.");await load();
  }catch(e){setError(e instanceof Error?e.message:"No se pudo guardar la decisión.");}
  finally{setBusy(false);}
 }
 async function downloadDocument(doc:DocumentRecord){
  setError("");
  try{
   const response=await fetch("/api/admin/documents/"+doc.id+"/file",{headers:{Authorization:"Bearer "+token}});
   if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.detail||"No se pudo abrir el archivo.");}
   const blob=await response.blob();const url=URL.createObjectURL(blob);const a=document.createElement("a");
   a.href=url;a.download=doc.original_filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){setError(e instanceof Error?e.message:"No se pudo descargar el documento.");}
 }
 async function saveDocumentReview(doc:DocumentRecord){
  if(!selected)return;
  const status=documentDecision[doc.id]||"approved";const reason=(documentReasons[doc.id]||"").trim();
  if((status==="rejected"||status==="needs_correction")&&reason.length<5){setError("Indica el motivo de rechazo o corrección del documento.");return;}
  setBusy(true);setError("");setMessage("");
  try{
   await api("/api/admin/documents/"+doc.id+"/review",token,{method:"PATCH",body:JSON.stringify({status,reason})});
   const fresh=await api<Detail>("/api/admin/applications/"+selected.application_id,token);setSelected(fresh);setMessage("La revisión documental quedó registrada en auditoría.");
  }catch(e){setError(e instanceof Error?e.message:"No se pudo guardar la revisión documental.");}
  finally{setBusy(false);}
 }
 return <main className="app-shell admin-shell">
  <aside className="sidebar">
   <a className="brand" href="/"><span className="brand-mark">N</span><span>NEXUS<span className="brand-version"> 2.0</span></span></a>
   <div className="side-label">GESTIÓN ADMINISTRATIVA</div><div className="nav-item active"><span>▦</span> Revisión de expedientes</div>
   <div className="sidebar-bottom"><div className="mini-profile"><div className="avatar">{user.first_name.slice(0,1)}{user.last_name.slice(0,1)}</div><div><strong>{user.first_name} {user.last_name}</strong><small>{isSuperadmin?"Superadministrador":"Moderador · Solo lectura"}</small></div></div><button className="logout" onClick={onLogout}>Cerrar sesión <span>↗</span></button></div>
  </aside>
  <section className="workspace admin-workspace">
   <header className="workspace-top"><div><span className="breadcrumb">NEXUS / ADMINISTRACIÓN</span><h1>Revisión de expedientes</h1></div><span className="admin-role">{isSuperadmin?"SUPERADMIN":"MODERADOR · SOLO LECTURA"}</span></header>
   <section className="telegram-connect-panel"><div><strong>Acceso administrativo desde Telegram</strong><p>Vincula esta cuenta para abrir el mismo panel y conservar sus permisos actuales.</p></div>{telegramLinked?<span className="step-status status-completed">Telegram vinculado</span>:<div className="telegram-connect-actions"><button className="generator-button" type="button" disabled={telegramLinkLoading} onClick={()=>void createTelegramLink()}>{telegramLinkLoading?"Generando enlace…":"Vincular Telegram"}</button>{telegramLink&&<a className="secondary-button" href={telegramLink} target="_blank" rel="noreferrer">Abrir bot de Telegram ↗</a>}</div>}</section>
   <div className="admin-intro"><div><div className="eyebrow">CENTRO DE CONTROL</div><h2>Expedientes de conductores</h2><p>Consulta los datos enviados, el estado de cada etapa y el historial de decisiones internas.</p></div><div className="admin-count"><strong>{items.length}</strong><span>EXPEDIENTES</span></div></div>
   <section className="admin-dashboard">
    <div className="admin-dashboard-title"><div><div className="eyebrow">NEXUS · CENTRO DE CONTROL</div><h2>Resumen general</h2><p>Indicadores clave y expedientes que requieren atención.</p></div><button className="secondary-button" onClick={()=>{void loadDashboard();void loadUsers();void load();}}>Actualizar panel</button></div>
    {dashboardLoading?<div className="empty-state">Cargando indicadores…</div>:dashboard&&<>
     <div className="admin-metric-grid">
      {[["Usuarios registrados","total_users","users"],["Usuarios activos","active_users","user-check"],["Nuevos hoy","new_users_today","user-plus"],["Expedientes","total_applications","folder-open"],["En progreso","in_progress","activity"],["En revisión","in_review","file-clock"],["Aprobados","approved","check-circle"],["Documentos pendientes","pending_documents","file-warning"]].map(([label,key,ico])=><article className="admin-metric-card" key={key}><span className="metric-icon">{ico==="users"?"◉":ico==="user-check"?"✓":ico==="user-plus"?"＋":ico==="folder-open"?"▣":ico==="activity"?"⌁":ico==="file-clock"?"◷":ico==="check-circle"?"✓":"▤"}</span><strong>{dashboard.metrics[key]??0}</strong><small>{label}</small></article>)}
     </div>
     <div className="admin-dashboard-columns">
      <section className="admin-dashboard-box"><div className="admin-section-heading"><strong>Alertas administrativas</strong><span>{dashboard.alerts.length}</span></div>
       {dashboard.alerts.length===0?<p className="admin-no-data">No hay expedientes que requieran atención especial.</p>:dashboard.alerts.map(alert=><div className="dashboard-alert" key={alert.application_id}><div><strong>{alert.driver}</strong><small>Expediente #{alert.application_id} · {labels[alert.status]||alert.status}</small></div><span className={"step-status status-"+alert.status}>{labels[alert.status]||alert.status}</span></div>)}
      </section>

     </div>
    </>}
   </section>
   <div className="admin-toolbar"><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Buscar por nombre, correo o ID…" onKeyDown={e=>{if(e.key==="Enter")void load();}}/><select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">Todos los estados</option><option value="in_progress">En progreso</option><option value="in_review">En revisión</option><option value="needs_correction">Requiere corrección</option><option value="rejected">Rechazado</option><option value="approved">Aprobado</option></select><button className="secondary-button" onClick={()=>void load()}>Actualizar</button></div>
   {error&&<div className="notice error">{error}</div>}{message&&<div className="notice success">{message}</div>}
   <section className="admin-users-panel">
    <div className="admin-users-heading"><div><div className="eyebrow">{isSuperadmin?"CONTROL DE ACCESO":"DIRECTORIO DE CONDUCTORES"}</div><h2>{isSuperadmin?"Gestión de usuarios":"Usuarios registrados"}</h2><p>{isSuperadmin?"Consulta y administra las cuentas de conductores.":"Consulta los datos de registro y el estado de las cuentas. Este perfil tiene permisos de solo lectura."}</p></div><span className="admin-role">{isSuperadmin?"SOLO SUPERADMIN":"SOLO LECTURA"}</span></div>
    <div className="admin-toolbar user-toolbar"><input value={userSearch} onChange={e=>setUserSearch(e.target.value)} placeholder="Buscar conductor por nombre, correo o ID…"/><button className="secondary-button" onClick={()=>void loadUsers()}>Actualizar usuarios</button></div>
    {usersLoading?<div className="empty-state">Cargando usuarios…</div>:managedUsers.length===0?<div className="empty-state">No hay usuarios conductores para mostrar.</div>:<div className="managed-users-list">{managedUsers.map(target=><article className="managed-user-row" key={target.id}>
     <div className="case-avatar">{target.first_name.slice(0,1)}{target.last_name.slice(0,1)}</div><div className="managed-user-info"><strong>{target.first_name} {target.last_name}</strong><small>{target.email} · Usuario #{target.id}</small><small>{target.phone||"Teléfono no registrado"} · Plataforma: {target.platform==="uberx"?"UberX":target.platform==="ubereats"?"Uber Eats":"No especificada"}</small><small>Registrado: {target.created_at?new Date(target.created_at).toLocaleDateString():"—"} · Última actividad: {target.last_activity?new Date(target.last_activity).toLocaleString():"—"}</small><small>Expediente: {labels[target.application_status||""]||target.application_status||"Sin expediente"} · Etapa: {target.current_step??"—"}/10 · Progreso: {target.progress_percent??0}% ({target.steps_completed??0}/{target.steps_total??10})</small><div className="user-progress-track"><span style={{width:(target.progress_percent??0)+"%"}}/></div></div>
     <span className={"step-status "+(target.is_active?"status-approved":"status-rejected")}>{target.is_active?"Activo":"Bloqueado"}</span>
     {isSuperadmin&&<div className="managed-user-actions"><button className="secondary-button" disabled={busy} onClick={()=>void changeUserStatus(target)}>{target.is_active?"Bloquear cuenta":"Desbloquear cuenta"}</button><button className="danger-button" disabled={busy} onClick={()=>void deleteUser(target)}>Eliminar</button></div>}
    </article>)}</div>}
    {isSuperadmin&&<p className="admin-no-data">Al eliminar un expediente, NEXUS retira primero sus archivos del área privada y luego elimina los registros asociados.</p>}
   </section>

   <div className="admin-layout">
    <section className="admin-case-list"><div className="admin-section-heading"><strong>Bandeja de expedientes</strong><span>{items.length} resultados</span></div>
     {loading?<div className="empty-state">Cargando expedientes…</div>:items.length===0?<div className="empty-state">No se encontraron expedientes.</div>:items.map(item=><button key={item.application_id} className={"admin-case-row "+(selected?.application_id===item.application_id?"selected":"")} onClick={()=>void openCase(item.application_id)}>
      <span className="case-avatar">{(item.driver?.first_name||"N").slice(0,1)}{(item.driver?.last_name||"").slice(0,1)}</span><span className="case-main"><strong>{item.driver?.first_name} {item.driver?.last_name}</strong><small>{item.driver?.email}</small><small>Expediente #{item.application_id} · {item.steps_pending} etapas por revisar</small></span><span className={"step-status status-"+item.status}>{labels[item.status]||item.status}</span>
     </button>)}
    </section>
    <section className="admin-detail">
     {!selected?<div className="admin-empty-detail"><span>↖</span><strong>Selecciona un expediente</strong><p>El detalle, las etapas y la auditoría aparecerán aquí.</p></div>:<>
      <div className="admin-detail-head"><div><div className="eyebrow">EXPEDIENTE #{selected.application_id}</div><h2>{selected.driver?.first_name} {selected.driver?.last_name}</h2><p>{selected.driver?.email}{selected.driver?.phone?" · "+selected.driver.phone:""}</p></div><span className={"step-status status-"+selected.status}>{labels[selected.status]||selected.status}</span></div>
      <div className="admin-detail-section"><div className="admin-section-heading"><strong>Etapas del proceso</strong><span>{selected.steps.length} etapas</span></div>
       {selected.steps.map(step=>{
         const previous=selected.steps.find(item=>item.number===step.number-1);
         const unlocked=step.number===1||(step.number===2?!!previous&&["pending","completed","approved"].includes(previous.status):!!previous&&["approved","completed","externally_verified"].includes(previous.status));
         const canReview=unlocked&&(step.number>=7||step.status==="pending");
         return <article className={"admin-step "+(!unlocked?"admin-step-locked":"")} key={step.id}>
        <div className="admin-step-top"><div><span className="admin-step-number">{String(step.number).padStart(2,"0")}</span><strong>{step.title}</strong></div><span className={"step-status status-"+step.status}>{labels[step.status]||step.status}</span></div>
        {Object.keys(step.data||{}).length>0?<dl className="admin-data-grid">{Object.entries(step.data).map(([key,value])=><div key={key}><dt>{key.replaceAll("_"," ")}</dt><dd>{pretty(value)}</dd></div>)}</dl>:<p className="admin-no-data">Sin información registrada en esta etapa.</p>}
        {!unlocked&&<p className="admin-no-data">Bloqueada hasta que se apruebe la etapa anterior.</p>}
        {isSuperadmin&&step.number>=2&&step.number<=10&&canReview&&<div className="admin-decision">
         <select value={decision[step.number]||"needs_correction"} onChange={e=>setDecision(v=>({...v,[step.number]:e.target.value}))}>{statusOptions.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select>
         <textarea value={reasons[step.number]||""} onChange={e=>setReasons(v=>({...v,[step.number]:e.target.value}))} placeholder="Motivo o instrucciones para el conductor (obligatorio al corregir o rechazar)…" rows={2}/>
         <button className="submit-button" disabled={busy} onClick={()=>void saveDecision(step.number)}>{busy?"Guardando…":"Registrar decisión"}</button>
        </div>}
       </article>;
       })}
      </div>
      <div className="admin-detail-section"><div className="admin-section-heading"><strong>Documentos registrados</strong><span>{selected.documents.length}</span></div>
       {selected.documents.length===0?<p className="admin-no-data">No hay archivos cargados en este expediente.</p>:selected.documents.map(doc=><div className="admin-document" key={doc.id}>
        <span>▤</span><div><strong>{doc.document_type.replaceAll("_"," ")}</strong><small>{doc.original_filename} · Etapa {doc.step_number} · {doc.file_size?Math.ceil(doc.file_size/1024)+" KB":"Tamaño no disponible"}{!doc.is_current?" · Versión histórica":""}</small>{doc.review_reason&&<small className="document-reason">Observación: {doc.review_reason}</small>}</div>
        <div className="document-actions"><span className={"step-status status-"+doc.review_status}>{labels[doc.review_status]||doc.review_status}</span><button className="secondary-button" onClick={()=>void downloadDocument(doc)}>Ver / descargar</button></div>
        {isSuperadmin&&doc.is_current&&<div className="admin-document-review">
         <select value={documentDecision[doc.id]||"approved"} onChange={e=>setDocumentDecision(v=>({...v,[doc.id]:e.target.value}))}><option value="approved">Aprobar documento</option><option value="needs_correction">Solicitar corrección</option><option value="rejected">Rechazar documento</option></select>
         <textarea rows={1} value={documentReasons[doc.id]||""} onChange={e=>setDocumentReasons(v=>({...v,[doc.id]:e.target.value}))} placeholder="Motivo / observaciones (obligatorio al corregir o rechazar)"/>
         <button className="submit-button" disabled={busy} onClick={()=>void saveDocumentReview(doc)}>Guardar revisión</button>
        </div>}
       </div>)}
      </div>
      <div className="admin-detail-section"><div className="admin-section-heading"><strong>Auditoría</strong><span>{selected.audit.length} eventos</span></div>
       {selected.audit.length===0?<p className="admin-no-data">Todavía no hay acciones administrativas registradas.</p>:selected.audit.map(log=><div className="audit-row" key={log.id}><span className="audit-dot"/><div><strong>{log.action.replaceAll("_"," ")}</strong><p>{log.reason||"Sin observaciones adicionales."}</p><small>Usuario #{log.actor_user_id??"sistema"} · {log.created_at?new Date(log.created_at).toLocaleString():"Fecha no disponible"}</small></div></div>)}
      </div>
     </>}
    </section>
   </div>
   <p className="disclaimer">Los estados y decisiones de este panel son internos de cada plataforma. No representan una aprobación, verificación ni activación hasta no completar toda la información.</p>
   <footer className="workspace-footer"><span>NEXUS 2.0</span><span>Acceso administrativo protegido por rol</span></footer>
  </section>
 </main>;
}
