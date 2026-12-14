import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare'
import { unstable_splitSqlQuery as splitSql } from 'wrangler'
import { build } from 'esbuild'
import { generateKeyPairSync, createHash } from 'node:crypto'
import { mockBucket } from './bucket.mjs'
import { readFile, readdir } from 'node:fs/promises'

export const origin = 'http://127.0.0.1:8787'
export const api = origin + '/api/v1'
export async function runtime({ bridge = false, reviewToken = '', beforeMigration } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicText = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64')
  const bundle = await build({
    entryPoints: [bridge ? 'scripts/bridge.ts' : 'src/index.ts'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    external: ['node:*'],
    write: false,
    target: 'es2022',
  })
  const exchanges = []
  const bucket = mockBucket()
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: [{ type: 'ESModule', path: 'worker.mjs', contents: bundle.outputFiles[0].text }],
      compatibilityDate: '2026-06-01',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['DB'],
      r2Buckets: bridge ? ['SUBMISSIONS', 'RELEASES'] : [],
      bindings: {
        APP_ORIGIN: origin,
        REVIEW_TOKEN: reviewToken,
        REVIEW_CONFIG_KEY: Buffer.alloc(32, 9).toString('base64'),
        ADMIN_GITHUB_IDS: '1',
        GITHUB_CLIENT_ID: 'test-only',
        GITHUB_CLIENT_SECRET: 'local',
        B2_ENDPOINT: 's3.us-west-004.backblazeb2.com',
        B2_BUCKET: 'local-fixture',
        B2_KEY_ID: 'test-id',
        B2_APPLICATION_KEY: 'fixture-only',
        MOVE_HASH: createHash('sha256').update('local-migration').digest('hex'),
        PUBLIC_KEY: publicText,
        SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
      },
      outboundService: async (req) => {
        if (new URL(req.url).hostname === 's3.us-west-004.backblazeb2.com') return bucket.handle(req)
        if (req.url === 'https://github.com/login/oauth/access_token') {
          const params = new URLSearchParams(await req.text())
          exchanges.push(params)
          return Response.json({ access_token: params.get('code') })
        }
        if (req.url === 'https://api.github.com/user') {
          const login = req.headers.get('authorization').slice(7)
          const id = ['', 'admin', 'author', 'reader'].indexOf(login)
          return id > 0 ? Response.json({ login, id, avatar_url: '' }) : new Response(null, { status: 401 })
        }
        return new Response(null, { status: 404 })
      },
    }),
  )
  try {
    const db = await mf.getD1Database('DB')
    for (const file of (await readdir('migrations')).filter((f) => f.endsWith('.sql')).sort()) {
      if (beforeMigration) await beforeMigration(db, file)
      const sql = await readFile('migrations/' + file, 'utf8')
      const statements = splitSql(sql)
      await db.batch(statements.map((s) => db.prepare(s)))
    }
    const request = (path, opts = {}) => mf.dispatchFetch(api + path, { redirect: 'manual', ...opts })
    return { mf, db, request, publicKey, publicText, exchanges, bucket }
  } catch (e) {
    await mf.dispose()
    throw e
  }
}
