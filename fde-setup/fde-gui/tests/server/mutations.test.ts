import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { authed, makeHarness, type Harness } from './harness'
import { claudeSession, statusFixture } from './fixtures'
import { fakeSpawn } from './fake-terminal'

const RUN = '20260901-acme-1-aaaa'
const PROJECT = 'returns-modernisation-a1b2'

/** A same-origin change, as the console's own fetch would send it. */
function mutating(token: string): Record<string, string> {
  return {
    ...authed(token),
    origin: 'http://127.0.0.1:7317',
    'content-type': 'application/json',
  }
}

describe('safe mutations', () => {
  let harness: Harness

  beforeEach(async () => {
    harness = await makeHarness()
    harness.fixture('project-create', {
      schemaVersion: 1,
      project: {
        schemaVersion: 1,
        projectId: PROJECT,
        name: 'Returns modernisation',
        description: '',
        repoPaths: [],
        createdAt: '2026-09-03T10:00:00+00:00',
        updatedAt: '2026-09-03T10:00:00+00:00',
      },
    })
    harness.fixture(`project-update-${PROJECT}`, {
      schemaVersion: 1,
      project: {
        schemaVersion: 1,
        projectId: PROJECT,
        name: 'Returns',
        description: 'narrowed',
        repoPaths: [],
        createdAt: '2026-09-03T10:00:00+00:00',
        updatedAt: '2026-09-03T11:00:00+00:00',
      },
    })
    harness.fixture(`project-delete-${PROJECT}`, {
      schemaVersion: 1,
      deletedProject: {
        projectId: PROJECT,
        name: 'Returns modernisation',
        deletedAt: '2026-09-07T10:00:00+00:00',
        recoverable: true,
        runCount: 0,
        chatCount: 0,
      },
    })
    harness.fixture('start', {
      schemaVersion: 1,
      run: {
        runId: RUN,
        state: 'awaiting_plan',
        projectId: PROJECT,
        requirement: 'ACME-1 returns research',
        updatedAt: '2026-09-03T10:00:00+00:00',
        orchestrator: { agentId: 'claude_work', label: 'Claude: work', kind: 'claude' },
        session: claudeSession,
      },
      nextAction: 'fde plan … --stages <stages>',
    })
    harness.fixture(`delete-${RUN}`, {
      schemaVersion: 1,
      deletedRun: {
        runId: RUN,
        projectId: PROJECT,
        state: 'awaiting_plan',
        deletedAt: '2026-09-07T11:00:00+00:00',
        recoverable: true,
      },
    })
    harness.fixture(`status-${RUN}`, {
      ...statusFixture(RUN),
      projectId: PROJECT,
      project: { projectId: PROJECT, name: 'Returns modernisation', repoPaths: [] },
    })
    harness.fixture(`attach-${RUN}`, {
      schemaVersion: 1,
      attachment: {
        schemaVersion: 1,
        attachmentId: 'abc123',
        runId: RUN,
        originalName: 'requirements.pdf',
        storedName: 'requirements-ab12.pdf',
        relativePath: 'inputs/files/requirements-ab12.pdf',
        mediaType: 'application/pdf',
        size: 11,
        sha256: 'f'.repeat(64),
        attachedAt: '2026-09-03T10:00:00+00:00',
        source: 'stdin',
      },
    })
  })
  afterEach(async () => harness.destroy())

  const post = async (url: string, payload: unknown, headers?: Record<string, string>) =>
    harness.app.inject({
      method: 'POST',
      url,
      headers: headers ?? mutating(harness.token),
      payload: payload as object,
    })

  const upload = async (url: string, body: Buffer, headers?: Record<string, string>) =>
    harness.app.inject({
      method: 'POST',
      url,
      headers: headers ?? {
        ...authed(harness.token),
        origin: 'http://127.0.0.1:7317',
        'content-type': 'application/octet-stream',
      },
      payload: body,
    })

  // -- who may change anything ----------------------------------------------

  it('refuses a change with no token, and one from another origin', async () => {
    const noToken = await post('/api/projects', { name: 'X' }, { 'content-type': 'application/json' })
    expect(noToken.statusCode).toBe(401)

    const foreign = await post('/api/projects', { name: 'X' }, {
      ...authed(harness.token),
      origin: 'http://evil.example',
      'content-type': 'application/json',
    })
    expect(foreign.statusCode).toBe(403)
    expect(harness.calls()).toHaveLength(0)
  })

  it('refuses a change that states no origin at all', async () => {
    const response = await post('/api/projects', { name: 'X' }, {
      ...authed(harness.token),
      'content-type': 'application/json',
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ type: 'about:fde/forbidden-origin' })
    expect(harness.calls()).toHaveLength(0)
  })

  // -- projects --------------------------------------------------------------

  it('creates a project through the controller', async () => {
    const before = (await harness.app.inject({
      method: 'GET', url: '/api/state-version', headers: authed(harness.token),
    })).json().version

    const response = await post('/api/projects', {
      name: '  Returns modernisation  ',
      description: 'Store and web returns',
      repoPaths: ['/tmp'],
    })
    expect(response.statusCode).toBe(201)
    expect(response.json().project.projectId).toBe(PROJECT)
    expect(harness.calls()[0]).toEqual([
      'project', 'create',
      '--name', 'Returns modernisation',
      '--description', 'Store and web returns',
      '--repo', '/tmp',
      '--json',
    ])

    const after = (await harness.app.inject({
      method: 'GET', url: '/api/state-version', headers: authed(harness.token),
    })).json().version
    expect(after).toBeGreaterThan(before)
  })

  it('refuses a project the controller should never be asked to create', async () => {
    const cases: unknown[] = [
      { name: '   ' },
      { name: 'ok', description: 'a\u0000b' },
      { name: 'a\u001bmalicious' },
      { name: 'ok', repoPaths: Array.from({ length: 21 }, () => '/tmp') },
      { name: 'x'.repeat(201) },
      {},
    ]
    for (const payload of cases) {
      const response = await post('/api/projects', payload)
      expect(response.statusCode, JSON.stringify(payload)).toBe(400)
    }
    expect(harness.calls()).toHaveLength(0)
  })

  it('passes a controller refusal back in the controller\u2019s own words', async () => {
    harness.failure('project-create', 2, 'fde: repository path does not exist: /nope')
    const response = await post('/api/projects', { name: 'X', repoPaths: ['/nope'] })
    expect(response.statusCode).toBe(400)
    expect(response.json().detail).toContain('repository path does not exist')
  })

  it('updates a project, and refuses an update that changes nothing', async () => {
    const ok = await harness.app.inject({
      method: 'PATCH',
      url: `/api/projects/${PROJECT}`,
      headers: mutating(harness.token),
      payload: { name: 'Returns', description: 'narrowed' },
    })
    expect(ok.statusCode).toBe(200)
    expect(harness.calls()[0]).toEqual([
      'project', 'update', PROJECT, '--name', 'Returns', '--description', 'narrowed', '--json',
    ])

    const empty = await harness.app.inject({
      method: 'PATCH',
      url: `/api/projects/${PROJECT}`,
      headers: mutating(harness.token),
      payload: {},
    })
    expect(empty.statusCode).toBe(400)

    const bad = await harness.app.inject({
      method: 'PATCH',
      url: '/api/projects/..%2Fsecrets',
      headers: mutating(harness.token),
      payload: { name: 'x' },
    })
    expect(bad.statusCode).toBeGreaterThanOrEqual(400)
    expect(harness.calls()).toHaveLength(1)
  })

  it('deletes a project through the controller with exact confirmation', async () => {
    const response = await harness.app.inject({
      method: 'DELETE',
      url: `/api/projects/${PROJECT}`,
      headers: mutating(harness.token),
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().deletedProject).toMatchObject({ projectId: PROJECT, recoverable: true })
    expect(harness.calls()[0]).toEqual([
      'project', 'delete', PROJECT, '--confirm', PROJECT, '--json',
    ])
  })

  // -- runs ------------------------------------------------------------------

  it('creates a run with only what the new-run flow may collect', async () => {
    const response = await post('/api/runs', {
      projectId: PROJECT,
      requirement: 'ACME-1 returns research',
      orchestrator: 'work',
      shape: 'research',
    })
    expect(response.statusCode).toBe(201)
    expect(response.json().run.runId).toBe(RUN)
    expect(harness.calls()[0]).toEqual([
      // The registry key, not this console's own handle for the profile: with
      // several accounts registered a bare profile name can name two
      // identities, and the controller refuses an ambiguous one.
      'start', '--json', '--orchestrator', 'claude_work',
      '--model', 'default', '--effort', 'auto',
      '--project', PROJECT, '--shape', 'research',
      '--', 'ACME-1 returns research',
    ])
  })

  it('passes the chosen working folder to the controller, and refuses a relative one', async () => {
    const response = await post('/api/runs', {
      requirement: 'tidy the assignment',
      orchestrator: 'work',
      workingDir: '/Users/me/Documents/Personal/Assignments/diy',
    })
    expect(response.statusCode).toBe(201)
    const call = harness.calls()[0] ?? []
    const at = call.indexOf('--workdir')
    expect(call[at + 1]).toBe('/Users/me/Documents/Personal/Assignments/diy')
    expect(at).toBeLessThan(call.indexOf('--'))

    const relative = await post('/api/runs', {
      requirement: 'x', orchestrator: 'work', workingDir: 'Documents/Personal',
    })
    expect(relative.statusCode).toBe(400)
    expect(harness.calls()).toHaveLength(1)
  })

  it('sorts picked attachments into copied files and granted folders', async () => {
    const home = path.join(harness.root, 'home')
    mkdirSync(path.join(home, 'docs', 'designs'), { recursive: true })
    writeFileSync(path.join(home, 'docs', 'brief.md'), '# brief\n')
    writeFileSync(path.join(home, 'docs', 'notes.md'), 'notes\n')
    const brief = realpathSync(path.join(home, 'docs', 'brief.md'))
    const notes = realpathSync(path.join(home, 'docs', 'notes.md'))
    const designs = realpathSync(path.join(home, 'docs', 'designs'))
    const key = (file: string): string => `attach-${RUN}-${file}`.replace(/[^A-Za-z0-9._-]/g, '_')
    harness.fixture(key(brief), {
      schemaVersion: 1,
      attachment: {
        attachmentId: 'a1', runId: RUN, originalName: 'brief.md', relativePath: 'inputs/brief.md',
        mediaType: 'text/markdown', size: 8, sha256: 'f'.repeat(64),
      },
    })
    harness.failure(key(notes), 2, 'attachment refused: over the limit')

    const response = await post('/api/runs', {
      requirement: 'build the screens in the designs',
      orchestrator: 'work',
      attachments: [brief, designs, notes, brief],
    })
    expect(response.statusCode).toBe(201)
    const body = response.json()
    expect(body.attached.files).toHaveLength(1)
    expect(body.attached.folders).toEqual([designs])
    expect(body.attached.failed).toEqual([
      { path: notes, message: expect.stringContaining('over the limit') },
    ])
    const [start, ...attaches] = harness.calls()
    const at = (start ?? []).indexOf('--context-dir')
    expect(start?.[at + 1]).toBe(designs)
    expect(at).toBeLessThan((start ?? []).indexOf('--'))
    expect(attaches.map((call) => call.slice(0, 3))).toEqual([
      ['attach', RUN, brief],
      ['attach', RUN, notes],
    ])
  })

  it('refuses a credential path or a path outside home before creating the run', async () => {
    const home = path.join(harness.root, 'home')
    mkdirSync(path.join(home, '.ssh'), { recursive: true })
    writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'secret')
    const refused = await post('/api/runs', {
      requirement: 'x', orchestrator: 'work',
      attachments: [path.join(home, '.ssh', 'id_ed25519')],
    })
    expect(refused.statusCode).toBe(400)
    const outside = await post('/api/runs', {
      requirement: 'x', orchestrator: 'work', attachments: ['/etc/hosts'],
    })
    expect(outside.statusCode).toBe(400)
    const relative = await post('/api/runs', {
      requirement: 'x', orchestrator: 'work', attachments: ['docs/brief.md'],
    })
    expect(relative.statusCode).toBe(400)
    let calls: string[][] = []
    try { calls = harness.calls() } catch { /* nothing was called at all */ }
    expect(calls.some((call) => call[0] === 'start' || call[0] === 'attach')).toBe(false)
  })

  it('sets and clears a run\'s working folder through the controller only', async () => {
    harness.fixture(`workdir-${RUN}-_srv_diy`, {
      schemaVersion: 1, runId: RUN, workingDir: '/srv/diy', previous: null, changed: true,
    })
    harness.fixture(`workdir-${RUN}`, {
      schemaVersion: 1, runId: RUN, workingDir: null, previous: '/srv/diy', changed: true,
    })
    const put = async (payload: unknown) => harness.app.inject({
      method: 'PUT',
      url: `/api/runs/${RUN}/workdir`,
      headers: mutating(harness.token),
      payload: payload as object,
    })
    const set = await put({ workingDir: '/srv/diy' })
    expect(set.statusCode).toBe(200)
    expect(set.json().workingDir).toBe('/srv/diy')
    const cleared = await put({ workingDir: null })
    expect(cleared.statusCode).toBe(200)
    expect(harness.calls()).toEqual([
      ['workdir', RUN, '/srv/diy', '--json'],
      ['workdir', RUN, '--clear', '--json'],
    ])
    const bad = await put({ workingDir: 'relative' })
    expect(bad.statusCode).toBe(400)
    const traversal = await harness.app.inject({
      method: 'PUT', url: '/api/runs/..%2Fetc/workdir',
      headers: mutating(harness.token), payload: { workingDir: '/srv' },
    })
    expect(traversal.statusCode).toBe(400)
    expect(harness.calls()).toHaveLength(2)
  })

  it('reads and starts a run\'s code graph build through the controller only', async () => {
    const graph = {
      schemaVersion: 1, runId: RUN, workingDir: '/srv/diy', installed: true,
      setup: 'uv tool install "graphifyy[mcp]==0.9.105"',
      graph: { exists: false }, build: { state: 'running' },
      connector: { state: 'available', reason: null },
    }
    harness.fixture(`graph-${RUN}`, graph)
    const read = await harness.app.inject({
      method: 'GET', url: `/api/runs/${RUN}/graph`, headers: authed(harness.token),
    })
    expect(read.statusCode).toBe(200)
    expect(read.json().build.state).toBe('running')
    const build = await harness.app.inject({
      method: 'POST', url: `/api/runs/${RUN}/graph/build`, headers: mutating(harness.token), payload: {},
    })
    expect(build.statusCode).toBe(200)
    expect(harness.calls()).toEqual([
      ['graph', RUN, '--json'],
      ['graph', RUN, '--build', '--json'],
    ])
    const traversal = await harness.app.inject({
      method: 'POST', url: '/api/runs/..%2Fetc/graph/build', headers: mutating(harness.token), payload: {},
    })
    expect(traversal.statusCode).toBe(400)
    expect(harness.calls()).toHaveLength(2)
  })

  it('treats a requirement that starts with a dash as text, not a flag', async () => {
    const response = await post('/api/runs', {
      requirement: '--dangerously-do-something',
      orchestrator: 'work',
    })
    expect(response.statusCode).toBe(201)
    const call = harness.calls()[0] ?? []
    expect(call[call.length - 2]).toBe('--')
    expect(call[call.length - 1]).toBe('--dangerously-do-something')
  })

  it('switches a stopped run to another authenticated Claude orchestrator', async () => {
    const switching = await makeHarness({ withDesignRegistry: true })
    try {
      switching.fixture(`status-${RUN}`, {
        ...statusFixture(RUN),
        nextAction: `fde approve-plan ${RUN} --reapprove`,
        roles: {
          confirmed: true,
          confirmedAt: null,
          selectedAt: null,
          orchestrator: { agentId: 'claude_work', label: 'Claude: work', kind: 'claude' },
          assignments: [],
        },
      })
      switching.fixture(`orchestrator-${RUN}-claude_alt`, {})

      const response = await switching.app.inject({
        method: 'POST',
        url: `/api/runs/${RUN}/orchestrator`,
        headers: mutating(switching.token),
        payload: { accountId: 'alt' },
      })

      expect(response.statusCode).toBe(200)
      expect(response.json()).toMatchObject({ switched: true, reapprovalRequired: true })
      expect(switching.calls()).toEqual([
        ['status', RUN, '--json', '--events-limit', '1'],
        ['orchestrator', RUN, 'claude_alt', '--reassign'],
        ['status', RUN, '--json', '--events-limit', '50'],
      ])
    } finally {
      await switching.destroy()
    }
  })

  it('gives a follow-up run with no orchestrator its first one without --reassign', async () => {
    const choosing = await makeHarness({ withDesignRegistry: true })
    try {
      choosing.fixture(`status-${RUN}`, {
        ...statusFixture(RUN),
        state: 'awaiting_orchestrator',
        roles: { confirmed: false, confirmedAt: null, selectedAt: null, orchestrator: null, assignments: [] },
      })
      choosing.fixture(`orchestrator-${RUN}-claude_alt`, {})
      const response = await choosing.app.inject({
        method: 'POST',
        url: `/api/runs/${RUN}/orchestrator`,
        headers: mutating(choosing.token),
        payload: { accountId: 'alt' },
      })
      expect(response.statusCode).toBe(200)
      expect(choosing.calls()).toContainEqual(['orchestrator', RUN, 'claude_alt'])
    } finally {
      await choosing.destroy()
    }
  })

  it('refuses to switch a run to an unknown account or one that cannot orchestrate', async () => {
    // Codex and Antigravity orchestrators are resumable through fde-start, so
    // the refusal is about the orchestration capability, not the provider.
    for (const accountId of ['missing', 'gemini']) {
      const response = await post(`/api/runs/${RUN}/orchestrator`, { accountId })
      expect(response.statusCode).toBe(400)
    }
    expect(harness.calls()).toEqual([
      ['status', RUN, '--json', '--events-limit', '1'],
      ['status', RUN, '--json', '--events-limit', '1'],
    ])
  })

  it('refuses an account switch while the orchestrator process is still running', async () => {
    const active = await makeHarness({ spawnTerminal: fakeSpawn })
    try {
      active.sessions.start({
        runId: RUN,
        startBin: active.config.fdeStartBin,
        cwd: active.root,
        env: {},
      })
      const response = await active.app.inject({
        method: 'POST',
        url: `/api/runs/${RUN}/orchestrator`,
        headers: mutating(active.token),
        payload: { accountId: 'work' },
      })
      expect(response.statusCode).toBe(409)
      expect(response.json()).toMatchObject({ type: 'about:fde/session-active' })
      expect(active.calls()).toHaveLength(0)
    } finally {
      await active.destroy()
    }
  })

  it('deletes a run through the controller with exact confirmation', async () => {
    const response = await harness.app.inject({
      method: 'DELETE', url: `/api/runs/${RUN}`, headers: mutating(harness.token),
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().deletedRun).toMatchObject({ runId: RUN, recoverable: true })
    expect(harness.calls()[0]).toEqual(['status', RUN, '--json', '--events-limit', '1'])
    expect(harness.calls()[1]).toEqual(['delete', RUN, '--confirm', RUN, '--json'])
  })

  it('never asks the controller for a role, an approval or an unknown orchestrator', async () => {
    for (const payload of [
      { orchestrator: 'gemini' },
      { orchestrator: 'work', projectId: '../secrets' },
      { orchestrator: 'work', shape: 'research; rm -rf /' },
      { orchestrator: 'work', requirement: 'x'.repeat(4001) },
      { requirement: 'no orchestrator' },
    ]) {
      const response = await post('/api/runs', payload)
      expect(response.statusCode, JSON.stringify(payload)).toBe(400)
    }
    expect(harness.calls()).toHaveLength(0)
  })

  // -- attachments -----------------------------------------------------------

  it('sends an upload to the controller\u2019s stdin, never to a path', async () => {
    const response = await upload(
      `/api/runs/${RUN}/attachments?name=${encodeURIComponent('../../etc/passwd')}`,
      Buffer.from('file bytes'),
    )
    expect(response.statusCode).toBe(201)
    expect(response.json().attachment.attachmentId).toBe('abc123')

    const call = harness.calls()[0] ?? []
    expect(call.slice(0, 5)).toEqual(['attach', RUN, '--stdin', '--name', '../../etc/passwd'])
    expect(call).toContain('--max-bytes')
    expect(harness.stdinFor(`attach-${RUN}`)?.toString()).toBe('file bytes')
  })

  it('needs the original filename, and refuses a control character in it', async () => {
    expect((await upload(`/api/runs/${RUN}/attachments`, Buffer.from('x'))).statusCode).toBe(400)
    expect(
      (await upload(`/api/runs/${RUN}/attachments?name=a%00b`, Buffer.from('x'))).statusCode,
    ).toBe(400)
    expect(harness.calls()).toHaveLength(0)
  })

  it('refuses an upload larger than the console accepts', async () => {
    const small = await makeHarness({ maxUploadBytes: 1024 })
    try {
      small.fixture(`attach-${RUN}`, { schemaVersion: 1, attachment: {} })
      const response = await small.app.inject({
        method: 'POST',
        url: `/api/runs/${RUN}/attachments?name=big.bin`,
        headers: {
          ...authed(small.token),
          origin: 'http://127.0.0.1:7317',
          'content-type': 'application/octet-stream',
        },
        payload: Buffer.alloc(2048),
      })
      expect(response.statusCode).toBe(413)
      expect(small.stdinFor(`attach-${RUN}`)).toBeNull()
    } finally {
      await small.destroy()
    }
  }, 20000)

  // -- concurrency -----------------------------------------------------------

  it('tells the operator a run is busy instead of racing another change', async () => {
    const release = harness.locks.tryAcquire(`run:${RUN}`)
    expect(release).not.toBeNull()
    const response = await upload(
      `/api/runs/${RUN}/attachments?name=a.txt`,
      Buffer.from('x'),
    )
    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({ type: 'about:fde/busy' })
    expect(harness.calls()).toHaveLength(0)
    release?.()
  })

  it('releases the lock once a change finishes, including a failed one', async () => {
    harness.failure('project-create', 2, 'fde: nope')
    expect((await post('/api/projects', { name: 'X' })).statusCode).toBe(400)
    expect(harness.locks.isHeld('project:create')).toBe(false)
  })

  it('reports whether it is watching the filesystem', async () => {
    const response = await harness.app.inject({
      method: 'GET', url: '/api/state-version', headers: authed(harness.token),
    })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ version: expect.any(Number) })
    expect(typeof response.json().watching).toBe('boolean')
  })
})
