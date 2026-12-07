import { useCallback, useEffect, useState } from 'react'
import type { Download, Model, ModelFolder, SmApi } from '../api'
import { formatBytes, usePoll } from '../hooks'
import Icon from '../Icon'
import ModelDetail from './ModelDetail'

// Checkpoint manager: folder tree with counts, search, sort, update badges, and the model page.

const SORTS: [string, string][] = [
  ['', 'Chemin'],
  ['name', 'Nom'],
  ['base', 'Modèle de base'],
  ['date', 'Date d’import'],
  ['size', 'Taille'],
]

function findFolder(folders: ModelFolder[], path: string): ModelFolder | null {
  for (const f of folders) {
    if (f.path === path) return f
    const c = findFolder(f.children, path)
    if (c) return c
  }
  return null
}

export default function Models({ api, onBrowse }: { api: SmApi; onBrowse?: () => void }) {
  const [tree, setTree] = useState<{ total: number; folders: ModelFolder[] } | null>(null)
  const [folder, setFolder] = useState('')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState(() => localStorage.getItem('sm-models-sort') ?? '')
  const [updatesOnly, setUpdatesOnly] = useState(false)
  const [models, setModels] = useState<Model[] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [showDownload, setShowDownload] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadTree = useCallback(() => api.modelFolders().then(setTree, (e) => setError(String(e))), [api])
  useEffect(() => {
    loadTree()
  }, [loadTree])

  const load = useCallback(async () => {
    try {
      setModels(await api.modelList({ folder, search, sort, updatesOnly }))
      setError(null)
    } catch (e) {
      setError(String(e))
    }
  }, [api, folder, search, sort, updatesOnly])

  useEffect(() => {
    const t = setTimeout(load, 250)
    return () => clearTimeout(t)
  }, [load])

  const reload = () => {
    loadTree()
    load()
  }

  async function refresh() {
    await api.refreshModels()
    setTimeout(reload, 1500)
  }

  async function checkUpdates() {
    setStatus('Vérification des mises à jour sur CivitAI…')
    try {
      const r = await api.checkUpdates()
      setStatus(r.updates ? `${r.updates} modèle(s) avec une mise à jour` : 'Tout est à jour')
      reload()
    } catch (e) {
      setStatus(String(e))
    }
  }

  async function newFolder() {
    const name = prompt(`Nouveau dossier dans ${folder || 'Models'}`)
    if (!name) return
    try {
      const r = await api.createFolder(folder, name)
      setStatus(`Dossier ${r.path} créé (il apparaîtra quand il contiendra un modèle)`)
    } catch (e) {
      setStatus(String(e))
    }
  }

  const parts = folder ? folder.split('/') : []
  const current = folder ? findFolder(tree?.folders ?? [], folder) : null
  const children = folder ? (current?.children ?? []) : (tree?.folders ?? [])
  const updates = models?.filter((m) => m.hasUpdate).length ?? 0

  return (
    <div className="models-layout">
      {/* Tablet: folder tree like SM's left pane */}
      <aside className="folder-tree card">
        <button className={`tree-item ${folder === '' ? 'active' : ''}`} onClick={() => setFolder('')}>
          <Icon name="folderFilled" size={18} />
          <span className="grow ellipsis">Tous les modèles</span>
          <span className="muted">{tree?.total ?? ''}</span>
        </button>
        {tree?.folders.map((f) => <TreeNode key={f.path} f={f} depth={0} folder={folder} onPick={setFolder} />)}
      </aside>

      <div className="stack models-main">
        <div className="row gap-s">
          <div className="search-box grow">
            <Icon name="search" size={18} />
            <input placeholder="Rechercher…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button className="icon-btn" title="Actualiser" onClick={refresh}>
            <Icon name="refresh" />
          </button>
          {onBrowse && (
            <button className="primary small" onClick={onBrowse}>
              <Icon name="browser" size={18} /> Explorer
            </button>
          )}
        </div>

        {/* Phone: breadcrumb + sub folders as chips */}
        <div className="folder-chips stack-tight">
          <div className="chips">
            <button className={`chip ${folder === '' ? 'active' : ''}`} onClick={() => setFolder('')}>
              Tous <span className="muted">{tree?.total ?? ''}</span>
            </button>
            {parts.map((p, i) => {
              const path = parts.slice(0, i + 1).join('/')
              return (
                <button key={path} className={`chip ${path === folder ? 'active' : ''}`} onClick={() => setFolder(path)}>
                  {i > 0 && '› '}
                  {p}
                </button>
              )
            })}
          </div>
          {children.length > 0 && (
            <div className="chips">
              {children.map((c) => (
                <button key={c.path} className="chip" onClick={() => setFolder(c.path)}>
                  <Icon name="folder" size={14} /> {c.name} <span className="muted">{c.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="row gap-s wrap">
          <select value={sort} onChange={(e) => (setSort(e.target.value), localStorage.setItem('sm-models-sort', e.target.value))}>
            {SORTS.map(([v, l]) => (
              <option key={v} value={v}>
                Tri : {l}
              </option>
            ))}
          </select>
          <button className={`chip ${updatesOnly ? 'active' : ''}`} onClick={() => setUpdatesOnly(!updatesOnly)}>
            <Icon name="sparkle" size={14} /> Mises à jour{!updatesOnly && updates ? ` (${updates})` : ''}
          </button>
          <span className="grow" />
          <button className="ghost small" onClick={checkUpdates} title="Vérifier les mises à jour sur CivitAI">
            <Icon name="sync" size={16} /> Vérifier
          </button>
          <button className="ghost small" onClick={newFolder} title="Nouveau dossier">
            <Icon name="add" size={16} /> Dossier
          </button>
          <button className="ghost small" onClick={() => setShowDownload(true)} title="Télécharger depuis un lien CivitAI">
            <Icon name="link" size={16} /> Lien
          </button>
        </div>

        {status && <div className="muted small">{status}</div>}
        {error && <div className="error">{error}</div>}
        <Downloads api={api} />
        {!models && <div className="muted">Chargement…</div>}
        {models?.length === 0 && <div className="muted">Aucun modèle ici.</div>}

        <div className="model-grid">
          {models?.map((m) => (
            <button key={m.relativePath} className="model-card" onClick={() => setSelected(m.relativePath)}>
              {m.hasPreview ? (
                <img loading="lazy" src={api.url('/api/models/preview', { path: m.relativePath })} alt="" />
              ) : (
                <div className="placeholder">
                  <Icon name="checkpoints" size={36} />
                </div>
              )}
              <div className="model-card-top">
                <span className="tag">{m.type}</span>
                {m.hasUpdate && <span className="tag accent">MAJ</span>}
              </div>
              <div className="model-card-info">
                <div className="model-name">{m.name}</div>
                <div className="model-sub ellipsis">
                  {[m.version, m.baseModel].filter(Boolean).join(' · ') || m.fileName}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {selected && (
        <ModelDetail api={api} localPath={selected} onClose={() => setSelected(null)} onChanged={reload} />
      )}
      {showDownload && <CivitaiDownload api={api} onClose={() => setShowDownload(false)} />}
    </div>
  )
}

function TreeNode({
  f,
  depth,
  folder,
  onPick,
}: {
  f: ModelFolder
  depth: number
  folder: string
  onPick: (p: string) => void
}) {
  const open = folder === f.path || folder.startsWith(f.path + '/')
  return (
    <>
      <button
        className={`tree-item ${folder === f.path ? 'active' : ''}`}
        style={{ paddingLeft: 10 + depth * 16 }}
        onClick={() => onPick(f.path)}
      >
        <Icon name={open ? 'folderFilled' : 'folder'} size={18} />
        <span className="grow ellipsis">{f.name}</span>
        <span className="muted">{f.count}</span>
      </button>
      {open && f.children.map((c) => <TreeNode key={c.path} f={c} depth={depth + 1} folder={folder} onPick={onPick} />)}
    </>
  )
}

export function Downloads({ api }: { api: SmApi }) {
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
