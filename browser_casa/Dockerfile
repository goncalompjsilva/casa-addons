FROM node:22-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg iptables jq \
 && curl -fsSL https://pkgs.tailscale.com/stable/debian/bookworm.noarmor.gpg -o /usr/share/keyrings/tailscale-archive-keyring.gpg \
 && curl -fsSL https://pkgs.tailscale.com/stable/debian/bookworm.tailscale-keyring.list -o /etc/apt/sources.list.d/tailscale.list \
 && apt-get update && apt-get install -y --no-install-recommends tailscale \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g @playwright/mcp@0.0.87 \
 && cd "$(npm root -g)/@playwright/mcp" && npx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && (command -v playwright-mcp || ls "$(npm root -g)/@playwright/mcp")
COPY run.sh /run.sh
COPY proxy.js /proxy.js
CMD ["bash", "/run.sh"]
