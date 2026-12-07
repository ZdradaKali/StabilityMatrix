import { useCallback, useEffect, useRef, useState } from 'react'
import type { SmApi } from '../api'

// Remote control of the Inference tabs of Stability Matrix itself: the phone edits the same
// tab state as the desktop app and Stability Matrix runs the generation with all its features.

type Json = any // tab state is SM's own JSON, edited in place

interface Tab {
  index: number
  title: string
  type: string
  selected: boolean
  state: Json
  isGenerating: boolean
  progress: { value: number; maximum: number; text: string | null } | null
  outputs: string[] | null
}

interface Models {
  all: { path: string; name: string; isDiffusionModel: boolean; baseModel: string | null }[]
  vaes: string[]
  loras: string[]
  upscalers: string[]
  samplers: string[]
  schedulers: string[]
}

const TAB_KEY = 'sm-mobile-sm-tab'

// Labels of the fields shown, with the SM flag that turns each one on (as in the desktop cards)
const NUMBER_FIELDS: { key: string; label: string; flag?: string; step: number; min?: number; max?: number }[] = [
  { key: 'Steps', label: 'Steps', step: 1, min: 1, max: 150 },
  { key: 'RefinerSteps', label: 'Steps du refiner', flag: 'IsRefinerStepsEnabled', step: 1, min: 1 },
  { key: 'CfgScale', label: 'CFG', flag: 'IsCfgScaleEnabled', step: 0.5, min: 0, max: 30 },
  { key: 'DenoiseStrength', label: 'Denoise', flag: 'IsDenoiseStrengthEnabled', step: 0.05, min: 0, max: 1 },
  { key: 'Width', label: 'Largeur', flag: 'IsDimensionsEnabled', step: 8, min: 64 },
  { key: 'Height', label: 'Hauteur', flag: 'IsDimensionsEnabled', step: 8, min: 64 },
  { key: 'Length', label: 'Longueur (images)', flag: 'IsLengthEnabled', step: 1, min: 1 },
  { key: 'Scale', label: 'Facteur', step: 0.05, min: 1, max: 8 },
  { key: 'BatchSize', label: 'Images par lot', step: 1, min: 1, max: 16 },
  { key: 'BatchCount', label: 'Nombre de lots', step: 1, min: 1, max: 100 },
]

const MODULE_NAMES: Record<string, string> = {
  HiresFixModule: 'Hires fix',
  UpscalerModule: 'Upscale',
  FaceDetailerModule: 'Face detailer',
  ControlNetModule: 'ControlNet',
  FreeUModule: 'FreeU',
  LayerDiffuseModule: 'Layer diffuse',
  SaveImageModule: 'Sauvegarde',
}

