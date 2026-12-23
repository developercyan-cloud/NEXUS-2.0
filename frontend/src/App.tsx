import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import AdminPanel from "./AdminPanel";
import DocumentManager from "./DocumentManager";

declare global {
  interface Window {
    Telegram?: { WebApp?: { initData: string; ready: () => void; expand: () => void } };
  }
}

type User = { id:number; email:string; first_name:string; last_name:string; phone:string|null; role:string; is_active:boolean };
type StageDefinition = { number:number; key:string; title:string };
type StepRecord = { id:number; number:number; key:string; status:string; data:Record<string, unknown>; review_reason?:string|null };
type Application = { application_id:number; status:string; steps:StepRecord[] };
type AuthResponse = { access_token:string; token_type:string; user:User; application_id?:number; message?:string };
type FieldSpec = { key:string; label:string; type?:"text"|"date"|"number"|"select"|"checkbox"; required?:boolean; options?:string[] };

const TOKEN_KEY = "nexus_access_token";
const statusLabels:Record<string,string> = {
  not_started:"No iniciada", pending:"En revisión", in_progress:"Borrador guardado", in_review:"En revisión administrativa",
  approved:"Aprobada", rejected:"Rechazada", needs_correction:"Requiere corrección",
  external_pending:"Verificación externa pendiente", externally_verified:"Verificación externa completada",
  completed:"Completada"
};
const editableStages = [2,3,4,5,6];
const fields:Record<number,FieldSpec[]> = {
  2:[
    {key:"date_of_birth",label:"Fecha de nacimiento",type:"date",required:true},
    {key:"street",label:"Dirección",required:true},{key:"apartment",label:"Apartamento / unidad"},
    {key:"city",label:"Ciudad",required:true},{key:"state",label:"Estado",required:true},
    {key:"postal_code",label:"Código postal",required:true},{key:"country",label:"País",required:true}
  ],
  3:[
    {key:"license_number",label:"Número de licencia",required:true},
    {key:"issuing_state",label:"Estado emisor",required:true},
    {key:"issue_date",label:"Fecha de expedición",type:"date",required:true},
    {key:"expiration_date",label:"Fecha de vencimiento",type:"date",required:true},
    {key:"license_class",label:"Clase / categoría"},{key:"restrictions",label:"Restricciones (si aplica)"}
  ],
  4:[
    {key:"make",label:"Marca",required:true},{key:"model",label:"Modelo",required:true},
    {key:"year",label:"Año",type:"number",required:true},{key:"color",label:"Color",required:true},
    {key:"plate_state",label:"Estado de matrícula",required:true},
    {key:"plate_number",label:"Número de placa",required:true},{key:"vin",label:"VIN (opcional)"}
  ],
  5:[
    {key:"registration_status",label:"Estado del registro vehicular",type:"select",required:true,options:["Vigente","En renovación","No disponible"]},
    {key:"registration_expiration",label:"Vencimiento del registro",type:"date"},
    {key:"insurance_status",label:"Estado del seguro",type:"select",required:true,options:["Vigente","En renovación","No disponible"]},
    {key:"insurance_company",label:"Aseguradora"},{key:"policy_expiration",label:"Vencimiento del seguro",type:"date"},
    {key:"inspection_status",label:"Inspección vehicular",type:"select",options:["Vigente","No requerida","Pendiente"]}
  ],
  6:[
    {key:"information_accuracy",label:"Confirmo que la información proporcionada es correcta y completa.",type:"checkbox",required:true},
    {key:"privacy_acknowledgement",label:"He leído y acepto el aviso de privacidad y el uso de mis datos para gestionar este expediente.",type:"checkbox",required:true},
    {key:"background_check_authorization",label:"Autorizo expresamente que NEXUS gestione, mediante un proveedor autorizado y conforme a los requisitos aplicables, las verificaciones descritas en el aviso correspondiente.",type:"checkbox",required:true}
  ]
};
const stageDescriptions:Record<number,string> = {
  1:"Datos básicos asociados a tu cuenta NEXUS.",
  7:"Esta etapa requiere una integración con un proveedor autorizado. NEXUS no simula ni declara verificaciones externas como completadas.",
  8:"El equipo revisor comprobará la documentación que se habilite para recepción segura.",
  9:"Revisión administrativa interna del expediente.",
  10:"Cierre del expediente NEXUS. No equivale a aprobación ni activación oficial de Uber."
};

