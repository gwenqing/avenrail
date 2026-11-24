ARG BASE_IMAGE=avenrail:three-cli
FROM ${BASE_IMAGE}
ARG CODEBUDDY_VERSION=2.185.0
USER root
RUN npm install --global "@tencent-ai/codebuddy-code@${CODEBUDDY_VERSION}" \
    && codebuddy --version
USER node