export default function SmInference({ api, active }: { api: SmApi; active: boolean }) {
  const [connected, setConnected] = useState<boolean | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [tabIndex, setTabIndex] = useState<number>(() => Number(localStorage.getItem(TAB_KEY) ?? 0))
  const [state, setState] = useState<Json | null>(null)
  const [models, setModels] = useState<Models | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const dirty = useRef(false)
  const saveTimer = useRef<number | undefined>(undefined)

  const tab = tabs.find((t) => t.index === tabIndex) ?? tabs[0]

  const refresh = useCallback(
    async (takeState = false) => {
      try {
        const r = await api.get<{ connected: boolean; tabs: Tab[] }>('/api/inference')
        setConnected(r.connected)
        setTabs(r.tabs)
        const t = r.tabs.find((x) => x.index === tabIndex) ?? r.tabs[0]
        if (t && (takeState || !dirty.current)) setState(t.state)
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
  }, [active, tabIndex]) // eslint-disable-line react-hooks/exhaustive-deps

  // Reload when the gallery sends an image's settings to this tab
  useEffect(() => {
    const onReload = () => refresh(true)
    window.addEventListener('sm-inference-reload', onReload)
    return () => window.removeEventListener('sm-inference-reload', onReload)
  }, [refresh])

  // Poll while generating
  useEffect(() => {
    if (!active || !tab?.isGenerating) return
    const t = window.setInterval(() => refresh(), 1000)
    return () => window.clearInterval(t)
  }, [active, tab?.isGenerating, refresh])

  useEffect(() => localStorage.setItem(TAB_KEY, String(tabIndex)), [tabIndex])

  async function save(next: Json) {
    window.clearTimeout(saveTimer.current)
    dirty.current = false
    const r = await api.request<{ state: Json }>('PUT', `/api/inference/tabs/${tab.index}/state`, next)
    if (!dirty.current) setState(r.state)
  }

  /** Edit the state in place, then send it to SM after a short pause. */
  function edit(mutate: (s: Json) => void) {
    setState((old: Json) => {
      const next = structuredCloneSafe(old)
      mutate(next)
      dirty.current = true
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

  async function addTab() {
    const r = await api.post<{ index: number }>('/api/inference/tabs', { type: 'TextToImage' })
    setTabIndex(r.index)
  }

  if (connected === null || !state) return <div className="muted pad">Chargement de l'Inference de SM…</div>

  const model = state.Model
  const sampler = state.Sampler
  const prompt = state.Prompt
  const modules: Json[] = state.Modules?.$values ?? []
  const loraName = (p: string) => p.replace(/\.[^.]+$/, '').split(/[\\/]/).pop()

  return (
    <div className="stack">
      {!connected && (
        <div className="card row">
          <span className="grow small">SM n'est pas connecté à ComfyUI.</span>
          <button className="primary small" disabled={busy} onClick={connect}>
            Connecter
          </button>
        </div>
      )}

      <div className="chips">
        {tabs.map((t) => (
          <button
            key={t.index}
            className={`chip ${t.index === tab?.index ? 'active' : ''}`}
            onClick={() => setTabIndex(t.index)}
          >
            {t.title}&nbsp;<span className="muted">· {t.type}</span>
          </button>
        ))}
        <button className="chip" onClick={addTab}>
          +
        </button>
      </div>

      {/* Result */}
      {(tab?.isGenerating || (tab?.outputs?.length ?? 0) > 0) && (
        <div className="card result">
          {tab.outputs && tab.outputs.length > 0 && (
            <div className="result-grid">
              {tab.outputs.slice(0, 8).map((o) =>
                /\.(mp4|webm|webp)$/i.test(o) && /video|anim/i.test(o) ? (
                  <video key={o} src={api.url('/api/gallery/file', { path: o })} controls loop muted playsInline />
                ) : (
                  <a key={o} href={api.url('/api/gallery/file', { path: o })} target="_blank" rel="noreferrer">
                    <img src={api.url('/api/gallery/file', { path: o })} alt="" />
                  </a>
                ),
              )}
            </div>
          )}
          {tab.isGenerating && (
            <div className="stack">
              <progress max={tab.progress?.maximum || 1} value={tab.progress?.value ?? 0} />
              <div className="row small muted">
                <span className="grow">{tab.progress?.text ?? 'Génération…'}</span>
                <button className="danger small" onClick={() => api.post(`/api/inference/tabs/${tab.index}/cancel`)}>
                  Stop
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {error && (
        <div className="error" onClick={() => setError(null)}>
          {error}
        </div>
      )}

      {model && (
        <div className="card stack">
          <label>
            Modèle
            <select value={model.SelectedModelName ?? ''} disabled={busy} onChange={(e) => selectModel(e.target.value)}>
              <option value="">—</option>
              <optgroup label="Modèles de diffusion">
                {models?.all
                  .filter((m) => m.isDiffusionModel)
                  .map((m) => (
                    <option key={m.path} value={m.path}>
                      {m.name}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Checkpoints">
                {models?.all
                  .filter((m) => !m.isDiffusionModel)
                  .map((m) => (
                    <option key={m.path} value={m.path}>
                      {m.name}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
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
        </div>
      )}

      {prompt && (
        <div className="card stack">
          <textarea
            rows={5}
            placeholder="Prompt positif"
            value={prompt.Prompt ?? ''}
            onChange={(e) => edit((s) => (s.Prompt.Prompt = e.target.value))}
          />
          <textarea
            rows={2}
            placeholder="Prompt négatif"
            value={prompt.NegativePrompt ?? ''}
            onChange={(e) => edit((s) => (s.Prompt.NegativePrompt = e.target.value))}
          />
          {models && models.loras.length > 0 && (
            <select
              value=""
              onChange={(e) =>
                e.target.value &&
                edit((s) => (s.Prompt.Prompt = `${s.Prompt.Prompt ?? ''}${s.Prompt.Prompt ? ', ' : ''}<lora:${loraName(e.target.value)}:1>`))
              }
            >
              <option value="">+ Ajouter un LoRA au prompt</option>
              {models.loras.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {sampler && (
        <details className="card" open>
          <summary>Sampler</summary>
          <CardFields
            obj={sampler}
            models={models}
            onChange={(k, v) => edit((s) => (s.Sampler[k] = v))}
          />
        </details>
      )}

      {(state.BatchSize || state.Seed) && (
        <details className="card">
          <summary>
            Lot et seed {state.BatchSize ? `· ×${state.BatchSize.BatchSize}` : ''}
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

      {modules.map((m, i) => (
        <details key={i} className="card" open={!!m.IsEnabled}>
          <summary>
            <label className="row inline" onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                checked={!!m.IsEnabled}
                onChange={(e) => edit((s) => (s.Modules.$values[i].IsEnabled = e.target.checked))}
              />
              {MODULE_NAMES[m.$type] ?? m.$type?.replace(/Module$/, '')}
            </label>
          </summary>
          <div className="stack">
            {(m.$values ?? []).map((card: Json, j: number) => (
              <CardFields
                key={j}
                obj={card}
                models={models}
                onChange={(k, v) => edit((s) => (s.Modules.$values[i].$values[j][k] = v))}
              />
            ))}
          </div>
        </details>
      ))}

      <div className="generate-bar">
        <button className="primary big" disabled={!connected || tab?.isGenerating} onClick={generate}>
          {tab?.isGenerating ? 'Génération…' : 'Générer'}
        </button>
      </div>
    </div>
  )
}

/** Shows the fields of one SM card that are turned on, like the desktop card does. */
function CardFields({
  obj,
  models,
  onChange,
}: {
  obj: Json
  models: Models | null
  onChange: (key: string, value: unknown) => void
}) {
  const shown = NUMBER_FIELDS.filter((f) => typeof obj[f.key] === 'number' && (!f.flag || obj[f.flag]))
  return (
    <div className="stack">
      {obj.SelectedSampler && obj.IsSamplerSelectionEnabled !== false && (
        <div className="row gap">
          <label className="grow">
            Sampler
            <select value={obj.SelectedSampler.Name} onChange={(e) => onChange('SelectedSampler', { Name: e.target.value })}>
              {(models?.samplers ?? [obj.SelectedSampler.Name]).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          {obj.SelectedScheduler && obj.IsSchedulerSelectionEnabled !== false && (
            <label className="grow">
              Scheduler
              <select
                value={obj.SelectedScheduler.Name}
                onChange={(e) => onChange('SelectedScheduler', { Name: e.target.value })}
              >
                {(models?.schedulers ?? [obj.SelectedScheduler.Name]).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {obj.SelectedUpscaler && (
        <label>
          Upscaler
          <select
            value={obj.SelectedUpscaler.Name}
            onChange={(e) => onChange('SelectedUpscaler', { ...obj.SelectedUpscaler, Name: e.target.value })}
          >
            {(models?.upscalers ?? [obj.SelectedUpscaler.Name]).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      )}
      <div className="field-grid">
        {shown.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              type="number"
              step={f.step}
              min={f.min}
              max={f.max}
              value={Math.round(obj[f.key] * 1000) / 1000}
              onChange={(e) => onChange(f.key, Number(e.target.value))}
            />
          </label>
        ))}
      </div>
    </div>
  )
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v))
}
