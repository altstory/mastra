#!/usr/bin/env bash
# Jenkins Prod 镜像增量构建；依赖层与应用层使用不同指纹和 Prod 独立标签。
set -Eeuo pipefail
cd "$(dirname "$0")/.."

commit=$(git rev-parse HEAD)
[[ "$commit" =~ ^[a-f0-9]{40}$ && "$commit" == "${RELEASE_SHA:?}" ]] || { echo '检出提交与发布版本不一致。' >&2; exit 2; }
git diff --quiet HEAD -- || { echo '拒绝构建包含未提交修改的工作区。' >&2; exit 2; }
repository=${ACR_IMAGE:?}
[[ "$repository" == altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-prod ]] || { echo '拒绝使用非 Prod 镜像仓库。' >&2; exit 2; }
builder=${BUILDX_BUILDER:?}
cache_ref=${ACR_CACHE_REF:?}
cache_repository=altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-deps
[[ "$cache_ref" == "$cache_repository:jenkins-prod-build-cache-v1" ]] || { echo 'Prod BuildKit 缓存引用不匹配。' >&2; exit 2; }
runtime_cache_ref="$cache_repository:jenkins-prod-runtime-cache-v1"

# 以实际裁剪的后端 workspace 为边界，并补齐 Dockerfile 显式使用的公共文件。
# Prod 仍携带应用与内容；运行指纹继续覆盖它们，不能套用 Dev 的独立内容发布口径。
prod_inputs() {
  local -a inputs=(
    "${workspace_inputs[@]}"
    Dockerfile.jenkins.prod.incremental .dockerignore turbo.json tsconfig*.json LICENSE.md
    packages/_vendored/oidc-stub.ts
    apps/altflow/scripts/build-deps.mjs
    scripts/build-jenkins-agent-prod-image.sh
    scripts/prepare-jenkins-agent-dev.cjs scripts/prepare-jenkins-agent-dev.test.cjs
    scripts/fetch-jenkins-agent-dev-dependencies.cjs
    scripts/jenkins-agent-dev-cache.test.cjs scripts/jenkins-agent-dev-resources.test.cjs
    scripts/commonjs-tsc-fixer.js scripts/check-studio-i18n.mjs
    scripts/generate-package-docs.ts scripts/package-docs-source-map.ts
    scripts/altflow-agent-entrypoint.sh
  )
  if [[ "$2" == runtime ]]; then
    inputs+=(apps/altflow migrations/002_trace_archive.sql)
  fi
  git -c core.quotePath=false ls-tree -r "$1" -- "${inputs[@]}"
}

export LC_ALL=C
output_arg=${1:?用法：build-jenkins-agent-prod-image.sh <输出目录>}
[[ ! -e "$output_arg" ]] || { echo '构建输出目录已存在。' >&2; exit 2; }
mkdir -p "$output_arg"
output=$(cd "$output_arg" && pwd)
[[ "$output" != "$PWD" && "$output" != "$PWD/"* ]] || { echo '构建输出目录必须位于源码上下文之外。' >&2; exit 2; }
trap 'rm -f "$output/inspect-error"' EXIT

# prepare 会按源码 import 保留开发依赖，必须把真实裁剪结果纳入缓存身份。
# 这一步只裁剪和校验，不下载安装或编译依赖；后续构建直接复用其本地缓存层。
docker buildx build --builder "$builder" --platform linux/amd64 --provenance=false \
  --file Dockerfile.jenkins.prod.incremental --target prod-dependency-inputs \
  --cache-from "type=registry,ref=$cache_ref" \
  --output "type=local,dest=$output/dependency-inputs" .
