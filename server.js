import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 8_000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const ROUTES = new Map([
  ['/', 'index.html'],
  ['/market-volatility', 'play-market-volatility.html'],
  ['/market-volatility/', 'play-market-volatility.html'],
  ['/warehouse-logistics', 'play-warehouse-logistics.html'],
  ['/warehouse-logistics/', 'play-warehouse-logistics.html'],
  ['/cryptfall', 'play-cryptfall.html'],
  ['/cryptfall/', 'play-cryptfall.html'],
  ['/plushie-pals', 'play-plushie-pals.html'],
  ['/plushie-pals/', 'play-plushie-pals.html'],
  ['/the-fated-five', 'play-the-fated-five.html'],
  ['/the-fated-five/', 'play-the-fated-five.html'],
]);

const WAREHOUSE_THEME_VARS = `  <style>
    :root {
      --background: #0b1120;
      --foreground: #f1f5f9;
      --card: #131c31;
      --card-border: #1e293b;
      --border: #263449;
      --secondary: #1e293b;
      --secondary-foreground: #e2e8f0;
      --primary: #3b82f6;
      --primary-foreground: #ffffff;
      --success: #4ade80;
      --warning: #facc15;
      --error: #f87171;
      --muted-foreground: #94a3b8;
    }
  </style>`;

function transformWarehouseHtml(html) {
  let out = html.replace(
    /<script[^>]*src="https?:\/\/www\.gstatic\.com\/antigravity\/[^"]*tailwindcss[^"]*"[^>]*><\/script>/gi,
    '  <link rel="stylesheet" href="./warehouse-tailwind.css" />\n  <script src="https://cdn.tailwindcss.com"></script>'
  );
  if (!out.includes('--background:')) {
    out = out.replace('</head>', `${WAREHOUSE_THEME_VARS}\n</head>`);
  }
  return out;
}

const LIVE_GAMES = new Map([
  [
    '/games/market-volatility/index.html',
    {
      name: 'market-volatility',
      upstreamUrl:
        'https://raw.githubusercontent.com/michaelsimoes928-bot/market-volatility/main/market-volatility.html',
      fallbackPath: path.join(PUBLIC_DIR, 'games', 'market-volatility', 'index.html'),
      transform: null,
    },
  ],
  [
    '/games/warehouse-logistics/index.html',
    {
      name: 'warehouse-logistics',
      upstreamUrl:
        'https://raw.githubusercontent.com/michaelsimoes928-bot/Warehouse-game/main/index.html',
      fallbackPath: path.join(PUBLIC_DIR, 'games', 'warehouse-logistics', 'index.html'),
      transform: transformWarehouseHtml,
    },
  ],
  [
    '/games/cryptfall/index.html',
    {
      name: 'cryptfall',
      upstreamUrl:
        'https://raw.githubusercontent.com/michaelsimoes928-bot/cryptfall-survivors-crawler/main/survivors-floor-crawler.html',
      fallbackPath: path.join(PUBLIC_DIR, 'games', 'cryptfall', 'index.html'),
      transform: null,
    },
  ],
  [
    '/games/the-fated-five/index.html',
    {
      name: 'the-fated-five',
      upstreamUrl:
        'https://raw.githubusercontent.com/michaelsimoes928-bot/the-fated-five/main/the-fated-five.html',
      fallbackPath: path.join(PUBLIC_DIR, 'games', 'the-fated-five', 'index.html'),
      transform: null,
    },
  ],
]);

// Cache entries: { html: string, fetchedAt: number }
const gameCache = new Map();
const inFlightFetches = new Map();

function isValidHtml(text) {
  if (typeof text !== 'string' || text.length < 500) return false;
  const head = text.slice(0, 512).toLowerCase();
  return head.includes('<!doctype html') || head.includes('<html');
}

async function fetchUpstreamGame(config) {
  if (inFlightFetches.has(config.name)) {
    return inFlightFetches.get(config.name);
  }

  const promise = (async () => {
    const response = await fetch(config.upstreamUrl, {
      headers: {
        'User-Agent': 'The-Game-Arcade/1.0',
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Upstream HTTP ${response.status} for ${config.name}`);
    }

    const rawHtml = await response.text();
    if (!isValidHtml(rawHtml)) {
      throw new Error(`Upstream returned invalid HTML for ${config.name}`);
    }

    const html = config.transform ? config.transform(rawHtml) : rawHtml;
    const entry = { html, fetchedAt: Date.now() };
    gameCache.set(config.name, entry);
    return entry;
  })().finally(() => {
    inFlightFetches.delete(config.name);
  });

  inFlightFetches.set(config.name, promise);
  return promise;
}

async function getLiveGameHtml(config, forceRefresh) {
  const cached = gameCache.get(config.name);
  const now = Date.now();

  if (!forceRefresh && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return { html: cached.html, source: 'github-cache' };
  }

  try {
    const fresh = await fetchUpstreamGame(config);
    return { html: fresh.html, source: 'github-live' };
  } catch (err) {
    console.warn(`[live-pull] ${config.name} fetch failed: ${err.message}`);
    if (cached) {
      return { html: cached.html, source: 'github-stale' };
    }
    const fallbackHtml = await fs.promises.readFile(config.fallbackPath, 'utf8');
    return { html: fallbackHtml, source: 'bundled-fallback' };
  }
}

function resolveStaticPath(cleanPath) {
  if (ROUTES.has(cleanPath)) {
    return path.join(PUBLIC_DIR, ROUTES.get(cleanPath));
  }
  const normalized = path.normalize(cleanPath).replace(/^(\.\.(\/|\\|$))+/, '');
  let candidate = path.join(PUBLIC_DIR, normalized);
  if (!candidate.startsWith(PUBLIC_DIR)) return null;
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    candidate = path.join(candidate, 'index.html');
  }
  return fs.existsSync(candidate) && fs.statSync(candidate).isFile() ? candidate : null;
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const cleanPath = decodeURIComponent(reqUrl.pathname);

    if (cleanPath === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ok: true }));
      return;
    }

    const liveKey = cleanPath.endsWith('/') ? `${cleanPath}index.html` : cleanPath;
    if (LIVE_GAMES.has(liveKey)) {
      const config = LIVE_GAMES.get(liveKey);
      const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
      const { html, source } = await getLiveGameHtml(config, forceRefresh);
      const buf = Buffer.from(html, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buf.length,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Game-Source': source,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
      return;
    }

    const filePath = resolveStaticPath(cleanPath);
    if (!filePath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl =
      ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    console.error('[server] request error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  }
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

server.listen(port, host, () => {
  console.log(`Listening on http://localhost:${port}`);
});
