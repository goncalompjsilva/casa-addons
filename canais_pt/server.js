'use strict'
// Canais PT: lista M3U + guia XMLTV para a Formuler.
// Os dados do Xtream ficam so em /data/xtream.json e nunca vao para os registos nem para /estado.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const DATA = process.env.DATA_DIR || '/data'
const EPG = process.env.EPG_BASE || 'https://cdn.pt.vtv.vodafone.com/epg'
const PORTA_LAN = +(process.env.PORTA_LAN || 8090)
const PORTA_PAGINA = +(process.env.PORTA_PAGINA || 8099)
const INGRESS = process.env.INGRESS_IP || '172.30.32.2'
const DIAS = 3
const F_CONTA = path.join(DATA, 'xtream.json')
const F_GUIA = path.join(DATA, 'guia.json')
const F_SEGREDO = path.join(DATA, 'segredo')
const canais = JSON.parse(fs.readFileSync(path.join(__dirname, 'canais.json'), 'utf8'))

const ler = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }
const gravar = (f, t) => { fs.writeFileSync(f + '.tmp', t, { mode: 0o600 }); fs.renameSync(f + '.tmp', f) }
const esc = s => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const norm = s => String(s).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()

let segredo = ''
try { segredo = fs.readFileSync(F_SEGREDO, 'utf8').trim() } catch {}
if (!segredo) {
  segredo = [...crypto.randomBytes(12)].map(b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('')
  gravar(F_SEGREDO, segredo)
}

let conta = ler(F_CONTA, null)
let guia = ler(F_GUIA, {}) // id -> [{ i, f, t, d }]
let streams = {} // id do canal -> stream_id
const estado = { ligacao: conta ? 'por verificar' : 'sem dados', guia_em: null, falhas_guia: 0 }

async function pedir(url, headers) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(30000) })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

async function ligar(c) {
  const q = new URLSearchParams({ username: c.user, password: c.pass })
  const info = await pedir(`${c.server}/player_api.php?${q}`)
  if (+info?.user_info?.auth !== 1) throw new Error('dados recusados')
  const lista = await pedir(`${c.server}/player_api.php?${q}&action=get_live_streams`)
  if (!Array.isArray(lista)) throw new Error('lista de canais invalida')
  const porNome = new Map()
  for (const s of lista) if (!porNome.has(norm(s.name))) porNome.set(norm(s.name), s.stream_id)
  return Object.fromEntries(canais.map(k => [k.id, porNome.get(norm(k.xtream))]).filter(x => x[1] != null))
}

async function atualizarStreams() {
  if (!conta) return
  try { streams = await ligar(conta); estado.ligacao = 'ok' }
  // A mensagem do erro pode trazer o endereco, por isso so se guarda o tipo
  catch (e) { estado.ligacao = /^(HTTP \d+|dados recusados|lista de canais invalida)$/.test(e.message) ? e.message : 'servidor sem resposta' }
  console.log(`Xtream: ${estado.ligacao}; canais encontrados: ${Object.keys(streams).length}/${canais.length}`)
}

const dataLisboa = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(d).split('-').join('/')

async function atualizarGuia() {
  let falhas = 0
  const agora = Date.now()
  const dias = [...new Set(Array.from({ length: DIAS }, (_, n) => dataLisboa(new Date(agora + n * 864e5))))]
  for (const k of canais) {
    const novos = new Map()
    for (const dia of dias) for (const bloco of ['00-06', '06-12', '12-18', '18-00']) {
      try {
        const j = await pedir(`${EPG}/${k.vodafone}/${dia}/${bloco}`, { Origin: 'https://www.vodafone.pt', Referer: 'https://www.vodafone.pt/' })
        for (const p of j?.result?.objects || []) {
          if (p.startDate && p.endDate > p.startDate) novos.set(p.startDate, { i: p.startDate, f: p.endDate, t: p.name || 'Sem título', d: p.description || '' })
        }
      } catch { falhas++ }
    }
    // Junta ao que ja havia: uma falha da fonte nao apaga o guia
    for (const p of guia[k.id] || []) if (p.f * 1000 > agora && ![...novos.values()].some(n => n.i < p.f && n.f > p.i)) novos.set(p.i, p)
    guia[k.id] = [...novos.values()].filter(p => p.f * 1000 > agora - 6 * 36e5).sort((a, b) => a.i - b.i)
  }
  gravar(F_GUIA, JSON.stringify(guia))
  estado.guia_em = new Date().toISOString()
  estado.falhas_guia = falhas
  console.log(`Guia atualizado; pedidos falhados: ${falhas}`)
}

function m3u(host) {
  const u = `http://${host}/${segredo}/guia.xml`
  const l = [`#EXTM3U url-tvg="${u}" x-tvg-url="${u}"`]
  for (const k of canais) {
    if (!conta || streams[k.id] == null) continue
    l.push(`#EXTINF:-1 tvg-id="${k.id}" tvg-name="${k.nome}" tvg-logo="${k.logo}" group-title="Portugal",${k.nome}`)
    l.push(`${conta.server}/live/${encodeURIComponent(conta.user)}/${encodeURIComponent(conta.pass)}/${streams[k.id]}.ts`)
  }
  return l.join('\n') + '\n'
}

