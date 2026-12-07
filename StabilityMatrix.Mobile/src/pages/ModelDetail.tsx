import { useEffect, useMemo, useState } from 'react'
import type { CivitModel, CivitOptions, ModelFolder, ModelInfo, SmApi } from '../api'
import { formatBytes } from '../hooks'
import Icon from '../Icon'

// Model page, like the details page of SM's model browser: CivitAI images, versions (installed /
// new), files, description, plus the local file actions of the checkpoint manager.

let optionsCache: Promise<CivitOptions> | null = null
export function civitOptions(api: SmApi) {
  optionsCache ??= api.civitOptions().catch((e) => {
    optionsCache = null
    throw e
  })
  return optionsCache
}

/** Strips scripts, handlers and embeds from CivitAI's description HTML. */
export function sanitize(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script,style,iframe,object,embed,form,link,meta').forEach((e) => e.remove())
  doc.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      if (a.name.startsWith('on') || (['href', 'src'].includes(a.name) && /^\s*javascript:/i.test(a.value)))
        el.removeAttribute(a.name)
    }
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank')
      el.setAttribute('rel', 'noreferrer')
    }
  })
  return doc.body.innerHTML
}

export function compact(n?: number | null) {
  if (n == null) return '–'
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return String(n)
}

/** Flattens the folder tree under a category ("Lora") into sub folder paths ("", "style", "style/anime"). */
export function subFolders(folders: ModelFolder[], category: string) {
  const out: string[] = ['']
  const cat = folders.find((f) => f.path.toLowerCase() === category.toLowerCase())
  const walk = (f: ModelFolder) =>
    f.children.forEach((c) => {
      out.push(c.path.slice(cat!.path.length + 1))
      walk(c)
    })
  if (cat) walk(cat)
  return out
}

