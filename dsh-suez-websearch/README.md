# dsh-suez-websearch

DeepSeek Harness（DSH）插件：把 **SUEZ 公司内网 SearXNG** 实例注册为 DSH 内置
`web_search` 工具的搜索 provider，并自动把 `web_search` 钉到它上面——
**免 API key，装完重启即生效**。

## 它做什么

DSH 的内置 `web_search` 走宿主侧 `ctx.web` provider 通道。本插件：

1. 向该通道注册一个名为 `searxng` 的搜索 provider，直接 `fetch` SearXNG 的
   `/search?format=json`（JSON 输出需在 SearXNG 实例开启，SUEZ 内网实例已开启）；
2. 通过补丁把 `web` 行（`@deepseek-ai/dsh-base` 提供）的 `searchProvider` 钉为
   `searxng`，让 `web_search` 确定性地走它（否则当存在 `DEEPSEEK_API_KEY` 凭据且
   模型路由非 DeepSeek 时，dsh-web 会优先走 DeepSeek 搜索 API）。

安装后 agent 的 `web_search` 返回内网 SearXNG 的聚合结果（brave / bing /
langsearch / anysearch / zhihu 等引擎的混合，具体取决于实例配置）。

## 安装

前置：Node.js ≥ 20；机器能访问公司内网 SearXNG 实例（内网或 VPN）。

```powershell
dsh plugin --profile web add dsh-suez-websearch
```

或 DSH Web 界面 **Plugins** → **Add plugin**（选本目录或 npm 包名均可）。
装完**重启 DSH**（替换/新增包需重启加载新的 JS 模块代际）。

## 实例地址（baseUrl）解析优先级

1. 插件行 `config.baseUrl`（包内默认公司内网地址）；
2. 环境变量 `SEARXNG_BASE_URL`（**SearXNG 不在默认地址的机器：只设这一个用户级
   环境变量后重启 DSH 即可，无需改任何文件**）；
3. 内置默认（公司内网地址，打包内置）。

## 配置（行 `config`，均可选）

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `baseUrl` | string | 内置默认内网地址 | SearXNG 实例地址（http/https，末尾 `/` 会被去掉） |
| `timeoutMs` | number | `30000` | 单次搜索超时（毫秒）；内网实例较慢（≈10s），默认给足 |

## 验证

新开一个 DSH 会话，让 agent 做一次 `web_search`（例如"帮我搜一下 RAG 是什么"）。
返回 `zhuanlan.zhihu.com` / `www.bing.com` 等真实结果即成功；也可直连对照：

```powershell
curl "http://<你的 SearXNG 实例地址>/search?q=RAG&format=json"
```

## 说明与限制

- `available()` 只做结构判断（有 `baseUrl` 即可用）；实例真实可达性在搜索时报错
  （`WEB_PROVIDER_ERROR`），不在注册时做网络探活。
- 结果映射：SearXNG `results[].{url,title,content,publishedDate}` → 中性 source
  `{url,title,snippet,summary,publishedAt}`；仅保留 `http(s)` URL。
- 部分搜索引擎在内网不可用（baidu / duckduckgo / google 视实例配置而定）不影响
  整体返回——SearXNG 自身会跳过失败引擎。
- 补丁钉 `web` 行是**整行替换**：若某 profile 的用户补丁自己写了 `web` 行，
  用户层优先——那种情况需要在用户补丁里同时写 `searchProvider: searxng` 与
  `fetchProvider: http` 两个字段。
- provider id 固定为 `searxng`（与包名解耦）：升级或改名包不会破坏已钉好
  `searchProvider: searxng` 的 profile 配置。

## 卸载

```powershell
dsh plugin --profile web remove dsh-suez-websearch
```

或 Plugins 页面找到「SUEZ 网络搜索 provider」移除。卸载后若 `web` 行仍被用户补丁
钉住 `searchProvider: searxng`，`web_search` 会报 `provider "searxng" is not
registered`——把用户补丁里该字段改掉（或删行）即可。

## 许可

MIT，见 [LICENSE](./LICENSE)。
