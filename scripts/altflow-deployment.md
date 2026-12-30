# Agent 镜像保留和构建缓存

## 上传入口和构建规格

Agent 的 Nginx HTTPS `server` 块必须设置 `client_max_body_size 20m;`，与 Go 和 Agent 的文件上传上限一致。Dev ECS 的配置文件是 `/etc/nginx/conf.d/harness-dev.conf`。修改后先执行 `nginx -t`，再执行 `systemctl reload nginx`；等待新 worker 接管后验证。不配置时 Nginx 默认的 1 MiB 上限会在文件到达 Agent 前返回 413。

云效 `harness-dev` 使用 `instanceType: LARGE_4C8G`。在线流水线和仓库 YAML 保持一致，避免同步配置时恢复成其他计费规格。

## 镜像保留

`deploy-altflow-agent.sh` 在新容器通过健康检查后，清理同一个 Agent 镜像仓库中未被容器引用的旧版本。保留当前镜像和上一个已验证的镜像，以不可变镜像 ID 记录在 `/var/lib/altflow/.agent-healthy-images`。重复部署当前版本不会轮换回滚版本；发布失败不触发清理。其他仓库、数据卷、运行库和构建缓存不参与清理。

部署期间需要容纳新镜像下载的临时空间。镜像仍被其他容器引用时会额外保留，因此本规则限制发布历史的累积，不是磁盘硬配额。ACR 远端历史版本的保留策略与 ECS 本机清理独立。

运行 `bash scripts/test-deploy-image-retention.sh` 使用真实本机 Docker 验证当前版本、回滚版本、停止容器引用和其他仓库均被保留，且未使用的旧标签被删除。测试只创建和清理自己的临时资源。

## 发布失败回滚

新容器在约 15 分钟内未通过健康检查（或 `docker run` 失败）时，`deploy-altflow-agent.sh` 先停止并移除失败的容器，再用 `.agent-healthy-images` 中与新镜像不同的最近一个已验证镜像（先取当前，再取上一个，且本机镜像仍存在）按完全相同的 `docker run` 参数重新启动，并对它做同样的健康检查。回滚容器健康后设置 `--restart unless-stopped`，状态文件记录的当前镜像与实际运行一致；失败的新镜像不会被记为健康。无论回滚是否成功，本次发布都以非零状态退出。

- 回滚成功：输出“新版本未通过健康检查，已回滚到上一个镜像”。
- 没有可用的上一个镜像（首次部署、状态文件为空、镜像已被清理）：保持原有行为，服务保持停止，输出明确说明。
- 回滚也未通过健康检查：停止容器，输出“回滚到上一个镜像也未通过健康检查”，需要人工处理。

镜像清理始终保留状态文件中的当前和上一个镜像，所以回滚用的镜像不会被清理；失败发布不触发清理。回滚只切换镜像，不回退入口脚本已对数据目录做的改动（种子数据、向量重建、技能库导入、创作技能发布），旧版本代码能否读取这些数据需要发布方自行确认。

`AGENT_HEALTH_CHECK_ATTEMPTS`（默认 450）和 `AGENT_HEALTH_CHECK_INTERVAL`（默认 2 秒）可缩短健康检查等待，仅用于测试。运行 `bash scripts/test-deploy-rollback.sh` 用假 `docker` 和 `flock` 验证健康发布、回滚成功、无上一个镜像、回滚也失败等场景，不需要真实 Docker 或服务器。

## 云效 DEV 构建与发布

云效 5423072 的在线 YAML 与 .yunxiao/altflow-agent.yml 需要同步保存。发布分支须包含 scripts/build-flow-agent.sh。该脚本从同一 Git 提交生成运行代码、依赖、内容和导入程序四个指纹，使用 ACR 的 flow-runtime-<指纹> 复用运行镜像。只改 skills 或 knowledge/library 时重新生成内容包并保留提交对应的镜像标签，无需重新打包服务。

构建准备先从当前提交导出干净源码，应用 `.dockerignore`，再使用 Turbo 2.11.10 实际裁剪 `@internal/altflow`。`scripts/flow-build-inputs.mjs` 将结果整理为 `.flow-build/inputs/deps`、`runtime`、`content` 三份输入目录。依赖与运行指纹对这些目录的路径、权限、链接目标和正文计算，Dockerfile.flow 只复制对应目录，不再对整个仓库扣除少数路径。根目录开发工具、其他 Dockerfile、未参与应用依赖闭包的工作区源码不再导致重建。

