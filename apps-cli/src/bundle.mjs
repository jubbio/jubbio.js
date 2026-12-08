import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
const extensions = new Set([
  '.html',
  '.js',
  '.css',
  '.json',
  '.wasm',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.avif',
  '.woff',
  '.woff2',
  '.ttf',
  '.mp3',
  '.ogg',
  '.mp4',
  '.webm',
  '.txt',
])
export async function inspectBundle(directory, entryPoint) {
  const base = await fs.realpath(directory),
    files = []
  let total = 0
  async function walk(current) {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('App bundles cannot contain symlinks')
      const filename = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(filename)
        continue
      }
      const relative = path.relative(base, filename).split(path.sep).join('/')
      if (
        !entry.isFile() ||
        !/^[-a-zA-Z0-9_./]+$/.test(relative) ||
        relative.length > 240 ||
        !extensions.has(path.extname(relative))
      )
        throw new Error(`Unsupported bundle file: ${relative}`)
      const stats = await fs.stat(filename)
      total += stats.size
      if (stats.size > 16 * 1024 * 1024 || total > 100 * 1024 * 1024 || files.length >= 512)
        throw new Error('Bundle limits: 512 files, 100 MB total, 16 MB per file')
      const content = await fs.readFile(filename)
      files.push({
        path: relative,
        sha256: crypto.createHash('sha256').update(content).digest('hex'),
        bytes: content.length,
      })
    }
  }
  await walk(base)
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'))
  if (!files.some((file) => file.path === entryPoint)) throw new Error('Entry point is missing')
  return {
    files,
    bundleHash: crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex'),
    bytes: total,
  }
}
