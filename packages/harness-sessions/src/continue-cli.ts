import { parseArgs } from 'node:util'
import { continueSession } from './continue.js'
import { continueTargets } from './continue-types.js'

const usage = 'harness-sessions continue [session] --on <harness> [--model m] [--profile file] [--home dir] [--cwd dir] [--from message] [--fork] [--dry-run] [--json]'

export async function continueCommand(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    on: { type: 'string' }, model: { type: 'string' }, profile: { type: 'string' },
    home: { type: 'string' }, cwd: { type: 'string' }, from: { type: 'string' },
    fork: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' },
    help: { type: 'boolean' },
  } })
  if (values.help) { process.stdout.write(usage + '\n'); return }
  const harness = continueTargets.find(target => target === values.on)
  if (!harness || positionals.length > 1) throw new Error('Run ' + usage + '\nTargets: ' + continueTargets.join(', '))
  const on = { harness, model: values.model, profile: values.profile,
    home: values.home, cwd: values.cwd }
  const result = await continueSession({ source: positionals[0], on, from: values.from,
    fork: values.fork || undefined, dryRun: values['dry-run'] })
  if (values.json) { process.stdout.write(JSON.stringify(result) + '\n'); return }
  if ('planned' in result.receipt) {
    process.stdout.write('Dry run for ' + harness + '\nKind\tWhole\tChanged\tLeft out\tReason\n')
    for (const [kind, row] of Object.entries(result.receipt.planned)) {
      process.stdout.write([kind, row.whole, row.changed, row.leftOut, row.reason].join('\t') + '\n')
    }
  } else {
    process.stdout.write(JSON.stringify(result.resume) + '\n')
  }
}
