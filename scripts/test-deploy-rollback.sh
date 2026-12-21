#!/usr/bin/env bash
# 用假 docker/flock 驱动 deploy-altflow-agent.sh 的 deploy_release，验证健康检查失败后的回滚。
# 不需要真实 docker、不连接任何服务器；运行：bash scripts/test-deploy-rollback.sh
set -Eeuo pipefail
script="$(cd "$(dirname "$0")" && pwd)/deploy-altflow-agent.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

repository='altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent'
new_id="sha256:$(printf 'a%.0s' {1..64})"
old_id="sha256:$(printf 'b%.0s' {1..64})"
stale_id="sha256:$(printf 'c%.0s' {1..64})"
export NEW_ID="$new_id" OLD_ID="$old_id" STALE_ID="$stale_id" REPOSITORY="$repository"

mkdir -p "$work/bin"
cat > "$work/bin/flock" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
# 假 docker：容器状态保存在 $FAKE_DIR/container（key=value）。
set -u
d="$FAKE_DIR"
echo "docker $*" >> "$d/calls.log"
c="$d/container"
get() { sed -n "s/^$1=//p" "$c" 2>/dev/null; }
set_kv() { grep -v "^$1=" "$c" > "$c.tmp" 2>/dev/null || true; echo "$1=$2" >> "$c.tmp"; mv "$c.tmp" "$c"; }
to_id() {
  case "$1" in
    "$REPOSITORY:new"|"$NEW_ID") echo "$NEW_ID" ;;
    "$REPOSITORY:old"|"$OLD_ID") echo "$OLD_ID" ;;
    "$REPOSITORY:stale") echo "$STALE_ID" ;;
    *) return 1 ;;
  esac
}
in_list() { [[ " ${2:-} " == *" $1 "* ]]; }
fmt=''
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [[ "${args[i]}" == --format ]] && fmt="${args[i + 1]}"
done
show_container() {
  [[ -f "$c" ]] || exit 1
  case "$fmt" in
    *Health.Status*) echo "$(get health)" ;;
    *State.Running*) echo "$(get running)" ;;
    *.Image*) echo "$(get image)" ;;
    *) ;;
  esac
}
case "$1" in
  pull) exit 0 ;;
  image)
    case "$2" in
      inspect)
        ref="${*: -1}"
        id="$(to_id "$ref")" || exit 1
        in_list "$id" "${FAKE_MISSING_IMAGES:-}" && exit 1
        [[ "$fmt" == *Id* ]] && echo "$id"
        exit 0 ;;
      ls)
        echo "$REPOSITORY new $NEW_ID"
        echo "$REPOSITORY old $OLD_ID"
        echo "$REPOSITORY stale $STALE_ID"
        exit 0 ;;
      rm) exit 0 ;;
    esac ;;
  container)
    case "$2" in
      inspect) show_container; exit 0 ;;
      ls) [[ -f "$c" ]] && echo fakecid; exit 0 ;;
    esac ;;
  inspect) show_container; exit 0 ;;
  stop) [[ -f "$c" ]] && set_kv running false; exit 0 ;;
  rm)
    [[ -f "$c" ]] || { [[ "$2" == -f ]] && exit 0; exit 1; }
    if [[ "$(get running)" == true && "$2" != -f ]]; then exit 1; fi
    rm -f "$c"; exit 0 ;;
  update) set_kv restart "${3}"; exit 0 ;;
  logs) echo "fake logs" ; exit 0 ;;
  run)
    if [[ " $* " == *" --rm "* ]]; then
      echo "$*" >> "$d/publish.log"
      [[ -f "$c" ]] && echo "published_while_running=$(get running)" >> "$d/publish.log"
      [[ -n "${FAKE_PUBLISH_FAIL:-}" ]] && exit 1
      exit 0
    fi
    image="${*: -1}"
    [[ -f "$c" ]] && { echo "Conflict. The container name is already in use" >&2; exit 125; }
    id="$(to_id "$image")" || exit 125
    echo "${*:1:$#-1}" >> "$d/run-args.log"
    echo "$id" >> "$d/run-images.log"
    in_list "$id" "${FAKE_RUN_FAIL_IMAGES:-}" && exit 125
    if in_list "$id" "${FAKE_UNHEALTHY_IMAGES:-}"; then health=starting; else health=healthy; fi
    printf 'image=%s\nhealth=%s\nrunning=true\nrestart=no\n' "$id" "$health" > "$c"
    echo fakecid; exit 0 ;;
esac
echo "fake docker: unsupported: $*" >&2
exit 99
EOF
chmod +x "$work/bin/docker" "$work/bin/flock"

