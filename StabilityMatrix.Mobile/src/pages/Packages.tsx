import { useCallback, useEffect, useRef, useState } from 'react'
import Icon from '../Icon'
import type { Package, SmApi } from '../api'
import { usePoll } from '../hooks'

export default function Packages({ api }: { api: SmApi }) {
  const [packages, setPackages] = useState<Package[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [consoleFor, setConsoleFor] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setPackages(await api.packages())
    } catch (e) {
      setError(String(e))
    }
  }, [api])

  usePoll(refresh, 3000)

  async function toggle(p: Package) {
    setBusy(p.id)
    setError(null)
    try {
      if (p.isRunning) await api.stopPackage(p.id)
      else await api.startPackage(p.id)
      await refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }

  if (!packages) return <div className="muted pad">Chargement…</div>

  return (
    <div className="stack">

      {error && <div className="error">{error}</div>}
      {packages.length === 0 && <div className="muted">Aucun package installé.</div>}
      {packages.map((p) => (
        <div key={p.id} className="card">
          <div className="row">
            <div className="grow">
              <div className="title">{p.name ?? p.packageName}</div>
              <div className="muted small">
                {p.packageName} {p.version && `· ${p.version}`}
              </div>
            </div>
            <span className={`dot ${p.isRunning ? (p.webUiUrl ? 'on' : 'starting') : ''}`} />
          </div>
          <div className="row gap">
            <button
              className={`grow launch ${p.isRunning ? 'danger' : 'primary'}`}
              disabled={busy === p.id}
              onClick={() => toggle(p)}
            >
              <Icon name={p.isRunning ? 'stop' : 'rocket'} size={16} />
              {busy === p.id ? '…' : p.isRunning ? 'Arrêter' : 'Lancer'}
            </button>
            {p.isRunning && (
              <button className="ghost" onClick={() => setConsoleFor(consoleFor === p.id ? null : p.id)}>
                Console
              </button>
            )}
          </div>
          {consoleFor === p.id && <ConsoleView api={api} id={p.id} />}
        </div>
      ))}
    </div>
  )
}

function ConsoleView({ api, id }: { api: SmApi; id: string }) {
  const [lines, setLines] = useState<string[]>([])
  const ref = useRef<HTMLPreElement>(null)

  usePoll(
    useCallback(async () => {
      try {
        setLines((await api.console(id, 300)).lines)
      } catch {
        /* ignore */
      }
    }, [api, id]),
    1500,
  )

  useEffect(() => {
    ref.current?.scrollTo(0, ref.current.scrollHeight)
  }, [lines])

  return (
    <pre ref={ref} className="console">
      {lines.join('\n')}
    </pre>
  )
}
