# SUEZ 网络搜索 provider

把 SUEZ 公司内网 SearXNG 实例注册为 DeepSeek Harness
**内置 `web_search` 工具**的搜索 provider，并自动把 `web_search` 钉到它上面——
安装即生效，免 API key。

## 作用

DSH 的内置 `web_search` 走 `ctx.web` 这条宿主侧 provider 通道（与 `mcp__searxng__*`
工具是两条独立通道）。本插件：

1. 向该通道注册一个名为 `searxng` 的搜索 provider，直接 `fetch` SearXNG 的
   `/search?format=json`，**不需要任何 API key**；
2. 通过补丁把 `web` 行（dsh-base 提供）的 `searchProvider` 钉为 `searxng`，
   让 `web_search` 确定走它（否则当存在 `DEEPSEEK_API_KEY` 凭据且模型路由非
   DeepSeek 时，dsh-web 会优先走 DeepSeek 搜索 API）。

## 实例地址（baseUrl）解析优先级

1. 插件行 `config.baseUrl`（包内默认公司内网地址，可改）；
2. 环境变量 `SEARXNG_BASE_URL`（**SearXNG 地址不同的机器：只设这一个环境变量即可**，
   例如用户级环境变量，DSH 重启后生效）；
3. 内置默认（公司内网地址，打包内置）。

## 配置（行 `config`，均可选）

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `baseUrl` | string | 内置默认内网地址 | SearXNG 实例地址（http/https，末尾 `/` 会被去掉） |
| `timeoutMs` | number | `30000` | 单次搜索超时（毫秒）；内网实例较慢（≈10s），默认给足 |

## 安装

```powershell
dsh plugin --profile web add dsh-suez-websearch
```

或 GUI **Plugins** > **Add plugin**。装完**重启 DSH**（替换/新增包需重启加载）。
SearXNG 不在内置默认地址的机器：设置环境变量 `SEARXNG_BASE_URL` 后重启 DSH。

## 说明与限制

- `available()` 只做结构判断（有 `baseUrl` 即可用）；实例真实可达性在搜索时报错
  （`WEB_PROVIDER_ERROR`），不在注册时做网络探活。
- 结果映射：SearXNG `results[].{url,title,content,publishedDate}` → 中性 source
  `{url,title,snippet,summary,publishedAt}`；仅保留 `http(s)` URL。
- 部分搜索引擎在内网不可用（baidu / duckduckgo / google 视实例配置而定）不影响
  整体返回。
- 补丁钉 `web` 行是**整行替换**：若某 profile 的用户补丁自己写了 `web` 行，
  用户层优先——那种情况需要在用户补丁里同时写 `searchProvider: searxng` 与
  `fetchProvider: http` 两个字段。
- provider id 固定为 `searxng`（与包名解耦）：升级/改名包不会破坏已钉好
  `searchProvider: searxng` 的 profile 配置。
