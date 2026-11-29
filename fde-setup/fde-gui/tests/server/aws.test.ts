import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { authed, makeHarness, type Harness } from './harness'

/**
 * Named AWS accounts. The console only asks `fde aws …`; what these prove is
 * that it asks the right question, never forwards anything that looks like a
 * credential, and keeps project and run selection apart.
 */
const headers = (token: string) => ({
  ...authed(token), origin: 'http://127.0.0.1:7317', 'content-type': 'application/json',
})

const account = {
  name: 'acme-prod', label: 'ACME prod', authType: 'sso', awsProfile: 'acme-prod-ro',
  operationRegion: 'eu-west-1', endpointRegion: 'us-east-1', expectedAccountId: '111122223333',
  expectedRoleName: 'ReadOnly', profileProblem: null,
}

describe('AWS accounts', () => {
  let h: Harness
  beforeEach(async () => {
    h = await makeHarness()
    h.fixture('aws-accounts', { schemaVersion: 1, accounts: [account], authTypes: ['sso', 'iam-user'] })
    h.fixture('aws-profiles', { schemaVersion: 1, profiles: [{ name: 'acme-prod-ro', kind: 'sso' }] })
    h.fixture('aws-account-add-acme-dev', { schemaVersion: 1, account: { ...account, name: 'acme-dev' } })
    h.fixture('aws-account-update-acme-prod', { schemaVersion: 1, account })
    h.fixture('aws-verify-acme-prod', { schemaVersion: 1, name: 'acme-prod', ok: false, account: null,
      arn: null, role: null, problems: ['the SSO session has expired or was never started'],
      hint: 'aws sso login --profile acme-prod-ro', checkedAt: '2026-11-29T00:00:00Z' })
    h.fixture('aws-show', { schemaVersion: 1, run: 'run-1', effective: { account: 'acme-prod', source: 'project' } })
    h.fixture('aws-use-acme-prod', { schemaVersion: 1, run: 'run-1', selected: 'acme-prod',
      effective: { account: 'acme-prod', source: 'run' } })
    h.fixture('aws-use-none', { schemaVersion: 1, project: 'acme-1a2b', selected: null,
      effective: { account: null, source: 'global' } })
  })
  afterEach(async () => h.destroy())

  it('lists accounts and local profile names through the controller', async () => {
    const list = await h.app.inject({ method: 'GET', url: '/api/aws/accounts', headers: authed(h.token) })
    expect(list.statusCode).toBe(200)
    expect(list.json().accounts[0].name).toBe('acme-prod')
    const profiles = await h.app.inject({ method: 'GET', url: '/api/aws/profiles', headers: authed(h.token) })
    expect(profiles.json().profiles[0]).toEqual({ name: 'acme-prod-ro', kind: 'sso' })
    expect(h.calls()).toContainEqual(['aws', 'profiles', '--json'])
  })

  it('adds a new account and updates an existing one', async () => {
    const added = await h.app.inject({ method: 'POST', url: '/api/aws/accounts', headers: headers(h.token),
      payload: { name: 'acme-dev', authType: 'iam-user', awsProfile: 'acme-dev-keys', operationRegion: 'eu-west-1' } })
    expect(added.statusCode).toBe(201)
    expect(h.calls()).toContainEqual(['aws', 'account', 'add', 'acme-dev', '--type', 'iam-user',
      '--profile', 'acme-dev-keys', '--region', 'eu-west-1', '--json'])
    const updated = await h.app.inject({ method: 'POST', url: '/api/aws/accounts', headers: headers(h.token),
      payload: { ...account } })
    expect(updated.statusCode).toBe(200)
    expect(h.calls().some((c) => c.slice(0, 4).join(' ') === 'aws account update acme-prod')).toBe(true)
  })

  it('refuses a body that is not a profile reference', async () => {
    for (const payload of [
      { name: 'Bad Name', authType: 'sso', awsProfile: 'p', operationRegion: 'eu-west-1' },
      { name: 'ok', authType: 'keys', awsProfile: 'p', operationRegion: 'eu-west-1' },
      { name: 'ok', authType: 'sso', awsProfile: 'p', operationRegion: 'europe' },
      { name: 'ok', authType: 'sso', awsProfile: 'p', operationRegion: 'eu-west-1', expectedAccountId: '123' },
    ]) {
      const response = await h.app.inject({ method: 'POST', url: '/api/aws/accounts', headers: headers(h.token), payload })
      expect(response.statusCode).toBe(400)
    }
    expect(JSON.stringify(h.calls())).not.toContain('account add')
  })

  it('reports a failed verification as an answer with its hint', async () => {
    const response = await h.app.inject({ method: 'POST', url: '/api/aws/accounts/acme-prod/verify',
      headers: headers(h.token), payload: {} })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ ok: false, hint: 'aws sso login --profile acme-prod-ro' })
  })

  it('reads and sets the selection for exactly one project or run', async () => {
    const shown = await h.app.inject({ method: 'GET', url: '/api/aws/selection?run=run-1', headers: authed(h.token) })
    expect(shown.json().effective).toEqual({ account: 'acme-prod', source: 'project' })
    expect(h.calls()).toContainEqual(['aws', 'show', '--run', 'run-1', '--json'])
    const set = await h.app.inject({ method: 'PUT', url: '/api/aws/selection', headers: headers(h.token),
      payload: { run: 'run-1', account: 'acme-prod' } })
    expect(set.statusCode).toBe(200)
    expect(h.calls()).toContainEqual(['aws', 'use', 'acme-prod', '--run', 'run-1', '--json'])
    const cleared = await h.app.inject({ method: 'PUT', url: '/api/aws/selection', headers: headers(h.token),
      payload: { project: 'acme-1a2b', account: null } })
    expect(cleared.statusCode).toBe(200)
    expect(h.calls()).toContainEqual(['aws', 'use', 'none', '--project', 'acme-1a2b', '--json'])
    const both = await h.app.inject({ method: 'PUT', url: '/api/aws/selection', headers: headers(h.token),
      payload: { run: 'run-1', project: 'acme-1a2b', account: null } })
    expect(both.statusCode).toBe(400)
  })
})
