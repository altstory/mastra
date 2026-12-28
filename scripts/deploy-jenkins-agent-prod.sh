#!/usr/bin/env bash
set -Eeuo pipefail
set +x
umask 077

repository=altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-prod
action="${1:?需要 action}" release="${2:?需要 release}" image="${3:?需要固定镜像 digest}" service="${4:-}"
app="${ALTFLOW_PROD_APP_DIR:-/apps/altflow}"
nginx_link="${ALTFLOW_PROD_NGINX_FILE:-/etc/nginx/sites-enabled/harness.altflow.cn}"
health_timeout="${ALTFLOW_PROD_HEALTH_TIMEOUT:-1200}"
drain_timeout="${ALTFLOW_PROD_DRAIN_TIMEOUT:-180}"
# 工作目录尚未建立，不能使用后面的 fail；此处仅报告固定字段名，不回显输入值。
validation_error() {
  printf 'Prod 远端预检失败：%s。\n' "$1" >&2
  exit 2
}
[[ "$release" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]{0,95}$ ]] || validation_error 'release 发布编号格式不符合规则'
[[ "$image" == "$repository"@sha256:* && "${image##*@sha256:}" =~ ^[a-f0-9]{64}$ ]] || validation_error 'image 必须为 Prod 应用仓库的固定 digest'
[[ "$health_timeout" =~ ^[0-9]+$ ]] || validation_error 'ALTFLOW_PROD_HEALTH_TIMEOUT 必须为整数'
[[ "$drain_timeout" =~ ^[0-9]+$ ]] || validation_error 'ALTFLOW_PROD_DRAIN_TIMEOUT 必须为整数'
(( health_timeout >= 1 && health_timeout <= 1800 )) 2>/dev/null || validation_error 'ALTFLOW_PROD_HEALTH_TIMEOUT 超出允许范围'
(( drain_timeout >= 1 && drain_timeout <= 600 )) 2>/dev/null || validation_error 'ALTFLOW_PROD_DRAIN_TIMEOUT 超出允许范围'
case "$action" in preflight|prepare|bootstrap|publish|content-ready|rollout|verify|finalize|abort) ;; *) validation_error 'action 不属于支持的部署动作' ;; esac
[[ -z "$service" || "$service" == agent-1 || "$service" == agent-2 ]] || validation_error 'service 不属于支持的 Compose 服务'
for tool in jq flock curl ss nginx docker readlink; do
  command -v "$tool" >/dev/null || validation_error "required_tool/$tool 命令不可用"
done
test -d "$app" || validation_error 'ALTFLOW_PROD_APP_DIR 应用目录不存在'
nginx_file="$(readlink -f "$nginx_link")" || validation_error 'ALTFLOW_PROD_NGINX_FILE 无法解析 Nginx 配置路径'
test -f "$nginx_file" || validation_error 'ALTFLOW_PROD_NGINX_FILE 配置文件不存在'
state="$app/.jenkins-prod"
base="$app/compose.yaml"
override="$app/compose.override.yaml"
mkdir -p "$state"
chmod 700 "$state"
exec 9> "$state/lock"
flock -n 9 || { printf '其他发布命令正在执行。\n' >&2; exit 1; }
work="$(mktemp -d "$state/work.XXXXXXXX")"
session="$state/session.json"
ledger="$state/images.json"
pending="$state/pending.json"
active=0 changed=0
diagnostic_limit=65536

fail() {
  printf '%s\n' "$*" | tail -c "$diagnostic_limit" > "$work/reason.txt"
  printf '%s\n' "$*" >&2
  return 1
}

# 原始错误只进入有界私有文件；控制台只输出命令名和退出码。
safe() {
  local result=0 collector error_fd
  exec {error_fd}> >(tail -c "$diagnostic_limit" > "$work/command.error")
  collector=$!
  "$@" 2>&"$error_fd" || result=$?
  exec {error_fd}>&-
  wait "$collector" || return 1
  if (( result != 0 )); then
    cp -- "$work/command.error" "$work/last-failure.error"
    printf '外部命令失败（退出码 %s）：%s %s\n' "$result" "$1" "${2:-}" >&2
  fi
  return "$result"
}

compose() {
  local files=(-f "$base")
  if [[ -f "$override" ]]; then files+=(-f "$override"); fi
  safe docker compose --project-directory "$app" -p altflow "${files[@]}" "$@"
}

