ARG BASE_IMAGE=avenrail:opencode
FROM ${BASE_IMAGE}
ARG CLAUDE_CODE_VERSION=2.1.330
USER root
RUN npm install --global "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    && test "$(claude --version)" = "${CLAUDE_CODE_VERSION} (Claude Code)"
USER node
