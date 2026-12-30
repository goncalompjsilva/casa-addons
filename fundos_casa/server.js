// Fundos de casa: fundos, logos, posters e landscapes. Um servidor publico que so entrega imagens (Tailscale Funnel)
// e uma pagina de escolha que so abre dentro do Home Assistant (Ingress).
const http = require('http');
const http2 = require('http2');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const capas = require('./capas.js');

const DADOS = process.env.DADOS || '/data';
const lerJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const OPCOES = lerJson(path.join(DADOS, 'options.json'), {});
const CHAVE = process.env.TMDB_KEY || OPCOES.tmdb_api_key || '';
// Espaco do Pictorium (so o identificador, nao a password): de la vem a lista do Top 20 para as ribbons.
const PICTORIUM = process.env.PICTORIUM || 'https://pictorium.elfhosted.com';
const ESPACO = /^[0-9a-f-]{36}$/i.exec((process.env.ESPACO || OPCOES.pictorium_uuid || '').trim())?.[0] || '';
const SEG = process.env.SEGREDO || '';
const API = process.env.TMDB_API || 'https://api.themoviedb.org/3';
const IMG = process.env.TMDB_IMG || 'https://image.tmdb.org/t/p';
const FUSO = 'Europe/Lisbon';
const HORA_TROCA = 4;            // troca as 4h da manha, para nao mudar a meio de um serao
const DIA = 86400000;
const FICHEIRO = path.join(DADOS, 'escolhas.json');
const PASTA = path.join(DADOS, 'imagens');
const MAX_IMAGEM = 30 * 1024 * 1024;
const CAPAS = path.join(DADOS, 'capas');
const MAX_CAPAS = 4000;          // cerca de 250 MB
const MAX_ESCOLHAS = 600;
const RE_IMAGEM = /^\/[A-Za-z0-9_-]{5,60}\.(jpg|jpeg|png)$/;
// Cada lista de um titulo: tamanho a pedir ao TMDB, e campos com o dia em que comecou e o avanco.
const LISTAS = {
  fundos: { tam: 'original', desde: 'desde', salto: 'salto' },
  logos: { tam: 'w1280', desde: 'logosDesde', salto: 'logosSalto' },
  posters: { tam: 'w780', desde: 'postersDesde', salto: 'postersSalto' },
  landscapes: { tam: 'w1280', desde: 'landscapesDesde', salto: 'landscapesSalto' },
};
fs.mkdirSync(PASTA, { recursive: true });
fs.mkdirSync(CAPAS, { recursive: true });

