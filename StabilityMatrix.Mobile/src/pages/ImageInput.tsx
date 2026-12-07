import { useEffect, useRef, useState } from 'react'
import type { SmApi } from '../api'
import MaskEditor, { MaskOverlay } from './MaskEditor'

// Input image of an SM card (img2img, upscale, ControlNet, IP-Adapter...). The phone sends a photo
// or picks a generated image; SM gets the file path and its size, like a drag and drop on the PC.

type Json = any

interface Uploaded {
  path: string
  width: number
  height: number
}

/** SM's image cards all save these two keys. */
export function isImageCard(v: unknown): boolean {
  return !!v && typeof v === 'object' && 'IsMaskOverlayEnabled' in (v as object) && 'CurrentBitmapSize' in (v as object)
}

export default function ImageInput({
  api,
  card,
  label = 'Image',
  onChange,
}: {
  api: SmApi
  card: Json
  label?: string
  onChange: (card: Json) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [masking, setMasking] = useState(false)
  const hasMaskEditor = !!card?.MaskEditorViewModel
  const maskOn = !!card?.MaskEditorViewModel?.IsMaskEnabled
  const local: string | undefined = card?.ImageSource?.LocalFile
  const size = card?.CurrentBitmapSize

  function apply(r: Uploaded) {
    onChange({ ...card, ImageSource: { LocalFile: r.path }, CurrentBitmapSize: { Width: r.width, Height: r.height } })
  }

  async function run(task: () => Promise<Uploaded>) {
    setBusy(true)
    setError(null)
    try {
      apply(await task())
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack-tight">
      <span className="field-label">{label}</span>
      {local ? (
        <div className="input-image">
          <img src={api.url('/api/inference/input-image', { path: local })} alt="" />
          {hasMaskEditor && maskOn && <MaskOverlay card={card} />}
          {size?.Width > 0 && (
            <span className="input-image-size">
              {size.Width} × {size.Height}
            </span>
          )}
        </div>
      ) : (
        <div className="input-image empty muted small">Aucune image</div>
      )}
      <div className="row gap">
        <button className="grow" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? 'Envoi…' : 'Photo'}
        </button>
        <button className="grow" disabled={busy} onClick={() => setPicking(true)}>
          Galerie
        </button>
        {local && (
          <button
            className="icon-btn"
            title="Retirer l'image"
            disabled={busy}
            onClick={() => onChange({ ...card, ImageSource: null, CurrentBitmapSize: { Width: 0, Height: 0 } })}
          >
            ✕
          </button>
        )}
      </div>
      {hasMaskEditor && local && (
        <div className="row gap">
          <label className="row gap grow">
            <input
              type="checkbox"
              checked={maskOn}
              onChange={(e) => onChange({ ...card, MaskEditorViewModel: { ...card.MaskEditorViewModel, IsMaskEnabled: e.target.checked } })}
            />
            <span>Inpainting (masque)</span>
          </label>
          <button onClick={() => setMasking(true)}>Dessiner le masque</button>
        </div>
      )}
      {masking && <MaskEditor api={api} card={card} onChange={onChange} onClose={() => setMasking(false)} />}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) run(() => api.upload<Uploaded>(`/api/inference/input-image?name=${encodeURIComponent(f.name)}`, f))
        }}
      />
      {error && <div className="error small">{error}</div>}
      {picking && (
        <GalleryPicker
          api={api}
          onClose={() => setPicking(false)}
          onPick={(path) => {
            setPicking(false)
            run(() => api.post<Uploaded>('/api/inference/input-image/from-gallery', { path }))
          }}
        />
      )}
    </div>
  )
}

function GalleryPicker({ api, onPick, onClose }: { api: SmApi; onPick: (path: string) => void; onClose: () => void }) {
  const [items, setItems] = useState<{ path: string }[] | null>(null)
  useEffect(() => {
    api.gallery(0, 90, 'image').then((r) => setItems(r.items), () => setItems([]))
  }, [api])
  return (
    <div className="sheet" onClick={onClose}>
      <div className="sheet-body stack picker" onClick={(e) => e.stopPropagation()}>
        <div className="title">Choisir une image</div>
        <div className="gallery-grid scroll-y">
          {items === null && <div className="muted small pad">Chargement…</div>}
          {items?.map((it) => (
            <button key={it.path} className="thumb" onClick={() => onPick(it.path)}>
              <img loading="lazy" src={api.url('/api/gallery/file', { path: it.path })} alt="" />
            </button>
          ))}
          {items?.length === 0 && <div className="muted small pad">Pas encore d'image</div>}
        </div>
      </div>
    </div>
  )
}
