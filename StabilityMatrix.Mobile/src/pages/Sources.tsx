import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ModelFolder, SmApi } from '../api'
import { formatBytes } from '../hooks'
import Icon from '../Icon'
import { compact, sanitize, subFolders } from './ModelDetail'
import { Downloads } from './Models'

// The other tabs of SM's model browser: CivArchive, Hugging Face, OpenModelDB.
// Everything goes through the PC, downloads land in the PC's Models folder.

let foldersCache: Promise<ModelFolder[]> | null = null
function useFolders(api: SmApi) {
  const [folders, setFolders] = useState<ModelFolder[]>([])
  useEffect(() => {
    foldersCache ??= api.modelFolders().then((r) => r.folders, () => ((foldersCache = null), []))
    foldersCache.then(setFolders)
  }, [api])
  return folders
}

/** Destination under Models: the category folder and its sub folders. */
function FolderSelect({
  api,
  category,
  value,
  onChange,
}: {
  api: SmApi
  category: string
  value: string
  onChange: (v: string) => void
}) {
  const folders = useFolders(api)
  const subs = useMemo(() => subFolders(folders, category), [folders, category])
  if (subs.length <= 1) return null
  return (
    <select className="grow" value={value} onChange={(e) => onChange(e.target.value)}>
      {subs.map((s) => (
        <option key={s} value={s}>
          {category}/{s}
        </option>
      ))}
    </select>
  )
}

function useInfinite(ref: React.RefObject<HTMLDivElement | null>, more: (() => void) | null) {
  useEffect(() => {
    const el = ref.current
    if (!el || !more) return
    const io = new IntersectionObserver((e) => e[0].isIntersecting && more(), { rootMargin: '600px' })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, more])
}

function SearchBox({ value, onChange, onSubmit, placeholder }: { value: string; onChange: (v: string) => void; onSubmit: () => void; placeholder: string }) {
  return (
    <form
      className="search-box"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <Icon name="search" size={18} />
      <input placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} enterKeyHint="search" />
      {value && (
        <button type="button" className="icon-btn" onClick={() => onChange('')}>
          <Icon name="dismiss" size={16} />
        </button>
      )}
    </form>
  )
}

// ---------------- CivArchive ----------------

interface ArchiveItem {
  id: string
  name: string
  type: string | null
  kind: string
  nsfw: boolean
  downloads: number
  url: string
  baseModel: string | null
  image: string | null
  video: string | null
  deleted: boolean
  username: string | null
  platform: string | null
  installed: boolean
}

const ARCHIVE_SORTS: [string, string][] = [
  ['Top', 'Top'],
  ['Newest', 'Plus récents'],
  ['Relevance', 'Pertinence'],
  ['DeletedNewest', 'Supprimés récemment'],
]

