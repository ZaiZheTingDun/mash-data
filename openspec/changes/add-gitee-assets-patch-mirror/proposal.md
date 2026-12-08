# Proposal

## Why

Mash 的素材增量补丁目前从 R2 公开分发。`mash-data` 需要将已正式发布的补丁原样同步到可独立替换的镜像渠道，首个渠道使用与 `mash-app` 约定的 Gitee 地址。

## What Changes

- 在 R2 发布并完成最终验证后，独立同步本次发布的增量补丁。仅构建或无补丁的发布跳过同步。
- 复用补丁选择、原包验证、匿名回读及重跑规则。各镜像渠道封装自己的地址、远端操作和凭证，可独立接入或移除。
- 按正式记录中的版本对复用原始 ZIP，核对大小和 SHA-256，再放入 `xiaotongx/mash-app` 的 `assets-v<to>` Release。上传后从约定 URL 匿名回读校验。
- 支持按目标版本补跑和补传。重跑复用校验一致的附件，补传缺失附件，并报告且保留同名冲突附件。首批范围取自客户端内置清单的连续补丁链。
- 独立报告 Gitee 同步结果。R2 发布与私有仓库回写各自按现有结果完成。

## Capabilities

### New Capabilities

- `assets-patch-mirror` 提供已发布素材增量补丁的独立渠道同步、匿名校验和按版本补传，首个渠道为 Gitee。

### Modified Capabilities

## Impact

- 涉及 `mash-data` 的素材发布 workflow、手动补跑入口、同步脚本、管线测试和发布维护文档。
- 同步任务读取 R2 公开发布数据，并通过 GitHub Actions Secret 获取 Gitee Release API 凭证。
- Gitee 同步内容仅为公开素材增量 ZIP。客户端的下载、回退与安装由 `mash-app` 负责。
