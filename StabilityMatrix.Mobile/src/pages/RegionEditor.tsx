import { useEffect, useRef, useState } from 'react'
import PromptInput from '../PromptInput'

// Regional Prompt on the phone: the same layers as SM's layered mask editor (one prompt per
// region), drawn with the finger. Paths are written in SM's own format (rectangles and freehand
// strokes in canvas pixels), so the desktop editor shows exactly what was drawn here.

type Json = any

const PALETTE = ['#FF6464', '#FFB464', '#FFFF64', '#64FF96', '#64B4FF', '#B464FF', '#FF64C8', '#64FFFF']

type Tool = 'brush' | 'rect' | 'erase'

interface Point {
  X: number
  Y: number
}

// ---------- SM path format ----------

/** "#RRGGBB" -> ARGB integer, as SM's SKColor converter writes it. */
function argb(hex: string): number {
  const h = hex.replace('#', '')
  const rgb = parseInt(h.length === 8 ? h.slice(2) : h, 16)
  return (0xff000000 + rgb) >>> 0
}

function rectPath(color: string, l: number, t: number, r: number, b: number) {
  return {
    fillColor: argb(color),
    isErase: false,
    pathType: 'Rectangle',
    bounds: { left: Math.min(l, r), top: Math.min(t, b), right: Math.max(l, r), bottom: Math.max(t, b) },
    isStrokeOnly: false,
    strokeWidth: 5,
    radius: 0,
    feathering: 0,
  }
}

function strokePath(color: string, points: Point[], radius: number, erase: boolean) {
  return {
    fillColor: argb(color),
    isErase: erase,
    pathType: 'Freehand',
    bounds: { left: 0, top: 0, right: 0, bottom: 0 },
    isStrokeOnly: false,
    strokeWidth: 5,
    radius,
    feathering: 0,
    points: points.map((p) => ({ X: Math.max(0, Math.round(p.X)), Y: Math.max(0, Math.round(p.Y)) })),
  }
}

/** SM saves points as base64(gzip(int32 count + count × (x, y, pressure) floats)). */
const decoded = new Map<string, Point[]>()
async function decodePoints(b64: string): Promise<Point[]> {
  const cached = decoded.get(b64)
  if (cached) return cached
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  const buf = await new Response(stream).arrayBuffer()
  const view = new DataView(buf)
  const count = view.getInt32(0, true)
  const points: Point[] = []
  for (let i = 0; i < count; i++) {
    const o = 4 + i * 12
    points.push({ X: view.getFloat32(o, true), Y: view.getFloat32(o + 4, true) })
  }
  decoded.set(b64, points)
  return points
}

function pathPoints(p: Json): Point[] | null {
  if (Array.isArray(p.points)) return p.points.map((q: Json) => ({ X: q.X ?? q.x, Y: q.Y ?? q.y }))
  if (typeof p.points === 'string') return decoded.get(p.points) ?? null
  return null
}

// ---------- Editor ----------

