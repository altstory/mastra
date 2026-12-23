#!/usr/bin/env bash
set -Eeuo pipefail

record_healthy_image() {
  local state_file="$1" image_id="$2" current='' previous='' temporary
  [[ "$image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  if [[ -f "$state_file" ]]; then
    read -r current previous < "$state_file" || return 1
    [[ "$current" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
    [[ -z "$previous" || "$previous" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  fi
  if [[ "$image_id" != "$current" ]]; then
    previous="$current"
  fi
  temporary="$(mktemp "${state_file}.XXXXXX")" || return 1
  printf '%s %s\n' "$image_id" "$previous" > "$temporary"
  mv "$temporary" "$state_file"
}

cleanup_agent_images() {
  local repository="$1" current="$2" previous="$3"
  local images containers referenced='' container image_repository tag image_id
  [[ "$current" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  [[ -z "$previous" || "$previous" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  images="$(docker image ls --no-trunc --format '{{.Repository}} {{.Tag}} {{.ID}}')" || return 1
  containers="$(docker container ls -aq)" || return 1
  for container in $containers; do
    image_id="$(docker container inspect --format '{{.Image}}' "$container")" || return 1
    referenced+=" $image_id"
  done
  while read -r image_repository tag image_id; do
    [[ "$image_repository" == "$repository" && "$tag" != '<none>' ]] || continue
    [[ "$image_id" != "$current" && "$image_id" != "$previous" ]] || continue
    [[ " $referenced " != *" $image_id "* ]] || continue
    echo "清理未使用的旧 Agent 镜像：$image_repository:$tag"
    docker image rm "$image_repository:$tag" || return 1
  done <<< "$images"
}

# 健康检查等待参数；默认值（450 次 x 2 秒，约 15 分钟）即线上行为，仅供测试缩短。
health_check_attempts="${AGENT_HEALTH_CHECK_ATTEMPTS:-450}"
health_check_interval="${AGENT_HEALTH_CHECK_INTERVAL:-2}"

# 停容器的等待秒数。追踪库关闭时要合并日志，等待过短会被强杀在半途，留下打不开的日志文件。
stop_timeout="${ALTFLOW_AGENT_STOP_TIMEOUT:-120}"
# 容器内存上限。超出部分先用宿主机 swap，避免 Agent 失控时拖垮同机的其他服务。
memory_limit="${ALTFLOW_AGENT_MEMORY_LIMIT:-6g}"

# 首次启动与回滚共用同一组 docker run 参数，仅镜像不同。
start_agent_container() {
  local target_image="$1" name="$2" env_file="$3" runtime_dir="$4"
  local -a managed_args=()
  if [[ -n "${flow_dir:-}" ]]; then
    managed_args=(--health-start-interval 2s --env ALTFLOW_CONTENT_MANAGED=1 --label "cn.altflow.environment=$env_key")
  fi
  docker run -d ${managed_args[@]+"${managed_args[@]}"} \
    --name "$name" \
    --network host \
    --init \
    --user 1000:1000 \
    --memory "$memory_limit" \
    --env-file "$env_file" \
    --env ALTFLOW_RUNTIME_ROOT="$runtime_dir" \
    --volume "$runtime_dir:$runtime_dir:rw" \
    --log-opt max-size=20m \
    --log-opt max-file=3 \
    "$target_image" >/dev/null
}

# 环境文件配置了共享 PostgreSQL 时，skill 与知识库由发布步骤写入库，容器启动不再各自播种。
# 在停止旧容器之前用新镜像发布一次；失败则中止发布，旧容器保持运行。
publish_shared_content() {
  local target_image="$1" env_file="$2" content="${3:-}"
  local -a mount_args=()
  if [[ -n "$content" ]]; then
    mount_args=(--volume "$content:/opt/release:ro" --env ALTFLOW_CONTENT_DIR=/opt/release)
  fi
  grep -Eq '^(ALTFLOW_DATABASE_URL|ALTFLOW_CONTENT_DATABASE_URL)=.+' "$env_file" || return 0
  echo '发布 skill 与知识库到共享 PostgreSQL。'
  docker run --rm --no-healthcheck \
    --network host \
    --user 1000:1000 \
    --memory "$memory_limit" \
    --env-file "$env_file" \
    ${mount_args[@]+"${mount_args[@]}"} --entrypoint node \
    "$target_image" --import tsx scripts/publish-content.mjs
}

# 等待容器健康；容器退出或超时返回 1。
wait_for_agent_healthy() {
  local name="$1" state running _
  for _ in $(seq 1 "$health_check_attempts"); do
    state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$name" 2>/dev/null || true)"
    if [[ "$state" == 'healthy' ]]; then
      return 0
    fi
    running="$(docker inspect --format '{{.State.Running}}' "$name" 2>/dev/null || true)"
    [[ "$running" == 'true' ]] || return 1
    sleep "$health_check_interval"
  done
  return 1
}

# 输出回滚用的镜像 ID：状态文件中与新镜像不同的最近一个已验证镜像，且本机仍存在。
select_rollback_image() {
  local state_file="$1" new_image_id="$2" current='' previous='' candidate=''
  [[ -f "$state_file" ]] || return 1
  read -r current previous < "$state_file" || return 1
  if [[ "$current" =~ ^sha256:[a-f0-9]{64}$ && "$current" != "$new_image_id" ]]; then
    candidate="$current"
  elif [[ "$previous" =~ ^sha256:[a-f0-9]{64}$ && "$previous" != "$new_image_id" ]]; then
    candidate="$previous"
  else
    return 1
  fi
  docker image inspect "$candidate" >/dev/null 2>&1 || return 1
  printf '%s\n' "$candidate"
}

verify_flow_release() {
  local dir="$1" sha="$2" number="$3" state="$4" last_number last_time last_sha
  [[ "$sha" =~ ^[0-9a-f]{40}$ && "$number" =~ ^[1-9][0-9]*$ ]] || return 1
  [[ -s "$dir/apps/altflow/knowledge/library/manifest.json" && -d "$dir/apps/altflow/skills" ]] || return 1
  [[ -z $(find "$dir" -type l -print -quit) ]] || return 1
  (cd "$dir" && sha256sum -c checksums >/dev/null) || return 1
  read -r release_sha runtime_key content_key publisher_key < "$dir/release.txt" || return 1
  [[ "$publisher_key" =~ ^[a-f0-9]{64}$ ]] || return 1
  commit_time=$(cat "$dir/commit-time") || return 1
  [[ "$release_sha" == "$sha" && "$runtime_key" =~ ^[a-f0-9]{64}$ && "$content_key" =~ ^[a-f0-9]{64}$ && "$commit_time" =~ ^[0-9]+$ ]] || return 1
  if [[ -f "$state" ]]; then
    read -r last_number last_time last_sha previous_key previous_id < "$state" || return 1
    [[ "$last_number" =~ ^[0-9]+$ && "$last_time" =~ ^[0-9]+$ && "$previous_key" =~ ^[a-f0-9]{64}$ && "$previous_id" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
    if (( number < last_number || commit_time < last_time )) || [[ "$number" == "$last_number" && "$sha" != "$last_sha" ]]; then
      echo '拒绝覆盖更新的 DEV 发布。' >&2
      return 1
    fi
  fi
}

record_flow_release() {
  local tmp
  tmp=$(mktemp "$release_state.XXXXXX")
  printf '%s %s %s %s %s\n' "$number" "$commit_time" "$release_sha" "$content_key" "$new_image_id" > "$tmp"
  mv "$tmp" "$release_state"
  tmp=$(mktemp "$receipt.XXXXXX")
  printf '%s %s %s %s\n' "$content_key" "$publisher_key" "$env_key" "$new_image_id" > "$tmp"
  mv "$tmp" "$receipt"
  if [[ -n "$previous_key" && "$previous_key" != "$content_key" ]]; then
    rm -rf -- "$history/$previous_key"
  fi
}

restore_flow_content() {
  [[ -n "$flow_dir" && "$published" == yes && -n "$old_id" ]] || return 0
  local prior=''
  if [[ "$previous_id" == "$old_id" && -d "$history/$previous_key" ]]; then
    prior="$history/$previous_key"
  fi
  echo '尝试重新发布前一版本的知识库与技能。' >&2
  publish_shared_content "$old_id" "$env_file" "$prior" || echo '恢复旧内容失败，需要人工核对共享库。' >&2
}

flow_stage() {
  [[ -n "$flow_dir" ]] || return 0
  local now line
  [[ "$1" != total ]] || stage_start=$started
  now=$(date +%s%3N)
  line="stage=$1 elapsed_ms=$((now - stage_start)) result=${2:-ok}"
  stage_start=$now
  echo "$line"
  timings+="$line"$'\n'
  if [[ "$1" == total ]]; then
    printf '%s' "$timings" > "$app_dir/.flow-timing" || echo '发布耗时未写入。' >&2
  fi
}

deploy_release() {
  local image="$1" app_dir="$2" container_name="$3" runtime_dir="$4"
  local repository='altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent'
  local env_file state_file new_image_id rollback_image='' current_image previous_image

  local flow_dir="${5:-}" number="${6:-}" release_sha runtime_key content_key commit_time env_key
  local publisher_key receipt="$app_dir/.flow-published" import_content=yes
  local started stage_start timings="release=$number"$'\n'
  local previous_key='' previous_id='' old_id='' content='' published=no reuse=no
  local history="$app_dir/.flow-content" release_state="$app_dir/.flow-release"
  env_file="$app_dir/.env"
  [[ -s "$env_file" ]] || { echo 'Agent 环境文件缺失或为空。' >&2; exit 2; }
  [[ -d "$runtime_dir" ]] || { echo 'Agent 持久化目录不存在。' >&2; exit 2; }

  exec 9>"$runtime_dir/.agent-deploy.lock"
  flock -n 9 || { echo '已有 Agent 发布正在执行。' >&2; exit 1; }

  if [[ -n "$flow_dir" ]]; then
    started=$(date +%s%3N)
    stage_start=$started
    verify_flow_release "$flow_dir" "${image##*:}" "$number" "$release_state" || { echo '发布包或版本校验失败。' >&2; exit 1; }
    grep -Eq '^(ALTFLOW_DATABASE_URL|ALTFLOW_CONTENT_DATABASE_URL)=.+' "$env_file" || { echo '独立内容发布要求配置共享数据库。' >&2; exit 1; }
    env_key=$(sha256sum "$env_file" | cut -d' ' -f1)
    old_id=$(docker container inspect --format '{{.Image}}' "$container_name" 2>/dev/null || true)
    mkdir -p -m 700 "$history"
    content="$history/$content_key"
    if [[ -n "$old_id" && "$old_id" == "$previous_id" ]] &&
      [[ $(docker container inspect --format '{{.State.Health.Status}} {{index .Config.Labels "cn.altflow.environment"}}' "$container_name") == "healthy $env_key" ]]; then
      if [[ $(docker container inspect --format '{{index .Config.Labels "cn.altflow.runtime-key"}}' "$container_name") == "$runtime_key" ]]; then
        reuse=yes
        new_image_id="$old_id"
        image="$old_id"
      fi
      if [[ "$content_key" == "$previous_key" && -d "$content" && -f "$receipt" &&
        "${ALTFLOW_FORCE_CONTENT_PUBLISH:-0}" == 0 && $(< "$receipt") == "$content_key $publisher_key $env_key $old_id" ]]; then
        import_content=no
      fi
    fi
    if [[ ! -d "$content" ]]; then
      local stage
      stage=$(mktemp -d "$history/.incoming.XXXXXX")
      cp -R "$flow_dir/apps/altflow/." "$stage/"
      chmod -R a+rX "$stage"
      mv "$stage" "$content"
    fi
  fi
  flow_stage verify
  local image_action=reused
  if [[ "$reuse" == no ]]; then
    image_action=pulled
    docker pull "$image" >/dev/null
    new_image_id="$(docker image inspect --format '{{.Id}}' "$image")"
    if [[ -n "$flow_dir" ]]; then
      [[ $(docker image inspect --format '{{index .Config.Labels "cn.altflow.runtime-key"}}' "$new_image_id") == "$runtime_key" ]] || { echo '镜像与发布包代码不一致。' >&2; exit 1; }
      image="$new_image_id"
    fi
  fi
  flow_stage image "$image_action"
  local probe=skipped
  if [[ "$reuse" == no ]] && grep -Eq '^ALTFLOW_TRACE_STORE=postgres$' "$env_file"; then
    probe=ok
    docker run --rm --no-healthcheck --network host --user 1000:1000 --env-file "$env_file" \
      --volume "$runtime_dir:$runtime_dir:ro" --entrypoint node "$image" --import tsx scripts/trace-storage.mjs preflight || {
      echo 'Trace 数据库预检未通过，旧容器保持运行。' >&2
      exit 1
    }
  fi
  flow_stage trace "$probe"
  if [[ "$import_content" == yes ]]; then
    rm -f -- "$receipt"
    published=yes
    if ! publish_shared_content "$image" "$env_file" "$content"; then
      restore_flow_content
      echo 'skill 与知识库发布失败，已中止发布，旧容器保持运行。' >&2
      exit 1
    fi
    flow_stage content
  else
    flow_stage content skipped
  fi
  if [[ "$reuse" == yes ]]; then
    wait_for_agent_healthy "$container_name" || { restore_flow_content; exit 1; }
    record_flow_release
    flow_stage health reused
    flow_stage total
    echo "复用健康 Agent，内容发布完成，未重启：$release_sha"
    return 0
  fi
  state_file="$runtime_dir/.agent-healthy-images"
  if docker container inspect "$container_name" >/dev/null 2>&1; then
    if [[ "$(docker container inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$container_name")" == 'healthy' ]]; then
      record_healthy_image "$state_file" "$(docker container inspect --format '{{.Image}}' "$container_name")"
    fi
    # 必须在停止旧容器前确定回滚镜像；找不到时保持原有行为（失败后服务停止）。
    rollback_image="$(select_rollback_image "$state_file" "$new_image_id")" || rollback_image=''
    docker stop --time "$stop_timeout" "$container_name" >/dev/null
    docker rm "$container_name" >/dev/null
  else
    rollback_image="$(select_rollback_image "$state_file" "$new_image_id")" || rollback_image=''
  fi

  flow_stage stop
  # docker run 本身失败也按未通过健康检查处理，以便走回滚。
  if ! start_agent_container "$image" "$container_name" "$env_file" "$runtime_dir" || ! wait_for_agent_healthy "$container_name"; then
    docker logs --tail 20 "$container_name" >&2 || true
    echo '新 Agent 未通过健康检查，已停止容器。' >&2
    docker stop --time "$stop_timeout" "$container_name" >/dev/null 2>&1 || true
    # 失败容器仍占用容器名，回滚前必须移除。
    docker rm -f "$container_name" >/dev/null 2>&1 || true
    restore_flow_content
    if [[ -z "$rollback_image" ]]; then
      echo '没有可用的上一个已验证镜像（首次部署、状态文件为空或镜像已被清理），无法回滚；Agent 服务保持停止，需要人工处理。' >&2
      exit 1
    fi
    echo "新版本未通过健康检查，正在回滚到上一个镜像：$rollback_image" >&2
    if start_agent_container "$rollback_image" "$container_name" "$env_file" "$runtime_dir" && wait_for_agent_healthy "$container_name"; then
      docker update --restart unless-stopped "$container_name" >/dev/null || echo '回滚后的容器设置重启策略失败，请人工检查。' >&2
      record_healthy_image "$state_file" "$(docker container inspect --format '{{.Image}}' "$container_name")" || echo '回滚后记录健康镜像失败，请人工检查状态文件。' >&2
      echo '新版本未通过健康检查，已回滚到上一个镜像；本次发布失败。' >&2
      exit 1
    fi
    docker logs --tail 20 "$container_name" >&2 || true
    docker stop --time "$stop_timeout" "$container_name" >/dev/null 2>&1 || true
    echo '回滚到上一个镜像也未通过健康检查，Agent 服务不可用，需要人工处理。' >&2
    exit 1
  fi

  flow_stage start_and_health
  docker update --restart unless-stopped "$container_name" >/dev/null
  record_healthy_image "$state_file" "$(docker container inspect --format '{{.Image}}' "$container_name")"
  if [[ -n "$flow_dir" ]]; then
    record_flow_release
  fi
  read -r current_image previous_image < "$state_file"
  cleanup_agent_images "$repository" "$current_image" "$previous_image" || echo '旧镜像清理未完成，下次发布时重试；当前 Agent 已健康运行。' >&2
  if [[ -n "$flow_dir" ]]; then
    flow_stage cleanup
    flow_stage total
  fi
  echo "Agent 已运行：$image"
}

# 被 source 时只加载函数（测试用）；`bash -s` 从标准输入运行时 BASH_SOURCE 未设置，视为直接执行。
[[ "${BASH_SOURCE[0]-$0}" == "$0" ]] || return 0

image="${1:?release image is required}"
app_dir="${2:?application directory is required}"
container_name="${3:?container name is required}"
runtime_dir="${4:?runtime directory is required}"

if [[ "$app_dir" != '/apps/altflow' || "$container_name" != 'altflow-agent' || "$runtime_dir" != '/var/lib/altflow' ]]; then
  echo '拒绝使用非预期的 Agent 部署路径或容器名。' >&2
  exit 2
fi
repository='altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent'
if [[ "$image" != "$repository:"* || ! "${image#"$repository:"}" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]]; then
  echo '镜像引用格式无效。' >&2
  exit 2
fi
if [[ ! "$stop_timeout" =~ ^[1-9][0-9]{0,3}$ || ! "$memory_limit" =~ ^[1-9][0-9]*[mg]$ ]]; then
  echo '停止等待秒数或内存上限格式无效。' >&2
  exit 2
fi
if [[ ! "$health_check_attempts" =~ ^[0-9]+$ || ! "$health_check_interval" =~ ^[0-9]+$ ]]; then
  echo '健康检查等待参数必须是非负整数。' >&2
  exit 2
fi

deploy_release "$@"
