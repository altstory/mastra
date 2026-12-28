# Harness Prod Jenkins 发布

独立入口为 `Jenkinsfile.prod`，默认构建 `altflow`，也可通过 `BRANCH` 指定其他合法分支。本次新增文件不改变 Dev、Codeup 或应用代码；不会自动提交、触发 Job 或发布线上服务。

## 复用范围

| 内容         | Prod 行为                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| 构建节点     | `altflow-prod-builder`，与 Dev 同一台；用户已确认执行器数量为 **1**，必须保持这个设置                                       |
| 后端构建     | 使用独立 `Dockerfile.jenkins.prod.incremental` 和构建脚本；复用 Dev 的后端裁剪与编译实现，不新增前端构建                    |
| BuildKit     | 同一 `altflow-agent-dev-builder`，同一 `$HOME/.cache/altflow-agent-dev-buildx`                                              |
| 本地缓存     | 同一 BuildKit 持久卷；pnpm/Turbo cache mount ID 与 Dev 相同，顺序复用本机构建缓存                                           |
| ACR 构建缓存 | 可覆盖的 `harness-deps` 仓库，Prod 专用标签 `jenkins-prod-build-cache-v1`（依赖）和 `jenkins-prod-runtime-cache-v1`（应用） |
| 依赖基础镜像 | 同样保存在 `harness-deps`，标签为 `jenkins-prod-deps-v1-*`，运行构建通过 `PROD_DEPS_IMAGE` 引用                             |
| 资源限制     | 沿用 builder 5 GiB 内存、最多 1 GiB Swap，以及原 Dockerfile 的 Node 堆与编译/打包并发限制                                   |
| 部署方式     | Prod 专用 Compose 滚动更新；不调用 Dev 的 docker-run 部署脚本                                                               |

`disableConcurrentBuilds()` 仅限制同一个 Job。Dev 与 Prod 共用 builder、配置目录和缓存，依靠节点 **1 个执行器**避免两个 Job 同时运行或互相停止 builder。不要把执行器改成多个后直接并行运行这两个 Job。

每次先运行原后端裁剪与范围检查，只导出 `out/json` 的实际依赖清单和锁文件。依赖指纹以该清单确定后端 workspace 范围，再加入这些 workspace 的源码、Prod Dockerfile、裁剪与下载脚本、应用 `build-deps.mjs`、根 Turbo/TypeScript 配置和 Dockerfile 显式使用的公共文件，生成 `jenkins-prod-deps-v1-*` 标签。缺少根、应用清单或后端 workspace 时直接失败，不用空集合计算缓存键。

文档站、未选中的前端和其他 workspace、独立 Dev/Codeup 构建文件不进入依赖源码指纹；如果它们的改动确实改变了裁剪清单或锁文件，仍会使缓存失效。普通应用源码和知识库内容修改不需要重复安装并编译相同的后端依赖；新增 import 导致保留依赖变化、后端 workspace 源码或 Prod 构建输入变化时会重新构建依赖。

依赖镜像命中后跳过 workspace 依赖安装与编译，仍运行原 Agent 的应用分析、打包和 `pnpm deploy --prod`，保留串行 workspace 打包、重复文件硬链接去重，以及原启动入口和目录布局。同一提交重试才直接复用最终运行镜像；新提交的 revision 和知识库、skill 内容不会沿用旧镜像。构建脚本没有引用本分支缺少的 `build-flow-runtime.mjs`，也没有迁入 Dev/Codeup 新的源码运行方案。

首次构建需要推送包含构建工具和 workspace 依赖的 Prod 中间镜像，可能比旧流程更慢；后续才受益。应用分析、打包、镜像导出上传和 ECS 滚动更新仍可能占用明显时间，不保证达到新版 Dev/Codeup 的源码覆盖构建耗时。查看 `Prod 后端依赖层命中`、`CACHED`、pnpm reused/downloaded 和 Turbo 日志确认实际复用。

## Jenkins Job 与凭据

新建 Pipeline Job，SCM 指向 Harness 仓库，读取含这些新文件的 `altflow` 分支，脚本路径填写 **`Jenkinsfile.prod`**。