依赖输入保留裁剪后的清单、锁文件、框架实现和 Docker 显式使用的脚本、配置、迁移；纯测试文件、变更日志和开发检查配置从依赖交付目录移除。导出的测试辅助入口、技能和运行时 Markdown 保留，不整体排除 test-utils 或 Markdown。`scripts/flow-deps-manifest.mjs` 统一移除依赖清单的 `test` 和全部 `test:*` 命令，规范化 JSON。应用原始清单、README、docs 和其他实际复制的运行文件参与运行层指纹。知识库与应用 skills 通过独立内容包发布，不进入运行层；发布包也直接来自同一内容输入目录。

依赖指纹未命中时，云效原生 DockerBuildPushACREE 构建 flow-deps-release，包含生产依赖、字体和由 Mastra CLI 模板生成的服务入口。运行层以 COPY --link 叠加应用输入，启动时通过 tsx 加载 TypeScript。构建准备保存本次指纹，finalize 使用同一记录发布标签。镜像查询只有明确返回 manifest 不存在才进入重建；鉴权失败立即停止，其他查询错误最多尝试三次，持续失败停止，不再伪装成缓存未命中。

调整构建目录和指纹算法后，首次部署需要构建一次新基础镜像；此后按输入复用。云效在线 YAML 无需修改，既有步骤仍从所选提交运行构建脚本。Jenkins DEV 使用独立的 `scripts/jenkins-agent-dev-keys.sh` 保留其 Dockerfile 对应的原范围规则，避免误用云效准备目录；本次没有改变 Jenkins 镜像构建口径。

运行 `bash scripts/test-flow-agent.sh`，使用真实 Git、Turbo 裁剪和本地 Docker Registry 检查新增、修改、删除、中文路径、文档、运行时 Markdown、导出测试辅助模块，以及镜像命中、缺失、鉴权与临时故障。需要 Docker 可用和 registry:2 镜像；未安装 Turbo 时通过 npx 固定版本执行。

DEV 使用共享 PostgreSQL。每次通过独立制品交付部署脚本、提交时间、版本、校验清单、知识库与技能。ECS 在发布锁内核对提交号、文件校验和、构建序号和提交时间。上次成功记录位于 /apps/altflow/.flow-release。镜像 ID、运行指纹、环境文件摘要和健康状态均匹配才跳过重启。切换镜像仍执行 Trace 预检。启动期每 2 秒探测健康状态，健康后恢复 20 秒间隔（Docker Engine 25+）。各环节耗时写入流水线日志，最近一次成功记录见 /apps/altflow/.flow-timing。旧提交应在最新 altflow 上做回退提交后重新发布。

只有当前健康容器与上次成功记录一致、环境未变、上次内容目录仍在且 .flow-published 中的内容和导入程序指纹匹配时才跳过导入。导入程序指纹覆盖基础镜像、发布脚本及其存储、向量和技能模块；增加本地依赖时同步更新 flow_keys 与测试。首次升级或导入中断后会重新发布。原地恢复或清空数据库后，在下一次发布前移除 /apps/altflow/.flow-published 或给部署脚本设置 ALTFLOW_FORCE_CONTENT_PUBLISH=1，强制重导。

发布以只读挂载传入 ALTFLOW_CONTENT_DIR，成功后以 ALTFLOW_CONTENT_MANAGED=1 启动，避免再导入。失败时尝试从上次成功的内容包重新导入；原导入器按条更新，不会自动撤销仅在失败版本中新建的条目，需核查共享库。没有发布包的 Jenkins 与本地启动沿用原流程。

## workspace 编译被终止时的排查

### Agent 容器仅构建运行代码

`ALTFLOW_AGENT_RUNTIME_BUILD=1` 同时选择 Agent 专用构建图。`build-deps.mjs` 从应用清单读取直接 workspace 服务依赖，调用明确的 `<package>#build` 任务，以及 `mastra#build:agent`。不要混用普通 `build` 和包级任务：Turbo 会把选择范围合并，让完整 CLI 的 `build` 再次进入任务图。

`mastra#build:agent` 只打包现有 CLI 的 `build()` 实现，输出到独立的 `dist-agent/agent-build.js`，不执行完整 CLI 的 Studio/Factory 资源复制与管理命令元数据生成。`start-built.mjs` 在同一模式下调用这个入口，继续使用原有服务打包、静态资源处理和 `.mastra/output` 启动逻辑。普通 CLI 构建及 Studio 开发入口不变。

