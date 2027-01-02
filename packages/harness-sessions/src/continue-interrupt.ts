// Concurrent continuations unwind their native writers before the default
// interrupt exit. An embedding process keeps control of its own signal handler.
let controller: AbortController | undefined
let active = 0
let exitAfterCleanup = false

function interrupt() {
  if (process.listenerCount('SIGINT') === 1) exitAfterCleanup = true
  controller?.abort(new Error('Session creation interrupted'))
}

export async function withInterrupt<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (!controller) {
    controller = new AbortController()
    process.prependListener('SIGINT', interrupt)
  }
  active++
  try {
    controller.signal.throwIfAborted()
    return await work(controller.signal)
  } finally {
    if (--active === 0) {
      process.off('SIGINT', interrupt)
      controller = undefined
      const terminate = exitAfterCleanup && !process.listenerCount('SIGINT')
      exitAfterCleanup = false
      if (terminate) process.exit(130)
    }
  }
}
