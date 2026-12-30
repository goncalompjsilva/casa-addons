// Fundos de casa: fundos e logos. Um servidor publico que so entrega imagens (Tailscale Funnel)
// e uma pagina de escolha que so abre dentro do Home Assistant (Ingress).
const http = require('http');
const fs = require('fs');
const path = require('path');

const DADOS = process.env.DADOS || '/data';
const lerJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const OPCOES = lerJson(path.join(DADOS, 'options.json'), {});
const CHAVE = process.env.TMDB_KEY || OPCOES.tmdb_api_key || '';
// Espaco do Pictorium (so o identificador, nao a password): posters e landscapes mudam-se la.
const PICTORIUM = 'https://pictorium.elfhosted.com';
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
const MAX_ESCOLHAS = 60;
const RE_IMAGEM = /^\/[A-Za-z0-9_-]{5,60}\.(jpg|jpeg|png)$/;
// Cada lista de um titulo: tamanho a pedir ao TMDB, e campos com o dia em que comecou e o avanco.
const LISTAS = {
  fundos: { tam: 'original', desde: 'desde', salto: 'salto' },
  logos: { tam: 'w1280', desde: 'logosDesde', salto: 'logosSalto' },
};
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
  const usadas = new Set(Object.values(novas).flatMap((e) => [...e.fundos, ...(e.logos || [])].map((f) => f.slice(1))));
  for (const f of fs.readdirSync(PASTA)) if (!usadas.has(f) && !f.endsWith('.tmp')) fs.rm(path.join(PASTA, f), () => {});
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
  const lista = e?.[qual] || [], n = lista.length, c = LISTAS[qual];
  return n ? lista[(((dia() - e[c.desde] + (e[c.salto] || 0)) % n) + n) % n] : null;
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

