# 会话工具箱（dsh-session-toolkit）

DeepSeek Harness（DSH）插件，原名 `dsh-session-delete-plus`。现在包含两个功能：

1. **临时对话工作区**：自动准备默认的「临时对话」工作区，不用手动建文件夹或选目录；侧栏底部有「临时对话」快捷按钮，一键进入它的空白会话。
2. **对话彻底删除**：会话 `…` 菜单里的「删除对话…」会永久删除该对话在本机的全部数据，并同步清除它在费用统计中的账目。

本包基于 [@fufu1437/dsh-delete-chat](https://github.com/fufu1437/dsh-delete-chat) 0.1.4（MIT）修改，适配 DSH 0.3（在 0.3.0-rc.5 上验证）。

## 临时对话工作区

- Host 启动时自动确保目录 `~/Documents/deepseek-harness/临时对话` 存在，并通过工作区注册表注册为「临时对话」工作区。新注册的工作区由注册表放在侧栏最上方。
- 目录复用、**不会自动清空**；你可以像普通工作区一样在里面创建/编辑文件，也可以重命名或调整顺序（插件不会覆盖你改过的标题）。
- 侧栏底部新增「临时对话」按钮：点击后通过 `uiWorkspace.startSession(workspaceId)` 直接打开该工作区的可复用空白会话，然后就能开始聊天。侧栏收起时只显示图标。
- 所有工具照常可用，`cwd` 就是临时工作区目录；它独立于你的代码仓库，不会污染项目。
- 也可以在「临时对话」工作区行上点自带的「新会话」按钮，效果相同。
- 不想用时在插件配置里设置 `scratchWorkspace: false` 即可停用自动创建。

可选配置（`cordis.patch.yml` 中本插件行的 `config`）：

```yaml
- id: dsh-session-toolkit
  name: dsh-session-toolkit
  config:
    scratchWorkspace:
      enabled: true
      path: /Users/you/Documents/deepseek-harness/临时对话
      title: 临时对话
      button: false   # 可选：隐藏侧栏底部「临时对话」快捷按钮；工作区照常自动创建/保留
```

- `button: false` 只隐藏侧栏底部快捷按钮，**不影响**临时对话工作区的自动创建与保留；之后仍可在「临时对话」工作区行点「新会话」或在新建会话时选到它。
- 默认 `button: true`。改完重启 DSH 生效。

## 对话彻底删除

会话行 `…` 菜单 →「删除对话…」。确认框会注明「含费用统计中的账目」。

删除内容：

| 数据 | 位置 |
|---|---|
| 会话日志目录（含 `session.lock` 与所有格式代） | `~/.dsh/sessions/<项目键>/<session-id>/` |
| 标题/首条提示词投影缓存 | `~/.dsh/storages/session_projcache/sessions/<id>.json*` |
| 工作区归属、归档、置顶记录 | `~/.dsh/storages/workspace.json`（经工作区注册表公开 API） |
| 溢写的工具输出 | 各 spill 根下的 `session-<sha256(id) 前 12 位>/` |
| 无其他存活会话引用的附件及请求图像缓存 | `~/.dsh/attachments/v1/`、`~/.dsh/llm-deepseek/files-v3.json` |
| 该会话派生的持久化子代理会话 | 递归，同会话日志 |
| 费用统计账本中的会话行与当日汇总 | `~/.dsh/storages/cost-meter/ledger.json` |
| 费用明细缓存、用量缓存、原生搜索计费日志 | `ledger.json.details-cache/`、`ledger.json.usage-cache/`、`ledger.json.native-search/` |

费用账本不是整文件删除：只移除目标会话的 `days[*].sessions` 行，再用剩余会话重新汇总当日的 token、调用次数、各币种费用与 `byProviderModel`；某天没有任何剩余会话时才删除该天。其他会话的账目保持不变。未知的 cost-meter 附属文件若仍引用被删会话，只报告警告，不盲目删除。

安全模型：

- 正在生成回复的会话（有 turn 在跑）拒绝删除，先停止它。
- 已在当前 Host 进程打开但空闲的会话返回 `409 session-live`，需二次确认；确认后先原位覆写日志为 0 再解链，且要到 DSH 重启后才从列表彻底消失。
- 仍存活的子代理会话同理，返回 `409 descendant-live`。
- 附件只在扫描全部存活会话、确认无人引用后才删除；无法证明时保留并警告。
- 删除路由与临时工作区状态路由都要求 Host/Origin 校验与浏览器会话 cookie；未认证请求返回 401/403。

## 安装

仓库地址：<https://github.com/wm1634208243/dsh-session-toolkit>

### 方式一：通过链接安装（推荐）

在 DSH 的插件管理里安装组合包，target 填仓库地址：

```
https://github.com/wm1634208243/dsh-session-toolkit
```

也可以把同样的地址交给 agent 的 `install_bundle` 工具：

```json
{ "target": "https://github.com/wm1634208243/dsh-session-toolkit" }
```

或使用对应的固定版本 tarball（v0.3.2）：

```
https://github.com/wm1634208243/dsh-session-toolkit/releases/download/v0.3.2/dsh-session-toolkit-0.3.2.tgz
```

安装后按提示刷新或重启 DSH。首次加载时插件会自动创建临时工作区目录并注册「临时对话」工作区。

### 方式二：本地开发安装

```bash
git clone https://github.com/wm1634208243/dsh-session-toolkit.git ~/dsh-plugins/dsh-session-toolkit
```

在 profile 的 `package.json` 中把该绝对路径加入 `dependencies` 和 `dsh.profile.bundles`，然后在 profile 目录执行 DSH 自带的 pnpm：

```bash
cd ~/.dsh/profiles/desktop
node "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs" install
```

本地修改代码后重新 install，再刷新或重启 DSH。

## 测试

```bash
npm run check
npm test
```

`test/selftest.mjs` 覆盖：账本按会话清理与汇总重算、混合/单会话搜索日志过滤、派生缓存清理、幂等与损坏文件容忍、未知附属文件仅告警、`planDeletion` + `executeDeletion` 端到端临时目录删除，以及临时工作区的目录创建、只注册一次、可禁用与缺少注册表时的降级。`test/client-smoke.mjs` 验证侧栏快捷按钮、删除菜单与确认框的 slot 注册和交互回调。

## 许可

MIT，沿用原项目 `LICENSE` 与版权声明。
