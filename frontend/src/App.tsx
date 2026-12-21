import { useEffect, useState } from "react";

type Stage = { number: number; key: string; title: string };

export default function App() {
  const [stages, setStages] = useState<Stage[]>([]);
  const [apiState, setApiState] = useState<"checking" | "online" | "offline">("checking");

  useEffect(() => {
    fetch("/api/health")
      .then((response) => {
        if (!response.ok) throw new Error("API unavailable");
        setApiState("online");
        return fetch("/api/workflow/stages");
      })
      .then((response) => {
        if (!response.ok) throw new Error("Workflow unavailable");
        return response.json() as Promise<Stage[]>;
      })
      .then(setStages)
      .catch(() => setApiState("offline"));
  }, []);

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="NEXUS inicio">
          <span className="brand-mark">N</span>
          <span>NEXUS<span className="brand-version"> 2.0</span></span>
        </a>
        <div className="status"><i className={apiState} /> API {apiState === "online" ? "operativa" : apiState === "offline" ? "sin conexión" : "verificando"}</div>
      </header>

      <section className="hero">
        <div className="eyebrow"><span /> DRIVER ONBOARDING PLATFORM</div>
        <h1>Tu camino.<br /><span>Un solo lugar.</span></h1>
        <p className="intro">Gestiona tu proceso de incorporación, documentos y revisiones desde un portal centralizado.</p>
        <div className="hero-actions">
          <button className="primary" type="button" disabled>Próximamente <span>↗</span></button>
          <span className="secure"><span>◇</span> Plataforma segura</span>
        </div>
      </section>

      <section className="workflow">
        <div className="section-heading">
          <div><div className="eyebrow">PROCESO NEXUS</div><h2>10 etapas. Progreso claro.</h2></div>
          <span className="counter">{stages.length || "—"} ETAPAS</span>
        </div>
        <div className="stage-grid">
          {(stages.length ? stages : Array.from({ length: 10 }, (_, i) => ({ number: i + 1, key: String(i), title: "Etapa de incorporación" }))).map((stage) => (
            <article className="stage" key={stage.number}>
              <span className="stage-number">{String(stage.number).padStart(2, "0")}</span>
              <span className="stage-title">{stage.title}</span>
              <span className="stage-arrow">↗</span>
            </article>
          ))}
        </div>
      </section>
      <footer><span>NEXUS 2.0</span><span>Gestión de expedientes · Estados internos NEXUS</span></footer>
    </main>
  );
}