首次使用 `codex/harness-prod-pipeline` 分支测试时，Job 的 SCM 分支填写 `*/codex/harness-prod-pipeline`，构建参数 `BRANCH` 同样填写 `codex/harness-prod-pipeline`。SCM 分支用于读取 Jenkinsfile，`BRANCH` 用于检出构建源码；两处都必须指向包含 Prod 文件的分支。当前没有仅构建模式，构建成功后会发布到两台 Prod ECS；ACR 目标仍是 `harness-prod:latest`。

| 凭据 ID                          | 用途                                                                        |
| -------------------------------- | --------------------------------------------------------------------------- |
| `codeup-dev-readonly`            | 沿用 Codeup 源码读取权限                                                    |
| `aliyun-acr-push`                | 沿用 ACR 拉取/推送权限；需对 `harness-prod` 和 `harness-deps` 都有权限      |
| `altflow-agent-modelhub-api-key` | 沿用构建所需的 BuildKit secret                                              |
| `altflow-prod-deploy-ssh`        | 跳板与两台 ECS 的 SSH 私钥，用户名应为具有所需权限的部署用户（当前为 root） |

构建机需要 Bash、jq、Docker/buildx、Git、OpenSSH。不会安装 Python，也不会在流水线宿主机执行 pnpm install。Prod 脚本的 Node 测试由维护者在提交前运行，不要求构建机额外安装 Node；原 Dockerfile 的 Dev 构建测试仍在镜像构建内执行。两台 ECS 已只读确认具备 jq、flock、curl、ss 等所需工具。

SSH 链路是 **Jenkins builder → jump → harness-ecs1/2**。本地电脑的 SSH alias 不会自动传到构建机。构建机 Jenkins Agent 用户的 `$HOME/.ssh/config` 需配置以下别名，地址由运维填写：

```sshconfig
Host jump
    HostName <BASTION_ADDRESS>
Host harness-ecs1
    HostName <ECS1_PRIVATE_ADDRESS>
Host harness-ecs2
    HostName <ECS2_PRIVATE_ADDRESS>
```

需事先核对三台主机的 SSH 指纹并写入构建机该用户的 `known_hosts`。脚本保持严格主机密钥校验，用 Jenkins 私钥同时认证 jump 与目标；不复制私钥到跳板、不启用 agent forwarding。若跳板与目标不接受同一凭据，需要先调整认证设计。

## 镜像标签

目标为 `altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-prod:latest`。

覆盖 `latest` 前，将原 `latest` 归档为 `history-<UTC时间>-<BUILD_NUMBER>`。第一次仓库没有 `latest` 时直接构建；网络/权限导致无法确认旧镜像时停止，不当成空仓库。`harness-prod` 只写入应用镜像的运行指纹标签 `jenkins-prod-runtime-v1-*`、提交标签 `jenkins-prod-<SHA>`、`latest` 和历史标签；依赖基础镜像 `jenkins-prod-deps-v1-*` 写入 `harness-deps`。最新构建通过后再更新 `latest`。

构建脚本通过 `docker buildx imagetools inspect` 查询本次运行指纹标签并校验 digest，写入 `prod-release-image.txt`；随后四个副本都使用这个固定的 `harness-prod@sha256:...`。已有提交标签必须与该 digest 一致，否则中止发布。构建失败不部署，部署失败时 `latest` 也可能已经指向失败的新版本，不能把它理解为“最后健康版本”。

