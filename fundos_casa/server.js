// Fundos de casa: um servidor publico que so entrega imagens (Tailscale Funnel)
// e uma pagina de escolha que so abre dentro do Home Assistant (Ingress).
const http = require('http');
const fs = require('fs');
const path = require('path');

const DADOS = process.env.DADOS || '/data';
const lerJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const CHAVE = process.env.TMDB_KEY || lerJson(path.join(DADOS, 'options.json'), {}).tmdb_api_key || '';
const SEG = process.env.SEGREDO || '';
const API = process.env.TMDB_API || 'https://api.themoviedb.org/3';
const IMG = process.env.TMDB_IMG || 'https://image.tmdb.org/t/p';
const FUSO = 'Europe/Lisbon';
const HORA_TROCA = 4;            // troca as 4h da manha, para nao mudar a meio de um serao
const DIA = 86400000;
const FICHEIRO = path.join(DADOS, 'escolhas.json');
const PASTA = path.join(DADOS, 'imagens');
const MAX_IMAGEM = 30 * 1024 * 1024;
const MAX_FUNDOS = 60;
const RE_IMAGEM = /^\/[A-Za-z0-9_-]{5,60}\.(jpg|jpeg|png)$/;
fs.mkdirSync(PASTA, { recursive: true });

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
  const usadas = new Set(Object.values(novas).flatMap((e) => e.fundos.map((f) => f.slice(1))));
  for (const f of fs.readdirSync(PASTA)) if (!usadas.has(f) && !f.endsWith('.tmp')) fs.rm(path.join(PASTA, f), () => {});
}
const agora = () => Date.now() + Number(process.env.AVANCO_MS || 0);
// Numero do dia em Lisboa, a mudar as HORA_TROCA.
function dia(t = agora()) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-GB', { timeZone: FUSO, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(t)) p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day) / DIA - (p.hour < HORA_TROCA ? 1 : 0);
}
const indice = (e) => { const n = e.fundos.length; return (((dia() - e.desde + (e.salto || 0)) % n) + n) % n; };
const fundoDeHoje = (e) => e.fundos[indice(e)];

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

// Fundo normal do TMDB para um titulo sem escolha, guardado em memoria.
const normais = new Map();
async function normal(tipo, ids) {
  const chave = `${tipo}|${ids.imdb || ''}|${ids.tmdb || ''}|${ids.tvdb || ''}`;
  const g = normais.get(chave);
  if (g && g.ate > Date.now()) return g.valor;
  let r = null;
  if (ids.tmdb) r = await tmdb(`/${tipo}/${ids.tmdb}`).catch((e) => { if (e.codigo === 404) return null; throw e; });
  if (!r && (ids.imdb || ids.tvdb)) {
    const f = await tmdb(`/find/${ids.imdb || ids.tvdb}`, { external_source: ids.imdb ? 'imdb_id' : 'tvdb_id' });
    r = (tipo === 'movie' ? f.movie_results : f.tv_results)?.[0] || null;
  }
  const valor = r ? { tmdb: r.id, fundo: r.backdrop_path || null } : null;
  if (normais.size > 3000) normais.delete(normais.keys().next().value);
  normais.set(chave, { valor, ate: Date.now() + (valor ? 24 : 1) * 3600000 });
  return valor;
}

