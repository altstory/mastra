#!/usr/bin/env bash
set -Eeuo pipefail
source "$(dirname "$0")/build-flow-agent.sh"
dockerfile="$(cd "$(dirname "$0")/.." && pwd)/Dockerfile.flow"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
git init -q
mkdir -p apps/altflow/{knowledge/library,skills} packages/core/src
printf '{}\n' > apps/altflow/knowledge/library/manifest.json
printf 'initial\n' > packages/core/src/agent.ts
manifest() {
  printf '{\n  "scripts": {\n    "build": "%s",\n    "test": "%s",\n    "test:tools": "%s"\n  },\n  "dependencies": { "zod": "%s" }\n}\n' "$@"
}
manifest tsc vitest node 4.0.0 > apps/altflow/package.json
cp apps/altflow/package.json docker-manifest.json
node "$flow_manifest_script" < apps/altflow/package.json > fingerprint-manifest.json
node "$flow_manifest_script" docker-manifest.json
cmp docker-manifest.json fingerprint-manifest.json
rm docker-manifest.json fingerprint-manifest.json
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
    git update-index --add --cacheinfo 100644 "$(printf '%s\n' "${3:-changed}" | git hash-object -w --stdin)" "$path"
  fi
  flow_keys "$(git write-tree)"
  [[ "$deps_key" == "$deps" ]] || changes+=D
  [[ "$runtime_key" == "$runtime" ]] || changes+=R
  [[ "$content_key" == "$content" ]] || changes+=C
  [[ "$publisher_key" == "$publisher" ]] || changes+=P
  [[ "$changes" == "$expected" ]] || { echo "FAIL: $path expected '$expected', got '$changes'"; exit 1; }
}

for path in README.md docs/src/说明.mdx apps/altflow/docs/guide.md .changeset/update.md \
  .oxfmtrc.json oxlint.config.ts \
  packages/playground/src/chat.tsx packages/playground-ui/src/图谱.tsx packages/playground-ui/theme.css \
  mastracode/factory-ui/src/view.tsx .yunxiao/altflow-agent.yml scripts/deploy-altflow-agent.sh \
  scripts/test-deploy-rollback.sh Jenkinsfile.dev Dockerfile.jenkins.dev.incremental JENKINS_AGENT_DEV_DEPLOY.md \
  scripts/build-jenkins-agent-dev.sh scripts/test-utils/jenkins-agent-dev-docker.cjs \
  migrations/004_trace_discovery_permissions.sql migrations/README.md; do
  check "$path" ''
done
for path in $(grep -o 'migrations/[^ ]*\.sql' "$dockerfile" | sort -u); do
  check "$path" DRP
done
check apps/altflow/package.json R "$(manifest tsc 'vitest run' 'node --test new.test.mjs' 4.0.0)"
for name in test:script-shadow test:references test:new-suite; do
  changed_manifest=$(manifest tsc vitest node 4.0.0 | node -e 'let text="";process.stdin.on("data",x=>text+=x).on("end",()=>{const m=JSON.parse(text);m.scripts[process.argv[1]]="node --test extra.mjs";console.log(JSON.stringify(m,null,4));});' "$name")
  check apps/altflow/package.json R "$changed_manifest"
done
check apps/altflow/package.json R "$(manifest tsc vitest node 4.0.0 | node -e 'let text="";process.stdin.on("data",x=>text+=x).on("end",()=>{const m=JSON.parse(text);delete m.scripts.test;delete m.scripts["test:tools"];console.log(JSON.stringify(m));});')"
check apps/altflow/package.json DRP "$(manifest tsc vitest node 4.0.0 | node -e 'let text="";process.stdin.on("data",x=>text+=x).on("end",()=>{const m=JSON.parse(text);m.scripts["test-runtime"]="node start.mjs";console.log(JSON.stringify(m));});')"
check apps/altflow/package.json DRP "$(manifest tsc vitest node 4.1.0)"
check apps/altflow/package.json DRP "$(manifest 'tsc -b' vitest node 4.0.0)"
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
  packages/playground/package.json pnpm-lock.yaml Dockerfile.flow \
  apps/altflow/scripts/build-flow-runtime.mjs integrations/altflow-tools/src/index.ts; do
  check "$path" DRP
done
check scripts/flow-deps-manifest.mjs DRP
echo 'PASS: docs, Studio, content, application, framework, dependencies and deletion'
