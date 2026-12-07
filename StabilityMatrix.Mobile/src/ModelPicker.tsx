import { useMemo, useState } from 'react'
import type { SmApi } from './api'

export interface PickerModel {
  path: string
  name: string
  version: string | null
  fileName: string
  previewPath: string | null
  isDiffusionModel: boolean
  baseModel: string | null
}

/** Model picker like the one of Stability Matrix: preview, name, version, file and a base model badge. */
export default function ModelPicker({
  api,
  models,
  value,
  disabled,
  onChange,
}: {
  api: SmApi
  models: PickerModel[]
  value: string | null
  disabled?: boolean
  onChange: (path: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const current = models.find((m) => m.path === value)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = q
      ? models.filter((m) =>
          [m.name, m.fileName, m.baseModel ?? ''].some((x) => x.toLowerCase().includes(q)),
        )
      : models
    return [...list].sort((a, b) => a.name.localeCompare(b.name))
  }, [models, search])

  return (
    <>
      <button className="model-pick" disabled={disabled} onClick={() => setOpen(true)}>
        {current ? <ModelRow api={api} m={current} /> : <span className="muted">Choisir un modèle…</span>}
        <span className="muted">▾</span>
      </button>
      {open && (
        <div className="sheet" onClick={() => setOpen(false)}>
          <div className="sheet-body stack picker" onClick={(e) => e.stopPropagation()}>
            <input autoFocus placeholder="Rechercher un modèle…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="picker-list">
              {filtered.map((m) => (
                <button
                  key={m.path}
                  className={`picker-item ${m.path === value ? 'active' : ''}`}
                  onClick={() => {
                    onChange(m.path)
                    setOpen(false)
                  }}
                >
                  <ModelRow api={api} m={m} />
                </button>
              ))}
              {filtered.length === 0 && <div className="muted small pad">Aucun modèle</div>}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function ModelRow({ api, m }: { api: SmApi; m: PickerModel }) {
  const badge = m.baseModel ?? (m.isDiffusionModel ? 'Diffusion' : null)
  return (
    <span className="model-row">
      {m.previewPath ? (
        <img loading="lazy" src={api.url('/api/models/preview', { path: m.previewPath })} alt="" />
      ) : (
        <span className="model-thumb">{m.name.slice(0, 1).toUpperCase()}</span>
      )}
      <span className="model-text">
        <span className="title ellipsis">{m.name}</span>
        {m.version && <span className="small ellipsis">{m.version}</span>}
        <span className="small muted ellipsis">{m.fileName}</span>
      </span>
      {badge && <span className="model-badge">{badge}</span>}
    </span>
  )
}