构建器通过独立的 dotenv 工具读取环境开关，避免间接加载项目初始化和云平台登录模块。依赖构建完成后，镜像在没有临时 pnpm store 挂载的独立步骤执行 `node packages/cli/dist-agent/agent-build.js --check`，实际加载打包入口及其依赖，不执行应用构建，也不需要模型凭证。缺失运行文件会在此步骤直接失败，而不是等到应用打包时才暴露。

Hono 的 `build` 显式依赖 Core、Server 和类型构建工具；测试任务仍依赖完整测试依赖。测试专用的 MCP 页面组件不再通过 `^build` 带入 Agent 镜像。只有 CLI 侧排除 `playground-ui` 无法切断这条间接路径。

运行 `node --test apps/altflow/scripts/agent-build.test.mjs` 验证真实 Turbo 任务图：Agent 服务及其打包入口齐全，Studio、Factory、MCP 页面组件和 UI 类型检查均不存在，普通 Studio 模式仍包含完整 CLI 与 UI。此验证不执行编译，也不需要模型或 OSS 凭证。镜像能否成功启动仍需构建镜像并通过健康检查。

`Dockerfile.flow` 在依赖编译前执行这组回归检查，防止后续依赖变化重新引入 UI 编译。云效 YAML 显式选择 `runtime` 镜像阶段；构建模式由 Dockerfile 设置，无需再增加流水线环境变量。流水线步骤名中的“构建范围校验”指这组检查，不代表完整应用测试。`dist-agent` 与普通 `dist` 一样排除在 Docker 构建上下文之外，避免本机产物进入镜像；CLI 的 `clean` 会清理两种产物。

最终运行镜像还会以服务账号直接导入 `application-log.ts`，验证生产依赖裁剪后的模块解析。Trace 维护脚本会加载该模块，所以它使用的 `hono` 必须声明为运行依赖；开发环境安装成功或应用打包成功都不能代替这项检查。

`Dockerfile.flow` 在 workspace 阶段设置 `ALTFLOW_AGENT_RUNTIME_BUILD=1`。此模式跳过共享类型构建器的声明编译、声明内联和导入校验，也关闭 Editor 及内部工具包的声明输出、CommonJS 声明兼容文件生成、发布 JS 字符扫描和浏览器入口检查。JS 编译、运行时 JSON/静态资源复制、Agent 应用打包和容器健康检查仍然执行。`.d.ts` 是给 TypeScript 开发者使用的声明，并非 Node 服务执行的代码；这个模式仅用于运行镜像，不可用于发布 SDK 或执行依赖完整声明的类型检查。

独立 `test` 阶段已从 Flow Dockerfile 删除（此前最终镜像也没有依赖它），流水线仅标示实际执行的构建范围校验和镜像构建。没有添加跳过不存在的 size/exports/files 校验的命令；打包器的大小统计和包的 `exports`/`files` 元数据继续保留。

`@internal/external-types` 的独立 `build` 任务也必须跳过 API Extractor：它读取 `build:lib` 生成的 `dist/index.d.ts`，仅关闭声明生成而继续执行 Extractor 会因文件不存在失败。其 `scripts/build.mjs` 在运行镜像模式下直接退出成功，普通构建仍执行本地 API Extractor；脚本和 Extractor 配置均纳入任务缓存输入。`@internal/ai-sdk-v4` 的 `finalize-build.ts` 同样在该模式下跳过声明复制、内联和导出修复，保留前面的两个 JS 构建步骤。

Agent Browser、Stagehand 和 Discord/Slack/Teams/Telegram 渠道包也支持运行镜像模式，在被依赖时关闭 tsdown 内置声明生成。Discord 和 Teams 的声明复制脚本也跳过，避免读取没有生成的 `dist/index.d.ts`；这些包被选中时仍构建其 JS 入口。实际构建范围以应用依赖生成的任务图为准。常规 SDK 构建不受这个开关影响。

Turbo 的 `globalEnv` 包含此开关，使其传入子任务并参与缓存键计算，避免运行镜像与完整类型构建混用缓存。普通包构建不设置开关时仍生成和检查声明。首次切换此模式会重建受影响层；后续按输入复用缓存。去掉声明编译会减少资源消耗，但并不保证 2C4G 能容纳所有 JS 打包或依赖安装峰值。

