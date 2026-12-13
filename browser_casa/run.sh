#!/usr/bin/env bash
set -u
OPT=/data/options.json
KEY=$(jq -r '.tailscale_authkey // ""' "$OPT")
HOST=$(jq -r '.hostname // "browser-casa"' "$OPT")
TS="tailscale --socket=/tmp/ts.sock"

# Caminho secreto: gerado uma vez e guardado em /data
if [ ! -s /data/segredo ]; then
  head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32 > /data/segredo
fi
SEG=$(cat /data/segredo)

# Firewall: o browser nao pode falar com a rede de casa nem com a tailnet
firewall() {
  iptables -F OUTPUT || return 1
  iptables -A OUTPUT -o lo -j ACCEPT
  iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  # DNS: os servidores do resolv.conf e o DNS interno do Home Assistant (o Docker reencaminha 127.0.0.11 para la)
  for ns in $(awk '/^nameserver/{print $2}' /etc/resolv.conf | grep -v ':') 172.30.32.3; do
    iptables -A OUTPUT -d "$ns" -p udp --dport 53 -j ACCEPT
    iptables -A OUTPUT -d "$ns" -p tcp --dport 53 -j ACCEPT
  done
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 0.0.0.0/8 224.0.0.0/4 240.0.0.0/4; do
    iptables -A OUTPUT -d "$net" -j REJECT || return 1
  done
  PUB=$(curl -s -m 10 https://api.ipify.org || true)
  if echo "$PUB" | grep -Eq '^[0-9.]+$'; then iptables -A OUTPUT -d "$PUB" -j REJECT; echo "IP publico da casa bloqueado ($PUB)"; fi
  ip6tables -F OUTPUT 2>/dev/null
  ip6tables -A OUTPUT -o lo -j ACCEPT 2>/dev/null
  ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT 2>/dev/null
  ip6tables -A OUTPUT -j REJECT 2>/dev/null
  return 0
}
if ! firewall; then
  echo "ERRO: nao consegui aplicar a firewall. Por seguranca, o browser nao arranca."
  sleep 3600; exit 1
fi
echo "Firewall aplicada: rede local, tailnet e IPv6 bloqueados"
echo "resolv.conf: $(grep nameserver /etc/resolv.conf | tr '\n' ' ')"
if getent hosts example.com >/dev/null; then echo "Teste DNS: ok"; else echo "Teste DNS: FALHOU"; fi
echo "Teste internet: HTTP $(curl -s -o /dev/null -m 10 -w '%{http_code}' https://example.com)"
echo "Teste rede local (deve falhar): HTTP $(curl -s -o /dev/null -m 5 -w '%{http_code}' http://192.168.1.1 || true)"

# Tailscale (modo userspace) com Funnel para o proxy
mkdir -p /data/ts
tailscaled --tun=userspace-networking --statedir=/data/ts --socket=/tmp/ts.sock > /tmp/tailscaled.log 2>&1 &
sleep 4
if [ -n "$KEY" ]; then
  $TS up --authkey="$KEY" --hostname="$HOST" || echo "AVISO: tailscale up falhou (a chave pode ja ter sido usada; se ja estava ligado, ignora)"
else
  timeout 20 $TS up --hostname="$HOST" || echo "AVISO: falta a tailscale_authkey nas opcoes"
fi
$TS funnel --bg http://127.0.0.1:8080 || echo "ERRO: Funnel falhou (confirma o nodeAttr funnel na politica do Tailscale)"
sleep 5
$TS funnel status || true
$TS cert "$($TS status --json | jq -r '.Self.DNSName' | sed 's/\.$//')" >/dev/null 2>&1 && echo "Certificado HTTPS: ok" || { echo "Certificado HTTPS: FALHOU"; tail -n 15 /tmp/tailscaled.log; }
DNS=$($TS status --json | jq -r '.Self.DNSName // ""' | sed 's/\.$//')
echo "======================================================"
echo "URL do conector: https://${DNS}/${SEG}/mcp"
echo "======================================================"

SEGREDO="$SEG" node /proxy.js &

MCP=$(command -v playwright-mcp || true)
[ -z "$MCP" ] && MCP="node $(npm root -g)/@playwright/mcp/cli.js"
exec $MCP --headless --browser chromium --no-sandbox --isolated \
  --port 8931 --host 127.0.0.1 --allowed-hosts '*' --output-dir /tmp/pw
