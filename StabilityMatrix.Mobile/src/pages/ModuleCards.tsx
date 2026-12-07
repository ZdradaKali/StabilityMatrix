import { useState } from 'react'
import PromptInput from '../PromptInput'
import type { SmApi } from '../api'
import ModelPicker, { type PickerModel } from '../ModelPicker'
import ImageInput, { isImageCard } from './ImageInput'
import RegionEditor from './RegionEditor'

// Generic rendering of Stability Matrix's Inference cards and module stacks. SM saves every card
// as JSON; the phone reads that JSON and shows each field the way the desktop card does, so any
// module (Hires fix, Face detailer, NRS, FreeU...) can be edited without a dedicated screen.

export type Json = any // SM's own state JSON, edited in place

export interface LoraInfo extends PickerModel {
  triggerWords: string | null
}

export interface Models {
  all: PickerModel[]
  vaes: string[]
  unets: string[]
  clips: string[]
  loras: string[]
  loraInfo?: LoraInfo[]
  controlNets?: string[]
  upscalers: string[]
  samplers: string[]
  schedulers: string[]
  ultralytics?: string[]
  sams?: string[]
  promptExpansions?: string[]
  ipAdapters?: string[]
  clipVisions?: string[]
  preprocessors?: string[]
  resolutions?: string[]
}

export interface StackInfo {
  path: string
  title: string
  available: { type: string; name: string }[]
}

/** Walks a dotted path ("Sampler.Modules") in the tab state. */
export function at(state: Json, path: string): Json {
  return path.split('.').reduce((n, k) => (n == null ? n : n[k]), state)
}

// ---------- Main sampler-like cards (flag gated, as in the desktop cards) ----------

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

const ORIENTATIONS: [string, (w: number, h: number) => boolean][] = [
  ['Carré', (w, h) => w === h],
  ['Paysage', (w, h) => w > h],
  ['Portrait', (w, h) => h > w],
]

function parseRes(r: string): [number, number] | null {
  const m = r.toLowerCase().match(/^\s*(\d+)\s*x\s*(\d+)\s*$/)
  return m ? [Number(m[1]), Number(m[2])] : null
}

/** Sampler, upscaler and batch cards: shows the fields SM turns on for the selected model. */
export function CardFields({
  obj,
  models,
  onChange,
}: {
  obj: Json
  models: Models | null
  onChange: (key: string, value: unknown) => void
}) {
  const shown = NUMBER_FIELDS.filter((f) => typeof obj[f.key] === 'number' && (!f.flag || obj[f.flag]))
  const hasDims = shown.some((f) => f.key === 'Width')
  const presets = (models?.resolutions ?? []).map(parseRes).filter((r): r is [number, number] => !!r)
  const currentRes = `${obj.Width}x${obj.Height}`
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
      {hasDims && presets.length > 0 && (
        <label>
          Presets
          <select
            value={presets.some(([w, h]) => `${w}x${h}` === currentRes) ? currentRes : ''}
            onChange={(e) => {
              const r = parseRes(e.target.value)
              if (!r) return
              onChange('Width', r[0])
              onChange('Height', r[1])
            }}
          >
            <option value="">{obj.Width} × {obj.Height}</option>
            {ORIENTATIONS.map(([label, test]) => {
              const list = presets.filter(([w, h]) => test(w, h))
              return list.length === 0 ? null : (
                <optgroup key={label} label={label}>
                  {list.map(([w, h]) => (
                    <option key={`${w}x${h}`} value={`${w}x${h}`}>
                      {w} × {h}
                    </option>
                  ))}
                </optgroup>
              )
            })}
          </select>
        </label>
      )}
    </div>
  )
}

// ---------- Generic module cards ----------

/** Keys SM saves for its own use, not shown to the user. */
const HIDDEN = new Set([
  'GroupedResolutionsByAspectRatio',
  'DimensionStepChange',
  'SamDetectionHints',
  'SamMaskHintUseNegatives',
  'SelectedModelType',
  'ShowSamModelSelector',
  'PositivePrompt',
  'NegativePrompt',
  'layeredMaskEditor',
  'Modules',
  'InheritPrimarySamplerAddons',
  'EnableAddons',
  'CurrentBitmapSize',
])

