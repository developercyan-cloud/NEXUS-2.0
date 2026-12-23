import { FormEvent, useCallback, useEffect, useState } from "react";

type Doc = {
 id:number; step_number:number; document_type:string; original_filename:string;
 content_type:string|null; file_size:number|null; review_status:string;
 review_reason:string|null; is_current:boolean; uploaded_at:string|null;
};
type Props = { token:string; stepNumber:number; editable:boolean };
const typeLabels:Record<string,string>={
 identity_document:"Documento de identidad",
 driver_license:"Licencia de conducción",
 vehicle_registration:"Registro del vehículo",
 auto_insurance:"Seguro del vehículo",
 vehicle_inspection:"Inspección vehicular"
};
const options:Record<number,{value:string;label:string}[]>={
 2:[{value:"identity_document",label:"Documento de identidad"}],
 3:[{value:"driver_license",label:"Licencia de conducción"}],
 5:[
  {value:"vehicle_registration",label:"Registro del vehículo"},
  {value:"auto_insurance",label:"Seguro del vehículo"},
  {value:"vehicle_inspection",label:"Inspección vehicular"}
 ]
};
const statusLabels:Record<string,string>={pending:"Pendiente de revisión",approved:"Aprobado",rejected:"Rechazado",needs_correction:"Requiere corrección",superseded:"Versión sustituida"};
export default function DocumentManager({token,stepNumber,editable}:Props){
 const [items,setItems]=useState<Doc[]>([]);
 const [kind,setKind]=useState(options[stepNumber]?.[0]?.value||"");
 const [file,setFile]=useState<File|null>(null);
 const [loading,setLoading]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [message,setMessage]=useState("");
 const load=useCallback(async()=>{
  setLoading(true);
  try{
   const response=await fetch("/api/applications/me/documents?step_number="+stepNumber,{headers:{Authorization:"Bearer "+token,Accept:"application/json"}});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.detail||"No se pudieron consultar los documentos.");
   setItems(data.items||[]);
  }catch(e){setError(e instanceof Error?e.message:"Error al consultar documentos.");}
  finally{setLoading(false);}
 },[stepNumber,token]);
 useEffect(()=>{setKind(options[stepNumber]?.[0]?.value||"");void load();},[load,stepNumber]);
 async function upload(e:FormEvent){
  e.preventDefault();if(!file||!kind)return;
  if(file.size>8*1024*1024){setError("El tamaño máximo permitido es 8 MB.");return;}
  setBusy(true);setError("");setMessage("");
  try{
   const body=new FormData();body.append("step_number",String(stepNumber));body.append("document_type",kind);body.append("file",file);
   const response=await fetch("/api/applications/me/documents",{method:"POST",headers:{Authorization:"Bearer "+token,Accept:"application/json"},body});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(typeof data.detail==="string"?data.detail:"No se pudo cargar el documento.");
   setFile(null);const input=document.getElementById("nexus-document-file-"+stepNumber) as HTMLInputElement|null;if(input)input.value="";
   setMessage("Documento cargado y enviado a revisión.");
   await load();
  }catch(e){setError(e instanceof Error?e.message:"Error al cargar el documento.");}
  finally{setBusy(false);}
 }
 async function download(doc:Doc){
  setError("");
  try{
   const response=await fetch("/api/applications/me/documents/"+doc.id+"/file",{headers:{Authorization:"Bearer "+token}});
   if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.detail||"No se pudo abrir el archivo.");}
   const blob=await response.blob();const url=URL.createObjectURL(blob);const a=document.createElement("a");
   a.href=url;a.download=doc.original_filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){setError(e instanceof Error?e.message:"No se pudo descargar el documento.");}
 }
 const latest=items.filter(d=>d.is_current);
 return <section className="driver-documents">
  <div className="driver-documents-head"><div><div className="eyebrow">ARCHIVOS DEL EXPEDIENTE</div><h3>Documentos requeridos</h3><p>Archivos privados, visibles solo para ti y el equipo autorizado.</p></div><span>{latest.length} actuales</span></div>
  {error&&<div className="notice error">{error}</div>}{message&&<div className="notice success">{message}</div>}
  {loading?<p className="admin-no-data">Consultando archivos…</p>:items.length===0?<p className="admin-no-data">Todavía no has cargado documentos para esta etapa.</p>:<div className="driver-document-list">{items.map(doc=><article className="driver-document-row" key={doc.id}>
   <div><strong>{typeLabels[doc.document_type]||doc.document_type}</strong><small>{doc.original_filename} · {doc.file_size?Math.ceil(doc.file_size/1024)+" KB":"Tamaño no disponible"}</small>{doc.review_reason&&<small className="document-reason">Observación: {doc.review_reason}</small>}</div>
   <span className={"step-status status-"+doc.review_status}>{statusLabels[doc.review_status]||doc.review_status}</span>
   <button type="button" className="secondary-button" onClick={()=>void download(doc)}>Ver / descargar</button>
  </article>)}</div>}
  {editable&&<form className="document-upload-form" onSubmit={upload}>
   <label>Tipo de documento<select value={kind} onChange={e=>setKind(e.target.value)}>{(options[stepNumber]||[]).map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
   <label>Archivo (PDF, JPG, PNG o WEBP)<input id={"nexus-document-file-"+stepNumber} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={e=>setFile(e.target.files?.[0]||null)}/></label>
   <button className="submit-button" type="submit" disabled={busy||!file}>{busy?"Cargando…":"Cargar documento"}</button>
   <p className="form-footnote">Máximo 8 MB por archivo. Al reemplazar un documento, la versión anterior se conserva en el historial como sustituida.</p>
  </form>}
 </section>;
}
