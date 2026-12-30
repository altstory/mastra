#!/usr/bin/env bash
set -Eeuo pipefail
flow_manifest_script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/flow-deps-manifest.mjs"

# Both keys must ignore the same non-runtime inputs, or an unchanged base still causes a rollout.
flow_inputs() {
  git -c core.quotePath=false ls-tree -r "$1" | awk -F '\t' -v layer="$2" '
    $2 ~ /^(\.yunxiao|\.changeset|\.github)\// { next }
    $2 ~ /^(README|AGENTS|CONTRIBUTING|CODE_OF_CONDUCT|CHANGELOG)\.md$/ { next }
    $2 ~ /^(\.oxfmtrc\.json|oxlint\.config\.ts)$/ { next }
    $2 ~ /^scripts\/(deploy-altflow-agent\.sh|altflow-deployment\.md|test-flow-agent\.sh|test-deploy-[^\/]*\.sh)$/ { next }
    $2 ~ /^(Jenkinsfile|Dockerfile\.jenkins|JENKINS_|scripts\/([^\/]*\/)?[^\/]*jenkins)/ { next }
    $2 ~ /^migrations\// && $2 != "migrations/002_trace_archive.sql" { next }
    $2 ~ /^apps\/altflow\/(skills\/|knowledge\/library\/|docs\/|README\.md$)/ { next }
    $2 ~ /^(docs|packages\/playground(-ui)?|mastracode\/factory-ui)\// && $2 !~ /\/(package\.json|turbo\.json|pnpm-workspace\.yaml|pnpm-lock\.yaml)$/ { next }
    layer == "deps" && $2 ~ /^scripts\/(altflow-agent-entrypoint|build-flow-agent)\.sh$/ { next }
    layer == "deps" && $2 ~ /^apps\/altflow\// && $2 !~ /^apps\/altflow\/scripts\/(build-deps|build-flow-runtime|agent-build\.test)\.mjs$/ { next }
    { print }
  '
  # Hash the same manifest that Dockerfile.flow installs.
  if [[ "$2" == deps ]]; then
    git show "$1:apps/altflow/package.json" | node "$flow_manifest_script"
  fi
}

flow_keys() {
  local commit="$1"
  export LC_ALL=C
  runtime_key=$(flow_inputs "$commit" runtime | sha256sum | cut -d' ' -f1)
  content_key=$(git -c core.quotePath=false ls-tree -r "$commit" -- apps/altflow/skills apps/altflow/knowledge/library | sha256sum | cut -d' ' -f1)
  deps_key=$(flow_inputs "$commit" deps | sha256sum | cut -d' ' -f1)
  publisher_key=$({
    printf '%s\n' "$deps_key"
    git -c core.quotePath=false ls-tree -r "$commit" -- \
      apps/altflow/scripts/{publish-content,prepare-references,import-library,publish-creator-skills,environment}.mjs \
      apps/altflow/src/mastra/{content-storage,embedding,modelhub-url,services/shared-skills}.ts
  } | sha256sum | cut -d' ' -f1)
}

prepare_release() {
  local commit="$1" dir="$2"
  flow_keys "$commit"
  mkdir "$dir"
  git archive "$commit" -- apps/altflow/skills apps/altflow/knowledge/library scripts/deploy-altflow-agent.sh | tar -xf - -C "$dir"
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
  mkdir .flow-build
  if docker manifest inspect "$deps_image" >/dev/null 2>&1; then
    printf 'FROM %s AS flow-deps-release\n' "$deps_image" > .flow-build/deps.Dockerfile
    echo '依赖指纹命中，复用依赖镜像。'
  else
    cp Dockerfile.flow .flow-build/deps.Dockerfile
    echo '依赖指纹未命中，生成依赖镜像。'
  fi
  if docker manifest inspect "$runtime_image" >/dev/null 2>&1; then
    printf 'FROM %s AS runtime\n' "$runtime_image" > .flow-build/runtime.Dockerfile
    echo '运行指纹命中，复用相同代码镜像。'
    return
  fi
  head -1 Dockerfile.flow > .flow-build/runtime.Dockerfile
  printf 'FROM %s:flow-deps-%s AS runtime\n' "$repository" "$commit" >> .flow-build/runtime.Dockerfile
  sed '1,/^FROM flow-deps-release AS runtime$/d' Dockerfile.flow >> .flow-build/runtime.Dockerfile
  grep -q '^COPY --link apps/altflow/' .flow-build/runtime.Dockerfile
  printf '\nLABEL org.opencontainers.image.revision=%s cn.altflow.runtime-key=%s\n' "$commit" "$runtime_key" >> .flow-build/runtime.Dockerfile
}

[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0
commit=$(git rev-parse HEAD)
[[ "$commit" == "$CI_COMMIT_SHA" && "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo '流水线提交与工作区不一致';exit 1; }
repository=altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent
if [[ "${1:-}" == finalize ]]; then
  flow_keys "$commit"
  for pair in "flow-deps-$commit flow-deps-$deps_key" "$commit flow-runtime-$runtime_key"; do
    read -r source target <<< "$pair"
    if ! docker manifest inspect "$repository:$target" >/dev/null 2>&1; then
      docker manifest create "$repository:$target" "$repository:$source" >/dev/null
      docker manifest push "$repository:$target" >/dev/null
    fi
  done
  echo '依赖与运行镜像指纹已发布。'
else
  git diff --quiet HEAD -- || { echo '工作区包含非提交内容';exit 1; }
  prepare_native_build "$commit" "$repository"
fi