const hora = s => new Date(s * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
function xmltv() {
  const l = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv generator-info-name="canais-pt">']
  for (const k of canais) l.push(`<channel id="${k.id}"><display-name>${esc(k.nome)}</display-name><icon src="${esc(k.logo)}"/></channel>`)
  for (const k of canais) for (const p of guia[k.id] || []) {
    l.push(`<programme start="${hora(p.i)}" stop="${hora(p.f)}" channel="${k.id}"><title lang="pt">${esc(p.t)}</title>${p.d ? `<desc lang="pt">${esc(p.d)}</desc>` : ''}</programme>`)
  }
  return l.join('\n') + '\n</tv>\n'
}

const resumo = () => {
  const t = Date.now() / 1000
  return { ...estado, canais: canais.map(k => ({ nome: k.nome, encontrado: streams[k.id] != null, programas: (guia[k.id] || []).length, agora: (guia[k.id] || []).find(p => p.i <= t && p.f > t)?.t || null })) }
}

const pagina = aviso => `<!doctype html><html lang="pt"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Canais PT</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;max-width:34rem;margin:2rem auto;padding:0 1rem}label{display:block;margin:.8rem 0}input{display:block;width:100%;box-sizing:border-box;font:inherit;padding:.5rem}button{font:inherit;padding:.5rem 1rem}code{word-break:break-all}td,th{text-align:left;padding:.2rem .8rem .2rem 0}</style>
<h1>Canais PT</h1>${aviso ? `<p role="status"><strong>${esc(aviso)}</strong></p>` : ''}
<p>Ligação Xtream: <strong>${esc(estado.ligacao)}</strong></p>
<table><tr><th>Canal</th><th>Encontrado</th><th>A dar agora</th></tr>${resumo().canais.map(c => `<tr><td>${esc(c.nome)}</td><td>${c.encontrado ? 'sim' : 'não'}</td><td>${esc(c.agora || 'sem guia')}</td></tr>`).join('')}</table>
<h2>Dados do Xtream</h2><p>Ficam guardados só neste Raspberry Pi.</p>
<form method="post" action="guardar" autocomplete="off"><label>Servidor (com http:// e porta)<input name="server" required placeholder="http://exemplo.com:8080"></label>
<label>Utilizador<input name="user" required></label><label>Password<input name="pass" type="password" required autocomplete="new-password"></label><button>Guardar e verificar</button></form>
<h2>Endereços para a Formuler</h2><p>Lista: <code class="u" data-f="lista.m3u"></code></p><p>Guia: <code class="u" data-f="guia.xml"></code></p>
<p>Não partilhes o endereço da lista: dá acesso aos teus dados do Xtream.</p>
<script>const h=/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(location.hostname)?location.hostname:'IP-DO-RASPBERRY';document.querySelectorAll('.u').forEach(e=>e.textContent='http://'+h+':8481/${segredo}/'+e.dataset.f)</script></html>`

const responder = (res, cod, tipo, corpo) => { res.writeHead(cod, { 'Content-Type': tipo, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(corpo) }

const lan = http.createServer((req, res) => {
  const p = req.url.split('?')[0]
  if (req.method !== 'GET' && req.method !== 'HEAD') return responder(res, 405, 'text/plain', '')
  if (p === `/${segredo}/lista.m3u` && /^[\w.:\-[\]]+$/.test(req.headers.host || '')) return responder(res, 200, 'audio/x-mpegurl; charset=utf-8', m3u(req.headers.host))
  if (p === `/${segredo}/guia.xml`) return responder(res, 200, 'application/xml; charset=utf-8', xmltv())
  responder(res, 404, 'text/plain', '')
})

async function corpo(req) {
  let t = ''
  for await (const b of req) { t += b; if (t.length > 5000) throw new Error('grande demais') }
  return new URLSearchParams(t)
}

const painel = http.createServer(async (req, res) => {
  if (req.socket.remoteAddress.replace('::ffff:', '') !== INGRESS) return responder(res, 403, 'text/plain', '')
  const p = req.url.split('?')[0]
  if (req.method === 'GET' && p === '/estado') return responder(res, 200, 'application/json', JSON.stringify(resumo()))
  if (req.method === 'GET' && p === '/') return responder(res, 200, 'text/html; charset=utf-8', pagina())
  if (req.method === 'POST' && p === '/guardar') {
    let nova
    try {
      const f = await corpo(req)
      const u = new URL(f.get('server').trim())
      if (!/^https?:$/.test(u.protocol)) throw new Error()
      nova = { server: u.origin, user: f.get('user').trim(), pass: f.get('pass') }
    } catch { return responder(res, 400, 'text/html; charset=utf-8', pagina('Confirma o endereço do servidor.')) }
    try {
      streams = await ligar(nova)
      conta = nova
      gravar(F_CONTA, JSON.stringify(conta))
      estado.ligacao = 'ok'
      return responder(res, 200, 'text/html; charset=utf-8', pagina('Guardado. Já podes usar a lista na Formuler.'))
    } catch { return responder(res, 200, 'text/html; charset=utf-8', pagina('Não consegui ligar com esses dados. Nada foi alterado.')) }
  }
  responder(res, 404, 'text/plain', '')
})

lan.listen(PORTA_LAN)
painel.listen(PORTA_PAGINA)
console.log('Canais PT a correr')
const ciclo = async () => { await atualizarStreams(); await atualizarGuia().catch(() => console.log('Guia: falhou')) }
ciclo()
setInterval(ciclo, 6 * 36e5)
