import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { cleanCostMeterStats, pruneLedgerStats } from '../cost-cleanup.js'
import { apply, inject, DELETE_PATH, SCRATCH_PATH, planDeletion, executeDeletion, resolveConfig, locateSessionArtifacts } from '../index.js'
import { ensureScratchWorkspace, resolveScratchConfig } from '../scratch-workspace.js'

const DIR = await mkdtemp(join(tmpdir(), 'dsh-session-toolkit-test-'))
let passed = 0
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok ${passed} - ${name}`)
  } catch (error) {
    console.error(`not ok - ${name}`)
    throw error
  }
}
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const exists = async path => { try { await stat(path); return true } catch { return false } }

const TARGET = 'session-11111111-1111-4111-8111-111111111111'
const SURVIVOR = 'session-22222222-2222-4222-8222-222222222222'
const OTHER = 'session-33333333-3333-4333-8333-333333333333'

function metric(cost, calls, extra = {}) {
  return { input: calls * 10, output: calls, cacheRead: calls * 100, cacheWrite: 0, reasoning: 0, calls, cost, apiCost: cost, ...extra }
}

await test('pruneLedgerStats recomputes day totals and keeps other sessions', () => {
  const a = { id: TARGET, ...metric(2, 10), byProviderModel: { 'p:m1': metric(1.5, 7), 'p:m2': metric(0.5, 3) } }
  const b = { id: SURVIVOR, ...metric(1, 4), byProviderModel: { 'p:m1': metric(1, 4) } }
  const day = {
    date: '2026-11-02',
    ...metric(3, 14),
    sessions: [a, b],
    byProviderModel: { 'p:m1': metric(2.5, 11), 'p:m2': metric(0.5, 3) },
  }
  const only = { date: '2026-11-03', ...metric(2, 10), sessions: [structuredClone(a)], byProviderModel: { 'p:m1': metric(1.5, 7), 'p:m2': metric(0.5, 3) } }
  const ledger = { version: 1, days: { '2026-11-02': day, '2026-11-03': only }, config: { keep: true } }
  const report = pruneLedgerStats(ledger, [TARGET])
  assert.deepEqual(report.removedSessions, [TARGET, TARGET])
  assert.deepEqual(report.removedDays, ['2026-11-03'])
  assert.deepEqual(report.changedDays, ['2026-11-02'])
  assert.equal(ledger.days['2026-11-03'], undefined)
  const remaining = ledger.days['2026-11-02']
  assert.deepEqual(remaining.sessions.map(s => s.id), [SURVIVOR])
  for (const field of ['input', 'output', 'cacheRead', 'calls', 'cost', 'apiCost']) assert.equal(remaining[field], b[field])
  assert.deepEqual(remaining.byProviderModel, { 'p:m1': metric(1, 4) })
  assert.deepEqual(ledger.config, { keep: true })
})

async function makeCostFixture(root) {
  const ledgerPath = join(root, 'ledger.json')
  const src = readFile(new URL('../test/fixtures/ledger.template.json', import.meta.url), 'utf8')
  const text = (await src).replaceAll('__TARGET__', TARGET).replaceAll('__SURVIVOR__', SURVIVOR).replaceAll('__OTHER__', OTHER)
  await mkdir(join(root, 'ledger.json.details-cache'), { recursive: true })
  await mkdir(join(root, 'ledger.json.usage-cache'), { recursive: true })
  await mkdir(join(root, 'ledger.json.native-search'), { recursive: true })
  await writeFile(ledgerPath, text)
  await writeFile(join(root, 'ledger.json.details-cache', 'target.json'), JSON.stringify({ rows: [TARGET] }))
  await writeFile(join(root, 'ledger.json.details-cache', 'survivor.json'), JSON.stringify({ rows: [SURVIVOR] }))
  await writeFile(join(root, 'ledger.json.details-cache', 'recent.json'), JSON.stringify({ ids: [TARGET, SURVIVOR] }))
  await writeFile(join(root, 'ledger.json.usage-cache', 'target.json'), JSON.stringify({ version: 1, records: [{ type: 'session', id: TARGET }] }))
  await writeFile(join(root, 'ledger.json.usage-cache', 'survivor.json'), JSON.stringify({ version: 1, records: [{ type: 'session', id: SURVIVOR }] }))
  const journal = file => join(root, 'ledger.json.native-search', file)
  await writeFile(journal('only-target.jsonl'), [
    JSON.stringify({ type: 'cost-meter/native-search-usage', sessionId: TARGET, time: 1 }),
    JSON.stringify({ type: 'cost-meter/native-search-usage', sessionId: TARGET, time: 2 }),
    '',
  ].join('\n'))
  await writeFile(journal('mixed.jsonl'), [
    JSON.stringify({ type: 'cost-meter/native-search-usage', sessionId: TARGET, time: 3 }),
    JSON.stringify({ type: 'cost-meter/native-search-usage', sessionId: SURVIVOR, time: 4 }),
    JSON.stringify({ type: 'cost-meter/native-search-usage', sessionId: TARGET, time: 5 }),
    '',
  ].join('\n'))
  await writeFile(journal('survivor.jsonl'), `${JSON.stringify({ type: 'cost-meter/native-search-usage', sessionId: SURVIVOR, time: 6 })}\n`)
  await writeFile(join(root, 'ledger.json.native-search-coverage.json'), JSON.stringify({ covered: true }))
  return ledgerPath
}

await test('cleanCostMeterStats prunes ledger, details, usage and search journals only for targets', async () => {
  const root = join(DIR, 'cost-ok')
  const ledgerPath = await makeCostFixture(root)
  const report = await cleanCostMeterStats({ root, sessionIds: [TARGET] })
  assert.deepEqual(report.warnings, [])
  assert.deepEqual(report.removedDays, ['2026-11-04'])
  assert.ok(report.deletedFiles.some(f => f.endsWith('target.json')))
  assert.ok(report.deletedFiles.some(f => f.endsWith('only-target.jsonl')))
  assert.equal(await exists(join(root, 'ledger.json.details-cache', 'target.json')), false)
  assert.equal(await exists(join(root, 'ledger.json.details-cache', 'survivor.json')), true)
  assert.equal(await exists(join(root, 'ledger.json.details-cache', 'recent.json')), false)
  assert.equal(await exists(join(root, 'ledger.json.usage-cache', 'target.json')), false)
  assert.equal(await exists(join(root, 'ledger.json.usage-cache', 'survivor.json')), true)
  assert.equal(await exists(join(root, 'ledger.json.native-search', 'only-target.jsonl')), false)
  assert.equal(await exists(join(root, 'ledger.json.native-search', 'survivor.jsonl')), true)
  const mixed = (await readFile(join(root, 'ledger.json.native-search', 'mixed.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.deepEqual(mixed.map(e => [e.sessionId, e.time]), [[SURVIVOR, 4]])
  assert.equal(await exists(join(root, 'ledger.json.native-search-coverage.json')), true)

  const ledgerText = await readFile(ledgerPath, 'utf8')
  assert.equal(ledgerText.includes(TARGET), false)
  const ledger = JSON.parse(ledgerText)
  assert.deepEqual(Object.keys(ledger.days).sort(), ['2026-11-02', '2026-11-03'])
  for (const day of Object.values(ledger.days)) {
    assert.ok(day.sessions.every(s => s.id !== TARGET))
    for (const field of ['input', 'output', 'cacheRead', 'calls', 'cost', 'apiCost', 'costCny', 'costEur']) {
      const sum = day.sessions.reduce((n, row) => n + row[field], 0)
      assert.ok(Math.abs(day[field] - sum) < 1e-9, `${day.date} ${field}`)
    }
    const providerModels = Object.keys(day.byProviderModel)
    assert.ok(providerModels.length > 0)
  }
  assert.ok(ledger.days['2026-11-03'].sessions.some(s => s.id === SURVIVOR))
})

await test('cleanCostMeterStats is idempotent and tolerates missing or corrupt files', async () => {
  const root = join(DIR, 'cost-ok')
  const second = await cleanCostMeterStats({ root, sessionIds: [TARGET] })
  assert.deepEqual(second.deletedFiles, [])
  assert.deepEqual(second.modifiedFiles, [])
  assert.deepEqual(second.warnings, [])
  const missing = await cleanCostMeterStats({ root: join(DIR, 'no-such-root'), sessionIds: [TARGET] })
  assert.deepEqual(missing.deletedFiles, [])

  const bad = join(DIR, 'cost-bad')
  await mkdir(bad, { recursive: true })
  await writeFile(join(bad, 'ledger.json'), '{ not json')
  const report = await cleanCostMeterStats({ root: bad, sessionIds: [TARGET] })
  assert.equal(report.warnings.length, 1)
  assert.match(report.warnings[0], /ledger not cleaned/)
  assert.equal(await readFile(join(bad, 'ledger.json'), 'utf8'), '{ not json')
})

await test('unknown cost-meter sidecar is reported, not deleted', async () => {
  const root = join(DIR, 'cost-residual')
  await makeCostFixture(root)
  await writeFile(join(root, 'custom-sidecar.json'), JSON.stringify({ session: TARGET }))
  const report = await cleanCostMeterStats({ root, sessionIds: [TARGET] })
  assert.ok(report.warnings.some(w => w.includes('custom-sidecar.json')))
  assert.equal(await exists(join(root, 'custom-sidecar.json')), true)
})

await test('end-to-end planDeletion + executeDeletion removes session, cache, workspace refs and cost stats', async () => {
  const home = join(DIR, 'home')
  const config = resolveConfig({ dshHome: home })
  const ctx = { get: () => undefined, emit: (name, id) => emitted.push([name, id]), logger: {} }
  const emitted = []
  const projectDir = join(config.sessionsRoot, '--work--')
  await mkdir(join(projectDir, TARGET), { recursive: true })
  await mkdir(join(projectDir, SURVIVOR), { recursive: true })
  await writeFile(join(projectDir, TARGET, 'session.v4.jsonl.zstd'), 'fixture target log')
  await writeFile(join(projectDir, TARGET, 'session.lock'), '')
  await writeFile(join(projectDir, SURVIVOR, 'session.v4.jsonl.zstd'), 'fixture survivor log')
  const projDir = join(config.storagesRoot, 'session_projcache', 'sessions')
  await mkdir(projDir, { recursive: true })
  await writeFile(join(projDir, `${TARGET}.json`), '{"title":"target"}')
  await writeFile(join(projDir, `${SURVIVOR}.json`), '{"title":"survivor"}')
  await writeFile(join(config.storagesRoot, 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['w1'], archivedSessionIds: [TARGET], pinnedSessionIds: [TARGET] },
    tables: { workspaces: { w1: { path: '/work', title: 'work', sessionIds: [TARGET, SURVIVOR], createdAt: 1, updatedAt: 1 } } },
  }))
  const costRoot = join(config.storagesRoot, 'cost-meter')
  await makeCostFixture(costRoot)
  await mkdir(join(config.attachmentsRoot, 'objects'), { recursive: true })

  const plan = await planDeletion(ctx, config, TARGET)
  assert.equal(plan.blocked, undefined)
  assert.deepEqual(plan.trees.map(t => t.id), [TARGET])
  const result = await executeDeletion(ctx, config, plan)
  assert.deepEqual(result.failures, [])
  assert.equal(await exists(join(projectDir, TARGET)), false)
  assert.equal(await exists(join(projectDir, SURVIVOR)), true)
  assert.equal(await exists(join(projDir, `${TARGET}.json`)), false)
  assert.equal(await exists(join(projDir, `${SURVIVOR}.json`)), true)
  assert.deepEqual(emitted, [['api-session/removed', TARGET]])
  assert.ok(result.deleted.some(d => d.kind === 'session-log'))
  assert.ok(result.deleted.some(d => d.kind === 'cost-meter-stats'))
  const ws = await readJson(join(config.storagesRoot, 'workspace.json'))
  assert.deepEqual(ws.global.archivedSessionIds, [])
  assert.deepEqual(ws.global.pinnedSessionIds, [])
  assert.deepEqual(ws.tables.workspaces.w1.sessionIds, [SURVIVOR])
  const ledgerText = await readFile(join(costRoot, 'ledger.json'), 'utf8')
  assert.equal(ledgerText.includes(TARGET), false)
  assert.ok(ledgerText.includes(SURVIVOR))
  assert.equal(await exists(join(costRoot, 'ledger.json.details-cache', 'target.json')), false)
  assert.equal(await exists(join(costRoot, 'ledger.json.usage-cache', 'target.json')), false)
  assert.equal(await exists(join(costRoot, 'ledger.json.native-search', 'only-target.jsonl')), false)
})

await test('locateSessionArtifacts only matches the exact encoded session segment', async () => {
  const home = join(DIR, 'home2')
  const config = resolveConfig({ dshHome: home })
  await mkdir(join(config.sessionsRoot, '--work--', TARGET + '-suffix'), { recursive: true })
  const found = await locateSessionArtifacts(config, TARGET)
  assert.deepEqual(found.dirs, [])
})

await test('ensureScratchWorkspace creates the folder and registers it once', async () => {
  const home = join(DIR, 'scratch-home')
  const dir = join(home, 'Documents', 'deepseek-harness', '临时对话')
  const config = resolveConfig({ dshHome: home, scratchWorkspace: { path: dir, title: '临时对话' } })
  assert.equal(config.scratchWorkspace.enabled, true)
  assert.equal(config.scratchWorkspace.path, dir)
  assert.equal(config.scratchWorkspace.title, '临时对话')
  const created = []
  const records = new Map()
  const registry = {
    async resolveByPath(path) { return records.get(path) },
    async create(path, title) {
      created.push([path, title])
      const workspace = { id: 'ws-scratch-1', path, title }
      records.set(path, workspace)
      return workspace
    },
  }
  const ctx = { get: name => name === 'workspaceRegistry' ? registry : undefined }
  const first = await ensureScratchWorkspace(ctx, config)
  assert.equal(first.enabled, true)
  assert.equal(first.workspaceId, 'ws-scratch-1')
  assert.equal(first.title, '临时对话')
  assert.equal((await stat(first.path)).isDirectory(), true)
  assert.deepEqual(created, [[dir, '临时对话']])
  const second = await ensureScratchWorkspace(ctx, config)
  assert.equal(second.workspaceId, 'ws-scratch-1')
  assert.equal(created.length, 1, 'an existing registration is reused, not duplicated')
})

await test('ensureScratchWorkspace can be disabled and reports a missing registry', async () => {
  const home = join(DIR, 'scratch-disabled')
  const disabled = resolveConfig({ dshHome: home, scratchWorkspace: false })
  assert.equal(disabled.scratchWorkspace.enabled, false)
  const report = await ensureScratchWorkspace({ get: () => undefined }, disabled)
  assert.equal(report.enabled, false)
  assert.equal(report.workspaceId, null)
  const missing = await ensureScratchWorkspace({ get: () => undefined }, resolveConfig({ dshHome: home, scratchWorkspace: { path: join(home, 'scratch') } }))
  assert.equal(missing.enabled, false)
  assert.match(missing.error, /workspaceRegistry is unavailable/)
  const defaults = resolveScratchConfig({})
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.button, true)
  assert.equal(defaults.title, '临时对话')
  assert.ok(defaults.path.endsWith(join('Documents', 'deepseek-harness', '临时对话')))

  const hiddenButton = resolveScratchConfig({ scratchWorkspace: { button: false } })
  assert.equal(hiddenButton.enabled, true, 'workspace provisioning stays enabled')
  assert.equal(hiddenButton.button, false, 'only the sidebar shortcut is hidden')
  const hiddenReport = await ensureScratchWorkspace({
    get: () => ({
      async resolveByPath() { return { id: 'ws-keep', path: join(home, 'keep'), title: '临时对话' } },
      async create() { throw new Error('existing registration should be reused') },
    }),
  }, resolveConfig({ dshHome: home, scratchWorkspace: { path: join(home, 'keep'), button: false } }))
  assert.equal(hiddenReport.enabled, true)
  assert.equal(hiddenReport.button, false)
})

await test('apply routes use DSH 0.3 webserver auth and handlers do not require the removed connection fence', async () => {
  const home = join(DIR, 'apply-home')
  const scratchPath = join(home, 'scratch')
  const records = new Map()
  const created = []
  const registry = {
    async resolveByPath(path) { return records.get(path) },
    async create(path, title) {
      created.push([path, title])
      const workspace = { id: 'ws-scratch-apply', path, title }
      records.set(path, workspace)
      return workspace
    },
  }
  const routes = new Map()
  const disposers = []
  const ctx = {
    get(name) { return name === 'workspaceRegistry' ? registry : undefined },
    effect(fn) { disposers.push(fn()); return () => {} },
    logger: { info() {}, warn() {} },
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  }
  assert.deepEqual(inject, ['webServer'])
  apply(ctx, { dshHome: home, scratchWorkspace: { path: scratchPath, title: '临时对话' } })

  const del = routes.get(DELETE_PATH)
  const scratch = routes.get(SCRATCH_PATH)
  assert.ok(del, 'delete route registered')
  assert.ok(scratch, 'scratch route registered')
  for (const route of [del, scratch]) {
    assert.equal(route.kind, 'exact')
    assert.equal(route.auth, 'required', 'webserver enforces authentication, Host/Origin and cookie policy')
    assert.equal(typeof route.handler, 'function')
  }

  const fakeRes = () => {
    const headers = {}
    return {
      statusCode: 0,
      body: '',
      headers,
      setHeader(name, value) { headers[name.toLowerCase()] = value },
      end(chunk) { if (chunk !== undefined) this.body += chunk },
    }
  }
  const call = async (route, method, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
    req.method = method
    req.headers = { 'content-type': 'application/json' }
    const res = fakeRes()
    await route.handler(req, res)
    return { status: res.statusCode, headers: res.headers, json: res.body === '' ? undefined : JSON.parse(res.body) }
  }

  const status = await call(scratch, 'GET')
  assert.equal(status.status, 200)
  assert.equal(status.json.ok, true)
  assert.equal(status.json.enabled, true)
  assert.equal(status.json.button, true)
  assert.equal(status.json.workspaceId, 'ws-scratch-apply')
  assert.deepEqual(created, [[scratchPath, '临时对话']])

  const wrongMethod = await call(scratch, 'POST')
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.allow, 'GET')

  // An authenticated request with a malformed body must reach the handler and
  // receive its JSON 400. Before the DSH 0.3 auth fix this threw inside the
  // handler and the webserver answered a bare, message-less 400.
  const malformed = await call(del, 'POST', '{}')
  assert.equal(malformed.status, 400)
  assert.equal(malformed.json.ok, false)
  assert.equal(malformed.json.code, 'invalid-request')

  const deleteWrongMethod = await call(del, 'GET')
  assert.equal(deleteWrongMethod.status, 405)
  assert.equal(deleteWrongMethod.headers.allow, 'POST')
})

await rm(DIR, { recursive: true, force: true })
console.log(`\n${passed} tests passed`)
