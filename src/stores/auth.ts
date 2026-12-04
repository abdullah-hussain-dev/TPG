import { create } from 'zustand'
import { api, type User } from '../lib/api.ts'

type AuthState =
  | { phase: 'loading' }
  | { phase: 'setup' } // fresh install, no accounts yet → onboarding
  | { phase: 'guest' } // accounts exist → login screen
  | { phase: 'authed'; user: User }

type AuthStore = AuthState & {
  bootstrap: () => Promise<void>
  login: (email: string, password: string) => Promise<void>
  register: (input: { name: string; email: string; password: string; institution?: string }) => Promise<void>
  logout: () => Promise<void>
}

export const useAuth = create<AuthStore>()((set) => ({
  phase: 'loading',

  async bootstrap() {
    try {
      const me = await api.get<{ user: User }>('/auth/me')
      set({ phase: 'authed', user: me.user })
      return
    } catch {
      // not signed in — fall through
    }
    try {
      const boot = await api.get<{ needsSetup: boolean }>('/auth/bootstrap')
      set(boot.needsSetup ? { phase: 'setup' } : { phase: 'guest' })
    } catch {
      set({ phase: 'guest' }) // server unreachable; login screen surfaces the error
    }
  },

  async login(email, password) {
    const res = await api.post<{ user: User }>('/auth/login', { email, password })
    set({ phase: 'authed', user: res.user })
  },

  async register(input) {
    const res = await api.post<{ user: User }>('/auth/register', input)
    set({ phase: 'authed', user: res.user })
  },

  async logout() {
    try {
      await api.post('/auth/logout', {})
    } finally {
      set({ phase: 'guest' })
    }
  },
}))