export default function RegionEditor({
  editor,
  fallbackSize,
  onChange,
}: {
  editor: Json
  fallbackSize: { width: number; height: number }
  onChange: (editor: Json) => void
}) {
  const layers: Json[] = editor?.layers ?? []
  const width = editor?.canvasWidth > 0 ? editor.canvasWidth : fallbackSize.width
  const height = editor?.canvasHeight > 0 ? editor.canvasHeight : fallbackSize.height
  const [selected, setSelected] = useState(0)
  const [tool, setTool] = useState<Tool>('rect')
  const [brush, setBrush] = useState(32)
  const [, setDecodedTick] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef<{ points: Point[]; start: Point } | null>(null)
  const [preview, setPreview] = useState<Json | null>(null)
  const layer = layers[Math.min(selected, layers.length - 1)]

  // Decode the strokes drawn on the PC
  useEffect(() => {
    const pending = layers.flatMap((l) => (l.paths ?? []).filter((p: Json) => typeof p.points === 'string' && !decoded.has(p.points)))
    if (pending.length === 0) return
    Promise.all(pending.map((p: Json) => decodePoints(p.points).catch(() => []))).then(() => setDecodedTick((t) => t + 1))
  }, [editor]) // eslint-disable-line react-hooks/exhaustive-deps

  // Render every visible layer in its colour, the selected one stronger
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, width, height)
    const off = document.createElement('canvas')
    off.width = width
    off.height = height
    const octx = off.getContext('2d')!
    layers.forEach((l, i) => {
      if (l.layerType && l.layerType !== 'Paint') return
      if (l.isVisible === false) return
      octx.globalCompositeOperation = 'source-over'
      octx.clearRect(0, 0, width, height)
      const paths = [...(l.paths ?? []), ...(i === selected && preview ? [preview] : [])]
      for (const p of paths) drawPath(octx, p, l.displayColor ?? '#FF6464')
      ctx.globalAlpha = i === selected ? 0.75 : l.isEnabled === false ? 0.15 : 0.4
      ctx.drawImage(off, 0, 0)
    })
    ctx.globalAlpha = 1
  })

  function update(mutate: (e: Json) => void) {
    const next = JSON.parse(JSON.stringify(editor ?? {}))
    next.canvasWidth = width
    next.canvasHeight = height
    next.layers ??= []
    mutate(next)
    onChange(next)
  }

  function toCanvas(e: React.PointerEvent): Point {
    const r = canvasRef.current!.getBoundingClientRect()
    return { X: ((e.clientX - r.left) * width) / r.width, Y: ((e.clientY - r.top) * height) / r.height }
  }

  function currentPath(d: { points: Point[]; start: Point }) {
    const color = layer?.displayColor ?? '#FF6464'
    if (tool === 'rect') {
      const end = d.points[d.points.length - 1]
      return rectPath(color, d.start.X, d.start.Y, end.X, end.Y)
    }
    return strokePath(color, d.points, brush, tool === 'erase')
  }

  function newLayer(i: number, extra: Json = {}) {
    return {
      name: `Region ${i + 1}`,
      layerType: 'Paint',
      prompt: '',
      negativePrompt: '',
      strength: 1,
      conditioningArea: 'MaskBounds',
      opacity: 1,
      isVisible: true,
      isEnabled: true,
      isLocked: false,
      displayColor: PALETTE[i % PALETTE.length],
      paths: [],
      ...extra,
    }
  }

  /** SM's quick divisions: one rectangle region per cell, keeping the prompts already typed. */
  function preset(cells: [number, number, number, number][]) {
    update((e) => {
      const old: Json[] = e.layers
      e.layers = cells.map(([l, t, r, b], i) => {
        const keep = old[i] ?? {}
        const base = newLayer(i, {
          prompt: keep.prompt ?? '',
          negativePrompt: keep.negativePrompt ?? '',
          strength: keep.strength ?? 1,
          isEnabled: keep.isEnabled ?? true,
        })
        base.paths = [rectPath(base.displayColor, l * width, t * height, r * width, b * height)]
        return base
      })
    })
    setSelected(0)
  }

  const setLayer = (k: string, v: unknown) => update((e) => (e.layers[selected][k] = v))

  return (
    <div className="stack region-editor">
      <div className="chips">
        {layers.map((l, i) => (
          <button key={i} className={`chip ${i === selected ? 'active' : ''}`} onClick={() => setSelected(i)}>
            <span className="color-dot" style={{ background: l.displayColor }} />
            {l.name}
          </button>
        ))}
        <button
          className="chip"
          onClick={() => {
            update((e) => e.layers.push(newLayer(e.layers.length)))
            setSelected(layers.length)
          }}
        >
          + Région
        </button>
      </div>

      <div className="region-canvas" style={{ aspectRatio: `${width} / ${height}` }}>
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          onPointerDown={(e) => {
            if (!layer || (layer.layerType && layer.layerType !== 'Paint')) return
            e.currentTarget.setPointerCapture(e.pointerId)
            const p = toCanvas(e)
            drawing.current = { points: [p], start: p }
            setPreview(currentPath(drawing.current))
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return
            drawing.current.points.push(toCanvas(e))
            setPreview(currentPath(drawing.current))
          }}
          onPointerUp={() => {
            const d = drawing.current
            drawing.current = null
            setPreview(null)
            if (!d) return
            const path = currentPath(d)
            if (tool === 'rect') {
              const b = path.bounds
              if (b.right - b.left < 4 || b.bottom - b.top < 4) return
            }
            update((e) => {
              const l = e.layers[selected]
              l.paths = [...(l.paths ?? []), path]
            })
          }}
          onPointerCancel={() => {
            drawing.current = null
            setPreview(null)
          }}
        />
        <span className="input-image-size">
          {width} × {height}
        </span>
      </div>

      <div className="row gap">
        {(
          [
            ['rect', 'Rectangle'],
            ['brush', 'Pinceau'],
            ['erase', 'Gomme'],
          ] as [Tool, string][]
        ).map(([t, label]) => (
          <button key={t} className={`grow small ${tool === t ? 'primary' : ''}`} onClick={() => setTool(t)}>
            {label}
          </button>
        ))}
      </div>
      {tool !== 'rect' && (
        <div className="row gap slider">
          <span className="small grow-0">Taille</span>
          <input className="grow" type="range" min={4} max={Math.max(64, Math.round(width / 6))} value={brush} onChange={(e) => setBrush(Number(e.target.value))} />
        </div>
      )}
      <select
        value=""
        onChange={(e) => {
          const v = e.target.value
          if (v === 'lr') preset([[0, 0, 0.5, 1], [0.5, 0, 1, 1]])
          if (v === 'tb') preset([[0, 0, 1, 0.5], [0, 0.5, 1, 1]])
          if (v === 'cols3') preset([[0, 0, 1 / 3, 1], [1 / 3, 0, 2 / 3, 1], [2 / 3, 0, 1, 1]])
          if (v === 'rows3') preset([[0, 0, 1, 1 / 3], [0, 1 / 3, 1, 2 / 3], [0, 2 / 3, 1, 1]])
          if (v === 'grid') preset([[0, 0, 0.5, 0.5], [0.5, 0, 1, 0.5], [0, 0.5, 0.5, 1], [0.5, 0.5, 1, 1]])
        }}
      >
        <option value="">Découpage rapide…</option>
        <option value="lr">Gauche / droite</option>
        <option value="tb">Haut / bas</option>
        <option value="cols3">3 colonnes</option>
        <option value="rows3">3 bandes</option>
        <option value="grid">Grille 2 × 2</option>
      </select>

      {layer && (
        <div className="stack-tight lora-card">
          <div className="row gap">
            <input className="grow" value={layer.name ?? ''} onChange={(e) => setLayer('name', e.target.value)} />
            <label className="row inline small">
              <input type="checkbox" checked={layer.isEnabled !== false} onChange={(e) => setLayer('isEnabled', e.target.checked)} />
              Active
            </label>
          </div>
          {layer.layerType && layer.layerType !== 'Paint' && (
            <div className="muted small">Région faite à partir d'une image sur le PC : seul son prompt se règle ici.</div>
          )}
          <PromptInput rows={2} placeholder="Prompt de la région" value={layer.prompt ?? ''} onChange={(x) => setLayer('prompt', x)} />
          <PromptInput
            rows={1}
            placeholder="Négatif de la région"
            value={layer.negativePrompt ?? ''}
            onChange={(x) => setLayer('negativePrompt', x)}
          />
          <div className="field-grid">
            <label>
              Force
              <input type="number" step={0.05} value={layer.strength ?? 1} onChange={(e) => setLayer('strength', Number(e.target.value))} />
            </label>
            <label>
              Zone
              <select value={layer.conditioningArea ?? 'MaskBounds'} onChange={(e) => setLayer('conditioningArea', e.target.value)}>
                <option value="MaskBounds">Cadre du masque</option>
                <option value="Default">Image entière</option>
              </select>
            </label>
          </div>
          <div className="row gap">
            <button className="grow small" onClick={() => setLayer('paths', [])}>
              Effacer le dessin
            </button>
            <button
              className="grow small danger"
              disabled={layers.length <= 1}
              onClick={() => {
                update((e) => e.layers.splice(selected, 1))
                setSelected(Math.max(0, selected - 1))
              }}
            >
              Supprimer
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function drawPath(ctx: CanvasRenderingContext2D, p: Json, color: string) {
  ctx.globalCompositeOperation = p.isErase ? 'destination-out' : 'source-over'
  ctx.fillStyle = color
  ctx.strokeStyle = color
  if (p.pathType === 'Rectangle' || p.pathType === 1) {
    const b = p.bounds
    ctx.fillRect(b.left, b.top, b.right - b.left, b.bottom - b.top)
  } else if (p.pathType === 'Ellipse' || p.pathType === 2) {
    const b = p.bounds
    ctx.beginPath()
    ctx.ellipse((b.left + b.right) / 2, (b.top + b.bottom) / 2, (b.right - b.left) / 2, (b.bottom - b.top) / 2, 0, 0, Math.PI * 2)
    ctx.fill()
  } else {
    const pts = pathPoints(p)
    if (!pts || pts.length === 0) return
    const r = p.radius > 0 ? p.radius : 8
    ctx.lineWidth = r * 2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(pts[0].X, pts[0].Y)
    if (pts.length === 1) ctx.lineTo(pts[0].X + 0.1, pts[0].Y)
    for (const q of pts.slice(1)) ctx.lineTo(q.X, q.Y)
    ctx.stroke()
  }
  ctx.globalCompositeOperation = 'source-over'
}
