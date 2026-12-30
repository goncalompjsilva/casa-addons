#!/usr/bin/env bash
set -u
OPT=/data/options.json
KEY=$(jq -r '.tailscale_authkey // ""' "$OPT")
NOME=$(jq -r '.hostname // "tv-portuguesa"' "$OPT")
TS="tailscale --socket=/tmp/ts.sock"
APP=http://127.0.0.1:7010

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

# Tailscale (modo userspace) com Funnel para os players
mkdir -p /data/ts
tailscaled --tun=userspace-networking --statedir=/data/ts --socket=/tmp/ts.sock > /tmp/tailscaled.log 2>&1 &
sleep 4
if [ -n "$KEY" ]; then
  $TS up --authkey="$KEY" --hostname="$NOME" || echo "AVISO: tailscale up falhou (a chave pode ja ter sido usada; se ja estava ligado, ignora)"
else
  timeout 20 $TS up --hostname="$NOME" >/dev/null 2>&1 || echo "AVISO: falta a tailscale_authkey nas opcoes"
fi
# O guia so aceita um host, sem caminho secreto: publica-se apenas o que os players precisam
$TS funnel reset
for caminho in /play /health; do
  $TS funnel --bg --set-path="$caminho" "$APP$caminho" || echo "ERRO: Funnel falhou em $caminho (confirma o nodeAttr funnel na politica do Tailscale)"
done
sleep 5
DNS=$($TS status --json | jq -r '.Self.DNSName // ""' | sed 's/\.$//')
$TS cert "$DNS" >/dev/null 2>&1 && echo "Certificado HTTPS: ok" || { echo "Certificado HTTPS: FALHOU"; tail -n 15 /tmp/tailscaled.log; }
echo "======================================================"
echo "Cola no guia, no campo 'Endereco da app na cloud':"
echo "${DNS}"
echo "======================================================"

# Players da TV Portuguesa, so em localhost e sem root
cd /app || exit 1
export HOST=127.0.0.1 PORT=7010 NODE_ENV=production
exec setpriv --reuid=node --regid=node --clear-groups node index.js
