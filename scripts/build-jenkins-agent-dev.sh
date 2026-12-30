#!/usr/bin/env bash
# Jenkins Dev 增量构建入口；Codeup 的指纹函数只读复用，镜像标签独立。
set -Eeuo pipefail
cd "$(dirname "$0")/.."
source scripts/jenkins-agent-dev-keys.sh

commit=$(git rev-parse HEAD)
[[ "$commit" =~ ^[a-f0-9]{40}$ && "$commit" == "${RELEASE_SHA:?}" ]] || { echo '检出提交与发布版本不一致。' >&2; exit 2; }
git diff --quiet HEAD -- || { echo '拒绝构建包含未提交修改的工作区。' >&2; exit 2; }
repository=${ACR_IMAGE:?}
[[ "$repository" == altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent ]] || { echo '拒绝使用非 Dev 镜像仓库。' >&2; exit 2; }
builder=${BUILDX_BUILDER:?}
output=${1:?output directory is required}
[[ ! -e "$output" ]] || { echo '发布输出目录已存在。' >&2; exit 2; }
mkdir -p "$output"
output=$(cd "$output" && pwd)
trap 'rm -f "$output/inspect-error"' EXIT

# 复用既有范围规则；加入构建口径版本，禁止把 Codeup/旧 Jenkins 产物当作新依赖基座。
flow_keys "$commit"
deps_key=$(printf '%s\n' jenkins-dev-incremental-v2 "$deps_key" | sha256sum | cut -d' ' -f1)
runtime_key=$(printf '%s\n' "$deps_key" "$runtime_key" | sha256sum | cut -d' ' -f1)
publisher_key=$(printf '%s\n' "$deps_key" "$publisher_key" | sha256sum | cut -d' ' -f1)
deps_image="$repository:jenkins-dev-deps-v2-$deps_key"
runtime_image="$repository:jenkins-dev-runtime-v2-$runtime_key"
release_image="$repository:jenkins-dev-$commit"

# 仅明确的 manifest 不存在才视为未命中；认证、限流、网络错误必须中止。
image_exists() {
  if docker buildx imagetools inspect "$1" > "$output/inspect-result" 2> "$output/inspect-error"; then
    return 0
  fi
  if grep -Eiq 'manifest unknown|MANIFEST_UNKNOWN|no such manifest' "$output/inspect-error" ||
    grep -Fq "$1: not found" "$output/inspect-error"; then
    return 1
  fi
  echo '无法确认 ACR 镜像状态，请检查认证、网络和仓库权限。' >&2
  exit 1
}

if image_exists "$deps_image"; then
  echo "依赖镜像命中：$deps_key"
else
  echo "构建依赖镜像：$deps_key"
  docker buildx build --builder "$builder" --platform linux/amd64 --provenance=false \
    --file Dockerfile.jenkins.dev.incremental --target dev-deps-release \
    --cache-from "type=registry,ref=$repository:jenkins-dev-deps-cache-v2" \
    --cache-to "type=registry,ref=$repository:jenkins-dev-deps-cache-v2,mode=max,image-manifest=true,oci-mediatypes=true,compression=zstd,compression-level=1" \
    --tag "$deps_image" --push .
fi

if image_exists "$runtime_image"; then
  echo "运行镜像命中：$runtime_key"
else
  # 生成文件放在上下文之外，避免凭据、发布包或生成文件进入镜像。
  head -1 Dockerfile.jenkins.dev.incremental > "$output/runtime.Dockerfile"
  printf 'FROM %s AS runtime\n' "$deps_image" >> "$output/runtime.Dockerfile"
  sed '1,/^FROM dev-deps-release AS runtime$/d' Dockerfile.jenkins.dev.incremental >> "$output/runtime.Dockerfile"
  docker buildx build --builder "$builder" --platform linux/amd64 --provenance=false \
    --file "$output/runtime.Dockerfile" --target runtime \
    --build-arg "RELEASE_SHA=$commit" --build-arg "RUNTIME_KEY=$runtime_key" \
    --tag "$runtime_image" --push .
fi

# 查询得到的 digest 固定后，标签发布和 ECS 部署均使用同一份产物。
docker buildx imagetools inspect "$runtime_image" > "$output/runtime-descriptor"
digest=$(awk '$1 == "Digest:" { print $2; exit }' "$output/runtime-descriptor")
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo 'ACR 未返回有效运行镜像 digest。' >&2; exit 1; }
image="$repository@$digest"
docker buildx imagetools create --prefer-index=false --tag "$release_image" "$image"
if [[ "${BUILD_BRANCH:?}" == altflow ]]; then
  docker buildx imagetools create --prefer-index=false --tag "$repository:jenkins-dev-latest" "$image"
fi

release="$output/release"
mkdir "$release"
git archive "$commit" -- apps/altflow/skills apps/altflow/knowledge/library \
  scripts/deploy-jenkins-agent-dev.sh scripts/deploy-altflow-agent.sh | tar -xf - -C "$release"
[[ -z $(find "$release" -type l -print -quit) ]] || { echo '发布包不允许包含符号链接。' >&2; exit 1; }
git show -s --format=%ct "$commit" > "$release/commit-time"
printf '%s %s %s %s\n' "$commit" "$runtime_key" "$content_key" "$publisher_key" > "$release/release.txt"
printf '%s\n' "$image" > "$release/image.txt"
(cd "$release" && find apps scripts release.txt commit-time image.txt -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > checksums)
tar -czf "$output/jenkins-agent-dev-release.tar.gz" -C "$release" .
printf 'commit=%s\ndeps=%s\nruntime=%s\ncontent=%s\npublisher=%s\nimage=%s\n' \
  "$commit" "$deps_key" "$runtime_key" "$content_key" "$publisher_key" "$image" > "$output/build-summary.txt"
echo 'Jenkins Dev 镜像与独立内容发布包已生成。'