/** Toggles that show or hide other fields of the same card. */
const GATES: Record<string, { keys: string[]; inverse?: boolean }> = {
  IsStepsEnabled: { keys: ['Steps'] },
  IsCfgScaleEnabled: { keys: ['Cfg', 'CfgScale'] },
  IsSamplerSelectionEnabled: { keys: ['Sampler', 'SelectedSampler'] },
  IsSchedulerSelectionEnabled: { keys: ['Scheduler', 'SelectedScheduler'] },
  UseSeparatePrompt: { keys: ['DetailerPrompt'] },
  InheritSeed: { keys: ['DetailerSeed'], inverse: true },
  IsPlasmaSamplerEnabled: { keys: ['PlasmaSamplerLatentNoise'] },
  IsPerChannelClampingEnabled: {
    keys: ['RedMin', 'RedMax', 'GreenMin', 'GreenMax', 'BlueMin', 'BlueMax'],
  },
}

/** Model fields of each card type, with the list they pick from (absent from the JSON when empty). */
const MODEL_FIELDS: Record<string, { key: string; label: string; list: (m: Models) => string[] }[]> = {
  FaceDetailer: [
    { key: 'BboxModel', label: 'Modèle BBox', list: (m) => (m.ultralytics ?? []).filter((p) => !p.startsWith('segm/')) },
    { key: 'SegmModel', label: 'Modèle de segmentation', list: (m) => (m.ultralytics ?? []).filter((p) => !p.startsWith('bbox/')) },
    { key: 'SamModel', label: 'Modèle SAM', list: (m) => m.sams ?? [] },
  ],
  PromptExpansion: [{ key: 'SelectedModel', label: 'Modèle', list: (m) => m.promptExpansions ?? [] }],
  ControlNet: [{ key: 'SelectedModel', label: 'Modèle ControlNet', list: (m) => m.controlNets ?? [] }],
  IPAdapter: [
    { key: 'SelectedModel', label: 'Modèle IP-Adapter', list: (m) => m.ipAdapters ?? [] },
    { key: 'SelectedClipVisionModel', label: 'CLIP Vision', list: (m) => m.clipVisions ?? [] },
  ],
}

/** Options of text fields that SM shows as a list. */
const STRING_OPTIONS: Record<string, (obj: Json) => string[]> = {
  SamDetectionHint: (o) => o.SamDetectionHints ?? [],
  SamMaskHintUseNegative: (o) => o.SamMaskHintUseNegatives ?? [],
  SelectedSamplingMethod: () => ['eps', 'v_prediction', 'lcm', 'x0'],
  SelectedWeightType: () => ['linear', 'ease in', 'ease out', 'ease in-out', 'reverse in-out', 'weak input', 'weak output', 'weak middle', 'strong middle', 'style transfer', 'composition', 'strong style transfer'],
}

const LABELS: Record<string, string> = {
  Denoise: 'Denoise',
  Cfg: 'CFG',
  Feather: 'Feather',
  GuideSize: 'Guide size',
  GuideSizeFor: 'Guide size pour BBox',
  MaxSize: 'Taille max',
  Cycle: 'Cycles',
  DropSize: 'Drop size',
  NoiseMask: 'Noise mask',
  ForceInpaint: 'Forcer l’inpaint',
  InheritSeed: 'Reprendre la seed',
  UseSeparatePrompt: 'Prompt séparé',
  UseTiledEncode: 'Encodage en tuiles',
  UseTiledDecode: 'Décodage en tuiles',
  IsStepsEnabled: 'Steps perso',
  IsCfgScaleEnabled: 'CFG perso',
  IsSamplerSelectionEnabled: 'Sampler perso',
  IsSchedulerSelectionEnabled: 'Scheduler perso',
  DetailerPrompt: 'Prompt du detailer',
  DetailerWildcard: 'Wildcard',
  DetailerSeed: 'Seed du detailer',
  IsLogOutputEnabled: 'Afficher le prompt généré',
  DisableCudnn: 'Désactiver cuDNN',
  Strength: 'Force',
  SelectImageCardViewModel: 'Image',
  SelectImage: 'Image de départ',
  ImageLoader: 'Image de départ',
  Weight: 'Poids',
  StartPercent: 'Début (%)',
  EndPercent: 'Fin (%)',
  StartAt: 'Début',
  EndAt: 'Fin',
}

