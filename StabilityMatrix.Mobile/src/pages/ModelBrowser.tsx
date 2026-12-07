import { useCallback, useEffect, useRef, useState } from 'react'
import type { CivitCard, CivitOptions, SmApi } from '../api'
import Icon from '../Icon'
import ModelDetail, { civitOptions, compact } from './ModelDetail'
import { Downloads } from './Models'
import { ArchiveBrowser, HfBrowser, OmdbBrowser } from './Sources'

// Model browser (CivitAI tab of SM's model browser), queried through the PC so installed
// versions and updates are known, and downloads land on the PC.

const SORT_LABELS: Record<string, string> = {
  HighestRated: 'Mieux notés',
  MostDownloaded: 'Plus téléchargés',
  Newest: 'Plus récents',
  Installed: 'Installés',
  Favorites: 'Favoris',
}
const PERIOD_LABELS: Record<string, string> = {
  AllTime: 'Depuis toujours',
  Year: 'Année',
  Month: 'Mois',
  Week: 'Semaine',
  Day: 'Jour',
}

const SAVED = 'sm-browser-filters'
type Filters = { query: string; sort: string; period: string; type: string; baseModels: string[] }
const DEFAULTS: Filters = { query: '', sort: 'HighestRated', period: 'AllTime', type: 'Checkpoint', baseModels: [] }

const SOURCES = ['CivitAI', 'CivArchive', 'Hugging Face', 'OpenModelDB'] as const
type Source = (typeof SOURCES)[number]

export default function ModelBrowser({ api }: { api: SmApi }) {
  const [source, setSource] = useState<Source>(() => (localStorage.getItem('sm-browser-source') as Source) ?? 'CivitAI')
  const pick = (s: Source) => {
    setSource(s)
    localStorage.setItem('sm-browser-source', s)
  }
  return (
    <div className="stack">
      <div className="segmented source-tabs">
        {SOURCES.map((s) => (
          <button key={s} className={source === s ? 'active' : ''} onClick={() => pick(s)}>
            {s}
          </button>
        ))}
      </div>
      {source === 'CivitAI' && <CivitaiBrowser api={api} />}
      {source === 'CivArchive' && <ArchiveBrowser api={api} />}
      {source === 'Hugging Face' && <HfBrowser api={api} />}
      {source === 'OpenModelDB' && <OmdbBrowser api={api} />}
    </div>
  )
}