export default function ModelDetail({
  api,
  civitId,
  localPath,
  onClose,
  onChanged,
}: {
  api: SmApi
  civitId?: number | null
  localPath?: string | null
  onClose: () => void
  onChanged?: () => void
}) {
  const [local, setLocal] = useState<ModelInfo | null>(null)
  const [civit, setCivit] = useState<{
    model: CivitModel
    folder: string | null
    installedVersionIds: number[]
    hasUpdate: boolean
  } | null>(null)
  const [civitError, setCivitError] = useState<string | null>(null)
  const [options, setOptions] = useState<CivitOptions | null>(null)
  const [folders, setFolders] = useState<ModelFolder[]>([])
  const [versionId, setVersionId] = useState<number | null>(null)
  const [subFolder, setSubFolder] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showDescription, setShowDescription] = useState(false)
  const [revealNsfw, setRevealNsfw] = useState(false)
  const [path, setPath] = useState(localPath ?? null)

  useEffect(() => {
    civitOptions(api).then(setOptions, () => {})
    api.modelFolders().then((r) => setFolders(r.folders), () => {})
  }, [api])

  useEffect(() => {
    if (!path) return
    api.modelInfo(path).then(
      (m) => {
        setLocal(m)
        setSubFolder(m.folder.split('/').slice(1).join('/'))
      },
      (e) => setStatus(String(e)),
    )
  }, [api, path])

  const modelId = civitId ?? (local?.source === 'Civitai' || local?.source == null ? local?.civitModelId : null)
  useEffect(() => {
    if (!modelId) return
    setCivitError(null)
    api.civitModel(modelId).then(
      (r) => {
        setCivit(r)
        setVersionId((v) => v ?? local?.civitVersionId ?? r.model.modelVersions?.[0]?.id ?? null)
      },
      (e) => setCivitError(String(e)),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, modelId])

  const model = civit?.model
  const versions = model?.modelVersions ?? []
  const version = versions.find((v) => v.id === versionId) ?? versions[0]
  const installed = new Set(civit?.installedVersionIds ?? [])
  const latestId = versions[0]?.id
  const showNsfw = options?.showNsfw || revealNsfw
  const images = (version?.images ?? []).filter((i) => i.url)
  const category = civit?.folder ?? local?.folder.split('/')[0] ?? ''
  const subs = useMemo(() => subFolders(folders, category), [folders, category])
  const description = useMemo(() => (model?.description ? sanitize(model.description) : null), [model])
  const words = version?.trainedWords?.length ? version.trainedWords : (local?.trainedWords ?? [])
  const primaryFile = version?.files?.find((f) => f.primary) ?? version?.files?.[0]

  async function act(label: string, fn: () => Promise<string | void>) {
    setBusy(true)
    setStatus(label)
    try {
      setStatus((await fn()) ?? null)
      onChanged?.()
    } catch (e) {
      setStatus(String(e))
    } finally {
      setBusy(false)
    }
  }

  const download = (vid: number) =>
    act('Envoi au PC…', async () => {
      const r = await api.downloadCivitai(model!.id, vid, subFolder || undefined)
      return r.started ? `Téléchargement lancé sur le PC (${r.folder})` : 'Déjà présent sur le PC'
    })

  const rename = () => {
    const name = prompt('Nouveau nom du fichier', local!.fileName.replace(/\.[^.]+$/, ''))
    if (!name) return
    act('Renommage…', async () => {
      const r = await api.renameModel(local!.relativePath, name)
      setPath(r.relativePath)
      return 'Renommé'
    })
  }

  const move = (folder: string) =>
    act('Déplacement…', async () => {
      const r = await api.moveModel(local!.relativePath, folder)
      setPath(r.relativePath)
      return `Déplacé dans ${folder}`
    })

  const remove = () => {
    if (!confirm(`Supprimer ${local!.fileName} du PC ?`)) return
    act('Suppression…', async () => {
      await api.deleteModel(local!.relativePath)
      onChanged?.()
      onClose()
    })
  }

  const metadata = () =>
    act('Recherche sur CivitAI (hash du fichier)…', async () => {
      const r = await api.findMetadata(local!.relativePath, local!.connected)
      if (r.status === 'Found') {
        setLocal(await api.modelInfo(local!.relativePath))
        return `Connecté à « ${r.name} »`
      }
      return (
        {
          NotFound: 'Hash inconnu de CivitAI',
          RateLimited: 'CivitAI limite les requêtes, réessaie plus tard',
          Unavailable: 'CivitAI injoignable depuis le PC',
          HashUnavailable: 'Impossible de hasher le fichier',
        }[r.status] ?? 'Métadonnées inchangées'
      )
    })

  const title = model?.name ?? local?.name ?? 'Chargement…'

  return (
    <div className="sheet model-sheet" onClick={onClose}>
      <div className="sheet-body model-detail" onClick={(e) => e.stopPropagation()}>
        <div className="row gap model-detail-head">
          <div className="grow stack-tight">
            <div className="title">{title}</div>
            <div className="muted small">
              {model?.creator?.username ? `par ${model.creator.username}` : local?.author ? `par ${local.author}` : ''}
            </div>
          </div>
          <button className="icon-btn" aria-label="Fermer" onClick={onClose}>
            <Icon name="dismiss" />
          </button>
        </div>

        <div className="model-detail-body">
          <div className="model-gallery">
            {images.length > 0 ? (
              images.map((img, i) => {
                const hidden = !showNsfw && (img.nsfwLevel ?? 0) >= 4
                return img.type === 'video' ? (
                  <video key={i} src={img.url} muted loop autoPlay playsInline className={hidden ? 'nsfw' : ''} />
                ) : (
                  <img
                    key={i}
                    src={img.url.replace(/\/width=\d+\//, '/width=720/')}
                    loading="lazy"
                    alt=""
                    className={hidden ? 'nsfw' : ''}
                    onClick={() => hidden && setRevealNsfw(true)}
                  />
                )
              })
            ) : local?.hasPreview ? (
              <img src={api.url('/api/models/preview', { path: local.relativePath })} alt="" />
            ) : (
              <div className="placeholder">{local?.type ?? model?.type ?? ''}</div>
            )}
          </div>

          <div className="stack">
            <div className="row wrap gap-s">
              {(model?.type ?? local?.modelType) && <span className="pill">{String(model?.type ?? local?.modelType)}</span>}
              {(version?.baseModel ?? local?.baseModel) && <span className="pill">{version?.baseModel ?? local?.baseModel}</span>}
              {local && <span className="pill ok">Sur le PC</span>}
              {(local?.hasUpdate || civit?.hasUpdate) && <span className="pill accent">Mise à jour dispo</span>}
              {model?.stats && (
                <span className="muted small">
                  ↓ {compact(model.stats.downloadCount)} · ♥ {compact(model.stats.thumbsUpCount)}
                </span>
              )}
            </div>

            {civitError && <div className="muted small">CivitAI : {civitError}</div>}

            {local?.hasUpdate && local.latestVersionId && (
              <div className="update-banner row gap">
                <Icon name="sparkle" />
                <span className="grow">
                  Nouvelle version : <b>{local.latestVersion}</b> (tu as {local.version || 'une ancienne'})
                </span>
                {model && (
                  <button className="primary small" disabled={busy} onClick={() => download(local.latestVersionId!)}>
                    Télécharger
                  </button>
                )}
              </div>
            )}

            {versions.length > 0 && (
              <>
                <div className="section-title">Versions</div>
                <div className="chips wrap">
                  {versions.map((v) => (
                    <button
                      key={v.id}
                      className={`chip ${v.id === version?.id ? 'active' : ''}`}
                      onClick={() => setVersionId(v.id)}
                    >
                      {installed.has(v.id) && <Icon name="check" size={14} className="ok-icon" />}
                      {v.name}
                      {v.id === latestId && !installed.has(v.id) && civit?.hasUpdate && <span className="dot" />}
                    </button>
                  ))}
                </div>
              </>
            )}

            {version && (
              <div className="card stack">
                <div className="kv">
                  <span>Version</span>
                  <b>{version.name}</b>
                  <span>Base</span>
                  <b>{version.baseModel ?? '–'}</b>
                  <span>Publiée</span>
                  <b>{version.publishedAt ? new Date(version.publishedAt).toLocaleDateString() : '–'}</b>
                  {primaryFile && (
                    <>
                      <span>Fichier</span>
                      <b className="ellipsis">
                        {primaryFile.name} · {formatBytes(primaryFile.sizeKB * 1024)}
                        {primaryFile.metadata?.fp ? ` · ${primaryFile.metadata.fp}` : ''}
                      </b>
                    </>
                  )}
                </div>
                {installed.has(version.id) ? (
                  <div className="muted small row gap-s">
                    <Icon name="check" size={16} className="ok-icon" /> Cette version est déjà sur le PC
                  </div>
                ) : (
                  <div className="row gap-s">
                    {subs.length > 1 && (
                      <select className="grow" value={subFolder} onChange={(e) => setSubFolder(e.target.value)}>
                        {subs.map((s) => (
                          <option key={s} value={s}>
                            {category}/{s}
                          </option>
                        ))}
                      </select>
                    )}
                    <button className="primary grow" disabled={busy} onClick={() => download(version.id)}>
                      <Icon name="downloadArrow" size={18} /> Télécharger sur le PC
                    </button>
                  </div>
                )}
              </div>
            )}

            {words.length > 0 && (
              <>
                <div className="section-title">Mots-clés (toucher pour copier)</div>
                <div className="chips wrap">
                  {words.map((w) => (
                    <button key={w} className="chip" onClick={() => navigator.clipboard?.writeText(w).then(() => setStatus(`« ${w} » copié`))}>
                      {w}
                    </button>
                  ))}
                </div>
              </>
            )}

            {local && (
              <>
                <div className="section-title">Fichier sur le PC</div>
                <div className="card stack">
                  <div className="kv">
                    <span>Fichier</span>
                    <b className="ellipsis">{local.fileName}</b>
                    <span>Dossier</span>
                    <b className="ellipsis">{local.folder}</b>
                    <span>Taille</span>
                    <b>{local.size != null ? formatBytes(local.size) : '–'}</b>
                    {local.version && (
                      <>
                        <span>Version</span>
                        <b>{local.version}</b>
                      </>
                    )}
                    {local.sha256 && (
                      <>
                        <span>SHA256</span>
                        <b className="ellipsis mono">{local.sha256}</b>
                      </>
                    )}
                  </div>
                  <div className="action-grid">
                    <button disabled={busy} onClick={rename}>
                      <Icon name="rename" size={18} /> Renommer
                    </button>
                    <select
                      disabled={busy}
                      value=""
                      onChange={(e) => e.target.value && move(e.target.value)}
                      aria-label="Déplacer"
                    >
                      <option value="">Déplacer vers…</option>
                      {subs
                        .map((s) => (s ? `${category}/${s}` : category))
                        .filter((f) => f !== local.folder)
                        .map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                    </select>
                    <button disabled={busy} onClick={metadata}>
                      <Icon name="search" size={18} /> {local.connected ? 'Réimporter les infos' : 'Chercher sur CivitAI'}
                    </button>
                    <button className="danger" disabled={busy} onClick={remove}>
                      <Icon name="delete" size={18} /> Supprimer
                    </button>
                  </div>
                </div>
              </>
            )}

            {status && <div className="muted small">{status}</div>}

            {description && (
              <>
                <button className="ghost section-toggle" onClick={() => setShowDescription(!showDescription)}>
                  Description {showDescription ? '▴' : '▾'}
                </button>
                {showDescription && <div className="html-desc" dangerouslySetInnerHTML={{ __html: description }} />}
              </>
            )}
            {!description && local?.description && <div className="html-desc" dangerouslySetInnerHTML={{ __html: sanitize(local.description) }} />}

            {modelId && (
              <a className="muted small" href={`https://civitai.com/models/${modelId}`} target="_blank" rel="noreferrer">
                <Icon name="open" size={14} /> Ouvrir sur CivitAI
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