failures=0
fail() { echo "FAIL [$scenario]: $*" >&2; failures=$((failures + 1)); }
expect() { [[ "$2" == "$3" ]] || fail "$1：期望 '$3'，实际 '$2'"; }

# run_case 名称 "初始容器镜像ID或空" "初始状态文件内容或空" 其余环境变量...
run_case() {
  scenario="$1"; local start_image="$2" state="$3"; shift 3
  case_dir="$work/$scenario"
  mkdir -p "$case_dir/app" "$case_dir/runtime" "$case_dir/fake"
  env_line='FAKE=1'
  for arg in "$@"; do [[ "$arg" == FAKE_ENV_LINE=* ]] && env_line="${arg#FAKE_ENV_LINE=}"; done
  echo "$env_line" > "$case_dir/app/.env"
  : > "$case_dir/fake/calls.log"
  if [[ -n "$start_image" ]]; then
    printf 'image=%s\nhealth=healthy\nrunning=true\nrestart=unless-stopped\n' "$start_image" > "$case_dir/fake/container"
  fi
  [[ -z "$state" ]] || printf '%s\n' "$state" > "$case_dir/runtime/.agent-healthy-images"
  set +e
  env PATH="$work/bin:$PATH" FAKE_DIR="$case_dir/fake" \
    AGENT_HEALTH_CHECK_ATTEMPTS=3 AGENT_HEALTH_CHECK_INTERVAL=0 "$@" \
    bash -c 'set -Eeuo pipefail; source "$1"; (deploy_release "$2" "$3" altflow-agent "$4")' _ \
    "$script" "$repository:new" "$case_dir/app" "$case_dir/runtime" > "$case_dir/out" 2>&1
  rc=$?
  set -e
  running_image="$(sed -n 's/^image=//p' "$case_dir/fake/container" 2>/dev/null || true)"
  running_flag="$(sed -n 's/^running=//p' "$case_dir/fake/container" 2>/dev/null || true)"
  restart="$(sed -n 's/^restart=//p' "$case_dir/fake/container" 2>/dev/null || true)"
  state_now="$(cat "$case_dir/runtime/.agent-healthy-images" 2>/dev/null || true)"
  # docker run 的参数（除镜像外）在每次启动之间必须完全一致。
  distinct_args="$(sort -u "$case_dir/fake/run-args.log" 2>/dev/null | wc -l | tr -d ' ' || true)"
}
out_has() { grep -q -- "$1" "$case_dir/out" || fail "输出缺少：$1"; }

# 1. 新版本健康
run_case healthy "$old_id" ""
expect 退出码 "$rc" 0
expect 运行镜像 "$running_image" "$new_id"
expect 重启策略 "$restart" unless-stopped
expect 状态文件 "$state_now" "$new_id $old_id"
grep -q "image rm $repository:stale" "$case_dir/fake/calls.log" || fail "未清理 stale 镜像"
! grep -q "image rm $repository:old" "$case_dir/fake/calls.log" || fail "清理误删了回滚镜像"
! grep -q "image rm $repository:new" "$case_dir/fake/calls.log" || fail "清理误删了当前镜像"

# 2. 新版本不健康，回滚成功
run_case rollback_ok "$old_id" ""  FAKE_UNHEALTHY_IMAGES="$new_id"
expect 退出码 "$rc" 1
expect 运行镜像 "$running_image" "$old_id"
expect 容器运行中 "$running_flag" true
expect 重启策略 "$restart" unless-stopped
expect 状态文件 "$state_now" "$old_id "
expect docker_run_次数 "$(wc -l < "$case_dir/fake/run-images.log" | tr -d ' ')" 2
expect docker_run_参数一致 "$distinct_args" 1
! grep -q "image rm" "$case_dir/fake/calls.log" || fail "失败发布不应触发清理"
out_has '新版本未通过健康检查，已回滚到上一个镜像'

# 3a. 首次部署（无容器、无状态文件），新版本不健康
run_case first_deploy "" "" FAKE_UNHEALTHY_IMAGES="$new_id"
expect 退出码 "$rc" 1
[[ ! -f "$case_dir/fake/container" ]] || fail "不应有容器残留运行"
expect docker_run_次数 "$(wc -l < "$case_dir/fake/run-images.log" | tr -d ' ')" 1
expect 状态文件 "$state_now" ""
out_has '没有可用的上一个已验证镜像'

# 3b. 状态文件有记录但旧镜像已被清理
run_case image_gone "" "$old_id " FAKE_UNHEALTHY_IMAGES="$new_id" FAKE_MISSING_IMAGES="$old_id"
expect 退出码 "$rc" 1
expect docker_run_次数 "$(wc -l < "$case_dir/fake/run-images.log" | tr -d ' ')" 1
out_has '没有可用的上一个已验证镜像'