atomic() {
  local target="$1"
  cat > "$target.tmp" || return 1
  case "$target" in
    *.json|*/compose.override.yaml)
      if ! jq -e . "$target.tmp" >/dev/null; then
        rm -f -- "$target.tmp"
        fail '生成的发布状态不是有效 JSON，原文件保持不变'
        return 1
      fi ;;
  esac
  mv -f -- "$target.tmp" "$target"
}
select_service() {
  case "$1" in
    agent-1) container=altflow-agent; port=4111; runtime=/var/lib/altflow ;;
    agent-2) container=altflow-agent-2; port=4112; runtime=/var/lib/altflow-replica-2 ;;
    *) fail '未知 Compose 服务'; return 1 ;;
  esac
}
inspect_service() {
  select_service "$1" || return 1
  safe docker container inspect "$container" > "$work/container.json" || return 1
  jq -e 'length == 1' "$work/container.json" >/dev/null
}
healthy() {
  local selected="$1" expected_id="${2:-}"
  inspect_service "$selected" || return 1
  jq -e --arg id "$expected_id" '.[0] | .State.Status == "running" and .State.Health.Status == "healthy" and ($id == "" or .Image == $id)' "$work/container.json" >/dev/null || return 1
  safe curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:$port/health" >/dev/null
}
wait_healthy() {
  local selected="$1" expected_id="$2" deadline
  deadline=$(( $(date +%s) + health_timeout ))
  until healthy "$selected" "$expected_id"; do
    (( $(date +%s) < deadline )) || { fail "$selected 健康检查超时（${health_timeout}s）"; return 1; }
    sleep 5
  done
}
validate_upstream() {
  # 只接受已核对的独立 upstream 块；任何一端已 down 都拒绝继续发布。
  awk '
    /^[[:space:]]*upstream[[:space:]]+harness_agent_backend[[:space:]]*\{/ { inside=1; blocks++; next }
    inside && /\}/ { inside=0; next }
    inside && /^[[:space:]]*server[[:space:]]+127\.0\.0\.1:411[12][[:space:]]/ {
      if ($2 == "127.0.0.1:4111") first++;
      if ($2 == "127.0.0.1:4112") second++;
      if ($0 ~ /[[:space:]]down[[:space:]]*;/) down++;
    }
    END { exit !(blocks == 1 && first == 1 && second == 1 && down == 0) }
  ' "$nginx_file" || fail 'Nginx upstream 结构变化、缺少副本或存在摘流副本，需先人工恢复'
}
install_nginx() {
  cp -p -- "$nginx_file" "$work/nginx.install" || return 1
  cat "$1" > "$work/nginx.install" || return 1
  mv -f -- "$work/nginx.install" "$nginx_file" || return 1
  safe nginx -t >/dev/null || return 1
  safe nginx -s reload >/dev/null
}
restore_nginx() {
  if ! cmp -s "$nginx_file" "$state/pending.nginx" && ! cmp -s "$nginx_file" "$state/pending.drained"; then
    fail 'Nginx 在发布期间被其他操作修改，拒绝覆盖；保留 pending.json'
    return 1
  fi
  install_nginx "$state/pending.nginx"
}
owned_session() {
  jq -e --arg release "$release" --arg image "$image" '.release == $release and .image == $image' "$session" >/dev/null || fail '发布会话不匹配，必须先 prepare'
}
remove_pending() { rm -f -- "$pending" "$state/pending.nginx" "$state/pending.drained" "$state/pending.override"; }

rollback() {
  local old_id rollback_ref
  old_id="$(jq -er .old_id "$pending")" || return 1
  if (( changed )); then
    rollback_ref="$(jq -er --arg s "$service" '.before[$s].rollback_ref' "$session")" || return 1
    set_image "$state/pending.override" "$service" "$rollback_ref" "$old_id" || return 1
    compose up -d --no-deps --no-build --pull never --force-recreate "$service" >/dev/null || return 1
    wait_healthy "$service" "$old_id" || return 1
  fi
  restore_nginx || return 1
  remove_pending || return 1
  printf '%s：失败后已恢复原健康镜像/流量，后续副本停止更新。\n' "$service" >&2
}

