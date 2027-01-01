import { shellQuote } from '@tangle-network/agent-core/node'
import { parseArgs } from 'node:util'
import { continueSession } from './continue.js'
import { continueTargets } from './continue-types.js'

const usage = 'harness-sessions continue [session] --on <harness> [--model m] [--profile file] [--home dir] [--cwd dir] [--from message] [--fork] [--dry-run] [--accept-loss] [--json]'

export async function continueCommand(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    on: { type: 'string' }, model: { type: 'string' }, profile: { type: 'string' },
    home: { type: 'string' }, cwd: { type: 'string' }, from: { type: 'string' },
    fork: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' },
    help: { type: 'boolean' }, 'accept-loss': { type: 'boolean' },
  } })
  if (values.help) { process.stdout.write(usage + '\n'); return }
  const harness = continueTargets.find(target => target === values.on)
  if (!harness || positionals.length > 1) throw new Error('Run ' + usage + '\nTargets: ' + continueTargets.join(', '))
  const on = { harness, model: values.model, profile: values.profile,
    home: values.home, cwd: values.cwd }
  const result = await continueSession({ source: positionals[0], on, from: values.from,
    acceptedBy: values['accept-loss'] ? 'user' : undefined, fork: values.fork || undefined, dryRun: values['dry-run'] })
  if (values.json) { process.stdout.write(JSON.stringify(result) + '\n'); return }
  const receipt = result.receipt
  const counts = 'planned' in receipt ? receipt.planned : receipt.counts
  process.stdout.write(('planned' in receipt ? 'Dry run for ' : 'Created session for ') + harness + '\n')
  if ('destination' in receipt && receipt.destination.provider) {
    process.stdout.write('Destination provider: ' + receipt.destination.provider + '\nDestination model: ' + receipt.destination.model + '\n')
  }
  if ('planned' in receipt) process.stdout.write('The filter checks common key formats; check before you continue.\n')
  if (receipt.method === 'interactive-first-message') {
    process.stdout.write('Kimi scans one staged session in an isolated home. Its first message points to the selected history in a readable attachment.\n')
    if ('historyFile' in receipt) process.stdout.write('History file: ' + receipt.historyFile + '\n')
  }
  process.stdout.write('Loss acceptance: ' + (receipt.acceptedBy ?? 'none') + '\n')
  if ('blockers' in receipt) for (const reason of receipt.blockers) process.stdout.write('Blocked: ' + reason + '\n')
  if ('sourcePartial' in receipt && receipt.sourcePartial) process.stdout.write('Source history is partial.\n')
  process.stdout.write('Kind\tWhole\tChanged\tLeft out\tReason\n')
  for (const [kind, row] of Object.entries(counts)) {
    process.stdout.write([kind, row.whole, row.changed, row.leftOut, row.reason].join('\t') + '\n')
  }
  if (result.sessionId !== null) process.stdout.write(result.resume.map(shellQuote).join(' ') + '\n')
}
