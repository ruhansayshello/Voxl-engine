import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  VoxelMultiplayerServer,
  type NetSocketLike,
} from './src/engine/net/VoxelMultiplayerServer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolvePort(): number {
  const portArgIdx = process.argv.findIndex((arg) => arg === '--port' || arg === '-p');
  if (portArgIdx !== -1 && process.argv[portArgIdx + 1]) {
    const val = Number(process.argv[portArgIdx + 1]);
    if (!isNaN(val) && val > 0) return val;
  }
  const envPort =
    process.env.PORT || process.env.DEFAULT_APP_PORT || process.env.APP_PORT;
  if (envPort) {
    const val = Number(envPort);
    if (!isNaN(val) && val > 0) return val;
  }
  return 3000;
}

const PORT = resolvePort();

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip',
  '.wasm': 'application/wasm',
};

const NO_HMR_VITE_CLIENT = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`;

function getLatestMtimeMs(targetPath: string): number {
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const childNewest = getLatestMtimeMs(path.join(targetPath, entry.name));
    if (childNewest > newest) newest = childNewest;
  }
  return newest;
}

function isDistFresh(rootDir: string, distIndexPath: string): boolean {
  if (!fs.existsSync(distIndexPath)) return false;
  try {
    const distMtime = fs.statSync(distIndexPath).mtimeMs;
    const htmlMtime = getLatestMtimeMs(path.join(rootDir, 'index.html'));
    const srcMtime = getLatestMtimeMs(path.join(rootDir, 'src'));
    return distMtime >= Math.max(htmlMtime, srcMtime);
  } catch {
    return false;
  }
}

async function startServer() {
  const distPath = path.join(__dirname, 'dist');
  const distIndexPath = path.join(distPath, 'index.html');
  const useStaticDist =
    fs.existsSync(distIndexPath) &&
    (process.env.NODE_ENV === 'production' || isDistFresh(__dirname, distIndexPath));

  let viteInstance: any = null;
  let viteReadyPromise: Promise<any> | null = null;

  if (!useStaticDist) {
    process.env.DISABLE_HMR = 'true';
    viteReadyPromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      viteInstance = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          ws: false,
          watch: null,
        },
        appType: 'custom',
      });
      return viteInstance;
    })();

    viteReadyPromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });
  }

  const multiplayerServer = new VoxelMultiplayerServer({ defaultSeed: 4207 });
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 32 * 1024,
  });

  wss.on('connection', (ws, req) => {
    const reqUrl = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
    const initialRoom = reqUrl.searchParams.get('room') || undefined;
    const initialName = reqUrl.searchParams.get('name') || undefined;
    const socketAdapter = ws as unknown as NetSocketLike;

    multiplayerServer.handleConnection(socketAdapter, {
      roomId: initialRoom,
      name: initialName,
    });

    ws.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      multiplayerServer.handleMessage(socketAdapter, text);
    });

    ws.on('close', () => {
      multiplayerServer.handleDisconnect(socketAdapter);
    });

    ws.on('error', () => {
      multiplayerServer.handleDisconnect(socketAdapter);
    });
  });

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');

    const rawUrl = req.url || '/';
    const pathname = rawUrl.split('?')[0];

    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          engine: 'voxl',
          multiplayer: true,
          players: multiplayerServer.getTotalPlayerCount(),
          rooms: multiplayerServer.getRoomSummaries().length,
          mode: useStaticDist ? 'dist' : 'vite',
        })
      );
      return;
    }

    if (pathname === '/api/rooms') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(
        JSON.stringify({
          ok: true,
          players: multiplayerServer.getTotalPlayerCount(),
          rooms: multiplayerServer.getRoomSummaries(),
        })
      );
      return;
    }

    if (!useStaticDist && pathname === '/@vite/client') {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(NO_HMR_VITE_CLIENT);
      return;
    }

    if (!useStaticDist && viteReadyPromise) {
      try {
        const vite = viteInstance || (await viteReadyPromise);
        vite.middlewares(req, res, async () => {
          try {
            const hasFileExt =
              pathname !== '/' &&
              pathname !== '/index.html' &&
              path.extname(pathname) !== '';
            if (hasFileExt) {
              res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
              res.end('Not Found');
              return;
            }
            const indexPath = path.join(__dirname, 'index.html');
            let template = fs.readFileSync(indexPath, 'utf-8');
            template = await vite.transformIndexHtml(rawUrl, template);
            template = template.replace(
              /<script\s+type="module"\s+src="[^"]*\/@vite\/client"><\/script>\s*/g,
              ''
            );
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-cache',
            });
            res.end(template);
          } catch (e) {
            if (viteInstance) {
              viteInstance.ssrFixStacktrace(e as Error);
            }
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end(String(e));
          }
        });
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(String(err));
      }
      return;
    }

    // Fast static bundle handler using native node:fs with strict directory confinement
    const safeRel = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
    const resolvedDist = path.resolve(distPath);
    let targetFile = path.resolve(distPath, safeRel === '/' ? 'index.html' : safeRel.replace(/^[/\\]+/, ''));
    if (!targetFile.startsWith(resolvedDist + path.sep) && targetFile !== resolvedDist) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    const hasFileExt =
      pathname !== '/' && pathname !== '/index.html' && path.extname(pathname) !== '';
    if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
      if (hasFileExt) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      targetFile = distIndexPath;
    }

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl =
      targetFile === distIndexPath || ext === '.html' || ext === '.json'
        ? 'no-cache'
        : pathname.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    });
    fs.createReadStream(targetFile).pipe(res);
  });

  // Handle WebSocket upgrade requests on /ws (same port 3000 alongside HTTP)
  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '/').split('?')[0];
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  server.on('error', (err) => {
    console.error(`HTTP server error on port ${PORT}:`, err);
    process.exit(1);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`VOXL Engine native server listening on http://0.0.0.0:${PORT} (WebSocket /ws ready)`);
  });

  const shutdown = () => {
    for (const client of wss.clients) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        // Ignore close errors
      }
    }
    wss.close();
    if (viteInstance && typeof viteInstance.close === 'function') {
      viteInstance.close().catch(() => {});
    }
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
