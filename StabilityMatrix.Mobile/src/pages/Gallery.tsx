import { useCallback, useEffect, useRef, useState } from 'react'
import type { GalleryItem, SmApi } from '../api'
import { formatBytes } from '../hooks'

const PAGE = 60

export default function Gallery({ api, onReuse }: { api: SmApi; onReuse: () => void }) {
  const [kind, setKind] = useState<'image' | 'video' | undefined>()
  const [items, setItems] = useState<GalleryItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [viewer, setViewer] = useState<number | null>(null)
  const [reuseError, setReuseError] = useState<string | null>(null)
  const sentinel = useRef<HTMLDivElement>(null)

  const loadMore = useCallback(
    async (reset = false) => {
      setLoading(true)
      try {
        const r = await api.gallery(reset ? 0 : items.length, PAGE, kind)
        setTotal(r.total)
        setItems((prev) => (reset ? r.items : [...prev, ...r.items]))
      } finally {
        setLoading(false)
      }
    },
    [api, items.length, kind],
  )

  useEffect(() => {
    loadMore(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind])

  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !loading && items.length < total) loadMore()
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [loadMore, loading, items.length, total])

  async function remove(item: GalleryItem) {
    if (!confirm(`Supprimer ${item.name} ?`)) return
    await api.deleteGalleryFile(item.path)
    setItems((prev) => prev.filter((i) => i.path !== item.path))
    setTotal((t) => t - 1)
    setViewer(null)
  }

  const current = viewer !== null ? items[viewer] : null

  /** Load the image's generation settings into the current Stability Matrix Inference tab. */
  async function reuse(item: GalleryItem) {
    const tab = Number(localStorage.getItem('sm-mobile-sm-tab') ?? 0)
    try {
      await api.post(`/api/inference/tabs/${tab}/load-image`, { path: item.path })
      localStorage.setItem('sm-mobile-inference-mode', 'sm')
      setViewer(null)
      onReuse()
      window.dispatchEvent(new Event('sm-inference-reload'))
    } catch (e) {
      alertError(String(e))
    }
  }

  function alertError(msg: string) {
    setReuseError(msg)
    setTimeout(() => setReuseError(null), 4000)
  }

  return (
    <div className="stack">
      <div className="row">
        <span className="grow" />
        <span className="muted small">{total} fichiers</span>
      </div>
      <div className="chips">
        <button className={`chip ${!kind ? 'active' : ''}`} onClick={() => setKind(undefined)}>
          Tout
        </button>
        <button className={`chip ${kind === 'image' ? 'active' : ''}`} onClick={() => setKind('image')}>
          Images
        </button>
        <button className={`chip ${kind === 'video' ? 'active' : ''}`} onClick={() => setKind('video')}>
          Vidéos
        </button>
        <button className="chip" onClick={() => loadMore(true)}>
          ↻
        </button>
      </div>
      <div className="gallery-grid">
        {items.map((it, i) => (
          <button key={it.path} className="thumb" onClick={() => setViewer(i)}>
            {it.isVideo ? (
              <video src={api.url('/api/gallery/file', { path: it.path }) + '#t=0.1'} preload="metadata" muted />
            ) : (
              <img
                loading="lazy"
                decoding="async"
                src={api.url('/api/gallery/thumb', { path: it.path, size: 384, v: it.modified })}
                alt=""
                onLoad={(e) => e.currentTarget.classList.add('loaded')}
              />
            )}
            {it.isVideo && <span className="play">▶</span>}
          </button>
        ))}
      </div>
      <div ref={sentinel} className="muted small center">
        {loading ? 'Chargement…' : items.length >= total ? '' : ' '}
      </div>

      {current && (
        <div className="viewer" onClick={() => setViewer(null)}>
          <div className="viewer-media" onClick={(e) => e.stopPropagation()}>
            {current.isVideo ? (
              <video src={api.url('/api/gallery/file', { path: current.path })} controls autoPlay loop playsInline />
            ) : (
              <img src={api.url('/api/gallery/file', { path: current.path })} alt="" />
            )}
          </div>
          {reuseError && <div className="error">{reuseError}</div>}
          <div className="viewer-bar" onClick={(e) => e.stopPropagation()}>
            <button className="ghost" disabled={viewer === 0} onClick={() => setViewer((v) => (v ?? 1) - 1)}>
              ‹
            </button>
            <div className="grow small ellipsis">
              {current.path} · {formatBytes(current.size)}
            </div>
            <a className="button ghost" href={api.url('/api/gallery/file', { path: current.path })} download={current.name}>
              ⤓
            </a>
            {!current.isVideo && (
              <button className="ghost" title="Réutiliser les réglages" onClick={() => reuse(current)}>
                ↺
              </button>
            )}
            <button className="ghost" onClick={() => remove(current)}>
              🗑
            </button>
            <button
              className="ghost"
              disabled={viewer === items.length - 1}
              onClick={() => setViewer((v) => (v ?? 0) + 1)}
            >
              ›
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
