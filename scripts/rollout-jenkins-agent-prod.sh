#!/usr/bin/env bash
set -Eeuo pipefail
set +x

# Jenkins 凭据只用于 SSH 进程与临时 Docker 登录目录，不写入仓库或发布台账。
# 仅输出固定校验项和说明，不能把凭据、私钥路径或远端返回值拼进错误信息。
validation_error() {
  printf 'Prod 部署入口校验失败：%s。\n' "$1" >&2
  exit 2
}
for variable in SSH_KEY SSH_USER ACR_USERNAME ACR_PASSWORD RELEASE_IMAGE RELEASE_ID; do
  [[ -n "${!variable:-}" ]] || validation_error "$variable 未设置或为空"
done
[[ "$SSH_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || validation_error 'SSH_USER 格式不符合部署用户规则，请检查 SSH 凭据的 Username'
[[ ! "$ACR_USERNAME" =~ [[:cntrl:]] ]] || validation_error 'ACR_USERNAME 含控制字符，请检查 ACR 凭据的 Username（不能含换行等控制字符）'
# 用户名作为 POSIX Shell 单引号参数传递；内部单引号先结束引用、转义，再重新引用。
acr_username_escaped="${ACR_USERNAME//\'/\'\\\'\'}"
[[ "$RELEASE_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]{0,95}$ ]] || validation_error 'RELEASE_ID 格式不符合发布编号规则'
repository=altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-prod
[[ "$RELEASE_IMAGE" == "$repository"@sha256:* && "${RELEASE_IMAGE##*@sha256:}" =~ ^[a-f0-9]{64}$ ]] || validation_error 'RELEASE_IMAGE 必须为 Prod 应用仓库的固定 digest'
helper="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy-jenkins-agent-prod.sh"
test -r "$helper" || validation_error 'deploy_helper 部署脚本不存在或不可读'
temporary="$(mktemp -d)"
ssh_config="$temporary/config"
declare -A remote_directories=()
hosts=(harness-ecs1 harness-ecs2)

cleanup() {
  result=$?
  trap - EXIT INT TERM
  for host in "${hosts[@]}"; do
    remote_dir="${remote_directories[$host]:-}"
    if [[ -n "$remote_dir" ]]; then
      if (( result != 0 )); then
        remote_action "$host" abort || printf '警告：%s 会话未能自动结束，需核对 pending.json/SSH 状态。\n' "$host" >&2
      fi
      ssh -F "$ssh_config" -J jump "$host" "rm -rf -- '$remote_dir'" || printf '警告：%s 临时认证目录需人工清理。\n' "$host" >&2
    fi
  done
  rm -rf -- "$temporary"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# 显式让跳板与目标同时使用 Jenkins 凭据；不要求把私钥放到跳板上。
[[ "$SSH_KEY" != *$'\n'* && "$SSH_KEY" != *'"'* && "$SSH_KEY" != *'\\'* ]] || validation_error 'SSH_KEY 文件路径含 SSH 配置不支持的字符'
cat > "$ssh_config" <<EOF
Host jump harness-ecs1 harness-ecs2
    User $SSH_USER
    IdentityFile "$SSH_KEY"
    IdentitiesOnly yes
    IdentityAgent none
    BatchMode yes
    StrictHostKeyChecking yes
    ConnectTimeout 15
    ServerAliveInterval 15
    ServerAliveCountMax 3
Include "$HOME/.ssh/config"
EOF
chmod 600 "$ssh_config"

remote_action() {
  local host="$1" action="$2" service="${3:-}" remote_dir="${remote_directories[$1]}"
  local remote_command="DOCKER_CONFIG='$remote_dir/auth' bash '$remote_dir/deploy.sh' '$action' '$RELEASE_ID' '$RELEASE_IMAGE'"
  if [[ -n "$service" ]]; then
    remote_command+=" '$service'"
  fi
  ssh -F "$ssh_config" -J jump "$host" "$remote_command"
}

# 两台全部通过预检后才拉取/摘流；不在命令行传密码。
printf 'Prod 部署入口参数校验通过，开始跳板 SSH 预检。\n'
for host in "${hosts[@]}"; do
  remote_dir="$(ssh -F "$ssh_config" -J jump "$host" 'umask 077; mktemp -d /tmp/altflow-prod.XXXXXXXX')"
  [[ "$remote_dir" =~ ^/tmp/altflow-prod\.[a-zA-Z0-9]{8}$ ]] || validation_error "remote_dir/$host 返回格式不符合临时目录规则"
  remote_directories[$host]="$remote_dir"
  scp -q -F "$ssh_config" -o ProxyJump=jump "$helper" "$host:$remote_dir/deploy.sh"
  remote_action "$host" preflight
done
for host in "${hosts[@]}"; do
  remote_dir="${remote_directories[$host]}"
  printf '%s' "$ACR_PASSWORD" | ssh -F "$ssh_config" -J jump "$host" \
    "umask 077; mkdir -p '$remote_dir/auth'; docker --config '$remote_dir/auth' login altstory-registry.cn-beijing.cr.aliyuncs.com --username '$acr_username_escaped' --password-stdin"
  remote_action "$host" prepare
done
# 首次接管先隔离所有旧副本的启动播种，再允许写入新共享内容。
for host in "${hosts[@]}"; do
  for service in agent-1 agent-2; do
    remote_action "$host" bootstrap "$service"
  done
done
# 两台都具备回滚条件后，只在首台发布共享内容；失败则不切换到新镜像。
remote_action harness-ecs1 publish
remote_action harness-ecs2 content-ready
for host in "${hosts[@]}"; do
  for service in agent-1 agent-2; do
    printf '开始滚动更新：%s / %s\n' "$host" "$service"
    remote_action "$host" rollout "$service"
  done
done
for host in "${hosts[@]}"; do
  remote_action "$host" verify
done
# 只有四个副本都验活后才允许清理任何一台的历史镜像。
for host in "${hosts[@]}"; do
  remote_action "$host" finalize
done
