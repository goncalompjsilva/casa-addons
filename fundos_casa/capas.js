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
module.exports = { desenhar, VERSAO };