async function request<T>(path:string, options:RequestInit={}, token?:string):Promise<T>{
  const headers=new Headers(options.headers);
  headers.set("Accept","application/json");
  if(options.body) headers.set("Content-Type","application/json");
  if(token) headers.set("Authorization","Bearer "+token);
  const response=await fetch(path,{...options,headers});
  const data=await response.json().catch(()=>({}));
  if(!response.ok){
    const detail=data.detail;
    const message=typeof detail==="string"?detail:(detail?.message||"No fue posible completar la solicitud.");
    throw new Error(message);
  }
  return data as T;
}

export default function App(){
  const [token,setToken]=useState(()=>sessionStorage.getItem(TOKEN_KEY)||"");
  const [user,setUser]=useState<User|null>(null);
  const [application,setApplication]=useState<Application|null>(null);
  const [stages,setStages]=useState<StageDefinition[]>([]);
  const [mode,setMode]=useState<"login"|"register">("login");
  const [loading,setLoading]=useState(false);
  const [booting,setBooting]=useState(true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [apiOnline,setApiOnline]=useState(false);
  const [activeStage,setActiveStage]=useState<number|null>(null);
  const [formData,setFormData]=useState<Record<string,string|boolean>>({});
  const [saving,setSaving]=useState(false);
  const [generating,setGenerating]=useState(false);
  const [formMessage,setFormMessage]=useState("");
  const [formError,setFormError]=useState("");
  const [authForm,setAuthForm]=useState({first_name:"",last_name:"",email:"",phone:"",password:"",platform:""});
  const [telegramLinked,setTelegramLinked]=useState(false);
  const [telegramLink,setTelegramLink]=useState("");
  const [telegramLinkLoading,setTelegramLinkLoading]=useState(false);

  const loadWorkspace=useCallback(async(accessToken:string)=>{
    const [profile,dossier]=await Promise.all([
      request<User>("/api/auth/me",{},accessToken),
      request<Application>("/api/auth/application",{},accessToken)
    ]);
    setUser(profile); setApplication(dossier);
  },[]);

  useEffect(()=>{
    request<{status:string}>("/api/health").then(()=>setApiOnline(true)).catch(()=>setApiOnline(false));
    request<StageDefinition[]>("/api/workflow/stages").then(setStages).catch(()=>setStages([]));
  },[]);
  useEffect(()=>{
    if(!token){
      const webApp=window.Telegram?.WebApp;
      if(webApp?.initData){
        webApp.ready(); webApp.expand();
        request<AuthResponse>("/api/telegram/auth",{method:"POST",body:JSON.stringify({init_data:webApp.initData})})
          .then(result=>{sessionStorage.setItem(TOKEN_KEY,result.access_token);setUser(result.user);setToken(result.access_token);})
          .catch(err=>setError(err instanceof Error?err.message:"No fue posible autenticar Telegram."))
          .finally(()=>setBooting(false));
        return;
      }
      setBooting(false);return;
    }
    loadWorkspace(token).catch(()=>{
      sessionStorage.removeItem(TOKEN_KEY);setToken("");
      setError("Tu sesión no es válida o ha vencido. Inicia sesión nuevamente.");
    }).finally(()=>setBooting(false));
  },[token,loadWorkspace]);

  useEffect(()=>{
    if(!token)return;
    request<{linked:boolean}>("/api/telegram/link/status",{},token).then(result=>setTelegramLinked(result.linked)).catch(()=>setTelegramLinked(false));
  },[token]);

  const completedCount=useMemo(()=>application?.steps.filter(s=>["approved","completed","externally_verified"].includes(s.status)).length||0,[application]);
  const progress=application?.steps.length?Math.round(completedCount/application.steps.length*100):0;

  function updateAuthField(key:keyof typeof authForm,value:string){
    setAuthForm(current=>({...current,[key]:value}));
  }
  function generateRegistrationInfo(){
    const firstNames=["James","Michael","Daniel","Matthew","Andrew","David","Joseph","Christopher","Anthony","Joshua","Emily","Olivia","Sophia","Isabella","Ava","Mia","Charlotte","Amelia","Harper","Evelyn"];
    const lastNames=["Bennett","Carter","Mitchell","Parker","Collins","Reed","Morgan","Brooks","Hayes","Foster","Richardson","Cooper","Bailey","Ward","Peterson","Gray","Rivera","Price","Kelly","Powell"];
    const areaCodes=["202","305","312","404","415","480","512","602","702","713","786","813","919","941"];
    const first=firstNames[Math.floor(Math.random()*firstNames.length)];
    const last=lastNames[Math.floor(Math.random()*lastNames.length)];
    const phone=areaCodes[Math.floor(Math.random()*areaCodes.length)]+"-"+String(Math.floor(200+Math.random()*800))+"-"+String(Math.floor(1000+Math.random()*9000));
    setAuthForm(current=>({...current,first_name:first,last_name:last,phone}));
    setError("");setNotice("Información obtenida exitosamente. Revisa los datos antes de crear la cuenta.");
  }
  async function submitAuth(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError("");setNotice("");setLoading(true);
    try{
      const payload=mode==="register"?{...authForm,phone:authForm.phone||null}:{email:authForm.email,password:authForm.password};
      const result=await request<AuthResponse>(mode==="register"?"/api/auth/register":"/api/auth/login",{method:"POST",body:JSON.stringify(payload)});
      sessionStorage.setItem(TOKEN_KEY,result.access_token);setToken(result.access_token);setUser(result.user);
      const dossier=await request<Application>("/api/auth/application",{},result.access_token);
      setApplication(dossier);setNotice(mode==="register"?"Tu cuenta y expediente fueron creados correctamente.":"Sesión iniciada correctamente.");
    }catch(err){setError(err instanceof Error?err.message:"Ocurrió un error inesperado.");}
    finally{setLoading(false);}
  }
  async function createTelegramLink(){
    if(!token)return;
    setTelegramLinkLoading(true);setError("");setTelegramLink("");
    try{const result=await request<{url:string}>("/api/telegram/link",{method:"POST"},token);setTelegramLink(result.url);}
    catch(err){setError(err instanceof Error?err.message:"No se pudo generar el enlace de Telegram.");}
    finally{setTelegramLinkLoading(false);}
  }
  function logout(){
    sessionStorage.removeItem(TOKEN_KEY);setToken("");setUser(null);setApplication(null);
    setNotice("");setError("");setMode("login");setActiveStage(null);
  }
  function isStageUnlocked(number:number){
    if(number<=1)return true;
    const previous=application?.steps.find(s=>s.number===number-1);
    if(!previous)return false;
    if(number===2)return ["pending","completed","approved"].includes(previous.status);
    return ["approved","completed","externally_verified"].includes(previous.status);
  }
  function openStage(number:number){
    if(!isStageUnlocked(number)){
      setNotice("Esta etapa se desbloqueará cuando el administrador apruebe la etapa anterior.");
      return;
    }
    const record=application?.steps.find(s=>s.number===number);
    const raw=record?.data||{};
    const normalized:Record<string,string|boolean>={};
    Object.entries(raw).forEach(([key,value])=>{normalized[key]=typeof value==="boolean"?value:String(value??"");});
    setFormData(normalized);setActiveStage(number);setFormMessage("");setFormError("");
  }
  async function saveStage(action:"draft"|"submit"){
    if(!activeStage||!token)return;
    setSaving(true);setFormError("");setFormMessage("");
    try{
      await request("/api/applications/me/steps/"+activeStage,{method:"PUT",body:JSON.stringify({action,data:formData})},token);
      await loadWorkspace(token);
      setFormMessage(action==="submit"?"Etapa enviada para revisión interna.":"Borrador guardado correctamente.");
    }catch(err){setFormError(err instanceof Error?err.message:"No se pudo guardar la etapa.");}
    finally{setSaving(false);}
  }
  function updateValue(key:string,value:string|boolean){
    setFormData(current=>({...current,[key]:value}));
  }
  async function generatePersonalData(){
    if(!token)return;
    setGenerating(true);setFormError("");setFormMessage("");
    try{
      const result=await request<{data:Record<string,string>;message:string}>("/api/applications/me/test-personal-data",{method:"POST"},token);
      const normalized:Record<string,string|boolean>={};
      Object.entries(result.data).forEach(([key,value])=>{normalized[key]=value;});
      setFormData(normalized);
      await loadWorkspace(token);
      setFormMessage("Datos generados y guardados en el expediente.");
    }catch(err){setFormError(err instanceof Error?err.message:"No se pudieron generar los datos.");}
    finally{setGenerating(false);}
  }

  if(booting)return <main className="loading-screen"><div className="brand-mark">N</div><p>Preparando tu espacio NEXUS…</p></main>;

  if(user&&token){
    if(user.role==="moderator"||user.role==="superadmin"){
      return <AdminPanel token={token} user={user} onLogout={logout}/>;
    }
    const currentStage=stages.find(s=>s.number===activeStage);
    const currentRecord=application?.steps.find(s=>s.number===activeStage);
    const isEditable=activeStage!==null&&isStageUnlocked(activeStage)&&editableStages.includes(activeStage)&&!["pending","external_pending","approved","completed","externally_verified"].includes(currentRecord?.status||"");
    return <main className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/"><span className="brand-mark">N</span><span>NEXUS<span className="brand-version"> 2.0</span></span></a>
        <div className="side-label">ESPACIO DE CONDUCTOR</div><div className="nav-item active"><span>▦</span> Mi expediente</div>
        <div className="sidebar-bottom"><div className="mini-profile"><div className="avatar">{user.first_name.slice(0,1)}{user.last_name.slice(0,1)}</div><div><strong>{user.first_name} {user.last_name}</strong><small>{user.email}</small></div></div><button className="logout" onClick={logout}>Cerrar sesión <span>↗</span></button></div>
      </aside>
      <section className="workspace">
        <header className="workspace-top"><div><span className="breadcrumb">NEXUS / CONDUCTOR</span><h1>Mi expediente</h1></div><div className="api-indicator"><i className={apiOnline?"online":"offline"}/>{apiOnline?"Sistema operativo":"Conexión limitada"}</div></header>
        {notice&&<div className="notice success">{notice}</div>}
        <section className="welcome-card"><div><div className="eyebrow">BIENVENIDO A NEXUS</div><h2>Hola, {user.first_name}.</h2><p>Completa las etapas disponibles y guarda tu progreso. Podrás volver a tu expediente cuando lo necesites.</p></div><div className="welcome-orb"><span>N</span></div></section>
        <section className="telegram-connect-panel"><div><strong>Accede también desde Telegram</strong><p>Vincula tu cuenta para abrir la misma información y expediente desde la Mini App.</p></div>{telegramLinked?<span className="step-status status-completed">Telegram vinculado</span>:<div className="telegram-connect-actions"><button className="generator-button" type="button" disabled={telegramLinkLoading} onClick={()=>void createTelegramLink()}>{telegramLinkLoading?"Generando enlace…":"Vincular Telegram"}</button>{telegramLink&&<a className="secondary-button" href={telegramLink} target="_blank" rel="noreferrer">Abrir bot de Telegram ↗</a>}</div>}</section>
        <section className="stats-row">
          <article className="stat-card"><span>EXPEDIENTE</span><strong>#{application?.application_id??"—"}</strong><small>Identificador NEXUS</small></article>
          <article className="stat-card"><span>ETAPAS APROBADAS</span><strong>{completedCount}<em> / {application?.steps.length??10}</em></strong><small>Revisión interna NEXUS</small></article>
          <article className="stat-card"><span>PROGRESO</span><strong>{progress}%</strong><small>Etapas aprobadas o completadas</small></article>
        </section>
        <section className="steps-section">
          <div className="section-title"><div><div className="eyebrow">TU RUTA DE INCORPORACIÓN</div><h2>Etapas del proceso</h2></div><span className="pill">10 ETAPAS</span></div>
          <div className="steps-list">{stages.map(stage=>{
            const record=application?.steps.find(s=>s.number===stage.number);
            const status=record?.status||"not_started";
            const done=["approved","completed","externally_verified"].includes(status)||(stage.number===1&&status==="pending");
            const unlocked=isStageUnlocked(stage.number);
            const canEdit=unlocked&&editableStages.includes(stage.number)&&!done;
            return <article className={"step-card "+(unlocked?"step-card-clickable":"step-card-locked")+" "+(canEdit?"step-available":"")} key={stage.number} onClick={unlocked?()=>openStage(stage.number):undefined} role={unlocked?"button":undefined} tabIndex={unlocked?0:-1} aria-disabled={!unlocked} onKeyDown={e=>{if(unlocked&&(e.key==="Enter"||e.key===" ")){e.preventDefault();openStage(stage.number);}}}>
              <div className={"step-index "+(done?"done":"")}>{done?"✓":String(stage.number).padStart(2,"0")}</div>
              <div className="step-copy"><strong>{stage.title}</strong><small>Etapa {stage.number} · {stage.key.replaceAll("_"," ")}</small></div>
              <span className={"step-status status-"+(stage.number===1&&status==="pending"?"completed":status)}>{stage.number===1&&status==="pending"?"Completada":statusLabels[status]||status}</span>{unlocked?<span className="step-chevron">›</span>:<span className="step-lock" aria-label="Etapa bloqueada">⌑</span>}
            </article>;
          })}</div>
          <p className="disclaimer">Los estados corresponden al seguimiento interno de NEXUS. No representan una aprobación ni activación oficial de Uber.</p>
        </section>
        <footer className="workspace-footer"><span>NEXUS 2.0</span><span>Portal seguro de gestión de expedientes</span></footer>
      </section>
      {activeStage!==null&&<div className="modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setActiveStage(null);}}>
        <section className="stage-modal" role="dialog" aria-modal="true" aria-labelledby="stage-title">
          <header className="stage-modal-header"><div><div className="eyebrow">ETAPA {String(activeStage).padStart(2,"0")} / 10</div><h2 id="stage-title">{currentStage?.title||"Detalle de etapa"}</h2></div><button className="modal-close" onClick={()=>setActiveStage(null)} aria-label="Cerrar">×</button></header>
          {isEditable?<>
            {(currentRecord?.status==="needs_correction"||currentRecord?.status==="rejected")&&currentRecord.review_reason&&<div className="notice error"><strong>Observaciones del equipo revisor:</strong><br/>{currentRecord.review_reason}</div>}
            <p className="modal-intro">Completa los datos solicitados. Puedes guardar un borrador y continuar después, o enviar la etapa para revisión.</p>
            <form className="stage-form" onSubmit={e=>{e.preventDefault();void saveStage("submit");}}>
              {activeStage===2&&<div className="generator-row"><button type="button" className="generator-button" disabled={generating||saving} onClick={()=>void generatePersonalData()}>{generating?"Obteniendo…":"✦ Obtener información"}</button></div>}
              {fields[activeStage].map(field=><label className={field.type==="checkbox"?"checkbox-field":""} key={field.key}>
                {field.type==="checkbox"?<><input type="checkbox" checked={Boolean(formData[field.key])} onChange={e=>updateValue(field.key,e.target.checked)}/><span>{field.label}</span></>:
                <>{field.label}{field.required&&<span className="required-mark"> *</span>}
                  {field.type==="select"?<select required={field.required} value={String(formData[field.key]??"")} onChange={e=>updateValue(field.key,e.target.value)}><option value="">Selecciona una opción</option>{field.options?.map(option=><option key={option}>{option}</option>)}</select>:
                  <input type={field.type||"text"} required={field.required} value={String(formData[field.key]??"")} onChange={e=>updateValue(field.key,e.target.value)} maxLength={field.key==="vin"?32:160}/>}</>}
              </label>)}
              
              {activeStage===6&&<p className="form-footnote">Tu autorización no significa que una verificación ya se haya ejecutado. Las verificaciones solo se realizarán mediante proveedores autorizados y conforme a los requisitos legales aplicables.</p>}
              {formError&&<div className="notice error">{formError}</div>}{formMessage&&<div className="notice success">{formMessage}</div>}
              <div className="stage-actions"><button type="button" className="secondary-button" disabled={saving} onClick={()=>void saveStage("draft")}>{saving?"Guardando…":"Guardar borrador"}</button><button type="submit" className="submit-button" disabled={saving}>{saving?"Enviando…":"Enviar para revisión"} <span>↗</span></button></div>
            </form>
          </>:<div className="stage-readonly">
            <span className={"step-status status-"+(currentRecord?.status||"not_started")}>{statusLabels[currentRecord?.status||"not_started"]||"No iniciada"}</span>
            {currentRecord?.status==="pending"&&<div className="notice info">Esta etapa fue enviada correctamente y está bloqueada para edición mientras el equipo de NEXUS realiza la revisión. Si se requieren cambios, el equipo revisor deberá solicitar correcciones.</div>}
            {currentRecord?.status==="external_pending"&&<div className="notice info">Esta etapa está pendiente de una verificación externa y permanece bloqueada para edición.</div>}
            {(currentRecord?.status==="needs_correction"||currentRecord?.status==="rejected")&&currentRecord.review_reason&&<div className="notice error"><strong>Observaciones del equipo revisor:</strong><br/>{currentRecord.review_reason}</div>}
            <p>{activeStage===1?("Cuenta registrada para "+user.first_name+" "+user.last_name+" ("+user.email+")."):(stageDescriptions[activeStage]||"Esta etapa es gestionada por el equipo revisor de NEXUS.")}</p>
            {activeStage===7&&<p>El resultado solo podrá registrarse cuando exista una respuesta verificable del proveedor autorizado. No ingreses información de acceso a cuentas externas ni códigos de verificación.</p>}
            {activeStage>=8&&<p>Los cambios de estado de esta etapa son responsabilidad del personal autorizado de NEXUS.</p>}
            <button className="secondary-button" onClick={()=>setActiveStage(null)}>Volver al expediente</button>
          </div>}
          {[2,3,5].includes(activeStage)&&<DocumentManager token={token} stepNumber={activeStage} editable={isEditable}/>}
        </section>
      </div>}
    </main>;
  }

  return <main className="auth-layout">
    <section className="auth-visual"><a className="brand" href="/"><span className="brand-mark">N</span><span>NEXUS<span className="brand-version"> 2.0</span></span></a><div className="visual-copy"><div className="eyebrow"><span/> DRIVER ONBOARDING PLATFORM</div><h1>Tu camino.<br/><span>Un solo lugar.</span></h1><p>Gestiona tu proceso de incorporación, documentos y revisiones desde un portal centralizado.</p><div className="visual-foot"><span className="visual-line"/> Una experiencia clara. Un proceso organizado.</div></div><div className="visual-glow"/></section>
    <section className="auth-panel"><div className="auth-top"><span className="api-indicator"><i className={apiOnline?"online":"offline"}/>{apiOnline?"Sistema conectado":"Verificando conexión"}</span><span className="secure-label">◇ Entorno protegido</span></div>
      <div className="auth-card"><div className="eyebrow">{mode==="login"?"ACCESO A TU CUENTA":"COMIENZA TU PROCESO"}</div><h2>{mode==="login"?"Bienvenido de nuevo":"Crea tu cuenta"}</h2><p className="form-intro">{mode==="login"?"Ingresa tus datos para continuar con tu expediente.":"Registra tus datos para crear tu expediente NEXUS."}</p>
        {error&&<div className="notice error" role="alert">{error}</div>}{notice&&<div className="notice success">{notice}</div>}
        <form onSubmit={submitAuth}>
          {mode==="register"&&<>
            <label className="platform-select-field">Plataforma de interés<select required value={authForm.platform} onChange={e=>updateAuthField("platform",e.target.value)}><option value="">Selecciona una plataforma</option><option value="uberx">UberX</option><option value="ubereats">Uber Eats</option><option value="doordash" disabled>DoorDash · Próximamente</option><option value="lyft" disabled>Lyft · Próximamente</option></select></label>
            <div className="registration-generator"><div><strong>Datos personales</strong><span>Completa automáticamente nombre, apellido y teléfono.</span></div><button type="button" className="generator-button" onClick={generateRegistrationInfo}>✦ Obtener información</button></div>
            <div className="field-row"><label>Nombre<input required autoComplete="given-name" value={authForm.first_name} onChange={e=>updateAuthField("first_name",e.target.value)} placeholder="Tu nombre" maxLength={100}/></label><label>Apellido<input required autoComplete="family-name" value={authForm.last_name} onChange={e=>updateAuthField("last_name",e.target.value)} placeholder="Tu apellido" maxLength={100}/></label></div>
          </>}
          <label className={mode==="register"?"credential-field":""}>{mode==="register"&&<span className="credential-label">CREDENCIAL DE ACCESO</span>}Correo electrónico<input required type="email" autoComplete="email" value={authForm.email} onChange={e=>updateAuthField("email",e.target.value)} placeholder="nombre@correo.com" maxLength={320}/></label>
          {mode==="register"&&<label>Teléfono <span className="optional">(opcional)</span><input type="tel" autoComplete="tel" value={authForm.phone} onChange={e=>updateAuthField("phone",e.target.value)} placeholder="+1 555 000 0000" maxLength={40}/></label>}
          <label className={mode==="register"?"credential-field":""}>{mode==="register"&&<span className="credential-label">SEGURIDAD DE LA CUENTA</span>}Contraseña<input required type="password" autoComplete={mode==="login"?"current-password":"new-password"} minLength={mode==="register"?12:1} maxLength={128} value={authForm.password} onChange={e=>updateAuthField("password",e.target.value)} placeholder={mode==="register"?"Mínimo 12 caracteres":"Tu contraseña"}/></label>
          {mode==="register"&&<p className="password-hint">Utiliza al menos 12 caracteres. NEXUS no solicita ni almacena tu contraseña de Uber.</p>}
          <button className="submit-button" type="submit" disabled={loading}>{loading?"Procesando…":mode==="login"?"Iniciar sesión":"Crear cuenta"} <span>↗</span></button>
        </form>
        <div className="switch-mode">{mode==="login"?"¿Aún no tienes una cuenta?":"¿Ya tienes una cuenta?"}<button type="button" onClick={()=>{setMode(mode==="login"?"register":"login");setError("");setNotice("");}}>{mode==="login"?"Crear cuenta":"Iniciar sesión"}</button></div>
      </div><footer className="auth-footer"><span>© NEXUS 2.0</span><span>Gestión de expedientes · Estados internos NEXUS</span></footer>
    </section>
  </main>;
}
