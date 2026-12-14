// Run from the workshop repository after D1 migrations and a successful frontend build.
// The transient configuration contains only the digest of a single-run random key.
import { randomBytes, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import ts from 'typescript'

const config = ts.parseConfigFileTextToJson('wrangler.jsonc', await readFile('wrangler.jsonc', 'utf8')).config
const token = randomBytes(32).toString('hex')
const run = (...args) =>
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args], { encoding: 'utf8' })
const available = JSON.parse(run('secret', 'list')).map((s) => s.name)
for (const name of ['B2_KEY_ID', 'B2_APPLICATION_KEY', 'SIGNING_KEY', 'PUBLIC_KEY', 'GITHUB_CLIENT_SECRET']) {
  if (!available.includes(name)) throw Error('Missing Worker secret ' + name)
}
const bridge = {
  ...config,
  main: '../scripts/bridge.ts',
  assets: { ...config.assets, directory: '../web/dist' },
  vars: { ...config.vars, MOVE_HASH: createHash('sha256').update(token).digest('hex') },
  r2_buckets: [
    { binding: 'SUBMISSIONS', bucket_name: 'ok-ap-submissions' },
    { binding: 'RELEASES', bucket_name: 'ok-ap-releases' },
  ],
}
await mkdir('.local', { recursive: true })
await writeFile('.local/bridge.json', JSON.stringify(bridge, null, 2))
console.log(run('deploy', '--config', '.local/bridge.json'))
async function step(query) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(config.vars.APP_ORIGIN + '/api/v1/transfer-storage' + query, {
      method: 'POST',
      redirect: 'error',
      headers: { 'X-Move-Key': token },
    })
    if (response.status === 404) {
      await new Promise((r) => setTimeout(r, 2000))
      continue
    }
    if (!response.ok)
      throw Error('Migration failed: ' + response.status + ' ' + (await response.text()).slice(0, 200))
    const result = await response.json()
    console.log(result)
    return result
  }
  throw Error('Temporary deployment not available yet. Retry the migration.')
}
for (;;) {
  const result = await step('')
  if (result.done) break
  if (!result.moved) throw Error('Invalid migration response')
}
let after = 0
for (;;) {
  const result = await step('?after=' + after)
  if (result.done) break
  if (!(result.verified > after)) throw Error('Invalid verification response')
  after = result.verified
}
console.log('Verified. Deploy the normal B2-only Worker with npm run deploy. No R2 data was deleted.')
