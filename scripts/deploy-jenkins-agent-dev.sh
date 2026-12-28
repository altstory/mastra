#!/usr/bin/env bash
# 仅更新 Dev；只读复用 Codeup 的健康检查、内容发布和镜像保留函数。
set -Eeuo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/deploy-altflow-agent.sh"

deploy_jenkins_dev() (
  local release="$1" expected_commit="$2" app_dir="$3" runtime_dir="$4"
  local repository=altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent
  local container_name=altflow-agent env_file="$app_dir/.env"
  local commit runtime_key content_key publisher_key commit_time image new_id old_id=''
  local env_key config_key previous_commit='' previous_time=0 previous_id='' previous_config='' previous_content='' previous_publisher=''
  local state="$app_dir/.jenkins-dev-release" receipt="$app_dir/.jenkins-dev-published"
  local history="$app_dir/.jenkins-dev-content" content rollback='' reuse=no import_content=yes
  local healthy_images="$runtime_dir/.agent-healthy-images" current previous temporary
  local inventory="$runtime_dir/.jenkins-dev-images"
  local recovery_name='' recovery_id='' recovery_original='' recovery_needed=no
  local started stage_start timings='' flow_dir='' # 禁用共享函数中的 Codeup 专属状态。
  trap 'finish_dev_recovery "$?"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  [[ -s "$env_file" && -d "$runtime_dir" && "$expected_commit" =~ ^[a-f0-9]{40}$ ]] || return 2
  [[ "$memory_limit" =~ ^[1-9][0-9]*[mg]$ && "$stop_timeout" =~ ^[1-9][0-9]{0,3}$ ]] || return 2
  [[ "$health_check_attempts" =~ ^[1-9][0-9]*$ && "$health_check_interval" =~ ^[0-9]+$ ]] || return 2
  exec 9>"$runtime_dir/.agent-deploy.lock"
  flock -n 9 || { echo '已有 Agent 发布正在执行。' >&2; return 1; }
  [[ -z $(find "$release" -type l -print -quit) ]] || return 2
  (cd "$release" && sha256sum -c checksums >/dev/null) || return 2
  read -r commit runtime_key content_key publisher_key < "$release/release.txt"
  read -r image < "$release/image.txt"
  read -r commit_time < "$release/commit-time"
  [[ "$commit" == "$expected_commit" && "$commit_time" =~ ^[0-9]+$ ]] || return 2
  [[ "$runtime_key" =~ ^[a-f0-9]{64}$ && "$content_key" =~ ^[a-f0-9]{64}$ && "$publisher_key" =~ ^[a-f0-9]{64}$ ]] || return 2
  [[ "$image" == "$repository"@sha256:* && "${image##*@sha256:}" =~ ^[a-f0-9]{64}$ ]] || return 2
  [[ -s "$release/apps/altflow/knowledge/library/manifest.json" && -d "$release/apps/altflow/skills" ]] || return 2
  grep -Eq '^(ALTFLOW_DATABASE_URL|ALTFLOW_CONTENT_DATABASE_URL)=.+' "$env_file" || { echo '增量发布要求配置共享内容数据库。' >&2; return 2; }
  env_key=$(sha256sum "$env_file" | cut -d' ' -f1)
  # 部署参数变化也必须更新容器，不能只比较环境文件。
  config_key=$(printf '%s\n' jenkins-dev-container-v2 "$env_key" "$memory_limit" "$stop_timeout" "$runtime_dir" | sha256sum | cut -d' ' -f1)
  if [[ -f "$state" ]]; then
    read -r previous_commit previous_time previous_id previous_config previous_content previous_publisher < "$state"
    [[ "$previous_commit" =~ ^[a-f0-9]{40}$ && "$previous_time" =~ ^[0-9]+$ && "$previous_id" =~ ^sha256:[a-f0-9]{64}$ &&
       "$previous_config" =~ ^[a-f0-9]{64}$ && "$previous_content" =~ ^[a-f0-9]{64}$ && "$previous_publisher" =~ ^[a-f0-9]{64}$ ]] || return 2
    (( commit_time >= previous_time )) || { echo '拒绝用旧提交覆盖更新的 Dev 发布，请通过新回退提交发布。' >&2; return 2; }
  fi
  started=$(date +%s%3N); stage_start=$started
  local existing
  existing=$(docker container ls -aq --filter "name=^/${container_name}$")
  if [[ -n "$existing" ]]; then
    old_id=$(docker container inspect --format '{{.Image}}' "$container_name")
    [[ "$old_id" =~ ^sha256:[a-f0-9]{64}$ ]] || return 2
  fi
  if [[ -n "$old_id" && "$old_id" == "$previous_id" && "$config_key" == "$previous_config" ]] &&
    [[ $(docker container inspect --format '{{.State.Health.Status}} {{index .Config.Labels "cn.altflow.jenkins-dev.config"}} {{index .Config.Labels "cn.altflow.runtime-key"}}' "$container_name") == "healthy $config_key $runtime_key" ]]; then
    reuse=yes
    new_id=$old_id
  fi
  if [[ "$reuse" == no && -n "$old_id" ]]; then snapshot_dev_container; fi
  stage verify
  if [[ "$reuse" == no ]]; then
    docker pull "$image" >/dev/null
    new_id=$(docker image inspect --format '{{.Id}}' "$image")
    [[ "$new_id" =~ ^sha256:[a-f0-9]{64}$ ]] || return 2
    [[ $(docker image inspect --format '{{index .Config.Labels "cn.altflow.runtime-key"}}' "$new_id") == "$runtime_key" ]] || { echo '镜像与发布包运行指纹不匹配。' >&2; return 2; }
    temporary=$(mktemp "$inventory.XXXXXX")
    { if [[ -f "$inventory" ]]; then cat "$inventory"; fi; printf '%s %s\n' "$image" "$new_id"; } | LC_ALL=C sort -u > "$temporary"
    mv "$temporary" "$inventory"
  fi
  stage image "$reuse"
  if [[ "$reuse" == no ]]; then
    if [[ -n "$old_id" && $(docker container inspect --format '{{.State.Health.Status}}' "$container_name") == healthy ]]; then
      record_healthy_image "$healthy_images" "$old_id"
      # 配置更新也优先恢复本次发布前的镜像，不能排除与新镜像相同的 ID。
      rollback=$old_id
    else
      rollback=$(select_rollback_image "$healthy_images" "$new_id") || rollback=''
    fi
    # 在内容发布与停容器之前验证旧镜像的启动入口，回滚时禁止旧内容重新播种。
    if [[ -n "$rollback" ]]; then
      prepare_dev_launcher "$rollback"
    fi
  fi
  mkdir -p -m 700 "$history"
  content="$history/$content_key"
  if [[ "$old_id" == "$previous_id" && -n "$old_id" && "$config_key" == "$previous_config" &&
        "$content_key" == "$previous_content" && "$publisher_key" == "$previous_publisher" && -d "$content" && -f "$receipt" &&
        "${ALTFLOW_FORCE_CONTENT_PUBLISH:-0}" == 0 && $(< "$receipt") == "$content_key $publisher_key $config_key $old_id" ]] && wait_for_agent_healthy "$container_name"; then
    import_content=no
  fi
  if [[ ! -d "$content" ]]; then
    temporary=$(mktemp -d "$history/.incoming.XXXXXX")
    cp -R "$release/apps/altflow/." "$temporary/"
    chmod -R a+rX "$temporary"
    mv "$temporary" "$content"
  fi
  if [[ "$reuse" == no ]] && grep -Eq '^ALTFLOW_TRACE_STORE=postgres$' "$env_file"; then
    docker run --rm --no-healthcheck --network host --user 1000:1000 --env-file "$env_file" \
      --volume "$runtime_dir:$runtime_dir:ro" --entrypoint node "$image" --import tsx scripts/trace-storage.mjs preflight > "$diagnostic/trace.log" 2>&1
  fi
  stage trace
  if [[ "$import_content" == yes ]]; then
    rm -f -- "$receipt"
    publish_shared_content "$new_id" "$env_file" "$content" > "$diagnostic/publish.log" 2>&1
  fi
  stage content "$import_content"
  if [[ "$reuse" == no ]]; then
    # 从停止旧容器开始，到成功台账落盘前，任何错误或中断都进入同一个恢复出口。
    recovery_needed=yes
    if [[ -n "$old_id" ]]; then
      docker stop --time "$stop_timeout" "$container_name" >/dev/null
      docker rm "$container_name" >/dev/null
    fi
    stage stop
    start_dev "$image" "$config_key"
    wait_for_agent_healthy "$container_name"
    docker update --restart unless-stopped "$container_name" >/dev/null
  fi
  wait_for_agent_healthy "$container_name"
  stage health "$reuse"
  record_healthy_image "$healthy_images" "$new_id"
  temporary=$(mktemp "$receipt.XXXXXX")
  printf '%s %s %s %s\n' "$content_key" "$publisher_key" "$config_key" "$new_id" > "$temporary"
  mv "$temporary" "$receipt"
  temporary=$(mktemp "$state.XXXXXX")
  printf '%s %s %s %s %s %s\n' "$commit" "$commit_time" "$new_id" "$config_key" "$content_key" "$publisher_key" > "$temporary"
  mv "$temporary" "$state"
  recovery_needed=no
  read -r current previous < "$healthy_images"
  cleanup_agent_images "$repository" "$current" "$previous" || echo '旧镜像清理失败，当前容器已健康。' >&2
  cleanup_dev_digest_images || echo '旧 digest 镜像清理未完成，下次成功发布时重试。' >&2
  stage total
  printf '%s' "$timings" > "$app_dir/.jenkins-dev-timing"
  echo "Dev 发布完成：$commit，复用容器=$reuse，发布内容=$import_content"
)

