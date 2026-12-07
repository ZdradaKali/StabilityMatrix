// Client for the Stability Matrix remote API (embedded in the desktop app).

export interface Connection {
  baseUrl: string // e.g. http://100.64.0.2:7861 (empty = same origin)
  token: string
}

const STORAGE_KEY = 'sm-mobile-connection'

export function loadConnection(): Connection | null {
  // A link like http://pc:7861/#token=xxx configures the app in one tap
  const hash = new URLSearchParams(location.hash.slice(1))
  const hashToken = hash.get('token')
  if (hashToken) {
    const conn = { baseUrl: '', token: hashToken }
    saveConnection(conn)
    history.replaceState(null, '', location.pathname + location.search)
    return conn
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as Connection) : null
  } catch {
    return null
  }
}

export function saveConnection(conn: Connection | null) {
  if (conn) localStorage.setItem(STORAGE_KEY, JSON.stringify(conn))
  else localStorage.removeItem(STORAGE_KEY)
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export class SmApi {
  constructor(public conn: Connection) {}

  private base() {
    return this.conn.baseUrl.replace(/\/+$/, '')
  }

  /** Absolute URL with token in the query, for <img>/<video> src and WebSockets. */
  url(path: string, params: Record<string, string | number | undefined> = {}) {
    const u = new URL(this.base() + path, location.href)
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v))
    u.searchParams.set('token', this.conn.token)
    return u.toString()
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.base() + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.conn.token}`,
        ...(body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    })
    if (!res.ok) {
      let msg = res.statusText
      try {
        const text = await res.text()
        if (text) msg = text
        // ASP.NET problem details: keep only the message
        if (text.startsWith('{')) msg = JSON.parse(text).detail ?? JSON.parse(text).title ?? text
      } catch {
        /* ignore */
      }
      throw new ApiError(res.status, msg)
    }
    if (res.status === 204) return undefined as T
    const type = res.headers.get('content-type') ?? ''
    return (type.includes('json') ? await res.json() : await res.text()) as T
  }

  /** Sends a file as the raw request body (no multipart). */
  async upload<T>(path: string, file: Blob): Promise<T> {
    const res = await fetch(this.base() + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.conn.token}`, 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
    if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => '')) || res.statusText)
    return (await res.json()) as T
  }

  get = <T>(path: string) => this.request<T>('GET', path)
  post = <T>(path: string, body?: unknown) => this.request<T>('POST', path, body ?? {})
  del = <T>(path: string) => this.request<T>('DELETE', path)

  // ---- Stability Matrix ----
  ping = () => this.get<{ app: string; api: number }>('/api/ping')
  status = () => this.get<{ version: string; runningPackages: string[] }>('/api/status')
  packages = () => this.get<Package[]>('/api/packages')
  startPackage = (id: string) => this.post<Package>(`/api/packages/${id}/start`)
  stopPackage = (id: string) => this.post<Package>(`/api/packages/${id}/stop`)
  console = (id: string, lines = 200) => this.get<{ lines: string[] }>(`/api/packages/${id}/console?lines=${lines}`)

  modelTypes = () => this.get<{ type: string; count: number }[]>('/api/models/types')
  models = (type?: string, search?: string) => {
    const q = new URLSearchParams()
    if (type) q.set('type', type)
    if (search) q.set('search', search)
    return this.get<Model[]>(`/api/models?${q}`)
  }
  deleteModel = (path: string) => this.del(`/api/models?path=${encodeURIComponent(path)}`)
  refreshModels = () => this.post('/api/models/refresh')
  downloadCivitai = (modelId: number, versionId?: number, subFolder?: string) =>
    this.post<{ started: boolean; folder: string }>('/api/models/download/civitai', { modelId, versionId, subFolder })
  downloads = () => this.get<Download[]>('/api/downloads')

  // ---- Checkpoint manager ----
  modelList = (q: { type?: string; search?: string; folder?: string; sort?: string; updatesOnly?: boolean }) => {
    const p = new URLSearchParams()
    for (const [k, v] of Object.entries(q)) if (v) p.set(k, String(v))
    return this.get<Model[]>(`/api/models?${p}`)
  }
  modelFolders = () => this.get<{ total: number; folders: ModelFolder[] }>('/api/models/folders')
  modelInfo = (path: string) => this.get<ModelInfo>(`/api/models/info?path=${encodeURIComponent(path)}`)
  renameModel = (path: string, name: string) => this.post<{ relativePath: string }>('/api/models/rename', { path, name })
  moveModel = (path: string, folder: string) => this.post<{ relativePath: string }>('/api/models/move', { path, folder })
  createFolder = (parent: string, name: string) => this.post<{ path: string }>('/api/models/folders', { parent, name })
  findMetadata = (path: string, force = false) =>
    this.post<{ status: string; name: string | null }>('/api/models/metadata', { path, force })
  checkUpdates = () => this.post<{ updates: number }>('/api/models/check-updates')

  // ---- CivitAI (through the PC) ----
  civitOptions = () => this.get<CivitOptions>('/api/civitai/options')
  civitModels = (q: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams()
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v))
    return this.get<{ items: CivitCard[]; nextCursor: string | null }>(`/api/civitai/models?${p}`)
  }
  civitModel = (id: number) =>
    this.get<{ model: CivitModel; folder: string | null; installedVersionIds: number[]; hasUpdate: boolean }>(`/api/civitai/models/${id}`)

  gallery = (offset: number, limit: number, kind?: 'image' | 'video') =>
    this.get<{ total: number; items: GalleryItem[] }>(
      `/api/gallery?offset=${offset}&limit=${limit}${kind ? `&kind=${kind}` : ''}`,
    )
  deleteGalleryFile = (path: string) => this.del(`/api/gallery/file?path=${encodeURIComponent(path)}`)

  // ---- ComfyUI (proxied) ----
  comfyStatus = () => this.get<{ available: boolean }>('/api/comfy/status')
  comfyGet = <T>(path: string) => this.get<T>('/comfy' + path)
  comfyPost = <T>(path: string, body: unknown) => this.post<T>('/comfy' + path, body)
}

