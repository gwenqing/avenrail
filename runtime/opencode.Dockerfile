ARG BASE_IMAGE=avenrail:local
FROM ${BASE_IMAGE}
ARG OPENCODE_VERSION=1.19.6
USER root
RUN set -eu; \
    case "$(dpkg --print-architecture)" in \
        amd64) package=opencode-linux-x64-baseline ;; \
        arm64) package=opencode-linux-arm64 ;; \
        *) exit 1 ;; \
    esac; \
    npm install --global --omit=optional --ignore-scripts "$package@$OPENCODE_VERSION"; \
    ln -s "$(npm root --global)/$package/bin/opencode" /usr/local/bin/opencode; \
    test "$(opencode --version)" = "$OPENCODE_VERSION"
USER node
