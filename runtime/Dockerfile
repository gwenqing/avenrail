FROM node:22-bookworm-slim
ARG CODEX_VERSION=0.163.0
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv git lsof procps tini ca-certificates curl \
    && npm install --global @openai/codex@${CODEX_VERSION} \
    && curl -LsSf https://astral.sh/uv/install.sh | UV_INSTALL_DIR=/usr/local/bin sh \
    && apt-get clean && rm -r /var/lib/apt/lists/*
ARG OPENCODE_VERSION=1.19.6
ARG CLAUDE_CODE_VERSION=2.1.330
ARG CODEBUDDY_VERSION=2.185.0
RUN set -eu; \
    case "$(dpkg --print-architecture)" in \
        amd64) package=opencode-linux-x64-baseline ;; \
        arm64) package=opencode-linux-arm64 ;; \
        *) exit 1 ;; \
    esac; \
    npm install --global --omit=optional --ignore-scripts "$package@$OPENCODE_VERSION"; \
    ln -sf "$(npm root --global)/$package/bin/opencode" /usr/local/bin/opencode; \
    npm install --global "@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION" "@tencent-ai/codebuddy-code@$CODEBUDDY_VERSION"
WORKDIR /opt/avenrail
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY examples ./examples
COPY tests ./tests
COPY scripts ./scripts
COPY tsconfig*.json README.md AGENTS.md ./
RUN chmod 755 src/runtime/process-supervisor.py && npm run build \
    && chmod 0444 lib/build-identity.json \
    && mkdir -p /state /workspace /home/node/.codex && chown node:node /state /workspace /home/node/.codex
ENV AVENRAIL_CODEX_PATH=/usr/local/bin/codex AVENRAIL_PYTHON_PATH=/usr/bin/python3
USER node
RUN test "$(codex --version)" = "codex-cli $CODEX_VERSION" \
    && test "$(opencode --version)" = "$OPENCODE_VERSION" \
    && test "$(claude --version)" = "$CLAUDE_CODE_VERSION (Claude Code)" \
    && test "$(codebuddy --version)" = "$CODEBUDDY_VERSION"
RUN node --input-type=module -e "import {checkBuild} from './lib/workspace/build-identity.js'; await checkBuild(process.cwd());"
WORKDIR /workspace
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/opt/avenrail/lib/cli/cli.js"]
CMD ["--help"]