# 4. 新版本和回滚版本都不健康
run_case rollback_bad "$old_id" "" FAKE_UNHEALTHY_IMAGES="$new_id $old_id"
expect 退出码 "$rc" 1
expect 容器运行中 "$running_flag" false
expect 重启策略 "$restart" no
expect 状态文件 "$state_now" "$old_id "
expect docker_run_次数 "$(wc -l < "$case_dir/fake/run-images.log" | tr -d ' ')" 2
out_has '回滚到上一个镜像也未通过健康检查'

# 5. docker run 本身失败也走回滚
run_case run_fails "$old_id" "" FAKE_RUN_FAIL_IMAGES="$new_id"
expect 退出码 "$rc" 1
expect 运行镜像 "$running_image" "$old_id"
expect 重启策略 "$restart" unless-stopped

# 6. 重复发布当前镜像且失败：回滚到状态文件里的上一个镜像，状态文件与实际运行一致
run_case redeploy_same "$new_id" "$new_id $old_id" FAKE_UNHEALTHY_IMAGES="$new_id"
expect 退出码 "$rc" 1
expect 运行镜像 "$running_image" "$old_id"
expect 重启策略 "$restart" unless-stopped
expect 状态文件 "$state_now" "$old_id $new_id"

# 7. 配置了共享 PostgreSQL：停旧容器前发布一次内容，且用 node 入口，不触发容器入口脚本
run_case publish_ok "$old_id" "" FAKE_ENV_LINE='ALTFLOW_DATABASE_URL=postgresql://u:p@h:5432/d'
expect 退出码 "$rc" 0
expect 运行镜像 "$running_image" "$new_id"
expect 发布次数 "$(grep -c -- '--rm' "$case_dir/fake/publish.log" | tr -d ' ')" 1
grep -q -- '--entrypoint node' "$case_dir/fake/publish.log" || fail "发布必须覆盖入口为 node"
grep -q -- 'scripts/publish-content.mjs' "$case_dir/fake/publish.log" || fail "未执行 publish-content"
grep -q 'published_while_running=true' "$case_dir/fake/publish.log" || fail "发布应在旧容器仍运行时执行"
out_has '发布 skill 与知识库到共享 PostgreSQL'

# 7b. 旧变量名同样触发发布
run_case publish_legacy_name "$old_id" "" FAKE_ENV_LINE='ALTFLOW_CONTENT_DATABASE_URL=postgresql://u:p@h:5432/d'
expect 退出码 "$rc" 0
expect 发布次数 "$(grep -c -- '--rm' "$case_dir/fake/publish.log" | tr -d ' ')" 1

# 8. 发布失败：中止发布，旧容器不被停止、不启动新容器
run_case publish_fails "$old_id" "" FAKE_ENV_LINE='ALTFLOW_DATABASE_URL=postgresql://u:p@h:5432/d' FAKE_PUBLISH_FAIL=1
expect 退出码 "$rc" 1
expect 运行镜像 "$running_image" "$old_id"
expect 容器运行中 "$running_flag" true
! grep -q "docker stop" "$case_dir/fake/calls.log" || fail "发布失败不应停止旧容器"
[[ ! -s "$case_dir/fake/run-images.log" ]] || fail "发布失败不应启动新容器"
out_has '已中止发布，旧容器保持运行'

# 9. 未配置共享库：不发布，行为与之前一致
run_case no_publish "$old_id" ""
expect 退出码 "$rc" 0
[[ ! -s "$case_dir/fake/publish.log" ]] || fail "未配置 PostgreSQL 时不应发布"

run_case trace_unavailable "$old_id" "" FAKE_ENV_LINE='ALTFLOW_TRACE_STORE=postgres' FAKE_PUBLISH_FAIL=1
expect 退出码 "$rc" 1
expect 运行镜像 "$running_image" "$old_id"
expect 容器运行中 "$running_flag" true
grep -q 'scripts/trace-storage.mjs preflight' "$case_dir/fake/calls.log" || fail "未执行 Trace 预检"
! grep -q "docker stop" "$case_dir/fake/calls.log" || fail "Trace 预检失败不应停止旧容器"
out_has 'Trace 数据库预检未通过'

if (( failures )); then
  echo "共 $failures 项失败" >&2
  exit 1
fi
echo 'PASS: 健康发布、回滚成功、无上一个镜像、回滚也失败、docker run 失败、重复发布失败、Trace 预检失败、共享库发布成功与失败、未配置共享库；退出码/运行镜像/状态文件/重启策略/run 参数一致均符合预期。'
