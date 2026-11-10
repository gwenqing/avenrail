FROM node:22-bookworm-slim
ARG CODEX_VERSION=0.163.0
RUN apt-get update && apt-get install -y --no-install-recommends python3 git lsof procps tini ca-certificates \
    && npm install --global @openai/codex@${CODEX_VERSION} \
    && apt-get clean && rm -r /var/lib/apt/lists/*
WORKDIR /opt/avenrail
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY tests ./tests
COPY scripts ./scripts
COPY tsconfig.json README.md AGENTS.md ./
RUN npm run build && chmod 755 src/runtime/process-supervisor.py \
    && mkdir -p /state /workspace /home/node/.codex && chown node:node /state /workspace /home/node/.codex
ENV AVENRAIL_CODEX_PATH=/usr/local/bin/codex AVENRAIL_PYTHON_PATH=/usr/bin/python3
USER node
WORKDIR /workspace
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/opt/avenrail/lib/cli/cli.js"]
CMD ["--help"]
