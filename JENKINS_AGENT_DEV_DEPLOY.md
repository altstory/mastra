# Jenkins Agent Dev 增量部署

本方案只切换 `Jenkinsfile.dev`。Prod 继续使用 `Jenkinsfile.prod`、原来的
`Dockerfile.jenkins.dev` 和两份 Prod 部署脚本。Codeup 的 YAML、`Dockerfile.flow`、
构建与部署脚本不修改。新增的构建和部署入口均为 Bash。

## 文件与入口

| 文件                                               | 作用                                                                         |
| -------------------------------------------------- | ---------------------------------------------------------------------------- |
| `Jenkinsfile.dev`                                  | 检出分支，限制 builder 资源，调用增量构建，传输发布包，部署 Dev              |
| `Dockerfile.jenkins.dev.incremental`               | 沿用后端裁剪，构建生产依赖和通用服务入口，最后叠加业务源码                   |
| `scripts/build-jenkins-agent-dev.sh`               | 只读复用 `build-flow-agent.sh` 的指纹规则，管理 Jenkins 专用镜像并生成发布包 |
| `scripts/deploy-jenkins-agent-dev.sh`              | 只读复用健康检查、内容发布和镜像保留函数，管理 Dev 专用发布状态              |
| `scripts/prepare-jenkins-agent-dev.cjs`            | 原有后端依赖清单及 Turbo 裁剪审计，本次不修改                                |
| `scripts/fetch-jenkins-agent-dev-dependencies.cjs` | 原有 pnpm 下载缓存和离线快照，本次不修改                                     |

构建脚本依赖最新 `altflow` 中已有的 `apps/altflow/scripts/build-flow-runtime.mjs`。
它生成 Mastra 服务入口，生产依赖单独打包，业务 TypeScript 在启动时通过 `tsx` 加载。
不执行原先完整应用分析与 workspace 打包，不构建 Studio 前端，也不再向构建传入模型凭据。
应用运行时的凭据仍来自 ECS 原有环境文件。

## 构建与缓存

1. 检出 `BRANCH`，默认 `altflow`，校验提交与工作区一致。
2. 计算依赖、运行代码、内容和内容发布程序指纹，增加 Jenkins 增量构建版本隔离。
3. 依赖镜像存在时直接复用；不存在时执行后端裁剪、冻结离线安装、框架编译和生产依赖打包。
4. 运行镜像存在时复用；不存在时通过 `COPY --link` 叠加业务源码。
5. 固定运行镜像 digest，生成提交标签；仅 `altflow` 更新 `jenkins-dev-latest`。
6. 生成包含内容、部署脚本、提交时间、指纹、镜像 digest 和校验清单的发布包。

| 标签（位于现有 `altflow-agent` 仓库） | 用途                                              |
| ------------------------------------- | ------------------------------------------------- |
| `jenkins-dev-deps-v2-<指纹>`          | 完成的生产依赖、框架和服务入口镜像                |
| `jenkins-dev-runtime-v2-<指纹>`       | 可复用的完整运行镜像                              |
| `jenkins-dev-deps-cache-v2`           | 仅依赖镜像重建时导出的中间缓存                    |
| `jenkins-dev-<提交>`                  | 本次提交对应镜像，ECS 实际使用发布包固定的 digest |
| `jenkins-dev-latest`                  | `altflow` 分支最近成功构建的镜像                  |

不写入 Codeup 的 `flow-*` / `dev-latest` 标签，也不写入 Prod 的 `harness-prod` 仓库。
仅明确的 manifest 不存在视为缓存未命中；认证、限流或网络错误会中止构建。

本地继续使用 `altflow-agent-dev-builder`、`$HOME/.cache/altflow-agent-dev-buildx`，
以及 builder 状态卷中的 pnpm/Turbo 缓存。客户端配置目录不是包下载目录。
构建完成后停止 builder，保留状态卷；Job 的 `deleteDir()` 不清理这些缓存。
依赖重建时仍使用原下载缓存与快照，日常源码更新不导出完整中间缓存。

依赖指纹沿用 Codeup 的保守范围，包含框架实现和大部分仓库文件，不只包含锁文件。
修改 Jenkins 文件可能同时使 Codeup 指纹失效一次；本方案不修改其范围规则。
远端依赖镜像的构建口径包含 Jenkins 专用版本，不能直接使用 Codeup 的依赖镜像。
ACR 历史标签清理由仓库保留策略另行管理，ECS 清理不删除远端标签或 builder 缓存。

## 资源与分支

- 复用现有 `altflow-prod-builder` 节点；Dev/Prod 共用 builder，节点执行器保持 1。
- BuildKit 内存 5120 MiB，内存与 Swap 合计 6144 MiB；每次启动核对实际限制。
- 框架构建 Node 堆上限 3072 MiB，Turbo 与安装并发保持 1。
- 原完整应用打包阶段已移除，不再需要修改共享 workspace 打包器的并发。
- 总超时保持 90 分钟，Dev 部署阶段保持 25 分钟。
- 非 `altflow` 分支仅构建并归档发布包；`altflow` 才部署 Dev。
- 保留 Git、ACR 和 `altflow-agent-dev-ssh` 凭据；不再需要构建用模型凭据绑定。

资源限制可使过载构建失败，但不能保证 4C8G 在所有依赖变更下都能完成构建。

## Dev 部署

发布包通过 SSH/SCP 传输到随机临时目录。ACR 登录配置仅写入该临时目录，结束时删除；
保留 SSH 严格主机密钥校验和现有 ECS 环境、持久化目录。

部署与 Codeup 共用 `.agent-deploy.lock`，避免同时更新同一容器。切换期间仍应选择一条流水线触发发布；两者的版本台账独立，不提供跨流水线的统一发布顺序。Jenkins 单独记录：