function label(key: string) {
  return (
    LABELS[key] ??
    key
      .replace(/^(Is|Selected)(?=[A-Z])/, '')
      .replace(/Enabled$/, '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/^./, (c) => c.toUpperCase())
  )
}

const FLOAT_KEY =
  /Threshold|Denoise|Weight|Strength|Percent|Multiplier|LatentNoise|Cfg|Scale|CropFactor|At$|^[BS][12]$|Skew|Stretch|Squash|Turbulence|^(Value|Red|Green|Blue)(Min|Max)$/

/** RelativePath of a model saved by SM (local, remote or downloadable), matched to the list. */
function modelPath(v: Json, list: string[]): string {
  if (!v) return ''
  if (v.RemoteName) return v.RemoteName
  const local: string | undefined = v.Local?.RelativePath?.replace(/\\/g, '/')
  if (local) return list.find((p) => local.endsWith(p)) ?? local
  const d = v.DownloadableResource
  if (d?.FileName) return d.RelativeDirectory ? `${d.RelativeDirectory}/${d.FileName}` : d.FileName
  return ''
}

const CARD_NOTES: Record<string, string> = {
}

/** Any SM card: toggles, numbers, lists, models and nested prompt/seed cards. */
export function GenericCard({
  api,
  obj,
  models,
  onChange,
}: {
  api?: SmApi
  obj: Json
  models: Models | null
  onChange: (key: string, value: unknown) => void
}) {
  const type: string = obj.$type ?? ''
  if (type === 'Sampler' || type === 'Upscaler') return <CardFields obj={obj} models={models} onChange={onChange} />
  if (type === 'RegionalPrompt') {
    const ed = obj.layeredMaskEditor ?? {}
    return (
      <RegionEditor
        editor={ed}
        fallbackSize={{ width: ed.CanvasSize?.Width || 1024, height: ed.CanvasSize?.Height || 1024 }}
        onChange={(e) => onChange('layeredMaskEditor', e)}
      />
    )
  }

  const gated = new Map<string, boolean>()
  for (const [flag, g] of Object.entries(GATES))
    if (flag in obj) for (const k of g.keys) gated.set(k, g.inverse ? !obj[flag] : !!obj[flag])

  const keys = Object.keys(obj).filter((k) => !k.startsWith('$') && !HIDDEN.has(k) && gated.get(k) !== false)
  const bools = keys.filter((k) => typeof obj[k] === 'boolean')
  const others = keys.filter((k) => typeof obj[k] !== 'boolean')
  const modelFields = MODEL_FIELDS[type] ?? []

  return (
    <div className="stack">
      {CARD_NOTES[type] && <div className="muted small">{CARD_NOTES[type]}</div>}
      {modelFields
        .filter((f) => !(f.key === 'SamModel' && obj.ShowSamModelSelector === false))
        .map((f) => {
          const list = models ? f.list(models) : []
          const value = modelPath(obj[f.key], list)
          return (
            <label key={f.key}>
              {f.label}
              <select
                value={value || '@none'}
                onChange={(e) =>
                  onChange(f.key, e.target.value === '@none' ? null : { RemoteName: e.target.value, Type: 2 })
                }
              >
                {!list.includes('@none') && <option value="@none">Aucun</option>}
                {value && !list.includes(value) && <option value={value}>{value}</option>}
                {list.map((p) => (
                  <option key={p} value={p}>
                    {p === '@none' ? 'Aucun' : p}
                  </option>
                ))}
              </select>
            </label>
          )
        })}
      {type === 'ControlNet' && (
        <label>
          Préprocesseur
          <select
            value={obj.SelectedPreprocessor?.Value ?? 'none'}
            onChange={(e) => onChange('SelectedPreprocessor', { Value: e.target.value })}
          >
            {(models?.preprocessors ?? ['none']).map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
      )}
      {others
        .filter((k) => typeof obj[k] !== 'number')
        .map((k) => (
          <Field key={k} api={api} k={k} obj={obj} models={models} onChange={onChange} />
        ))}
      {others.some((k) => typeof obj[k] === 'number') && (
        <div className="field-grid">
          {others
            .filter((k) => typeof obj[k] === 'number')
            .map((k) => (
              <Field key={k} k={k} obj={obj} models={models} onChange={onChange} />
            ))}
        </div>
      )}
      {bools.length > 0 && (
        <div className="toggle-grid">
          {bools.map((k) => (
            <label key={k} className="row inline">
              <input type="checkbox" checked={!!obj[k]} onChange={(e) => onChange(k, e.target.checked)} />
              {label(k)}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

function Field({
  api,
  k,
  obj,
  models,
  onChange,
}: {
  api?: SmApi
  k: string
  obj: Json
  models: Models | null
  onChange: (key: string, value: unknown) => void
}) {
  const v = obj[k]
  if (typeof v === 'number') {
    const float = FLOAT_KEY.test(k) || !Number.isInteger(v)
    return (
      <label className="num-field">
        {label(k)}
        <input
          type="number"
          step={float ? 0.05 : 1}
          value={Math.round(v * 1000) / 1000}
          onChange={(e) => onChange(k, Number(e.target.value))}
        />
      </label>
    )
  }
  if (typeof v === 'string') {
    const opts = STRING_OPTIONS[k]?.(obj)
    if (opts && opts.length > 0)
      return (
        <label>
          {label(k)}
          <select value={v} onChange={(e) => onChange(k, e.target.value)}>
            {!opts.includes(v) && <option>{v}</option>}
            {opts.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </label>
      )
    return (
      <label>
        {label(k)}
        <input value={v} onChange={(e) => onChange(k, e.target.value)} />
      </label>
    )
  }
  if (isImageCard(v)) {
    return api ? <ImageInput api={api} card={v} label={label(k)} onChange={(c) => onChange(k, c)} /> : null
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    // Sampler / scheduler of a module card
    if ('Name' in v && (k === 'Sampler' || k === 'Scheduler')) {
      const list = (k === 'Sampler' ? models?.samplers : models?.schedulers) ?? [v.Name]
      return (
        <label>
          {label(k)}
          <select value={v.Name} onChange={(e) => onChange(k, { ...v, Name: e.target.value })}>
            {!list.includes(v.Name) && <option>{v.Name}</option>}
            {list.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      )
    }
    // Nested prompt card
    if ('Prompt' in v && 'NegativePrompt' in v) {
      return (
        <div className="stack-tight">
          <span className="field-label">{label(k)}</span>
          <PromptInput rows={2} placeholder="Prompt" value={v.Prompt ?? ''} onChange={(x) => onChange(k, { ...v, Prompt: x })} />
          <PromptInput
            rows={1}
            placeholder="Négatif"
            value={v.NegativePrompt ?? ''}
            onChange={(x) => onChange(k, { ...v, NegativePrompt: x })}
          />
        </div>
      )
    }
    // Nested seed card
    if ('Seed' in v && 'IsRandomizeEnabled' in v) {
      return (
        <div className="row gap">
          <label className="grow">
            {label(k)}
            <input
              type="number"
              value={v.Seed}
              disabled={v.IsRandomizeEnabled}
              onChange={(e) => onChange(k, { ...v, Seed: e.target.value })}
            />
          </label>
          <label className="row">
            <input type="checkbox" checked={!!v.IsRandomizeEnabled} onChange={(e) => onChange(k, { ...v, IsRandomizeEnabled: e.target.checked })} />
            Aléatoire
          </label>
        </div>
      )
    }
  }
  return null
}

// ---------- Module stacks ----------

const STACK_TITLES: Record<string, string> = {
  Modules: 'Étapes',
  'Sampler.Modules': 'Modules complémentaires',
  'Prompt.ModulesCardState': 'Styles',
}

/** A list of SM modules (Steps, Addons, Styles) with toggles, remove and the + of the desktop app. */
export function StackSection({
  api,
  stack,
  state,
  models,
  busy,
  edit,
  onAdd,
  onRemove,
}: {
  api: SmApi
  stack: StackInfo
  state: Json
  models: Models | null
  busy: boolean
  edit: (mutate: (s: Json) => void) => void
  onAdd: (path: string, type: string) => void
  onRemove: (path: string, index: number) => void
}) {
  const node = at(state, stack.path)
  const modules: Json[] = node?.$values ?? []
  const names = Object.fromEntries(stack.available.map((a) => [a.type, a.name]))
  return (
    <div className="stack">
      <div className="section-title">{STACK_TITLES[stack.path] ?? stack.title}</div>
      {modules.map((m, i) => (
        <details key={`${m.$type}-${i}`} className="card" open={!!m.IsEnabled}>
          <summary>
            <label className="row inline grow" onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                checked={!!m.IsEnabled}
                onChange={(e) => edit((s) => (at(s, stack.path).$values[i].IsEnabled = e.target.checked))}
              />
              {names[m.$type] ?? m.$type?.replace(/Module$/, '')}
            </label>
            <button
              className="icon-btn"
              title="Retirer"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault()
                onRemove(stack.path, i)
              }}
            >
              ✕
            </button>
          </summary>
          <div className="stack">
            {(m.$values ?? []).map((card: Json, j: number) => (
              <GenericCard
                key={j}
                api={api}
                obj={card}
                models={models}
                onChange={(k, v) => edit((s) => (at(s, stack.path).$values[i].$values[j][k] = v))}
              />
            ))}
            {(m.$values ?? []).length === 0 && <div className="muted small">Pas de réglage, il suffit de l'activer.</div>}
          </div>
        </details>
      ))}
      <AddModule available={stack.available} disabled={busy} onAdd={(t) => onAdd(stack.path, t)} />
    </div>
  )
}

function AddModule({
  available,
  disabled,
  onAdd,
}: {
  available: { type: string; name: string }[]
  disabled: boolean
  onAdd: (type: string) => void
}) {
  if (available.length === 1)
    return (
      <button className="add-btn" disabled={disabled} onClick={() => onAdd(available[0].type)}>
        + {available[0].name}
      </button>
    )
  return (
    <select className="add-btn" value="" disabled={disabled} onChange={(e) => e.target.value && onAdd(e.target.value)}>
      <option value="">+ Ajouter un module</option>
      {available.map((a) => (
        <option key={a.type} value={a.type}>
          {a.name}
        </option>
      ))}
    </select>
  )
}

// ---------- LoRA (Model.ExtraNetworks), like SM's Extra Networks card ----------

export const LORA_STACK = 'Model.ExtraNetworks'

export function LoraSection({
  api,
  state,
  models,
  busy,
  edit,
  onAdd,
  onRemove,
}: {
  api: SmApi
  state: Json
  models: Models | null
  busy: boolean
  edit: (mutate: (s: Json) => void) => void
  onAdd: (path: string, type: string) => void
  onRemove: (path: string, index: number) => void
}) {
  const modules: Json[] = at(state, LORA_STACK)?.$values ?? []
  const loras: LoraInfo[] = models?.loraInfo ?? []
  const [copied, setCopied] = useState<string | null>(null)

  function addTriggers(words: string) {
    edit((s) => {
      const p: string = s.Prompt.Prompt ?? ''
      if (!p.includes(words)) s.Prompt.Prompt = p.trim() ? `${p.replace(/[\s,]+$/, '')}, ${words}` : words
    })
    setCopied(words)
    window.setTimeout(() => setCopied(null), 1500)
  }

  return (
    <div className="stack-tight">
      <span className="field-label">LoRA</span>
      {modules.map((m, i) => {
        const card = m.$values?.[0]
        if (!card) return null
        const info = loras.find((l) => l.path === card.SelectedModelName)
        const set = (k: string, v: unknown) => edit((s) => (at(s, LORA_STACK).$values[i].$values[0][k] = v))
        return (
          <div key={i} className={`lora-card stack-tight ${m.IsEnabled ? '' : 'off'}`}>
            <div className="row gap">
              <label className="row inline grow small">
                <input
                  type="checkbox"
                  checked={!!m.IsEnabled}
                  onChange={(e) =>
                    edit((s) => {
                      at(s, LORA_STACK).$values[i].IsEnabled = e.target.checked
                      if (e.target.checked) s.Model.IsExtraNetworksEnabled = true
                    })
                  }
                />
                Actif
              </label>
              <button className="icon-btn" title="Retirer" disabled={busy} onClick={() => onRemove(LORA_STACK, i)}>
                ✕
              </button>
            </div>
            <ModelPicker api={api} models={loras} value={card.SelectedModelName} disabled={busy} onChange={(p) => set('SelectedModelName', p)} />
            {card.IsModelWeightEnabled !== false && (
              <Slider label="Force" value={card.ModelWeight} onChange={(v) => set('ModelWeight', v)} />
            )}
            {card.IsClipWeightEnabled && <Slider label="Force CLIP" value={card.ClipWeight} onChange={(v) => set('ClipWeight', v)} />}
            <label className="row inline small">
              <input type="checkbox" checked={!!card.IsClipWeightEnabled} onChange={(e) => set('IsClipWeightEnabled', e.target.checked)} />
              Force CLIP séparée
            </label>
            {info?.triggerWords && (
              <div className="row gap small">
                <span className="muted grow">Trigger words : {info.triggerWords}</span>
                <button className="small" onClick={() => addTriggers(info.triggerWords!)}>
                  {copied === info.triggerWords ? 'Ajouté' : '+ prompt'}
                </button>
              </div>
            )}
          </div>
        )
      })}
      <button className="add-btn" disabled={busy || loras.length === 0} onClick={() => onAdd(LORA_STACK, 'LoraModule')}>
        + LoRA
      </button>
    </div>
  )
}

function Slider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="row gap slider">
      <span className="small grow-0">{label}</span>
      <input className="grow" type="range" min={-2} max={3} step={0.05} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <input
        className="num-small"
        type="number"
        step={0.05}
        value={Math.round(value * 100) / 100}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  )
}
