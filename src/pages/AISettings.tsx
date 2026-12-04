import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Sparkles, KeyRound, ShieldCheck, Cpu, Globe, CheckCircle2, XCircle,
  RefreshCw, PlugZap, Unplug, ExternalLink, Info,
} from 'lucide-react'
import { api, type AIConfigInfo, type AIProviderPreset } from '../lib/api.ts'
import { PageHeader } from '../components/layout/AppShell.tsx'
import { Badge, Button, ErrorText, Field, GlassPanel, Input, Spinner } from '../components/ui.tsx'

interface TestResult {
  ok: boolean
  providerId?: string
  model?: string
  latencyMs?: number
  reply?: string
  error?: string
}

export function AISettings() {
  const [providers, setProviders] = useState<AIProviderPreset[] | null>(null)
  const [config, setConfig] = useState<AIConfigInfo | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [modelId, setModelId] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [models, setModels] = useState<string[] | null>(null)
  const [loadingModels, setLoadingModels] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const selected = useMemo(
    () => providers?.find((p) => p.id === selectedId) ?? null,
    [providers, selectedId],
  )

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([
        api.get<{ providers: AIProviderPreset[] }>('/ai/providers'),
        api.get<{ config: AIConfigInfo }>('/ai/config'),
      ])
      setProviders(p.providers)
      setConfig(c.config)
      const initial = c.config.providerId ?? p.providers[0]?.id ?? null
      setSelectedId((prev) => prev ?? initial)
      if (initial) {
        const preset = p.providers.find((x) => x.id === initial)
        setModelId((prev) =>
          prev || (c.config.providerId === initial && c.config.modelId ? c.config.modelId : preset?.defaultModel ?? ''),
        )
        setBaseUrl((prev) =>
          prev || (c.config.providerId === initial && c.config.baseUrl ? c.config.baseUrl : preset?.baseUrl ?? ''),
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load AI settings')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  function chooseProvider(id: string) {
    const preset = providers?.find((p) => p.id === id) ?? null
    setSelectedId(id)
    setApiKey('')
    setModels(null)
    setTestResult(null)
    setError(null)
    setNotice(null)
    setModelId(
      config?.providerId === id && config.modelId ? config.modelId : preset?.defaultModel ?? '',
    )
    setBaseUrl(
      config?.providerId === id && config.baseUrl ? config.baseUrl : preset?.baseUrl ?? '',
    )
  }

  async function fetchModels() {
    if (!selectedId) return
    setLoadingModels(true)
    setError(null)
    try {
      const res = await api.get<{ models: string[] }>(`/ai/models?providerId=${encodeURIComponent(selectedId)}`)
      setModels(res.models)
      if (res.models.length > 0 && !res.models.includes(modelId)) {
        // Keep the user's model if it looks custom; otherwise suggest the first.
        if (!modelId) setModelId(res.models[0])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fetch models')
    } finally {
      setLoadingModels(false)
    }
  }

  async function save() {
    if (!selected) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const body: Record<string, unknown> = { providerId: selected.id, modelId: modelId.trim() || selected.defaultModel }
      if (selected.local && baseUrl.trim()) body.baseUrl = baseUrl.trim()
      if (selected.keyRequired && apiKey.trim()) body.apiKey = apiKey.trim()
      const res = await api.put<{ config: AIConfigInfo }>('/ai/config', body)
      setConfig(res.config)
      setApiKey('')
      setNotice(`${selected.name} saved and set as the active provider.`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  async function testConnection() {
    setTesting(true)
    setError(null)
    setTestResult(null)
    try {
      const res = await api.post<TestResult>('/ai/test', {})
      setTestResult(res)
    } catch (err) {
      setTestResult({ ok: false, error: err instanceof Error ? err.message : 'Test failed' })
    } finally {
      setTesting(false)
    }
  }

  async function disconnect() {
    if (!window.confirm('Deactivate the current AI provider? Stored keys are kept until removed.')) return
    const res = await api.del<{ config: AIConfigInfo }>('/ai/config')
    setConfig(res.config)
    setNotice('AI provider deactivated. Question generation will use rule-based mode.')
  }

  async function removeKey(id: string) {
    if (!window.confirm('Delete the stored API key for this provider?')) return
    await api.del(`/ai/key/${id}`)
    await load()
    setNotice('Stored API key removed.')
  }

  const activeProvider = providers?.find((p) => p.id === config?.providerId) ?? null

  return (
    <>
      <PageHeader
        title="AI Settings"
        subtitle="Optional AI assistance — TPG works fully without it"
      />

      {/* Active status */}
      <GlassPanel className="mb-6 flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <div className={`grid size-10 place-items-center rounded-xl ${config?.configured ? 'bg-[--color-success]/10 text-[--color-success]' : 'bg-[--color-warning]/10 text-[--color-warning]'}`}>
            <Sparkles size={18} />
          </div>
          <div>
            <p className="text-sm font-semibold">
              {config?.configured && activeProvider
                ? `${activeProvider.name} · ${config.modelId}`
                : 'No AI provider configured'}
            </p>
            <p className="text-xs text-[--color-text-dim]">
              {config?.configured
                ? config.hasKey
                  ? `API key: ${config.keySource === 'env' ? `environment variable (${config.envVarName})` : 'stored encrypted on this machine'}`
                  : activeProvider?.keyRequired
                    ? 'No API key set — add one below'
                    : 'Local provider — no key required'
                : 'Rule-based generation is available now; configure a provider for AI-authored questions.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {config?.configured && (
            <>
              <Button variant="outline" onClick={() => void testConnection()} loading={testing}>
                <PlugZap size={15} /> Test connection
              </Button>
              <Button variant="ghost" onClick={() => void disconnect()}>
                <Unplug size={15} /> Deactivate
              </Button>
            </>
          )}
        </div>
      </GlassPanel>

      {testResult && (
        <div className={`mb-6 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${
          testResult.ok
            ? 'border-[--color-success]/25 bg-[--color-success]/10 text-[--color-success]'
            : 'border-[--color-danger]/25 bg-[--color-danger]/10 text-[--color-danger]'
        }`}>
          {testResult.ok ? <CheckCircle2 size={18} className="mt-0.5 shrink-0" /> : <XCircle size={18} className="mt-0.5 shrink-0" />}
          <div>
            {testResult.ok ? (
              <>
                <p className="font-semibold">Connection successful — {testResult.latencyMs} ms</p>
                <p className="mt-0.5 text-xs opacity-80">Model {testResult.model} replied: “{testResult.reply?.trim()}”</p>
              </>
            ) : (
              <p className="font-semibold">{testResult.error}</p>
            )}
          </div>
        </div>
      )}

      <ErrorText>{error}</ErrorText>
      {notice && <p className="mb-4 rounded-lg border border-[--color-success]/25 bg-[--color-success]/10 px-3 py-2 text-sm text-[--color-success]">{notice}</p>}

      <div className="grid gap-6 lg:grid-cols-5">
        {/* Provider list */}
        <div className="lg:col-span-2">
          <h2 className="mb-3 font-display text-sm font-semibold uppercase tracking-wider text-[--color-text-faint]">Providers</h2>
          <div className="flex flex-col gap-2">
            {providers?.map((p) => {
              const active = config?.providerId === p.id
              return (
                <button
                  key={p.id}
                  onClick={() => chooseProvider(p.id)}
                  className={`rounded-xl border p-3.5 text-left transition ${
                    selectedId === p.id
                      ? 'border-[--color-accent]/50 bg-[--color-accent]/10'
                      : 'border-[--color-border] hover:border-[--color-border-bright] hover:bg-white/[0.03]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-sm font-semibold">
                      {p.local ? <Cpu size={14} className="text-[--color-accent-3]" /> : <Globe size={14} className="text-[--color-accent]" />}
                      {p.name}
                    </span>
                    <span className="flex items-center gap-1.5">
                      {active && <Badge tone="success">active</Badge>}
                      {p.freeTier && <Badge tone="accent">free</Badge>}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-xs text-[--color-text-faint]">{p.defaultModel}</p>
                </button>
              )
            })}
            {!providers && <Spinner />}
          </div>
        </div>

        {/* Config panel */}
        <div className="lg:col-span-3">
          <h2 className="mb-3 font-display text-sm font-semibold uppercase tracking-wider text-[--color-text-faint]">Configuration</h2>
          {selected ? (
            <GlassPanel className="p-6">
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <h3 className="font-display text-lg font-semibold">{selected.name}</h3>
                {selected.local && <Badge>runs on this machine</Badge>}
                {selected.freeTier && !selected.local && <Badge tone="accent">free tier available</Badge>}
                <a
                  href={selected.docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-auto inline-flex items-center gap-1 text-xs text-[--color-text-dim] hover:text-[--color-accent]"
                >
                  Get a key <ExternalLink size={11} />
                </a>
              </div>

              <div className="flex flex-col gap-4">
                {selected.keyRequired && (
                  <Field
                    label="API key"
                    hint={
                      selected.hasKey
                        ? 'A key is already stored. Leave blank to keep it.'
                        : `Stored encrypted on this machine. You can also set ${selected.envVarName}.`
                    }
                  >
                    <Input
                      type="password"
                      autoComplete="off"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={selected.hasKey ? '•••••••• (unchanged)' : 'Paste API key…'}
                    />
                  </Field>
                )}
                {selected.local && (
                  <>
                    <Field label="Server URL" hint="OpenAI-compatible endpoint, including /v1.">
                      <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={selected.baseUrl} />
                    </Field>
                    <p className="rounded-lg border border-[--color-border] bg-white/[0.02] px-3 py-2 text-xs text-[--color-text-dim]">
                      Make sure the local server is running at{' '}
                      <code className="text-[--color-accent-3]">{baseUrl.replace(/\/v1$/, '') || selected.baseUrl}</code>.
                      TPG talks to it through the OpenAI-compatible API. No key needed.
                    </p>
                  </>
                )}

                <Field label="Model">
                  <div className="flex gap-2">
                    <Input value={modelId} onChange={(e) => setModelId(e.target.value)} placeholder={selected.defaultModel} />
                    <Button variant="outline" onClick={() => void fetchModels()} loading={loadingModels} type="button">
                      <RefreshCw size={14} /> Fetch
                    </Button>
                  </div>
                </Field>
                {models && models.length > 0 && (
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-[--color-border]">
                    {models.map((m) => (
                      <button
                        key={m}
                        onClick={() => setModelId(m)}
                        className={`block w-full truncate px-3 py-1.5 text-left text-xs transition hover:bg-white/5 ${m === modelId ? 'text-[--color-accent]' : 'text-[--color-text-dim]'}`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
                {selected.hasKey && (
                  <button onClick={() => void removeKey(selected.id)} className="self-start text-xs text-[--color-danger]/80 hover:text-[--color-danger]">
                    Remove stored key
                  </button>
                )}

                <div className="mt-1 flex gap-2">
                  <Button onClick={() => void save()} loading={saving}>
                    <KeyRound size={15} /> Save configuration
                  </Button>
                </div>

                <div className="mt-2 flex items-start gap-2 rounded-lg border border-[--color-border] bg-white/[0.02] p-3 text-xs text-[--color-text-dim]">
                  <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[--color-success]" />
                  <span>
                    Keys are write-only: this page never receives them back. They are encrypted with
                    AES-256-GCM using a key file stored locally (<code>data/ai-key.bin</code>), or read
                    from <code>{selected.envVarName}</code> on the server.
                  </span>
                </div>
              </div>
            </GlassPanel>
          ) : (
            <GlassPanel className="p-8 text-center text-sm text-[--color-text-dim]">Choose a provider to configure it.</GlassPanel>
          )}

          <div className="mt-3 flex items-start gap-2 px-1 text-xs text-[--color-text-faint]">
            <Info size={13} className="mt-0.5 shrink-0" />
            Generated questions are always saved as drafts and clearly labeled “AI” or “rule-based”. They are never marked verified until you approve them and a source reference is present.
          </div>
        </div>
      </div>
    </>
  )
}