[[ -s "$output/dependency-inputs/pnpm-lock.yaml" ]] || { echo '未导出实际裁剪锁文件。' >&2; exit 1; }
[[ -s "$output/dependency-inputs/package.json" && -s "$output/dependency-inputs/apps/altflow/package.json" ]] || { echo '裁剪输出缺少根或应用清单，拒绝复用依赖。' >&2; exit 1; }
# 从已校验的裁剪输出获取路径，不以全仓目录猜测后端闭包；保留新增或移动 workspace 的失效能力。
find "$output/dependency-inputs" -type f -name package.json -print0 > "$output/workspace-manifests"
workspace_inputs=()
while IFS= read -r -d '' manifest; do
  relative=${manifest#"$output/dependency-inputs/"}
  [[ "$relative" != package.json && "$relative" != apps/altflow/package.json ]] || continue
  workspace_inputs+=(":(literal)${relative%/package.json}")
done < "$output/workspace-manifests"
[[ ${#workspace_inputs[@]} -gt 0 ]] || { echo '裁剪输出缺少后端 workspace，拒绝复用依赖。' >&2; exit 1; }
metadata_key=$(cd "$output/dependency-inputs" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)
deps_key=$({ printf '%s\n' prod-workspace-v2 "$metadata_key"; prod_inputs "$commit" deps; } | sha256sum | cut -d' ' -f1)
# 镜像 revision 标签必须与发布提交一致；同一提交重试才直接复用最终镜像。
runtime_key=$({ printf '%s\n' "$commit" "$deps_key"; prod_inputs "$commit" runtime; } | sha256sum | cut -d' ' -f1)
deps_image="$cache_repository:jenkins-prod-deps-v1-$deps_key"
runtime_image="$repository:jenkins-prod-runtime-v1-$runtime_key"
release_tag="$repository:jenkins-prod-$commit"

image_exists() {
  local reference=$1
  if docker buildx imagetools inspect "$reference" > "$output/inspect-result" 2> "$output/inspect-error"; then
    return 0
  fi
  if grep -Eiq 'manifest unknown|MANIFEST_UNKNOWN|no such manifest' "$output/inspect-error" || grep -Fq "$reference: not found" "$output/inspect-error"; then
    return 1
  fi
  echo "无法确认 ACR 镜像状态：$reference；请检查认证、网络和仓库权限。" >&2
  cat "$output/inspect-error" >&2
  exit 1
}

deps_cache_args=(
  --cache-from "type=registry,ref=$cache_ref"
  --cache-to "type=registry,ref=$cache_ref,mode=max,image-manifest=true,oci-mediatypes=true,compression=zstd,compression-level=1"
)

if image_exists "$deps_image"; then
  echo "Prod 后端依赖层命中：$deps_key"
else
  echo "Prod 后端依赖层未命中，开始构建：$deps_key"
  docker buildx build --builder "$builder" --platform linux/amd64 --provenance=false \
    --file Dockerfile.jenkins.prod.incremental --target prod-deps-release \
    "${deps_cache_args[@]}" --tag "$deps_image" --push .
fi

if image_exists "$runtime_image"; then
  echo "Prod 运行镜像命中：$runtime_key"
else
  echo "Prod 当前提交运行层未命中，基于当前源码构建：$runtime_key"
  docker buildx build --builder "$builder" --platform linux/amd64 --provenance=false \
    --file Dockerfile.jenkins.prod.incremental --target runtime \
    --build-arg "PROD_DEPS_IMAGE=$deps_image" \
    --build-arg "RELEASE_SHA=$commit" --build-arg "RUNTIME_KEY=$runtime_key" \
    --secret id=modelhub_api_key,env=ALTFLOW_MODELHUB_API_KEY \
    --cache-from "type=registry,ref=$cache_ref" \
    --cache-from "type=registry,ref=$runtime_cache_ref" \
    --cache-to "type=registry,ref=$runtime_cache_ref,mode=max,image-manifest=true,oci-mediatypes=true,compression=zstd,compression-level=1" \
    --tag "$runtime_image" --push .
fi

docker buildx imagetools inspect "$runtime_image" > "$output/runtime-descriptor"
digest=$(awk '$1 == "Digest:" { print $2; exit }' "$output/runtime-descriptor")
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo 'ACR 未返回有效运行镜像 digest。' >&2; exit 1; }
image="$repository@$digest"
if image_exists "$release_tag"; then
  release_digest=$(awk '$1 == "Digest:" { print $2; exit }' "$output/inspect-result")
  [[ "$release_digest" == "$digest" ]] || { echo '提交标签已指向其他镜像，拒绝覆盖。' >&2; exit 1; }
else
  docker buildx imagetools create --prefer-index=false --tag "$release_tag" "$image"
fi
docker buildx imagetools create --prefer-index=false --tag "$repository:latest" "$image"
printf '%s\n' "$image" > ../prod-release-image.txt
printf 'commit=%s\ndeps=%s\nruntime=%s\nimage=%s\n' "$commit" "$deps_key" "$runtime_key" "$image" > "$output/build-summary.txt"
cp "$output/build-summary.txt" ../prod-build-summary.txt
echo 'Prod 固定 digest 镜像已生成，latest 与提交标签已指向同一镜像。'