export interface Package {
  id: string
  name: string | null
  packageName: string | null
  version: string | null
  isRunning: boolean
  webUiUrl: string | null
  isComfy: boolean
}

export interface Model {
  type: string
  relativePath: string
  fileName: string
  name: string
  version: string
  baseModel: string | null
  trainedWords: string[] | null
  civitModelId: number | null
  hasPreview: boolean
  hasUpdate: boolean
  categories: string[]
  folder: string
  civitVersionId: number | null
  latestVersion: string | null
  connected: boolean
  source: string | null
  importedAt: string | null
}

export interface ModelFolder {
  path: string
  name: string
  count: number
  children: ModelFolder[]
}

export interface ModelInfo extends Model {
  hasEarlyAccessUpdateOnly: boolean
  latestVersionId: number | null
  size: number | null
  modified: string | null
  sourceUrl: string | null
  modelType: string | null
  author: string | null
  description: string | null
  versionDescription: string | null
  tags: string[] | null
  nsfw: boolean | null
  sha256: string | null
  blake3: string | null
  thumbnailUrl: string | null
}

export interface CivitOptions {
  sorts: string[]
  periods: string[]
  types: string[]
  baseModels: string[]
  showNsfw: boolean
}

export interface CivitCard {
  id: number
  name: string
  type: string
  nsfw: boolean
  creator: string | null
  creatorImage: string | null
  baseModel: string | null
  image: string | null
  imageType: string | null
  imageNsfwLevel: number | null
  downloads: number | null
  likes: number | null
  installed: boolean
  hasUpdate: boolean
}

export interface CivitImage {
  url: string
  nsfwLevel: number | null
  width: number | null
  height: number | null
  type: string
}

export interface CivitFile {
  id: number
  sizeKB: number
  name: string
  type: string | number
  primary: boolean
  metadata?: { fp?: string | null; size?: string | null; format?: string | null } | null
}

export interface CivitVersion {
  id: number
  name: string
  description: string | null
  trainedWords: string[] | null
  baseModel: string | null
  files: CivitFile[] | null
  images: CivitImage[] | null
  stats?: { downloadCount?: number; thumbsUpCount?: number } | null
  publishedAt: string | null
}

export interface CivitModel {
  id: number
  name: string
  description: string | null
  type: string | number
  nsfw: boolean
  tags: string[]
  creator: { username: string; image: string | null } | null
  stats: { downloadCount?: number; thumbsUpCount?: number; favoriteCount?: number; commentCount?: number } | null
  modelVersions: CivitVersion[] | null
}

export interface Download {
  id: string
  fileName: string
  state: string
  downloadedBytes: number
  totalBytes: number
}

export interface GalleryItem {
  path: string
  name: string
  size: number
  modified: string
  isVideo: boolean
}
