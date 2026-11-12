// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodeGraphPanel } from '../../web/src/features/runs/CodeGraphPanel'

const RUN = '20261110-map-the-code-1a2b'

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200, headers: { 'content-type': 'application/json' },
  })
}

function graph(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1, runId: RUN, workingDir: '/srv/diy', installed: true,
    setup: 'uv tool install "graphifyy[mcp]==0.9.105"',
    graph: { exists: false }, build: { state: 'idle' },
    connector: { state: 'available', reason: null },
    ...overrides,
  }
}

describe('run code graph', () => {
  beforeEach(() => { window.sessionStorage.setItem('fde-gui-token', 'test-token') })
  afterEach(() => { vi.unstubAllGlobals(); window.sessionStorage.clear() })

  it('starts a build from the console and shows the built graph', async () => {
    let built = false
    const posts: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') { posts.push(String(input)); built = true; return response(graph({ build: { state: 'running' } })) }
      return response(built
        ? graph({ graph: { exists: true, nodes: 73, edges: 176, communities: 6, builtAt: '2026-11-10T08:00:00Z' },
          build: { state: 'succeeded', logTail: 'graph written' } })
        : graph())
    }))
    render(<CodeGraphPanel runId={RUN} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Build graph' }))
    await waitFor(() => expect(posts).toEqual([`/api/runs/${RUN}/graph/build`]))
    expect(await screen.findByText(/73 nodes · 176 edges · 6 communities/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rebuild graph' })).toBeEnabled()
  })

  it('cannot build without graphify or a working folder, and says how to fix each', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(graph({
      installed: false, workingDir: null,
      connector: { state: 'selected-but-unavailable', reason: 'missing on this machine: graphify-mcp' },
    }))))
    render(<CodeGraphPanel runId={RUN} />)
    expect(await screen.findByRole('button', { name: 'Build graph' })).toBeDisabled()
    expect(screen.getByText('uv tool install "graphifyy[mcp]==0.9.105"')).toBeInTheDocument()
    expect(screen.getByText(/choose one on the Session tab/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Enable and verify it under MCP servers/ }))
      .toHaveAttribute('href', '/configuration?tab=mcp')
  })
})
