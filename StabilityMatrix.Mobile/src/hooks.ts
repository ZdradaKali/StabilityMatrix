import { useEffect } from 'react'

/** Calls fn now and every `ms` while the component is mounted and the page is visible. */
export function usePoll(fn: () => Promise<void> | void, ms: number) {
  useEffect(() => {
    let stopped = false
    let timer: number | undefined
    const tick = async () => {
      if (stopped) return
      if (document.visibilityState === 'visible') await fn()
      if (!stopped) timer = window.setTimeout(tick, ms)
    }
    tick()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [fn, ms])
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} o`
  const units = ['Ko', 'Mo', 'Go', 'To']
  let i = -1
  do {
    n /= 1024
    i++
  } while (n >= 1024 && i < units.length - 1)
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`
}
