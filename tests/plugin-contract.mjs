/**
 * dsh-palate host contract test.
 *
 * Loads the built host entry exactly as DSH does, supplies the small host
 * surface the plugin declares (`tools`, `webServer`, and `effect`), and
 * exercises every registered tool plus the loopback API. This guards the
 * integration boundary in addition to the PalateStore smoke test.
 * Run: node build.mjs && node tests/plugin-contract.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const expectedTools = new Set([
  'palate_intake',
  'palate_candidates',
  'palate_decide',
  'palate_packs',
  'palate_seed',
  'palate_review',
  'palate_feedback',
  'palate_add',
  'palate_learn',
  'palate_list',
  'palate_principles',
  'palate_effectiveness',
  'palate_stats',
])

const home = mkdtempSync(join(tmpdir(), 'dsh-palate-host-'))
const previousHome = process.env.DSH_HOME
const registeredTools = new Map()
const registeredRoutes = []
const effects = []

function check(label, condition) {
  try {
    assert.ok(condition)
    console.log(`PASS  ${label}`)
  } catch (error) {
    console.error(`FAIL  ${label}`)
    throw error
  }
}

function isLosslessJson(value) {
  try {
    assert.deepEqual(value, JSON.parse(JSON.stringify(value)))
    return true
  } catch {
    return false
  }
}

function makeContext() {
  return {
    tools: {
      register(definition) {
        assert.ok(!registeredTools.has(definition.name), `duplicate tool: ${definition.name}`)
        registeredTools.set(definition.name, definition)
        return () => registeredTools.delete(definition.name)
      },
    },
    webServer: {
      register(route) {
        registeredRoutes.push(route)
        return () => {
          const index = registeredRoutes.indexOf(route)
          if (index >= 0) registeredRoutes.splice(index, 1)
        }
      },
    },
    effect(factory, label) {
      const dispose = factory()
      effects.push({ dispose, label })
      return dispose
    },
  }
}

async function request(route, url, remoteAddress, requestHeaders = { host: '127.0.0.1:3080' }) {
  let status
  let headers
  let body = ''
  await route.handler(
    { url, headers: requestHeaders, socket: { remoteAddress } },
    {
      writeHead(code, value) {
        status = code
        headers = value
      },
      end(value = '') { body += value },
    },
  )
  return { status, headers, body: JSON.parse(body) }
}

function tool(name) {
  const definition = registeredTools.get(name)
  assert.ok(definition, `missing tool: ${name}`)
  return definition
}

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const pluginManifest = JSON.parse(readFileSync(new URL('../dsh.plugin.json', import.meta.url), 'utf8'))
check('package does not require a blocked Git-install lifecycle build', packageJson.scripts?.prepare === undefined)
check('package ships both loader entrypoints', existsSync(new URL('../lib/index.js', import.meta.url)) && existsSync(new URL('../lib/client.js', import.meta.url)))
check('package and plugin manifest versions stay aligned', packageJson.version === pluginManifest.version && packageJson.engines?.node === '^22.13.0 || >=24')

try {
  process.env.DSH_HOME = home
  const { apply, inject, name } = await import('../lib/index.js')
  check('host metadata declares required services', name === 'dsh-palate' && JSON.stringify(inject) === JSON.stringify(['webServer', 'tools']))

  apply(makeContext())

  check('registers exactly the thirteen documented tools', registeredTools.size === expectedTools.size && [...expectedTools].every(name => registeredTools.has(name)))
  check('all tools expose a DSH-compatible definition', [...registeredTools.values()].every(definition => (
    typeof definition.description === 'string'
    && definition.timeoutMs === 30000
    && definition.parameters?.type === 'object'
    && typeof definition.execute === 'function'
    && typeof definition.output?.render === 'function'
  )))
  check('registers one prefix route', registeredRoutes.length === 1 && registeredRoutes[0].kind === 'prefix' && registeredRoutes[0].path === '/palate')

  const initialStats = await tool('palate_stats').execute({})
  check('starter palate includes examples for first review', initialStats.examples === 4 && initialStats.principles === 12)

  const packs = await tool('palate_packs').execute({})
  check('palate_packs lists opt-in visual references and comparison rules', packs.packs.length === 2 && packs.packs.every(pack => !pack.applied && pack.reference_principles.length === 5))
  const seeded = await tool('palate_seed').execute({ pack_ids: ['apple-product-storytelling', 'x-direct-utility'] })
  check('palate_seed applies both visual references once', seeded.packs.length === 2 && seeded.packs.every(pack => !pack.already_applied) && seeded.stats.examples === 14 && seeded.stats.principles === 22 && seeded.stats.style_packs === 2)
  const applePrinciples = await tool('palate_principles').execute({ tag: 'apple' })
  check('tagged principles keep Apple reference separate from X', applePrinciples.principles.some(principle => principle.tags.includes('apple')) && !applePrinciples.principles.some(principle => principle.tags.includes('x')))

  const added = await tool('palate_add').execute({
    ref: 'product dashboard',
    verdict: 'good',
    reason: 'Clear hierarchy and purposeful spacing.',
    tags: ['dashboard'],
  })
  check('palate_add executes through its host definition', added.id >= 1 && added.stats.examples === 15)

  const learnedText = 'Keep dense dashboards scannable with a stable visual hierarchy.'
  const learned = await tool('palate_learn').execute({ principle: learnedText, category: 'hierarchy' })
  check('palate_learn executes through its host definition', learned.created === true)

  const xRule = packs.packs.find(pack => pack.id === 'x-direct-utility').reference_principles[0].principle
  const intake = await tool('palate_intake').execute({
    subject: 'A sparse account-entry screenshot',
    source: 'https://example.test/entry',
    verdict: 'note',
    summary: 'The identity is clear, but two equal primary buttons leave the entry path unresolved.',
    observations: [
      { area: 'hierarchy', finding: 'The identity mark establishes a direct first impression.', confidence: 'medium' },
      { area: 'interaction', finding: 'Two equal filled buttons compete for the first account-entry action.', confidence: 'high' },
    ],
    proposed_principles: [{
      principle: 'Rank one account-entry action above alternatives when users must choose a route.',
      category: 'conversion',
      evidence: 'The two filled actions have identical visual weight and placement.',
      tags: ['entry-flow'],
    }],
    tags: ['entry-flow'],
    comparisons: [{
      pack_id: 'x-direct-utility',
      status: 'conflicts',
      evidence: 'The equal buttons conflict with a decisive single primary path.',
      reference_principles: [xRule],
    }],
  })
  const stagedStats = await tool('palate_stats').execute({})
  check('palate_intake stages candidates without changing learned taste', intake.candidates.length === 2 && intake.candidates.every(candidate => candidate.status === 'pending') && intake.comparisons[0]?.scope === 'active_palate' && stagedStats.examples === 15 && stagedStats.principles === 23)
  check('palate_intake returns lossless JSON to the real host', isLosslessJson(intake))
  const queued = await tool('palate_candidates').execute({ status: 'pending' })
  check('palate_candidates exposes pending session evidence', queued.candidates.length === 2 && queued.candidates.every(candidate => candidate.session_id === intake.session_id) && queued.training.stats.pending === 2)
  const decided = await tool('palate_decide').execute({ candidate_ids: intake.candidates.map(candidate => candidate.candidate_id), decision: 'accept', note: 'Both candidates are explicitly confirmed.' })
  check('palate_decide mutates taste only after explicit acceptance', decided.results.length === 2 && decided.results.every(result => result.status === 'accepted' && result.created) && decided.stats.examples === 16 && decided.stats.principles === 24)

  const listed = await tool('palate_list').execute({ tag: 'dashboard' })
  check('palate_list executes through its host definition', listed.examples.length === 1 && listed.examples[0].ref === 'product dashboard')

  const principles = await tool('palate_principles').execute({})
  check('palate_principles executes through its host definition', principles.principles.some(principle => principle.principle === learnedText))

  const review = await tool('palate_review').execute({ subject: 'A dense product dashboard', tag: 'dashboard' })
  check('palate_review creates a tracked review', review.review_id >= 1 && review.principle_names.includes(learnedText) && review.relevant_examples.length === 1)
  check('palate_review renders a content block', tool('palate_review').output.render({}, review)[0]?.type === 'text')

  const feedback = await tool('palate_feedback').execute({
    review_id: review.review_id,
    outcome: 'helpful',
    accepted_principles: [learnedText],
    rejected_principles: [],
    note: 'The hierarchy guidance was actionable.',
  })
  check('palate_feedback closes the review and reinforces accepted principles', feedback.reinforced === 1 && feedback.stats.feedback === 1)

  const effectiveness = await tool('palate_effectiveness').execute({})
  check('palate_effectiveness reports the recorded outcome', effectiveness.principles.some(principle => principle.principle === learnedText && principle.accepted === 1 && principle.acceptance_rate === 100))

  const stats = await tool('palate_stats').execute({})
  check('palate_stats reports the complete host call chain', stats.examples === 16 && stats.principles === 24 && stats.style_packs === 2 && stats.reviews === 1 && stats.feedback === 1 && stats.helpful === 1 && stats.training_sessions === 1 && stats.accepted_candidates === 2)

  const route = registeredRoutes[0]
  const local = await request(route, '/palate/effectiveness', '127.0.0.1')
  check('loopback effectiveness API returns JSON', local.status === 200 && local.headers['content-type'].startsWith('application/json') && local.body.some(principle => principle.principle === learnedText && principle.accepted === 1))
  const reviews = await request(route, '/palate/reviews', '127.0.0.1')
  check('loopback reviews API exposes evidence refs', reviews.status === 200 && reviews.body[0]?.relevant_examples.length === 1 && reviews.body[0].relevant_examples[0].ref === 'product dashboard')
  const routePacks = await request(route, '/palate/packs', '127.0.0.1')
  check('loopback packs API reports applied references', routePacks.status === 200 && routePacks.body.length === 2 && routePacks.body.every(pack => pack.applied))
  const training = await request(route, '/palate/training', '127.0.0.1')
  check('loopback training API exposes staged decisions and comparisons', training.status === 200 && training.body.stats.accepted === 2 && training.body.sessions[0]?.comparisons[0]?.status === 'conflicts')
  const remote = await request(route, '/palate/effectiveness', '203.0.113.10')
  check('loopback API rejects remote requests', remote.status === 403 && remote.body.error === 'loopback only')
} finally {
  for (const effect of effects.reverse()) effect.dispose?.()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
}

check('all registrations dispose cleanly', registeredTools.size === 0 && registeredRoutes.length === 0)
console.log('\nALL PASS')
