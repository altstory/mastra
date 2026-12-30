#!/usr/bin/env bash
set -Eeuo pipefail
flow_scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

flow_keys() {
  local commit="$1" output="${2:?构建输入目录不能为空}" keys
  if command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
    keys=$(node "$flow_scripts/flow-build-inputs.mjs" "$commit" "$output") || return
  else
    local source container status=0
    source=$(mktemp -d)
    git archive "$commit" | tar -xf - -C "$source" || { rm -rf "$source"; return 2; }
    container=$(docker create -w /flow-source -e ALTFLOW_BUILD_SOURCE=/flow-source --entrypoint node \
      altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/node:24.22.3-bookworm-slim \
      /flow-source/scripts/flow-build-inputs.mjs "$commit" /flow-output) || { rm -rf "$source"; return 2; }
    docker cp "$source/." "$container:/flow-source" || status=$?
    if [[ "$status" == 0 ]]; then keys=$(docker start -a "$container") || status=$?; fi
    if [[ "$status" == 0 ]]; then docker cp "$container:/flow-output" "$output" || status=$?; fi
    docker rm "$container" >/dev/null || status=2
    rm -rf "$source"
    [[ "$status" == 0 ]] || return "$status"
  fi
  local name value
  while IFS='=' read -r name value; do
    [[ "$name" =~ ^(deps_key|runtime_key|content_key|publisher_key)$ && "$value" =~ ^[a-f0-9]{64}$ ]] || return 2
    printf -v "$name" '%s' "$value"
  done <<< "$keys"
}

manifest_exists() {
  local image="$1" attempt error
  local options=()
  [[ "${ALTFLOW_REGISTRY_INSECURE:-0}" != 1 ]] || options+=(--insecure)
  for attempt in 1 2 3; do
    if error=$(docker manifest inspect "${options[@]}" "$image" 2>&1); then return 0; fi
    if printf '%s\n' "$error" | grep -Eiq 'manifest unknown|no such manifest|manifest_unknown'; then return 1; fi
    if printf '%s\n' "$error" | grep -Eiq 'unauthorized|authentication required|denied|forbidden'; then
      echo '镜像查询鉴权失败，停止构建。' >&2
      return 2
    fi
    echo "镜像查询失败，第 $attempt 次尝试。" >&2
    [[ "$attempt" == 3 ]] || sleep "$attempt"
  done
  echo '镜像查询持续失败，停止构建；未按缓存未命中处理。' >&2
  return 2
}

prepare_release() {
  local commit="$1" dir="$2"
  mkdir .flow-build
  flow_keys "$commit" .flow-build/inputs
  printf '%s %s %s %s %s\n' "$commit" "$deps_key" "$runtime_key" "$content_key" "$publisher_key" > .flow-build/keys
  mkdir "$dir"
  cp -R .flow-build/inputs/content/apps "$dir/apps"
  git archive "$commit" -- scripts/deploy-altflow-agent.sh | tar -xf - -C "$dir"
  [[ -z $(find "$dir" -type l -print -quit) ]] || return 1
  git show -s --format=%ct "$commit" > "$dir/commit-time"
  printf '%s %s %s %s\n' "$commit" "$runtime_key" "$content_key" "$publisher_key" > "$dir/release.txt"
  (cd "$dir" && find apps scripts release.txt commit-time -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > checksums)
  echo "Agent 代码 $runtime_key 内容 $content_key 依赖 $deps_key"
}

prepare_native_build() {
  local commit="$1" repository="$2" deps_image runtime_image
  prepare_release "$commit" flow-release
  deps_image="$repository:flow-deps-$deps_key"
  runtime_image="$repository:flow-runtime-$runtime_key"
  local status
  if manifest_exists "$deps_image"; then
    printf 'FROM %s AS flow-deps-release\n' "$deps_image" > .flow-build/deps.Dockerfile
    echo '依赖指纹命中，复用依赖镜像。'
  else
    status=$?; [[ "$status" == 1 ]] || return "$status"
    cp Dockerfile.flow .flow-build/deps.Dockerfile
    echo '依赖指纹未命中，生成依赖镜像。'
  fi
  if manifest_exists "$runtime_image"; then
    printf 'FROM %s AS runtime\n' "$runtime_image" > .flow-build/runtime.Dockerfile
    echo '运行指纹命中，复用相同代码镜像。'
    return
  else
    status=$?; [[ "$status" == 1 ]] || return "$status"
  fi
  head -1 Dockerfile.flow > .flow-build/runtime.Dockerfile
  printf 'FROM %s:flow-deps-%s AS runtime\n' "$repository" "$commit" >> .flow-build/runtime.Dockerfile
  sed '1,/^FROM flow-deps-release AS runtime$/d' Dockerfile.flow >> .flow-build/runtime.Dockerfile
  grep -q '^COPY --link .flow-build/inputs/runtime/' .flow-build/runtime.Dockerfile
  printf '\nLABEL org.opencontainers.image.revision=%s cn.altflow.runtime-key=%s\n' "$commit" "$runtime_key" >> .flow-build/runtime.Dockerfile
}

[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0
commit=$(git rev-parse HEAD)
[[ "$commit" == "$CI_COMMIT_SHA" && "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo '流水线提交与工作区不一致';exit 1; }
repository=altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent
if [[ "${1:-}" == finalize ]]; then
  read -r prepared_commit deps_key runtime_key content_key publisher_key < .flow-build/keys
  [[ "$prepared_commit" == "$commit" && "$deps_key" =~ ^[a-f0-9]{64}$ && "$runtime_key" =~ ^[a-f0-9]{64}$ ]] || exit 1
  for pair in "flow-deps-$commit flow-deps-$deps_key" "$commit flow-runtime-$runtime_key"; do
    read -r source target <<< "$pair"
    if manifest_exists "$repository:$target"; then
      continue
    else
      status=$?; [[ "$status" == 1 ]] || exit "$status"
      docker manifest create "$repository:$target" "$repository:$source" >/dev/null
      docker manifest push "$repository:$target" >/dev/null
    fi
  done
  echo '依赖与运行镜像指纹已发布。'
else
  git diff --quiet HEAD -- || { echo '工作区包含非提交内容';exit 1; }
  prepare_native_build "$commit" "$repository"
fi
