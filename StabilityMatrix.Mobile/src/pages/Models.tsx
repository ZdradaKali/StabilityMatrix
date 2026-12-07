import { useCallback, useEffect, useState } from 'react'
import type { Download, Model, SmApi } from '../api'
import { formatBytes, usePoll } from '../hooks'

export default function Models({ api }: { api: SmApi }) {
  const [types, setTypes] = useState<{ type: string; count: number }[]>([])
  const [type, setType] = useState<string>('')
  const [search, setSearch] = useState('')
  const [models, setModels] = useState<Model[] | null>(null)
  const [selected, setSelected] = useState<Model | null>(null)
  const [showDownload, setShowDownload] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api.modelTypes().then((t) => {
      setTypes(t)
      if (!type && t.length) setType(t.find((x) => x.type === 'Lora')?.type ?? t[0].type)
    }, (e) => setError(String(e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])

  const load = useCallback(async () => {
    if (!type) return
    try {
      setModels(await api.models(type, search || undefined))
    } catch (e) {
      setError(String(e))
    }
  }, [api, type, search])

  useEffect(() => {
    const t = setTimeout(load, 250)
    return () => clearTimeout(t)
  }, [load])

  async function remove(m: Model) {
    if (!confirm(`Supprimer ${m.fileName} du PC ?`)) return
    try {
      await api.deleteModel(m.relativePath)
      setSelected(null)
      await load()
    } catch (e) {
      setError(String(e))
    }
  }

  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Modèles</h2>
        <button className="ghost small" onClick={() => api.refreshModels().then(() => setTimeout(load, 1500))}>
          ↻
        </button>
        <button className="primary small" onClick={() => setShowDownload(true)}>
          + Civitai
        </button>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="chips">
        {types.map((t) => (
          <button key={t.type} className={`chip ${t.type === type ? 'active' : ''}`} onClick={() => setType(t.type)}>
            {t.type} <span className="muted">{t.count}</span>
          </button>
        ))}
      </div>
      <input placeholder="Rechercher…" value={search} onChange={(e) => setSearch(e.target.value)} />
      <Downloads api={api} />
      {!models && <div className="muted">Chargement…</div>}
      <div className="model-grid">
        {models?.map((m) => (
          <button key={m.relativePath} className="model-card" onClick={() => setSelected(m)}>
            {m.hasPreview ? (
              <img loading="lazy" src={api.url('/api/models/preview', { path: m.relativePath })} alt="" />
            ) : (
              <div className="placeholder">{m.type}</div>
            )}
            <div className="model-name">{m.name}</div>
            {m.baseModel && <div className="badge">{m.baseModel}</div>}
            {m.hasUpdate && <div className="badge update">MAJ</div>}
          </button>
        ))}
      </div>

      {selected && (
        <div className="sheet" onClick={() => setSelected(null)}>
          <div className="sheet-body stack" onClick={(e) => e.stopPropagation()}>
            <div className="title">{selected.name}</div>
            <div className="muted small">{selected.relativePath}</div>
            {selected.version && <div>Version : {selected.version}</div>}
            {selected.baseModel && <div>Base : {selected.baseModel}</div>}
            {selected.trainedWords && selected.trainedWords.length > 0 && (
              <div>
                Mots-clés :{' '}
                {selected.trainedWords.map((w) => (
                  <button key={w} className="chip" onClick={() => navigator.clipboard?.writeText(w)}>
                    {w}
                  </button>
                ))}
              </div>
            )}
            {selected.civitModelId && (
              <a href={`https://civitai.com/models/${selected.civitModelId}`} target="_blank" rel="noreferrer">
                Voir sur Civitai
              </a>
            )}
            <button className="danger" onClick={() => remove(selected)}>
              Supprimer
            </button>
          </div>
        </div>
      )}

      {showDownload && <CivitaiDownload api={api} onClose={() => setShowDownload(false)} />}
    </div>
  )
}

function Downloads({ api }: { api: SmApi }) {
  const [downloads, setDownloads] = useState<Download[]>([])
  usePoll(
    useCallback(async () => {
      try {
        setDownloads((await api.downloads()).filter((d) => d.state !== 'Success'))
      } catch {
        /* ignore */
      }
    }, [api]),
    2000,
  )
  if (!downloads.length) return null
  return (
    <div className="card stack">
      {downloads.map((d) => (
        <div key={d.id}>
          <div className="row small">
            <span className="grow ellipsis">{d.fileName}</span>
            <span className="muted">
              {d.state} · {formatBytes(d.downloadedBytes)}
              {d.totalBytes ? ` / ${formatBytes(d.totalBytes)}` : ''}
            </span>
          </div>
          <progress max={d.totalBytes || 1} value={d.downloadedBytes} />
        </div>
      ))}
    </div>
  )
}

function CivitaiDownload({ api, onClose }: { api: SmApi; onClose: () => void }) {
  const [link, setLink] = useState('')
  const [status, setStatus] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    // Accepts https://civitai.com/models/123?modelVersionId=456 or a bare id
    const modelId = Number(link.match(/models\/(\d+)/)?.[1] ?? link.trim())
    const versionId = Number(link.match(/modelVersionId=(\d+)/)?.[1]) || undefined
    if (!modelId) {
      setStatus('Lien ou ID invalide')
      return
    }
    setStatus('Envoi…')
    try {
      const r = await api.downloadCivitai(modelId, versionId)
      setStatus(r.started ? `Téléchargement lancé dans ${r.folder}` : 'Déjà présent, rien à télécharger')
    } catch (err) {
      setStatus(String(err))
    }
  }

  return (
    <div className="sheet" onClick={onClose}>
      <form className="sheet-body stack" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="title">Télécharger depuis Civitai</div>
        <input placeholder="Lien Civitai ou ID du modèle" value={link} onChange={(e) => setLink(e.target.value)} />
        <button className="primary">Télécharger sur le PC</button>
        {status && <div className="muted small">{status}</div>}
      </form>
    </div>
  )
}
