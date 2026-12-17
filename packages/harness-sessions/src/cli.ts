#!/usr/bin/env node
async function main(argv: string[]) {
  if (argv[0] === 'live') return (await import('./live-cli.js')).liveCommand(argv.slice(1))
  return (await import('./read-cli.js')).readCommand(argv)
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`harness-sessions: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
