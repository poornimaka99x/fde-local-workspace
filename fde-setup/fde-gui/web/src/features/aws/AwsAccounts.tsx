import { useState, type FormEvent } from 'react'
import { ApiError, apiSend } from '../../lib/api'
import { useApi } from '../../lib/useApi'
import { ErrorState, Loading } from '../../components/States'

/**
 * Named AWS accounts for the `aws` MCP server, and the picker a project or run
 * uses to choose one. An account is an AWS CLI profile name plus what to
 * expect behind it; keys and SSO tokens never pass through the console.
 */

export type AwsAuthType = 'sso' | 'iam-user'

export interface AwsVerification {
  ok: boolean
  account: string | null
  role: string | null
  problems: string[]
  hint: string | null
  checkedAt: string
}

export interface AwsAccount {
  name: string
  label: string
  authType: AwsAuthType
  awsProfile: string
  operationRegion: string
  endpointRegion: string
  expectedAccountId: string
  expectedRoleName: string
  profileProblem: string | null
  lastVerification?: AwsVerification
}

interface AccountsResponse { accounts: AwsAccount[] }
interface ProfilesResponse { profiles: Array<{ name: string; kind: string }> }
interface SelectionResponse { effective: { account: string | null; source: 'run' | 'project' | 'global' } }

const AUTH_LABEL: Record<AwsAuthType, string> = { sso: 'SSO', 'iam-user': 'IAM user (access keys)' }

function asError(cause: unknown, fallback: string): ApiError {
  return cause instanceof ApiError ? cause : new ApiError(0, 'network', fallback)
}

export function awsStatus(account: AwsAccount): { label: string; tone: string } {
  if (account.profileProblem) return { label: 'profile missing', tone: 'danger' }
  if (!account.lastVerification) return { label: 'not verified', tone: 'warn' }
  return account.lastVerification.ok
    ? { label: 'verified', tone: 'ok' }
    : { label: 'check failed', tone: 'danger' }
}

const EMPTY = {
  name: '', label: '', authType: 'sso' as AwsAuthType, awsProfile: '',
  operationRegion: '', expectedAccountId: '', expectedRoleName: '',
}

function AccountForm({ initial, onSaved, onCancel }: {
  initial?: AwsAccount, onSaved: () => void, onCancel: () => void
}): JSX.Element {
  const profiles = useApi<ProfilesResponse>('/api/aws/profiles')
  const [form, setForm] = useState(initial
    ? { name: initial.name, label: initial.label, authType: initial.authType,
        awsProfile: initial.awsProfile, operationRegion: initial.operationRegion,
        expectedAccountId: initial.expectedAccountId, expectedRoleName: initial.expectedRoleName }
    : EMPTY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const set = (key: keyof typeof EMPTY) => (value: string): void =>
    setForm((current) => ({ ...current, [key]: value }))
  const matching = (profiles.data?.profiles ?? []).filter((p) =>
    form.authType === 'sso' ? p.kind === 'sso' : p.kind === 'iam-user' || p.kind === 'process')

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true); setError(null)
    try {
      await apiSend('/api/aws/accounts', 'POST', form)
      onSaved()
    } catch (cause) {
      setError(asError(cause, 'The account could not be saved.'))
    } finally { setBusy(false) }
  }

  return <form className="connection-add aws-account-form" onSubmit={(event) => void save(event)}>
    <label><span>Name</span>
      <input value={form.name} disabled={initial !== undefined} placeholder="acme-prod-readonly"
        onChange={(event) => set('name')(event.target.value.toLowerCase())} /></label>
    <label><span>Label (optional)</span>
      <input value={form.label} placeholder="ACME production, read-only"
        onChange={(event) => set('label')(event.target.value)} /></label>
    <label><span>Sign-in type</span>
      <select value={form.authType} onChange={(event) => set('authType')(event.target.value)}>
        <option value="sso">{AUTH_LABEL.sso}</option>
        <option value="iam-user">{AUTH_LABEL['iam-user']}</option>
      </select></label>
    <label><span>AWS CLI profile</span>
      <input list="aws-profile-options" value={form.awsProfile} placeholder="the name in ~/.aws/config"
        onChange={(event) => set('awsProfile')(event.target.value)} />
      <datalist id="aws-profile-options">
        {matching.map((p) => <option key={p.name} value={p.name}>{p.kind}</option>)}
      </datalist>
      <small className="muted">
        {form.authType === 'sso'
          ? <>Create it with <code>aws configure sso --profile &lt;name&gt;</code>; sign in with <code>aws sso login --profile &lt;name&gt;</code>.</>
          : <>Create it with <code>aws configure --profile &lt;name&gt;</code>. The keys stay in <code>~/.aws/credentials</code>; FLOW never stores them.</>}
      </small></label>
    <label><span>Default region</span>
      <input value={form.operationRegion} placeholder="eu-west-1"
        onChange={(event) => set('operationRegion')(event.target.value.trim())} /></label>
    <label><span>Expected account id (recommended)</span>
      <input value={form.expectedAccountId} inputMode="numeric" placeholder="123456789012"
        onChange={(event) => set('expectedAccountId')(event.target.value.trim())} />
      <small className="muted">Verification fails if the profile signs in anywhere else.</small></label>
    <label><span>Expected role, permission set or IAM user (optional)</span>
      <input value={form.expectedRoleName} placeholder="ReadOnly"
        onChange={(event) => set('expectedRoleName')(event.target.value.trim())} /></label>
    {error ? <ErrorState error={error} /> : null}
    <div className="connection-actions">
      <button className="action primary" disabled={busy || !form.name || !form.awsProfile || !form.operationRegion}>
        {busy ? 'Saving…' : initial ? 'Save changes' : 'Add account'}
      </button>
      <button type="button" className="action" onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

