'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { loadRelease, versionValid } = require('./builtin-releases.cjs')
const fingerprint = key => crypto.createHash('sha256').update(key).digest('hex')
function createBuiltinLoader({ root, credentialsFile, kind, platform, definitions }) {
  const versions = Object.create(null)
  let keyFingerprint = fingerprint(platform.key)
  return {
    async refresh() {
      const credentials = await fs.readFile(credentialsFile, 'utf8')
      const key = credentials.split(/\r?\n/).find(line => line.startsWith(`JUBBIO_${kind.toUpperCase()}_BACKEND_KEY=`))?.split('=')[1]
      if (!/^japp_[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(key || '')) throw Error('Invalid builtin runtime credentials')
      const entries = (await fs.readdir(root)).filter(versionValid)
      if (entries.length > 128) throw Error('Too many builtin releases; archive unused versions during maintenance')
      for (const version of entries) {
        if (versions[version]) continue
        const release = loadRelease(root, version, kind)
        definitions[version] = release.definitions[kind]
        versions[version] = release.digest
      }
      platform.key = key
      keyFingerprint = fingerprint(key)
    },
    health: () => ({ versions: { ...versions }, keyFingerprint }),
  }
}
module.exports = { createBuiltinLoader, fingerprint }
