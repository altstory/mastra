#!/usr/bin/env bash
set -euo pipefail
umask 077
exec 8>/run/altflow-trace-maintenance.lock
flock -n 8 || exit 0
app_env=/apps/altflow/.env
secrets=/etc/altflow-trace
image=$(docker inspect --format '{{.Image}}' altflow-agent)
[[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]]
grep -Eq '^ALTFLOW_TRACE_STORE=postgres$' "$app_env" || exit 0
docker exec altflow-agent test -r scripts/trace-storage.mjs || exit 0
# Supply only the variables used by the job. The maintenance login is never mounted into Agent.
run_job() {
  local keys='^(ALTFLOW_TRACE_STORE|ALTFLOW_TRACE_ARCHIVE_PREFIX|ALTFLOW_ENV)='
  case "$1" in
    deletions) keys+='|^ALTFLOW_(CONTENT_)?DATABASE_URL=' ;;
    ensure) ;;
    *) keys+='|^ALTFLOW_OSS_[A-Z_]+=' ;;
  esac
  docker run --rm --init --network host --user 1000:1000 --memory 768m --cpus=0.5 \
    --env-file <(grep -E "$keys" "$app_env") \
    --volume "$secrets/maintenance.url:/run/trace.url:ro" --env ALTFLOW_TRACE_URL_FILE=/run/trace.url \
    --entrypoint node "$image" --import tsx scripts/trace-storage.mjs "$@"
}
run_job deletions
if [[ "${1:-}" == hourly ]]; then
  run_job ensure
  run_job archive
  run_job verify
  if [[ -f "$secrets/enable-release" ]]; then run_job release --apply; fi
  if [[ -f "$secrets/enable-retention" ]]; then
    run_job retire --apply
    run_job drop --apply
    run_job collect --apply
  fi
fi
