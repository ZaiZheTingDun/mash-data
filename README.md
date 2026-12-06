# mash-data

为 Mash 提供的 FGO 数据处理工具：从 Atlas Academy 获取日服（JP）、国服（CN）和繁体字服（TW）数据，生成从者战斗形态、概念礼装及客户端资源，并提供数据检查和资源打包工具。

本仓库公开工具源码、测试和文档。运行时使用的数据、图片、更新游标和生成结果放在独立的数据目录中，由 `MASH_DATA_ROOT` 指定。维护者使用私有仓库 `mash-data-private` 管理这些内容；参与代码开发无需访问该仓库。

仓库中的 GitHub Actions 用于自动更新、构建和发布**官方 Mash 数据包**，由项目维护者运行。官方数据保存在 `mash-data-private`，发布产物上传至官方 Cloudflare R2 存储。

## 功能

- 根据 Atlas 数据版本和 Changes 日志更新从者与概念礼装详情，保存 raw、生成精简数据并补齐缺失图片。
- 从 各服活动索引生成可发布的活动目录。
- 保存 各服活动道具数据，按图片文件名下载共用素材、积分、加成道具及骰子等图标。
- 生成 各服从者战斗形态，收集技能切换依赖，汇总客户端所需 JSON。
- 检查形态技能的来源与元数据，生成目标选择、选项选择等分析报告。
- 构建基础资源包、增量补丁和离线导入包，并通过现有脚本上传至 Cloudflare R2。

## 官方 Mash 数据包的自动化构建与发布

现有 Actions 将官方数据维护分为两条独立流程：

| Action | 用途 |
| --- | --- |
| [Update private data](.github/workflows/data-update.yml) | 拉取官方 private 仓库，自动更新 Atlas 数据、客户端资源和 state，记录本次更改并提交回 private；最终按资源类型列出新增、修改和删除数量 |
| [Release private assets](.github/workflows/assets-release.yml) | 基于官方 private 分支的最新提交，自动递增版本号、校验并构建数据包；启用发布时上传官方 R2、更新发布入口，成功后将 manifest 和版本号提交回 private |

数据更新每天北京时间 22:00 自动触发，也可由维护者从 `main` 手动运行。数据包发布由维护者从 `main` 手动触发。发布 Action 在 runner 中自动递增版本号，正式发布成功后将新版本写回 private 的 `assets/version.json`，无需手动升版。默认只构建校验，勾选 `publish` 后执行正式发布。

发布 Action 选择 `base` 时，已有线上版本会同时构建新基础包和本次增量 patch，并保留历史 patch 链；首次发布只构建基础包。

流程说明及官方发布环境的配置见 [官方 Mash 数据包构建与发布](docs/pipelines.md)。下面的快速开始面向工具源码开发和本地运行，代码开发无需配置官方发布凭据。

## 快速开始

### 环境要求

| 工具 | 用途 |
| --- | --- |
| Node.js 24 或更高版本 | 运行 TypeScript 工具 |
| pnpm 12 | 安装根工作区与 verification 依赖 |
| npm | 按独立锁文件安装 mash-atlasacademy 依赖 |
| Python 3 与 Pillow | 校验图像、构建资源包和运行管线测试 |
| Bash、AWS CLI | 上传 R2；构建增量补丁也需要 AWS CLI |

### 安装与本地检查

```bash
git clone https://github.com/ZaiZheTingDun/mash-data.git
cd mash-data
pnpm install --frozen-lockfile
npm --prefix mash-atlasacademy ci
python3 -m pip install -r scripts/requirements-pipeline.txt
```

两步依赖安装都需要执行：根工作区包含 `verification`，`mash-atlasacademy` 使用自己的 `package-lock.json`。

以下检查使用源码或临时测试数据，无需配置数据目录，也不需要私有仓库：

```bash
npm run typecheck:scripts
npm --prefix mash-atlasacademy run typecheck
npm --prefix verification run typecheck
npm --prefix mash-atlasacademy test
npm run verify:catalogs
python3 -m unittest discover -s scripts/tests -v
```

`npm --prefix mash-atlasacademy run build` 可检查编译产物，输出位于该模块的 `dist/`。源码入口可直接运行，无需先编译。

### 配置数据目录

执行真实数据的下载、生成、检查或打包前，准备自己有权使用的数据目录，并设置环境变量。下面的路径仅为示例：

```bash
export MASH_DATA_ROOT=/absolute/path/to/mash-data-private
```

PowerShell：

```powershell
$env:MASH_DATA_ROOT = 'C:\path\to\mash-data-private'
```

推荐使用绝对路径。程序不会自动回退到代码仓库目录；部分入口还会检查数据根目录下是否存在 `assets/`。

数据目录的主要内容如下，具体输入取决于运行的命令：

```text
数据根目录/
├── assets/                  # Atlas 缓存、图片、汇总及发布版本配置
│   └── catalogs/            # 客户端汇总 JSON，随 assets-json 打包
├── state/
│   └── atlas-data-version.json
├── verification/
│   └── result/              # 生成的分析报告
└── dist/                    # 资源包构建输出
```

完整流程面向已有完整数据目录的维护者，需要缓存、原始 JSON 和资源等输入。仅创建空 `assets/` 不足以运行所有步骤。本仓库不附带完整生产数据集；可先运行独立下载命令，了解其输出，参见 [Atlas 数据工具](mash-atlasacademy/README.md)。

