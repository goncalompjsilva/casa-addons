'use strict'
// Canais PT: fica entre a Formuler e o fornecedor Xtream e so troca o guia e os logos dos canais de canais.json.
// O video nunca passa por aqui: a box recebe um redirecionamento para o fornecedor.
// Os dados do Xtream ficam so em /data/xtream.json e nunca vao para os registos nem para /estado.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const sharp = require('sharp')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const DATA = process.env.DATA_DIR || '/data'
const EPG = process.env.EPG_BASE || 'https://cdn.pt.vtv.vodafone.com/epg'
const PORTA_LAN = +(process.env.PORTA_LAN || 8090)
const PORTA_PAGINA = +(process.env.PORTA_PAGINA || 8099)
const INGRESS = process.env.INGRESS_IP || '172.30.32.2'
const DIAS = 3 // de hoje para a frente
const DIAS_ATRAS = 7 // para os replays
const F_CONTA = path.join(DATA, 'xtream.json')
const F_GUIA = path.join(DATA, 'guia.json')
const LOGOS = path.join(DATA, 'logos')
const canais = JSON.parse(fs.readFileSync(path.join(__dirname, 'canais.json'), 'utf8'))

const ler = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }
const gravar = (f, t) => { fs.writeFileSync(f + '.tmp', t, { mode: 0o600 }); fs.renameSync(f + '.tmp', f) }
const esc = s => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
// Nome sem o que so diz a qualidade: "PT: TVI FHD", "PT: TVI HD" e "PT: TVI" sao o mesmo canal
const base = s => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\([^)]*\)/g, ' ').replace(/\b(uhd|fhd|hd|sd|4k|hevc|h\.?26[45]|raw|(50|60)\s?fps)\b/g, ' ').replace(/[^a-z0-9+:]/g, '')
const porBase = new Map(canais.flatMap(k => [k.xtream, ...(k.nomes || [])].map(n => [base(n), k.id])))

let conta = ler(F_CONTA, null)
let guia = ler(F_GUIA, {}) // id -> [{ i, f, t, d }]
const F_STREAMS = path.join(DATA, 'streams2.json')
let streams = ler(F_STREAMS, {}) // stream_id -> { id do canal, arquivo (dias) }; guardado para estar pronto ao reiniciar
let semPar = [] // canais PT do fornecedor que ainda nao estao em canais.json
let fuso = 'Europe/Lisbon' // o do fornecedor: as horas de texto do Xtream vao nele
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
  const tz = info?.server_info?.timezone
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); if (tz) fuso = tz } catch {}
  const pares = {}
  semPar = []
  for (const s of lista) {
    const id = porBase.get(base(s.name))
    if (id) pares[s.stream_id] = { id, arquivo: +s.tv_archive === 1 ? +s.tv_archive_duration || 1 : 0 }
    else if (/^\s*PT\s*:/i.test(s.name)) semPar.push(s.name)
  }
  return pares
}

async function atualizarStreams() {
  if (!conta) return
  try { streams = await ligar(conta); gravar(F_STREAMS, JSON.stringify(streams)); estado.ligacao = 'ok' }
  // A mensagem do erro pode trazer o endereco, por isso so se guarda o tipo
  catch (e) { estado.ligacao = /^(HTTP \d+|dados recusados|lista de canais invalida)$/.test(e.message) ? e.message : 'servidor sem resposta' }
  console.log(`Xtream: ${estado.ligacao}; canais corrigidos: ${Object.keys(streams).length}`)
}

const dataLisboa = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(d).split('-').join('/')

const arquivo = k => Math.max(0, ...doCanal(k).map(s => s.arquivo))

