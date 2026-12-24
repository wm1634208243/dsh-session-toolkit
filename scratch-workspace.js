/**
 * Auto-provision the scratch ("临时对话") workspace.
 *
 * DSH requires every new conversation to belong to a real directory. This
 * helper creates that directory on demand and registers it as an ordinary
 * Workspace through the registry's public API, so no folder picker is needed
 * for casual chats. The directory is reused across launches and is never
 * cleared automatically.
 *
 * @module dsh-session-toolkit/scratch-workspace
 */

import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

/** Default leaf name under `<Documents>/deepseek-harness/`. */
export const DEFAULT_SCRATCH_DIRNAME = '临时对话'
/** Default display title of the workspace row. */
export const DEFAULT_SCRATCH_TITLE = '临时对话'

/**
 * Resolve the scratch-workspace configuration from the Loader row config.
 * @param config - the plugin row config, possibly undefined.
 * @returns normalized scratch settings.
 */
export function resolveScratchConfig(config) {
  const raw = config ?? {}
  const scratch = raw.scratchWorkspace === false
    ? { enabled: false }
    : (raw.scratchWorkspace !== null && typeof raw.scratchWorkspace === 'object' ? raw.scratchWorkspace : {})
  const documents = join(homedir(), 'Documents')
  const fallback = join(documents, 'deepseek-harness', DEFAULT_SCRATCH_DIRNAME)
  const path = typeof scratch.path === 'string' && scratch.path.length > 0
    ? scratch.path
    : typeof raw.scratchDir === 'string' && raw.scratchDir.length > 0
      ? raw.scratchDir
      : fallback
  const title = typeof scratch.title === 'string' && scratch.title.length > 0
    ? scratch.title
    : typeof raw.scratchTitle === 'string' && raw.scratchTitle.length > 0
      ? raw.scratchTitle
      : DEFAULT_SCRATCH_TITLE
  const enabled = scratch.enabled === false || raw.scratchWorkspace === false ? false : true
  // `button` only controls the sidebar footer shortcut. Disabling it keeps
  // the scratch workspace provisioned and selectable from the normal
  // workspace "new session" flow.
  const button = scratch.button === false || raw.scratchButton === false ? false : true
  return { enabled, path, title, button }
}

/**
 * Make sure the scratch directory exists and is registered as a Workspace.
 *
 * Existing directory: reused. Existing registration: reused without changing
 * its title or position. New registration: prepended to the durable workspace
 * order by the registry itself, so the scratch row appears at the top.
 *
 * @param ctx - Host context exposing `get('workspaceRegistry')`.
 * @param config - resolved plugin config from `resolveConfig`.
 * @returns status for the client (`enabled`, `button`, `workspaceId`, `path`, `title`)
 *   or `enabled: false` with an `error` when it cannot be provided.
 */
export async function ensureScratchWorkspace(ctx, config) {
  const scratch = config?.scratchWorkspace ?? resolveScratchConfig(config)
  if (!scratch.enabled) return { enabled: false, button: scratch.button !== false, workspaceId: null, path: scratch.path, title: scratch.title }
  const registry = typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : undefined
  if (registry === undefined || typeof registry.create !== 'function') {
    return { enabled: false, button: scratch.button !== false, workspaceId: null, path: scratch.path, title: scratch.title, error: 'workspaceRegistry is unavailable' }
  }

  await mkdir(scratch.path, { recursive: true })
  const info = await stat(scratch.path)
  if (!info.isDirectory()) throw new Error(`scratch workspace path is not a directory: ${scratch.path}`)

  let workspace = typeof registry.resolveByPath === 'function'
    ? await registry.resolveByPath(scratch.path)
    : undefined
  if (workspace === undefined) workspace = await registry.create(scratch.path, scratch.title)
  return {
    enabled: true,
    button: scratch.button !== false,
    workspaceId: String(workspace.id),
    path: workspace.path ?? scratch.path,
    title: typeof workspace.title === 'string' && workspace.title.length > 0 ? workspace.title : scratch.title,
  }
}
