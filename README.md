# dsh-test-pilot-local

[`@goodandready/dsh-test-pilot`](https://github.com/GooDAnDReaDY/dsh-test-pilot) 的**本地定制版**，基线为上游 `v0.1.10`。

本仓库收录本机上实际在用的改法：一处状态接口修复，加上一个把设置搬进侧边栏的设置面板。
两个改动都是围绕「web 端看不到测试状态、设置卡片加载失败」这一个问题做的，所以放在一起维护。

- 上游：https://github.com/GooDAnDReaDY/dsh-test-pilot （MIT）
- 本仓库：https://github.com/py007-cell/dsh-test-pilot-local

## 和上游的差异

| # | 位置 | 改动 | 解决什么 |
| --- | --- | --- | --- |
| 1 | `lib/index.js` | 状态接口 `requestBody: 'none'` → `'buffered'` | web 端读不到响应体，顶部 Test Pilot 胶囊一直显示「暂无测试结果」 |
| 2 | `panel/` | 新增侧边栏设置面板插件 `dsh-test-pilot-panel@0.1.3` | 官方设置卡片在本机加载失败；改为在侧边栏面板里读写配置 |
| 3 | `package.json` / `README.md` | 本地版元信息、打包脚本 | 让本仓库可以直接作为插件安装、可打包面板 |

`lib/` 其余文件与上游 `v0.1.10` 完全一致，便于升级时对比。升级上游后只需要把第 1 条那一行补回去。

### 1. 状态接口 buffered

```js
// lib/index.js，registerStatusRoute()
requestBody: 'buffered',   // 上游为 'none'
```

路由本身没变（`/api/dsh-test-pilot/status`，GET），只是让响应体能真正回到客户端。

### 2. 侧边栏设置面板 `panel/`

一个独立的 DSH 插件，做两件事：

- 在 `sidebar.panellist` 里注册一个 **Test Pilot** 图标，点开后是完整设置页（自动运行、运行范围、运行器、默认命令、工作区目录、超时）；
- host 侧注册 `/api/dsh-test-pilot-panel/config`，读取并写回当前 profile 的 `cordis.patch.yml` 中 `- id: dsh-test-pilot` 这一段。保存后几秒内生效，不需要重启。

面板只写这一个配置块，不碰插件代码；校验规则是：命令必须是「程序 + 参数」、不允许 shell 控制符、超时 1 秒～1 小时。

## 目录

```
dsh-test-pilot-local/
├─ lib/                 上游插件源码（index.js 带第 1 条补丁）
├─ panel/               侧边栏设置面板插件
│  ├─ lib/index.js      host：读/写 profile 配置
│  └─ lib/client.js     浏览器：侧边栏面板 + 表单
├─ scripts/pack-panel.mjs   把 panel/ 打成 panel.tgz
├─ cordis.patch.yml     插件注册（id: dsh-test-pilot）
├─ package.json
├─ CHANGELOG.md         上游更新日志 + 本地改动记录
└─ LICENSE              MIT（来自上游）
```

## 安装

主插件（把本仓库装成 DSH 插件）：

```bash
git clone https://github.com/py007-cell/dsh-test-pilot-local.git
dsh plugin --profile desktop add /path/to/dsh-test-pilot-local
```

侧边栏面板：

```bash
node scripts/pack-panel.mjs
dsh plugin --profile desktop add ./panel.tgz
```

或者在 DSH 的「设置 → 插件 → 添加插件」里直接选生成的 `panel.tgz`。

两个都装好之后重启一次 DSH，侧边栏就会出现 Test Pilot 图标。

## 配置

面板写入的就是 `~/.dsh/profiles/<profile>/cordis.patch.yml` 里的这一段：

```yaml
- id: dsh-test-pilot
  config:
    enabled: true
    runScope: auto       # auto | full
    runner: npm          # npm | pytest | jest | vitest | go | rust | tap | tsc | deno
    command: ''
    cwd: ''
    timeoutMs: 120000
```

手改这段也可以，面板只是它的可视化编辑入口。

## 维护

- 上游发新版：把新版 `lib/` 覆盖进来，然后重放 `lib/index.js` 里 `requestBody` 那一行（以及它上面的注释）。
- 只想还原上游：`git checkout <upstream-commit> -- lib/`，或直接 `dsh plugin add @goodandready/dsh-test-pilot`。
- 校验：`npm test` 会对四个入口文件做语法检查；`node scripts/pack-panel.mjs` 验证面板能打包。

## License

MIT，见 [LICENSE](LICENSE)。插件主体版权归上游作者；本仓库只包含本地改动与面板插件。

---

## English summary

Local variant of `@goodandready/dsh-test-pilot` v0.1.10:

1. `lib/index.js` registers the status route with `requestBody: 'buffered'` instead of `'none'`, so the web client can actually read the status payload (the top chip no longer stays empty).
2. `panel/` is a small companion plugin that registers a **Test Pilot** entry in `sidebar.panellist` and reads/writes the `dsh-test-pilot` block of the profile `cordis.patch.yml`.

Install the main plugin with `dsh plugin --profile <profile> add <this repo>`; pack the panel with `node scripts/pack-panel.mjs` and add `panel.tgz` the same way. Everything except the two changes above is unmodified upstream code.
