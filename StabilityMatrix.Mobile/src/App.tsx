import { useMemo, useState } from 'react'
import { ApiError, loadConnection, saveConnection, SmApi, type Connection } from './api'
import Packages from './pages/Packages'
import Models from './pages/Models'
import Gallery from './pages/Gallery'
import InferenceRoot from './pages/InferenceRoot'

type Tab = 'inference' | 'gallery' | 'models' | 'packages'

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'inference', label: 'Inference', icon: '✦' },
  { id: 'gallery', label: 'Galerie', icon: '▦' },
  { id: 'models', label: 'Modèles', icon: '◈' },
  { id: 'packages', label: 'Packages', icon: '▶' },
]

export default function App() {
  const [conn, setConn] = useState<Connection | null>(() => loadConnection())
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(location.search).get('tab') as Tab | null
    return t && TABS.some((x) => x.id === t) ? t : 'packages'
  })
  const api = useMemo(() => (conn ? new SmApi(conn) : null), [conn])

  if (!api) {
    return (
      <ConnectScreen
        onConnect={(c) => {
          saveConnection(c)
          setConn(c)
        }}
      />
    )
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Stability Matrix</span>
        <button
          className="ghost small"
          onClick={() => {
            saveConnection(null)
            setConn(null)
          }}
        >
          Déconnexion
        </button>
      </header>
      <main className="content">
        {/* Inference stays mounted so a running generation isn't lost when switching tabs */}
        <div hidden={tab !== 'inference'}>
          <InferenceRoot api={api} active={tab === 'inference'} />
        </div>
        {tab === 'gallery' && <Gallery api={api} onReuse={() => setTab('inference')} />}
        {tab === 'models' && <Models api={api} />}
        {tab === 'packages' && <Packages api={api} />}
      </main>
      <nav className="tabbar">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
            <span className="icon">{t.icon}</span>
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

function ConnectScreen({ onConnect }: { onConnect: (c: Connection) => void }) {
  const servedByPc = location.protocol.startsWith('http') && location.port !== '5173'
  const [baseUrl, setBaseUrl] = useState(servedByPc ? '' : 'http://')
  const [token, setToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const c = { baseUrl: baseUrl.trim(), token: token.trim() }
    try {
      await new SmApi(c).status()
      onConnect(c)
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? 'Token invalide.'
          : "Impossible de joindre le PC. Vérifie l'adresse, le port et que l'accès distant est activé dans Stability Matrix.",
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="connect">
      <img src="icon.svg" alt="" width={72} height={72} />
      <h1>Stability Matrix Mobile</h1>
      <p className="muted">
        Active « Remote Access » dans les paramètres de Stability Matrix sur ton PC, puis colle le token ici.
      </p>
      <form onSubmit={submit} className="card stack">
        {!servedByPc && (
          <label>
            Adresse du PC
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://100.x.y.z:7861" />
          </label>
        )}
        <label>
          Token
          <input value={token} onChange={(e) => setToken(e.target.value)} autoCapitalize="off" autoCorrect="off" />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy || !token}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </button>
      </form>
    </div>
  )
}