// Imagens normais do TMDB para um titulo sem escolha, guardadas em memoria.
const normais = new Map();
async function normal(tipo, ids) {
  const chave = `${tipo}|${ids.imdb || ''}|${ids.tmdb || ''}|${ids.tvdb || ''}`;
  const g = normais.get(chave);
  if (g && g.ate > Date.now()) return g.valor;
  let r = null;
  const comLogos = { append_to_response: 'images', include_image_language: 'en,null,xx' };
  if (ids.tmdb) r = await tmdb(`/${tipo}/${ids.tmdb}`, comLogos).catch((e) => { if (e.codigo === 404) return null; throw e; });
  if (!r && (ids.imdb || ids.tvdb)) {
    const f = await tmdb(`/find/${ids.imdb || ids.tvdb}`, { external_source: ids.imdb ? 'imdb_id' : 'tvdb_id' });
    r = (tipo === 'movie' ? f.movie_results : f.tv_results)?.[0] || null;
    if (r) r = await tmdb(`/${tipo}/${r.id}`, comLogos);
  }
  const valor = r ? { tmdb: r.id, fundos: r.backdrop_path || null, logos: logoNormal(limpar(r.images?.logos || [])) } : null;
  if (normais.size > 3000) normais.delete(normais.keys().next().value);
  normais.set(chave, { valor, ate: Date.now() + (valor ? 24 : 1) * 3600000 });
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

// ---------- servidor publico: so imagens ----------
const RE_PEDIDO = /^\/(fundo|logo)\/([a-z.]{2,20})\/(tt\d{5,12})?_(\d{1,10})?_(\d{1,10})?\.(?:jpg|png)$/i;
const publico = http.createServer(async (req, res) => {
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
});

// ---------- pagina de escolha: so pelo Home Assistant ----------
const PAGINA = fs.readFileSync(path.join(__dirname, 'pagina.html'));
const resumo = (e) => ({ tipo: e.tipo, tmdb: e.tmdb, nome: e.nome, ano: e.ano, fundos: e.fundos.length, logos: (e.logos || []).length, hoje: deHoje(e, 'fundos') || e.normal || null, logo: deHoje(e, 'logos') });
const corpo = (req) => new Promise((ok, mal) => {
  let t = '';
  req.on('data', (c) => { t += c; if (t.length > 20000) { mal(Object.assign(new Error('Pedido demasiado grande.'), { codigo: 413 })); req.destroy(); } });
  req.on('end', () => { try { ok(JSON.parse(t || '{}')); } catch { mal(Object.assign(new Error('Pedido inválido.'), { codigo: 400 })); } });
  req.on('error', mal);
});
// Descarrega ja as imagens de hoje, para o primeiro pedido nao esperar.
const adiantar = (e) => { for (const q of Object.keys(LISTAS)) { const f = deHoje(e, q); if (f) imagem(f, q).catch(() => {}); } };
async function api(req, u) {
  const [, , acao, tipo, id] = u.pathname.split('/');
  const chave = `${tipo}:${id}`;
  if (acao === 'estado' && req.method === 'GET') {
    return { chave: !!CHAVE, img: IMG, hora: HORA_TROCA, pictorium: ESPACO && { url: PICTORIUM, espaco: ESPACO }, titulos: Object.values(escolhas).sort((a, b) => a.nome.localeCompare(b.nome)).map(resumo) };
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
      for (const f of escolhidos) if (!lista.some((b) => b.f === f)) lista.unshift({ f, texto: false, ing: true, l: 0 });
      return { lista, normal, escolhidos, hoje: deHoje(e, qual) };
    };
    return {
      tipo, tmdb: r.id, nome: r.name || r.title, ano: (r.first_air_date || r.release_date || '').slice(0, 4),
      fundos: juntar('backdrops', 'fundos', () => r.backdrop_path),
      logos: juntar('logos', 'logos', logoNormal),
    };
  }
  if (acao === 'escolha' && req.method === 'PUT') {
    const dados = await corpo(req);
    const quais = Object.keys(LISTAS).filter((q) => dados[q] !== undefined);
    if (!quais.length || !quais.every((q) => Array.isArray(dados[q]) && dados[q].length <= MAX_ESCOLHAS && dados[q].every((f) => typeof f === 'string' && RE_IMAGEM.test(f)))) throw Object.assign(new Error(`Escolhe até ${MAX_ESCOLHAS} imagens.`), { codigo: 400 });
    let base = escolhas[chave];
    if (!base) {
      if (quais.every((q) => !dados[q].length)) return { ok: true, fundos: null, logos: null };
      const r = await tmdb(`/${tipo}/${id}`, { append_to_response: 'external_ids', language: 'en-US' });
      base = { tipo, tmdb: r.id, imdb: r.external_ids?.imdb_id || r.imdb_id || null, tvdb: r.external_ids?.tvdb_id || null, nome: r.name || r.title, ano: (r.first_air_date || r.release_date || '').slice(0, 4), normal: r.backdrop_path || null, fundos: [] };
      base = escolhas[chave] || base;
    }
    const e = { ...base };
    for (const q of quais) {
      const c = LISTAS[q], unicos = [...new Set(dados[q])];
      // Se a imagem de hoje continuar escolhida, fica ate a proxima troca.
      e[c.salto] = Math.max(0, unicos.indexOf(deHoje(base, q)));
      e[c.desde] = dia();
      e[q] = unicos;
    }
    const novas = { ...escolhas, [chave]: e };
    if (!e.fundos.length && !e.logos?.length) delete novas[chave];
    guardar(novas);
    adiantar(e);
    return { ok: true, fundos: deHoje(e, 'fundos'), logos: deHoje(e, 'logos') };
  }
  if (acao === 'seguinte' && req.method === 'POST') {
    const { qual } = await corpo(req);
    const e = escolhas[chave];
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
    res.writeHead(c, { 'content-type': t, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src ${new URL(IMG).origin} ${PICTORIUM} data:` });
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

// Prepara de hora a hora as imagens do dia, para a troca nao fazer esperar.
const preparar = () => Object.values(escolhas).forEach(adiantar);
publico.listen(Number(process.env.PORTA || 8080), '127.0.0.1', () => console.log('Imagens prontas'));
privado.listen(Number(process.env.PORTA_PAGINA || 8099), () => console.log('Pagina de escolha pronta (abre-a no Home Assistant, em Fundos)'));
preparar();
setInterval(preparar, 3600000).unref();
