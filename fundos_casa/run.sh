#!/usr/bin/env bash
set -u
OPT=/data/options.json
KEY=$(jq -r '.tailscale_authkey // ""' "$OPT")
HOST=$(jq -r '.hostname // "fundos-casa"' "$OPT")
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
echo "Teste imagens do TMDB: HTTP $(curl -s -o /dev/null -m 10 -w '%{http_code} em %{time_total}s' https://image.tmdb.org/t/p/w92/nS5ZSmrX92lu1GYAlXZye1mkDfd.jpg)"
[ -n "$(jq -r '.tmdb_api_key // ""' "$OPT")" ] || echo "AVISO: falta a tmdb_api_key nas opcoes"

# Tailscale (modo userspace) com Funnel so para as imagens (a pagina de escolha fica no Home Assistant)
mkdir -p /data/ts
tailscaled --tun=userspace-networking --statedir=/data/ts --socket=/tmp/ts.sock > /tmp/tailscaled.log 2>&1 &
sleep 4
if [ -n "$KEY" ]; then
  $TS up --authkey="$KEY" --hostname="$HOST" || echo "AVISO: tailscale up falhou (a chave pode ja ter sido usada; se ja estava ligado, ignora)"
else
  timeout 20 $TS up --hostname="$HOST" >/dev/null 2>&1 || echo "AVISO: falta a tailscale_authkey nas opcoes"
fi
$TS funnel --bg --https=8443 http://127.0.0.1:8080 >/dev/null || echo "ERRO: Funnel 8443 falhou"
$TS funnel --bg http://127.0.0.1:8080 || echo "ERRO: Funnel falhou (confirma o nodeAttr funnel na politica do Tailscale)"
sleep 5
DNS=$($TS status --json | jq -r '.Self.DNSName // ""' | sed 's/\.$//')
renovar() { $TS cert --cert-file /data/tls.crt --key-file /data/tls.key "$DNS" >/dev/null 2>&1; }
( while sleep 43200; do renovar; done ) &
renovar && echo "Certificado HTTPS: ok" || { echo "Certificado HTTPS: FALHOU"; tail -n 15 /tmp/tailscaled.log; }
echo "======================================================"
echo "Endereco para o campo Background URL Pattern no AIOMetadata:"
echo "https://${DNS}/${SEG}/fundo/{type}/{imdb_id?}_{tmdb_id?}_{tvdb_id?}.jpg"
echo "E para o campo Logo URL Pattern:"
echo "https://${DNS}/${SEG}/logo/{type}/{imdb_id?}_{tmdb_id?}_{tvdb_id?}.png"
echo "E para o Custom Poster Source do Nuvio:"
echo "https://${DNS}:8443/${SEG}/{shape}/{type}/{imdb_id?}_{tmdb_id?}_{tvdb_id?}.webp"
echo "E na TV, so dentro de casa (troca IP pelo do Raspberry):"
echo "http://IP:8480/${SEG}/{shape}/{type}/{imdb_id?}_{tmdb_id?}_{tvdb_id?}.webp"
echo "======================================================"

export SEGREDO="$SEG"
exec node /app/server.js