function CivitaiBrowser({ api }: { api: SmApi }) {
  const [options, setOptions] = useState<CivitOptions | null>(null)
  const [filters, setFilters] = useState<Filters>(() => {
    try {
      return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SAVED) ?? '{}'), query: '' }
    } catch {
      return DEFAULTS
    }
  })
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<CivitCard[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showFilters, setShowFilters] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [reveal, setReveal] = useState<Set<number>>(new Set())
  const gen = useRef(0)
  const sentinel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    civitOptions(api).then(setOptions, (e) => setError(String(e)))
  }, [api])

  useEffect(() => {
    localStorage.setItem(SAVED, JSON.stringify({ ...filters, query: '' }))
  }, [filters])

  const fetchPage = useCallback(
    async (next: string | null) => {
      const g = next ? gen.current : ++gen.current
      setLoading(true)
      setError(null)
      try {
        const r = await api.civitModels({
          query: filters.query,
          sort: filters.sort,
          period: filters.period,
          type: filters.type,
          baseModels: filters.baseModels.join(','),
          cursor: next ?? undefined,
          limit: 30,
        })
        if (g !== gen.current) return
        setItems((old) => (next ? [...old, ...r.items.filter((i) => !old.some((o) => o.id === i.id))] : r.items))
        setCursor(r.nextCursor)
      } catch (e) {
        if (g === gen.current) setError(String(e))
      } finally {
        if (g === gen.current) setLoading(false)
      }
    },
    [api, filters],
  )

  useEffect(() => {
    setItems([])
    setCursor(null)
    fetchPage(null)
  }, [fetchPage])

  // Infinite scroll
  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const io = new IntersectionObserver((e) => {
      if (e[0].isIntersecting && cursor && !loading) fetchPage(cursor)
    }, { rootMargin: '600px' })
    io.observe(el)
    return () => io.disconnect()
  }, [cursor, loading, fetchPage])

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }))
  const showNsfw = options?.showNsfw ?? false
  const activeCount =
    (filters.period !== 'AllTime' ? 1 : 0) + filters.baseModels.length

  return (
    <div className="stack">
      <form
        className="row gap-s"
        onSubmit={(e) => {
          e.preventDefault()
          set({ query: query.trim() })
        }}
      >
        <div className="search-box grow">
          <Icon name="search" size={18} />
          <input
            placeholder="Rechercher, #tag, @créateur"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            enterKeyHint="search"
          />
          {query && (
            <button type="button" className="icon-btn" onClick={() => (setQuery(''), set({ query: '' }))}>
              <Icon name="dismiss" size={16} />
            </button>
          )}
        </div>
        <button type="button" className={`icon-btn ${activeCount ? 'badge-dot' : ''}`} onClick={() => setShowFilters(true)} title="Filtres">
          <Icon name="filter" />
        </button>
      </form>

      <div className="chips">
        {(options?.sorts ?? Object.keys(SORT_LABELS)).map((s) => (
          <button key={s} className={`chip ${filters.sort === s ? 'active' : ''}`} onClick={() => set({ sort: s })}>
            {SORT_LABELS[s] ?? s}
          </button>
        ))}
      </div>

      <div className="chips">
        {['Checkpoint', 'LORA', 'TextualInversion', 'Controlnet', 'Upscaler', 'VAE', 'All'].map((t) => (
          <button key={t} className={`chip ${filters.type === t ? 'active' : ''}`} onClick={() => set({ type: t })}>
            {t === 'All' ? 'Tous' : t === 'TextualInversion' ? 'Embedding' : t}
          </button>
        ))}
      </div>

      <Downloads api={api} />
      {error && <div className="error">{error}</div>}

      <div className="model-grid browser-grid">
        {items.map((m) => {
          const hidden = !showNsfw && !reveal.has(m.id) && (m.nsfw || (m.imageNsfwLevel ?? 0) >= 4)
          return (
            <button key={m.id} className="model-card" onClick={() => setSelected(m.id)}>
              {m.image ? (
                m.imageType === 'video' ? (
                  <video src={m.image} muted loop autoPlay playsInline className={hidden ? 'nsfw' : ''} />
                ) : (
                  <img
                    loading="lazy"
                    src={m.image.replace(/\/width=\d+\//, '/width=450/')}
                    alt=""
                    className={hidden ? 'nsfw' : ''}
                  />
                )
              ) : (
                <div className="placeholder">
                  <Icon name="checkpoints" size={36} />
                </div>
              )}
              <div className="model-card-top">
                <span className="tag">{m.type}</span>
                {m.installed && (
                  <span className="tag ok">
                    <Icon name="check" size={12} />
                  </span>
                )}
                {m.hasUpdate && <span className="tag accent">MAJ</span>}
                {hidden && (
                  <span
                    className="tag"
                    onClick={(e) => {
                      e.stopPropagation()
                      setReveal(new Set(reveal).add(m.id))
                    }}
                  >
                    NSFW
                  </span>
                )}
              </div>
              <div className="model-card-info">
                <div className="model-name">{m.name}</div>
                <div className="model-sub ellipsis">
                  {m.baseModel} · ↓ {compact(m.downloads)} · ♥ {compact(m.likes)}
                </div>
              </div>
            </button>
          )
        })}
      </div>
      <div ref={sentinel} />
      {loading && <div className="muted center">Chargement…</div>}
      {!loading && !error && items.length === 0 && <div className="muted center">Aucun résultat.</div>}

      {showFilters && (
        <div className="sheet" onClick={() => setShowFilters(false)}>
          <div className="sheet-body stack" onClick={(e) => e.stopPropagation()}>
            <div className="row">
              <div className="title grow">Filtres</div>
              <button className="ghost small" onClick={() => set({ period: 'AllTime', type: 'All', baseModels: [] })}>
                Réinitialiser
              </button>
            </div>
            <label className="stack-tight">
              <span className="muted small">Période</span>
              <select value={filters.period} onChange={(e) => set({ period: e.target.value })}>
                {(options?.periods ?? Object.keys(PERIOD_LABELS)).map((p) => (
                  <option key={p} value={p}>
                    {PERIOD_LABELS[p] ?? p}
                  </option>
                ))}
              </select>
            </label>
            <label className="stack-tight">
              <span className="muted small">Type de modèle</span>
              <select value={filters.type} onChange={(e) => set({ type: e.target.value })}>
                {(options?.types ?? []).filter((t) => t !== 'Unknown').map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <div className="muted small">Modèle de base</div>
            <div className="chips wrap">
              {(options?.baseModels ?? []).map((b) => {
                const on = filters.baseModels.includes(b)
                return (
                  <button
                    key={b}
                    className={`chip ${on ? 'active' : ''}`}
                    onClick={() =>
                      set({ baseModels: on ? filters.baseModels.filter((x) => x !== b) : [...filters.baseModels, b] })
                    }
                  >
                    {b}
                  </button>
                )
              })}
              {options && options.baseModels.length === 0 && <span className="muted small">Liste indisponible</span>}
            </div>
            <button className="primary" onClick={() => setShowFilters(false)}>
              Voir les résultats
            </button>
          </div>
        </div>
      )}

      {selected != null && (
        <ModelDetail
          api={api}
          civitId={selected}
          onClose={() => setSelected(null)}
          onChanged={() => {}}
        />
      )}
    </div>
  )
}
