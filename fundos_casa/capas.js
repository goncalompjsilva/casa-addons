// Desenha os posters e as landscapes com as ribbons.
// Medidas e sombras adaptadas do Pictorium (github.com/eful97/pictorium), AGPL-3.0: ver LICENSE.
// As letras sao da fonte Inter (SIL OFL), ja convertidas em desenho (glifos.json), por isso nao e preciso instalar fontes.
const sharp = require('sharp');
const GLIFOS = require('./glifos.json');
sharp.concurrency(2);
sharp.cache({ memory: 64 });

const TELA = { poster: [500, 750], landscape: [768, 432] };
const VERSAO = 1; // aumentar quando o desenho mudar, para refazer as capas guardadas

// Uma linha de texto centrada em (x, y), com espaco entre letras.
function linha(texto, x, y, tamanho, peso, espaco, cor) {
  const g = GLIFOS[peso], k = tamanho / 1000;
  const larguras = [...texto].map((c) => g[c][0] * k);
  let px = x - (larguras.reduce((a, b) => a + b, 0) + espaco * (texto.length - 1)) / 2;
  const base = y + (g.cap * k) / 2;
  return [...texto].map((c, i) => {
    const d = `<path transform="translate(${px.toFixed(2)} ${base.toFixed(2)}) scale(${k})" d="${g[c][1]}" fill="${cor}"/>`;
    px += larguras[i] + espaco;
    return d;
  }).join('');
}
// Ribbon branca do Top 20. w = largura.
function ribbon(w, top) {
  const h = Math.round(w * 1.65), incl = w * 0.07, bico = h - w * 0.15, m = w * 0.057, meio = w / 2, cx = w * 0.51;
  const tinta = (a) => `rgba(18,18,18,${a})`, dois = top > 9;
  const forma = `M0 0H${w}L${w - incl} ${h}L${meio} ${bico}L0 ${h}Z`;
  const dentro = `M${m} 0V${h - m * 1.85}L${meio} ${bico - m}L${w - incl - m * 0.9} ${h - m * 1.85}L${w - m} 0`;
  const texto = linha('TOP', cx + w * 0.005, w * 0.234, w * 0.165, 800, w * 0.026, tinta(0.88))
    + linha(String(top), cx - w * 0.01, w * (dois ? 0.69 : 0.698), w * (dois ? 0.6 : 0.68), 900, dois ? -w * 0.012 : 0, tinta(0.86))
    + linha('TODAY', cx, w * 1.228, w * 0.132, 700, w * 0.0165, tinta(0.72));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w + 14}" height="${h + 14}"><defs>
<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgba(255,255,255,.97)"/><stop offset="1" stop-color="rgba(255,255,255,.9)"/></linearGradient>
<filter id="s" x="-20%" y="-20%" width="150%" height="150%"><feDropShadow dx="1" dy="2" stdDeviation="3" flood-color="#000" flood-opacity=".5"/></filter></defs>
<path d="${forma}" fill="url(#g)" filter="url(#s)"/><path d="${dentro}" fill="none" stroke="${tinta(0.2)}" stroke-width="1"/>${texto}</svg>`;
}
function sombras(forma) {
  const [w, h] = TELA[forma], topo = forma === 'poster' ? 0.225 : 0.375;
  const canto = forma === 'landscape' ? `<radialGradient id="c" cx="0%" cy="100%" r="85%"><stop offset="0" stop-opacity=".82"/><stop offset=".45" stop-opacity=".55"/><stop offset=".75" stop-opacity=".18"/><stop offset="1" stop-opacity="0"/></radialGradient>` : '';
  return (comCanto) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs>
<radialGradient id="v" cx="50%" cy="50%" r="72%"><stop offset=".55" stop-opacity="0"/><stop offset="1" stop-opacity=".22"/></radialGradient>
<linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-opacity="${topo}"/><stop offset="1" stop-opacity="0"/></linearGradient>${canto}</defs>
<rect width="${w}" height="${h}" fill="url(#v)"/>${comCanto ? `<rect width="${w}" height="${h}" fill="url(#c)"/>` : ''}<rect width="${w}" height="${Math.round(h * 0.25)}" fill="url(#t)"/></svg>`);
}
const SOMBRA = { poster: sombras('poster'), landscape: sombras('landscape') };

// Faixa de baixo desfocada e escurecida, para o logo se ler (altura 30%, a entrar aos poucos).
async function faixa(base, w, h) {
  const alto = Math.round(h * 0.3) + 16, topo = h - alto;
  const { data } = await sharp(base).extract({ left: 0, top: topo, width: w, height: alto }).blur(14).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const fora = Buffer.alloc(w * alto * 4);
  for (let y = 0; y < alto; y++) {
    const u = 1 - (1 - y / (alto - 1)) ** 2.25, luz = 1 - 0.3 * u, a = Math.round(u * 255);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3, j = (y * w + x) * 4;
      fora[j] = data[i] * luz; fora[j + 1] = data[i + 1] * luz; fora[j + 2] = data[i + 2] * luz; fora[j + 3] = a;
    }
  }
  return { input: fora, raw: { width: w, height: alto, channels: 4 }, left: 0, top: topo };
}
async function posto(logo, w, h) {
  const m = await sharp(logo).metadata();
  const escala = Math.min(37.5 * (m.width / m.height) ** (2 / 3), 40) / 100;
  let lw = w * escala, lh = (lw * m.height) / m.width;
  if (lh > h * 0.24) { lh = h * 0.24; lw = (lh * m.width) / m.height; }
  const { data, info } = await sharp(logo).resize(Math.max(1, Math.round(lw)), Math.max(1, Math.round(lh)), { fit: 'fill' }).png().toBuffer({ resolveWithObject: true });
  return { input: data, left: 46, top: Math.max(0, h - info.height - 8) };
}
// forma: poster | landscape. logo so nas landscapes sem texto. top: 1..20, ou 0 sem ribbon.
async function desenhar({ forma, imagem, logo, top }) {
  const [w, h] = TELA[forma];
  const base = await sharp(imagem).resize(w, h, { fit: 'cover' }).removeAlpha().toColourspace('srgb').png({ compressionLevel: 1 }).toBuffer();
  const camadas = [];
  if (logo) camadas.push(await faixa(base, w, h));
  camadas.push({ input: SOMBRA[forma](!!logo), left: 0, top: 0 });
  if (logo) camadas.push(await posto(logo, w, h));
  if (top) camadas.push({ input: Buffer.from(ribbon(forma === 'poster' ? 106 : 95, top)), left: 0, top: 0 });
  return sharp(base).composite(camadas).webp({ quality: 84, effort: 2 }).toBuffer();
}

