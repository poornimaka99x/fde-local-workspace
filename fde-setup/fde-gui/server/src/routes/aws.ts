import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { GuiConfig } from '../config'
import { problem } from '../problem'
import { describeZod } from '../schemas/input'
import { PROJECT_ID_PATTERN, RUN_ID_PATTERN, runControllerJson } from '../services/controller'
import type { Services } from '../services/types'

/**
 * Named AWS accounts and which one a project or run gives the `aws` MCP server.
 *
 * The console never sees a credential: an account is an AWS CLI profile name
 * plus what to expect behind it, and keys or SSO tokens stay with the AWS CLI.
 * Every read and write goes through `fde aws …`, so the controller remains the
 * only thing that decides what a run's connector is bound to.
 */
const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/
const accountName = z.string().regex(ACCOUNT_NAME, 'lower-case letters, digits and hyphens')
const optionalText = (max: number) => z.string().trim().max(max).optional()

const accountBody = z.object({
  name: accountName,
  authType: z.enum(['sso', 'iam-user']),
  awsProfile: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.@+=-]{0,63}$/, 'not an AWS CLI profile name'),
  operationRegion: z.string().regex(/^[a-z]{2}(?:-gov|-iso[a-z]?)?-[a-z]+-\d$/, 'not an AWS region'),
  endpointRegion: z.string().regex(/^[a-z]{2}(?:-gov|-iso[a-z]?)?-[a-z]+-\d$/).optional(),
  expectedAccountId: z.string().regex(/^(\d{12})?$/, 'an account id is 12 digits').optional(),
  expectedRoleName: optionalText(64),
  label: optionalText(120),
})
const nameParams = z.object({ name: accountName })
const selectionQuery = z
  .object({ project: z.string().regex(PROJECT_ID_PATTERN).optional(),
            run: z.string().regex(RUN_ID_PATTERN).optional() })
  .refine((v) => (v.project === undefined) !== (v.run === undefined), 'give exactly one of project or run')
const selectionBody = z
  .object({ project: z.string().regex(PROJECT_ID_PATTERN).optional(),
            run: z.string().regex(RUN_ID_PATTERN).optional(),
            account: accountName.nullable() })
  .refine((v) => (v.project === undefined) !== (v.run === undefined), 'give exactly one of project or run')

function accountArgs(body: z.infer<typeof accountBody>): string[] {
  const args = ['--type', body.authType, '--profile', body.awsProfile, '--region', body.operationRegion]
  if (body.endpointRegion) args.push('--endpoint-region', body.endpointRegion)
  if (body.expectedAccountId !== undefined) args.push('--account-id', body.expectedAccountId)
  if (body.expectedRoleName !== undefined) args.push('--role', body.expectedRoleName)
  if (body.label !== undefined) args.push('--label', body.label)
  return args
}

export function registerAwsRoutes(app: FastifyInstance, config: GuiConfig, services: Services): void {
  app.get('/api/aws/accounts', async () => await runControllerJson(config, ['aws', 'accounts', '--json']))

  app.get('/api/aws/profiles', async () => await runControllerJson(config, ['aws', 'profiles', '--json']))

  app.post('/api/aws/accounts', async (request, reply) => {
    const parsed = accountBody.safeParse(request.body)
    if (!parsed.success) {
      return problem(reply, 400, 'invalid-body', 'That AWS account cannot be saved as described.',
        describeZod(parsed.error))
    }
    const release = services.locks.tryAcquire('aws:accounts')
    if (release === null) return problem(reply, 409, 'busy', 'AWS accounts are being changed right now.')
    try {
      const existing = await runControllerJson(config, ['aws', 'accounts', '--json']) as {
        accounts?: Array<{ name?: string }>
      }
      const verb = (existing.accounts ?? []).some((a) => a.name === parsed.data.name) ? 'update' : 'add'
      const raw = await runControllerJson(config,
        ['aws', 'account', verb, parsed.data.name, ...accountArgs(parsed.data), '--json'])
      return await reply.status(verb === 'add' ? 201 : 200).send(raw)
    } finally {
      release()
    }
  })

  app.delete<{ Params: { name: string } }>('/api/aws/accounts/:name', async (request, reply) => {
    const params = nameParams.safeParse(request.params)
    if (!params.success) return problem(reply, 400, 'invalid-account', 'That is not an AWS account name.')
    const release = services.locks.tryAcquire('aws:accounts')
    if (release === null) return problem(reply, 409, 'busy', 'AWS accounts are being changed right now.')
    try {
      return await runControllerJson(config, ['aws', 'account', 'remove', params.data.name, '--json'])
    } finally {
      release()
    }
  })

  app.post<{ Params: { name: string } }>('/api/aws/accounts/:name/verify', async (request, reply) => {
    const params = nameParams.safeParse(request.params)
    if (!params.success) return problem(reply, 400, 'invalid-account', 'That is not an AWS account name.')
    return await runControllerJson(config, ['aws', 'verify', params.data.name, '--json'])
  })

  app.get('/api/aws/selection', async (request, reply) => {
    const parsed = selectionQuery.safeParse(request.query)
    if (!parsed.success) {
      return problem(reply, 400, 'invalid-query', 'Name one project or one run.', describeZod(parsed.error))
    }
    const target = parsed.data.run !== undefined ? ['--run', parsed.data.run] : ['--project', parsed.data.project ?? '']
    return await runControllerJson(config, ['aws', 'show', ...target, '--json'])
  })

  app.put('/api/aws/selection', async (request, reply) => {
    const parsed = selectionBody.safeParse(request.body)
    if (!parsed.success) {
      return problem(reply, 400, 'invalid-body', 'Name one project or one run, and an account or null.',
        describeZod(parsed.error))
    }
    const target = parsed.data.run !== undefined ? ['--run', parsed.data.run] : ['--project', parsed.data.project ?? '']
    const raw = await runControllerJson(config,
      ['aws', 'use', parsed.data.account ?? 'none', ...target, '--json'])
    services.watcher.touch()
    return raw
  })
}
