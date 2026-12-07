# Stability Matrix Mobile Companion

Control your Stability Matrix PC from your phone: start and stop packages, manage your models, generate with ComfyUI and browse everything you've made. It works on your local network, or from anywhere through [Tailscale](https://tailscale.com).

<p align="center">
  <img src="./packages.png" width="200" alt="Packages" />
  <img src="./inference.png" width="200" alt="Inference" />
  <img src="./gallery.png" width="200" alt="Gallery" />
  <img src="./models.png" width="200" alt="Models" />
</p>

## Features

- **Packages**: list installed packages, start and stop them, and follow the live console.
- **Models**: browse checkpoints, LoRAs, VAEs, upscalers and more by type, with previews, base model and trigger words. Delete models, refresh the index, or send a Civitai link to download a model straight onto the PC (with download progress).
- **Inference** (ComfyUI): checkpoint, any number of LoRAs, positive and negative prompts, sampler and scheduler, steps, CFG, seed, size presets, batch, img2img with denoise, hires fix (latent or upscale model), final model upscale, VAE and clip skip. Live progress with previews, a stop button, and a "Workflow" mode that runs any ComfyUI workflow exported in API format. Parameters are remembered on the phone.
- **Gallery**: every image and video in `Library/Images`, newest first, with infinite scroll, a fullscreen viewer, download and delete.
- **Installable**: it is a PWA, so you can add it to the home screen on Android or iOS without any store.

## Setup

1. In Stability Matrix, open **Settings → Integrations → Remote Access (Mobile Companion)** and turn it on. The default port is `7861`.
2. Scan the **QR code** with the phone camera. It contains the PC address and the token, so the app connects right away. If the PC has several addresses (LAN, Tailscale…), pick one in the list above the QR code.
3. Use the browser's "Add to home screen" option to get an app icon.

<p align="center"><img src="./desktop-settings.png" width="700" alt="Remote Access settings with the QR code" /></p>

Without the QR code: open `http://<PC address>:7861` on the phone and paste the token (Copy button), or open `http://<PC address>:7861/#token=<token>`.

For access outside the house, install Tailscale on the PC and the phone and use the PC's `100.x.y.z` Tailscale address. Don't expose the port directly to the internet.

## Troubleshooting

**The page loads forever on the phone, but `http://localhost:7861/api/ping` works on the PC.** The Windows firewall is blocking incoming connections. If the "Allow access" popup was closed on first launch, Windows created a *block* rule for Stability Matrix. Fix it like this:

1. Open Windows Defender Firewall → Advanced settings → Inbound Rules and delete the StabilityMatrix rules with a red icon.
2. In an admin PowerShell, run:
   ```powershell
   New-NetFirewallRule -DisplayName "Stability Matrix Remote" -Direction Inbound -Protocol TCP -LocalPort 7861 -Action Allow -Profile Private
   ```
3. Make sure the Wi-Fi network is set to *Private*, not *Public*. Third-party firewalls (GlassWire…) need the same exception.

**Nothing happens with a Tailscale address (`100.x`).** Tailscale has to be running on the phone too.

**Don't forget the port** (`:7861`) when typing the address by hand.

## How it works

```
Phone (PWA) ──HTTP/WS + token──▶ Stability Matrix (embedded Kestrel server, port 7861)
                                   ├─ /api/*      packages, models, downloads, gallery
                                   ├─ /comfy/*    reverse proxy (HTTP + WebSocket) to the running ComfyUI
                                   └─ /           the mobile web app itself (embedded resources)
```

- The server runs **inside** Stability Matrix (`StabilityMatrix.Avalonia/RemoteApi`) and reuses its services (`RunningPackageService`, `IModelIndexService`, `IModelImportService`…). A package started from the phone shows up as running in the desktop app, and the reverse is true too.
- It is opt-in and every `/api` and `/comfy` call needs the token (`Authorization: Bearer <token>` or `?token=`). File access is limited to the Models and Images folders.
- ComfyUI only needs to listen on localhost: the phone goes through the proxy. Set `STABILITYMATRIX_REMOTE_COMFY_URL` to target a ComfyUI that Stability Matrix doesn't manage.
- The mobile app lives in `StabilityMatrix.Mobile` (React + TypeScript + Vite). `npm run build` writes it to `StabilityMatrix.Avalonia/RemoteApi/wwwroot`, which is embedded in the executable.

## API

| Method | Route | Description |
| --- | --- | --- |
| GET | `/api/ping` | Health check (no token needed) |
| GET | `/api/status` | Version and running packages |
| GET | `/api/packages` | Installed packages and their state |
| POST | `/api/packages/{id}/start` · `/stop` | Start or stop a package |
| GET | `/api/packages/{id}/console?lines=200` | Last console lines |
| GET | `/api/models/types` | Model types and counts |
| GET | `/api/models?type=Lora&search=` | List models |
| GET | `/api/models/preview?path=` | Model preview image |
| DELETE | `/api/models?path=` | Delete a model and its sidecar files |
| POST | `/api/models/refresh` | Re-index models |
| POST | `/api/models/download/civitai` | `{ modelId, versionId?, subFolder? }` |
| GET | `/api/downloads` | Download progress |
| GET | `/api/gallery?offset=&limit=&kind=image\|video` | List generated media |
| GET / DELETE | `/api/gallery/file?path=` | Get or delete a file |
| GET | `/api/comfy/status` | Whether ComfyUI is reachable |
| GET / POST | `/api/inference`, `/api/inference/tabs` | Stability Matrix Inference tabs (state, progress, outputs), add a tab |
| GET | `/api/inference/models` | Models, LoRA (with trigger words), BBox/SAM, samplers, size presets |
| PUT | `/api/inference/tabs/{i}/state` | Edit a tab with SM's own saved-state JSON |
| POST | `/api/inference/tabs/{i}/model`, `/generate`, `/cancel`, `/load-image` | Pick a model, run, stop, reuse an image's settings |
| GET / POST | `/api/inference/tabs/{i}/stacks`, `/stacks/add`, `/stacks/remove` | Module stacks (Steps, Addons, Styles, LoRA): list, add, remove |
| * | `/comfy/*` | Proxy to the ComfyUI API (`/prompt`, `/ws`, `/view`, `/object_info`…) |

## Development

```bash
cd StabilityMatrix.Mobile
npm install
npm run dev      # dev server on :5173, enter the PC address + token on the login screen
npm run build    # rebuilds the embedded app
```

## Roadmap

- Video workflows (WAN, AnimateDiff…) with dedicated forms
- Import the workflows from Stability Matrix's Inference projects
- Push notification when a generation finishes
- Native wrapper (Capacitor) for the stores
