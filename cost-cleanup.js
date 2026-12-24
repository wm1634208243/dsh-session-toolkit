/**
 * Cost-meter cleanup for deleted conversations.
 *
 * The cost-meter plugin keeps a durable ledger at
 * `$DSH_HOME/storages/cost-meter/ledger.json` and several derived caches next
 * to it. None of them are reached by deleting the session log. This module
 * removes exactly one conversation's footprint from those files and leaves
 * every other conversation's accounting untouched.
 *
 * Only `node:` builtins are used so the plugin stays a plain npm package.
 *
 * @module dsh-session-toolkit/cost-cleanup
 */

import { createHash } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

/** Numeric fields aggregated on every ledger `days[date]` row from its `sessions`. */
const AGGREGATE_FIELDS = [
  'input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'calls',
  'cost', 'apiCost', 'costCny', 'apiCostCny', 'costEur', 'apiCostEur',
]

/** @param path - candidate path. @returns true when it exists. */
async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Add one `byProviderModel` subtree into an accumulator. Leaves are numbers;
 * the shipped structure is `{ [provider:model]: { calls, input, cost, ... } }`.
 * @param target - accumulator object, mutated.
 * @param source - metrics object to add.
 */
function addMetrics(target, source) {
  if (source === null || typeof source !== 'object') return
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      target[key] = (target[key] ?? 0) + value
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      addMetrics(target[key] ?? (target[key] = {}), value)
    }
  }
}

/**
 * Remove every ledger session row whose id is in `sessionIds`, and recompute
 * the enclosing day's aggregates and `byProviderModel` from the rows that
 * remain. A day left with no sessions is dropped entirely.
 *
 * Mutates `ledger` in place and reports what changed.
 * @param ledger - parsed cost-meter ledger document.
 * @param sessionIds - full session ids (`session-<uuid>`) to remove.
 * @returns counts plus removed/changed dates and removed session ids.
 */
export function pruneLedgerStats(ledger, sessionIds) {
  const ids = new Set(Array.isArray(sessionIds) ? sessionIds.filter(id => typeof id === 'string' && id.length > 0) : [])
  const result = { removedSessions: [], removedDays: [], changedDays: [] }
  if (ids.size === 0 || ledger === null || typeof ledger !== 'object') return result
  const days = ledger.days
  if (days === null || typeof days !== 'object' || Array.isArray(days)) return result

  for (const date of Object.keys(days)) {
    const day = days[date]
    if (day === null || typeof day !== 'object' || !Array.isArray(day.sessions)) continue
    const kept = []
    const removed = []
    for (const row of day.sessions) {
      if (row !== null && typeof row === 'object' && typeof row.id === 'string' && ids.has(row.id)) removed.push(row.id)
      else kept.push(row)
    }
    if (removed.length === 0) continue
    result.removedSessions.push(...removed)
    if (kept.length === 0) {
      delete days[date]
      result.removedDays.push(date)
      continue
    }
    for (const field of AGGREGATE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(day, field)) {
        day[field] = kept.reduce((sum, row) => sum + (typeof row?.[field] === 'number' && Number.isFinite(row[field]) ? row[field] : 0), 0)
      }
    }
    const byProviderModel = {}
    for (const row of kept) addMetrics(byProviderModel, row?.byProviderModel)
    day.byProviderModel = byProviderModel
    day.sessions = kept
    result.changedDays.push(date)
  }
  return result
}

/**
 * Atomically replace one file: write a sibling temp file and rename it.
 * @param file - destination.
 * @param text - full contents.
 */
async function writeAtomic(file, text) {
  const temp = `${file}.${process.pid}-${randomUUID()}.tmp`
  try {
    await writeFile(temp, text, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, file)
  } catch (error) {
    try { await rm(temp, { force: true }) } catch { /* best effort */ }
    throw error
  }
}

