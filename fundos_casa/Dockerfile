FROM node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg iptables jq \
 && curl -fsSL https://pkgs.tailscale.com/stable/debian/bookworm.noarmor.gpg -o /usr/share/keyrings/tailscale-archive-keyring.gpg \
 && curl -fsSL https://pkgs.tailscale.com/stable/debian/bookworm.tailscale-keyring.list -o /etc/apt/sources.list.d/tailscale.list \
 && apt-get update && apt-get install -y --no-install-recommends tailscale \
 && rm -rf /var/lib/apt/lists/*
RUN mkdir /app && cd /app && npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund sharp@0.34.5
COPY run.sh /run.sh
COPY server.js capas.js glifos.json pagina.html LICENSE /app/
CMD ["bash", "/run.sh"]
