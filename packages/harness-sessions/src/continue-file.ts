import { randomUUID } from 'node:crypto'
import { link, mkdir, open, rm, rmdir, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Remove only empty directories created by this operation. A concurrent writer may
 * already be using a shared workspace bucket. */
export async function withDirectory<T>(directory: string, work: () => Promise<T>): Promise<T> {
  const first = await mkdir(directory, { recursive: true, mode: 0o700 })
  try {
    return await work()
  } catch (error) {
    if (first) {
      for (let dir = directory; ; dir = dirname(dir)) {
        try { await rmdir(dir) } catch (cleanup) {
          const code = (cleanup as NodeJS.ErrnoException).code
          if (code === 'ENOTEMPTY' || code === 'EEXIST') break
          if (code !== 'ENOENT') throw cleanup
        }
        if (dir === first || dirname(dir) === dir) break
      }
    }
    throw error
  }
}

/** The final name appears only after the complete file has been closed. */
export async function publishSessionFile(file: string, content: string | Buffer, signal: AbortSignal) {
  signal.throwIfAborted()
  const directory = dirname(file)
  return withDirectory(directory, async () => {
    const temporary = join(directory, '.' + randomUUID() + '.tmp')
    const handle = await open(temporary, 'wx', 0o600)
    try {
      try { await handle.writeFile(content) } finally { await handle.close() }
      signal.throwIfAborted()
      await link(temporary, file)
      return await finishLinkedSession(temporary, file, signal)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  })
}

/** Called only after this writer has exclusively linked the final name. */
export async function finishLinkedSession(temporary: string, file: string, signal: AbortSignal) {
  try {
    await unlink(temporary)
    signal.throwIfAborted()
    return file
  } catch (error) {
    await unlink(file)
    throw error
  }
}