export function ArchiveBrowser({ api }: { api: SmApi }) {
  const [query, setQuery] = useState('')
  const [q, setQ] = useState('')
  const [sort, setSort] = useState('Top')
  const [type, setType] = useState('')
  const [baseModel, setBaseModel] = useState('')
  const [status, setStatus] = useState('All')
  const [nsfw, setNsfw] = useState(false)
  const [items, setItems] = useState<ArchiveItem[]>([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [options, setOptions] = useState<{ baseModels: string[]; modelTypes: string[] }>({ baseModels: [], modelTypes: [] })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<ArchiveItem | null>(null)
  const gen = useRef(0)
  const sentinel = useRef<HTMLDivElement>(null)

  const fetchPage = useCallback(
    async (p: number) => {
      const g = p === 1 ? ++gen.current : gen.current
      setLoading(true)
      setError(null)
      try {
        const params = new URLSearchParams({ sort, status, rating: nsfw ? 'All' : 'Safe', page: String(p) })
        if (q) params.set('query', q)
        if (type) params.set('types', type)
        if (baseModel) params.set('baseModels', baseModel)
        const r = await api.get<{ items: ArchiveItem[]; totalHits: number; page: number; filterOptions: typeof options }>(
          `/api/civarchive/search?${params}`,
        )
        if (g !== gen.current) return
        setItems((old) => (p === 1 ? r.items : [...old, ...r.items.filter((i) => !old.some((o) => o.id === i.id))]))
        setPage(r.page)
        setTotal(r.totalHits)
        if (r.filterOptions?.modelTypes?.length) setOptions(r.filterOptions)
        // Backfill missing pictures like the desktop browser, a few at a time
        for (const it of r.items.filter((i) => !i.image && (i.kind === 'Model' || i.kind === 'File' || i.kind === 'Version')).slice(0, 12)) {
          api
            .get<{ image: string | null }>(`/api/civarchive/image?url=${encodeURIComponent(it.url)}&kind=${it.kind}`)
            .then((x) => x.image && setItems((old) => old.map((o) => (o.id === it.id ? { ...o, image: x.image } : o))))
            .catch(() => {})
        }
      } catch (e) {
        if (g === gen.current) setError(String(e))
      } finally {
        if (g === gen.current) setLoading(false)
      }
    },
    [api, q, sort, type, baseModel, status, nsfw],
  )

  useEffect(() => {
    setItems([])
    fetchPage(1)
  }, [fetchPage])

  useInfinite(sentinel, !loading && items.length < total ? () => fetchPage(page + 1) : null)

  return (
    <div className="stack">
      <SearchBox value={query} onChange={setQuery} onSubmit={() => setQ(query.trim())} placeholder="Rechercher, #tag, @créateur" />
      <div className="chips">
        {ARCHIVE_SORTS.map(([v, l]) => (
          <button key={v} className={`chip ${sort === v ? 'active' : ''}`} onClick={() => setSort(v)}>
            {l}
          </button>
        ))}
      </div>
      <div className="row gap-s wrap">
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Tous les types</option>
          {options.modelTypes.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <select value={baseModel} onChange={(e) => setBaseModel(e.target.value)}>
          <option value="">Tous les modèles de base</option>
          {options.baseModels.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="All">Dispo + supprimés</option>
          <option value="Available">Encore en ligne</option>
          <option value="Deleted">Supprimés de la source</option>
        </select>
        <button className={`chip ${nsfw ? 'active' : ''}`} onClick={() => setNsfw(!nsfw)}>
          NSFW
        </button>
      </div>
      <Downloads api={api} />
      {error && <div className="error">{error}</div>}
      <div className="model-grid browser-grid">
        {items.map((m) => (
          <button key={m.id} className="model-card" onClick={() => (m.kind === 'User' ? setQ(`@${m.username ?? m.name}`) : setSelected(m))}>
            {m.video ? (
              <video src={m.video} muted loop autoPlay playsInline />
            ) : m.image ? (
              <img loading="lazy" src={m.image} alt="" />
            ) : (
              <div className="placeholder">
                <Icon name="checkpoints" size={36} />
              </div>
            )}
            <div className="model-card-top">
              {m.type && <span className="tag">{m.type}</span>}
              {m.kind !== 'Version' && <span className="tag">{m.kind}</span>}
              {m.deleted && <span className="tag danger">Supprimé</span>}
              {m.installed && (
                <span className="tag ok">
                  <Icon name="check" size={12} />
                </span>
              )}
            </div>
            <div className="model-card-info">
              <div className="model-name">{m.name}</div>
              <div className="model-sub ellipsis">
                {[m.baseModel, m.platform, `↓ ${compact(m.downloads)}`].filter(Boolean).join(' · ')}
              </div>
            </div>
          </button>
        ))}
      </div>
      <div ref={sentinel} />
      {loading && <div className="muted center">Chargement…</div>}
      {!loading && !error && items.length === 0 && <div className="muted center">Aucun résultat.</div>}
      {selected && <ArchiveDetail api={api} url={selected.url} kind={selected.kind} onClose={() => setSelected(null)} />}
    </div>
  )
}

interface ArchiveDetails {
  url: string
  name: string
  type: string | null
  username: string | null
  platform: string | null
  downloads: number
  favorites: number
  rating: number
  deletedAt: string | null
  tags: string[]
  description: string | null
  versions: { name: string; href: string | null }[]
  version: {
    name: string
    baseModel: string | null
    description: string | null
    createdAt: string | null
    trigger: string[]
    href: string | null
    images: string[]
    files: { id: string; name: string; type: string | null; sizeKB: number; sha256: string | null; primary: boolean; mirrors: number }[]
  } | null
  hasDownloadUrl: boolean
  isInstalled: boolean
  installedLocation: string | null
  defaultFolder: string
}

function ArchiveDetail({ api, url, kind, onClose }: { api: SmApi; url: string; kind: string; onClose: () => void }) {
  const [current, setCurrent] = useState({ url, kind })
  const [d, setD] = useState<ArchiveDetails | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sub, setSub] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [showDesc, setShowDesc] = useState(false)

  useEffect(() => {
    setD(null)
    setError(null)
    api
      .get<ArchiveDetails>(`/api/civarchive/details?url=${encodeURIComponent(current.url)}&kind=${current.kind}`)
      .then(setD, (e) => setError(String(e)))
  }, [api, current])

  const category = d?.defaultFolder.split('/')[0] ?? ''
  const download = async (fileId?: string) => {
    setStatus('Envoi au PC…')
    try {
      const folder = sub ? `${d!.defaultFolder}/${sub}` : d!.defaultFolder
      const r = await api.post<{ folder: string }>('/api/civarchive/download', { url: d!.url, fileId, folder })
      setStatus(`Téléchargement lancé dans ${r.folder}`)
    } catch (e) {
      setStatus(String(e))
    }
  }

  return (
    <div className="sheet model-sheet" onClick={onClose}>
      <div className="sheet-body model-detail" onClick={(e) => e.stopPropagation()}>
        <div className="row gap model-detail-head">
          <div className="grow stack-tight">
            <div className="title">{d?.name ?? (error ? 'Erreur' : 'Chargement…')}</div>
            <div className="muted small">{[d?.username && `par ${d.username}`, d?.platform].filter(Boolean).join(' · ')}</div>
          </div>
          <button className="icon-btn" aria-label="Fermer" onClick={onClose}>
            <Icon name="dismiss" />
          </button>
        </div>
        {error && <div className="error">{error}</div>}
        {d && (
          <div className="model-detail-body">
            <div className="model-gallery">
              {d.version?.images.length ? (
                d.version.images.map((u) => <img key={u} src={u} loading="lazy" alt="" />)
              ) : (
                <div className="placeholder">{d.type}</div>
              )}
            </div>
            <div className="stack">
              <div className="row wrap gap-s">
                {d.type && <span className="pill">{d.type}</span>}
                {d.version?.baseModel && <span className="pill">{d.version.baseModel}</span>}
                {d.isInstalled && <span className="pill ok">Sur le PC</span>}
                {d.deletedAt && <span className="pill danger">Supprimé de la source</span>}
                <span className="muted small">
                  ↓ {compact(d.downloads)} · ♥ {compact(d.favorites)}
                </span>
              </div>
              {d.versions.length > 1 && (
                <>
                  <div className="section-title">Versions</div>
                  <div className="chips wrap">
                    {d.versions.map((v) => (
                      <button
                        key={v.href ?? v.name}
                        className={`chip ${v.href === d.version?.href || v.name === d.version?.name ? 'active' : ''}`}
                        onClick={() => v.href && setCurrent({ url: v.href, kind: 'Version' })}
                      >
                        {v.name}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {d.version && (
                <div className="card stack">
                  <div className="kv">
                    <span>Version</span>
                    <b>{d.version.name}</b>
                    <span>Publiée</span>
                    <b>{d.version.createdAt ? new Date(d.version.createdAt).toLocaleDateString() : '–'}</b>
                    {d.installedLocation && (
                      <>
                        <span>Sur le PC</span>
                        <b className="ellipsis">{d.installedLocation}</b>
                      </>
                    )}
                  </div>
                  <div className="row gap-s">
                    <FolderSelect api={api} category={category} value={sub} onChange={setSub} />
                  </div>
                  {d.version.files.map((f) => (
                    <div key={f.id} className="file-row row gap-s">
                      <div className="grow stack-tight">
                        <span className="ellipsis small">{f.name}</span>
                        <span className="muted small">
                          {formatBytes(f.sizeKB * 1024)}
                          {f.primary ? ' · principal' : ''} · {f.mirrors} miroir{f.mirrors > 1 ? 's' : ''}
                        </span>
                      </div>
                      <button className={f.primary ? 'primary small' : 'small'} disabled={!f.mirrors} onClick={() => download(f.id)}>
                        <Icon name="downloadArrow" size={16} />
                      </button>
                    </div>
                  ))}
                  {!d.hasDownloadUrl && <div className="muted small">Aucun miroir téléchargeable (gratuit) pour cette version.</div>}
                  {status && <div className="muted small">{status}</div>}
                </div>
              )}
              {!!d.version?.trigger.length && (
                <div className="chips wrap">
                  {d.version.trigger.map((w) => (
                    <button key={w} className="chip" onClick={() => navigator.clipboard?.writeText(w)}>
                      {w}
                    </button>
                  ))}
                </div>
              )}
              {d.description && (
                <>
                  <button className="ghost section-toggle" onClick={() => setShowDesc(!showDesc)}>
                    Description {showDesc ? '▴' : '▾'}
                  </button>
                  {showDesc && <div className="html-desc" dangerouslySetInnerHTML={{ __html: sanitize(d.description) }} />}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------- Hugging Face ----------------

interface CuratedGroup {
  category: string
  items: { name: string; repo: string; files: string[]; license: string; loginRequired: boolean; folder: string; exists: boolean }[]
}
interface HfFile {
  path: string
  size: number
  sha256: string | null
  folder: string
  installed: boolean
}

export function HfBrowser({ api }: { api: SmApi }) {
  const [curated, setCurated] = useState<CuratedGroup[] | null>(null)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('downloads')
  const [results, setResults] = useState<{ id: string; downloads: number; likes: number; pipelineTag: string | null }[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [repo, setRepo] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const sentinel = useRef<HTMLDivElement>(null)

  const loadCurated = useCallback(() => api.get<CuratedGroup[]>('/api/huggingface/curated').then(setCurated, (e) => setError(String(e))), [api])
  useEffect(() => {
    loadCurated()
  }, [loadCurated])

  const search = useCallback(
    async (more: string | null) => {
      const q = query.trim()
      if (!q) return setResults(null)
      // "author/name" or a huggingface.co link opens the repo directly, like the desktop page
      const direct = q.match(/^(?:https?:\/\/huggingface\.co\/)?([\w.-]+\/[\w.-]+)\/?$/)
      if (direct && !more) {
        setRepo(direct[1])
        return
      }
      setLoading(true)
      setError(null)
      try {
        const r = await api.get<{ items: NonNullable<typeof results>; nextCursor: string | null }>(
          `/api/huggingface/search?query=${encodeURIComponent(q)}&sort=${sort}${more ? `&cursor=${encodeURIComponent(more)}` : ''}`,
        )
        setResults((old) => (more ? [...(old ?? []), ...r.items] : r.items))
        setCursor(r.nextCursor)
      } catch (e) {
        setError(String(e))
      } finally {
        setLoading(false)
      }
    },
    [api, query, sort],
  )

  useInfinite(sentinel, results && cursor && !loading ? () => search(cursor) : null)

  async function getCurated(i: CuratedGroup['items'][number]) {
    setStatus(`Envoi de ${i.name} au PC…`)
    try {
      await api.post('/api/huggingface/curated/download', { repo: i.repo, name: i.name })
      setStatus(`${i.name} : téléchargement lancé dans ${i.folder}`)
    } catch (e) {
      setStatus(String(e))
    }
  }

  return (
    <div className="stack">
      <div className="row gap-s">
        <div className="grow">
          <SearchBox
            value={query}
            onChange={(v) => {
              setQuery(v)
              if (!v) setResults(null)
            }}
            onSubmit={() => search(null)}
            placeholder="Rechercher ou auteur/repo"
          />
        </div>
        {results && (
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="downloads">Téléchargements</option>
            <option value="likes">Likes</option>
            <option value="lastModified">Récents</option>
          </select>
        )}
      </div>
      <Downloads api={api} />
      {status && <div className="muted small">{status}</div>}
      {error && <div className="error">{error}</div>}

      {results ? (
        <div className="list-card card">
          {results.map((r) => (
            <button key={r.id} className="list-row" onClick={() => setRepo(r.id)}>
              <div className="grow stack-tight">
                <span className="ellipsis">{r.id}</span>
                <span className="muted small">
                  {[r.pipelineTag, `↓ ${compact(r.downloads)}`, `♥ ${compact(r.likes)}`].filter(Boolean).join(' · ')}
                </span>
              </div>
              <Icon name="chevron" size={16} />
            </button>
          ))}
          {results.length === 0 && !loading && <div className="muted center">Aucun résultat.</div>}
          <div ref={sentinel} />
        </div>
      ) : (
        curated?.map((g) => (
          <div key={g.category} className="stack-tight">
            <div className="section-title">{g.category}</div>
            <div className="list-card card">
              {g.items.map((i) => (
                <div key={i.repo + i.name} className="list-row">
                  <div className="grow stack-tight">
                    <span className="ellipsis">{i.name}</span>
                    <span className="muted small ellipsis">
                      {i.repo} · {i.license}
                      {i.loginRequired ? ' · connexion HF requise' : ''}
                    </span>
                  </div>
                  {i.exists ? (
                    <Icon name="check" className="ok-icon" />
                  ) : (
                    <button className="small" onClick={() => getCurated(i)} title={`Télécharger dans ${i.folder}`}>
                      <Icon name="downloadArrow" size={16} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))
      )}
      {loading && <div className="muted center">Chargement…</div>}
      {repo && <HfRepo api={api} id={repo} onClose={() => setRepo(null)} />}
    </div>
  )
}

function HfRepo({ api, id, onClose }: { api: SmApi; id: string; onClose: () => void }) {
  const [data, setData] = useState<{ files: HfFile[]; folders: string[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dest, setDest] = useState<Record<string, string>>({})
  const [sub, setSub] = useState('')
  const [onlyModels, setOnlyModels] = useState(true)
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => {
    api.get<{ files: HfFile[]; folders: string[] }>(`/api/huggingface/repo?id=${encodeURIComponent(id)}`).then(setData, (e) => setError(String(e)))
  }, [api, id])

  const files = (data?.files ?? []).filter((f) => !onlyModels || /\.(safetensors|ckpt|pt|pth|bin|gguf|sft|onnx)$/i.test(f.path))

  async function get(f: HfFile) {
    const folder = dest[f.path] ?? f.folder
    setStatus(`Envoi de ${f.path}…`)
    try {
      const r = await api.post<{ folder: string }>('/api/huggingface/download', { repo: id, path: f.path, folder, subFolder: sub || undefined, sha256: f.sha256 })
      setStatus(`${f.path.split('/').pop()} : téléchargement lancé dans ${r.folder}`)
    } catch (e) {
      setStatus(String(e))
    }
  }

  return (
    <div className="sheet model-sheet" onClick={onClose}>
      <div className="sheet-body stack" onClick={(e) => e.stopPropagation()}>
        <div className="row gap model-detail-head">
          <div className="grow title ellipsis">{id}</div>
          <a className="icon-btn" href={`https://huggingface.co/${id}`} target="_blank" rel="noreferrer">
            <Icon name="open" size={18} />
          </a>
          <button className="icon-btn" aria-label="Fermer" onClick={onClose}>
            <Icon name="dismiss" />
          </button>
        </div>
        {error && <div className="error">{error}</div>}
        {!data && !error && <div className="muted">Chargement…</div>}
        {data && (
          <>
            <div className="row gap-s wrap">
              <button className={`chip ${onlyModels ? 'active' : ''}`} onClick={() => setOnlyModels(!onlyModels)}>
                Fichiers de modèle seulement
              </button>
              <input className="grow" placeholder="Sous-dossier (optionnel)" value={sub} onChange={(e) => setSub(e.target.value)} />
            </div>
            <div className="list-card card">
              {files.map((f) => (
                <div key={f.path} className="list-row">
                  <div className="grow stack-tight">
                    <span className="ellipsis small">{f.path}</span>
                    <span className="muted small">{formatBytes(f.size)}</span>
                  </div>
                  {f.installed ? (
                    <Icon name="check" className="ok-icon" />
                  ) : (
                    <>
                      <select className="compact" value={dest[f.path] ?? f.folder} onChange={(e) => setDest({ ...dest, [f.path]: e.target.value })}>
                        {data.folders.map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                      <button className="small" onClick={() => get(f)}>
                        <Icon name="downloadArrow" size={16} />
                      </button>
                    </>
                  )}
                </div>
              ))}
              {files.length === 0 && <div className="muted center small">Aucun fichier de modèle.</div>}
            </div>
            {status && <div className="muted small">{status}</div>}
          </>
        )}
      </div>
    </div>
  )
}

// ---------------- OpenModelDB ----------------

interface OmdbModel {
  id: string
  name: string
  author: string | null
  architecture: string | null
  scale: number | null
  date: string | null
  license: string | null
  tags: string[] | null
  size: string[] | null
  description: string | null
  thumbnail: string | null
  images: string[] | null
  folder: string | null
  resources: { platform: string | null; type: string | null; size: number; installed: boolean }[] | null
}

const OMDB_SORTS: [string, string][] = [
  ['date', 'Plus récents'],
  ['scaleDesc', 'Échelle ↓'],
  ['scaleAsc', 'Échelle ↑'],
  ['name', 'Nom'],
]

export function OmdbBrowser({ api }: { api: SmApi }) {
  const [models, setModels] = useState<OmdbModel[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [scale, setScale] = useState(0)
  const [sort, setSort] = useState('date')
  const [limit, setLimit] = useState(60)
  const [selected, setSelected] = useState<OmdbModel | null>(null)
  const sentinel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.get<OmdbModel[]>('/api/openmodeldb/models').then(setModels, (e) => setError(String(e)))
  }, [api])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = (models ?? []).filter(
      (m) =>
        (!scale || m.scale === scale) &&
        (!q || [m.name, m.author, m.architecture, ...(m.tags ?? [])].some((x) => x?.toLowerCase().includes(q))),
    )
    if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name))
    if (sort === 'scaleDesc') list.sort((a, b) => (b.scale ?? 0) - (a.scale ?? 0))
    if (sort === 'scaleAsc') list.sort((a, b) => (a.scale ?? 0) - (b.scale ?? 0))
    return list
  }, [models, query, scale, sort])

  useEffect(() => setLimit(60), [query, scale, sort])
  useInfinite(sentinel, filtered.length > limit ? () => setLimit((l) => l + 60) : null)

  return (
    <div className="stack">
      <SearchBox value={query} onChange={setQuery} onSubmit={() => {}} placeholder="Nom, auteur, architecture, tag" />
      <div className="row gap-s wrap">
        <select value={sort} onChange={(e) => setSort(e.target.value)}>
          {OMDB_SORTS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        {[0, 1, 2, 4, 8].map((s) => (
          <button key={s} className={`chip ${scale === s ? 'active' : ''}`} onClick={() => setScale(s)}>
            {s ? `${s}x` : 'Toutes échelles'}
          </button>
        ))}
      </div>
      <Downloads api={api} />
      {error && <div className="error">{error}</div>}
      {!models && !error && <div className="muted center">Chargement…</div>}
      <div className="model-grid browser-grid">
        {filtered.slice(0, limit).map((m) => (
          <button key={m.id} className="model-card" onClick={() => setSelected(m)}>
            {m.thumbnail ? (
              <img loading="lazy" src={m.thumbnail} alt="" />
            ) : (
              <div className="placeholder">
                <Icon name="image" size={36} />
              </div>
            )}
            <div className="model-card-top">
              {m.scale && <span className="tag accent">{m.scale}x</span>}
              {m.architecture && <span className="tag">{m.architecture}</span>}
              {m.resources?.some((r) => r.installed) && (
                <span className="tag ok">
                  <Icon name="check" size={12} />
                </span>
              )}
            </div>
            <div className="model-card-info">
              <div className="model-name">{m.name}</div>
              <div className="model-sub ellipsis">{[m.author, m.date].filter(Boolean).join(' · ')}</div>
            </div>
          </button>
        ))}
      </div>
      <div ref={sentinel} />
      {selected && <OmdbDetail api={api} m={selected} onClose={() => setSelected(null)} />}
    </div>
  )
}

function OmdbDetail({ api, m, onClose }: { api: SmApi; m: OmdbModel; onClose: () => void }) {
  const [sub, setSub] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const get = async (i: number) => {
    setStatus('Envoi au PC…')
    try {
      const r = await api.post<{ folder: string }>('/api/openmodeldb/download', { id: m.id, resource: i, subFolder: sub || undefined })
      setStatus(`Téléchargement lancé dans ${r.folder}`)
    } catch (e) {
      setStatus(String(e))
    }
  }
  return (
    <div className="sheet model-sheet" onClick={onClose}>
      <div className="sheet-body model-detail" onClick={(e) => e.stopPropagation()}>
        <div className="row gap model-detail-head">
          <div className="grow stack-tight">
            <div className="title">{m.name}</div>
            <div className="muted small">{m.author ? `par ${m.author}` : ''}</div>
          </div>
          <a className="icon-btn" href={`https://openmodeldb.info/models/${m.id}`} target="_blank" rel="noreferrer">
            <Icon name="open" size={18} />
          </a>
          <button className="icon-btn" aria-label="Fermer" onClick={onClose}>
            <Icon name="dismiss" />
          </button>
        </div>
        <div className="model-detail-body">
          <div className="model-gallery">
            {(m.images?.length ? m.images : m.thumbnail ? [m.thumbnail] : []).map((u) => (
              <img key={u} src={u} loading="lazy" alt="" />
            ))}
          </div>
          <div className="stack">
            <div className="row wrap gap-s">
              {m.scale && <span className="pill accent">{m.scale}x</span>}
              {m.architecture && <span className="pill">{m.architecture}</span>}
              {m.license && <span className="pill">{m.license}</span>}
              {m.tags?.map((t) => (
                <span key={t} className="pill">
                  {t}
                </span>
              ))}
            </div>
            {m.description && <div className="html-desc" style={{ whiteSpace: 'pre-wrap' }}>{m.description}</div>}
            <div className="card stack">
              {m.folder && <FolderSelect api={api} category={m.folder} value={sub} onChange={setSub} />}
              {m.resources?.map((r, i) => (
                <div key={i} className="file-row row gap-s">
                  <div className="grow stack-tight">
                    <span className="small">
                      {r.platform} (.{r.type})
                    </span>
                    <span className="muted small">{formatBytes(r.size)}</span>
                  </div>
                  {r.installed ? (
                    <Icon name="check" className="ok-icon" />
                  ) : (
                    <button className="primary small" onClick={() => get(i)}>
                      <Icon name="downloadArrow" size={16} /> Télécharger
                    </button>
                  )}
                </div>
              ))}
              {status && <div className="muted small">{status}</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
