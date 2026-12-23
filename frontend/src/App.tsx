import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

type User = {
  id: number;
  email: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  role: string;
  is_active: boolean;
};
type StageDefinition = { number: number; key: string; title: string };
type Application = {
  application_id: number;
  status: string;
  steps: { id: number; number: number; key: string; status: string; notes: string | null }[];
};
type AuthResponse = { access_token: string; token_type: string; user: User; application_id?: number; message?: string };

const TOKEN_KEY = "nexus_access_token";
const API = "";

async function request<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  if (options.body) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", "Bearer " + token);
  const response = await fetch(API + path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof data.detail === "string" ? data.detail : "No fue posible completar la solicitud.";
    throw new Error(detail);
  }
  return data as T;
}

const statusLabels: Record<string, string> = {
  not_started: "No iniciada",
  pending: "Pendiente",
  in_progress: "En progreso",
  approved: "Aprobada",
  rejected: "Rechazada",
  needs_correction: "Requiere corrección",
  external_pending: "Verificación externa pendiente",
  externally_verified: "Verificación externa completada",
  completed: "Completada",
};

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || "");
  const [user, setUser] = useState<User | null>(null);
  const [application, setApplication] = useState<Application | null>(null);
  const [stages, setStages] = useState<StageDefinition[]>([]);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [loading, setLoading] = useState(false);
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [apiOnline, setApiOnline] = useState(false);
  const [form, setForm] = useState({ first_name: "", last_name: "", email: "", phone: "", password: "" });

  const loadWorkspace = useCallback(async (accessToken: string) => {
    const [profile, dossier] = await Promise.all([
      request<User>("/api/auth/me", {}, accessToken),
      request<Application>("/api/auth/application", {}, accessToken),
    ]);
    setUser(profile);
    setApplication(dossier);
  }, []);

  useEffect(() => {
    request<{ status: string }>("/api/health")
      .then(() => setApiOnline(true))
      .catch(() => setApiOnline(false));
    request<StageDefinition[]>("/api/workflow/stages")
      .then(setStages)
      .catch(() => setStages([]));
  }, []);

  useEffect(() => {
    if (!token) {
      setBooting(false);
      return;
    }
    loadWorkspace(token)
      .catch(() => {
        sessionStorage.removeItem(TOKEN_KEY);
        setToken("");
        setError("Tu sesión no es válida o ha vencido. Inicia sesión nuevamente.");
      })
      .finally(() => setBooting(false));
  }, [token, loadWorkspace]);

  const completedCount = useMemo(
    () => application?.steps.filter((step) => ["approved", "completed", "externally_verified"].includes(step.status)).length || 0,
    [application],
  );
  const progress = application?.steps.length ? Math.round((completedCount / application.steps.length) * 100) : 0;

  function updateField(field: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    setLoading(true);
    try {
      const payload = mode === "register"
        ? { ...form, phone: form.phone || null }
        : { email: form.email, password: form.password };
      const result = await request<AuthResponse>(
        mode === "register" ? "/api/auth/register" : "/api/auth/login",
        { method: "POST", body: JSON.stringify(payload) },
      );
      sessionStorage.setItem(TOKEN_KEY, result.access_token);
      setToken(result.access_token);
      setUser(result.user);
      setNotice(mode === "register" ? "Tu cuenta y expediente fueron creados correctamente." : "Sesión iniciada correctamente.");
      const dossier = await request<Application>("/api/auth/application", {}, result.access_token);
      setApplication(dossier);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ocurrió un error inesperado.");
    } finally {
      setLoading(false);
    }
  }

  function logout() {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken("");
    setUser(null);
    setApplication(null);
    setNotice("");
    setError("");
    setMode("login");
  }

  if (booting) {
    return <main className="loading-screen"><div className="brand-mark">N</div><p>Preparando tu espacio NEXUS…</p></main>;
  }

  if (user && token) {
    return (
      <main className="app-shell">
        <aside className="sidebar">
          <a className="brand" href="/" aria-label="NEXUS inicio"><span className="brand-mark">N</span><span>NEXUS<span className="brand-version"> 2.0</span></span></a>
          <div className="side-label">ESPACIO DE CONDUCTOR</div>
          <div className="nav-item active"><span>▦</span> Mi expediente</div>
          <div className="sidebar-bottom">
            <div className="mini-profile"><div className="avatar">{user.first_name.slice(0, 1)}{user.last_name.slice(0, 1)}</div><div><strong>{user.first_name} {user.last_name}</strong><small>{user.email}</small></div></div>
            <button className="logout" onClick={logout}>Cerrar sesión <span>↗</span></button>
          </div>
        </aside>
        <section className="workspace">
          <header className="workspace-top"><div><span className="breadcrumb">NEXUS / CONDUCTOR</span><h1>Mi expediente</h1></div><div className="api-indicator"><i className={apiOnline ? "online" : "offline"} /> {apiOnline ? "Sistema operativo" : "Conexión limitada"}</div></header>
          {notice && <div className="notice success">{notice}</div>}
          <section className="welcome-card">
            <div><div className="eyebrow">BIENVENIDO A NEXUS</div><h2>Hola, {user.first_name}.</h2><p>Tu proceso de incorporación está centralizado aquí. Completa cada etapa y consulta las actualizaciones de tu expediente.</p></div>
            <div className="welcome-orb"><span>N</span></div>
          </section>
          <section className="stats-row">
            <article className="stat-card"><span>EXPEDIENTE</span><strong>#{application?.application_id ?? "—"}</strong><small>Identificador NEXUS</small></article>
            <article className="stat-card"><span>ETAPAS COMPLETADAS</span><strong>{completedCount}<em> / {application?.steps.length ?? 10}</em></strong><small>Según revisión interna NEXUS</small></article>
            <article className="stat-card"><span>PROGRESO</span><strong>{progress}%</strong><small>Etapas aprobadas o completadas</small></article>
          </section>
          <section className="steps-section">
            <div className="section-title"><div><div className="eyebrow">TU RUTA DE INCORPORACIÓN</div><h2>Etapas del proceso</h2></div><span className="pill">10 ETAPAS</span></div>
            <div className="steps-list">
              {(stages.length ? stages : []).map((stage) => {
                const record = application?.steps.find((item) => item.number === stage.number);
                const status = record?.status || "not_started";
                const isDone = ["approved", "completed", "externally_verified"].includes(status);
                return <article className="step-card" key={stage.number}>
                  <div className={"step-index " + (isDone ? "done" : "")}>{isDone ? "✓" : String(stage.number).padStart(2, "0")}</div>
                  <div className="step-copy"><strong>{stage.title}</strong><small>Etapa {stage.number} · {stage.key.replaceAll("_", " ")}</small>{record?.notes && <p>{record.notes}</p>}</div>
                  <span className={"step-status status-" + status}>{statusLabels[status] || status}</span>
                  <span className="step-chevron">›</span>
                </article>;
              })}
              {!stages.length && <div className="empty-state">No se pudo cargar la definición de etapas. Actualiza la página para volver a intentarlo.</div>}
            </div>
            <p className="disclaimer">Los estados mostrados corresponden al seguimiento interno de NEXUS. No representan una aprobación ni activación oficial de Uber.</p>
          </section>
          <footer className="workspace-footer"><span>NEXUS 2.0</span><span>Portal seguro de gestión de expedientes</span></footer>
        </section>
      </main>
    );
  }

  return (
    <main className="auth-layout">
      <section className="auth-visual">
        <a className="brand" href="/"><span className="brand-mark">N</span><span>NEXUS<span className="brand-version"> 2.0</span></span></a>
        <div className="visual-copy"><div className="eyebrow"><span /> DRIVER ONBOARDING PLATFORM</div><h1>Tu camino.<br /><span>Un solo lugar.</span></h1><p>Gestiona tu proceso de incorporación, documentos y revisiones desde un portal centralizado.</p><div className="visual-foot"><span className="visual-line" /> Una experiencia clara. Un proceso organizado.</div></div>
        <div className="visual-glow" />
      </section>
      <section className="auth-panel">
        <div className="auth-top"><span className="api-indicator"><i className={apiOnline ? "online" : "offline"} /> {apiOnline ? "Sistema conectado" : "Verificando conexión"}</span><span className="secure-label">◇ Entorno protegido</span></div>
        <div className="auth-card">
          <div className="eyebrow">{mode === "login" ? "ACCESO A TU CUENTA" : "COMIENZA TU PROCESO"}</div>
          <h2>{mode === "login" ? "Bienvenido de nuevo" : "Crea tu cuenta"}</h2>
          <p className="form-intro">{mode === "login" ? "Ingresa tus datos para continuar con tu expediente." : "Registra tus datos para crear tu expediente NEXUS."}</p>
          {error && <div className="notice error" role="alert">{error}</div>}
          {notice && <div className="notice success">{notice}</div>}
          <form onSubmit={submit}>
            {mode === "register" && <div className="field-row"><label>Nombre<input required autoComplete="given-name" value={form.first_name} onChange={(e) => updateField("first_name", e.target.value)} placeholder="Tu nombre" maxLength={100} /></label><label>Apellido<input required autoComplete="family-name" value={form.last_name} onChange={(e) => updateField("last_name", e.target.value)} placeholder="Tu apellido" maxLength={100} /></label></div>}
            <label>Correo electrónico<input required type="email" autoComplete="email" value={form.email} onChange={(e) => updateField("email", e.target.value)} placeholder="nombre@correo.com" maxLength={320} /></label>
            {mode === "register" && <label>Teléfono <span className="optional">(opcional)</span><input type="tel" autoComplete="tel" value={form.phone} onChange={(e) => updateField("phone", e.target.value)} placeholder="+1 555 000 0000" maxLength={40} /></label>}
            <label>Contraseña<input required type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "register" ? 12 : 1} maxLength={128} value={form.password} onChange={(e) => updateField("password", e.target.value)} placeholder={mode === "register" ? "Mínimo 12 caracteres" : "Tu contraseña"} /></label>
            {mode === "register" && <p className="password-hint">Utiliza al menos 12 caracteres. NEXUS no solicita ni almacena tu contraseña de Uber.</p>}
            <button className="submit-button" type="submit" disabled={loading}>{loading ? "Procesando…" : mode === "login" ? "Iniciar sesión" : "Crear cuenta"} <span>↗</span></button>
          </form>
          <div className="switch-mode">{mode === "login" ? "¿Aún no tienes una cuenta?" : "¿Ya tienes una cuenta?"} <button type="button" onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); setNotice(""); }}> {mode === "login" ? "Crear cuenta" : "Iniciar sesión"}</button></div>
        </div>
        <footer className="auth-footer"><span>© NEXUS 2.0</span><span>Gestión de expedientes · Estados internos NEXUS</span></footer>
      </section>
    </main>
  );
}