function AccountRow({ account, reload }: { account: AwsAccount, reload: () => void }): JSX.Element {
  const [busy, setBusy] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const act = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(label); setError(null)
    try { await fn(); reload() } catch (cause) { setError(asError(cause, 'That did not work.')) }
    finally { setBusy(null) }
  }
  const status = awsStatus(account)
  const verification = account.lastVerification
  if (editing) {
    return <li className="aws-account">
      <AccountForm initial={account} onSaved={() => { setEditing(false); reload() }} onCancel={() => setEditing(false)} />
    </li>
  }
  return <li className="aws-account" data-account={account.name}>
    <div className="connection-card-head">
      <div>
        <strong>{account.label}</strong> <span className="muted mono">{account.name}</span>
        <p className="muted" style={{ margin: 0 }}>
          {AUTH_LABEL[account.authType]} · profile <code>{account.awsProfile}</code> · {account.operationRegion}
          {account.expectedAccountId ? <> · account {account.expectedAccountId}</> : null}
          {account.expectedRoleName ? <> · {account.expectedRoleName}</> : null}
        </p>
      </div>
      <span className={`badge ${status.tone}`}>{status.label}</span>
    </div>
    {account.profileProblem ? <p className="banner warn">{account.profileProblem}</p> : null}
    {verification && !verification.ok ? <div className="banner danger">
      {verification.problems.join('; ')}
      {verification.hint ? <> — run <code>{verification.hint}</code> on this Mac, then verify again.</> : null}
    </div> : null}
    {verification?.ok ? <p className="muted">Signed in to {verification.account} as {verification.role}.</p> : null}
    {error ? <ErrorState error={error} /> : null}
    <div className="connection-actions">
      <button className="action" disabled={busy !== null}
        onClick={() => void act('verify', async () => apiSend(`/api/aws/accounts/${encodeURIComponent(account.name)}/verify`, 'POST', {}))}>
        {busy === 'verify' ? 'Checking…' : 'Verify'}
      </button>
      <button className="action" disabled={busy !== null} onClick={() => setEditing(true)}>Edit</button>
      <button className="action danger" disabled={busy !== null}
        onClick={() => {
          if (!window.confirm(`Forget ${account.name}? The AWS CLI profile itself is not touched.`)) return
          void act('remove', async () => apiSend(`/api/aws/accounts/${encodeURIComponent(account.name)}`, 'DELETE'))
        }}>
        Remove
      </button>
    </div>
  </li>
}