`@mastra/core` 的 JS 打包显示 `Build complete` 后，还会运行 `generateTypes()` 生成声明文件。此时显示 `{ code: null }` 表示声明编译子进程被信号终止，不能据此直接判定 OOM。类型构建器现在会打印实际 `signal`，并在失败时输出编译前后的 cgroup 内存计数。若 `SIGKILL` 同时伴随 `memory.events` 的 `oom_kill` 增长，是该容器发生 OOM 的证据；只看到 `SIGKILL` 时仍需结合构建环境或宿主机日志判断。没有这些计数的环境不能依靠本日志排除 OOM。

2C4G 是试运行规格，不保证依赖冷编译峰值能够容纳。Turbo 的 `--concurrency=1` 只限制任务并发，一个构建任务仍可能同时保留打包器和声明编译器进程。若确认内存不足，应提高构建内存，或使用本地 Linux/amd64 预编译依赖镜像方案；缓存优先只减少已有缓存时的重复工作，不能消除首次编译的资源需求。

## 停止等待和内存上限

Agent 收到停止信号时主动断开会话订阅，让正在生成内容的请求继续完成，再关闭存储。会话订阅只接收后续消息，主动断开不会取消后台任务。新订阅在停机阶段返回 503，由客户端重连。

正式 Jenkins 发布不等待长期会话订阅自然断开。Nginx 先摘掉目标副本，新 worker 接管配置后，编排脚本向旧容器发送应用支持的停止信号；应用关闭会话订阅并排空在途请求，客户端重连到另一台副本。`deploy-jenkins-agent-prod.sh` 的 `docker compose stop --timeout` 默认等待 45 秒，可用 `ALTFLOW_PROD_STOP_TIMEOUT` 调整为 31–900 秒，高于应用 30 秒的强制退出上限。

`deploy-altflow-agent.sh` 停旧容器时默认等待 120 秒，可用 `ALTFLOW_AGENT_STOP_TIMEOUT` 调整。追踪库（`data/observability.duckdb`）关闭时要合并日志，等待过短会被强杀在半途，留下下次打不开的日志文件。

容器默认带 `--memory 6g`，可用 `ALTFLOW_AGENT_MEMORY_LIMIT` 调整。超出部分先用宿主机 swap。追踪库合并大日志时的内存用量不受 `ALTFLOW_TRACE_MEMORY_LIMIT` 约束，上限设得过低会让容器在合并时被杀。

## 集中式 Trace

`ALTFLOW_TRACE_STORE=postgres` 使用独立数据库，复用同一 RDS 实例时仍须隔离账号和连接池。发布脚本在停服前用新镜像预检分区、权限与归档前缀；失败保留旧服务。初始化和维护操作见 [运行手册](../apps/altflow/docs/trace-storage-operations.md)。

## 本地 DuckDB 体积与日志合并

追踪库（`data/observability.duckdb`）里，`processor_run`、`skill_action`、`workspace_action` 三类 span 的 input/output 带着完整对话，且存储层每个 span 会把同一份 input 写三遍，是库体积的主要来源。应用现在在导出前把这三类 span 中超过阈值的 input/output 换成一个小对象（含 `truncated: true`、原始字节数 `_originalBytes` 和开头 512 个字符的 `preview`）。模型调用、工具调用、Agent 等其他 span 不受影响。截断只对新写入的 span 生效，存量数据仅在停机维护窗口执行离线整理。

- `ALTFLOW_TRACE_PROCESSOR_PAYLOAD_LIMIT`：截断阈值，单位字节，默认 `8192`。取值不是正整数时回退默认值。

运行期间应用还会定期对追踪库执行普通 `CHECKPOINT`（不是 `FORCE CHECKPOINT`），把日志（WAL）合并回主文件，避免日志只在启动前压缩和备份清理时才合并而持续增长。上一次还没结束时不会重复执行；失败只记一条警告（仅含错误消息），下个周期重试。

- `ALTFLOW_TRACE_CHECKPOINT_MINUTES`：合并间隔，单位分钟，默认 `5`。设为 `0` 关闭；取值非法时回退默认值。

## 共享 PostgreSQL

ECS 的 `/apps/altflow/.env` 配置 `ALTFLOW_DATABASE_URL`（旧名 `ALTFLOW_CONTENT_DATABASE_URL` 同样有效）后，线程、记忆、skill、知识库、向量和各自写的状态库都在 PostgreSQL，容器启动不再各自播种。连接串带密码，只写在服务器 `.env`，不进云效、镜像或仓库。RDS 白名单需包含这台 ECS 的内网 IP。