async function atualizarGuia() {
  let falhas = 0
  const fila = canais.filter(k => k.vodafone)
  const agora = Date.now()
  const dias = [...new Set(Array.from({ length: DIAS_ATRAS + DIAS }, (_, n) => dataLisboa(new Date(agora + (n - DIAS_ATRAS) * 864e5))))]
  const hoje = dataLisboa(new Date(agora))
  const um = async k => {
    const tenho = new Set((guia[k.id] || []).map(p => dataLisboa(new Date(p.i * 1000))))
    const novos = new Map()
    for (const dia of dias.filter(d => d >= hoje || (arquivo(k) && !tenho.has(d)))) for (const bloco of ['00-06', '06-12', '12-18', '18-00']) {
      try {
        const j = await pedir(`${EPG}/${k.vodafone}/${dia}/${bloco}`, { Origin: 'https://www.vodafone.pt', Referer: 'https://www.vodafone.pt/' })
        for (const p of j?.result?.objects || []) {
          if (p.startDate && p.endDate > p.startDate) novos.set(p.startDate, { i: p.startDate, f: p.endDate, t: p.name || 'Sem título', d: p.description || '' })
        }
      } catch { falhas++ }
    }
    // Junta ao que ja havia: uma falha da fonte nao apaga o guia
    for (const p of guia[k.id] || []) if (![...novos.values()].some(n => n.i < p.f && n.f > p.i)) novos.set(p.i, p)
    guia[k.id] = [...novos.values()].filter(p => p.f * 1000 > agora - (DIAS_ATRAS + 1) * 864e5).sort((a, b) => a.i - b.i)
  }
  await Promise.all([1, 2, 3, 4].map(async () => { while (fila.length) await um(fila.shift()) }))
  gravar(F_GUIA, JSON.stringify(guia))
  estado.guia_em = new Date().toISOString()
  estado.falhas_guia = falhas
  console.log(`Guia atualizado; pedidos falhados: ${falhas}`)
}

const porSid = sid => canais.find(k => k.id === streams[sid]?.id)
const doCanal = k => Object.values(streams).filter(s => s.id === k.id)
const idGuia = k => 'casa.' + k.id // proprio, para nao chocar com os do fornecedor
const b64 = t => Buffer.from(t, 'utf8').toString('base64')
const texto = s => new Date(s * 1000).toLocaleString('sv-SE', { timeZone: fuso })

function listagem(k, sid, curta, limite) {
  const agora = Date.now() / 1000
  let l = guia[k.id] || []
  if (curta) l = l.filter(p => p.f > agora).slice(0, limite)
  const dias = streams[sid].arquivo
  return { epg_listings: l.map(p => ({
    id: String(p.i), epg_id: '0', title: b64(p.t), lang: 'pt', start: texto(p.i), end: texto(p.f), stop: texto(p.f), description: b64(p.d), channel_id: idGuia(k),
    start_timestamp: String(p.i), stop_timestamp: String(p.f), now_playing: p.i <= agora && p.f > agora ? 1 : 0,
    has_archive: dias && p.i < agora && p.i > agora - dias * 86400 ? 1 : 0
  })) }
}

// Mete os nossos canais no inicio do XMLTV do fornecedor e os programas antes do fim, sem o guardar em memoria
function juntarGuia() {
  const nossos = canais.filter(k => doCanal(k).length && guia[k.id]?.length)
  const topo = nossos.map(k => `<channel id="${idGuia(k)}"><display-name>${esc(k.nome)}</display-name></channel>\n`).join('')
  const progs = () => nossos.map(k => (guia[k.id] || []).map(p => programa(p, idGuia(k))).join('')).join('')
  let resto = Buffer.alloc(0), feito = false
  return new Transform({
    transform(b, _, cb) {
      resto = Buffer.concat([resto, b])
      if (!feito) {
        const i = resto.indexOf('<tv')
        const f = i < 0 ? -1 : resto.indexOf('>', i)
        if (f < 0) return cb()
        this.push(resto.subarray(0, f + 1)); this.push('\n' + topo)
        resto = resto.subarray(f + 1); feito = true
      }
      if (resto.length > 64) { this.push(resto.subarray(0, -64)); resto = resto.subarray(-64) }
      cb()
    },
    flush(cb) {
      const i = resto.lastIndexOf('</tv>')
      if (feito && i >= 0) { this.push(resto.subarray(0, i)); this.push(progs()); this.push(resto.subarray(i)) } else this.push(resto)
      cb()
    }
  })
}

