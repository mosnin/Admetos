// Run after deployment from the trusted operator checkout. No user, project,
// credential, authorization result or Cloudflare account ID is printed.
import { parseArgs } from 'node:util'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { observeCloudflare } from './cloudflare.mjs'
import { evaluate, paths } from './readiness.mjs'
import { report } from './report.mjs'

const printProgram = () =>
  `async () => { ${observeCloudflare.toString()}\nreturn await observeCloudflare(cloudflare, accountId) }`
const usage = `node ops/check.mjs --program
node ops/check.mjs (--deployment snapshot.json | --live) --release release.json
   [--scope platform|fleet|health|hosted|team|events|operate] [--html copy.html] [--compact]

Use the Cloudflare connector program or a read-only account token.
The --release file is the JSON output of Poggle's production release test.
Exit 0 means deployment checks passed for the requested path(s).
Exit 2 holds promotion. Exit 1 indicates an input, collection or output error.
Workspace acceptance is always separate.`

async function json(path) {
  const file = await stat(path)
  if (!file.isFile() || file.size > 65536) throw Error('bad_snapshot')
  return JSON.parse(await readFile(path, 'utf8'))
}
async function collect() {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID
  const token = process.env.CLOUDFLARE_API_TOKEN
  if (!account || !/^[a-f0-9]{32}$/i.test(account) || !token) throw Error('credentials_required')
  return observeCloudflare(
    {
      async request({ method, path, body }) {
        const r = await fetch('https://api.cloudflare.com/client/v4' + path, {
          redirect: 'error',
          credentials: 'omit',
          method,
          signal: AbortSignal.timeout(8000),
          headers: {
            authorization: 'Bearer ' + token,
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
        if (!r.ok) {
          await r.body?.cancel()
          return null
        }
        return await r.json()
      },
    },
    account,
  )
}

async function main() {
  const { values: a } = parseArgs({
    strict: true,
    allowPositionals: false,
    options: {
      program: { type: 'boolean' },
      deployment: { type: 'string' },
      release: { type: 'string' },
      live: { type: 'boolean' },
      scope: { type: 'string' },
      html: { type: 'string' },
      compact: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (a.help) {
    console.log(usage)
    return
  }
  if (a.program && Object.keys(a).length === 1) {
    console.log(printProgram())
    return
  }
  if (
    a.program ||
    !a.release ||
    !!a.live === !!a.deployment ||
    (a.scope !== undefined && !Object.hasOwn(paths, a.scope))
  )
    throw Error('bad_arguments')
  const release = await json(a.release)
  const data = a.live ? await collect() : await json(a.deployment)
  const result = evaluate(data, release)
  const selected = result.decisions.filter((d) => !a.scope || a.scope === d.id)
  if (a.html) await writeFile(a.html, report(result), { flag: 'wx', mode: 0o600 })
  const pass = selected.every((d) => d.configuration === 'checked')
  if (a.compact)
    console.log(
      JSON.stringify({
        configuration: pass ? 'checked' : 'hold',
        workspace: 'not_assessed',
        checked: selected.map((x) => x.id),
        missing: [...new Set(selected.flatMap((x) => x.missing))],
        expiresAt: result.expiresAt,
      }),
    )
  else console.log(JSON.stringify(result, null, 2))
  if (!pass) process.exitCode = 2
}
main().catch((e) => {
  const code = ['bad_arguments', 'bad_snapshot', 'invalid_snapshot', 'credentials_required'].includes(
    e.message,
  )
    ? e.message
    : e.code === 'EEXIST'
      ? 'output_exists'
      : 'input_or_output_error'
  console.error('Poggle readiness · ' + code + '. Run node ops/check.mjs --help.')
  process.exitCode = 1
})