`deploy-altflow-agent.sh` 需要发布内容时，在停止旧容器前用目标镜像执行 `node --import tsx scripts/publish-content.mjs`（`--entrypoint node`，不触发容器入口脚本），把发布包或镜像里的 skill 与知识库写入库。正式 Jenkins 的发布容器分配 2 GiB 内存和 1.5 GiB Node 堆上限，避免内容导入模块在默认 256 MiB 堆上退出。发布失败则中止，旧容器保持运行。未配置 PostgreSQL 地址时跳过这一步。

云效只更新内容时也从对应提交的制品发布。不要直接用旧镜像内置的内容重新导入共享库。

旧的 OSS 内容包发布和定时拉取已移除。云数据库是技能和知识库的共享来源；运行实例直接读取已发布版本，不再配置 `ALTFLOW_CONTENT_PREFIX` 或 `ALTFLOW_CONTENT_SYNC_MINUTES`。用户文件和备份继续使用各自的 OSS 存储。

### 一次性迁移旧数据

先带 PostgreSQL 配置部署并让服务启动一次（建表），再把旧的本地 SQLite 数据复制进库。脚本幂等，已存在的行保留并计为冲突；先加 `--dry-run` 看各表行数：

```bash
docker run --rm --network host --user 1000:1000 --entrypoint node --env-file /apps/altflow/.env \
  --volume /var/lib/altflow:/var/lib/altflow:ro <镜像> --import tsx scripts/migrate-to-postgres.mjs --from /var/lib/altflow
```

迁移完成前不要让新旧副本同时接流量：旧副本写本地文件，新副本写 PostgreSQL。

`bash scripts/test-deploy-rollback.sh` 覆盖共享库发布成功、发布失败（旧容器不被停止）和未配置共享库三种情况。

## 持久化应用日志

集中模式下，日志与调用追踪均从 Trace 专用 PostgreSQL 库查询，已释放的 Span 正文按需从 OSS 回读。本地模式下，日志页读取 `/var/lib/altflow/data/observability.duckdb` 的 `log_events`，调用追踪读取同一数据库的 `span_events`。该目录挂载在容器外，替换容器不会删除历史记录。`docker logs altflow-agent` 只包含当前容器的标准输出，不能用它判断历史日志是否存在。

## Studio 静态部署

Studio 由 `/studio/` 提供，与 Agent 同域名，只允许公司出口 IP 访问。Agent 运行镜像不含 Studio，两者独立发布；更新 Studio 不需要重启 Agent。

`packages/playground/dist` 里的 `index.html` 是模板，含 `%%MASTRA_*%%` 占位符，平时由 Mastra 服务启动时填充。直接托管会因服务地址无效而打不开。先用脚本填好再上传：

```bash
node scripts/prepare-studio-dist.mjs <packages/playground/dist> studio-build/harness-dev
rsync -a --delete studio-build/harness-dev/ <ecs>:/var/www/altflow-studio/studio/
```

脚本默认域名 `harness-dev.altflow.cn`、基础路径 `/studio`，可作为第三、四个参数覆盖。仍有未替换的占位符时脚本报错退出。`studio-build/` 不入库。

构建 `playground` 要先编译 30 多个依赖包，内存占用高。在 16 GB 本机构建前先确认 swap，同一时间只运行这一个构建；2C4G 的云效构建机不够用。

`/etc/nginx/conf.d/harness-dev.conf` 的 443 `server` 块里，在 `location /` 之前：

```nginx
location ^~ /studio/ {
    allow <公司出口IP>;
    deny all;
    alias /var/www/altflow-studio/studio/;
    try_files $uri $uri/ /studio/index.html;
}
```

修改前备份，`nginx -t` 通过后 `systemctl reload nginx`。出口 IP 变化时只改 `allow` 一行。

Studio 里 admin 可以只读打开创作会话详情（`altflow-auth.ts` 对 admin 的 GET/HEAD 放行 `free:fc_` 路径，并跳过资源归属绑定）；其他角色和写操作仍被拒绝。该规则随 Agent 发布生效。

## 数据库变更

AltFlow 自有业务表的 PostgreSQL 脚本统一位于根目录 `migrations/`。部署前按该目录 README 核对目标连接与 schema，人工执行缺失增量并读回验证。Mastra 存储适配器的内置迁移继续使用原有机制。
