/**
 * dsh-palate request-trust regression test.
 *
 * /palate/* is read-only, but a loopback socket alone still lets a
 * DNS-rebound page read the local taste corpus. Drive the real route handler
 * and prove the Host / Origin / Sec-Fetch-Site fence matches the DSH /api
 * contract.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

const home = mkdtempSync(join(tmpdir(), 'dsh-palate-security-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = home

const { apply } = await import('../lib/index.js')

let registeredRoute
const effects = []
const ctx = {
  webServer: {
    host: '127.0.0.1',
    protocol: 'http:',
    register(route) {
      registeredRoute = route
      return () => {}
    },
  },
  tools: {
    register() {
      return () => {}
    },
  },
  effect(factory) {
    const dispose = factory()
    effects.push(dispose)
    return dispose
  },
}

apply(ctx)

let failed = 0
const check = (label, condition, extra = '') => {
  const ok = Boolean(condition)
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`)
}

function makeResponse() {
  let status = 0
  const headers = {}
  const chunks = []
  return {
    writeHead(code, values = {}) {
      status = code
      Object.assign(headers, values)
    },
    end(value = '') {
      chunks.push(Buffer.isBuffer(value) ? value : Buffer.from(String(value)))
    },
    get result() {
      return { status, headers, body: Buffer.concat(chunks).toString('utf8') }
    },
  }
}

async function call(headers) {
  const request = Readable.from([])
  request.method = 'GET'
  request.url = '/palate/stats'
  request.headers = headers
  request.socket = { remoteAddress: '127.0.0.1', localPort: 3080 }
  const response = makeResponse()
  await registeredRoute.handler(request, response)
  return response.result
}

try {
  const local = await call({ host: '127.0.0.1:3080' })
  check('accepts a loopback non-browser GET (no Origin)', local.status === 200 && JSON.parse(local.body).examples === 4, String(local.status))

  const same = await call({ host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', 'sec-fetch-site': 'same-origin' })
  check('accepts a same-origin GET', same.status === 200, String(same.status))

  const localhost = await call({ host: 'localhost:3080', origin: 'http://localhost:3080', 'sec-fetch-site': 'same-origin' })
  check('accepts localhost as a loopback authority', localhost.status === 200, String(localhost.status))

  const rebound = await call({ host: 'evil.example:3080' })
  check('rejects a DNS-rebinding Host', rebound.status === 403 && rebound.body.includes('forbidden'), String(rebound.status))

  const cross = await call({ host: '127.0.0.1:3080', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })
  check('rejects a cross-site GET', cross.status === 403, String(cross.status))

  const opaque = await call({ host: '127.0.0.1:3080', origin: 'null' })
  check('rejects an opaque Origin', opaque.status === 403, String(opaque.status))

  const wrongPort = await call({ host: '127.0.0.1:1', origin: 'http://127.0.0.1:1' })
  check('rejects a Host for a different listener port', wrongPort.status === 403, String(wrongPort.status))

  const wrongScheme = await call({ host: '127.0.0.1:3080', origin: 'https://127.0.0.1:3080' })
  check('rejects an Origin with a different scheme', wrongScheme.status === 403, String(wrongScheme.status))

  const sameSite = await call({ host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', 'sec-fetch-site': 'same-site' })
  check('rejects same-site Fetch-Metadata', sameSite.status === 403, String(sameSite.status))

  const userinfo = await call({ host: 'attacker.test@127.0.0.1:3080' })
  check('rejects userinfo in Host', userinfo.status === 403, String(userinfo.status))

  const noPort = await call({ host: '127.0.0.1' })
  check('rejects a Host without the actual listener port', noPort.status === 403, String(noPort.status))
} finally {
  for (const dispose of effects.reverse()) dispose?.()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

console.log(`\n${failed === 0 ? 'ALL PASS' : `${failed} FAILURES`}`)
process.exit(failed === 0 ? 0 : 1)
