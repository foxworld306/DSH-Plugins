# DSH-Plugins

DeepSeek Harness（DSH）个人插件集合 — Rio Zhao（SUEZ Asia）。

每个子目录是一个独立的 npm 包，自包含（各自的源码、manifest、测试），
从子目录直接发布，不需要 monorepo 工具。

| npm 包 | 版本 | 说明 |
|---|---|---|
| [dsh-kb-query](./dsh-kb-query) | 0.3.1 | 知识库 RAG 检索：`kb_search` 工具 + 输入框知识库选择器，pgvector（默认）/ OWUI 双后端，带 rerank |
| [dsh-plugin-prompt-shortcuts](./dsh-plugin-prompt-shortcuts) | 1.5.2 | 提示词快捷按钮：`{{变量}}` 占位、中英文双版本、设置页管理、一键生成英文版 |
| [dsh-plugin-outlook-owa](./dsh-plugin-outlook-owa) | 0.7.1 | 读写 Outlook Web（OWA）邮件与日历、下载邮件附件，复用本机浏览器会话，自带技能文档（SKILL.md） |
| [dsh-suez-office](./dsh-suez-office) | 1.0.4 | SUEZ 的 Office 工具箱：模板模式或自由排版的 PPTX（29 原型 + 13 原生图表）、Word / Excel / PDF 的生成与编辑、批注与修订清洗，全部走包门禁 + 真实渲染质检 |
| [dsh-suez-websearch](./dsh-suez-websearch) | 1.0.1 | 内网 SearXNG 接入：把 SUEZ 内网 SearXNG 注册为内置 `web_search` 的搜索 provider，免 API key，自动钉住 web 行，可用 `SEARXNG_BASE_URL` 换地址 |
| [dsh-suez-security](./dsh-suez-security) | 0.14.0 | 本地安全护栏：敏感数据扫描（只出掩码）、凭据文件透明加密（EFS）与上锁（ACL，按当前登录身份 SID，一次提交并回读验证，证据齐全才清理旧错授权，附独立恢复脚本）、DPAPI 凭据保险箱、新装软件安装时门禁、出机脱敏与会话日志出机门禁、出机数据披露页、沙箱临时目录搬家与守护（被外部删除后自动按原名字重建并恢复权限，仅 Windows） |

## 安装

发布到 npm 后：

```powershell
dsh plugin --profile web add dsh-kb-query
dsh plugin --profile web add dsh-plugin-prompt-shortcuts
dsh plugin --profile web add dsh-plugin-outlook-owa
dsh plugin --profile web add dsh-suez-office
dsh plugin --profile web add dsh-suez-websearch
dsh plugin --profile web add dsh-suez-security
```

装完重启 DSH 即可。各插件的详细用法与配置说明见其 README。

## 许可

各插件均为 MIT 许可，详见各子目录的 LICENSE 文件（含第三方代码归属声明）。
