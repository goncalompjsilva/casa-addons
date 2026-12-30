FROM node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg iptables jq \
 && curl -fsSL https://pkgs.tailscale.com/stable/debian/bookworm.noarmor.gpg -o /usr/share/keyrings/tailscale-archive-keyring.gpg \
 && curl -fsSL https://pkgs.tailscale.com/stable/debian/bookworm.tailscale-keyring.list -o /etc/apt/sources.list.d/tailscale.list \
 && apt-get update && apt-get install -y --no-install-recommends tailscale \
 && rm -rf /var/lib/apt/lists/*
# Players da TV Portuguesa. O sha256 fixa a versao revista: se o autor publicar outra, o build para aqui
ARG PLAYERS_SHA256=709c786817ad6b23e3c189068143008d772cda7200ba5f7b2da57bdd4059ae33
RUN curl -fsSL https://tvs-de-portugal.fly.dev/players/players.tgz -o /tmp/players.tgz \
 && echo "$PLAYERS_SHA256  /tmp/players.tgz" | sha256sum -c - \
 && mkdir -p /app \
 && tar -xzf /tmp/players.tgz -C /app --strip-components=1 --no-same-owner \
 && rm /tmp/players.tgz
COPY run.sh /run.sh
CMD ["bash", "/run.sh"]
