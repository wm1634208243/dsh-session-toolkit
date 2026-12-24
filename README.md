# Session Toolkit (`dsh-session-toolkit`)

A DeepSeek Harness (DSH) plugin, formerly `dsh-session-delete-plus`. It now
provides two features:

1. **Scratch chat workspace** — auto-provisions a reusable `临时对话` workspace
   so quick chats need no manual folder choice, plus a sidebar footer shortcut
   that opens its blank session in one click.
2. **Thorough conversation deletion** — adds **Delete conversation…** to every
   session's `…` menu and removes every local copy of the conversation,
   including its cost-meter statistics.

Based on [@fufu1437/dsh-delete-chat](https://github.com/fufu1437/dsh-delete-chat)
0.1.4 (MIT), adapted for DSH 0.3 (verified on 0.3.0-rc.5). The package was
renamed because its scope is wider than deletion.

## Scratch workspace

- On Host startup the plugin ensures `~/Documents/deepseek-harness/临时对话`
  exists and registers it through the workspace registry as `临时对话`. A new
  registration is prepended to the sidebar order by the registry itself.
- The directory is reused and **never cleared automatically**. It behaves like
  any ordinary workspace: tools can read/write there, and you can rename or
  reorder it (an existing title is not overwritten on later starts).
- A **临时对话 / Scratch chat** button in the sidebar footer calls
  `uiWorkspace.startSession(workspaceId)` directly, opening that workspace's
  reusable blank session. Only the icon is shown when the sidebar is collapsed.
- The scratch workspace's own **New session** button works identically.
- Set `scratchWorkspace: false` in the plugin config to turn auto-provisioning
  off. Optional fields: `scratchWorkspace.enabled`, `.path`, `.title`, `.button`.
- `scratchWorkspace.button: false` hides only the sidebar footer shortcut; the
  scratch workspace is still auto-provisioned and can still be picked for a new
  session from the workspace row (default `true`). Restart DSH after changing it.

## Thorough deletion

The session row's `…` menu gains **Delete conversation…**. The confirmation
states that cost-meter data is included.

Removed artifacts:

- Session log directory (all format generations and `session.lock`);
- Projection/title cache (`session_projcache/sessions/<id>.json*`);
- Workspace ownership, archive and pin entries (through the registry API);
- Session spill directories, unreferenced attachments and their request-image /
  DeepSeek upload-cache entries;
- Durable subagent descendants, recursively;
- Cost-meter ledger session rows with recomputed day totals and
  `byProviderModel` (a day disappears only when no session remains), plus
  matching derived details/usage caches and native-search journal events.

Unknown cost-meter sidecars are never deleted blindly; residual references are
reported as warnings.

## Safety model

- A session generating a response is refused (`409 session-running`);
- A session open but idle in this Host process gets `409 session-live` with
  `forceable: true` and needs a second confirmation; its files are overwritten
  with zeros before being unlinked and it leaves the list after a DSH restart;
- Live descendant sessions behave the same way (`409 descendant-live`);
- Attachments are removed only after proving every surviving session no longer
  references them;
- The deletion and scratch-status routes are guarded by the Host/Origin trust
  fence and browser session cookie.

## Install

Repository: <https://github.com/wm1634208243/dsh-session-toolkit>

### From the GitHub link (recommended)

In DSH's plugin manager, install a bundle with this target:

```
https://github.com/wm1634208243/dsh-session-toolkit
```

The same address works as the `install_bundle` tool's `target`:

```json
{ "target": "https://github.com/wm1634208243/dsh-session-toolkit" }
```

A pinned v0.3.2 tarball is also available:

```
https://github.com/wm1634208243/dsh-session-toolkit/releases/download/v0.3.2/dsh-session-toolkit-0.3.2.tgz
```

Refresh or restart DSH when prompted. On first load the plugin creates the
scratch directory and registers the `临时对话` workspace automatically.

### Local development install

```bash
git clone https://github.com/wm1634208243/dsh-session-toolkit.git ~/dsh-plugins/dsh-session-toolkit
```

Add the absolute path to the profile's `package.json` under `dependencies` and
`dsh.profile.bundles`, then run DSH's bundled pnpm from the profile directory:

```bash
cd ~/.dsh/profiles/desktop
node "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs" install
```

After changing local code, reinstall and refresh or restart DSH.

## Verify

```bash
npm run check
npm test
```

The Host self-test covers ledger pruning and aggregate recomputation, mixed and
single-session native-search journals, derived caches, idempotency and corrupt
file handling, warning-only treatment of unknown sidecars, the end-to-end
deletion path in a temporary directory, and scratch-workspace creation,
single registration, disablement and missing-registry degradation. The client
smoke test verifies the footer shortcut, delete menu and overlay slot
registrations plus their callbacks.

## License

MIT, retaining the original `LICENSE` and copyright notice.
