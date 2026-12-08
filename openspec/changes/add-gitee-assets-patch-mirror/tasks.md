# Tasks

## 1. 已发布原包的读取与校验

- [x] 1.1 实现按正整数目标版本读取 R2 正式发布链和版本化清单，匹配唯一目标补丁及 `from`、`to`、路径、大小和 SHA-256。测试旧目标版本、版本号跳跃、仅存在于版本化清单的未发布对象、缺失或出现歧义的记录。
- [x] 1.2 通过 R2 S3 API 读取正式原 ZIP 并复用现有完整性校验。测试源 ZIP 读取失败、大小或 SHA-256 不符时没有镜像写入，上传实现接收的文件与源包逐字节一致。

## 2. 共享同步流程与 Gitee 实现

- [x] 2.1 定义渠道的公开 URL、查询和上传接口，实现共享流程的匿名回读、大小和 SHA-256 校验、重跑复用与冲突处理。用渠道和 HTTP 测试替身验证内容一致、内容冲突、网络或回读失败、可见性延迟及匿名请求无凭证。共享测试无需加载 Gitee 实现。
- [x] 2.2 实现 Gitee 的 Release 查找与创建、精确附件查询、上传和固定地址。测试首次创建、Release 已存在但附件缺失、同一版本重跑、已有同名冲突和不确定写入结果。断言冲突时没有覆盖、删除或重复上传。

## 3. Actions 接入与维护入口

- [x] 3.1 在 R2 发布验证成功且本次有补丁时传递目标版本，由独立 Gitee job 接收。测试正式发布触发、仅构建跳过、发布失败跳过、首次 base 跳过、base 带补丁只同步补丁，以及 Gitee job 失败或移除 Gitee 调用时 private 回写仍按现有条件运行。
- [x] 3.2 实现 `main` 上按 `target_version` 手动补跑的 Gitee workflow，复用同步逻辑和同渠道同版本并发组，仅在该同步 job 使用 Gitee 凭证。验证手动入口不启动构建、R2 发布或私有仓库回写。更新 `docs/pipelines.md`，记录 `GITEE_RELEASE_TOKEN` 权限、补跑、首批链、停用渠道和故障排查。

## 4. 联合验证与首批补传

- [x] 4.1 运行管线测试和 workflow 检查，核对工作流触发与同步脚本的输入输出一致。记录本地测试、Actions 实际运行和公开地址回读各自的结果。
- [ ] 4.2 按交付版本的 `mash-app` 内置清单确认首批连续链。当前基线为 v18 到 v24，依次同步目标 `19` 至 `24`。在 Actions 凭证可用时验证逐段从公开 Gitee 地址下载的大小及 SHA-256，复跑一个目标验证复用，再检查一次自动发布任务的实际结果。记录尚未完成的验证及具体原因。

## 验证记录

- 2026-12-08，本地 Python 3.13 管线测试 72 项通过。actionlint 1.7.12 检查两份发布和同步 workflow 通过。
- 用新脚本读取并验证了 R2 公开的 v18 到 v24 六段补丁，逐段匹配正式清单和客户端内置清单的大小及 SHA-256。Gitee 历史测试附件 `mirror-test-a6b0faa0/v21-to-v22.zip` 匿名回读校验通过，六个约定正式地址均返回 HTTP 404。
- 已确认 GitHub 仓库配置了 `GITEE_RELEASE_TOKEN`。同步 workflow 合入 `main` 后，可验证首批正式补传、线上重跑复用和自动发布后触发。
- 2026-12-08，合并提交 `e6cc08f` 上的 Gitee workflow 已启用。核对了 Mash v0.37.0 的内置清单，v18 到 v24 的六段记录与 R2 正式清单一致。匿名下载六个 R2 原包，大小和 SHA-256 全部通过；六个 Gitee 正式地址均返回 HTTP 404。
- [目标 v19 的 Actions 运行](https://github.com/ZaiZheTingDun/mash-data/actions/runs/48051543128) 首次执行和重跑均在读取 `mash.xiaotongx.com/mash/assets/latest.json` 时收到 HTTP 403，未进入 Gitee 上传。Cloudflare Security Events 在 12:37:31 和 12:38:14（CET）记录了同一主机、路径和时间的 `Bot Fight Mode` / `Managed Challenge`。
- 首批正式补传和线上复用待配置 `assets-gitee-sync` 的 R2 只读凭证并部署 S3 API 读取后验证。PR #20 合并后尚无正式 R2 发布运行，自动同步和私有仓库回写的联合结果也待验证。
