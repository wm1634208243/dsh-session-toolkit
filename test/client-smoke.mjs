import assert from 'node:assert/strict'

let mod
globalThis.window = { __ModuleLoader__: { load(definition) { mod = definition } } }
await import('../client.js')
assert.ok(mod, 'client bundle registers itself')
assert.equal(mod.id, 'dsh-session-toolkit')

const React = {
  createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
  useMemo(fn) { return fn() },
  useRef(init) { return { current: init } },
  useState(init) { return [init, () => {}] },
  useEffect() {},
  useCallback(fn) { return fn },
  useSyncExternalStore(subscribe, get) { return get() },
}
const plugin = mod.factory(name => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})
assert.deepEqual(plugin.inject, ['slots', 'locale', 'uiWorkspace'])

const slots = []
const dictionaries = []
const opened = []
globalThis.fetch = async (url) => {
  assert.equal(url, '/dsh-session-toolkit/scratch')
  return { ok: true, status: 200, json: async () => ({ ok: true, enabled: true, workspaceId: 'ws-scratch', path: '/tmp/scratch', title: '临时对话' }) }
}
const ctx = {
  effect(fn) { return fn() },
  locale: { register(namespace, dicts) { dictionaries.push([namespace, dicts]); return () => {} } },
  uiWorkspace: { startSession(workspaceId) { opened.push(workspaceId) } },
  slots: {
    inject(name, generate) {
      const iterator = generate()
      for (let step = iterator.next(); !step.done; step = iterator.next()) assert.equal(typeof step.value, 'function')
    },
    register(options, component) { slots.push({ options, component }); return () => {} },
  },
}
// Inject callback is a generator; collect the yielded disposers for both slots.
ctx.slots.inject = (name, generate) => {
  const iterator = generate()
  for (let step = iterator.next(); !step.done; step = iterator.next()) assert.equal(typeof step.value, 'function')
}
plugin.apply(ctx)
await new Promise(resolve => setImmediate(resolve))
assert.deepEqual(slots.map(s => s.options.name), ['sidebar.footer.action', 'sidebar.workspaces.session.menu.item', 'shell.overlay'])
assert.deepEqual(slots.map(s => s.options.id), ['dsh-session-toolkit-scratch', 'dsh-session-toolkit', 'dsh-session-toolkit-confirm'])
assert.equal(dictionaries[0][0], 'dsh-session-toolkit')
assert.ok(dictionaries[0][1].zh['dialog.desc'].includes('费用统计'))

const scratchButton = slots[0].component({ wide: true, t: (key, params) => params === undefined ? key : `${key}:${params.title}` })
assert.equal(scratchButton.type, 'button')
assert.equal(scratchButton.props.title, 'scratch.aria')
assert.equal(scratchButton.props['data-wide'], 'true')
scratchButton.props.onClick({ preventDefault() {}, stopPropagation() {} })
assert.deepEqual(opened, ['ws-scratch'])
const collapsedButton = slots[0].component({ wide: false, t: key => key })
assert.equal(collapsedButton.props['data-wide'], 'false')
assert.equal(collapsedButton.children[1], null)

let dismissed = false
const translate = (key, params) => params === undefined ? key : `${key}:${params.title}`
const menu = slots[1].component
const element = menu({
  sessionId: 'session-00000000-0000-4000-8000-000000000000',
  displayTitle: 'Demo',
  useMenuOpenState: () => [true, open => { if (!open) dismissed = true }],
  t: translate,
})
assert.equal(element.type, 'button')
assert.equal(element.props.role, 'menuitem')
assert.equal(element.props.title, 'menu.delete.aria:Demo')
const label = element.children.find(child => child && child.type === 'span')
assert.deepEqual(label.children, ['menu.delete'])
element.props.onClick({ preventDefault() {}, stopPropagation() {} })
assert.equal(dismissed, true)

const dialog = slots[2].component({ t: translate })
assert.ok(dialog, 'overlay renders the confirmation after the menu click')
assert.equal(dialog.type.name, 'ConfirmDialog')
assert.equal(dialog.props.request.sessionId, 'session-00000000-0000-4000-8000-000000000000')
assert.equal(dialog.props.request.displayTitle, 'Demo')
console.log('ok - client registers scratch shortcut, delete menu and overlay with DSH 0.3 slot contract')

// scratchWorkspace.button=false hides the footer shortcut while the workspace stays usable.
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, enabled: true, button: false, workspaceId: 'ws-scratch', path: '/tmp/scratch', title: '临时对话' }) })
const hiddenSlots = []
const hiddenCtx = {
  effect(fn) { return fn() },
  locale: ctx.locale,
  uiWorkspace: ctx.uiWorkspace,
  slots: {
    inject(name, generate) { for (let step = generate(); !step.done; step = generate && step.next()) { if (step.value !== undefined) break } },
    register(options, component) { hiddenSlots.push({ options, component }); return () => {} },
  },
}
// Use the same well-formed collector as above.
hiddenCtx.slots.inject = (name, generate) => {
  const iterator = generate()
  for (let step = iterator.next(); !step.done; step = iterator.next()) assert.equal(typeof step.value, 'function')
}
const hiddenPlugin = mod.factory(name => name === 'react' ? React : (() => { throw new Error('unexpected require: ' + name) })())
hiddenPlugin.apply(hiddenCtx)
await new Promise(resolve => setImmediate(resolve))
assert.equal(hiddenSlots[0].component({ wide: true, t: key => key }), null, 'button hidden when config requests it')
assert.ok(hiddenSlots.some(s => s.options.name === 'sidebar.workspaces.session.menu.item'), 'other features remain registered')
console.log('ok - scratchWorkspace.button=false hides only the footer shortcut')