const aDescarregar = new Map();
function imagem(fundo) {
  const destino = path.join(PASTA, fundo.slice(1));
  if (fs.existsSync(destino)) return Promise.resolve(destino);
  if (aDescarregar.has(fundo)) return aDescarregar.get(fundo);
  const p = (async () => {
    const r = await fetch(`${IMG}/original${fundo}`, { signal: AbortSignal.timeout(20000) });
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

// ---------- servidor publico: so imagens ----------
const RE_PEDIDO = /^\/fundo\/([a-z.]{2,20})\/(tt\d{5,12})?_(\d{1,10})?_(\d{1,10})?\.jpg$/i;
const publico = http.createServer(async (req, res) => {
  const fim = (c) => { if (!res.headersSent) res.writeHead(c, { 'cache-control': 'no-store' }); res.end(); };
  try {
    if (!SEG || !req.url.startsWith(`/${SEG}/`)) return fim(404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return fim(405);
    const m = RE_PEDIDO.exec(req.url.slice(SEG.length + 1).split('?')[0]);
    if (!m || !(m[2] || m[3] || m[4])) return fim(404);
    const tipo = /movie/i.test(m[1]) ? 'movie' : 'tv';
    const ids = { imdb: m[2], tmdb: m[3] && Number(m[3]), tvdb: m[4] && Number(m[4]) };
    let e = (ids.tmdb && escolhas[`${tipo}:${ids.tmdb}`])
      || Object.values(escolhas).find((x) => x.tipo === tipo && ((ids.imdb && x.imdb === ids.imdb) || (ids.tvdb && x.tvdb === ids.tvdb)));
    if (!e) {
      const n = await normal(tipo, ids);
      e = n && escolhas[`${tipo}:${n.tmdb}`];
      if (!e) {
        if (!n || !n.fundo) return fim(404);
        const cabN = { etag: `"${n.fundo.slice(1).replace(/\W/g, '')}"`, 'cache-control': 'public, no-cache' };
        if ((req.headers['if-none-match'] || '').includes(cabN.etag)) { res.writeHead(304, cabN); return res.end(); }
        const r = await fetch(`${IMG}/original${n.fundo}`, { signal: AbortSignal.timeout(20000) });
        if (!r.ok) return fim(404);
        const b = Buffer.from(await r.arrayBuffer());
        res.writeHead(200, { ...cabN, 'content-type': r.headers.get('content-type') || 'image/jpeg', 'content-length': b.length });
        return res.end(b);
      }
    }
    const fundo = fundoDeHoje(e);
    const etag = `"${fundo.slice(1).replace(/\W/g, '')}"`;
    // Os aparelhos perguntam sempre se mudou; se nao mudou, a resposta e so um 304.
    const cab = { etag, 'cache-control': 'public, no-cache' };
    if ((req.headers['if-none-match'] || '').includes(etag)) { res.writeHead(304, cab); return res.end(); }
    const f = await imagem(fundo);
    const { size } = await fs.promises.stat(f);
    res.writeHead(200, { ...cab, 'content-type': f.endsWith('.png') ? 'image/png' : 'image/jpeg', 'content-length': size });
    if (req.method === 'HEAD') return res.end();
    const s = fs.createReadStream(f);
    s.on('error', () => res.destroy());
    res.on('close', () => s.destroy());
    s.pipe(res);
  } catch (err) {
    // 404: o AIOMetadata usa entao o fundo normal.
    console.log(`${new Date().toISOString()} fundo indisponivel: ${err.message}`);
    fim(404);
  }
});

// ---------- pagina de escolha: so pelo Home Assistant ----------
const PAGINA = fs.readFileSync(path.join(__dirname, 'pagina.html'));
const resumo = (e) => ({ tipo: e.tipo, tmdb: e.tmdb, nome: e.nome, ano: e.ano, fundos: e.fundos, hoje: fundoDeHoje(e) });
const corpo = (req) => new Promise((ok, mal) => {
  let t = '';
  req.on('data', (c) => { t += c; if (t.length > 20000) { mal(Object.assign(new Error('Pedido demasiado grande.'), { codigo: 413 })); req.destroy(); } });
  req.on('end', () => { try { ok(JSON.parse(t || '{}')); } catch { mal(Object.assign(new Error('Pedido inválido.'), { codigo: 400 })); } });
  req.on('error', mal);
});
async function api(req, u) {
  const [, , acao, tipo, id] = u.pathname.split('/');
  const chave = `${tipo}:${id}`;
  if (acao === 'estado' && req.method === 'GET') {
    return { chave: !!CHAVE, img: IMG, hora: HORA_TROCA, titulos: Object.values(escolhas).sort((a, b) => a.nome.localeCompare(b.nome)).map(resumo) };
  }
  if (acao === 'procurar' && req.method === 'GET') {
    const q = (u.searchParams.get('q') || '').trim().slice(0, 100);
    if (!q) return [];
    const r = await tmdb('/search/multi', { query: q, language: 'en-US', include_adult: 'false' });
    return r.results.filter((x) => x.media_type === 'tv' || x.media_type === 'movie').slice(0, 20)
      .map((x) => ({ tipo: x.media_type, tmdb: x.id, nome: x.name || x.title, ano: (x.first_air_date || x.release_date || '').slice(0, 4), poster: x.poster_path }));
  }
  if (!/^(tv|movie)$/.test(tipo || '') || !/^\d{1,10}$/.test(id || '')) throw Object.assign(new Error('Não encontrado.'), { codigo: 404 });
  if (acao === 'titulo' && req.method === 'GET') {
    // Em alguns titulos o pedido simples so traz as imagens em ingles; as sem texto pedem-se a parte.
    const [r, mais] = await Promise.all([
      tmdb(`/${tipo}/${id}`, { append_to_response: 'images' }),
      tmdb(`/${tipo}/${id}/images`, { include_image_language: 'null,xx,en,pt' }).catch(() => ({})),
    ]);
    const e = escolhas[chave];
    const vistas = new Map();
    for (const b of [...(mais.backdrops || []), ...(r.images?.backdrops || [])]) {
      if (RE_IMAGEM.test(b.file_path) && !vistas.has(b.file_path)) vistas.set(b.file_path, { f: b.file_path, texto: !!b.iso_639_1 && !/^xx/i.test(b.iso_639_1), l: b.width });
    }
    const lista = [...vistas.values()];
    // O fundo normal do TMDB esta sempre na lista, em primeiro.
    if (RE_IMAGEM.test(r.backdrop_path || '')) {
      const n = lista.findIndex((b) => b.f === r.backdrop_path);
      lista.unshift(n < 0 ? { f: r.backdrop_path, texto: false, l: 0 } : lista.splice(n, 1)[0]);
    }
    // Um fundo ja escolhido continua a aparecer mesmo que o TMDB o retire.
    for (const f of e?.fundos || []) if (!lista.some((b) => b.f === f)) lista.unshift({ f, texto: false, l: 0 });
    return { tipo, tmdb: r.id, nome: r.name || r.title, ano: (r.first_air_date || r.release_date || '').slice(0, 4), normal: r.backdrop_path, lista, escolhidos: e?.fundos || [], hoje: e ? fundoDeHoje(e) : null };
  }
  if (acao === 'escolha' && req.method === 'PUT') {
    const { fundos } = await corpo(req);
    if (!Array.isArray(fundos) || fundos.length > MAX_FUNDOS || !fundos.every((f) => typeof f === 'string' && RE_IMAGEM.test(f))) throw Object.assign(new Error(`Escolhe até ${MAX_FUNDOS} fundos.`), { codigo: 400 });
    const unicos = [...new Set(fundos)];
    if (!unicos.length) { const n = { ...escolhas }; delete n[chave]; guardar(n); return { ok: true, hoje: null }; }
    const antiga = escolhas[chave];
    let base = antiga;
    if (!base) {
      const r = await tmdb(`/${tipo}/${id}`, { append_to_response: 'external_ids', language: 'en-US' });
      base = { tipo, tmdb: r.id, imdb: r.external_ids?.imdb_id || r.imdb_id || null, tvdb: r.external_ids?.tvdb_id || null, nome: r.name || r.title, ano: (r.first_air_date || r.release_date || '').slice(0, 4) };
    }
    // Se o fundo de hoje continuar escolhido, fica ate a proxima troca.
    const atual = antiga ? Math.max(0, unicos.indexOf(fundoDeHoje(antiga))) : 0;
    const e = { ...base, fundos: unicos, desde: dia(), salto: atual };
    guardar({ ...escolhas, [chave]: e });
    imagem(fundoDeHoje(e)).catch(() => {});
    return { ok: true, hoje: fundoDeHoje(e) };
  }
  if (acao === 'seguinte' && req.method === 'POST') {
    const e = escolhas[chave];
    if (!e) throw Object.assign(new Error('Este título ainda não tem fundos guardados.'), { codigo: 404 });
    const n = { ...e, salto: (e.salto || 0) + 1 };
    guardar({ ...escolhas, [chave]: n });
    imagem(fundoDeHoje(n)).catch(() => {});
    return { ok: true, hoje: fundoDeHoje(n) };
  }
  throw Object.assign(new Error('Não encontrado.'), { codigo: 404 });
}
const PERMITIDOS = new Set((process.env.INGRESS_DE || '172.30.32.2').split(','));
const privado = http.createServer(async (req, res) => {
  const responder = (c, t, b) => {
    res.writeHead(c, { 'content-type': t, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src ${new URL(IMG).origin} data:` });
    res.end(b);
  };
  if (!PERMITIDOS.has((req.socket.remoteAddress || '').replace('::ffff:', ''))) return responder(403, 'text/plain; charset=utf-8', 'Abre esta página pelo Home Assistant.');
  try {
    const u = new URL(req.url.replace(/^\/+/, '/'), 'http://x');
    if (u.pathname.startsWith('/api/')) return responder(200, 'application/json', JSON.stringify(await api(req, u)));
    if (u.pathname === '/') return responder(200, 'text/html; charset=utf-8', PAGINA);
    responder(404, 'text/plain', '');
  } catch (e) {
    if (!e.codigo) console.log(`${new Date().toISOString()} erro: ${e.message}`);
    responder(e.codigo || 500, 'application/json', JSON.stringify({ erro: e.codigo ? e.message : 'Algo correu mal. Tenta outra vez.' }));
  }
});

// Prepara de hora a hora os fundos do dia, para a troca nao fazer esperar.
const preparar = () => { for (const e of Object.values(escolhas)) imagem(fundoDeHoje(e)).catch(() => {}); };
publico.listen(Number(process.env.PORTA || 8080), '127.0.0.1', () => console.log('Imagens prontas'));
privado.listen(Number(process.env.PORTA_PAGINA || 8099), () => console.log('Pagina de escolha pronta (abre-a no Home Assistant, em Fundos)'));
preparar();
setInterval(preparar, 3600000).unref();
