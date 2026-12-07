import { useMemo, useState } from "react";
import { ApiContext } from "./PromptInput";
import {
  ApiError,
  loadConnection,
  saveConnection,
  SmApi,
  type Connection,
} from "./api";
import Packages from "./pages/Packages";
import Models from "./pages/Models";
import ModelBrowser from "./pages/ModelBrowser";
import Gallery from "./pages/Gallery";
import InferenceRoot from "./pages/InferenceRoot";
import Icon from "./Icon";

type Tab =
  | "packages"
  | "inference"
  | "models"
  | "browser"
  | "gallery"
  | "settings";

// Same pages, names and icons as the sidebar of Stability Matrix
const TABS: { id: Tab; label: string; short: string; icon: string }[] = [
  { id: "packages", label: "Paquets", short: "Paquets", icon: "box" },
  {
    id: "inference",
    label: "Inférence",
    short: "Inférence",
    icon: "inference",
  },
  {
    id: "models",
    label: "Gestionnaire de checkpoints",
    short: "Modèles",
    icon: "checkpoints",
  },
  {
    id: "browser",
    label: "Explorateur de modèles",
    short: "Explorer",
    icon: "browser",
  },
  {
    id: "gallery",
    label: "Explorateur de génération",
    short: "Galerie",
    icon: "outputs",
  },
];

export default function App() {
  const [conn, setConn] = useState<Connection | null>(() => loadConnection());
  const [tab, setTabState] = useState<Tab>(() => {
    const t = new URLSearchParams(location.search).get("tab") as Tab | null;
    return t && (TABS.some((x) => x.id === t) || t === "settings")
      ? t
      : "packages";
  });
  const api = useMemo(() => (conn ? new SmApi(conn) : null), [conn]);

  function setTab(t: Tab) {
    setTabState(t);
    window.scrollTo(0, 0);
  }

  if (!api) {
    return (
      <ConnectScreen
        onConnect={(c) => {
          saveConnection(c);
          setConn(c);
        }}
      />
    );
  }

  const title =
    tab === "settings" ? "Settings" : TABS.find((t) => t.id === tab)!.label;

  return (
    <div className="app">
      <header className="topbar">
        <img
          className="topbar-logo"
          src="sm-logo.png"
          alt=""
          width={24}
          height={24}
        />
        <h1 className="page-title ellipsis grow">{title}</h1>
        <button
          className="icon-btn nav-toggle topbar-settings"
          aria-label="Settings"
          onClick={() => setTab("settings")}
        >
          <Icon name="settings" />
        </button>
      </header>

      {/* Tablet: fixed sidebar like SM's navigation pane */}
      <nav className="sidenav">
        <div className="sidenav-brand">
          <img src="sm-logo.png" alt="" width={28} height={28} />
          <span>Stability Matrix</span>
        </div>
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`nav-item ${tab === t.id ? "active" : ""}`}
            onClick={() => setTab(t.id)}
            title={t.label}
          >
            <Icon name={t.icon} />
            <span className="nav-label">{t.label}</span>
          </button>
        ))}
        <div className="grow" />
        <button
          className={`nav-item ${tab === "settings" ? "active" : ""}`}
          onClick={() => setTab("settings")}
          title="Settings"
        >
          <Icon name="settings" />
          <span className="nav-label">Settings</span>
        </button>
      </nav>

      {/* Phone: bottom tab bar */}
      <nav className="bottomnav">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={tab === t.id ? "active" : ""}
            onClick={() => setTab(t.id)}
          >
            <span className="bottomnav-icon">
              <Icon name={t.icon} size={22} />
            </span>
            <span>{t.short}</span>
          </button>
        ))}
      </nav>

      <ApiContext.Provider value={api}>
        <main className={`content page-${tab}`}>
          {/* Inference stays mounted so a running generation isn't lost when switching pages */}
          <div hidden={tab !== "inference"}>
            <InferenceRoot api={api} active={tab === "inference"} />
          </div>
          {tab === "gallery" && (
            <Gallery api={api} onReuse={() => setTab("inference")} />
          )}
          {tab === "models" && (
            <Models api={api} onBrowse={() => setTab("browser")} />
          )}
          {tab === "browser" && <ModelBrowser api={api} />}
          {tab === "packages" && <Packages api={api} />}
          {tab === "settings" && (
            <SettingsPage
              conn={conn!}
              onDisconnect={() => {
                saveConnection(null);
                setConn(null);
              }}
            />
          )}
        </main>
      </ApiContext.Provider>
    </div>
  );
}

function SettingsPage({
  conn,
  onDisconnect,
}: {
  conn: Connection;
  onDisconnect: () => void;
}) {
  return (
    <div className="stack">
      <div className="section-title">Remote Access</div>
      <div className="card stack">
        <div className="row gap">
          <Icon name="plug" />
          <div className="grow stack-tight">
            <span>Connecté au PC</span>
            <span className="muted small ellipsis">
              {conn.baseUrl || location.host}
            </span>
          </div>
        </div>
        <button className="danger" onClick={onDisconnect}>
          Déconnexion
        </button>
      </div>
      <div className="muted small pad">
        Le token se change dans Stability Matrix sur le PC : Settings,
        Integrations, Remote Access (Mobile Companion).
      </div>
    </div>
  );
}

function ConnectScreen({ onConnect }: { onConnect: (c: Connection) => void }) {
  const servedByPc =
    location.protocol.startsWith("http") && location.port !== "5173";
  const [baseUrl, setBaseUrl] = useState(servedByPc ? "" : "http://");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const c = { baseUrl: baseUrl.trim(), token: token.trim() };
    try {
      await new SmApi(c).status();
      onConnect(c);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? "Token invalide."
          : "Impossible de joindre le PC. Vérifie l'adresse, le port et que l'accès distant est activé dans Stability Matrix.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="connect">
      <img src="sm-logo.png" alt="" width={72} height={72} />
      <h1>Stability Matrix Mobile</h1>
      <p className="muted">
        Active « Remote Access » dans les paramètres de Stability Matrix sur ton
        PC, puis colle le token ici.
      </p>
      <form onSubmit={submit} className="card stack">
        {!servedByPc && (
          <label>
            Adresse du PC
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://100.x.y.z:7861"
            />
          </label>
        )}
        <label>
          Token
          <input
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy || !token}>
          {busy ? "Connexion…" : "Se connecter"}
        </button>
      </form>
    </div>
  );
}
