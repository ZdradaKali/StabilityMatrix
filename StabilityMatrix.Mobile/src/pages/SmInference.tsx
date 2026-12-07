import { useCallback, useEffect, useRef, useState } from 'react'
import PromptInput from '../PromptInput'
import type { SmApi } from '../api'
import ModelPicker from '../ModelPicker'
import Icon from '../Icon'
import type { Package } from '../api'
import { isImageCard } from './ImageInput'
import ImageInput from './ImageInput'
import { CardFields, GenericCard, LORA_STACK, LoraSection, StackSection, type Json, type Models, type StackInfo } from './ModuleCards'

// Remote control of the Inference tabs of Stability Matrix itself: the phone edits the same
// tab state as the desktop app and Stability Matrix runs the generation with all its features.

interface Tab {
  index: number
  title: string
  type: string
  selected: boolean
  state: Json
  isGenerating: boolean
  progress: { value: number; maximum: number; text: string | null; isIndeterminate?: boolean } | null
  previewId?: number | null
  outputs: string[] | null
}

const TAB_KEY = 'sm-mobile-sm-tab'

export default function SmInference({ api, active }: { api: SmApi; active: boolean }) {
  const [connected, setConnected] = useState<boolean | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [tabIndex, setTabIndex] = useState<number>(() => Number(localStorage.getItem(TAB_KEY) ?? 0))
  const [state, setState] = useState<Json | null>(null)
  const [models, setModels] = useState<Models | null>(null)
  const [stacks, setStacks] = useState<StackInfo[]>([])
  const [viewer, setViewer] = useState<number | null>(null)
  const [synced, setSynced] = useState(false)
  const [comfyRunning, setComfyRunning] = useState(false)
  const [welcome, setWelcome] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const dirty = useRef(false)
  const lastEdit = useRef(0)
  const lastTabsJson = useRef('')
  const lastStateJson = useRef('')
  const saveTimer = useRef<number | undefined>(undefined)

  const tab = tabs.find((t) => t.index === tabIndex) ?? tabs[0]
  const stripRef = useRef<HTMLDivElement>(null)

  // Bring the selected tab into view in the strip (horizontal only: never move the page)
  useEffect(() => {
    const strip = stripRef.current
    const chip = strip?.querySelector<HTMLElement>('[data-active]')
    if (!strip || !chip) return
    const left = chip.offsetLeft - strip.offsetLeft
    if (left < strip.scrollLeft || left + chip.offsetWidth > strip.scrollLeft + strip.clientWidth - 48)
      strip.scrollTo({ left: Math.max(0, left - 16), behavior: 'smooth' })
  }, [tab?.index, tabs.length])

  const refresh = useCallback(
    async (takeState = false) => {
      try {
        const r = await api.get<{ connected: boolean; comfyRunning?: boolean; tabs: Tab[] }>('/api/inference')
        setConnected(r.connected)
        setComfyRunning(!!r.comfyRunning)
        // Only re-render when something changed (this runs every couple of seconds)
        const tabsJson = JSON.stringify(r.tabs)
        if (tabsJson !== lastTabsJson.current) {
          lastTabsJson.current = tabsJson
          setTabs(r.tabs)
        }
        const t = r.tabs.find((x) => x.index === tabIndex) ?? r.tabs[0]
        // Take the PC's state unless the user is editing on the phone right now
        const editing = dirty.current || Date.now() - lastEdit.current < 2500
        if (t && (takeState || !editing)) {
          const json = JSON.stringify(t.state)
          if (takeState || json !== lastStateJson.current) {
            if (!takeState && lastStateJson.current) {
              setSynced(true)
              window.setTimeout(() => setSynced(false), 2000)
            }
            lastStateJson.current = json
            setState(t.state)
          }
        }
        // SM opens its saved projects in the background the first time: ask again shortly
        if (r.tabs.length === 0) window.setTimeout(() => refresh(true), 1000)
      } catch (e) {
        setError(String(e))
      }
    },
    [api, tabIndex],
  )

  useEffect(() => {
    if (!active) return
    refresh(true)
    api.get<Models>('/api/inference/models').then(setModels, () => {})
  }, [active, tabIndex])

  // Module stacks of the tab (Steps, Addons, Styles, LoRA) and the modules each one accepts
  useEffect(() => {
    if (!active || !tab) return
    api.get<StackInfo[]>(`/api/inference/tabs/${tab.index}/stacks`).then(setStacks, () => setStacks([]))
  }, [active, tab?.index, tab?.type]) // eslint-disable-line react-hooks/exhaustive-deps // eslint-disable-line react-hooks/exhaustive-deps

  // Reload when the gallery sends an image's settings to this tab
  useEffect(() => {
    const onReload = () => refresh(true)
    window.addEventListener('sm-inference-reload', onReload)
    return () => window.removeEventListener('sm-inference-reload', onReload)
  }, [refresh])

  // Follow the PC: fast while generating, every 2 s otherwise (settings loaded from an image in
  // SM, a model picked on the desktop...). Paused while the page is hidden.
  useEffect(() => {
    if (!active) return
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh()
    }, tab?.isGenerating ? 1000 : 2000)
    return () => window.clearInterval(t)
  }, [active, tab?.isGenerating, refresh])

  useEffect(() => localStorage.setItem(TAB_KEY, String(tabIndex)), [tabIndex])

  async function save(next: Json) {
    window.clearTimeout(saveTimer.current)
    dirty.current = false
    const r = await api.request<{ state: Json }>('PUT', `/api/inference/tabs/${tab.index}/state`, next)
    if (!dirty.current) {
      lastStateJson.current = JSON.stringify(r.state)
      setState(r.state)
    }
  }

  /** Edit the state in place, then send it to SM after a short pause. */
  function edit(mutate: (s: Json) => void) {
    setState((old: Json) => {
      const next = structuredCloneSafe(old)
      mutate(next)
      dirty.current = true
      lastEdit.current = Date.now()
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => save(next).catch((e) => setError(String(e))), 600)
      return next
    })
  }

  async function selectModel(path: string) {
    setBusy(true)
    try {
      if (dirty.current) await save(state)
      const r = await api.post<{ state: Json }>(`/api/inference/tabs/${tab.index}/model`, { path })
      setState(r.state)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  /** Add or remove a module, like the + and the ✕ of the desktop cards. */
  async function stackAction(action: 'add' | 'remove', path: string, typeOrIndex: string | number) {
    setBusy(true)
    try {
      if (dirty.current) await save(state)
      const body = action === 'add' ? { path, type: typeOrIndex } : { path, index: typeOrIndex }
      const r = await api.post<{ state: Json }>(`/api/inference/tabs/${tab.index}/stacks/${action}`, body)
      if (action === 'add') {
        // A module the user adds is meant to be used: turn it on (and SM's LoRA section with it)
        const next = structuredCloneSafe(r.state)
        const list = path.split('.').reduce((n: Json, k) => n?.[k], next)?.$values
        if (list?.length) list[list.length - 1].IsEnabled = true
        if (path === LORA_STACK) next.Model.IsExtraNetworksEnabled = true
        setState(next)
        await save(next)
      } else setState(r.state)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const onAdd = (path: string, type: string) => stackAction('add', path, type)
  const onRemove = (path: string, index: number) => stackAction('remove', path, index)
  const stackAt = (path: string) => stacks.find((x) => x.path === path)

  async function generate() {
    setError(null)
    try {
      if (dirty.current) await save(state)
      await api.post(`/api/inference/tabs/${tab.index}/generate`)
      await refresh()
    } catch (e) {
      setError(String(e))
    }
  }

  async function connect() {
    setBusy(true)
    try {
      const r = await api.post<{ connected: boolean }>('/api/inference/connect')
      setConnected(r.connected)
      if (!r.connected) setError("ComfyUI n'est pas joignable. Lance-le depuis l'onglet Packages.")
      api.get<Models>('/api/inference/models').then(setModels, () => {})
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const [picker, setPicker] = useState(false)

  async function addTab(type: string) {
    setPicker(false)
    try {
      const r = await api.post<{ index: number }>('/api/inference/tabs', { type })
      setTabIndex(r.index)
      refresh()
    } catch (e) {
      setError(String(e))
    }
  }

  async function closeTab(index: number, title: string) {
    if (!confirm(`Fermer l'onglet « ${title} » ? (comme la croix sur le PC)`)) return
    try {
      await api.del(`/api/inference/tabs/${index}`)
      setTabIndex((i) => (i > index ? i - 1 : i === index ? Math.max(0, index - 1) : i))
      refresh()
    } catch (e) {
      setError(String(e))
    }
  }

  if (connected === null || !state) return <div className="muted pad">Chargement de l'Inference de SM…</div>

  const model = state.Model
  const sampler = state.Sampler
  const prompt = state.Prompt
  const special = [LORA_STACK, 'Sampler.Modules', 'Prompt.ModulesCardState']
  const otherStacks = stacks.filter((x) => !special.includes(x.path))
  const stackProps = { api, state, models, busy, edit, onAdd, onRemove }
  // Cards of other tab types (upscale, image to video...) that have no dedicated screen
  const KNOWN = ['Model', 'Sampler', 'Prompt', 'BatchSize', 'Seed', 'Modules']
  const imageKeys = Object.keys(state).filter((k) => isImageCard(state[k]))
  const extraKeys = Object.keys(state).filter(
    (k) => !KNOWN.includes(k) && !imageKeys.includes(k) && state[k] && typeof state[k] === 'object' && !Array.isArray(state[k]),
  )

  return (
    <div className="stack">
      {!connected &&
        (comfyRunning ? (
          <div className="card stack-tight">
            <span className="small">Waiting for ComfyUI to start...</span>
            <progress />
          </div>
        ) : (
          <div className="card row">
            <Icon name="info" size={18} />
            <span className="grow small">ComfyUI n'est pas lancé.</span>
            <button className="primary small" onClick={() => setWelcome(true)}>
              Lancer…
            </button>
          </div>
        ))}
      {welcome && (
        <WelcomeDialog
          api={api}
          onClose={() => setWelcome(false)}
          onLaunched={() => {
            setWelcome(false)
            setComfyRunning(true)
            refresh()
          }}
          onConnect={async () => {
            setWelcome(false)
            await connect()
          }}
        />
      )}

      <div className="chips tab-strip" ref={stripRef}>
        {tabs.map((t) => (
          <div
            key={t.index}
            className={`chip tab-chip ${t.index === tab?.index ? 'active' : ''}`}
            data-active={t.index === tab?.index || undefined}
          >
            <button className="tab-chip-main" onClick={() => setTabIndex(t.index)}>
              <Icon name={PROJECT_ICONS[t.type] ?? 'ptImage'} size={15} />
              {tabLabel(t.title, t.type)}
            </button>
            <button className="tab-chip-close" aria-label="Fermer l'onglet" onClick={() => closeTab(t.index, tabLabel(t.title, t.type))}>
              <Icon name="dismiss" size={12} />
            </button>
          </div>
        ))}
        <button className="chip" onClick={() => setPicker(true)} aria-label="Nouveau projet">
          <Icon name="add" size={15} />
        </button>
      </div>
      {picker && <NewProjectDialog api={api} onPick={addTab} onClose={() => setPicker(false)} />}

      <div className="inference-layout">
      <aside className="inference-output stack">
      {/* Result */}
      {tab?.isGenerating && (
        <div className="card output-live">
          <div className="output-progress">
            <div className="row gap-s small">
              <span className="grow ellipsis">{tab.progress?.text || 'Génération…'}</span>
              {tab.progress && tab.progress.maximum > 0 && !tab.progress.isIndeterminate && (
                <span className="muted">
                  {tab.progress.value} / {tab.progress.maximum} · {Math.round((100 * tab.progress.value) / tab.progress.maximum)} %
                </span>
              )}
            </div>
            {tab.progress && tab.progress.maximum > 0 && !tab.progress.isIndeterminate ? (
              <progress max={tab.progress.maximum} value={tab.progress.value} />
            ) : (
              <progress />
            )}
          </div>
          {tab.previewId != null ? (
            <img src={api.url(`/api/inference/tabs/${tab.index}/preview`, { v: tab.previewId })} alt="" />
          ) : (
            <div className="output-empty" />
          )}
        </div>
      )}
      {!tab?.isGenerating && (tab?.outputs?.length ?? 0) > 0 && (
        <div className="card result">
          <div className={`result-grid ${tab.outputs!.length === 1 ? 'single' : ''}`}>
            {tab.outputs!.slice(0, 8).map((o, i) =>
              isVideo(o) ? (
                <video key={o} src={api.url('/api/gallery/file', { path: o })} controls loop muted playsInline />
              ) : (
                <button key={o} className="result-thumb" onClick={() => setViewer(i)}>
                  <img src={api.url('/api/gallery/file', { path: o })} alt="" />
                </button>
              ),
            )}
          </div>
        </div>
      )}
      {synced && <div className="toast">Réglages mis à jour depuis le PC</div>}
      {error && (
        <div className="error" onClick={() => setError(null)}>
          {error}
        </div>
      )}
      {!tab?.isGenerating && !(tab?.outputs?.length) && (
        <div className="card output-placeholder muted small">Les images générées s'affichent ici</div>
      )}
      </aside>

      <div className="inference-settings stack">
      {imageKeys.map((k) => (
        <div key={k} className="card">
          <ImageInput api={api} card={state[k]} label="Image de départ" onChange={(c) => edit((s) => (s[k] = c))} />
        </div>
      ))}

      {model && (
        <div className="card stack">
          {'SelectedClip1Name' in model ? (
            // Flux / UNet card (FluxTextToImage tab): diffusion model + VAE + 2 text encoders, like the PC
            <>
              <div className="stack-tight">
                <span className="field-label">Modèle</span>
                <ModelPicker
                  api={api}
                  models={(models?.all ?? []).filter((m) => m.isDiffusionModel || models?.unets.includes(m.path))}
                  value={model.SelectedModelName}
                  disabled={busy}
                  onChange={(p) => edit((s) => (s.Model.SelectedModelName = p))}
                />
              </div>
              {(
                [
                  ['SelectedVaeName', 'VAE', models?.vaes.filter((v) => !v.startsWith('@')) ?? []],
                  ['SelectedClip1Name', 'CLIP 1', models?.clips ?? []],
                  ['SelectedClip2Name', 'CLIP 2', models?.clips ?? []],
                ] as [string, string, string[]][]
              ).map(([key, label, list]) => (
                <label key={key}>
                  {label}
                  <select value={model[key] ?? ''} onChange={(e) => edit((s) => (s.Model[key] = e.target.value || null))}>
                    <option value="">—</option>
                    {list.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </>
          ) : (
            <div className="stack-tight">
              <span className="field-label">Modèle</span>
              <ModelPicker
                api={api}
                models={models?.all ?? []}
                value={model.SelectedModelName}
                disabled={busy}
                onChange={selectModel}
              />
            </div>
          )}
          {model.IsClipModelSelectionEnabled && model.TextEncoderNames?.length > 0 && (
            <div className="muted small">Encodeurs : {model.TextEncoderNames.filter(Boolean).join(', ')}</div>
          )}
          {model.IsVaeSelectionEnabled && (
            <label>
              VAE
              <select value={model.SelectedVaeName ?? ''} onChange={(e) => edit((s) => (s.Model.SelectedVaeName = e.target.value))}>
                {models?.vaes.map((v) => (
                  <option key={v} value={v}>
                    {v === '@default' ? 'VAE du modèle' : v}
                  </option>
                ))}
              </select>
            </label>
          )}
          {stackAt(LORA_STACK) && <LoraSection {...stackProps} />}
        </div>
      )}

      {prompt && (
        <div className="card stack">
          <PromptInput
            rows={5}
            placeholder="Prompt positif"
            value={prompt.Prompt ?? ''}
            onChange={(v) => edit((s) => (s.Prompt.Prompt = v))}
          />
          <PromptInput
            rows={2}
            placeholder="Prompt négatif"
            value={prompt.NegativePrompt ?? ''}
            onChange={(v) => edit((s) => (s.Prompt.NegativePrompt = v))}
          />
        </div>
      )}

      {stackAt('Prompt.ModulesCardState') && <StackSection stack={stackAt('Prompt.ModulesCardState')!} {...stackProps} />}

      {sampler && (
        <details className="card">
          <summary>
            Sampler{' '}
            <span className="muted small recap">
              {[
                sampler.SelectedSampler?.Name,
                `${sampler.Steps} steps`,
                sampler.IsCfgScaleEnabled ? `CFG ${sampler.CfgScale}` : null,
                sampler.IsDimensionsEnabled ? `${sampler.Width}×${sampler.Height}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </summary>
          <CardFields
            obj={sampler}
            models={models}
            onChange={(k, v) => edit((s) => (s.Sampler[k] = v))}
          />
        </details>
      )}

      {stackAt('Sampler.Modules') && <StackSection stack={stackAt('Sampler.Modules')!} {...stackProps} />}

      {otherStacks.map((st) => (
        <StackSection key={st.path} stack={st} {...stackProps} />
      ))}

      {extraKeys.map((k) => (
        <details key={k} className="card" open>
          <summary>
            {typeof state[flagKey(k)] === 'boolean' ? (
              <label className="row inline" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={state[flagKey(k)]}
                  onChange={(e) => edit((s) => (s[flagKey(k)] = e.target.checked))}
                />
                {k.replace(/([a-z])([A-Z])/g, '$1 $2')}
              </label>
            ) : (
              k.replace(/([a-z])([A-Z])/g, '$1 $2')
            )}
          </summary>
          <GenericCard api={api} obj={state[k]} models={models} onChange={(f, v) => edit((s) => (s[k][f] = v))} />
        </details>
      ))}

      {(state.BatchSize || state.Seed) && (
        <details className="card">
          <summary>
            Lot et seed{' '}
            <span className="muted small recap">
              {state.BatchSize ? `${state.BatchSize.BatchSize} × ${state.BatchSize.BatchCount}` : ''}
              {state.Seed ? ` · ${state.Seed.IsRandomizeEnabled ? 'seed aléatoire' : `seed ${state.Seed.Seed}`}` : ''}
            </span>
          </summary>
          <div className="stack">
            {state.BatchSize && (
              <CardFields obj={state.BatchSize} models={models} onChange={(k, v) => edit((s) => (s.BatchSize[k] = v))} />
            )}
            {state.Seed && (
              <div className="row gap">
                <label className="grow">
                  Seed
                  <input
                    type="number"
                    value={state.Seed.Seed}
                    disabled={state.Seed.IsRandomizeEnabled}
                    onChange={(e) => edit((s) => (s.Seed.Seed = e.target.value))}
                  />
                </label>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={!!state.Seed.IsRandomizeEnabled}
                    onChange={(e) => edit((s) => (s.Seed.IsRandomizeEnabled = e.target.checked))}
                  />
                  Aléatoire
                </label>
              </div>
            )}
          </div>
        </details>
      )}

      <div className="generate-bar">
        {tab?.isGenerating ? (
          <button className="danger big launch" onClick={() => api.post(`/api/inference/tabs/${tab.index}/cancel`)}>
            <Icon name="stop" size={18} />
            Stop
          </button>
        ) : (
          <button
            className="primary big launch"
            disabled={!connected && comfyRunning}
            onClick={() => (connected ? generate() : setWelcome(true))}
          >
            <Icon name="sparkle" size={18} />
            Générer
          </button>
        )}
      </div>
      </div>
      </div>

      {viewer !== null && tab?.outputs?.[viewer] && (
        <Viewer
          api={api}
          items={tab.outputs.filter((o) => !isVideo(o))}
          index={viewer}
          onIndex={setViewer}
          onClose={() => setViewer(null)}
        />
      )}
    </div>
  )
}

const isVideo = (o: string) => /\.(mp4|webm|gif)$/i.test(o) || (/\.webp$/i.test(o) && /video|anim/i.test(o))

/** Same as SM's "Welcome to Inference" dialog: ComfyUI must run, offer to launch it. */
function WelcomeDialog({
  api,
  onClose,
  onLaunched,
  onConnect,
}: {
  api: SmApi
  onClose: () => void
  onLaunched: () => void
  onConnect: () => void
}) {
  const [packages, setPackages] = useState<(Package & { isComfy?: boolean; fullPath?: string })[] | null>(null)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api.packages().then((all) => {
      const comfy = (all as (Package & { isComfy?: boolean })[]).filter((p) => p.isComfy)
      setPackages(comfy)
      setSelected(comfy[0]?.id ?? '')
    }, (e) => setError(String(e)))
  }, [api])

  async function launch() {
    setBusy(true)
    try {
      await api.startPackage(selected)
      onLaunched()
    } catch (e) {
      setError(String(e))
      setBusy(false)
    }
  }

  return (
    <div className="dialog-scrim" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-body stack">
          <div className="stack-tight">
            <div className="dialog-title">Welcome to Inference</div>
            <div className="small">ComfyUI must be running to use Inference</div>
          </div>
          {packages === null ? (
            <div className="muted small">Chargement…</div>
          ) : packages.length === 0 ? (
            <div className="info-row">
              <Icon name="info" size={18} />
              <span>Aucun package ComfyUI installé. Installe-le depuis Stability Matrix sur le PC.</span>
            </div>
          ) : (
            <>
              <div className="info-row">
                <Icon name="info" size={18} />
                <span>Would you like to launch ComfyUI now?</span>
              </div>
              <select className="package-select" value={selected} onChange={(e) => setSelected(e.target.value)}>
                {packages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name ?? p.packageName}
                    {p.fullPath ? ` — ${p.fullPath}` : ''}
                  </option>
                ))}
              </select>
            </>
          )}
          {error && <div className="error small">{error}</div>}
        </div>
        <div className="dialog-footer">
          <button className="primary grow" disabled={busy || !selected} onClick={launch}>
            {busy ? '…' : 'Lancer'}
          </button>
          <button className="grow" onClick={onClose}>
            Fermer
          </button>
        </div>
        <button className="ghost small dialog-link" onClick={onConnect}>
          ComfyUI tourne déjà ? Se connecter
        </button>
      </div>
    </div>
  )
}

/** Full screen view of the results, swipe or arrows to go through them. */
function Viewer({
  api,
  items,
  index,
  onIndex,
  onClose,
}: {
  api: SmApi
  items: string[]
  index: number
  onIndex: (i: number) => void
  onClose: () => void
}) {
  const startX = useRef<number | null>(null)
  const path = items[Math.min(index, items.length - 1)]
  const go = (d: number) => onIndex((index + d + items.length) % items.length)
  return (
    <div
      className="viewer"
      onTouchStart={(e) => (startX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (startX.current === null) return
        const dx = e.changedTouches[0].clientX - startX.current
        startX.current = null
        if (Math.abs(dx) > 50 && items.length > 1) go(dx < 0 ? 1 : -1)
      }}
    >
      <div className="viewer-media" onClick={onClose}>
        <img src={api.url('/api/gallery/file', { path })} alt="" />
      </div>
      <div className="viewer-bar">
        {items.length > 1 && (
          <button className="ghost" onClick={() => go(-1)}>
            ‹
          </button>
        )}
        <span className="grow muted small center">
          {items.length > 1 ? `${index + 1} / ${items.length}` : ''}
        </span>
        <a className="button ghost" href={api.url('/api/gallery/file', { path })} download={path.split('/').pop()}>
          Télécharger
        </a>
        {items.length > 1 && (
          <button className="ghost" onClick={() => go(1)}>
            ›
          </button>
        )}
        <button className="ghost" onClick={onClose}>
          ✕
        </button>
      </div>
    </div>
  )
}

/** SM's on/off flag of a top-level card (IsUpscaleEnabled for Upscaler...). */
function flagKey(k: string) {
  return `Is${k.replace(/r$/, '')}Enabled`
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v))
}

// Icons of SM's "New Project" picker (InferenceProjectTypeExtensions)
/** Short names for untitled tabs, so two "New Project" tabs can be told apart. */
const PROJECT_NAMES: Record<string, string> = {
  TextToImage: 'Texte → image',
  ImageToImage: 'Image → image',
  Upscale: 'Upscale',
  WanTextToVideo: 'Texte → vidéo',
  WanImageToVideo: 'Image → vidéo',
  FluxTextToImage: 'Flux',
  ImageToVideo: 'SVD',
}

function tabLabel(title: string, type: string) {
  return !title || title === 'New Project' ? (PROJECT_NAMES[type] ?? title) : title
}

const PROJECT_ICONS: Record<string, string> = {
  TextToImage: 'ptImage',
  ImageToImage: 'ptImageMultiple',
  Upscale: 'ptResizeImage',
  WanTextToVideo: 'ptVideo',
  WanImageToVideo: 'ptVideoAdd',
  FluxTextToImage: 'ptSparkle',
  ImageToVideo: 'ptVideoRecording',
}

type ProjectGroup = { header: string; items: { type: string; name: string; description: string | null }[] }

/** SM's "New Project" dialog: project types grouped by Image / Video / Legacy. */
function NewProjectDialog({ api, onPick, onClose }: { api: SmApi; onPick: (type: string) => void; onClose: () => void }) {
  const [groups, setGroups] = useState<ProjectGroup[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api.get<ProjectGroup[]>('/api/inference/project-types').then(setGroups, (e) => setError(String(e)))
  }, [api])
  return (
    <div className="sheet" onClick={onClose}>
      <div className="sheet-body stack new-project" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <div className="title grow">Nouveau projet</div>
          <button className="icon-btn" aria-label="Fermer" onClick={onClose}>
            <Icon name="dismiss" />
          </button>
        </div>
        {error && <div className="error">{error}</div>}
        {!groups && !error && <div className="muted">Chargement…</div>}
        {groups?.map((g) => (
          <div key={g.header} className="stack-tight">
            <div className="section-title">{g.header}</div>
            <div className="project-grid">
              {g.items.map((i) => (
                <button key={i.type} className="project-card" onClick={() => onPick(i.type)}>
                  <span className="project-icon">
                    <Icon name={PROJECT_ICONS[i.type] ?? 'ptImage'} size={22} />
                  </span>
                  <span className="stack-tight">
                    <b>{i.name}</b>
                    {i.description && <span className="muted small">{i.description}</span>}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