export function AwsAccountsPanel(): JSX.Element {
  const accounts = useApi<AccountsResponse>('/api/aws/accounts', 30_000)
  const [adding, setAdding] = useState(false)
  return <section className="card aws-accounts">
    <div className="connection-card-head">
      <div>
        <p className="eyebrow">aws server</p>
        <h3 style={{ margin: 0 }}>AWS accounts</h3>
      </div>
      {!adding ? <button className="action primary" onClick={() => setAdding(true)}>Add account</button> : null}
    </div>
    <p className="muted">
      Register each account once, then choose one on a project (the default for its runs) or on a
      single run. The aws server stays read-only whichever account a run uses.
    </p>
    {adding ? <AccountForm onSaved={() => { setAdding(false); accounts.reload() }} onCancel={() => setAdding(false)} /> : null}
    {accounts.error ? <ErrorState error={accounts.error} onRetry={accounts.reload} /> : null}
    {!accounts.data && !accounts.error ? <Loading label="Reading AWS accounts…" /> : null}
    {accounts.data && accounts.data.accounts.length === 0 && !adding
      ? <p className="muted">No accounts yet. Without one, runs use the aws server's own settings below.</p>
      : null}
    {accounts.data ? <ul className="aws-account-list">
      {accounts.data.accounts.map((account) => <AccountRow key={account.name} account={account} reload={accounts.reload} />)}
    </ul> : null}
  </section>
}

const SOURCE_LABEL = { run: 'set on this run', project: "from the project", global: "aws server's own settings" }

export function AwsAccountPicker({ project, run }: { project?: string, run?: string }): JSX.Element | null {
  const target = run !== undefined ? { run } : { project }
  const query = run !== undefined ? `run=${encodeURIComponent(run)}` : `project=${encodeURIComponent(project ?? '')}`
  const accounts = useApi<AccountsResponse>('/api/aws/accounts')
  const selection = useApi<SelectionResponse>(`/api/aws/selection?${query}`)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  if (accounts.error) return <ErrorState error={accounts.error} />
  if (!accounts.data || !selection.data) return null
  if (accounts.data.accounts.length === 0) {
    return <p className="muted aws-picker">AWS account: none registered — add them under Settings → MCP servers.</p>
  }
  const effective = selection.data.effective
  const explicit = effective.source === (run !== undefined ? 'run' : 'project') ? effective.account ?? '' : ''
  const choose = async (value: string): Promise<void> => {
    setBusy(true); setError(null)
    try {
      await apiSend('/api/aws/selection', 'PUT', { ...target, account: value === '' ? null : value })
      selection.reload()
    } catch (cause) { setError(asError(cause, 'The account could not be selected.')) }
    finally { setBusy(false) }
  }
  const chosen = accounts.data.accounts.find((a) => a.name === effective.account)
  return <div className="aws-picker">
    <label><span>AWS account</span>
      <select value={explicit} disabled={busy} onChange={(event) => void choose(event.target.value)}>
        <option value="">{run !== undefined ? 'inherit from project' : "use the aws server's own settings"}</option>
        {accounts.data.accounts.map((a) => <option key={a.name} value={a.name}>
          {a.label} ({a.name}){awsStatus(a).tone === 'ok' ? '' : ` — ${awsStatus(a).label}`}
        </option>)}
      </select></label>
    <small className="muted">
      Effective: <strong>{effective.account ?? 'none'}</strong> — {SOURCE_LABEL[effective.source]}
      {chosen ? <> · profile <code>{chosen.awsProfile}</code>, {chosen.operationRegion}</> : null}
      {run !== undefined ? '. A change after approval regenerates this run’s connector config.' : '.'}
    </small>
    {error ? <ErrorState error={error} /> : null}
  </div>
}