- 应用目录 `.jenkins-dev-release`：最近成功的提交、时间、镜像 ID、配置与内容指纹。
- 应用目录 `.jenkins-dev-published`：最近成功的内容发布凭据；发布开始前移除。
- 应用目录 `.jenkins-dev-content/<指纹>`：可供发布程序只读挂载的内容包。
- 应用目录 `.jenkins-dev-timing`：最近成功部署各阶段耗时。
- 持久化目录 `.agent-healthy-images`：与现有部署共用的当前、上一个健康镜像 ID。
- 持久化目录 `.jenkins-dev-images`：Jenkins 按 digest 拉取的镜像台账，用于清理没有标签的旧镜像。
- 持久化目录 `.jenkins-dev-launchers`：按镜像 ID 保存的旧版回滚启动入口。

发布前核对提交、校验和、内容目录、镜像 digest、运行指纹和环境配置。旧于最近成功提交
的发布会被拒绝，代码回退应在当前分支创建新回退提交。

| 变化                                       | 行为                                                 |
| ------------------------------------------ | ---------------------------------------------------- |
| 代码、配置和内容均未变，状态可信且容器健康 | 不拉镜像、不导入内容、不重启                         |
| 只有知识库或技能变化                       | 从独立包导入，保留健康容器                           |
| 只有业务代码变化                           | 更新容器；内容与发布程序指纹不变且记录有效时跳过导入 |
| 内容发布程序或依赖变化                     | 重新发布内容并按运行指纹更新容器                     |
| 环境或容器资源参数变化                     | 重新应用配置并更新容器                               |

首次接入、Codeup 曾替换容器、发布中断或状态缺失时，保守执行发布。恢复或清空共享数据库
后，应移除 `.jenkins-dev-published`；也可给部署脚本设置 `ALTFLOW_FORCE_CONTENT_PUBLISH=1`。

Trace 预检与内容发布均在停旧容器之前执行；失败保持旧容器及成功台账。
新容器失败时保存日志，尝试回滚健康镜像。回滚前从旧镜像自身生成只跳过内容发布的启动
副本，以只读挂载使用，保留该版本其余启动与信号处理；不支持的旧入口在停止服务前报错。
旧容器健康时，恢复候选始终是发布前镜像，包括新旧镜像 ID 相同的配置更新。
需要切换时，先把旧容器的镜像 ID、实际环境、资源限制、重启策略和数据挂载保存到私有
临时配置快照，再拉取、校验新镜像。正常发布不提前创建恢复容器。
旧容器仍在时直接复制其启动入口并用 Bash/awk 做精确替换，不为准备入口启动辅助容器。
切换失败后，才通过本机 Docker Unix socket 按旧配置创建并启动恢复容器，恢复时不再
读取已经修改的 `.env`。这一步复用旧镜像中的 Node，不要求宿主机安装 Python 或 jq。
含环境凭据的原始 inspect 文件不输出、不归档，在部署结束时删除。
停止、删除、启动、设置重启策略及成功台账落盘前的失败，共用 EXIT/信号恢复出口。
保存配置或校验旧入口失败则中止切换，保留旧服务；发布成功后记录成功版本并清理镜像。
失败恢复过程保留私有诊断，本次 Jenkins 任务仍报告失败；残留的未运行恢复容器尝试删除。
Docker daemon 不可用或恢复容器也不健康时，只能保留诊断并报错，需要人工恢复。
共享内容不自动回退：导入按条写入，可能已部分生效，失败后需人工核对内容兼容性。

同形检查：Codeup 的 `deploy-altflow-agent.sh` 仍保留原来的镜像候选选择及停止/删除路径，
本次按流水线隔离要求不修改；Prod 使用独立 Compose 恢复逻辑，也不接入这次 Dev 改动。

健康后清理本机同仓库中未使用的旧镜像，保留当前、上一健康镜像和所有容器引用。
失败不清理镜像。内容包和回滚入口目前保留以供诊断，不做全局 Docker prune。
失败日志留在持久化目录的 `.jenkins-dev-diagnostic.*`，每个日志在退出时截取末尾 256 KiB，
仅部署用户可读；内容可能含敏感信息，不要原样粘贴。历史诊断目录需定期人工清理。

## 验证与上线顺序

在具备 Node 24、Git、Bash、pnpm 11.21.0、Turbo 2.11.10 和 yaml 的隔离环境执行：

```sh
node --test --test-concurrency=1 scripts/prepare-jenkins-agent-dev.test.cjs scripts/jenkins-agent-dev-cache.test.cjs scripts/jenkins-agent-dev-resources.test.cjs scripts/jenkins-agent-dev-incremental.test.cjs
bash -n scripts/build-jenkins-agent-dev.sh
bash -n scripts/deploy-jenkins-agent-dev.sh
```

新增回归经过真实 Git 提交、构建脚本、发布包校验及部署状态文件；仅 Docker Engine 边界模拟。
它们不证明真实镜像内依赖完整、接口可用或资源峰值符合预算。

本次还使用本地真实 Docker 创建并启动临时恢复容器，核对镜像、环境、内存、Swap、CPU、
重启策略及原数据卷的保留；该验证不替代 Agent 镜像的实际启动和接口验收。

先用独立测试分支构建，查看依赖/运行命中日志与归档的 `build-summary.txt`；再完成真实镜像
启动、健康接口、Agent/工具加载和内容发布验证。分别记录冷构建、业务更新、内容更新和
无变化发布的耗时、下载量、RSS、Swap 与节点连通性。确认后合入 `altflow`，再由 Dev Job 部署。
Prod 的流水线和构建入口保持原引用，后续单独验收增量构建接入。