const marcaLogo = k => k.logo + (k.claro || '') + (k.semfundo ? 'sf' : '') // muda quando o logo muda, para a box o voltar a buscar
const ficheiroLogo = k => path.join(LOGOS, k.id + '.png')
// Reduz o logo e, se "claro" vier definido, passa a branco as partes escuras ate essa fracao da largura (para fundo escuro)
async function preparar(b, claro, semfundo) {
  const img = sharp(b, { density: 300 }).trim().resize(400, 300, { fit: 'inside', withoutEnlargement: true })
  if (semfundo) { // logo de uma cor sobre branco: o branco passa a transparente
    const { data, info } = await sharp(b).flatten({ background: '#fff' }).trim().resize(400, 300, { fit: 'inside', withoutEnlargement: true }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    for (let i = 0; i < data.length; i += 4) {
      const a = 255 - Math.min(data[i], data[i + 1], data[i + 2])
      for (let c = 0; c < 3 && a; c++) data[i + c] = Math.max(0, Math.round(255 - (255 - data[i + c]) * 255 / a))
      data[i + 3] = a
    }
    return sharp(data, { raw: info }).png().toBuffer()
  }
  if (!claro) return img.png().toBuffer()
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  for (let i = 0; i < data.length; i += 4) {
    if ((i / 4) % info.width > info.width * claro) continue
    if (0.21 * data[i] + 0.72 * data[i + 1] + 0.07 * data[i + 2] < 110) data[i] = data[i + 1] = data[i + 2] = 255
  }
  return sharp(data, { raw: info }).png().toBuffer()
}

async function guardarLogos() {
  fs.mkdirSync(LOGOS, { recursive: true })
  let falhas = 0
  for (const k of canais.filter(c => c.logo)) {
    const marca = ficheiroLogo(k) + '.url'
    try { if (fs.readFileSync(marca, 'utf8') === marcaLogo(k)) continue } catch {}
    try {
      const x = await fetch(k.logo, { headers: { 'User-Agent': 'canais-pt/0.3 (uso pessoal)' }, signal: AbortSignal.timeout(20000) })
      const b = Buffer.from(await x.arrayBuffer())
      if (!x.ok || !/^(.PNG|\s*<(\?xml|svg))/s.test(b.toString('latin1', 0, 60))) throw new Error()
      fs.writeFileSync(ficheiroLogo(k), await preparar(b, k.claro, k.semfundo)); fs.writeFileSync(marca, marcaLogo(k))
    } catch { falhas++; console.log('Logo falhou: ' + k.id) }
    await new Promise(r => setTimeout(r, 300))
  }
  estado.falhas_logos = falhas
}

// Corrige o logo e o guia; nomes, ordem e grupos ficam como vem do fornecedor
function corrigir(s, host) {
  const k = porSid(s.stream_id)
  if (!k) return
  if (k.logo && fs.existsSync(ficheiroLogo(k))) s.stream_icon = `http://${host}/logo/${k.id}.png?v=${crypto.createHash('md5').update(marcaLogo(k)).digest('hex').slice(0, 6)}`
  if (k.semguia) s.epg_channel_id = null
  else if (guia[k.id]?.length) s.epg_channel_id = idGuia(k)
}

// Estes canais foram marcados nos favoritos da box dentro do Portugal Sports. A Formuler liga o favorito ao grupo,
// por isso tem de continuar la: se voltarem ao grupo de origem, os favoritos deixam de funcionar.
const NO_DESPORTO = ['US: NBA TV HD', 'US: WWE HD', 'UFC Live HD', 'US: MLB Network HD', 'US: NFL Network HD', 'UK: Sky Sports Premier League FHD', 'UK: Sky Sports F1 UHD', 'US: ESPN HD', 'US: ESPN 2 HD', 'US: Tennis Channel HD', 'FR: L\'Équipe 21 FHD']
const nomeExato = s => String(s).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
function manterNoDesporto(lista) {
  const destino = lista.find(s => nomeExato(s.name) === 'pt: sport tv 7 fhd')?.category_id
  if (destino == null) return
  for (const n of NO_DESPORTO.map(nomeExato)) {
    const iguais = lista.filter(s => nomeExato(s.name) === n)
    const s = iguais.find(x => +x.tv_archive === 1) || iguais[0]
    if (!s) continue
    s.category_id = destino
    if (s.category_ids) s.category_ids = [+destino]
  }
}

async function lerCorpo(req) {
  let t = ''
  for await (const b of req) { t += b; if (t.length > 5000) throw new Error('grande demais') }
  return new URLSearchParams(t)
}

async function xtream(req, res) {
  const u = new URL(req.url, 'http://x')
  const q = u.searchParams
  if (req.method === 'POST') for (const [k, v] of await lerCorpo(req)) q.set(k, v)
  const acao = q.get('action')
  const json = o => responder(res, 200, 'application/json', JSON.stringify(o))
  if (u.pathname === '/player_api.php') {
    const k = porSid(q.get('stream_id'))
    if (k?.semguia && /^get_(short_epg|simple_data_table)$/.test(acao)) return json({ epg_listings: [] })
    if (k && guia[k.id]?.length && (acao === 'get_short_epg' || acao === 'get_simple_data_table')) return json(listagem(k, q.get('stream_id'), acao === 'get_short_epg', +q.get('limit') || 4))
  }
  const grupo = q.get('category_id')
  if (acao === 'get_live_streams') q.delete('category_id') // a lista vem inteira e filtra-se depois de mover os canais
  const r = await fetch(`${conta.server}${u.pathname}?${q}`, { headers: { 'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0' }, signal: AbortSignal.timeout(180000) })
  if (u.pathname === '/player_api.php' && r.ok && (!acao || acao === 'get_live_streams')) {
    const j = await r.json()
    if (acao && Array.isArray(j)) {
      for (const x of j) corrigir(x, req.headers.host)
      manterNoDesporto(j)
      if (grupo && grupo !== '0') return json(j.filter(x => String(x.category_id) === grupo))
    } else if (j?.server_info) {
      const [h, p] = (req.headers.host || '').split(':')
      Object.assign(j.server_info, { url: h, port: p || '80', server_protocol: 'http' })
    }
    return json(j)
  }
  res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'no-store' })
  if (!r.body) return res.end()
  const partes = [Readable.fromWeb(r.body)]
  if (u.pathname === '/xmltv.php' && r.ok) partes.push(juntarGuia())
  await pipeline(...partes, res)
}