从旧目录迁移时，将原 `mash-atlasacademy/data-version.json` 保留内容移到数据目录的 `state/atlas-data-version.json`。程序只读取新位置；缺少有效游标时会重新刷新对应地区的从者 JSON。礼装使用独立的 `state/atlas-ce-data-version.json`；旧 basic 礼装缓存将在首次运行 `start:ces` 时重新获取为完整 raw，详见 [概念礼装数据](docs/craft-essences.md)。

## 日常使用

以下命令均在代码仓库根目录执行，数据命令需先设置 `MASH_DATA_ROOT`。

```bash
npm start
```

完整流程依次下载从者和礼装、下载技能切换依赖、生成汇总并补齐活动道具图标、更新各服指令纹章，再检查形态和生成报告。

| 命令 | 用途 |
| --- | --- |
| `npm run atlas:start` | 仅下载从者与礼装 |
| `npm run data:atlas` | 更新 Atlas 数据、生成汇总、检查形态并生成报告 |
| `npm run verify:variants` | 检查真实数据中 各服形态的技能来源、名称和图标元数据 |
| `npm run verification:generate` | 生成四类分析报告 |
| `npm run catalogs:generate-servants` | 生成 `assets/catalogs/servants.json` |
| `npm run catalogs:generate` | 生成从者、各服形态、礼装、活动和道具汇总 |
| `npm run atlas:combine-events` | 从本地 各服活动索引生成活动目录 |
| `npm run atlas:download-event-items` | 刷新各服活动道具数据并补齐共用图标，见 [活动数据](docs/events.md) |
| `npm run atlas:download-command-codes` | 更新各服指令纹章目录及原始 PNG |
| `npm run assets:offline-base` | 构建供手动导入的离线资源包 |

所有客户端汇总统一放在 `assets/catalogs/`，包内路径为 `catalogs/<文件名>`，包括 `servants.json`、`servants_variants.json`、`servants_variants_cn.json`、`servants_variants_tw.json`、`craft_essences.json`、`events.json`、`event_items.json` 和 `command-codes-{jp,cn,tw}.json`。基础包、增量补丁、离线包及资源状态清单均包含这些文件。App 应从当前资源目录的 `catalogs/` 读取汇总，按需读取 `servants/`、`ces/` 等详情。

`npm run catalogs:generate` 从现有从者详情、礼装 raw 和活动索引重建汇总，并刷新活动道具元数据；无需预先存在 `assets/catalogs/` 或汇总 JSON。道具元数据需要访问 Atlas Academy，已有非空图标会复用。完整流程 `npm start` 先更新源数据，再执行此命令；生成结果保持每条记录一行。

指令纹章使用 Atlas 对应服务器的目录、名称和图片。图标按 Atlas 内部 ID 保存到 `assets/icons/command-codes/<region>/<id>.png`，精简目录仅保留 `id`、`collectionNo` 和 `name`。每服完成下载与校验后才替换该服目录和图标，成功替换时会移除上游已删除的图标。

`data:atlas` 在全部汇总生成后读取 `assets/catalogs/` 生成报告。下载、汇总和检查可以单独执行，但需满足各步骤的输入要求。`verify:all` 是报告生成命令的别名，并不运行所有测试。

更新策略见 [数据获取与缓存](docs/data-fetch-strategy.md)，完整打包与上传说明见 [资源构建与部署](docs/deployment.md)。

## 项目结构与文档

| 目录或文档 | 内容 |
| --- | --- |
| [mash-atlasacademy/](mash-atlasacademy/README.md) | Atlas 下载、缓存、战斗形态与汇总工具 |
| [verification/](verification/README.md) | 测试、数据完整度检查和分析报告 |
| [scripts/](scripts/) | 客户端资源生成、Python 打包和 Bash 上传入口 |
| [shared/](shared/) | TypeScript 工具共用的数据路径函数 |
| [数据获取与缓存](docs/data-fetch-strategy.md) | 增量更新、游标推进和失败重试行为 |
| [活动目录](docs/events.md) | 活动目录的来源、字段和更新方式 |
| [战斗形态数据格式](mash-atlasacademy/docs/servant-variants.md) | 字段含义、分组规则与运行时技能 |
| [资源构建与部署](docs/deployment.md) | 基础包、补丁、离线包与 R2 上传 |
| [官方 Mash 数据包构建与发布](docs/pipelines.md) | 官方数据更新、数据包自动构建与发布，以及维护者配置 |

TypeScript 的公共配置在根目录 `tsconfig.base.json`，根脚本和各模块的 `tsconfig.json` 在此基础上配置各自入口。

## 参与贡献

欢迎通过 [Issue](https://github.com/ZaiZheTingDun/mash-data/issues) 反馈问题或通过 Pull Request 改进工具与文档。反馈时请提供运行命令、Node.js 版本、预期行为和相关错误日志；数据问题尽量提供最小可复现输入。

提交代码前运行上面的本地检查；修改生成规则时，补充能够体现行为差异的测试，并说明是否使用真实数据验证。真实数据验证依赖自行准备的数据目录。请保留第三方来源说明，避免将生产数据、图片、凭据或生成报告提交到代码仓库。

## 许可证与致谢

项目原创工具代码和原创文档采用 [MIT 许可证](LICENSE)。感谢 [Atlas Academy](https://atlasacademy.io/) 提供数据接口和资源服务。

第三方数据、游戏文本、图片和依赖各自遵循其适用条款；项目的 MIT 许可证不覆盖这些内容。使用或分发生成的数据与资源包前，请阅读 [第三方来源与许可说明](THIRD_PARTY_NOTICES.md)。
