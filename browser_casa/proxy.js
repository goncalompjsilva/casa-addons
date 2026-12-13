// So deixa passar pedidos com o caminho secreto e reencaminha-os para o Playwright MCP.
const http = require('http');
const SEG = process.env.SEGREDO;
const PREFIXO = '/' + SEG;
const srv = http.createServer((req, res) => {
  if (!SEG || !(req.url === PREFIXO || req.url.startsWith(PREFIXO + '/'))) {
    res.writeHead(404); return res.end();
  }
  const caminho = req.url.slice(PREFIXO.length) || '/';
  const headers = { ...req.headers, host: '127.0.0.1:8931' };
  const up = http.request({ host: '127.0.0.1', port: 8931, method: req.method, path: caminho, headers }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(up);
});
srv.requestTimeout = 0; srv.timeout = 0; srv.keepAliveTimeout = 65000;
srv.listen(8080, '127.0.0.1', () => console.log('Proxy com caminho secreto em 127.0.0.1:8080'));