const hora = s => new Date(s * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
const programa = (p, id) => `<programme start="${hora(p.i)}" stop="${hora(p.f)}" channel="${id}"><title lang="pt">${esc(p.t)}</title>${p.d ? `<desc lang="pt">${esc(p.d)}</desc>` : ''}</programme>\n`

const resumo = () => {
  const t = Date.now() / 1000
  return { ...estado, sem_par: semPar, canais: canais.map(k => ({ nome: k.nome, encontrado: doCanal(k).length > 0, versoes: doCanal(k).length, replay_dias: arquivo(k), programas: (guia[k.id] || []).length, agora: (guia[k.id] || []).find(p => p.i <= t && p.f > t)?.t || null })) }
}

const pagina = aviso => `<!doctype html><html lang="pt"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Canais PT</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;max-width:34rem;margin:2rem auto;padding:0 1rem}label{display:block;margin:.8rem 0}input{display:block;width:100%;box-sizing:border-box;font:inherit;padding:.5rem}button{font:inherit;padding:.5rem 1rem}code{word-break:break-all}td,th{text-align:left;padding:.2rem .8rem .2rem 0}</style>
<h1>Canais PT</h1>${aviso ? `<p role="status"><strong>${esc(aviso)}</strong></p>` : ''}
<p>Ligação Xtream: <strong>${esc(estado.ligacao)}</strong></p>
<table><tr><th>Canal</th><th>Encontrado</th><th>A dar agora</th></tr>${resumo().canais.map(c => `<tr><td>${esc(c.nome)}</td><td>${c.encontrado ? 'sim' : 'não'}</td><td>${esc(c.agora || 'sem guia')}</td></tr>`).join('')}</table>
<h2>Dados do Xtream</h2><p>Ficam guardados só neste Raspberry Pi.</p>
<form method="post" action="guardar" autocomplete="off"><label>Servidor (com http:// e porta)<input name="server" required placeholder="http://exemplo.com:8080"></label>
<label>Utilizador<input name="user" required></label><label>Password<input name="pass" type="password" required autocomplete="new-password"></label><button>Guardar e verificar</button></form>
<h2>Endereço para a Formuler</h2><p>Portal URL: <code id="portal"></code>, com o mesmo utilizador e a mesma password.</p><script>const h=/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(location.hostname)?location.hostname:'IP-DO-RASPBERRY';document.getElementById('portal').textContent='http://'+h+':8481';</script></html>`

const responder = (res, cod, tipo, corpo) => { res.writeHead(cod, { 'Content-Type': tipo, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(corpo) }

const lan = http.createServer((req, res) => {
  const p = req.url.split('?')[0]
  if (conta && /^\/(player_api|xmltv|get|panel_api)\.php$/.test(p) && ['GET', 'POST'].includes(req.method)) {
    return xtream(req, res).catch(() => res.headersSent ? res.destroy() : responder(res, 502, 'text/plain', ''))
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return responder(res, 405, 'text/plain', '')
  const l = p.match(/^\/logo\/([\w.]+)\.png$/)
  const comLogo = l && canais.find(k => k.id === l[1])
  if (comLogo) {
    try { const b = fs.readFileSync(ficheiroLogo(comLogo)); res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' }); return res.end(b) } catch {}
  }
  // Emissao, replays, filmes e series: a box vai buscar diretamente ao fornecedor
  if (conta && /^\/(live|movie|series|timeshift|streaming|hls|[^/]+\/[^/]+\/\d+)(\/|\.|$)/.test(p)) {
    res.writeHead(302, { Location: conta.server + req.url, 'Cache-Control': 'no-store' })
    return res.end()
  }
  responder(res, 404, 'text/plain', '')
})

// Prova real, pela propria app: abre a emissao e um replay e mede. Nunca devolve enderecos nem dados da conta.
async function experimentar(id, todas) {
  const base = `http://127.0.0.1:${PORTA_LAN}`
  const q = new URLSearchParams({ username: conta.user, password: conta.pass })
  const j = await pedir(`${base}/player_api.php?${q}`)
  const ui = j.user_info || {}
  const out = { https: conta.server.startsWith('https:'), fuso, ligacoes: `${ui.active_cons}/${ui.max_connections}`, formatos: ui.allowed_output_formats }
  const k = canais.find(c => c.id === id) || canais[0]
  const sid = Object.keys(streams).find(x => streams[x].id === k.id && streams[x].arquivo) || Object.keys(streams).find(x => streams[x].id === k.id)
  const s = { ...streams[sid], sid }
  const lista = await pedir(`${base}/player_api.php?${q}&action=get_live_streams`)
  const x = lista.find(e => String(e.stream_id) === s.sid)
  out.lista = { total: lista.length, logo_novo: /\/logo\//.test(x.stream_icon), corrigidos: lista.filter(e => /\/logo\//.test(e.stream_icon)).length, guia: x.epg_channel_id }
  const tab = await pedir(`${base}/player_api.php?${q}&action=get_simple_data_table&stream_id=${s.sid}`)
  const rep = tab.epg_listings.filter(p => p.has_archive && !p.now_playing)
  out.replays_no_guia = rep.length
  if (todas) out.versoes = lista.filter(e => streams[e.stream_id]?.id === k.id).map(e => ({ nome: e.name, sid: String(e.stream_id) }))
  if (+ui.max_connections - +ui.active_cons < 1) return { ...out, video: 'nao testado: sem ligacoes livres' }
  const cred = `${encodeURIComponent(conta.user)}/${encodeURIComponent(conta.pass)}`
  const abrir = async url => {
    const c = new AbortController(), t0 = Date.now(), t = setTimeout(() => c.abort(), 15000)
    try {
      const r = await fetch(url, { signal: c.signal })
      let n = 0, sinc = null
      if (r.body) for await (const b of r.body) { if (sinc === null) sinc = b[0] === 0x47; n += b.length; if (n > 5e5) break }
      return { http: r.status, tipo: r.headers.get('content-type'), video_ts: sinc, bytes: n, ms: Date.now() - t0 }
    } catch { return { erro: 'falhou', ms: Date.now() - t0 } } finally { clearTimeout(t); c.abort() }
  }
  if (todas) {
    for (const v of out.versoes) { Object.assign(v, await abrir(`${conta.server}/live/${cred}/${v.sid}.ts`)); await new Promise(r => setTimeout(r, 2500)) }
    return out
  }
  out.direto_sem_app = await abrir(`${conta.server}/live/${cred}/${s.sid}.ts`)
  await new Promise(r => setTimeout(r, 3000))
  out.direto_com_app = await abrir(`${base}/live/${cred}/${s.sid}.ts`)
  if (s.arquivo && rep.length) {
    await new Promise(r => setTimeout(r, 3000))
    const p = rep.at(-1)
    out.replay = { inicio: p.start, ...await abrir(`${base}/timeshift/${cred}/${Math.round((p.stop_timestamp - p.start_timestamp) / 60)}/${p.start.slice(0, 16).replace(' ', ':').replace(/:(\d\d)$/, '-$1')}/${s.sid}.ts`) }
  }
  return out
}

const painel = http.createServer(async (req, res) => {
  if (req.socket.remoteAddress.replace('::ffff:', '') !== INGRESS) return responder(res, 403, 'text/plain', '')
  const p = req.url.split('?')[0]
  if (req.method === 'GET' && p === '/estado') return responder(res, 200, 'application/json', JSON.stringify(resumo()))
  if (req.method === 'GET' && p === '/experimentar') {
    const qs = new URLSearchParams(req.url.split('?')[1]), id = qs.get('canal')
    try { return responder(res, 200, 'application/json', JSON.stringify(await experimentar(id, qs.get('todas')))) } catch { return responder(res, 502, 'application/json', '{"erro":"falhou"}') }
  }
  if (req.method === 'GET' && p === '/') return responder(res, 200, 'text/html; charset=utf-8', pagina())
  if (req.method === 'POST' && p === '/guardar') {
    let nova
    try {
      const f = await lerCorpo(req)
      const u = new URL(f.get('server').trim())
      if (!/^https?:$/.test(u.protocol)) throw new Error()
      nova = { server: u.origin, user: f.get('user').trim(), pass: f.get('pass') }
    } catch { return responder(res, 400, 'text/html; charset=utf-8', pagina('Confirma o endereço do servidor.')) }
    try {
      streams = await ligar(nova)
      conta = nova
      gravar(F_STREAMS, JSON.stringify(streams))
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
const ciclo = async () => { await atualizarStreams(); await guardarLogos().catch(() => console.log('Logos: falhou')); await atualizarGuia().catch(() => console.log('Guia: falhou')) }
ciclo()
setInterval(ciclo, 6 * 36e5)
