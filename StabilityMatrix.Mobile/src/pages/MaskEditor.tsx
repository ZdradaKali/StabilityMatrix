import { useEffect, useRef, useState } from 'react'
import type { SmApi } from '../api'
import { decoded, decodePoints, drawPath, strokePath, type Point } from '../paint'

// Inpainting mask of SM's Image to Image card, drawn with the finger. Strokes are written in the
// mask editor's own format (white freehand PenPaths in image pixels), so the PC shows the same mask.

type Json = any

const MASK = '#FFFFFF'
// Shown in the accent colour so white strokes stay visible on light images (saved white, as SM does)
const SHOW = '#B4A8FF'

export default function MaskEditor({
  api,
  card,
  onChange,
  onClose,
}: {
  api: SmApi
  card: Json
  onChange: (card: Json) => void
  onClose: () => void
}) {
  const width: number = card?.CurrentBitmapSize?.Width || 1024
  const height: number = card?.CurrentBitmapSize?.Height || 1024
  const mask = card?.MaskEditorViewModel ?? {}
  const canvasState = mask.PaintCanvasViewModel ?? {}
  const [paths, setPaths] = useState<Json[]>(() => canvasState.Paths ?? [])
  const [erase, setErase] = useState(false)
  // Brush size in % of the image's short side, so it feels the same on any resolution
  const [brushPct, setBrushPct] = useState(4)
  const [, setTick] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef<Point[] | null>(null)
  const [live, setLive] = useState<Json | null>(null)
  const radius = Math.max(2, Math.round((Math.min(width, height) * brushPct) / 100 / 2))

  // Strokes drawn on the PC are compressed: decode them once
  useEffect(() => {
    const pending = paths.filter((p) => typeof p.points === 'string' && !decoded.has(p.points))
    if (pending.length === 0) return
    Promise.all(pending.map((p) => decodePoints(p.points).catch(() => []))).then(() => setTick((t) => t + 1))
  }, [paths])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, width, height)
    for (const p of [...paths, ...(live ? [live] : [])]) drawPath(ctx, p, SHOW)
  })

  function toCanvas(e: React.PointerEvent): Point {
    // The canvas is letterboxed (object-fit: contain): map from the drawn area, not the element box
    const r = canvasRef.current!.getBoundingClientRect()
    const scale = Math.min(r.width / width, r.height / height)
    const ox = (r.width - width * scale) / 2
    const oy = (r.height - height * scale) / 2
    return { X: (e.clientX - r.left - ox) / scale, Y: (e.clientY - r.top - oy) / scale }
  }

  function save() {
    onChange({
      ...card,
      IsMaskOverlayEnabled: true,
      MaskEditorViewModel: {
        ...mask,
        IsMaskEnabled: paths.length > 0 ? true : !!mask.IsMaskEnabled,
        PaintCanvasViewModel: {
          ...canvasState,
          Paths: paths,
          CanvasSize: { Width: width, Height: height },
        },
      },
    })
    onClose()
  }

  const local: string | undefined = card?.ImageSource?.LocalFile

  return (
    <div className="sheet mask-sheet">
      <div className="sheet-body stack mask-editor" onClick={(e) => e.stopPropagation()}>
        <div className="row gap">
          <div className="title grow">Masque d'inpainting</div>
          <button onClick={onClose}>Annuler</button>
          <button className="primary" onClick={save}>
            OK
          </button>
        </div>
        <div className="mask-stage" style={{ aspectRatio: `${width} / ${height}` }}>
          {local && <img src={api.url('/api/inference/input-image', { path: local })} alt="" draggable={false} />}
          <canvas
            ref={canvasRef}
            width={width}
            height={height}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              drawing.current = [toCanvas(e)]
              setLive(strokePath(MASK, drawing.current, radius, erase))
            }}
            onPointerMove={(e) => {
              if (!drawing.current) return
              drawing.current.push(toCanvas(e))
              setLive(strokePath(MASK, drawing.current, radius, erase))
            }}
            onPointerUp={() => {
              const pts = drawing.current
              if (pts) setPaths((p) => [...p, strokePath(MASK, pts, radius, erase)])
              drawing.current = null
              setLive(null)
            }}
            onPointerCancel={() => {
              drawing.current = null
              setLive(null)
            }}
          />
        </div>
        <div className="row gap">
          <div className="segmented grow">
            <button className={!erase ? 'active' : ''} onClick={() => setErase(false)}>
              Pinceau
            </button>
            <button className={erase ? 'active' : ''} onClick={() => setErase(true)}>
              Gomme
            </button>
          </div>
          <button disabled={paths.length === 0} onClick={() => setPaths((p) => p.slice(0, -1))}>
            Annuler trait
          </button>
          <button disabled={paths.length === 0} onClick={() => setPaths([])}>
            Effacer
          </button>
        </div>
        <label className="row gap">
          <span className="field-label">Taille</span>
          <input
            className="grow"
            type="range"
            min={1}
            max={20}
            step={0.5}
            value={brushPct}
            onChange={(e) => setBrushPct(+e.target.value)}
          />
          <span className="muted small">{radius * 2}px</span>
        </label>
        <div className="muted small">Les zones blanches sont regénérées, le reste de l'image est gardé.</div>
      </div>
    </div>
  )
}

/** Small preview of the mask over the image thumbnail. */
export function MaskOverlay({ card }: { card: Json }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const width: number = card?.CurrentBitmapSize?.Width || 1
  const height: number = card?.CurrentBitmapSize?.Height || 1
  const paths: Json[] = card?.MaskEditorViewModel?.PaintCanvasViewModel?.Paths ?? []
  const [, setTick] = useState(0)
  useEffect(() => {
    const pending = paths.filter((p) => typeof p.points === 'string' && !decoded.has(p.points))
    if (pending.length) Promise.all(pending.map((p) => decodePoints(p.points).catch(() => []))).then(() => setTick((t) => t + 1))
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    for (const p of paths) drawPath(ctx, p, SHOW)
  })
  if (paths.length === 0) return null
  return <canvas ref={ref} className="mask-overlay" width={width} height={height} />
}
