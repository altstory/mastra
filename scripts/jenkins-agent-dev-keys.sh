#!/usr/bin/env bash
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