ACR 不可变版本策略对 `latest` 有例外，允许覆盖；历史标签使用唯一名称，避免覆盖已有不可变标签。参见 [阿里云不可变镜像版本说明](https://www.alibabacloud.com/help/en/acr/user-guide/turn-on-immutable-image-version)。

固定的 BuildKit 缓存标签和可复用依赖基础镜像都放在镜像版本为“可覆盖”的 `harness-deps` 仓库。Prod 使用两个固定缓存标签和按指纹命名的依赖标签，不更新 Dev/Codeup 标签；最终应用镜像仍位于 `harness-prod`。脚本同时查询、推送和引用新仓库中的依赖镜像，不回退查询旧仓库。

迁移只影响后续构建去向，不会自动搬运或删除 `harness-prod` 中已经存在的依赖标签。首次使用新依赖引用时可能重新构建、上传一次，已有本机及 registry 构建缓存仍可使用；确认新仓库中的依赖镜像可用后，旧依赖标签由运维按实际引用人工清理。本次不执行任何远端清理。

## 已核对的 Compose 与滚动过程

2026-12-22 只读核对两台 ECS：Compose 项目均为 `altflow`，基础文件均为 `/apps/altflow/compose.yaml`；两个服务共享 `.env`，各使用独立数据目录。

| 服务      | 容器              | 健康端口 | 宿主数据目录                 | 内存 / 总内存加 Swap |
| --------- | ----------------- | -------- | ---------------------------- | -------------------- |
| `agent-1` | `altflow-agent`   | 4111     | `/var/lib/altflow`           | 3 GiB / 3 GiB        |
| `agent-2` | `altflow-agent-2` | 4112     | `/var/lib/altflow-replica-2` | 3 GiB / 3 GiB        |

Nginx 的 `/etc/nginx/sites-enabled/harness.altflow.cn` 中，`harness_agent_backend` 指向本机上述两个端口。脚本解析该链接的真实路径并保留其权限；不会修改其他 upstream。

首次发布前还需确认 ALB 后端流量进入上述 Nginx 监听端口。本次只读检查证明 ECS 上的 Nginx 配置，尚未核对 ALB 实时后端端口；如果 ALB 或其他调用方直连 4111/4112，本机 Nginx 摘流不能覆盖这些直连流量，不能据此直接发布。

1. 两台先预检：Compose 与运行镜像匹配、两个副本健康、归属/端口/目录/3 GiB 限制符合约定、upstream 未被摘流、Docker 数据盘至少有 3 GiB 可用空间。空间阈值只作发布前检查，不保证任意镜像都能容纳。
2. 两台记录旧镜像 ID 与可拉取的 RepoDigest，验证旧 manifest 在 ACR 中仍存在，再拉取同一个新版本 digest。没有可验证的旧 digest、仓库不可达或启动器不兼容时，在摘流前中止。临时 Docker 认证目录只用于本次发布，结束后删除。
3. 先按 **ECS1 agent-1 → ECS1 agent-2 → ECS2 agent-1 → ECS2 agent-2** 确认旧副本均有隔离内容发布的只读启动器。首次接管时逐个摘流、使用原镜像 digest 重建并验活；已有正确挂载的副本只检查、不重建。全部旧副本均完成后，只在 ECS1 用新镜像执行一次 `scripts/publish-content.mjs`；采用 Compose 已解析的实际环境，以 512 MiB 内存（不额外使用 Swap）、1 CPU 上限运行。同一会话禁止再次发布。
4. 每个副本先在本机 Nginx 标记 `down`、`nginx -t`、reload。等待该端口现有 TCP 连接结束，默认最多 180 秒；含 keepalive/SSE，超时恢复流量并停止，不强行切断连接。
5. 内容发布成功后，以相同四副本顺序，通过 `/apps/altflow/compose.override.yaml` 覆盖该服务的 image，并追加 Prod 启动器的只读挂载，执行 `docker compose ... up -d --no-deps --no-build --pull never --force-recreate <service>`。基础 Compose、`.env`、现有数据目录、资源限制和健康检查保留。内容发布失败时停止，不把任何副本切换到新镜像；首次接管已成功启用的旧版启动器覆盖保留。
6. 同时确认容器运行状态、Docker healthy、镜像 ID 与对应端口 `/health` 成功，最多等待 1200 秒。通过后恢复原 upstream，再继续下一个副本。
7. 四个副本全部完成，再对两台验活，最后执行两台本地镜像清理。

`compose.override.yaml` 使用 JSON 内容（合法 YAML），由本脚本管理，Compose 默认发现文件也会加载它。人工显式指定 `-f compose.yaml` 时**必须同时指定 `-f compose.override.yaml`**，否则会忽略新镜像。发现已有非本流水线 override 或其他自动加载的 override 时拒绝覆盖。

Prod 部署阶段为 180 分钟，总 Job 为 300 分钟，为逐副本启动、拉取与失败回滚留时间；Dev 既有的 25 分钟超时保持原样。

## 失败与恢复

普通启动/健康失败会把**当前副本**恢复到先前镜像对应的固定 RepoDigest；首次迁移允许来自原 `altflow-agent` 仓库，后续通常来自 `harness-prod`。恢复健康后才回流。Compose 保存可从 ACR 拉取的 digest，不产生仅本机存在的回滚标签。后续副本不再更新，已经成功的副本保留新版本，Jenkins 报失败。需在 ACR 清理策略中保护仍使用及可回滚的 digest，预检不能防止外部操作在发布期间删除镜像。

### 共享内容与副本启动

准备阶段通过镜像自带的 Node 读取该版本 `start-built.mjs`，只替换其中调用 `scripts/prepare-references.mjs` 的语句，产物保存到 `/apps/altflow/.jenkins-prod/launchers/<image-id>.mjs`，再只读挂载到容器内原启动器路径。正向更新和回滚均使用对应镜像自己的启动器，其余凭据初始化、启动及信号转发逻辑保留。生成容器隔离网络，限制 128 MiB 内存；无法识别启动器结构时直接中止，不猜测如何兼容。这同时兼容不认识新环境开关的既有旧镜像，应用源码、Dev 与 Codeup 路径不变。

预检要求共享 PostgreSQL 配置非空、本机两个服务指向相同内容数据库、Compose 与运行容器的相关配置一致，以及现有默认入口/工作目录符合约定。内容发布独立执行；本流水线重建的副本及其回滚版本启动时均跳过再次发布。Compose 的镜像与只读启动器挂载应一起保留，禁止只复制 image 字段。`launchers` 文件仍被 Compose 引用时不能删除。

共享内容采用**发布后保留新内容**的策略：容器回滚不自动回退知识库、skill 活跃版本、数据库或运行时数据，防止回滚一个副本时影响其他已更新副本。发布内容必须兼容滚动期间仍运行的旧版本；若需要回退共享内容，先核对四个副本并由运维统一处理，不能让某个副本自行重新播种旧内容。内容发布脚本不提供跨知识库与 skill 的事务保证，发布失败可能已有部分写入；重跑 Job 前需检查诊断与共享内容状态。本脚本不执行数据库迁移。

首次接管会先滚动重建仍使用原启动器的旧副本；在此步骤完成前不发布新共享内容。若其中任一步失败，本次共享内容尚未发布，流水线停止。后续发布会检查并复用已有启动器挂载，避免重复执行首次接管的容器重建。

本机 `flock` 防止同一时刻执行多条发布命令；`.jenkins-prod/session.json` 保留跨 SSH 调用的发布归属，`.jenkins-prod/pending.*` 保存当前副本的镜像、override 与 Nginx 恢复资料。

### 失败诊断

Jenkins 编排入口对必填字段、SSH/ACR 用户名、发布编号、应用 digest、私钥路径、部署脚本可读性和远端临时目录校验输出明确提示，例如 `Prod 部署入口校验失败：ACR_USERNAME 含控制字符，请检查 ACR 凭据的 Username（不能含换行等控制字符）。`；不输出用户名、密码、私钥路径或远端返回值。ACR 用户名不再使用 ASCII 字符白名单，允许中文、加号等字符，采用 POSIX Shell 单引号转义原样传给远端 Docker；是否可登录由 ACR 校验。空值和控制字符仍会在本地拒绝，其余字段校验保持不变。全部入口参数通过后才输出“开始跳板 SSH 预检”，用于区分本地校验与连接阶段。

ECS 脚本的早期校验也分别报告 `action`、`release`、`image`、`service`、健康/摘流超时、必要命令和应用/Nginx 配置字段。工作目录建立之前的错误只写入 Jenkins 控制台，不依赖尚未创建的诊断目录；不通过 `set -x` 或输出环境变量定位凭据问题。

回滚重建容器之前，读取失败容器最近 200 行日志和必要状态（镜像、运行/健康状态、退出码、OOM 标记），不保存完整 inspect 或环境配置。命令 stderr、内容发布输出和容器日志采用流式尾部截取，每个文件最多 64 KiB。

诊断持久保存在 `/apps/altflow/.jenkins-prod/diagnostics/<action>-<service或host>/`。目录权限 0700、文件 0600，仅部署用户可读；配置中的环境值、其 JSON 转义形式、Bearer 和 URL 用户信息在落盘前替换。脱敏失败时不复制原始日志；Jenkins 只输出动作、服务、退出码、恢复状态和目录位置。各动作/副本使用固定槽位，后续同类失败覆盖旧记录；同一发布的重复校验失败若没有新的命令错误或容器日志，则保留已有诊断，避免用空记录覆盖根因。文件数量和体积有界，临时工作目录清理不会删除这些记录。不要把诊断目录直接公开或整体上传 Jenkins。

如果回滚失败、断电/强杀或 Nginx 被其他操作并发修改，可能保留摘流副本和 `pending.json`，下次发布会拒绝盲目继续。运维应先检查对应副本和本机流量；使用 `pending.json` 的 `old_id` 与 `pending.override` 恢复单个服务，等原镜像健康后再恢复 `pending.nginx`、校验/reload Nginx。**不要不看状态直接删除 pending 或覆盖期间的人工作业。** 确认恢复完成后再删除 pending 文件，并用同一 release/image 的 `abort` 结束会话；具体命令应根据现场发布编号与镜像填写。

## 镜像清理边界

ECS 台账为 `/apps/altflow/.jenkins-prod/images.json`。全部发布成功后保留当前、上一健康版本，以及**所有容器（含停止容器）引用**的镜像。只处理已登记的历史镜像 ID；支持清理 latest 移动留下的无标签镜像，不执行全局 `image prune`，不清理卷、运行时数据或构建缓存。

同一镜像若还有其他仓库引用，会被保护；首次部署前未登记的历史垃圾也不会批量删除。因此“保留两版”指本流水线管理的健康版本，不保证机器上总共只有两张镜像。重复发布同一镜像不会挤掉上一健康版本。中途失败只释放会话、不清理镜像；清理失败会保留台账并报错，线上已健康副本继续运行。

ACR 的 `history-*` 标签用于归档旧 latest，**本脚本不自动删除远端历史标签**。如需远端保留数量，应另行配置 ACR 清理策略，并保护当前和回滚版本；不能把 Docker 登录凭据当成具有删除镜像权限的阿里云 OpenAPI 凭据。Prod BuildKit registry cache 和 `jenkins-prod-deps-v1-*` 都位于 `harness-deps`，不应纳入 ECS 本地镜像清理。本次没有增加 ACR 远端历史标签自动删除。

## 本地验证

使用 Bash、Node、jq，执行：

```bash
bash -n scripts/build-jenkins-agent-prod-image.sh
bash -n scripts/deploy-jenkins-agent-prod.sh
bash -n scripts/rollout-jenkins-agent-prod.sh
node --test --test-concurrency=1 scripts/jenkins-agent-prod-image.test.cjs
node --test --test-concurrency=1 scripts/jenkins-agent-prod.test.cjs
```

Windows 可通过 `ALTFLOW_BASH_BIN` 指向 Git Bash、`ALTFLOW_PROD_JQ_BIN` 指向本机 jq.exe。测试运行真实 Shell/jq 和文件读写，仅模拟本地不可用的 Docker、Nginx、SSH/系统边界；不连接 ECS、不启动容器。测试不能替代首次真实 Jenkins 构建、ALB/Nginx 请求观察和生产发布验证。

## 同形扫查

本次为 L3 部署配置修复。检查命令：

```bash
rg -n 'rollback_ref=.*rollback-|image tag.*rollback|command\.error|prepare-references|publish_shared_content' \
  scripts apps/altflow -g 'deploy*.sh' -g 'rollout*.sh' -g 'start-*.mjs'
```

- Prod 的本地回滚标签写法已移除；`command.error` 改为有界采集，并持久保留脱敏后的失败记录。
- `start-built.mjs` 仍含原始内容发布调用：Prod 用对应镜像的只读启动副本绕过该调用；Dev/Codeup 保持原路径，未在本次修改。
- `start-local.mjs` 是本地开发启动路径，不属于 Prod 发布；保留原行为。
- `deploy-altflow-agent.sh` 的独立内容发布动作保留；其启动路径与 Prod 本次的隔离方案不同，按不改变 Dev/Codeup 的要求未一并调整。

Prod 构建缓存修复同属 L3。执行 `rg -n 'jenkins-prod-(build|runtime)-cache|prod_inputs|flow_inputs' scripts Jenkinsfile.prod` 核对：两个可变缓存引用均已迁到 `harness-deps`；Prod 只保留一份 `prod_inputs`，按实际裁剪的后端 workspace 取源码。独立 Dev/Codeup 构建入口未改；Prod 复用的裁剪、下载和公共编译脚本仍作为必要输入保留在指纹中。

依赖镜像去向及校验提示修复同属 L3。执行 `rg -n 'deps_image=|validation_error|\|\| exit 2' scripts -g '*jenkins*.sh'` 核对：Prod 依赖镜像引用已指向 `harness-deps`；编排入口和 ECS 脚本的同类静默退出点均补上固定字段提示。未修改 Dev/Codeup 文件，也未调整四副本滚动顺序、内容发布或回滚逻辑。
