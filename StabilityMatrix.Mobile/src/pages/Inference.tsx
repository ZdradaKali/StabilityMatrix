import { useCallback, useEffect, useRef, useState } from 'react'
import type { SmApi } from '../api'
import {
  buildWorkflow,
  choices,
  DEFAULT_PARAMS,
  diffusionPreset,
  randomizeSeeds,
  randomSeed,
  SIZE_PRESETS,
  type InferenceParams,
} from '../comfy'

const PARAMS_KEY = 'sm-mobile-inference'
const WORKFLOW_KEY = 'sm-mobile-custom-workflow'

interface OutputImage {
  filename: string
  subfolder: string
  type: string
}

function loadParams(): InferenceParams {
  try {
    return { ...DEFAULT_PARAMS, ...JSON.parse(localStorage.getItem(PARAMS_KEY) ?? '{}') }
  } catch {
    return DEFAULT_PARAMS
  }
}

export default function Inference({ api, active }: { api: SmApi; active: boolean }) {
  const [comfy, setComfy] = useState<boolean | undefined>(undefined)
  const [info, setInfo] = useState<Record<string, any> | null>(null)
  const [p, setP] = useState<InferenceParams>(loadParams)
  const [mode, setMode] = useState<'simple' | 'workflow'>('simple')
  const [customWorkflow, setCustomWorkflow] = useState<string>(() => localStorage.getItem(WORKFLOW_KEY) ?? '')
  const [progress, setProgress] = useState<{ value: number; max: number } | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [outputs, setOutputs] = useState<OutputImage[]>([])
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [queue, setQueue] = useState(0)
  // crypto.randomUUID only exists in secure contexts (HTTPS/localhost), not on http://<LAN IP>
  const clientId = useRef(Math.random().toString(36).slice(2) + Date.now().toString(36))
  const promptId = useRef<string | null>(null)
  const ws = useRef<WebSocket | null>(null)

  const set = <K extends keyof InferenceParams>(k: K, v: InferenceParams[K]) => setP((old) => ({ ...old, [k]: v }))

  useEffect(() => localStorage.setItem(PARAMS_KEY, JSON.stringify(p)), [p])
  useEffect(() => localStorage.setItem(WORKFLOW_KEY, customWorkflow), [customWorkflow])

  // Find a running ComfyUI package
  const checkComfy = useCallback(async () => {
    try {
      const { available } = await api.comfyStatus()
      setComfy(available)
      if (available && !info) setInfo(await api.comfyGet<Record<string, any>>('/object_info'))
    } catch (e) {
      setError(String(e))
    }
  }, [api, info])

  useEffect(() => {
    if (active) checkComfy()
  }, [active, checkComfy])

  // WebSocket for progress + live previews
  const fetchResults = useCallback(
    async (id: string) => {
      const hist = await api.comfyGet<Record<string, any>>(`/history/${id}`)
      const imgs: OutputImage[] = []
      for (const node of Object.values<any>(hist[id]?.outputs ?? {})) {
        for (const key of ['images', 'gifs', 'videos']) for (const img of node[key] ?? []) imgs.push(img)
      }
      setOutputs(imgs.filter((i) => i.type === 'output'))
    },
    [api],
  )

  useEffect(() => {
    if (!comfy) return
    const url = api.url('/comfy/ws', { clientId: clientId.current }).replace(/^http/, 'ws')
    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'
    socket.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        // Binary preview: 4 bytes event type, 4 bytes image format, then the image
        const blob = new Blob([ev.data.slice(8)], { type: 'image/jpeg' })
        setPreview((old) => {
          if (old) URL.revokeObjectURL(old)
          return URL.createObjectURL(blob)
        })
        return
      }
      const msg = JSON.parse(ev.data)
      if (msg.type === 'status') setQueue(msg.data?.status?.exec_info?.queue_remaining ?? 0)
      if (msg.data?.prompt_id && msg.data.prompt_id !== promptId.current) return
      if (msg.type === 'progress') setProgress({ value: msg.data.value, max: msg.data.max })
      if (msg.type === 'execution_error') {
        setError(msg.data.exception_message ?? 'Erreur ComfyUI')
        setRunning(false)
      }
      if ((msg.type === 'executing' && msg.data.node === null) || msg.type === 'execution_success') {
        if (promptId.current) fetchResults(promptId.current)
        setRunning(false)
        setProgress(null)
      }
    }
    ws.current = socket
    return () => socket.close()
  }, [api, comfy, fetchResults])

  async function generate() {
    setError(null)
    setRunning(true)
    setOutputs([])
    setProgress(null)
    const seed = p.randomSeed ? randomSeed() : p.seed
    if (p.randomSeed) set('seed', seed)
    try {
      let prompt: unknown
      if (mode === 'workflow') {
        const wf = JSON.parse(customWorkflow)
        prompt = p.randomSeed ? randomizeSeeds(wf, seed) : wf
      } else {
        if (p.family === 'checkpoint' && !p.checkpoint) throw new Error('Choisis un checkpoint')
        if (p.family === 'diffusion' && (!p.unet || !p.textEncoder || !p.diffusionVae))
          throw new Error('Choisis le modèle, l\'encodeur de texte et le VAE')
        prompt = buildWorkflow(p, seed)
      }
      const r = await api.comfyPost<{ prompt_id: string; node_errors?: Record<string, any> }>('/prompt', {
        prompt,
        client_id: clientId.current,
      })
      promptId.current = r.prompt_id
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setRunning(false)
    }
  }

  async function interrupt() {
    await api.comfyPost('/interrupt', {})
  }

  async function uploadInit(file: File) {
    const form = new FormData()
    form.append('image', file)
    form.append('overwrite', 'true')
    try {
      const r = await api.request<{ name: string; subfolder: string }>('POST', '/comfy/upload/image', form)
      set('initImage', r.subfolder ? `${r.subfolder}/${r.name}` : r.name)
    } catch (e) {
      setError(String(e))
    }
  }

  if (comfy === undefined) return <div className="muted pad">Recherche de ComfyUI…</div>
  if (!comfy)
    return (
      <div className="stack">
        <h2>Inference</h2>
        <div className="card">
          ComfyUI ne tourne pas sur le PC. Lance-le depuis l'onglet Packages, puis{' '}
          <button className="ghost small" onClick={checkComfy}>
            réessaie
          </button>
          .
        </div>
      </div>
    )

  const checkpoints = choices(info, 'CheckpointLoaderSimple', 'ckpt_name')
  const loras = choices(info, 'LoraLoader', 'lora_name')
  const vaes = choices(info, 'VAELoader', 'vae_name')
  const samplers = choices(info, 'KSampler', 'sampler_name')
  const schedulers = choices(info, 'KSampler', 'scheduler')
  const upscalers = choices(info, 'UpscaleModelLoader', 'model_name')
  const unets = choices(info, 'UNETLoader', 'unet_name')
  const textEncoders = choices(info, 'CLIPLoader', 'clip_name')
  const clipTypes = choices(info, 'CLIPLoader', 'type')

  function selectUnet(unet: string) {
    const preset = diffusionPreset(unet, textEncoders, vaes)
    setP((o) => ({ ...o, unet, ...(preset ?? {}) }))
  }

  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Inference</h2>
        <div className="chips">
          <button className={`chip ${mode === 'simple' ? 'active' : ''}`} onClick={() => setMode('simple')}>
            Texte → Image
          </button>
          <button className={`chip ${mode === 'workflow' ? 'active' : ''}`} onClick={() => setMode('workflow')}>
            Workflow
          </button>
        </div>
      </div>

      {/* Result / live preview */}
      {(running || outputs.length > 0 || preview) && (
        <div className="card result">
          {outputs.length > 0 ? (
            <div className="result-grid">
              {outputs.map((o) =>
                /\.(mp4|webm)$/i.test(o.filename) ? (
                  <video key={o.filename} src={api.url('/comfy/view', { ...o })} controls loop autoPlay muted playsInline />
                ) : (
                  <a key={o.filename} href={api.url('/comfy/view', { ...o })} target="_blank" rel="noreferrer">
                    <img src={api.url('/comfy/view', { ...o })} alt="" />
                  </a>
                ),
              )}
            </div>
          ) : (
            preview && <img src={preview} alt="" className="preview" />
          )}
          {running && (
            <div className="stack">
              <progress max={progress?.max ?? 1} value={progress?.value ?? 0} />
              <div className="row small muted">
                <span className="grow">
                  {progress ? `${progress.value}/${progress.max}` : 'En attente…'} {queue > 1 && `· file : ${queue}`}
                </span>
                <button className="danger small" onClick={interrupt}>
                  Stop
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {error && <div className="error">{error}</div>}

      {mode === 'workflow' ? (
        <div className="card stack">
          <div className="muted small">
            Colle un workflow ComfyUI au format API (« Export (API) » dans ComfyUI). Les seeds sont randomisées si
            l'option est cochée.
          </div>
          <textarea rows={10} value={customWorkflow} onChange={(e) => setCustomWorkflow(e.target.value)} />
          <label className="row">
            <input type="checkbox" checked={p.randomSeed} onChange={(e) => set('randomSeed', e.target.checked)} />
            Seed aléatoire
          </label>
        </div>
      ) : (
        <>
          <div className="card stack">
            <div className="chips">
              <button
                className={`chip ${p.family === 'checkpoint' ? 'active' : ''}`}
                onClick={() => set('family', 'checkpoint')}
              >
                Checkpoint
              </button>
              <button
                className={`chip ${p.family === 'diffusion' ? 'active' : ''}`}
                onClick={() => set('family', 'diffusion')}
              >
                Diffusion (Anima…)
              </button>
            </div>
            {p.family === 'checkpoint' ? (
              <label>
                Checkpoint
                <select value={p.checkpoint} onChange={(e) => set('checkpoint', e.target.value)}>
                  <option value="">—</option>
                  {checkpoints.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label>
                  Modèle
                  <select value={p.unet} onChange={(e) => selectUnet(e.target.value)}>
                    <option value="">—</option>
                    {unets.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Encodeur de texte
                  <select value={p.textEncoder} onChange={(e) => set('textEncoder', e.target.value)}>
                    <option value="">—</option>
                    {textEncoders.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  VAE
                  <select value={p.diffusionVae} onChange={(e) => set('diffusionVae', e.target.value)}>
                    <option value="">—</option>
                    {vaes.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                {/anima/i.test(p.unet) && (
                  <div className="muted small">Réglages Anima appliqués : er_sde, sgm_uniform, 30 steps, CFG 4.</div>
                )}
              </>
            )}
            <textarea
              rows={4}
              placeholder="Prompt positif"
              value={p.positive}
              onChange={(e) => set('positive', e.target.value)}
            />
            <textarea
              rows={2}
              placeholder="Prompt négatif"
              value={p.negative}
              onChange={(e) => set('negative', e.target.value)}
            />
          </div>

          <details className="card" open={p.loras.length > 0}>
            <summary>LoRA ({p.loras.filter((l) => l.enabled).length})</summary>
            <div className="stack">
              {p.loras.map((l, i) => (
                <div key={i} className="lora">
                  <div className="row gap">
                    <input
                      type="checkbox"
                      checked={l.enabled}
                      onChange={(e) =>
                        set(
                          'loras',
                          p.loras.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)),
                        )
                      }
                    />
                    <select
                      className="grow"
                      value={l.name}
                      onChange={(e) =>
                        set(
                          'loras',
                          p.loras.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                        )
                      }
                    >
                      <option value="">—</option>
                      {loras.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                    <button
                      className="ghost small"
                      onClick={() =>
                        set(
                          'loras',
                          p.loras.filter((_, j) => j !== i),
                        )
                      }
                    >
                      ✕
                    </button>
                  </div>
                  <Slider
                    label="Force"
                    min={-2}
                    max={2}
                    step={0.05}
                    value={l.strength}
                    onChange={(v) =>
                      set(
                        'loras',
                        p.loras.map((x, j) => (j === i ? { ...x, strength: v, clipStrength: v } : x)),
                      )
                    }
                  />
                </div>
              ))}
              <button
                className="ghost"
                onClick={() => set('loras', [...p.loras, { name: '', strength: 1, clipStrength: 1, enabled: true }])}
              >
                + Ajouter un LoRA
              </button>
            </div>
          </details>

          <details className="card" open>
            <summary>Sampler</summary>
            <div className="stack">
              <div className="row gap">
                <label className="grow">
                  Sampler
                  <select value={p.sampler} onChange={(e) => set('sampler', e.target.value)}>
                    {samplers.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label className="grow">
                  Scheduler
                  <select value={p.scheduler} onChange={(e) => set('scheduler', e.target.value)}>
                    {schedulers.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
              </div>
              <Slider label="Steps" min={1} max={100} step={1} value={p.steps} onChange={(v) => set('steps', v)} />
              <Slider label="CFG" min={1} max={20} step={0.5} value={p.cfg} onChange={(v) => set('cfg', v)} />
              <div className="row gap">
                <label className="grow">
                  Seed
                  <input
                    type="number"
                    value={p.seed}
                    disabled={p.randomSeed}
                    onChange={(e) => set('seed', Number(e.target.value))}
                  />
                </label>
                <label className="row">
                  <input type="checkbox" checked={p.randomSeed} onChange={(e) => set('randomSeed', e.target.checked)} />
                  Aléatoire
                </label>
              </div>
            </div>
          </details>

          <details className="card">
            <summary>
              Taille · {p.width}×{p.height} · ×{p.batchSize}
            </summary>
            <div className="stack">
              <div className="chips">
                {SIZE_PRESETS.map(([name, w, h]) => (
                  <button
                    key={name}
                    className={`chip ${p.width === w && p.height === h ? 'active' : ''}`}
                    onClick={() => setP((o) => ({ ...o, width: w, height: h }))}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <div className="row gap">
                <label className="grow">
                  Largeur
                  <input type="number" step={8} value={p.width} onChange={(e) => set('width', Number(e.target.value))} />
                </label>
                <label className="grow">
                  Hauteur
                  <input
                    type="number"
                    step={8}
                    value={p.height}
                    onChange={(e) => set('height', Number(e.target.value))}
                  />
                </label>
              </div>
              <Slider label="Batch" min={1} max={8} step={1} value={p.batchSize} onChange={(v) => set('batchSize', v)} />
            </div>
          </details>

          <details className="card" open={!!p.initImage}>
            <summary>Image → Image {p.initImage ? '· activé' : ''}</summary>
            <div className="stack">
              <input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && uploadInit(e.target.files[0])} />
              {p.initImage && (
                <>
                  <img
                    className="init"
                    src={api.url('/comfy/view', { filename: p.initImage, type: 'input', subfolder: '' })}
                    alt=""
                  />
                  <Slider
                    label="Denoise"
                    min={0}
                    max={1}
                    step={0.05}
                    value={p.denoise}
                    onChange={(v) => set('denoise', v)}
                  />
                  <button className="ghost" onClick={() => set('initImage', null)}>
                    Retirer l'image
                  </button>
                </>
              )}
            </div>
          </details>

          <details className="card">
            <summary>Hires fix / Upscale {p.hiresEnabled ? '· activé' : ''}</summary>
            <div className="stack">
              <label className="row">
                <input type="checkbox" checked={p.hiresEnabled} onChange={(e) => set('hiresEnabled', e.target.checked)} />
                Hires fix
              </label>
              {p.hiresEnabled && (
                <>
                  <label>
                    Upscaler
                    <select value={p.hiresUpscaler} onChange={(e) => set('hiresUpscaler', e.target.value)}>
                      <option value="latent">Latent</option>
                      {upscalers.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <Slider
                    label="Facteur"
                    min={1}
                    max={3}
                    step={0.05}
                    value={p.hiresScale}
                    onChange={(v) => set('hiresScale', v)}
                  />
                  <Slider
                    label="Steps"
                    min={1}
                    max={60}
                    step={1}
                    value={p.hiresSteps}
                    onChange={(v) => set('hiresSteps', v)}
                  />
                  <Slider
                    label="Denoise"
                    min={0}
                    max={1}
                    step={0.05}
                    value={p.hiresDenoise}
                    onChange={(v) => set('hiresDenoise', v)}
                  />
                </>
              )}
              <label>
                Upscale final (modèle)
                <select value={p.upscaleModel} onChange={(e) => set('upscaleModel', e.target.value)}>
                  <option value="">Aucun</option>
                  {upscalers.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
            </div>
          </details>

          <details className="card">
            <summary>Avancé</summary>
            <div className="stack">
              {p.family === 'checkpoint' ? (
                <>
              <label>
                VAE
                <select value={p.vae} onChange={(e) => set('vae', e.target.value)}>
                  <option value="">VAE du checkpoint</option>
                  {vaes.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <Slider label="Clip skip" min={1} max={4} step={1} value={p.clipSkip} onChange={(v) => set('clipSkip', v)} />
                </>
              ) : (
                <label>
                  Type d'encodeur (CLIPLoader)
                  <select value={p.clipType} onChange={(e) => set('clipType', e.target.value)}>
                    {(clipTypes.length ? clipTypes : [p.clipType]).map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
              )}
              <button className="ghost" onClick={() => api.comfyGet<Record<string, any>>('/object_info').then(setInfo)}>
                Recharger la liste des modèles
              </button>
            </div>
          </details>
        </>
      )}

      <div className="generate-bar">
        <button className="primary big" disabled={running} onClick={generate}>
          {running ? 'Génération…' : 'Générer'}
        </button>
      </div>
    </div>
  )
}

function Slider(props: {
  label: string
  min: number
  max: number
  step: number
  value: number
  onChange: (v: number) => void
}) {
  return (
    <label className="slider">
      <span className="row">
        <span className="grow">{props.label}</span>
        <input
          className="num"
          type="number"
          step={props.step}
          value={props.value}
          onChange={(e) => props.onChange(Number(e.target.value))}
        />
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  )
}
