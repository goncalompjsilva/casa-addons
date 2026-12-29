#!/usr/bin/env bash
set -u
OPT=/data/options.json
KEY=$(jq -r '.tailscale_authkey // ""' "$OPT")
HOST=$(jq -r '.hostname // "torrentio-casa"' "$OPT")
TS="tailscale --socket=/tmp/ts.sock"

# Caminho secreto: gerado uma vez e guardado em /data
if [ ! -s /data/segredo ]; then
  head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32 > /data/segredo
fi
SEG=$(cat /data/segredo)

# Firewall: esta app nao pode falar com a rede de casa nem com a tailnet
firewall() {
  iptables -F OUTPUT || return 1
  iptables -A OUTPUT -o lo -j ACCEPT
  iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  # DNS: os servidores do resolv.conf e o DNS interno do Home Assistant
  for ns in $(awk '/^nameserver/{print $2}' /etc/resolv.conf | grep -v ':') 172.30.32.3; do
    iptables -A OUTPUT -d "$ns" -p udp --dport 53 -j ACCEPT
    iptables -A OUTPUT -d "$ns" -p tcp --dport 53 -j ACCEPT
  done
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 0.0.0.0/8 224.0.0.0/4 240.0.0.0/4; do
    iptables -A OUTPUT -d "$net" -j REJECT || return 1
  done
  ip6tables -F OUTPUT 2>/dev/null
  ip6tables -A OUTPUT -o lo -j ACCEPT 2>/dev/null
  ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT 2>/dev/null
  ip6tables -A OUTPUT -j REJECT 2>/dev/null
  return 0
}
if ! firewall; then
  echo "ERRO: nao consegui aplicar a firewall. Por seguranca, a app nao arranca."
  sleep 3600; exit 1
fi
echo "Firewall aplicada: rede local, tailnet e IPv6 bloqueados"
echo "Teste Torrentio: HTTP $(curl -s -o /dev/null -m 10 -w '%{http_code} em %{time_total}s' https://torrentio.strem.fun/manifest.json)"

# Tailscale (modo userspace) com Funnel para o proxy
mkdir -p /data/ts
tailscaled --tun=userspace-networking --statedir=/data/ts --socket=/tmp/ts.sock > /tmp/tailscaled.log 2>&1 &
sleep 4
if [ -n "$KEY" ]; then
  $TS up --authkey="$KEY" --hostname="$HOST" || echo "AVISO: tailscale up falhou (a chave pode ja ter sido usada; se ja estava ligado, ignora)"
else
  timeout 20 $TS up --hostname="$HOST" >/dev/null 2>&1 || echo "AVISO: falta a tailscale_authkey nas opcoes"
fi
$TS funnel --bg http://127.0.0.1:8080 || echo "ERRO: Funnel falhou (confirma o nodeAttr funnel na politica do Tailscale)"
sleep 5
DNS=$($TS status --json | jq -r '.Self.DNSName // ""' | sed 's/\.$//')
$TS cert "$DNS" >/dev/null 2>&1 && echo "Certificado HTTPS: ok" || { echo "Certificado HTTPS: FALHOU"; tail -n 15 /tmp/tailscaled.log; }
echo "======================================================"
echo "Endereco para o campo URL do Torrentio no AIOStreams:"
echo "https://${DNS}/${SEG}"
echo "======================================================"

export SEGREDO="$SEG"
exec node /proxy.js
