// So deixa passar pedidos de leitura com o caminho secreto, e so para o Torrentio.
// Nunca regista enderecos: o caminho leva o segredo e a chave do debrid.
const http = require('http');
const https = require('https');
const SEG = process.env.SEGREDO;
const DESTINO = new URL(process.env.DESTINO || 'https://torrentio.strem.fun');
const PORTA = Number(process.env.PORTA || 8080);
const LIMITE_MS = Number(process.env.LIMITE_MS || 15000);
const PREFIXO = '/' + SEG;
// [config/]manifest.json ou [config/](stream|catalog|meta)/....json
const PERMITIDO = /^\/(?:[^/?#]+\/)?(?:manifest|(?:stream|catalog|meta)\/[^/?#]+\/[^?#]+)\.json$/;
const cliente = DESTINO.protocol === 'http:' ? http : https;
const agente = new cliente.Agent({ keepAlive: true, maxSockets: 10 });

const srv = http.createServer((req, res) => {
  const fim = (codigo) => { if (!res.headersSent) res.writeHead(codigo); res.end(); };
  if (!SEG || !req.url.startsWith(PREFIXO + '/')) return fim(404);
  if (req.method !== 'GET' && req.method !== 'HEAD') return fim(405);
  const caminho = req.url.slice(PREFIXO.length);
  if (!PERMITIDO.test(caminho) || caminho.includes('..')) return fim(404);

  const tipo = (caminho.match(/\/(manifest|stream|catalog|meta)(?:\/|\.json)/) || [])[1];
  const inicio = Date.now();
  let registado = false;
  const registar = (r) => {
    if (registado) return;
    registado = true;
    console.log(`${new Date().toISOString()} ${tipo} ${r} ${Date.now() - inicio}ms`);
  };
  const headers = { host: DESTINO.host, accept: 'application/json' };
  for (const h of ['user-agent', 'accept-encoding']) if (req.headers[h]) headers[h] = req.headers[h];

  const up = cliente.request(DESTINO, { method: req.method, path: caminho, headers, agent: agente }, (r) => {
    const saida = {};
    for (const h of ['content-type', 'content-encoding', 'content-length', 'cache-control', 'retry-after']) {
      if (r.headers[h]) saida[h] = r.headers[h];
    }
    res.writeHead(r.statusCode, saida);
    r.on('error', () => res.destroy());
    r.pipe(res);
    res.on('finish', () => registar(r.statusCode));
  });
  const prazo = setTimeout(() => up.destroy(new Error('tempo esgotado')), LIMITE_MS);
  up.on('close', () => clearTimeout(prazo));
  up.on('error', (e) => { registar('erro ' + (e.code || e.message)); if (res.headersSent) res.destroy(); else fim(502); });
  res.on('close', () => { if (!res.writableFinished) up.destroy(); });
  up.end();
});
srv.listen(PORTA, '127.0.0.1', () => console.log(`Proxy do Torrentio em 127.0.0.1:${PORTA}`));