// ---------- escolhas ----------
// Se o ficheiro existir mas estiver estragado, guarda-o a parte em vez de o apagar.
function carregar() {
  if (!fs.existsSync(FICHEIRO)) return {};
  const lido = lerJson(FICHEIRO, null);
  if (lido) return lido;
  fs.renameSync(FICHEIRO, `${FICHEIRO}.estragado-${Date.now()}`);
  console.log('AVISO: escolhas.json estava estragado, guardei uma copia');
  return {};
}
let escolhas = carregar();
function guardar(novas) {
  fs.writeFileSync(FICHEIRO + '.tmp', JSON.stringify(novas, null, 1));
  fs.renameSync(FICHEIRO + '.tmp', FICHEIRO);
  escolhas = novas;
}
// Em disco ficam so as imagens de hoje: com muitas escolhidas, as outras vem quando chegar a vez delas.
function arrumar() {
  const usadas = new Set(Object.values(escolhas).flatMap((e) => ['fundos', 'logos'].map((q) => deHoje(e, q)?.slice(1))));
  for (const f of fs.readdirSync(PASTA)) if (!usadas.has(f) && !f.endsWith('.tmp')) fs.rm(path.join(PASTA, f), () => {});
  const velhas = fs.readdirSync(CAPAS).map((f) => [f, fs.statSync(path.join(CAPAS, f)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(MAX_CAPAS);
  for (const [f] of velhas) fs.rm(path.join(CAPAS, f), () => {});
}
const agora = () => Date.now() + Number(process.env.AVANCO_MS || 0);
// Numero do dia em Lisboa, a mudar as HORA_TROCA.
function dia(t = agora()) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-GB', { timeZone: FUSO, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(t)) p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day) / DIA - (p.hour < HORA_TROCA ? 1 : 0);
}
// Imagem de hoje de uma lista, ou null se nao houver nada escolhido.
function deHoje(e, qual) {
  const lista = e?.[qual] || [];
  return lista.length ? naVez(lista, posicao(e, qual), `${e.tipo}${e.tmdb}${qual}`) : null;
}
const posicao = (e, qual) => dia() - e[LISTAS[qual].desde] + (e[LISTAS[qual].salto] || 0);
// Baralha com uma semente, para dar sempre o mesmo resultado no mesmo dia.
function baralhar(lista, semente) {
  const r = [...lista];
  let s = crypto.createHash('sha1').update(semente).digest().readUInt32LE(0);
  for (let i = r.length - 1; i > 0; i--) {
    s = (s + 0x6d2b79f5) | 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    const j = ((x ^ (x >>> 14)) >>> 0) % (i + 1);
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}
// Cada volta mostra todas as imagens uma vez. A volta 0 segue a lista (ja baralhada ao guardar); as outras baralham de novo.
function volta(lista, v, semente) {
  if (v === 0 || lista.length < 3) return lista;
  const r = baralhar(lista, `${semente}|${v}`), antes = v === 1 ? lista : baralhar(lista, `${semente}|${v - 1}`);
  if (r[0] === antes.at(-1)) [r[0], r[1]] = [r[1], r[0]]; // nunca a mesma em dois dias seguidos
  return r;
}
function naVez(lista, p, semente) {
  const n = lista.length, i = ((p % n) + n) % n;
  return volta(lista, (p - i) / n, semente)[i];
}
// Ordem nova ao guardar: a de hoje fica, depois as que faltam ver, e no fim as que ja apareceram nesta volta.
function ordemNova(e, qual, novas) {
  const lista = e?.[qual] || [], n = lista.length, acaso = () => crypto.randomBytes(8).toString('hex');
  const hoje = deHoje(e, qual), p = n ? posicao(e, qual) : 0, i = n ? ((p % n) + n) % n : 0;
  const vistas = new Set(n ? volta(lista, (p - i) / n, `${e.tipo}${e.tmdb}${qual}`).slice(0, i) : []);
  const resto = [...new Set(novas)].filter((f) => f !== hoje);
  return [...(novas.includes(hoje) ? [hoje] : []), ...baralhar(resto.filter((f) => !vistas.has(f)), acaso()), ...baralhar(resto.filter((f) => vistas.has(f)), acaso())];
}
// Ate a 1.3 as listas seguiam a ordem dos cliques: baralha-as uma vez, sem mexer na imagem de hoje.
function migrar() {
  if (!Object.values(escolhas).some((e) => e.v !== 2)) return;
  fs.copyFileSync(FICHEIRO, `${FICHEIRO}.antes-1.4`);
  const novas = {};
  for (const [k, e] of Object.entries(escolhas)) {
    if (e.v === 2) { novas[k] = e; continue; }
    const x = { ...e, v: 2 };
    for (const [q, c] of Object.entries(LISTAS)) {
      const l = e[q] || [], n = l.length;
      if (n < 2) continue;
      const hoje = l[((posicao(e, q) % n) + n) % n];
      x[q] = [hoje, ...baralhar(l.filter((f) => f !== hoje), crypto.randomBytes(8).toString('hex'))];
      x[c.desde] = dia(); x[c.salto] = 0;
    }
    novas[k] = x;
  }
  guardar(novas);
}

// ---------- TMDB ----------
async function tmdb(caminho, params = {}) {
  if (!CHAVE) throw Object.assign(new Error('Falta a chave do TMDB nas definições da app.'), { codigo: 503 });
  const u = new URL(API + caminho);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const headers = { accept: 'application/json' };
  if (CHAVE.length > 60) headers.authorization = `Bearer ${CHAVE}`; else u.searchParams.set('api_key', CHAVE);
  let r;
  try { r = await fetch(u, { headers, signal: AbortSignal.timeout(8000) }); }
  catch { throw Object.assign(new Error('O TMDB não respondeu. Tenta outra vez.'), { codigo: 502 }); }
  if (r.status === 401) throw Object.assign(new Error('O TMDB não aceitou a chave. Confirma-a nas definições da app.'), { codigo: 502 });
  if (r.status === 404) throw Object.assign(new Error('Título não encontrado no TMDB.'), { codigo: 404 });
  if (!r.ok) throw Object.assign(new Error(`O TMDB respondeu com o erro ${r.status}. Tenta outra vez.`), { codigo: 502 });
  return r.json();
}

const semTexto = (b) => !b.iso_639_1 || /^xx/i.test(b.iso_639_1);
// Os logos em SVG pedem-se em PNG, que e o que os aparelhos mostram.
const limpar = (lista) => {
  const vistas = new Map();
  for (const b of lista) {
    const f = (b.file_path || '').replace(/\.svg$/, '.png');
    if (RE_IMAGEM.test(f) && !vistas.has(f)) vistas.set(f, { f, texto: !semTexto(b), ing: b.iso_639_1 === 'en', l: b.width });
  }
  return [...vistas.values()];
};
// O mesmo criterio do Nuvio: primeiro em ingles, depois sem lingua, depois o que houver.
const logoNormal = (lista) => (lista.find((b) => b.ing) || lista.find((b) => !b.texto) || lista[0])?.f || null;

// Imagens normais do TMDB para um titulo sem escolha. Guardadas em disco, para sobreviverem a um reinicio.
const NORMAIS = path.join(DADOS, 'normais.json');
const normais = new Map(Object.entries(lerJson(NORMAIS, {})));
const aLer = new Map();
function normal(tipo, ids) {
  const chave = `${tipo}|${ids.imdb || ''}|${ids.tmdb || ''}|${ids.tvdb || ''}`;
  const g = normais.get(chave);
  if (g && g.ate > Date.now() && g.v === 3) return Promise.resolve(g.valor);
  if (!aLer.has(chave)) aLer.set(chave, lerNormal(tipo, ids).finally(() => aLer.delete(chave)));
  // Ja passou o prazo: serve o que ha e atualiza por tras.
  if (g?.valor) { aLer.get(chave).catch(() => {}); return Promise.resolve(g.valor); }
  return aLer.get(chave);
}
async function lerNormal(tipo, ids) {
  const chave = `${tipo}|${ids.imdb || ''}|${ids.tmdb || ''}|${ids.tvdb || ''}`;
  let r = null;
  const comLogos = { append_to_response: 'images,external_ids', include_image_language: 'en,null,xx', language: 'en-US' };
  if (ids.tmdb) r = await tmdb(`/${tipo}/${ids.tmdb}`, comLogos).catch((e) => { if (e.codigo === 404) return null; throw e; });
  if (!r && (ids.imdb || ids.tvdb)) {
    const f = await tmdb(`/find/${ids.imdb || ids.tvdb}`, { external_source: ids.imdb ? 'imdb_id' : 'tvdb_id' });
    r = (tipo === 'movie' ? f.movie_results : f.tv_results)?.[0] || null;
    if (r) r = await tmdb(`/${tipo}/${r.id}`, comLogos);
  }
  const valor = r ? {
    tmdb: r.id, imdb: r.external_ids?.imdb_id || r.imdb_id || null,
    fundos: r.backdrop_path || null, logos: logoNormal(limpar(r.images?.logos || [])), posters: r.poster_path || null,
    // Candidatas aos landscapes automaticos: as mais votadas sem texto.
    semTexto: limpar(r.images?.backdrops || []).filter((b) => !b.texto).slice(0, 40).map((b) => b.f),
  } : null;
  const antes = normais.get(chave);
  if (normais.size > 3000) normais.delete(normais.keys().next().value);
  normais.set(chave, { ...antes, v: 3, valor, ate: Date.now() + (valor ? 24 : 1) * 3600000 });
  return valor;
}

const aDescarregar = new Map();
function imagem(fundo, qual) {
  const destino = path.join(PASTA, fundo.slice(1));
  if (fs.existsSync(destino)) return Promise.resolve(destino);
  if (aDescarregar.has(fundo)) return aDescarregar.get(fundo);
  const p = (async () => {
    const r = await fetch(`${IMG}/${LISTAS[qual].tam}${fundo}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok || !/^image\/(jpeg|png)/.test(r.headers.get('content-type') || '')) throw new Error(`imagem ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer());
    if (!b.length || b.length > MAX_IMAGEM) throw new Error('imagem com tamanho invalido');
    await fs.promises.writeFile(destino + '.tmp', b);
    await fs.promises.rename(destino + '.tmp', destino);
    return destino;
  })().finally(() => aDescarregar.delete(fundo));
  aDescarregar.set(fundo, p);
  return p;
}

// ---------- Top 20 (a mesma lista da fila Top 20 Today) ----------
let topo = { movie: new Map(), tv: new Map(), lido: 0 };
async function lerTopo() {
  if (!ESPACO) return;
  try {
    const novo = { lido: Date.now() };
    for (const [tipo, c] of [['movie', 'movie/pictorium-jw-movies'], ['tv', 'series/pictorium-jw-series']]) {
      const r = await fetch(`${PICTORIUM}/u/${ESPACO}/catalog/${c}.json`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`resposta ${r.status}`);
      const lista = (await r.json()).metas || [];
      if (!lista.length) throw new Error('lista vazia');
      novo[tipo] = new Map(lista.slice(0, 20).map((m, i) => [m.id, i + 1]));
    }
    topo = novo;
  } catch (e) {
    console.log(`${new Date().toISOString()} Top 20 indisponivel: ${e.message}`);
    // Uma lista com mais de um dia ja nao e "Today".
    if (Date.now() - topo.lido > DIA) topo = { movie: new Map(), tv: new Map(), lido: topo.lido };
  }
}

// ---------- landscapes automaticos: os melhores de cada titulo ----------
const NOTAS = path.join(DADOS, 'notas.json');
const notas = lerJson(NOTAS, {});
const MAX_AUTO = 20, NOTA_MINIMA = 0.2;
const logoFixo = (n, e) => e?.logos?.[0] || n.logos;
const daVersao = (chave) => (notas[chave]?.v === 2 ? notas[chave] : null);
const iguais = (a, b) => { let n = 0; for (let i = 0; i < 16; i += 8) { let x = (parseInt(a.slice(i, i + 8), 16) ^ parseInt(b.slice(i, i + 8), 16)) >>> 0; for (; x; x &= x - 1) n += 1; } return n <= 9; };
// Manda a votacao do TMDB (como no Pictorium). Saem so as quase repetidas e aquelas em que o logo nao se le.
function melhores(candidatas, g) {
  const boas = [];
  for (const f of candidatas) {
    const [v, m] = g[f];
    if (v >= NOTA_MINIMA && !boas.some((o) => iguais(g[o][1], m))) boas.push(f);
    if (boas.length === MAX_AUTO) break;
  }
  return boas.length >= 3 ? boas : candidatas.slice(0, 3);
}
const adequados = (tipo, n) => daVersao(`${tipo}:${n.tmdb}`)?.lista || (n.semTexto || []).slice(0, MAX_AUTO);
const automatico = (tipo, n) => { const l = adequados(tipo, n); return l.length ? naVez(l, dia() + (daVersao(`${tipo}:${n.tmdb}`)?.salto || 0), `${tipo}${n.tmdb}auto`) : n.fundos; };
const aAvaliar = new Map();
function avaliar(tipo, n, e) {
  const chave = `${tipo}:${n.tmdb}`, logo = logoFixo(n, e), g = daVersao(chave), c = n.semTexto || [];
  const antigas = g?.logo === logo ? g.notas : {}, faltam = c.filter((f) => !antigas[f]);
  if (!logo || !c.length || (!faltam.length && g.de === c.join())) return Promise.resolve();
  if (!aAvaliar.has(chave)) aAvaliar.set(chave, (async () => {
    const l = await capas.prepararLogo(await buscar('w500', logo)), novas = { ...antigas };
    let falhas = 0;
    for (let i = 0; i < faltam.length; i += 6) {
      await Promise.all(faltam.slice(i, i + 6).map(async (f) => {
        try { const b = await buscar('w300', f); novas[f] = await vez(() => capas.nota(b, l)); } catch { falhas += 1; }
      }));
    }
    if (falhas) return; // fica a lista de antes e tenta-se na proxima volta
    notas[chave] = { v: 2, logo, de: c.join(), lista: melhores(c, novas), salto: g?.salto || 0, notas: Object.fromEntries(c.map((f) => [f, novas[f]])) };
    notasNovas = true;
  })().finally(() => aAvaliar.delete(chave)));
  return aAvaliar.get(chave);
}
let notasNovas = false;
function gravarNotas() {
  if (!notasNovas) return;
  notasNovas = false;
  fs.writeFileSync(`${NOTAS}.tmp`, JSON.stringify(notas)); fs.renameSync(`${NOTAS}.tmp`, NOTAS);
}

// ---------- posters e landscapes desenhados ----------
// Escolhe o que vai na capa; "assinatura" muda sempre que a imagem final tiver de mudar.
function receita(forma, tipo, n, e, trocas = {}) {
  const qual = forma === 'poster' ? 'posters' : 'landscapes';
  const imagem = trocas.imagem || deHoje(e, qual) || (forma === 'poster' ? n.posters : automatico(tipo, n));
  if (!imagem) return null;
  // Uma landscape que ja traz o titulo escrito nao leva o logo por cima.
  const comTexto = trocas.imagem ? trocas.texto : (e?.comTexto || []).includes(imagem);
  const logo = forma === 'landscape' && !comTexto ? trocas.logo || deHoje(e, 'logos') || n.logos : null;
  const top = topo[tipo].get(n.imdb) || topo[tipo].get(`tmdb:${n.tmdb}`) || 0;
  const assinatura = crypto.createHash('sha1').update([capas.VERSAO, forma, imagem, logo, top].join('|')).digest('hex').slice(0, 24);
  return { forma, imagem, logo, top, assinatura };
}
const buscar = async (tam, f) => {
  const r = await fetch(`${IMG}/${tam}${f}`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`imagem ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
};
// No maximo 3 desenhos ao mesmo tempo, para o Raspberry nao ficar preso.
let ativos = 0; const fila = [];
const vez = async (f) => {
  if (ativos >= 3) await new Promise((ok) => fila.push(ok)); else ativos += 1;
  try { return await f(); } finally { const p = fila.shift(); if (p) p(); else ativos -= 1; }
};
const aDesenhar = new Map();
async function capa(x) {
  const destino = path.join(CAPAS, `${x.assinatura}.webp`);
  const guardada = await fs.promises.readFile(destino).catch(() => null);
  if (guardada) return guardada;
  if (!aDesenhar.has(destino)) {
    aDesenhar.set(destino, (async () => {
      const [imagem, logo] = await Promise.all([buscar(x.forma === 'poster' ? 'w780' : 'w1280', x.imagem), x.logo ? buscar('w500', x.logo).catch(() => null) : null]);
      const b = await vez(() => capas.desenhar({ ...x, imagem, logo }));
      // Sem o logo pedido, serve-se mas nao se guarda: da proxima vez tenta outra vez.
      if (x.logo && !logo) return b;
      await fs.promises.writeFile(`${destino}.tmp`, b);
      await fs.promises.rename(`${destino}.tmp`, destino);
      return b;
    })().finally(() => aDesenhar.delete(destino)));
  }
  return aDesenhar.get(destino);
}

// Lembra as capas pedidas nos ultimos dias e desenha-as antes de alguem as pedir outra vez.
function vista(tipo, ids, forma) {
  const g = normais.get(`${tipo}|${ids.imdb || ''}|${ids.tmdb || ''}|${ids.tvdb || ''}`);
  if (g) g[forma] = Date.now();
  aGravar ||= setTimeout(() => { aGravar = null; gravarNormais(); }, Number(process.env.ESPERA || 30000));
}
let aGravar = null;
function gravarNormais() {
  try { fs.writeFileSync(`${NORMAIS}.tmp`, JSON.stringify(Object.fromEntries(normais))); fs.renameSync(`${NORMAIS}.tmp`, NORMAIS); }
  catch (e) { console.log(`Nao gravei a lista de capas: ${e.message}`); }
}
let aAntecipar = false;
async function antecipar() {
  if (aAntecipar) return;
  aAntecipar = true;
  let novas = 0;
  try {
    for (const [chave, g] of [...normais]) {
      const [tipo, imdb, tmdbId, tvdb] = chave.split('|');
      const formas = ['poster', 'landscape'].filter((f) => g[f] > Date.now() - 7 * DIA);
      if (!formas.length) continue;
      const ids = { imdb: imdb || undefined, tmdb: Number(tmdbId) || undefined, tvdb: Number(tvdb) || undefined };
      const n = await normal(tipo, ids).catch(() => null);
      if (n && formas.includes('landscape') && !escolhas[`${tipo}:${n.tmdb}`]?.landscapes?.length) await avaliar(tipo, n, escolhas[`${tipo}:${n.tmdb}`]).catch(() => {});
      for (const f of formas) {
        const x = n && receita(f, tipo, n, escolhas[`${tipo}:${n.tmdb}`]);
        if (!x || fs.existsSync(path.join(CAPAS, `${x.assinatura}.webp`))) continue;
        await capa(x).then(() => { novas += 1; }, () => {});
      }
    }
    gravarNormais(); gravarNotas();
  } catch (e) { console.log(`${new Date().toISOString()} antecipar: ${e.message}`); } finally { aAntecipar = false; }
  if (novas) console.log(`${new Date().toISOString()} ${novas} capas desenhadas com antecedencia`);
}

// ---------- servidor publico: so imagens ----------
const RE_PEDIDO = /^\/(fundo|logo|poster|landscape|square)\/([a-z.]{2,20})\/(tt\d{5,12})?_(\d{1,10})?_(\d{1,10})?\.(?:jpg|png|webp)$/i;
const imagens = async (req, res) => {
  const fim = (c) => { if (!res.headersSent) res.writeHead(c, { 'cache-control': 'no-store' }); res.end(); };
  try {
    if (!SEG || !req.url.startsWith(`/${SEG}/`)) return fim(404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return fim(405);
    const m = RE_PEDIDO.exec(req.url.slice(SEG.length + 1).split('?')[0]);
    if (!m || !(m[3] || m[4] || m[5])) return fim(404);
    const qual = m[1].toLowerCase() === 'logo' ? 'logos' : 'fundos';
    const tipo = /movie/i.test(m[2]) ? 'movie' : 'tv';
    const ids = { imdb: m[3], tmdb: m[4] && Number(m[4]), tvdb: m[5] && Number(m[5]) };
    const e = (ids.tmdb && escolhas[`${tipo}:${ids.tmdb}`])
      || Object.values(escolhas).find((x) => x.tipo === tipo && ((ids.imdb && x.imdb === ids.imdb) || (ids.tvdb && x.tvdb === ids.tvdb)));
    const forma = m[1].toLowerCase();
    if (forma === 'square') return fim(404); // o Nuvio usa entao a capa dele
    if (forma === 'poster' || forma === 'landscape') {
      const n = await normal(tipo, ids);
      const x = n && receita(forma, tipo, n, e || escolhas[`${tipo}:${n.tmdb}`]);
      if (!x) return fim(404);
      vista(tipo, ids, forma);
      const cab = { etag: `"${x.assinatura}"`, 'cache-control': 'public, no-cache' };
      if ((req.headers['if-none-match'] || '').includes(cab.etag)) { res.writeHead(304, cab); return res.end(); }
      const b = await capa(x);
      res.writeHead(200, { ...cab, 'content-type': 'image/webp', 'content-length': b.length });
      return res.end(b);
    }
    let img = deHoje(e, qual), escolhida = !!img;
    if (!img) {
      const n = await normal(tipo, ids);
      if (!e && n) { img = deHoje(escolhas[`${tipo}:${n.tmdb}`], qual); escolhida = !!img; }
      img = img || n?.[qual];
      if (!img) return fim(404);
    }
    const etag = `"${img.slice(1).replace(/\W/g, '')}"`;
    // Os aparelhos perguntam sempre se mudou; se nao mudou, a resposta e so um 304.
    const cab = { etag, 'cache-control': 'public, no-cache' };
    if ((req.headers['if-none-match'] || '').includes(etag)) { res.writeHead(304, cab); return res.end(); }
    if (!escolhida) {
      // As normais passam por aqui sem ficar guardadas no disco.
      const r = await fetch(`${IMG}/${LISTAS[qual].tam}${img}`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) return fim(404);
      const b = Buffer.from(await r.arrayBuffer());
      res.writeHead(200, { ...cab, 'content-type': r.headers.get('content-type') || 'image/jpeg', 'content-length': b.length });
      return res.end(b);
    }
    const f = await imagem(img, qual);
    const { size } = await fs.promises.stat(f);
    res.writeHead(200, { ...cab, 'content-type': f.endsWith('.png') ? 'image/png' : 'image/jpeg', 'content-length': size });
    if (req.method === 'HEAD') return res.end();
    const s = fs.createReadStream(f);
    s.on('error', () => res.destroy());
    res.on('close', () => s.destroy());
    s.pipe(res);
  } catch (err) {
    // 404: o AIOMetadata usa entao a imagem dele.
    console.log(`${new Date().toISOString()} imagem indisponivel: ${err.message}`);
    fim(404);
  }
};
const publico = http.createServer(imagens);
// Em casa os aparelhos ligam-se diretos ao Raspberry, com o mesmo endereco e o mesmo certificado.
const [CERT, CHAVE_TLS] = [process.env.CERT || '/data/tls.crt', process.env.CERT_KEY || '/data/tls.key'];
const lerCert = () => ({ cert: fs.readFileSync(CERT), key: fs.readFileSync(CHAVE_TLS) });
let emCasa = null;
function ligarEmCasa() {
  try {
    if (emCasa) { emCasa.setSecureContext(lerCert()); return; }
    emCasa = http2.createSecureServer({ ...lerCert(), allowHTTP1: true }, imagens);
    emCasa.on('error', (e) => console.log(`Ligacao em casa: ${e.message}`));
    emCasa.on('sessionError', () => {});
    emCasa.listen(Number(process.env.PORTA_CASA || 8443), () => console.log('Ligacao direta em casa pronta'));
  } catch (e) { console.log(`Sem ligacao direta em casa: ${e.message}`); }
}

// ---------- pagina de escolha: so pelo Home Assistant ----------
const PAGINA = fs.readFileSync(path.join(__dirname, 'pagina.html'));
const resumo = (e) => ({ tipo: e.tipo, tmdb: e.tmdb, nome: e.nome, ano: e.ano, ...Object.fromEntries(Object.keys(LISTAS).map((q) => [q, (e[q] || []).length])), hoje: deHoje(e, 'fundos') || e.normal || null, logo: deHoje(e, 'logos') });
// Quando foi alterado; os guardados antes da 1.8 so sabem o dia.
const mexido = (e) => e.mexido || Math.max(0, ...Object.values(LISTAS).map((c) => e[c.desde] || 0)) * DIA;
// Com o logo e o fundo normais onde nao ha escolha.
async function resumoCompleto(e) {
  const r = resumo(e), n = r.logo && deHoje(e, 'fundos') ? null : await normal(e.tipo, { tmdb: e.tmdb }).catch(() => null);
  return { ...r, hoje: deHoje(e, 'fundos') || n?.fundos || r.hoje, logo: r.logo || n?.logos || null };
}
const corpo = (req) => new Promise((ok, mal) => {
  let t = '';
  req.on('data', (c) => { t += c; if (t.length > 200000) { mal(Object.assign(new Error('Pedido demasiado grande.'), { codigo: 413 })); req.destroy(); } });
  req.on('end', () => { try { ok(JSON.parse(t || '{}')); } catch { mal(Object.assign(new Error('Pedido inválido.'), { codigo: 400 })); } });
  req.on('error', mal);
});
// Descarrega ja as imagens de hoje, para o primeiro pedido nao esperar.
const adiantar = (e) => { for (const q of ['fundos', 'logos']) { const f = deHoje(e, q); if (f) imagem(f, q).catch(() => {}); } };
async function api(req, u) {
  const [, , acao, tipo, id] = u.pathname.split('/');
  const chave = `${tipo}:${id}`;
  if (acao === 'estado' && req.method === 'GET') {
    return { chave: !!CHAVE, img: IMG, hora: HORA_TROCA, titulos: await Promise.all(Object.values(escolhas).sort((a, b) => mexido(b) - mexido(a) || a.nome.localeCompare(b.nome)).map(resumoCompleto)) };
  }
  if (acao === 'procurar' && req.method === 'GET') {
    const q = (u.searchParams.get('q') || '').trim().slice(0, 100);
    if (!q) return [];
    const r = await tmdb('/search/multi', { query: q, language: 'en-US', include_adult: 'false' });
    return r.results.filter((x) => x.media_type === 'tv' || x.media_type === 'movie').slice(0, 20)
      .map((x) => ({ tipo: x.media_type, tmdb: x.id, nome: x.name || x.title, ano: (x.first_air_date || x.release_date || '').slice(0, 4), poster: x.poster_path }));
  }
  if (!/^(tv|movie)$/.test(tipo || '') || !/^\d{1,10}$/.test(id || '')) throw Object.assign(new Error('Não encontrado.'), { codigo: 404 });
  // Pre-visualizacao de um poster ou landscape, com a ribbon e o logo.
  if (acao === 'ver' && req.method === 'GET') {
    const forma = u.searchParams.get('forma'), imagem = u.searchParams.get('img') || '', logo = u.searchParams.get('logo') || '';
    const n = /^(poster|landscape)$/.test(forma || '') && await normal(tipo, { tmdb: Number(id) });
    if (!n || (imagem && !RE_IMAGEM.test(imagem)) || (logo && !RE_IMAGEM.test(logo))) throw Object.assign(new Error('Não encontrado.'), { codigo: 404 });
    const x = receita(forma, tipo, n, escolhas[chave], { imagem, texto: u.searchParams.get('texto') === '1', logo });
    if (!x) throw Object.assign(new Error('Sem imagem.'), { codigo: 404 });
    return capa(x);
  }
  if (acao === 'titulo' && req.method === 'GET') {
    // Em alguns titulos o pedido simples so traz as imagens em ingles; as sem texto pedem-se a parte.
    const [r, mais, ing] = await Promise.all([
      tmdb(`/${tipo}/${id}`, { append_to_response: 'images' }),
      tmdb(`/${tipo}/${id}/images`, { include_image_language: 'null,xx,en,pt' }).catch(() => ({})),
      tmdb(`/${tipo}/${id}`, { language: 'en-US' }).catch(() => ({})),
    ]);
    const e = escolhas[chave], n = await normal(tipo, { tmdb: Number(id) }).catch(() => null);
    // Da ate 8 segundos as notas; se nao chegarem, mostra as mais votadas.
    if (n) { await Promise.race([avaliar(tipo, n, e).catch(() => {}), new Promise((ok) => setTimeout(ok, 8000))]); gravarNotas(); }
    const juntar = (campo, qual, daCasa) => {
      const lista = limpar([...(mais[campo] || []), ...(r.images?.[campo] || [])]);
      const normal = daCasa(lista);
      // A imagem normal do TMDB esta sempre na lista, em primeiro.
      if (RE_IMAGEM.test(normal || '')) {
        const n = lista.findIndex((b) => b.f === normal);
        lista.unshift(n < 0 ? { f: normal, texto: false, ing: false, l: 0 } : lista.splice(n, 1)[0]);
      }
      // Uma imagem ja escolhida continua a aparecer mesmo que o TMDB a retire.
      const escolhidos = e?.[qual] || [];
      for (const f of escolhidos) if (!lista.some((b) => b.f === f)) lista.unshift({ f, texto: qual === 'landscapes' && (e.comTexto || []).includes(f), ing: true, l: 0 });
      return { lista, normal, escolhidos, hoje: deHoje(e, qual) };
    };
    return {
      tipo, tmdb: r.id, nome: r.name || r.title, ano: (r.first_air_date || r.release_date || '').slice(0, 4),
      fundos: juntar('backdrops', 'fundos', () => r.backdrop_path),
      logos: juntar('logos', 'logos', logoNormal),
      posters: juntar('posters', 'posters', () => ing.poster_path || r.poster_path),
      landscapes: { ...juntar('backdrops', 'landscapes', () => r.backdrop_path), normal: n && automatico(tipo, n), adequados: n ? adequados(tipo, n) : [], notas: daVersao(chave)?.notas },
    };
  }
  if (acao === 'escolha' && req.method === 'PUT') {
    const dados = await corpo(req);
    const quais = Object.keys(LISTAS).filter((q) => dados[q] !== undefined);
    if (!quais.length || !quais.every((q) => Array.isArray(dados[q]) && dados[q].length <= MAX_ESCOLHAS && dados[q].every((f) => typeof f === 'string' && RE_IMAGEM.test(f)))) throw Object.assign(new Error(`Escolhe até ${MAX_ESCOLHAS} imagens.`), { codigo: 400 });
    let base = escolhas[chave];
    if (!base) {
      if (quais.every((q) => !dados[q].length)) return { ok: true, ...Object.fromEntries(Object.keys(LISTAS).map((q) => [q, null])) };
      const r = await tmdb(`/${tipo}/${id}`, { append_to_response: 'external_ids', language: 'en-US' });
      base = { tipo, tmdb: r.id, imdb: r.external_ids?.imdb_id || r.imdb_id || null, tvdb: r.external_ids?.tvdb_id || null, nome: r.name || r.title, ano: (r.first_air_date || r.release_date || '').slice(0, 4), normal: r.backdrop_path || null, fundos: [], v: 2 };
      base = escolhas[chave] || base;
    }
    const e = { ...base, mexido: Date.now() };
    for (const q of quais) {
      // Se a imagem de hoje continuar escolhida, fica ate a proxima troca.
      e[q] = ordemNova(base, q, dados[q]);
      e[LISTAS[q].salto] = 0;
      e[LISTAS[q].desde] = dia();
    }
    if (dados.landscapes) e.comTexto = (Array.isArray(dados.comTexto) ? dados.comTexto : []).filter((f) => e.landscapes.includes(f));
    const novas = { ...escolhas, [chave]: e };
    if (!Object.keys(LISTAS).some((q) => e[q]?.length)) delete novas[chave];
    guardar(novas);
    adiantar(e);
    antecipar();
    return { ok: true, ...Object.fromEntries(Object.keys(LISTAS).map((q) => [q, deHoje(e, q)])) };
  }
  if (acao === 'escolha' && req.method === 'DELETE') {
    const novas = { ...escolhas };
    delete novas[chave];
    guardar(novas);
    antecipar();
    return { ok: true };
  }
  if (acao === 'seguinte' && req.method === 'POST') {
    const { qual } = await corpo(req);
    const e = escolhas[chave];
    // Landscapes automaticos: avanca um, sem criar uma escolha.
    if (qual === 'landscapes' && !e?.landscapes?.length && daVersao(chave)) {
      notas[chave].salto = (notas[chave].salto || 0) + 1; notasNovas = true; gravarNotas();
      const n = await normal(tipo, { tmdb: Number(id) });
      return { ok: true, hoje: automatico(tipo, n) };
    }
    if (!Object.hasOwn(LISTAS, qual || '') || !deHoje(e, qual)) throw Object.assign(new Error('Ainda não escolheste imagens para trocar.'), { codigo: 404 });
    const c = LISTAS[qual], n = { ...e, [c.salto]: (e[c.salto] || 0) + 1 };
    guardar({ ...escolhas, [chave]: n });
    adiantar(n);
    return { ok: true, hoje: deHoje(n, qual) };
  }
  throw Object.assign(new Error('Não encontrado.'), { codigo: 404 });
}
const PERMITIDOS = new Set((process.env.INGRESS_DE || '172.30.32.2').split(','));
const privado = http.createServer(async (req, res) => {
  const responder = (c, t, b) => {
    res.writeHead(c, { 'content-type': t, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' ${new URL(IMG).origin} data:` });
    res.end(b);
  };
  if (!PERMITIDOS.has((req.socket.remoteAddress || '').replace('::ffff:', ''))) return responder(403, 'text/plain; charset=utf-8', 'Abre esta página pelo Home Assistant.');
  try {
    const u = new URL(req.url.replace(/^\/+/, '/'), 'http://x');
    if (u.pathname.startsWith('/api/')) {
      const r = await api(req, u);
      return Buffer.isBuffer(r) ? responder(200, 'image/webp', r) : responder(200, 'application/json', JSON.stringify(r));
    }
    if (u.pathname === '/') return responder(200, 'text/html; charset=utf-8', PAGINA);
    responder(404, 'text/plain', '');
  } catch (e) {
    if (!e.codigo) console.log(`${new Date().toISOString()} erro: ${e.message}`);
    responder(e.codigo || 500, 'application/json', JSON.stringify({ erro: e.codigo ? e.message : 'Algo correu mal. Tenta outra vez.' }));
  }
});

// Prepara de hora a hora as imagens do dia, para a troca nao fazer esperar.
const preparar = () => { Object.values(escolhas).forEach(adiantar); arrumar(); lerTopo().then(antecipar); ligarEmCasa(); };
migrar();
publico.listen(Number(process.env.PORTA || 8080), () => console.log('Imagens prontas'));
privado.listen(Number(process.env.PORTA_PAGINA || 8099), () => console.log('Pagina de escolha pronta (abre-a no Home Assistant, em Fundos)'));
preparar();
setInterval(preparar, 3600000).unref();
setInterval(antecipar, 600000).unref();   // apanha a troca das 4h em poucos minutos
