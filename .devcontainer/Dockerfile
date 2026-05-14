FROM oven/bun:1-debian

# Tools we expect inside the dev shell.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        gnupg \
        jq \
        less \
        lsb-release \
        openssh-client \
        postgresql-client \
        procps \
        sudo \
        unzip \
        zsh \
    && rm -rf /var/lib/apt/lists/*

# The oven/bun image ships a `bun` user (uid 1000). Give it sudo so devs can
# `apt-get install` ad-hoc inside the container without rebuilding.
RUN echo "bun ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/bun \
    && chmod 0440 /etc/sudoers.d/bun

# Friendly shell
RUN chsh -s /usr/bin/zsh bun

# Pre-create named-volume mount points owned by `bun` so that node_modules
# and .next (mounted as named volumes in compose) are writable without a
# post-start chown. Docker preserves these permissions when the volume is
# first initialized.
RUN mkdir -p /workspace/node_modules /workspace/.next \
    && chown -R bun:bun /workspace

USER bun
WORKDIR /workspace

CMD ["sleep", "infinity"]