capture_failure() {
  [[ ! -f "$work/last-failure.error" ]] || cp -- "$work/last-failure.error" "$work/original.error"
  if (( active && changed )); then
    select_service "$service" || return 1
    # 必须在回滚重建容器之前读取失败容器，不保存可能含凭据的完整 inspect。
    docker logs --tail 200 --timestamps "$container" 2>&1 | tail -c "$diagnostic_limit" > "$work/container.log" || return 1
    docker container inspect "$container" 2>/dev/null |
      jq '[.[] | {image:.Image,status:.State.Status,oom_killed:.State.OOMKilled,exit_code:.State.ExitCode,health:.State.Health.Status}]' > "$work/container-state.json"
  fi
}

retain_diagnostics() {
  local result="$1" recovery="$2" destination="$state/diagnostics/$action-${service:-host}" file
  mkdir -p "$destination"
  chmod 700 "$state/diagnostics" "$destination"
  if [[ -f "$destination/summary.json" && ! -s "$work/original.error" && ! -s "$work/container.log" && ! -s "$work/publish.log" ]] &&
    jq -e --arg release "$release" '.release == $release' "$destination/summary.json" >/dev/null; then
    printf '保留本发布已有失败诊断：%s\n' "$destination" >&2
    return 0
  fi
  # 只从本机配置提取替换词，不将配置本身写入诊断目录；解析失败时不复制原始日志。
  [[ -s "$work/compose.json" ]] || printf '{"services":{}}\n' > "$work/compose.json"
  jq -n --rawfile env "$app/.env" --slurpfile config "$work/compose.json" '
    [($env | split("\n")[] | rtrimstr("\r") | select(test("^[A-Za-z_][A-Za-z0-9_]*=")) | capture("^(?<key>[^=]+)=(?<value>.*)$")),
      ($config[0].services[]?.environment // {} | to_entries[] | select(.value | type == "string"))] |
    map(select((.value | length) >= 4 or (.key | test("(?i)token|secret|password|credential|key|url")))) | map(.value) |
    map(., (if startswith("\"") and endswith("\"") then .[1:-1] elif startswith("\u0027") and endswith("\u0027") then .[1:-1] else . end)) | map(select(length > 0)) |
    map(., (tojson | .[1:-1])) | unique | sort_by(length) | reverse
  ' > "$work/redactions.json" || return 1
  for file in reason.txt original.error last-failure.error container.log container-state.json publish.log; do
    if [[ -f "$work/$file" ]]; then
      jq -Rrs --slurpfile secrets "$work/redactions.json" '
        reduce $secrets[0][] as $secret (. ; split($secret) | join("[REDACTED]")) |
        gsub("(?i)bearer [A-Za-z0-9._~+/-]+=*"; "Bearer [REDACTED]") |
        gsub("[a-zA-Z][a-zA-Z0-9+.-]*://[^ /\n]+@"; "[REDACTED-URL]@")
      ' "$work/$file" | tail -c "$diagnostic_limit" > "$destination/$file.tmp" || return 1
      chmod 600 "$destination/$file.tmp"
      mv -f -- "$destination/$file.tmp" "$destination/$file"
    else
      rm -f -- "$destination/$file"
    fi
  done
  jq -n --arg release "$release" --arg action "$action" --arg service "$service" --arg image "$image" \
    --arg recovery "$recovery" --argjson exit_code "$result" \
    '{release:$release,action:$action,service:$service,image:$image,exit_code:$exit_code,recovery:$recovery}' | atomic "$destination/summary.json" || return 1
  printf '发布失败：action=%s service=%s exit=%s recovery=%s；脱敏诊断：%s\n' "$action" "${service:-host}" "$result" "$recovery" "$destination" >&2
}
cleanup() {
  local result=$? recovery=not-needed
  trap - EXIT INT TERM
  if (( result != 0 )); then
    capture_failure || printf '部分失败容器诊断采集失败。\n' >&2
  fi
  if (( active )); then
    trap '' INT TERM
    if rollback; then
      recovery=restored
    else
      recovery=failed
      printf '回滚或流量恢复失败：保留 pending.json，必须人工检查。\n' >&2
      result=1
    fi
  fi
  if (( result != 0 )); then
    retain_diagnostics "$result" "$recovery" || printf '诊断脱敏/保存失败；未输出原始日志。\n' >&2
  fi
  rm -rf -- "$work"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

preflight() {
  test -s "$base" && test -s "$app/.env" || { fail '缺少现有 Compose 或 .env'; return 1; }
  [[ ! -e "$pending" ]] || { fail '存在未完成的摘流/回滚日志 pending.json，需按手册人工恢复'; return 1; }
  if [[ -e "$override" && ! -f "$state/override-owned" ]]; then
    fail '已有非本流水线管理的 compose.override.yaml，拒绝覆盖'
    return 1
  fi
  local alternative
  for alternative in compose.override.yml docker-compose.override.yml docker-compose.override.yaml; do
    [[ ! -e "$app/$alternative" ]] || { fail "发现其他自动加载的 Compose override：$alternative，需先人工核对"; return 1; }
  done
  validate_upstream
  safe nginx -t >/dev/null
  safe ss -Htn state established >/dev/null
  compose config --format json > "$work/compose.json"
  jq -e '
    def database: if (.ALTFLOW_DATABASE_URL // "") != "" then .ALTFLOW_DATABASE_URL else .ALTFLOW_CONTENT_DATABASE_URL // "" end;
    (.services["agent-1"].environment | database) as $first |
    $first != "" and $first == (.services["agent-2"].environment | database)
  ' "$work/compose.json" >/dev/null || { fail '本机两个副本的共享内容数据库不一致'; return 1; }
  local s docker_root free_bytes
  for s in agent-1 agent-2; do
    inspect_service "$s"
    jq -e --arg s "$s" --arg n "$container" --arg p "$port" --arg r "$runtime" --slurpfile c "$work/container.json" '
      .services[$s] as $v | $c[0][0] as $c |
      $v.container_name == $n and $v.image == $c.Config.Image and
      $c.Config.Labels["com.docker.compose.project"] == "altflow" and
      $c.Config.Labels["com.docker.compose.service"] == $s and
      (($v.entrypoint // $c.Config.Entrypoint) == ["/bin/sh","/opt/mastra/scripts/altflow-agent-entrypoint.sh"]) and
      (($v.command // []) | length == 0) and
      $c.Config.Entrypoint == ["/bin/sh","/opt/mastra/scripts/altflow-agent-entrypoint.sh"] and
      $c.Config.WorkingDir == "/opt/mastra/apps/altflow" and
      ((($v.environment.ALTFLOW_DATABASE_URL // "") + ($v.environment.ALTFLOW_CONTENT_DATABASE_URL // "")) | length > 0) and
      (if ($v.environment.ALTFLOW_DATABASE_URL // "") != "" then
        any($c.Config.Env[]; . == "ALTFLOW_DATABASE_URL=" + $v.environment.ALTFLOW_DATABASE_URL)
      else
        any($c.Config.Env[]; . == "ALTFLOW_CONTENT_DATABASE_URL=" + $v.environment.ALTFLOW_CONTENT_DATABASE_URL)
      end) and
      $v.network_mode == "host" and $c.HostConfig.NetworkMode == "host" and
      ($v.mem_limit | tonumber) == 3221225472 and $c.HostConfig.Memory == 3221225472 and
      ($v.memswap_limit | tonumber) == 3221225472 and $c.HostConfig.MemorySwap == 3221225472 and
      ($v.environment.STUDIO_PORT | tostring) == $p and $v.environment.ALTFLOW_RUNTIME_ROOT == "/var/lib/altflow" and
      any($v.volumes[]; .type == "bind" and .source == $r and .target == "/var/lib/altflow") and
      any($c.Mounts[]; .Type == "bind" and .Source == $r and .Destination == "/var/lib/altflow" and .RW == true) and
      ($v.healthcheck.test | join(" ") | contains("http://127.0.0.1:" + $p + "/health")) and
      ($c.Config.Healthcheck.Test | join(" ") | contains("http://127.0.0.1:" + $p + "/health"))
    ' "$work/compose.json" >/dev/null || { fail "$s Compose、端口、目录、归属或 3 GiB 资源契约已变化"; return 1; }
    healthy "$s" || { fail "$s 发布前不健康"; return 1; }
  done
  docker_root="$(safe docker info --format '{{.DockerRootDir}}')"
  test -d "$docker_root"
  free_bytes="$(df -Pk "$docker_root" | awk 'NR == 2 { printf "%.0f", $4 * 1024 }')"
  [[ "$free_bytes" =~ ^[0-9]+$ ]] && (( free_bytes >= 3221225472 )) || { fail 'Docker 数据盘可用空间不足 3 GiB'; return 1; }
}

# 兼容已经在线的旧镜像：从每个镜像自身的启动源码生成仅跳过内容发布的副本。
# 原文件不变，保留该版本其余启动/信号/凭据逻辑；未知源码结构直接中止。
prepare_launcher() {
  local id="$1" destination="$state/launchers/${1#sha256:}.mjs"
  [[ "$id" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  mkdir -p "$state/launchers"
  safe docker run --rm -i --network none --read-only --memory 128m --memory-swap 128m --pids-limit 64 \
    --entrypoint node "$id" --input-type=module > "$work/launcher.mjs" <<'JS'
import { readFileSync } from 'node:fs';
const source = readFileSync('start-built.mjs', 'utf8');
const call = "const prepared = await run(process.execPath, ['scripts/prepare-references.mjs']);";
if (source.split(call).length !== 2) throw new Error('Unsupported Prod startup launcher');
process.stdout.write(source.replace(call, 'const prepared = 0; // 共享内容由 Prod 发布步骤统一写入。'));
JS
  test -s "$work/launcher.mjs" || return 1
  chmod 644 "$work/launcher.mjs"
  mv -f -- "$work/launcher.mjs" "$destination"
}

set_image() {
  local source="$1" selected="$2" ref="$3" id="$4"
  local launcher="$state/launchers/${id#sha256:}.mjs" target=/opt/mastra/apps/altflow/start-built.mjs
  test -s "$launcher" || return 1
  jq --arg s "$selected" --arg ref "$ref" --arg launcher "$launcher" --arg target "$target" '
    .services[$s].image=$ref |
    .services[$s].volumes=((.services[$s].volumes // [] | map(select(.target != $target))) +
      [{type:"bind",source:$launcher,target:$target,read_only:true,bind:{create_host_path:false}}])
  ' "$source" | atomic "$override"
}

rollback_reference() {
  local id="$1" original="$2" candidate
  safe docker image inspect "$id" > "$work/old-image.json" || return 1
  candidate="$(jq -er --arg repo "${original%%[@:]*}" '
    [.[0].RepoDigests[]? | select(test("^altstory-registry\\.cn-beijing\\.cr\\.aliyuncs\\.com/altflow/(harness-prod|altflow-agent)@sha256:[a-f0-9]{64}$"))] |
    sort_by(if startswith($repo+"@") then 0 else 1 end) | .[0] // error("No pullable rollback digest")
  ' "$work/old-image.json")" || return 1
  safe docker image inspect "$candidate" > "$work/rollback-image.json" || return 1
  jq -e --arg id "$id" '.[0].Id == $id' "$work/rollback-image.json" >/dev/null || return 1
  # 提前验证仓库仍有该 manifest；任何权限或网络错误都在摘流之前中止。
  safe docker manifest inspect "$candidate" >/dev/null || return 1
  printf '%s\n' "$candidate"
}
record_owned() {
  local id="$1" ref="$2"
  safe docker image inspect "$id" > "$work/image.json"
  jq --arg id "$id" --arg ref "$ref" --slurpfile img "$work/image.json" '
    .owned[$id] = ((.owned[$id] // []) + [$ref] + ($img[0][0].RepoDigests // []) | unique)
  ' "$ledger" | atomic "$ledger"
}
prepare() {
  [[ ! -e "$session" ]] || { fail '上次发布会话尚未结束，需先核对状态并执行 abort'; return 1; }
  preflight
  [[ -f "$ledger" ]] || printf '{"current":[],"previous":[],"owned":{}}\n' | atomic "$ledger"
  jq -n --arg r "$release" --arg i "$image" '{release:$r,image:$i,before:{},bootstrapped:[],updated:[],content_ready:false,publish_started:false}' | atomic "$session"
  local s old_id old_ref rollback_ref
  for s in agent-1 agent-2; do
    inspect_service "$s"
    old_id="$(jq -er '.[0].Image' "$work/container.json")"
    old_ref="$(jq -er '.[0].Config.Image' "$work/container.json")"
    rollback_ref="$(rollback_reference "$old_id" "$old_ref")"
    prepare_launcher "$old_id"
    jq --arg s "$s" --arg id "$old_id" --arg ref "$old_ref" --arg rollback_ref "$rollback_ref" \
      '.before[$s]={id:$id,ref:$ref,rollback_ref:$rollback_ref}' "$session" | atomic "$session"
    record_owned "$old_id" "$old_ref"
  done
  safe docker image pull "$image" >/dev/null
  safe docker image inspect "$image" > "$work/image.json"
  new_id="$(jq -er '.[0].Id' "$work/image.json")"
  prepare_launcher "$new_id"
  jq --arg id "$new_id" '.new_id=$id' "$session" | atomic "$session"
  record_owned "$new_id" "$image"
  if [[ ! -f "$override" ]]; then
    jq '{services:(.before | with_entries(.value={image:.value.ref}))}' "$session" | atomic "$override"
    printf 'Jenkins Prod image overrides\n' | atomic "$state/override-owned"
  fi
  printf 'prepare：现有副本均健康，固定 digest 已拉取。\n'
}

publish() {
  owned_session
  jq -e '.bootstrapped == ["agent-1","agent-2"] and .updated == [] and .publish_started == false and .content_ready == false' "$session" >/dev/null
  preflight
  # 采用 Compose 已解析的实际环境，避免 env_file 被服务级 environment 覆盖后发布到另一数据库。
  jq -er '.services["agent-1"].environment | to_entries[] |
    if (.value | tostring | test("[\r\n]")) then error("Multiline publisher environment is unsupported")
    else "\(.key)=\(.value // "")" end' "$work/compose.json" > "$work/publisher.env"
  # 先记录尝试，失败或断线后禁止在同一会话悄悄重复发布。
  jq '.publish_started=true' "$session" | atomic "$session"
  local result=0
  safe docker run --rm --network host --user 1000:1000 --memory 512m --memory-swap 512m --cpus 1 --pids-limit 128 \
    --env-file "$work/publisher.env" --entrypoint node "$image" --import tsx scripts/publish-content.mjs \
    | tail -c "$diagnostic_limit" > "$work/publish.log" || result=$?
  (( result == 0 )) || return "$result"
  jq '.content_ready=true' "$session" | atomic "$session"
  printf 'publish：共享知识库与 skill 已发布一次，允许开始滚动更新。\n'
}

content-ready() {
  owned_session
  jq -e '.bootstrapped == ["agent-1","agent-2"] and .updated == [] and .publish_started == false and .content_ready == false' "$session" >/dev/null
  jq '.content_ready=true' "$session" | atomic "$session"
  printf 'content-ready：编排端确认共享内容已在首台 ECS 发布。\n'
}
drain() {
  select_service "$service"
  cmp -s "$nginx_file" "$state/pending.nginx" || { fail 'Nginx 在摘流前变化'; return 1; }
  awk -v p="$port" '
    /^[[:space:]]*upstream[[:space:]]+harness_agent_backend[[:space:]]*\{/ { inside=1 }
    inside && $1 == "server" && $2 == "127.0.0.1:" p { sub(/;/, " down;") }
    { print }
    inside && /\}/ { inside=0 }
  ' "$nginx_file" > "$state/pending.drained"
  install_nginx "$state/pending.drained"
  local deadline connections
  deadline=$(( $(date +%s) + drain_timeout ))
  while true; do
    connections="$(safe ss -Htn state established '(' sport = ":$port" ')')"
    if [[ -z "$connections" ]]; then
      sleep 2
      connections="$(safe ss -Htn state established '(' sport = ":$port" ')')"
      [[ -n "$connections" ]] || return 0
    fi
    (( $(date +%s) < deadline )) || { fail "$service 摘流超时，尚未修改容器"; return 1; }
    sleep 2
  done
}
bootstrap() { rollout; }
rollout() {
  owned_session
  local next old_id new_id phase=updated target_image="$image"
  if [[ "$action" == bootstrap ]]; then
    phase=bootstrapped
    jq -e '.publish_started == false and .content_ready == false and .updated == []' "$session" >/dev/null
  else
    jq -e '.content_ready == true and .bootstrapped == ["agent-1","agent-2"]' "$session" >/dev/null || { fail '旧副本隔离或共享内容发布尚未确认，拒绝更新副本'; return 1; }
  fi
  next="$(jq -er --arg phase "$phase" 'if .[$phase] == [] then "agent-1" elif .[$phase] == ["agent-1"] then "agent-2" else error("invalid order") end' "$session")"
  [[ "$service" == "$next" ]] || { fail '副本更新顺序不匹配'; return 1; }
  preflight
  old_id="$(jq -er --arg s "$service" '.before[$s].id' "$session")"
  new_id="$(jq -er .new_id "$session")"
  if [[ "$action" == bootstrap ]]; then
    new_id="$old_id"
    target_image="$(jq -er --arg s "$service" '.before[$s].rollback_ref' "$session")"
    inspect_service "$service"
    if jq -e --arg source "$state/launchers/${old_id#sha256:}.mjs" '
      any(.[0].Mounts[]; .Type == "bind" and .Source == $source and .Destination == "/opt/mastra/apps/altflow/start-built.mjs" and .RW == false)
    ' "$work/container.json" >/dev/null; then
      jq --arg s "$service" '.bootstrapped += [$s]' "$session" | atomic "$session"
      printf '%s：已有隔离内容发布的启动器，跳过旧镜像重建。\n' "$service"
      return 0
    fi
  fi
  cp -- "$nginx_file" "$state/pending.nginx"
  cp -- "$override" "$state/pending.override"
  jq -n --arg r "$release" --arg s "$service" --arg id "$old_id" '{release:$r,service:$s,old_id:$id}' | atomic "$pending"
  active=1
  drain
  changed=1
  set_image "$override" "$service" "$target_image" "$new_id"
  compose up -d --no-deps --no-build --pull never --force-recreate "$service" >/dev/null
  wait_healthy "$service" "$new_id"
  restore_nginx
  jq --arg s "$service" --arg phase "$phase" '.[$phase] += [$s]' "$session" | atomic "$session"
  remove_pending
  active=0
  printf '%s：固定镜像与健康检查通过，已恢复流量。\n' "$service"
}
verify() {
  owned_session
  [[ ! -e "$pending" ]] || { fail '存在未完成的回滚日志'; return 1; }
  jq -e '.updated == ["agent-1","agent-2"]' "$session" >/dev/null
  validate_upstream
  local new_id s
  new_id="$(jq -er .new_id "$session")"
  for s in agent-1 agent-2; do healthy "$s" "$new_id" || return 1; done
  printf 'verify：本机两个副本均为本次固定镜像，健康且已回流。\n'
}
finalize() {
  verify
  local new_id id tag external
  new_id="$(jq -er .new_id "$session")"
  jq --arg id "$new_id" --slurpfile s "$session" '
    .previous = (if .current != [] and .current != [$id] then .current elif .previous != [] then .previous
      else [$s[0].before[].id | select(. != $id)] | unique end) | .current=[$id]
  ' "$ledger" | atomic "$ledger"
  safe docker container ls -aq > "$work/containers"
  mapfile -t all_containers < "$work/containers"
  if (( ${#all_containers[@]} )); then
    safe docker container inspect "${all_containers[@]}" > "$work/referenced.json"
  else
    printf '[]\n' > "$work/referenced.json"
  fi
  safe docker image ls --all --no-trunc --quiet | sort -u > "$work/present"
  jq -r '.current[],.previous[]' "$ledger" > "$work/keep"
  jq -r '.[].Image' "$work/referenced.json" >> "$work/keep"
  jq -r '.owned | keys[]' "$ledger" > "$work/owned"
  while IFS= read -r id; do
    if grep -Fqx -- "$id" "$work/keep"; then continue; fi
    if grep -Fqx -- "$id" "$work/present"; then
      safe docker image inspect "$id" > "$work/image.json"
      external="$(jq -r --arg id "$id" --arg repo "$repository" --slurpfile ledger "$ledger" '
        [((.[0].RepoTags // []) + (.[0].RepoDigests // []))[] |
          select((startswith($repo+":") or startswith($repo+"@") or IN($ledger[0].owned[$id][])) | not)] | length
      ' "$work/image.json")"
      if (( external )); then continue; fi
      jq -r '.[0].RepoTags // [] | .[]' "$work/image.json" > "$work/tags"
      if [[ -s "$work/tags" ]]; then
        while IFS= read -r tag; do safe docker image rm "$tag" >/dev/null; done < "$work/tags"
      else
        # latest 换指向留下的无标签镜像同样按台账处理；不使用全局 prune。
        safe docker image rm "$id" >/dev/null
      fi
    fi
    jq --arg id "$id" 'del(.owned[$id])' "$ledger" | atomic "$ledger"
  done < "$work/owned"
  rm -f -- "$session"
  printf 'finalize：保留当前/上一健康版本和容器引用，只清理已登记历史镜像。\n'
}
abort() {
  [[ ! -e "$pending" ]] || { fail '存在 pending.json，拒绝自动结束会话'; return 1; }
  if [[ -f "$session" ]]; then owned_session; rm -f -- "$session"; fi
  printf 'abort：结束发布会话；已成功更新副本保持原状，未清理任何镜像。\n'
}

"$action"
