#!/usr/bin/env node
async function main(argv: string[]) {
  if (argv[0] === 'continue') {
    try {
      return await (await import('./continue-cli.js')).continueCommand(argv.slice(1))
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Could not continue the session'
      throw new Error(reason + '\nFor usage, run harness-sessions continue --help')
    }
  }
  if (argv[0] === 'live') {
    // The CLI scans independent project directories. Set libuv's I/O pool
    // before the live module performs its first asynchronous filesystem read.
    if (process.platform === 'darwin' && process.env.UV_THREADPOOL_SIZE === undefined) {
      process.env.UV_THREADPOOL_SIZE = '32'
    }
    return (await import('./live-cli.js')).liveCommand(argv.slice(1))
  }
  return (await import('./read-cli.js')).readCommand(argv)
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`harness-sessions: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
