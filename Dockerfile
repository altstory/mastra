# syntax=docker/dockerfile:1.7

ARG ALTFLOW_AGENT_DEPS_IMAGE=altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent-deps:latest

FROM ${ALTFLOW_AGENT_DEPS_IMAGE} AS workspace

ENV COREPACK_HOME=/opt/corepack \
    ALTFLOW_RUNTIME_ROOT=/tmp/altflow-agent-runtime
WORKDIR /opt/mastra

COPY . .

FROM workspace AS test

RUN pnpm --filter @internal/altflow typecheck
RUN pnpm --filter @internal/altflow test
RUN pnpm --filter @internal/altflow test:tools

FROM test AS build

RUN --mount=type=secret,id=modelhub_api_key,required=true \
    ALTFLOW_MODELHUB_API_KEY="$(cat /run/secrets/modelhub_api_key)" \
    pnpm --filter @internal/altflow build

FROM altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/node:24.22.3-bookworm-slim AS runtime

ENV NODE_ENV=production \
    ALTFLOW_RUNTIME_ROOT=/var/lib/altflow \
    STUDIO_PORT=4111

WORKDIR /opt/mastra/apps/altflow
COPY --from=build --chown=1000:1000 /opt/mastra /opt/mastra

RUN mkdir -p /var/lib/altflow \
    && chown -R 1000:1000 /var/lib/altflow

USER 1000:1000
EXPOSE 4111
HEALTHCHECK --interval=20s --timeout=5s --start-period=15m --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:4111/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/bin/sh", "/opt/mastra/scripts/altflow-agent-entrypoint.sh"]
