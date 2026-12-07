// Builds ComfyUI API-format workflows from the mobile Inference parameters,
// mirroring the main options of Stability Matrix's Inference tab.

export interface LoraEntry {
  name: string
  strength: number
  clipStrength: number
  enabled: boolean
}

export type ModelFamily = 'checkpoint' | 'diffusion'

export interface InferenceParams {
  family: ModelFamily
  checkpoint: string
  // Diffusion model mode (Anima, Flux, Qwen-Image...): separate model / text encoder / VAE
  unet: string
  textEncoder: string
  clipType: string
  diffusionVae: string
  vae: string // '' = checkpoint VAE
  clipSkip: number // 1 = none
  loras: LoraEntry[]
  positive: string
  negative: string
  sampler: string
  scheduler: string
  steps: number
  cfg: number
  seed: number
  randomSeed: boolean
  width: number
  height: number
  batchSize: number
  // img2img
  initImage: string | null // uploaded file name in ComfyUI input folder
  denoise: number
  // Hires fix
  hiresEnabled: boolean
  hiresScale: number
  hiresSteps: number
  hiresDenoise: number
  hiresUpscaler: string // 'latent' or an upscale model name
  // Final upscale with model
  upscaleModel: string // '' = none
}

export const DEFAULT_PARAMS: InferenceParams = {
  family: 'checkpoint',
  checkpoint: '',
  unet: '',
  textEncoder: '',
  clipType: 'stable_diffusion',
  diffusionVae: '',
  vae: '',
  clipSkip: 1,
  loras: [],
  positive: '',
  negative: 'lowres, bad anatomy, worst quality, low quality',
  sampler: 'euler_ancestral',
  scheduler: 'normal',
  steps: 25,
  cfg: 6,
  seed: 0,
  randomSeed: true,
  width: 832,
  height: 1216,
  batchSize: 1,
  initImage: null,
  denoise: 0.6,
  hiresEnabled: false,
  hiresScale: 1.5,
  hiresSteps: 15,
  hiresDenoise: 0.45,
  hiresUpscaler: 'latent',
  upscaleModel: '',
}

type Node = { class_type: string; inputs: Record<string, unknown> }
type Link = [string, number]

export function buildWorkflow(p: InferenceParams, seed: number): Record<string, Node> {
  const wf: Record<string, Node> = {}
  let n = 0
  const add = (class_type: string, inputs: Record<string, unknown>): string => {
    const id = String(++n)
    wf[id] = { class_type, inputs }
    return id
  }

  let model: Link
  let clip: Link
  let vae: Link
  if (p.family === 'diffusion') {
    model = [add('UNETLoader', { unet_name: p.unet, weight_dtype: 'default' }), 0]
    clip = [add('CLIPLoader', { clip_name: p.textEncoder, type: p.clipType, device: 'default' }), 0]
    vae = [add('VAELoader', { vae_name: p.diffusionVae }), 0]
  } else {
    const ckpt = add('CheckpointLoaderSimple', { ckpt_name: p.checkpoint })
    model = [ckpt, 0]
    clip = [ckpt, 1]
    vae = p.vae ? [add('VAELoader', { vae_name: p.vae }), 0] : [ckpt, 2]
  }

  for (const l of p.loras.filter((l) => l.enabled && l.name)) {
    const id = add('LoraLoader', {
      lora_name: l.name,
      strength_model: l.strength,
      strength_clip: l.clipStrength,
      model,
      clip,
    })
    model = [id, 0]
    clip = [id, 1]
  }

  if (p.family === 'checkpoint' && p.clipSkip > 1) clip = [add('CLIPSetLastLayer', { stop_at_clip_layer: -p.clipSkip, clip }), 0]

  const pos = add('CLIPTextEncode', { text: p.positive, clip })
  const neg = add('CLIPTextEncode', { text: p.negative, clip })

  let latent: Link
  let denoise = 1
  if (p.initImage) {
    const img = add('LoadImage', { image: p.initImage })
    const enc = add('VAEEncode', { pixels: [img, 0], vae })
    latent = p.batchSize > 1 ? [add('RepeatLatentBatch', { samples: [enc, 0], amount: p.batchSize }), 0] : [enc, 0]
    denoise = p.denoise
  } else {
    latent = [add('EmptyLatentImage', { width: p.width, height: p.height, batch_size: p.batchSize }), 0]
  }

  const sample = (latentIn: Link, steps: number, d: number) =>
    add('KSampler', {
      model,
      positive: [pos, 0],
      negative: [neg, 0],
      latent_image: latentIn,
      seed,
      steps,
      cfg: p.cfg,
      sampler_name: p.sampler,
      scheduler: p.scheduler,
      denoise: d,
    })

  let samples: Link = [sample(latent, p.steps, denoise), 0]
  let image: Link

  if (p.hiresEnabled) {
    if (p.hiresUpscaler === 'latent') {
      const up = add('LatentUpscaleBy', { samples, upscale_method: 'nearest-exact', scale_by: p.hiresScale })
      samples = [sample([up, 0], p.hiresSteps, p.hiresDenoise), 0]
    } else {
      // Pixel-space upscale with a model, then back to latent for the second pass
      const decoded = add('VAEDecode', { samples, vae })
      const loader = add('UpscaleModelLoader', { model_name: p.hiresUpscaler })
      const up = add('ImageUpscaleWithModel', { upscale_model: [loader, 0], image: [decoded, 0] })
      const w = Math.round((p.width * p.hiresScale) / 8) * 8
      const h = Math.round((p.height * p.hiresScale) / 8) * 8
      const scaled = add('ImageScale', { image: [up, 0], upscale_method: 'lanczos', width: w, height: h, crop: 'disabled' })
      const enc = add('VAEEncode', { pixels: [scaled, 0], vae })
      samples = [sample([enc, 0], p.hiresSteps, p.hiresDenoise), 0]
    }
  }

  image = [add('VAEDecode', { samples, vae }), 0]

  if (p.upscaleModel) {
    const loader = add('UpscaleModelLoader', { model_name: p.upscaleModel })
    image = [add('ImageUpscaleWithModel', { upscale_model: [loader, 0], image }), 0]
  }

  add('SaveImage', { images: image, filename_prefix: 'SM-Mobile/img' })
  return wf
}

