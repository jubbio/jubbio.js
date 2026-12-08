'use strict'
// Immutable rule snapshots let the same runtime finish old matches while accepting a new release.
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const files = ['chess.cjs', 'okey.cjs', 'chess-library.cjs']
const versionValid = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value) && value.length <= 80
const digest = values => crypto.createHash('sha256').update(JSON.stringify(files.map(name => [name, values[name]]))).digest('hex')
async function captureRelease(workspace, root, version) {
  if (!versionValid(version)) throw Error('Invalid builtin runtime version')
  const source = path.join(workspace, 'apps-server/examples')
  const library = require.resolve('chess.js', { paths: [source] })
  const values = {
    'chess.cjs': (await fsp.readFile(path.join(source, 'chess.cjs'), 'utf8')).replace("require('chess.js')", "require('./chess-library.cjs')"),
    'okey.cjs': await fsp.readFile(path.join(source, 'okey.cjs'), 'utf8'),
    'chess-library.cjs': await fsp.readFile(library, 'utf8'),
  }
  const hash = digest(values), target = path.join(root, version)
  await fsp.mkdir(root, { recursive: true })
  try {
    const existing = loadRelease(root, version, 'verify')
    if (existing.digest !== hash) throw Error('Existing runtime version differs; choose a new version')
    return hash
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const temporary = await fsp.mkdtemp(path.join(root, '.pending-'))
  try {
    for (const name of files) await fsp.writeFile(path.join(temporary, name), values[name], { mode: 0o600 })
    await fsp.writeFile(path.join(temporary, 'release.json'), JSON.stringify({ version, digest: hash }), { mode: 0o600 })
    try { await fsp.rename(temporary, target) }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error
      if (loadRelease(root, version, 'verify').digest !== hash) throw Error('Existing runtime version differs; choose a new version')
    }
  } finally {
    // mkdtemp returns an owned child of this exact release root.
    if (path.dirname(path.resolve(temporary)) !== path.resolve(root)) throw Error('Invalid temporary release path')
    await fsp.rm(temporary, { recursive: true, force: true })
  }
  return hash
}
function loadRelease(root, version, kind) {
  if (!versionValid(version)) throw Error('Invalid builtin runtime version')
  const directory = path.join(root, version)
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'release.json'), 'utf8'))
  const values = Object.fromEntries(files.map(name => [name, fs.readFileSync(path.join(directory, name), 'utf8')]))
  if (manifest.version !== version || manifest.digest !== digest(values)) throw Error('Builtin runtime snapshot integrity failed')
  const definitions = {}
  if (!kind || kind === 'chess') definitions.chess = require(path.join(directory, 'chess.cjs'))
  if (!kind || kind === 'okey') definitions.okey = require(path.join(directory, 'okey.cjs')).createOkey('okey')
  if (!kind || kind === 'okey101') definitions.okey101 = require(path.join(directory, 'okey.cjs')).createOkey('101')
  return { digest: manifest.digest, definitions }
}
module.exports = { captureRelease, loadRelease, versionValid }
