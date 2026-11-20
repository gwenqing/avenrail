ARG BASE_IMAGE=node:24-trixie-slim
FROM ${BASE_IMAGE}
USER root
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends chromium && rm -rf /var/lib/apt/lists/*
USER node
WORKDIR /tmp
ENTRYPOINT ["node"]
