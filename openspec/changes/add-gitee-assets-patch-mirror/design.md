# Design

## Context

`scripts/pipeline_release.py` 的 `prepare` 在 release context 中记录本次生成的 `patch`。`publish` 先验证版本化对象，再条件写入并回读 R2 的 `latest.json`。历史补丁保留在后续正式清单中。同版本的 ZIP 与版本化清单由 R2 不可变写入保护。现有 `writeback` job 在正式发布成功后独立拉取线上版本并回写私有仓库。参见 [发布流程](../../../docs/pipelines.md) 和 [提案](proposal.md)。

## Goals / Non-Goals

- 让自动同步、失败重跑和历史补传调用同一个同步实现，保持相同的发布资格、完整性和幂等检查。渠道可以独立接入、停用或移除。
- 将同步所需输入限定为公开素材入口、目标版本和所选渠道的凭证。私有 checkout、R2 写权限和构建产物目录均处于同步任务之外。
- 客户端的镜像选择、下载与安装由 `mash-app` 实现。

## Decisions

### 1. 以 R2 发布步骤的成功结果触发独立 job

在 `.github/workflows/assets-release.yml` 的 `release` job 输出已正式发布并生成补丁的目标版本。仅当 `Publish verified release` 成功且 release context 的 `patch` 存在时输出该值。每个启用的渠道以独立 job 消费此输出，与 `writeback` 并列。渠道失败在自己的 job 和 Actions summary 中标注。整个 run 可能因此显示失败，summary 同时给出渠道名、R2 已发布的版本和补跑入口。

首个 Gitee 渠道以一个可复用的 workflow 提供 `workflow_call` 和 `workflow_dispatch`。手动入口接收正整数 `target_version`，例如 `24`，限制在 `main` 运行。每个渠道按渠道名与目标版本设置并发组，自动同步和手动补跑共用该组，其他渠道可以并行。自动发布沿用现有发布流程的并发组。为同步设置有限超时，避免长期占用该 run。

将上传直接放进发布 job 会使 Gitee 故障影响发布 job 结果，也会把 Gitee 凭证引入私有数据所在的 runner。独立 job 可沿用当前回写的依赖关系，并只接收公开的目标版本。

### 2. 从公开入口确认发布资格并取原包

建议从客户端使用的 R2 公开根地址 `https://mash.xiaotongx.com/mash/assets/` 读取 `latest.json`、其指向的正式清单和 `manifests/manifest-v<to>.json`。确认 `latest.json` 的版本和清单路径相符，目标版本清单的 `latest` 等于输入版本。目标版本清单中须有唯一一条 `to` 等于输入版本的记录，其 `from`、`to`、`file`、`size` 和 `sha256` 须与当前正式清单中的补丁条目一致。路径只接受 `patches/v<from>-to-v<to>.zip`，版本对来自清单，允许 `from` 与 `to` 相差多个版本。

版本化清单和 ZIP 会在切换 `latest.json` 之前写入。通过正式清单确认同一补丁，可排除上传了一半或跳过的发布。读取公开入口同时确认原包确实可供客户端访问。自动同步与手动补跑都可直接读取同一 R2 原包，省去 runner 之间传递构建产物，也避免为补跑增加私有或 R2 写入凭证。

从该固定路径下载原包到临时文件，复用 `scripts/assets_release/r2.py` 的 `verify_file` 核对完整性。渠道上传直接读取已校验的临时文件，任务结束时清理临时文件。渠道唯一可上传的载荷为这份 ZIP。

### 3. 用小接口隔离镜像渠道

共享同步流程接收一个渠道实现。接口包含三个操作，分别是按正式补丁版本对生成公开 URL、查询目标文件是否明确存在或缺失、缺失时上传已校验的原始 ZIP。查询保持只读，鉴权失败或远端状态不明时返回错误。渠道负责凭证和远端写入规则，并在上传遇到并发写入或响应不确定时重新检查远端状态。共享流程负责正式发布资格、源文件校验、是否上传的判断、匿名回读与大小和 SHA-256 校验，以及复用、冲突和失败的规则。

已有目标文件时，匿名回读确认一致即复用，确认字节不符则报告冲突。匿名请求失败、返回登录页或验证码时报告公开回读失败。上传后使用同样的公开回读校验，对短暂的可见性延迟允许有限次重试。同步任务保留远端已有文件供排查。

各渠道入口显式传入自己的实现，启用的渠道由 workflow 调用决定。首期仅接入 Gitee，采用直接调用实现。新增渠道时实现这三个操作，再添加自己的 workflow 调用和凭证。移除 Gitee 时撤下它的自动调用和手动入口，并可删除其实现与凭证配置，R2 取包校验及其他渠道的同步照常运行。用一个内存测试替身验证共享流程可以脱离 Gitee 运行。

### 4. Gitee 实现负责 Release 协议和凭证

Gitee 实现负责 `assets-v<to>` 标签与固定附件 URL。通过 Gitee OpenAPI 按标签查找 Release，并按精确文件名查询附件。确认缺失后才创建 Release 或上传附件。对新标签使用目标仓库的 `main` 作为发布目标。鉴权失败、限流、未读完的列表以及存在多条同名记录均作为错误处理。

在 `mash-data` 的 GitHub Actions 配置 `GITEE_RELEASE_TOKEN`。令牌所属账户需要在 `xiaotongx/mash-app` 中创建 Release 和上传附件的权限。通过同步 job 的 Secret 注入，只发给 Gitee API。R2 下载和 Gitee 匿名回读请求均不携带令牌，Actions 日志和 summary 仅显示版本、公开地址和结果。

## Risks / Trade-offs

- R2 的公开 `latest.json` 有短时缓存。刚发布时可对公开入口有限重试，仍无法确认正式链时停止同步并提示按版本补跑。
- Gitee 接受上传后，公开路由可能暂未可用。完整回读确认后才计为成功。重跑会复用已存在且校验一致的附件。
- Gitee 的附件体积、仓库总容量和访问限制会使镜像同步失败。按目标版本记录失败原因，保留已有附件及主发布结果。

## Migration Plan

1. 配置 GitHub Actions Secret 并启用同步 workflow。记录 Secret 所在环境和手动入口。
2. 选取交付该功能的 Mash 版本对应的内置 `assets-manifest.json`，以 `assetsVersion` 和 `manualImport.patches` 确认需要的连续链。当前已核对的客户端目标为 v24，首批手动入口依次输入 `19`、`20`、`21`、`22`、`23` 和 `24`，每次等待结果后再提交下一段。
3. 探索阶段已从 R2 公开入口逐段校验这六个原包，合计 35,346,219 字节。Gitee 的历史测试附件 `mirror-test-a6b0faa0/v21-to-v22.zip` 匿名回读与原包一致，当次检查的六个正式地址均返回 404。首次真实同步后逐段核对正式地址，并复跑一次已存在的目标确认幂等。
4. 需要暂停 Gitee 时停用它的手动入口和自动调用，保留已公开的附件。后续恢复时按所需目标版本补齐。永久移除时同步清理对应实现和凭证配置。