/** Randomize every seed-like input of an imported API workflow. */
export function randomizeSeeds(wf: Record<string, Node>, seed: number) {
  const copy: Record<string, Node> = JSON.parse(JSON.stringify(wf))
  for (const node of Object.values(copy)) {
    for (const key of ['seed', 'noise_seed']) {
      if (typeof node.inputs?.[key] === 'number') node.inputs[key] = seed
    }
  }
  return copy
}

export const randomSeed = () => Math.floor(Math.random() * 2 ** 48)

/** Extract the list of choices of a node input from /object_info. */
export function choices(objectInfo: Record<string, any> | null, node: string, input: string): string[] {
  const spec = objectInfo?.[node]?.input?.required?.[input] ?? objectInfo?.[node]?.input?.optional?.[input]
  if (!spec) return []
  // Old format: [[...choices], {...}] ; new COMBO format: ['COMBO', { options: [...] }]
  if (Array.isArray(spec[0])) return spec[0]
  if (spec[0] === 'COMBO' && Array.isArray(spec[1]?.options)) return spec[1].options
  return []
}

export const SIZE_PRESETS: [string, number, number][] = [
  ['Portrait 2:3', 832, 1216],
  ['Carré', 1024, 1024],
  ['Paysage 3:2', 1216, 832],
  ['Portrait 9:16', 768, 1344],
  ['Paysage 16:9', 1344, 768],
  ['SD1.5 2:3', 512, 768],
  ['SD1.5 carré', 512, 512],
]

/**
 * Recommended settings for known diffusion model families, picked from the model file name.
 * Anima: official ComfyUI workflow (Qwen3 0.6B text encoder, Qwen-Image VAE, er_sde / sgm_uniform, CFG 4).
 */
export function diffusionPreset(
  unet: string,
  textEncoders: string[],
  vaes: string[],
): Partial<InferenceParams> | null {
  const find = (list: string[], re: RegExp) => list.find((x) => re.test(x.toLowerCase()))
  if (/anima/i.test(unet)) {
    return {
      textEncoder: find(textEncoders, /qwen_?3.*0\.?6b|qwen3.*06b/) ?? find(textEncoders, /qwen/) ?? '',
      diffusionVae: find(vaes, /qwen.?image/) ?? '',
      clipType: 'stable_diffusion',
      sampler: 'er_sde',
      scheduler: 'sgm_uniform',
      steps: 30,
      cfg: 4,
    }
  }
  return null
}