/** @param dir - directory to list. @returns file names, or an empty list. */
async function readdirSafe(dir) {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

/**
 * Clean all cost-meter footprints of the given conversations.
 *
 * - `ledger.json`: session rows removed, day aggregates recomputed from the
 *   surviving rows, empty days dropped;
 * - `ledger.json.details-cache/`: cached per-session details that mention a
 *   deleted id are removed (rebuildable);
 * - `ledger.json.usage-cache/`: per-session usage caches for deleted sessions
 *   are removed;
 * - `ledger.json.native-search/`: journal events are filtered by `sessionId`;
 *   a journal left empty is removed;
 * - `ledger.json.native-search-coverage.json` / other files: never guessed at;
 *   residual references are reported as warnings.
 *
 * @param options - `{ root, sessionIds }`.
 * @returns a report; never throws for an absent or malformed cache file.
 */
export async function cleanCostMeterStats({ root, sessionIds }) {
  const ids = [...new Set((Array.isArray(sessionIds) ? sessionIds : []).filter(id => typeof id === 'string' && /^session-[A-Za-z0-9_-]+$/.test(id)))]
  const idSet = new Set(ids)
  const report = {
    removedSessions: [],
    removedDays: [],
    changedDays: [],
    modifiedFiles: [],
    deletedFiles: [],
    warnings: [],
  }
  if (ids.length === 0 || typeof root !== 'string' || root.length === 0) return report
  if (!(await exists(root))) return report

  const hit = text => ids.some(id => text.includes(id))
  const rel = path => relative(root, path)

  // 1. Main ledger. Recompute aggregates from remaining session rows rather
  //    than trusting a subtraction, so totals always equal the visible rows.
  const ledgerPath = join(root, 'ledger.json')
  if (await exists(ledgerPath)) {
    try {
      const before = await readFile(ledgerPath, 'utf8')
      const doc = JSON.parse(before)
      if (hit(before)) {
        const stats = pruneLedgerStats(doc, ids)
        report.removedSessions.push(...stats.removedSessions)
        report.removedDays.push(...stats.removedDays)
        report.changedDays.push(...stats.changedDays)
        if (stats.removedSessions.length > 0) {
          const after = JSON.stringify(doc)
          await writeAtomic(ledgerPath, after)
          report.modifiedFiles.push(rel(ledgerPath))
          if (hit(after)) report.warnings.push('cost-meter ledger still mentions a deleted session outside its daily session rows')
        }
      }
    } catch (error) {
      report.warnings.push(`cost-meter ledger not cleaned: ${String(error?.message ?? error)}`)
    }
  }

  // 2. Details cache: fully derived from the ledger, so any cached file that
  //    still mentions a deleted session is safe to drop.
  const detailsDir = join(root, 'ledger.json.details-cache')
  for (const entry of await readdirSafe(detailsDir)) {
    if (!entry.isFile()) continue
    const file = join(detailsDir, entry.name)
    try {
      const text = await readFile(file, 'utf8')
      if (!hit(text)) continue
      await rm(file, { force: true })
      report.deletedFiles.push(rel(file))
    } catch (error) {
      report.warnings.push(`cost-meter details cache kept: ${rel(file)}: ${String(error?.message ?? error)}`)
    }
  }

  // 3. Per-session usage cache. Each file mirrors one source session; if any
  //    record names a deleted session, the whole derived file goes.
  const usageDir = join(root, 'ledger.json.usage-cache')
  for (const entry of await readdirSafe(usageDir)) {
    if (!entry.isFile()) continue
    const file = join(usageDir, entry.name)
    try {
      const text = await readFile(file, 'utf8')
      if (!hit(text)) continue
      let targeted = false
      try {
        const doc = JSON.parse(text)
        const records = Array.isArray(doc?.records) ? doc.records : []
        targeted = records.some(record => idSet.has(record?.id) || idSet.has(record?.sessionId) || idSet.has(record?.data?.sessionId))
      } catch { targeted = true }
      if (!targeted) continue
      await rm(file, { force: true })
      report.deletedFiles.push(rel(file))
    } catch (error) {
      report.warnings.push(`cost-meter usage cache kept: ${rel(file)}: ${String(error?.message ?? error)}`)
    }
  }

  // 4. Native-search billing journals: keep surviving sessions' events
  //    byte-for-byte, drop events whose sessionId is deleted.
  const journalDir = join(root, 'ledger.json.native-search')
  for (const entry of await readdirSafe(journalDir)) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const file = join(journalDir, entry.name)
    try {
      const text = await readFile(file, 'utf8')
      if (!hit(text)) continue
      const lines = text.split('\n')
      const kept = []
      let dropped = 0
      for (const line of lines) {
        if (line.trim() === '') continue
        let sid
        try {
          const obj = JSON.parse(line)
          sid = obj?.sessionId ?? obj?.data?.sessionId
        } catch {
          // Unparseable lines cannot be attributed; keep them unless they
          // literally contain a deleted id (then they are not safe to keep).
          if (hit(line)) dropped += 1
          else kept.push(line)
          continue
        }
        if (typeof sid === 'string' && idSet.has(sid)) dropped += 1
        else kept.push(line)
      }
      if (dropped === 0) continue
      if (kept.length === 0) {
        await rm(file, { force: true })
        report.deletedFiles.push(rel(file))
      } else {
        await writeAtomic(file, `${kept.join('\n')}\n`)
        report.modifiedFiles.push(rel(file))
      }
    } catch (error) {
      report.warnings.push(`cost-meter native-search journal kept: ${rel(file)}: ${String(error?.message ?? error)}`)
    }
  }

  // 5. Report any residual reference outside the files handled above rather
  //    than deleting unknown data blindly.
  const knownDirs = new Set(['ledger.json.details-cache', 'ledger.json.usage-cache', 'ledger.json.native-search'])
  for (const entry of await readdirSafe(root)) {
    if (entry.isDirectory()) {
      if (knownDirs.has(entry.name)) continue
      continue
    }
    if (!entry.isFile()) continue
    if (entry.name === 'ledger.json') continue
    const file = join(root, entry.name)
    try {
      const text = await readFile(file, 'utf8')
      if (hit(text)) report.warnings.push(`cost-meter file still mentions a deleted session: ${rel(file)}`)
    } catch { /* binary or unreadable: not a known cost cache */ }
  }

  return report
}

/** @param value - any string. @returns lowercase SHA-256 hex, exposed for tests. */
export function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}
