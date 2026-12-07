import { useState } from 'react'
import type { SmApi } from '../api'
import Inference from './Inference'
import SmInference from './SmInference'

type Mode = 'sm' | 'simple'
const MODE_KEY = 'sm-mobile-inference-mode'

/** Inference tab: Stability Matrix's own Inference (default) or the standalone ComfyUI form. */
export default function InferenceRoot({ api, active }: { api: SmApi; active: boolean }) {
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) as Mode) ?? 'sm')
  const pick = (m: Mode) => {
    localStorage.setItem(MODE_KEY, m)
    setMode(m)
  }
  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Inference</h2>
        <div className="chips">
          <button className={`chip ${mode === 'sm' ? 'active' : ''}`} onClick={() => pick('sm')}>
            Stability Matrix
          </button>
          <button className={`chip ${mode === 'simple' ? 'active' : ''}`} onClick={() => pick('simple')}>
            ComfyUI direct
          </button>
        </div>
      </div>
      {mode === 'sm' ? <SmInference api={api} active={active} /> : <Inference api={api} active={active} />}
    </div>
  )
}
