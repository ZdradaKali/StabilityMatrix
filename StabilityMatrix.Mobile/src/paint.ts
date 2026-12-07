// SM's paint canvas path format (PenPath), shared by the Regional Prompt and inpainting mask editors.

type Json = any

export interface Point {
  X: number
  Y: number
}

// ---------- SM path format ----------

/** "#RRGGBB" -> ARGB integer, as SM's SKColor converter writes it. */
export function argb(hex: string): number {
  const h = hex.replace('#', '')
  const rgb = parseInt(h.length === 8 ? h.slice(2) : h, 16)
  return (0xff000000 + rgb) >>> 0
}

export function rectPath(color: string, l: number, t: number, r: number, b: number) {
  return {
    fillColor: argb(color),
    isErase: false,
    pathType: 'Rectangle',
    bounds: {
      left: Math.min(l, r),
      top: Math.min(t, b),
      right: Math.max(l, r),
      bottom: Math.max(t, b),
    },
    isStrokeOnly: false,
    strokeWidth: 5,
    radius: 0,
    feathering: 0,
  }
}

export function strokePath(color: string, points: Point[], radius: number, erase: boolean) {
  return {
    fillColor: argb(color),
    isErase: erase,
    pathType: 'Freehand',
    bounds: { left: 0, top: 0, right: 0, bottom: 0 },
    isStrokeOnly: false,
    strokeWidth: 5,
    radius,
    feathering: 0,
    points: points.map((p) => ({
      X: Math.max(0, Math.round(p.X)),
      Y: Math.max(0, Math.round(p.Y)),
    })),
  }
}

/** SM saves points as base64(gzip(int32 count + count × (x, y, pressure) floats)). */
export const decoded = new Map<string, Point[]>()
export async function decodePoints(b64: string): Promise<Point[]> {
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
    points.push({
      X: view.getFloat32(o, true),
      Y: view.getFloat32(o + 4, true),
    })
  }
  decoded.set(b64, points)
  return points
}

export function pathPoints(p: Json): Point[] | null {
  if (Array.isArray(p.points)) return p.points.map((q: Json) => ({ X: q.X ?? q.x, Y: q.Y ?? q.y }))
  if (typeof p.points === 'string') return decoded.get(p.points) ?? null
  return null
}

export function drawPath(ctx: CanvasRenderingContext2D, p: Json, color: string) {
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
