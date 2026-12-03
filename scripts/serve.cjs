const http = require('node:http');
const { createReadStream, statSync } = require('node:fs');
const path = require('node:path');
const assets = require('./assets.cjs');
const versionedWorker = require('./worker-source.cjs');

const args = process.argv.slice(2);
const isPreview = args[0] === 'dist';
const root = path.join(__dirname, '..', isPreview ? 'dist' : '');
const hostIndex = args.indexOf('--host');
const portIndex = args.indexOf('--port');
const host = hostIndex < 0 ? 'localhost'
  : args[hostIndex + 1]?.startsWith('--') ? '0.0.0.0' : args[hostIndex + 1] || '0.0.0.0';
const port = Number(portIndex < 0 ? process.env.PORT || (isPreview ? 4173 : args[0] === 'source' ? 3000 : 5173)
  : args[portIndex + 1]);
const hosted = new Set([...assets, 'sw.js']);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8'
};

http.createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const { pathname } = new URL(request.url, 'http://localhost');
    const name = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
    if (!hosted.has(name)) {
      response.writeHead(404).end('Not found');
      return;
    }
    if (name === 'sw.js' && !isPreview) {
      const worker = versionedWorker(root, assets);
      response.writeHead(200, {
        'Content-Type': types['.js'], 'Content-Length': Buffer.byteLength(worker), 'Cache-Control': 'no-cache'
      });
      response.end(request.method === 'HEAD' ? undefined : worker);
      return;
    }
    const file = path.join(root, name);
    const size = statSync(file).size;
    response.writeHead(200, { 'Content-Type': types[path.extname(file)], 'Content-Length': size, 'Cache-Control': 'no-cache' });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch {
    response.writeHead(404).end('Not found');
  }
}).listen(port, host, () => console.log(`Vault is available at http://${host}:${port}`));
