import { useEffect, useState } from 'react'
import { ApiError, apiSend } from '../../lib/api'
import { formatTime } from '../../lib/format'
import { useApi } from '../../lib/useApi'
import { Link } from '../../lib/router'
import { ErrorState } from '../../components/States'

export interface RunGraph {
  runId: string
  workingDir: string | null
  installed: boolean
  setup: string
  graph: {
    exists: boolean
    builtAt?: string | null
    nodes?: number | null
    edges?: number | null
    communities?: number | null
  }
  build: {
    state: 'idle' | 'running' | 'succeeded' | 'failed'
    startedAt?: string | null
    finishedAt?: string | null
    error?: string | null
    logTail?: string | null
  }
  connector: {
    state: string
    reason: string | null
    /** Where the refusal is fixed. Absent from older controllers: treat as 'mcp'. */
    fix?: 'roles' | 'plan' | 'profile' | 'mcp' | null
    eligibleRoles?: string[]
    eligibleStages?: string[]
    eligibleProfiles?: string[]
  }
}

/** The one next step for a connector that does not reach this run. */
function ConnectorFix({ runId, connector }: { runId: string; connector: RunGraph['connector'] }): JSX.Element | null {
  if (connector.state === 'available') return null
  const list = (items?: string[]): string => (items ?? []).join(', ')
  switch (connector.fix) {
    case 'roles':
      return <p className="muted">
        Assign one of these roles in the orchestrator conversation below, or with{' '}
        <code>fde roles {runId}</code>: {list(connector.eligibleRoles)}.
      </p>
    case 'plan':
      return <p className="muted">
        Add one of these stages to the plan in the orchestrator conversation below, or with{' '}
        <code>fde plan {runId} --add &lt;stage&gt;</code>: {list(connector.eligibleStages)}.
      </p>
    case 'profile':
      return <p className="muted">Use a profile that includes graphify: {list(connector.eligibleProfiles)}.</p>
    default:
      return <p><Link to="/configuration?tab=mcp">Enable and verify it under MCP servers</Link></p>
  }
}

/**
 * The Graphify code graph of this run's working folder. The governed graphify
 * connector only reads graphify-out/graph.json; building it is an operator
 * decision, so the button lives here and never inside an agent session.
 */
export function CodeGraphPanel({ runId }: { runId: string }): JSX.Element {
  const [polling, setPolling] = useState(false)
  const status = useApi<RunGraph>(`/api/runs/${encodeURIComponent(runId)}/graph`, polling ? 2000 : 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const data = status.data
  const running = data?.build.state === 'running'
  // Poll only while a build runs; the controller returns before it finishes.
  useEffect(() => { if (data !== null) setPolling(running) }, [data, running])

  const build = async (): Promise<void> => {
    setBusy(true); setError(null)
    try {
      await apiSend(`/api/runs/${encodeURIComponent(runId)}/graph/build`, 'POST', {})
      setPolling(true)
      status.reload()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause : new ApiError(0, 'network', 'The graph build could not be started.'))
    } finally { setBusy(false) }
  }

  return <section aria-labelledby="code-graph-heading">
    <h2 id="code-graph-heading">Code graph (Graphify)</h2>
    <div className="card">
      {status.error ? <ErrorState error={status.error} onRetry={status.reload} /> : null}
      {data === null ? (status.error ? null : <p className="muted">Reading the code graph…</p>) : <>
        <p className="muted" style={{ marginTop: 0 }}>
          {data.connector.state === 'available'
            ? "Agents in this run can query a graph of the working folder's code through the read-only graphify connector."
            : "Once the read-only graphify connector reaches this run, its agents can query a graph of the working folder's code."}
          {' '}Building is code-only: no LLM is called and nothing leaves this machine.
        </p>
        <dl className="kv graph-kv">
          <dt>Working folder</dt><dd className="mono">{data.workingDir ?? 'not set — choose one on the Session tab'}</dd>
          <dt>Graph</dt><dd>{data.graph.exists
            ? `${data.graph.nodes ?? '?'} nodes · ${data.graph.edges ?? '?'} edges · ${data.graph.communities ?? '?'} communities · built ${formatTime(data.graph.builtAt ?? null)}`
            : 'not built yet'}</dd>
          <dt>Connector</dt><dd>
            <span className={`badge ${data.connector.state === 'available' ? 'ok' : 'warn'}`}>{data.connector.state}</span>
            {data.connector.reason ? <span className="muted"> {data.connector.reason}</span> : null}
            <ConnectorFix runId={runId} connector={data.connector} />
          </dd>
        </dl>
        {!data.installed ? <div className="banner warn"><strong>Graphify is not installed.</strong>{' '}
          Run <code>{data.setup}</code> in a terminal, then refresh.</div> : null}
        {data.build.state === 'failed' ? <div className="banner warn"><strong>The last build failed.</strong>{' '}
          {data.build.error ?? ''}</div> : null}
        <div className="stack">
          <button type="button" className="action primary"
            disabled={busy || running || !data.installed || data.workingDir === null}
            onClick={() => void build()}>
            {running ? 'Building…' : busy ? 'Starting…' : data.graph.exists ? 'Rebuild graph' : 'Build graph'}
          </button>
          {data.graph.exists ? <span className="muted">Writes <code>graphify-out/</code> in the working folder. Add it to the repository's <code>.gitignore</code> unless the client wants it committed.</span> : null}
        </div>
        {error ? <ErrorState error={error} /> : null}
        {data.build.logTail && data.build.state !== 'idle' ? <details>
          <summary>Build log ({data.build.state})</summary>
          <pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>{data.build.logTail}</pre>
        </details> : null}
      </>}
    </div>
  </section>
}