# 正常发布只保存旧配置；不创建恢复容器，快照仅部署用户可读，退出时删除。
snapshot_dev_container() {
  recovery_original=$(docker container inspect --format '{{.Id}}' "$container_name")
  [[ "$recovery_original" =~ ^[a-f0-9]{64}$ ]] || return 2
  docker container inspect "$container_name" > "$diagnostic/container.inspect"
  test -s "$diagnostic/container.inspect"
}

# 仅在切换失败后，通过本机 Docker socket 按旧 Config/HostConfig 创建恢复容器。
create_dev_recovery() {
  [[ -s "$diagnostic/container.inspect" && -n "$rollback" ]] || return 2
  local socket=${DOCKER_HOST:-unix:///var/run/docker.sock}
  [[ "$socket" == unix:///* ]] || { echo 'Dev 恢复仅支持本机 Docker Unix socket。' >&2; return 2; }
  socket=${socket#unix://}
  recovery_name="$container_name-jenkins-recovery-${recovery_original:0:12}-${diagnostic##*/}"
  recovery_id=$(docker run --rm -i --network none --read-only --user 0:0 \
    --memory 128m --memory-swap 128m --pids-limit 64 \
    --mount "type=bind,src=$diagnostic/container.inspect,dst=/recovery/container.json,readonly" \
    --mount "type=bind,src=$socket,dst=/var/run/docker.sock" \
    --entrypoint node "$rollback" --input-type=module - /recovery/container.json /var/run/docker.sock \
    "$recovery_name" "$rollback" "$runtime_dir/.jenkins-dev-launchers/${rollback#sha256:}.mjs" <<'JS'
import { readFileSync } from 'node:fs';
import http from 'node:http';
const [file, socketPath, name, image, launcher] = process.argv.slice(2);
const records = JSON.parse(readFileSync(file, 'utf8'));
if (records.length !== 1) throw Error('Expected one Dev container');
const old = records[0];
const config = old.Config;
const host = old.HostConfig;
if (host.NetworkMode !== 'host' || host.AutoRemove) throw Error('Unsupported Dev recovery configuration');
const target = '/opt/mastra/apps/altflow/start-built.mjs';
const temporaryMounts = (host.Mounts ?? []).filter(mount => mount.Type === 'tmpfs');
// 使用已解析的挂载保留命名卷及所有 bind，防止创建恢复容器时换成空匿名卷。
host.Binds = null;
host.Mounts = (old.Mounts ?? []).filter(mount => mount.Destination !== target && mount.Type !== 'tmpfs').map(mount => {
  if (!['bind', 'volume'].includes(mount.Type)) throw Error('Unsupported Dev recovery mount');
  return {
    Type: mount.Type, Source: mount.Type === 'volume' ? mount.Name : mount.Source,
    Target: mount.Destination, ReadOnly: !mount.RW,
    ...(mount.Type === 'bind' && mount.Propagation && { BindOptions: { Propagation: mount.Propagation } }),
  };
});
host.Mounts.push({ Type: 'bind', Source: launcher, Target: target, ReadOnly: true });
host.Mounts.push(...temporaryMounts);
const body = JSON.stringify({
  ...config, Image: image,
  Env: [...(config.Env ?? []).filter(value => !value.startsWith('ALTFLOW_CONTENT_MANAGED=')), 'ALTFLOW_CONTENT_MANAGED=1'],
  Labels: { ...config.Labels, 'cn.altflow.jenkins-dev.config': 'rollback' }, HostConfig: host,
});
const id = await new Promise((resolve, reject) => {
  const request = http.request({ socketPath, path: '/containers/create?name=' + encodeURIComponent(name), method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, response => {
    let result = '';
    response.setEncoding('utf8');
    response.on('data', chunk => { result += chunk; });
    response.on('error', reject);
    response.on('end', () => {
      if (response.statusCode !== 201) return reject(Error('Docker recovery create failed: HTTP ' + response.statusCode));
      try { resolve(JSON.parse(result).Id); } catch { reject(Error('Invalid Docker recovery response')); }
    });
  });
  request.setTimeout(30000, () => request.destroy(Error('Docker recovery create timed out')));
  request.on('error', reject);
  request.end(body);
});
if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid recovery container ID');
process.stdout.write(id);
JS
  ) || return 1
  [[ "$recovery_id" =~ ^[a-f0-9]{64}$ ]] || return 2
  rm -f -- "$diagnostic/container.inspect"
}

# EXIT trap 在部署函数的子 shell 中运行，保留其上下文并覆盖停止、删除、启动与策略更新失败。
finish_dev_recovery() {
  local result=$1
  trap - EXIT INT TERM HUP
  if (( result != 0 )) && [[ "$recovery_needed" == yes ]]; then
    docker logs --tail 200 "$container_name" > "$diagnostic/container.log" 2>&1 || echo '失败容器日志读取未完成。' >&2
    if recover_dev_container > "$diagnostic/recovery.log" 2>&1; then
      echo '发布失败，已恢复发布前的健康容器；共享内容保持本次发布结果。' >&2
    else
      echo '发布失败，恢复健康容器未成功，请检查私有 recovery.log。' >&2
    fi
  fi
  rm -f -- "$diagnostic/container.inspect" "$diagnostic/launcher.original.mjs"
  if [[ -n "$recovery_name" ]]; then
    docker rm "$recovery_name" >/dev/null 2>&1 || echo "未运行的恢复容器清理未完成：$recovery_name" >&2
  fi
  exit "$result"
}

recover_dev_container() {
  local present id running health
  present=$(docker container ls -aq --filter "name=^/${container_name}$") || return 1
  if [[ -n "$present" ]]; then
    id=$(docker container inspect --format '{{.Id}}' "$container_name") || return 1
    running=$(docker container inspect --format '{{.State.Running}}' "$container_name") || return 1
    health=$(docker container inspect --format '{{.State.Health.Status}}' "$container_name") || return 1
    # stop 在停止服务前失败时，保留仍然健康的原容器。
    if [[ "$id" == "$recovery_original" && "$running" == true && "$health" == healthy ]]; then return 0; fi
    docker rm -f "$container_name" >/dev/null || return 1
  fi
  if [[ -n "$recovery_original" && -n "$rollback" ]]; then
    create_dev_recovery || return 1
    docker rename "$recovery_name" "$container_name" || return 1
    recovery_name=''
    docker start "$container_name" >/dev/null || return 1
  elif [[ -n "$rollback" ]]; then
    start_dev "$rollback" rollback || return 1
    docker update --restart unless-stopped "$container_name" >/dev/null || return 1
  else
    return 1
  fi
  wait_for_agent_healthy "$container_name" || return 1
  record_healthy_image "$healthy_images" "$rollback"
}

# 共享清理函数只处理有标签的镜像；这里只清理 Jenkins 自己记录的固定 digest。
# 当前、上一健康版本和任何容器的引用均保留，查询失败时不推断镜像已不存在。
cleanup_dev_digest_images() {
  [[ -f "$inventory" ]] || return 0
  local containers referenced=' ' ids container id ref actual pending
  containers=$(docker container ls -aq) || return 1
  for container in $containers; do
    id=$(docker container inspect --format '{{.Image}}' "$container") || return 1
    referenced+="$id "
  done
  ids=$(docker image ls --no-trunc --format '{{.ID}}') || return 1
  pending=$(mktemp "$inventory.XXXXXX") || return 1
  while read -r ref id; do
    if [[ "$ref" != "$repository"@sha256:* || ! "${ref##*@sha256:}" =~ ^[a-f0-9]{64}$ || ! "$id" =~ ^sha256:[a-f0-9]{64}$ ]]; then
      rm -f -- "$pending"
      return 2
    fi
    if [[ "$id" == "$current" || "$id" == "$previous" || "$referenced" == *" $id "* ]]; then
      printf '%s %s\n' "$ref" "$id" >> "$pending"
    elif [[ $'\n'"$ids"$'\n' == *$'\n'"$id"$'\n'* ]]; then
      actual=$(docker image inspect --format '{{.Id}}' "$ref") || { rm -f -- "$pending"; return 1; }
      [[ "$actual" == "$id" ]] || { rm -f -- "$pending"; return 2; }
      docker image rm "$ref" || { rm -f -- "$pending"; return 1; }
    fi
  done < "$inventory"
  mv "$pending" "$inventory"
}

# 使用函数的动态作用域与共享健康检查保持相同参数，不依赖 Docker 25 的启动探测选项。
start_dev() {
  local -a launcher_args=()
  if [[ "$2" == rollback ]]; then
    launcher_args=(--mount "type=bind,src=$runtime_dir/.jenkins-dev-launchers/${1#sha256:}.mjs,dst=/opt/mastra/apps/altflow/start-built.mjs,readonly")
  fi
  docker run -d --name "$container_name" --network host --init --user 1000:1000 \
    --memory "$memory_limit" --env-file "$env_file" --env ALTFLOW_RUNTIME_ROOT="$runtime_dir" \
    --env ALTFLOW_CONTENT_MANAGED=1 --label "cn.altflow.jenkins-dev.config=$2" \
    --volume "$runtime_dir:$runtime_dir:rw" ${launcher_args[@]+"${launcher_args[@]}"} \
    --log-opt max-size=20m --log-opt max-file=3 "$1" >/dev/null
}

# Prod 的入口修补函数与 Compose 台账耦合，Dev 在自己的目录执行相同的单点替换。
prepare_dev_launcher() {
  local destination="$runtime_dir/.jenkins-dev-launchers"
  mkdir -p -m 755 "$destination"
  if [[ -n "$recovery_original" && "$1" == "$old_id" ]]; then
    # 直接复制原容器的入口，在宿主机做精确替换；正常发布不启动恢复辅助容器。
    docker cp "$container_name:/opt/mastra/apps/altflow/start-built.mjs" "$diagnostic/launcher.original.mjs"
    [[ -f "$diagnostic/launcher.original.mjs" && ! -L "$diagnostic/launcher.original.mjs" ]] || return 2
    local needle="const prepared = await run(process.execPath, ['scripts/prepare-references.mjs']);"
    local replacement='const prepared = 0; // 共享内容由 Dev 发布步骤统一写入。'
    awk -v needle="$needle" -v replacement="$replacement" '
      {
        line=$0
        if (index(line, replacement)) patched++
        while ((at=index(line, needle)) > 0) {
          line=substr(line, 1, at-1) replacement substr(line, at+length(needle))
          found++
        }
        print line
      }
      END { if (found+patched != 1) exit 2 }
    ' "$diagnostic/launcher.original.mjs" > "$diagnostic/launcher.mjs"
    rm -f -- "$diagnostic/launcher.original.mjs"
  else
    # 原容器已不存在或需使用历史健康镜像时，才从该镜像读取入口。
    docker run --rm -i --network none --read-only --memory 128m --memory-swap 128m --pids-limit 64 \
    --entrypoint node "$1" --input-type=module > "$diagnostic/launcher.mjs" <<'JS'
import { readFileSync } from 'node:fs';
const source = readFileSync('start-built.mjs', 'utf8');
const call = "const prepared = await run(process.execPath, ['scripts/prepare-references.mjs']);";
if (source.split(call).length !== 2) throw new Error('Unsupported Dev rollback launcher');
process.stdout.write(source.replace(call, 'const prepared = 0; // 共享内容由 Dev 发布步骤统一写入。'));
JS
  fi
  test -s "$diagnostic/launcher.mjs"
  chmod 644 "$diagnostic/launcher.mjs"
  mv "$diagnostic/launcher.mjs" "$destination/${1#sha256:}.mjs"
}

stage() {
  local now
  now=$(date +%s%3N)
  [[ "$1" != total ]] || stage_start=$started
  local line="stage=$1 elapsed_ms=$((now - stage_start)) result=${2:-ok}"
  echo "$line"
  timings+="$line"$'\n'
  stage_start=$now
}

[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0
release=${1:?release directory is required}
expected_commit=${2:?commit is required}
app_dir=${3:?application directory is required}
runtime_dir=${4:?runtime directory is required}
[[ "$app_dir" == /apps/altflow && "$runtime_dir" == /var/lib/altflow ]] || { echo '拒绝非 Dev 部署路径。' >&2; exit 2; }
umask 077
diagnostic=$(mktemp -d "$runtime_dir/.jenkins-dev-diagnostic.XXXXXX")
finish_dev() {
  local result=$? file
  if (( result != 0 )); then
    for file in "$diagnostic"/*.log; do
      [[ -f "$file" ]] || continue
      tail -c 262144 "$file" > "$file.tail"
      mv "$file.tail" "$file"
    done
    echo "Dev 发布失败，诊断文件仅部署用户可读：$diagnostic（可能含敏感信息，请勿原样粘贴）" >&2
  else
    rm -rf -- "$diagnostic"
  fi
}
trap finish_dev EXIT
deploy_jenkins_dev "$release" "$expected_commit" "$app_dir" "$runtime_dir"