// Nota de 0 a 1: quanto o logo se le bem por cima desta imagem. Adaptado do "best fit" do Pictorium:
// zona do logo lisa (35%), contraste com o logo (30%), pouco detalhe (25%), sem pele/caras por tras, e desconto se houver texto.
const limite = (v) => Math.min(1, Math.max(0, v));
const luz = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
async function prepararLogo(logo) {
  const [w, h] = TELA.landscape, p = await posto(logo, w, h);
  const { data, info } = await sharp(p.input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height, x: p.left, y: p.top };
}
function pele(r, g, b) {
  const max = Math.max(r, g, b), dif = max - Math.min(r, g, b);
  if (max < 38 || !dif || dif / max < 0.12) return false;
  const c = max === r ? ((g - b) / dif) * 60 : max === g ? ((b - r) / dif) * 60 + 120 : ((r - g) / dif) * 60 + 240;
  return (c < 0 ? c + 360 : c) < 55 || (c < 0 ? c + 360 : c) > 335;
}
async function nota(imagem, l) {
  const [W, H] = TELA.landscape;
  const { data } = await sharp(imagem).resize(W, H, { fit: 'cover' }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const x0 = Math.max(0, l.x - 24), y0 = Math.max(0, l.y - 24), x1 = Math.min(W, l.x + l.w + 24), y1 = Math.min(H, l.y + l.h + 24);
  let n = 0, soma = 0, quad = 0, arestas = 0, lisos = 0, carne = 0, linhas = 0, alternam = 0, antes = null;
  for (let y = y0; y < y1; y++) {
    let claros = 0, escuros = 0;
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 3, v = luz(data, i);
      n += 1; soma += v; quad += v * v;
      if (v > 180) claros += 1; else if (v < 60) escuros += 1;
      if (pele(data[i], data[i + 1], data[i + 2])) carne += 1;
      if (x + 1 < x1 && y + 1 < y1) {
        const d = Math.abs(v - luz(data, i + 3));
        arestas += d + Math.abs(v - luz(data, i + W * 3)); if (d < 5) lisos += 1;
      }
    }
    if ((y - y0) % 4 === 0) {
      const min = (x1 - x0) * 0.3; linhas += 1;
      if (antes && ((claros > min && antes[1] > min) || (escuros > min && antes[0] > min))) alternam += 1;
      antes = [claros, escuros];
    }
  }
  const desvio = Math.sqrt(Math.max(0, quad / n - (soma / n) ** 2)), aresta = arestas / (2 * n);
  let tinta = 0, conta = 0, fraca = 0;
  for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
    const m = (y * l.w + x) * 4, a = l.data[m + 3], px = l.x + x, py = l.y + y;
    if (a <= 32 || px >= W || py >= H) continue;
    const i = (py * W + px) * 3;
    const d = (a / 255) * Math.sqrt(0.3 * (l.data[m] - data[i]) ** 2 + 0.59 * (l.data[m + 1] - data[i + 1]) ** 2 + 0.11 * (l.data[m + 2] - data[i + 2]) ** 2) / 255;
    tinta += d; conta += 1; if (d < 0.15) fraca += 1;
  }
  let contraste = conta ? limite((tinta / conta) * 1.8) : 0.5;
  const parte = conta ? fraca / conta : 0;
  if (parte > 0.35) contraste *= 1 - (parte - 0.35) / 0.65;
  const lisa = limite(1 - limite(desvio / 80) - (carne / n > 0.08 ? (carne / n) * 0.6 : 0)), detalhe = 1 - limite(aresta / 60);
  let r = (lisa * 0.35 + contraste * 0.3 + detalhe * 0.25 + 0.1) * Math.min(1, contraste * 2.5 + 0.25);
  if (contraste < 0.35) r = Math.min(r, 0.55);
  const texto = limite(desvio / 70) * 0.25 + limite(aresta / 50) * 0.25 + limite((lisos / n) * 3) * 0.2 + limite((alternam / linhas - 0.1) * 3) * 0.3;
  // Impressao digital da imagem (9x8 cinzentos), para reconhecer versoes quase iguais.
  const p = await sharp(imagem).removeAlpha().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let marca = '';
  for (let y = 0; y < 8; y++) { let b = 0; for (let x = 0; x < 8; x++) b = b * 2 + (p[y * 9 + x] > p[y * 9 + x + 1] ? 1 : 0); marca += b.toString(16).padStart(2, '0'); }
  return [Number(limite(r * (1 - limite((texto - 0.35) / 0.65) * 0.38)).toFixed(3)), marca];
}
module.exports = { desenhar, prepararLogo, nota, VERSAO };
