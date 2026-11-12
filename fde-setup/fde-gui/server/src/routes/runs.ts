import path from 'node:path'
import type { Readable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { GuiConfig } from '../config'
import { problem } from '../problem'
import {
  PROJECT_ID_PATTERN,
  RUN_ID_PATTERN,
  runController,
  runControllerJson,
  runControllerWithStdin,
  ControllerError,
} from '../services/controller'
import {
  attachmentCreatedSchema,
  attachmentListSchema,
  runCreatedSchema,
  runDeletedSchema,
  runGraphSchema,
  runListSchema,
  statusSchema,
  type RunSummary,
} from '../schemas/controller'
import { block, describeZod, line } from '../schemas/input'
import type { Services } from '../services/types'
import { ACCOUNT_ID_PATTERN, EFFORTS, MODEL_PATTERN } from '../services/accounts'
import { STRATEGIES as ROUTING_STRATEGIES } from '../schemas/routing'
import { checkAttachPath, InvalidAttachPath } from '../services/attach-paths'
import {
  FilePathError,
  listRunFiles,
  openFileStream,
  resolveRunDirectory,
  resolveRunFile,
  typeRuleFor,
} from '../services/files'

const runQuerySchema = z.object({
  projectId: z.string().max(120).optional(),
  state: z.string().max(60).optional(),
  orchestrator: z.string().max(60).optional(),
  resumable: z.enum(['true', 'false']).optional(),
  query: z.string().max(200).optional(),
})

const eventsQuerySchema = z.object({
  cursor: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
})

const contentQuerySchema = z.object({
  path: z.string().max(1024),
  disposition: z.enum(['inline', 'attachment']).default('inline'),
})

/** Files plus folders a new run may be given in one request. */
const MAX_RUN_ATTACHMENTS = 20
/** Mirrors the controller's CONTEXT_DIR_LIMIT. */
const MAX_RUN_CONTEXT_DIRS = 10

function matchesQuery(run: RunSummary, needle: string): boolean {
  const haystack = [run.runId, run.requirement ?? '', run.jiraKey ?? '', run.projectId ?? '']
    .join(' ')
    .toLowerCase()
  return haystack.includes(needle)
}

/**
 * Creating a run collects only what the brief allows: a project, the ask, an
 * orchestrator, how the model is chosen, and an optional named shape. No
 * specialist roles, no plan approval — those stay in the conversation the run is
 * about to have.
 *
 * `routing: 'auto'` hands the model and effort to the controller and refuses to
 * carry a model or an effort alongside it, because two answers to the same
 * question is how one of them ends up ignored. `manual` is the default and
 * behaves exactly as it did before routing existed, so an existing client that
 * sends `model` and `effort` and nothing else keeps working unchanged.
 */
const createRunBody = z
  .object({
    projectId: z.string().regex(PROJECT_ID_PATTERN, 'not a valid project id').optional(),
    requirement: block(4000).optional(),
    // Not an enum. The identities that exist are whatever the operator has
    // registered — several Claude accounts, several Codex accounts — so a fixed
    // list here would make an account they just added unusable for a run. The
    // pattern bounds what may reach argv; the check below is what decides
    // whether this particular account exists and can be used.
    orchestrator: z.string().regex(ACCOUNT_ID_PATTERN, 'not a configured account'),
    model: z.string().regex(MODEL_PATTERN).optional(),
    effort: z.enum(EFFORTS).optional(),
    routing: z.enum(['auto', 'manual']).default('manual'),
    strategy: z.enum(ROUTING_STRATEGIES).optional(),
    shape: z
      .string()
      .regex(/^[a-z][a-z-]{0,40}(\+[a-z][a-z-]{0,40}){0,4}$/, 'not a named shape')
      .optional(),
    // The folder the orchestrator session starts in. The controller resolves
    // it and refuses a missing one, / or the home folder itself.
    workingDir: z
  .string()
  .max(4096)
  .refine((value) => path.isAbsolute(value) && !value.includes('\0'), 'an absolute folder path')
      .optional(),
    // Files and folders picked while writing the ask. Files are copied into the
    // run by `fde attach`; folders are granted to the session in place with
    // `fde start --context-dir`. Which is which is decided here, from disk, not
    // by the browser.
    attachments: z
      .array(
        z
          .string()
          .max(4096)
          .refine((value) => path.isAbsolute(value) && !value.includes('\0'), 'an absolute path'),
      )
      .max(MAX_RUN_ATTACHMENTS)
      .optional(),
  })
  .refine(
    (body) => body.routing !== 'auto' || (body.model === undefined && body.effort === undefined),
    'automatic routing selects the model and effort; do not send them as well',
  )
  .refine(
    (body) => body.routing === 'auto' || body.strategy === undefined,
    'a strategy applies to automatic routing',
  )

const uploadQuery = z.object({
  name: line(255).pipe(z.string().min(1, 'an original filename is required')),
})

const workingDirBody = z.object({
  workingDir: z
  .string()
  .max(4096)
  .refine((value) => path.isAbsolute(value) && !value.includes('\0'), 'an absolute folder path')
    .nullable(),
})

const switchOrchestratorBody = z.object({
  accountId: z.string().regex(ACCOUNT_ID_PATTERN, 'not a configured account'),
})

export function registerRunRoutes(
  app: FastifyInstance,
  config: GuiConfig,
  services: Services,
): void {
  const requireRunId = (runId: string): boolean => RUN_ID_PATTERN.test(runId)

  app.get('/api/runs', async (request, reply) => {
    const parsed = runQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      return problem(reply, 400, 'invalid-query', 'Unusable filter values.')
    }
    const filters = parsed.data
    const raw = await runControllerJson(config, ['list', '--json'])
    const listing = runListSchema.parse(raw)

    // Filtering and search happen here, over the controller's own answer. The
    // console never decides a run is finished by looking at its artifacts.
    let runs = listing.runs
    if (filters.projectId === 'unassigned') {
      runs = runs.filter((run) => !run.projectId)
    } else if (filters.projectId) {
      runs = runs.filter((run) => run.projectId === filters.projectId)
    }
    if (filters.state) runs = runs.filter((run) => run.state === filters.state)
    if (filters.orchestrator) {
      runs = runs.filter((run) => run.orchestrator?.agentId === filters.orchestrator)
    }
    if (filters.resumable) {
      const want = filters.resumable === 'true'
      runs = runs.filter((run) => run.session.resumable === want)
    }
    if (filters.query && filters.query.trim() !== '') {
      const needle = filters.query.trim().toLowerCase()
      runs = runs.filter((run) => matchesQuery(run, needle))
    }
    runs = [...runs].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))

    return {
      schemaVersion: listing.schemaVersion,
      runs,
      total: listing.runs.length,
      returned: runs.length,
      warnings: listing.warnings,
    }
  })

  app.get<{ Params: { runId: string } }>('/api/runs/:runId', async (request, reply) => {
    const { runId } = request.params
    if (!requireRunId(runId)) {
      return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
    }
    const raw = await runControllerJson(config, [
      'status',
      runId,
      '--json',
      '--events-limit',
      '50',
    ])
    return statusSchema.parse(raw)
  })

  app.get<{ Params: { runId: string } }>('/api/runs/:runId/events', async (request, reply) => {
    const { runId } = request.params
    if (!requireRunId(runId)) {
      return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
    }
    const parsed = eventsQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      return problem(reply, 400, 'invalid-query', 'Unusable paging values.')
    }
    const args = ['status', runId, '--json', '--events-limit', String(parsed.data.limit)]
    if (parsed.data.cursor !== undefined) args.push('--events-cursor', String(parsed.data.cursor))
    const status = statusSchema.parse(await runControllerJson(config, args))
    return { schemaVersion: status.schemaVersion, runId: status.runId, events: status.events }
  })

  app.get<{ Params: { runId: string } }>('/api/runs/:runId/attachments', async (request, reply) => {
    const { runId } = request.params
    if (!requireRunId(runId)) {
      return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
    }
    const raw = await runControllerJson(config, ['attachments', runId, '--json'])
    return attachmentListSchema.parse(raw)
  })

  app.get<{ Params: { runId: string } }>('/api/runs/:runId/files', async (request, reply) => {
    const { runId } = request.params
    if (!requireRunId(runId)) {
      return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
    }
    try {
      const runDir = await resolveRunDirectory(config.runsRoot, runId)
      const listing = await listRunFiles(runDir)
      return { runId, ...listing }
    } catch (error) {
      if (error instanceof FilePathError) {
        return problem(reply, error.status, error.code, error.message)
      }
      throw error
    }
  })

  app.get<{ Params: { runId: string } }>(
    '/api/runs/:runId/files/content',
    async (request, reply) => {
      const { runId } = request.params
      if (!requireRunId(runId)) {
        return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
      }
      const parsed = contentQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        return problem(reply, 400, 'invalid-query', 'A file path is required.')
      }
      try {
        const runDir = await resolveRunDirectory(config.runsRoot, runId)
        const file = await resolveRunFile(runDir, parsed.data.path)
        const rule = typeRuleFor(file.relativePath)
        const inline = parsed.data.disposition === 'inline' && rule.inline
        const truncate = inline && rule.preview !== 'image' && rule.preview !== 'pdf'
        const limit = truncate ? config.maxTextPreviewBytes : undefined
        const truncated = limit !== undefined && file.stats.size > limit

        // A file response is inert: its own restrictive policy, no sniffing, and
        // a download disposition for everything outside the preview allowlist.
        reply.header('content-security-policy', "default-src 'none'; sandbox")
        reply.header('x-content-type-options', 'nosniff')
        reply.header('content-type', inline ? `${rule.mediaType}; charset=utf-8` : 'application/octet-stream')
        reply.header(
          'content-disposition',
          `${inline ? 'inline' : 'attachment'}; filename="${path.basename(file.relativePath).replace(/[^A-Za-z0-9._-]/g, '_')}"`,
        )
        reply.header('x-fde-file-size', String(file.stats.size))
        reply.header('x-fde-truncated', truncated ? 'true' : 'false')
        if (!truncated) reply.header('content-length', String(file.stats.size))
        return reply.send(openFileStream(file, limit))
      } catch (error) {
        if (error instanceof FilePathError) {
          return problem(reply, error.status, error.code, error.message)
        }
        throw error
      }
    },
  )

  // -- mutations. Every write goes through a controller command. -------------

  app.post('/api/runs', async (request, reply) => {
    const parsed = createRunBody.safeParse(request.body)
    if (!parsed.success) {
      return problem(reply, 400, 'invalid-body', 'That run cannot be created as described.',
        describeZod(parsed.error))
    }
    // In automatic mode there is nothing to validate here: the controller has
    // not chosen yet, and it only ever chooses from what this same catalogue
    // offers. In manual mode the browser may pick only from what this server
    // showed it, exactly as before.
    const manualModel = parsed.data.model ?? 'default'
    const manualEffort = parsed.data.effort ?? 'auto'
    const orchestrator = services.accounts.getConfigured(parsed.data.orchestrator)
    if (orchestrator === null) {
      return problem(
        reply,
        400,
        'unknown-orchestrator',
        'That account is not registered as an orchestrator for this console.',
        'Add it under AI accounts, or pick one that is listed.',
      )
    }
    // The controller knows identities by registry key. A profile directory the
    // operator created but never registered can be signed in and can hold a
    // chat, but it is not an identity, so it cannot be given a run — and
    // saying that here is better than forwarding a name the controller will
    // refuse as unknown.
    if (orchestrator.identityId === null) {
      return problem(
        reply,
        400,
        'orchestrator-not-registered',
        `"${orchestrator.label}" is a profile folder with no identity registered for it.`,
        'Register it under AI accounts, then it can orchestrate a run.',
      )
    }
    if (!orchestrator.capabilities.includes('orchestration')) {
      return problem(
        reply,
        400,
        'orchestrator-capability-required',
        'That identity can work in a run, but it is not permitted to orchestrate one.',
        'Choose it for a supported specialist role after the run starts, or select an orchestrator-capable account.',
      )
    }
    // Which checks apply is decided by the account's provider, not by its id.
    // With one hard-coded Codex account the two were the same string; with as
    // many as the operator registers they are not.
    const isCodex = orchestrator.provider === 'codex'
    if (
      parsed.data.routing === 'manual' &&
      !isCodex &&
      !services.accounts.validateSelection(
        parsed.data.orchestrator,
        manualModel,
        manualEffort,
      )
    ) {
      return problem(
        reply,
        400,
        'invalid-selection',
        'That model and effort combination is not available for this account.',
      )
    }
    if (!isCodex) {
      const auth = await services.accounts.status(parsed.data.orchestrator)
      if (auth.state === 'login_required') {
        return problem(
          reply,
          409,
          'login-required',
          'Sign in to this Claude account before creating the run.',
        )
      }
      if (auth.state === 'unavailable') {
        return problem(
          reply,
          503,
          'claude-unavailable',
          'The selected Claude account is not available.',
        )
      }
    }
    // Sort what was picked into files and folders before anything is created,
    // so a path that cannot be attached at all creates no run.
    const files: string[] = []
    const contextDirs: string[] = []
    for (const picked of parsed.data.attachments ?? []) {
      try {
        const checked = await checkAttachPath(picked, {
          home: config.home,
          profilesRoot: config.profilesRoot,
          extraRoots: parsed.data.workingDir !== undefined ? [parsed.data.workingDir] : [],
          noun: "run's working folder",
        })
        const bucket = checked.kind === 'directory' ? contextDirs : files
        if (!bucket.includes(checked.path)) bucket.push(checked.path)
      } catch (error) {
        if (error instanceof InvalidAttachPath) {
          return problem(reply, 400, 'invalid-attachment', `${picked}: ${error.message}`)
        }
        throw error
      }
    }
    if (contextDirs.length > MAX_RUN_CONTEXT_DIRS) {
      return problem(reply, 400, 'invalid-attachment',
        `A run can have at most ${MAX_RUN_CONTEXT_DIRS} attached folders.`)
    }
    const release = services.locks.tryAcquire('run:create')
    if (release === null) {
      return problem(reply, 409, 'busy', 'Another run is being created right now.')
    }
    try {
      // The registry key, never this console\'s own handle: with several
      // accounts registered a bare profile name can name two identities, and
      // the controller correctly refuses an ambiguous one.
      const args = ['start', '--json', '--orchestrator', orchestrator.identityId]
      if (parsed.data.routing === 'auto') {
        args.push('--routing', 'auto', '--strategy', parsed.data.strategy ?? 'balanced')
      } else if (!isCodex) {
        args.push('--model', manualModel, '--effort', manualEffort)
      }
      if (parsed.data.projectId !== undefined) args.push('--project', parsed.data.projectId)
      if (parsed.data.shape !== undefined) args.push('--shape', parsed.data.shape)
      if (parsed.data.workingDir !== undefined) args.push('--workdir', parsed.data.workingDir)
      for (const folder of contextDirs) args.push('--context-dir', folder)
      // Everything after `--` is the ask, so a requirement that starts with a
      // dash is text and never a flag.
      if (parsed.data.requirement !== undefined && parsed.data.requirement.trim() !== '') {
        args.push('--', parsed.data.requirement)
      }
      const created = runCreatedSchema.parse(await runControllerJson(config, args))
      services.watcher.touch()
      // The run exists now, so a file that cannot be attached is reported, not
      // fatal: the operator keeps the run and can attach it again from the run.
      const attached: unknown[] = []
      const failed: Array<{ path: string; message: string }> = []
      for (const file of files) {
        try {
          const result = attachmentCreatedSchema.parse(await runControllerJson(config, [
            'attach',
            created.run.runId,
            file,
            '--max-bytes',
            String(config.maxUploadBytes),
            '--json',
          ]))
          attached.push(result.attachment)
        } catch (error) {
          if (!(error instanceof ControllerError)) throw error
          failed.push({ path: file, message: error.detail ?? error.message })
        }
      }
      if (files.length > 0) services.watcher.touch()
      return await reply.status(201).send({
        ...created,
        attached: { files: attached, folders: contextDirs, failed },
      })
    } finally {
      release()
    }
  })

  // Choose, change or clear the folder a run's orchestrator session starts in.
  // Never while that session is running: the process already has its cwd, and
  // the change would silently apply only to the next start.
  app.put<{ Params: { runId: string } }>(
    '/api/runs/:runId/workdir',
    async (request, reply) => {
      const { runId } = request.params
      if (!requireRunId(runId)) {
        return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
      }
      const parsed = workingDirBody.safeParse(request.body)
      if (!parsed.success) {
        return problem(reply, 400, 'invalid-body', 'Choose an absolute folder, or clear it.',
          describeZod(parsed.error))
      }
      const releaseSession = services.locks.tryAcquire(`session:${runId}`)
      if (releaseSession === null) {
        return problem(reply, 409, 'busy', 'This run is starting or changing its console session.')
      }
      try {
        if (services.sessions.isRunning(runId)) {
          return problem(reply, 409, 'session-active',
            'Stop the orchestrator session before changing its working folder.')
        }
        const args = parsed.data.workingDir === null
          ? ['workdir', runId, '--clear', '--json']
          : ['workdir', runId, parsed.data.workingDir, '--json']
        const result = await runControllerJson(config, args)
        services.watcher.touch()
        return result
      } finally {
        releaseSession()
      }
    },
  )

  // The Graphify code graph of the run's working folder. Reading is free;
  // building writes graphify-out/ into that folder, so it is a mutation the
  // controller starts in the background (code-only, no LLM) and this route
  // returns at once. The page polls the status while a build runs.
  app.get<{ Params: { runId: string } }>('/api/runs/:runId/graph', async (request, reply) => {
    const { runId } = request.params
    if (!requireRunId(runId)) {
      return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
    }
    return runGraphSchema.parse(await runControllerJson(config, ['graph', runId, '--json']))
  })

  app.post<{ Params: { runId: string } }>('/api/runs/:runId/graph/build', async (request, reply) => {
    const { runId } = request.params
    if (!requireRunId(runId)) {
      return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
    }
    const release = services.locks.tryAcquire(`run:${runId}`)
    if (release === null) {
      return problem(reply, 409, 'busy', 'This run is being changed right now.')
    }
    try {
      const result = runGraphSchema.parse(
        await runControllerJson(config, ['graph', runId, '--build', '--json']))
      services.watcher.touch()
      return result
    } finally {
      release()
    }
  })

  app.post<{ Params: { runId: string } }>(
    '/api/runs/:runId/orchestrator',
    async (request, reply) => {
      const { runId } = request.params
      if (!requireRunId(runId)) {
        return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
      }
      const parsed = switchOrchestratorBody.safeParse(request.body)
      if (!parsed.success) {
        return problem(reply, 400, 'invalid-body', 'Choose a configured orchestrator account.',
          describeZod(parsed.error))
      }

      const releaseRun = services.locks.tryAcquire(`run:${runId}`)
      if (releaseRun === null) {
        return problem(reply, 409, 'busy', 'This run is being changed right now.')
      }
      const releaseSession = services.locks.tryAcquire(`session:${runId}`)
      if (releaseSession === null) {
        releaseRun()
        return problem(reply, 409, 'busy', 'This run is starting or changing its console session.')
      }
      try {
        if (services.sessions.isRunning(runId)) {
          return problem(
            reply,
            409,
            'session-active',
            'Stop the orchestrator session before switching accounts.',
            'Stopping first prevents two account identities from acting as the same run at once.',
          )
        }

        const before = statusSchema.parse(
          await runControllerJson(config, ['status', runId, '--json', '--events-limit', '1']),
        )
        const account = services.accounts.getConfigured(parsed.data.accountId)
        if (account === null || account.identityId === null) {
          return problem(
            reply,
            400,
            'unknown-orchestrator',
            'That account is not registered as an orchestrator for this console.',
            'Add it under AI accounts, or choose another listed account.',
          )
        }
        if (!account.capabilities.includes('orchestration')) {
          return problem(
            reply,
            400,
            'orchestrator-capability-required',
            'That identity is not permitted to orchestrate a run.',
          )
        }
        if (before.roles.orchestrator?.agentId === account.identityId) {
          return problem(reply, 409, 'orchestrator-unchanged', 'That account already orchestrates this run.')
        }
        const auth = await services.accounts.status(account.id, true)
        if (auth.state === 'login_required') {
          return problem(reply, 409, 'login-required', 'Sign in to that account before switching.')
        }
        if (auth.state === 'unavailable') {
          return problem(reply, 503, 'account-unavailable', 'The selected account is not available.')
        }

        // The explicit --reassign is the operator's requested identity change.
        // It approves nothing: an approved automatic route becomes stale and
        // must still be reviewed and re-approved in the replacement session.
        // A run with no orchestrator yet (a follow-up created from another
        // run's session) gets its first assignment; --reassign is only for a
        // change the operator is making to an existing one.
        await runController(config, before.roles.orchestrator
          ? ['orchestrator', runId, account.identityId, '--reassign']
          : ['orchestrator', runId, account.identityId])
        const run = statusSchema.parse(
          await runControllerJson(config, ['status', runId, '--json', '--events-limit', '50']),
        )
        services.watcher.touch()
        return {
          schemaVersion: 1,
          switched: true,
          previousOrchestrator: before.roles.orchestrator,
          run,
          reapprovalRequired: run.nextAction?.includes('approve-plan') ?? false,
        }
      } finally {
        releaseSession()
        releaseRun()
      }
    },
  )

  app.delete<{ Params: { runId: string } }>('/api/runs/:runId', async (request, reply) => {
    const { runId } = request.params
    if (!requireRunId(runId)) {
      return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
    }
    const releaseRun = services.locks.tryAcquire(`run:${runId}`)
    if (releaseRun === null) return problem(reply, 409, 'busy', 'This run is being changed right now.')
    const releaseSession = services.locks.tryAcquire(`session:${runId}`)
    if (releaseSession === null) {
      releaseRun()
      return problem(reply, 409, 'busy', 'This run is starting or changing its console session.')
    }
    const releasePanel = services.designPanels.beginRunDeletion(runId)
    if (releasePanel === null) {
      releaseSession()
      releaseRun()
      return problem(reply, 409, 'run-active', 'Stop all design-panel work before deleting this run.')
    }
    let releaseProject = (): void => undefined
    try {
      if (services.sessions.isRunning(runId)) {
        return problem(reply, 409, 'run-active', 'Stop this run’s console session before deleting it.')
      }
      const status = statusSchema.parse(
        await runControllerJson(config, ['status', runId, '--json', '--events-limit', '1']),
      )
      if (status.projectId) {
        const acquired = services.locks.tryAcquire(`project:${status.projectId}`)
        if (acquired === null) {
          return problem(reply, 409, 'busy', 'This run’s project is being changed right now.')
        }
        releaseProject = acquired
      }
      const raw = await runControllerJson(
        config,
        ['delete', runId, '--confirm', runId, '--json'],
      )
      const deleted = runDeletedSchema.parse(raw)
      if (services.sessions.get(runId) !== null) services.sessions.delete(runId)
      services.watcher.touch()
      return deleted
    } finally {
      releaseProject()
      releasePanel()
      releaseSession()
      releaseRun()
    }
  })

  app.post<{ Params: { runId: string } }>(
    '/api/runs/:runId/attachments',
    { bodyLimit: config.maxUploadBytes },
    async (request, reply) => {
      const { runId } = request.params
      if (!requireRunId(runId)) {
        return problem(reply, 400, 'invalid-run-id', 'That is not a valid run id.')
      }
      const parsed = uploadQuery.safeParse(request.query)
      if (!parsed.success) {
        return problem(reply, 400, 'invalid-query', 'The upload needs its original filename.',
          describeZod(parsed.error))
      }
      const release = services.locks.tryAcquire(`run:${runId}`)
      if (release === null) {
        return problem(reply, 409, 'busy', 'This run is busy. Refresh and try again.')
      }
      try {
        // The bytes go to the controller's stdin. The browser's filename is a
        // label the controller sanitizes; it never reaches a path here.
        const raw = await runControllerWithStdin(
          config,
          [
            'attach',
            runId,
            '--stdin',
            '--name',
            parsed.data.name,
            '--max-bytes',
            String(config.maxUploadBytes),
            '--json',
          ],
          request.body as Readable,
          config.maxUploadBytes,
        )
        services.watcher.touch()
        return await reply.status(201).send(attachmentCreatedSchema.parse(raw))
      } finally {
        release()
      }
    },
  )
}
