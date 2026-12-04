import { useSyncExternalStore } from 'react'

/**
 * Tiny hash-based router. Hash routing means zero server config for deep
 * links and no extra dependency.
 */

function currentPath(): string {
  const h = window.location.hash
  return h.startsWith('#/') ? h.slice(1) : '/'
}

const listeners = new Set<() => void>()

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  window.addEventListener('hashchange', cb)
  return () => {
    listeners.delete(cb)
    window.removeEventListener('hashchange', cb)
  }
}

export function navigate(path: string): void {
  window.location.hash = `#${path}`
}

export function useRoute(): string {
  return useSyncExternalStore(subscribe, currentPath, () => '/')
}
