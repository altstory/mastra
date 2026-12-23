#!/usr/bin/env bash
set -Eeuo pipefail
source "$(dirname "$0")/build-flow-agent.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
git init -q
mkdir -p apps/altflow/{knowledge/library,skills} packages/core/src
printf '{}\n' > apps/altflow/knowledge/library/manifest.json
printf 'initial\n' > packages/core/src/agent.ts
git add .
base=$(git write-tree)
flow_keys "$base"
deps=$deps_key runtime=$runtime_key content=$content_key publisher=$publisher_key

check() {
  local path="$1" expected="$2" changes=''
  git read-tree "$base"
  if [[ "$path" == -* ]]; then
    git update-index --force-remove -- "${path#-}"
  else
    git update-index --add --cacheinfo 100644 "$(printf 'changed\n' | git hash-object -w --stdin)" "$path"
  fi
  flow_keys "$(git write-tree)"
  [[ "$deps_key" == "$deps" ]] || changes+=D
  [[ "$runtime_key" == "$runtime" ]] || changes+=R
  [[ "$content_key" == "$content" ]] || changes+=C
  [[ "$publisher_key" == "$publisher" ]] || changes+=P
  [[ "$changes" == "$expected" ]] || { echo "FAIL: $path expected '$expected', got '$changes'"; exit 1; }
}

for path in README.md docs/src/说明.mdx apps/altflow/docs/guide.md .changeset/update.md \
  packages/playground/src/chat.tsx packages/playground-ui/src/图谱.tsx packages/playground-ui/theme.css \
  mastracode/factory-ui/src/view.tsx .yunxiao/altflow-agent.yml scripts/deploy-altflow-agent.sh; do
  check "$path" ''
done
check apps/altflow/knowledge/library/manifest.json C
check apps/altflow/skills/剧本/SKILL.md C
check apps/altflow/src/mastra/index.ts R
check apps/altflow/src/prompts/指令.md R
check scripts/altflow-agent-entrypoint.sh R
check apps/altflow/scripts/trace-storage.mjs R
for path in apps/altflow/scripts/{publish-content,prepare-references,import-library,publish-creator-skills,environment}.mjs \
  apps/altflow/src/mastra/{content-storage,embedding,modelhub-url,services/shared-skills}.ts; do
  check "$path" RP
done
for path in packages/core/src/agent.ts -packages/core/src/agent.ts packages/deployer/src/server/index.ts \
  packages/playground/package.json pnpm-lock.yaml apps/altflow/package.json Dockerfile.flow \
  apps/altflow/scripts/build-flow-runtime.mjs integrations/altflow-tools/src/index.ts; do
  check "$path" DRP
done
echo 'PASS: docs, Studio, content, application, framework, dependencies and deletion'
