import { useCallback, useEffect, useRef, useState } from 'react'
import type { SmApi } from '../api'
import ModelPicker from '../ModelPicker'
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
  progress: { value: number; maximum: number; text: string | null } | null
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

  async function addTab() {
    const r = await api.post<{ index: number }>('/api/inference/tabs', { type: 'TextToImage' })
    setTabIndex(r.index)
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

      {imageKeys.map((k) => (
        <div key={k} className="card">
          <ImageInput api={api} card={state[k]} label="Image de départ" onChange={(c) => edit((s) => (s[k] = c))} />
        </div>
      ))}

      {model && (
        <div className="card stack">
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
        </div>
      )}

      {stackAt('Prompt.ModulesCardState') && <StackSection stack={stackAt('Prompt.ModulesCardState')!} {...stackProps} />}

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

      <div className="generate-bar">
        <button className="primary big" disabled={!connected || tab?.isGenerating} onClick={generate}>
          {tab?.isGenerating ? 'Génération…' : 'Générer'}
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
