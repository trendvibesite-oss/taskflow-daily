const http = require('http');
const fs = require('fs');
const path = require('path');
const { getUpdateBundle, buildOfflineHtml, buildStampedServiceWorker } = require('./build-offline');

const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const BACKUP_FILE = path.join(DATA_DIR, 'tasks-backup.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

/**
 * Attach permissive CORS and Private Network Access headers so both the
 * hosted PWA and locally opened TaskFlow-Offline.html can check/pull updates.
 */
function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  setCorsHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(payload, null, 2));
}

function readRequestBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function resolveStaticPath(urlPath) {
  const cleanPath = urlPath === '/' ? '/index.html' : urlPath;
  const normalized = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  const candidate = path.join(PUBLIC_DIR, normalized);
  if (!candidate.startsWith(PUBLIC_DIR)) {
    return null;
  }
  return candidate;
}

function createServer(rootDir = ROOT_DIR) {
  const dataDir = path.join(rootDir, 'data');
  const backupFile = path.join(dataDir, 'tasks-backup.json');
  const publicDir = path.join(rootDir, 'public');

  function resolvePath(urlPath) {
    const cleanPath = urlPath === '/' ? '/index.html' : urlPath;
    const normalized = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
    const candidate = path.join(publicDir, normalized);
    if (!candidate.startsWith(publicDir)) {
      return null;
    }
    return candidate;
  }

  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (req.method === 'OPTIONS') {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, mode: 'local-host', time: new Date().toISOString() });
        return;
      }

      if (pathname === '/api/version' && req.method === 'GET') {
        const bundle = getUpdateBundle(rootDir);
        sendJson(res, 200, {
          name: bundle.name,
          version: bundle.version,
          buildNumber: bundle.buildNumber,
          releasedAt: bundle.releasedAt,
          changelog: bundle.changelog,
          bundleHash: bundle.bundleHash
        });
        return;
      }

      if (pathname === '/api/update-bundle' && req.method === 'GET') {
        const bundle = getUpdateBundle(rootDir);
        const headers = {};
        if (reqUrl.searchParams.get('download') === '1') {
          headers['Content-Disposition'] = `attachment; filename="taskflow-update-v${bundle.version}.json"`;
        }
        sendJson(res, 200, bundle, headers);
        return;
      }

      if (pathname === '/api/download-offline' && req.method === 'GET') {
        const bundle = getUpdateBundle(rootDir);
        const origin = `http://${req.headers.host || 'localhost:4173'}`;
        const html = buildOfflineHtml(rootDir, origin);
        setCorsHeaders(res);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': `attachment; filename="TaskFlow-Offline-v${bundle.version}.html"`,
          'Cache-Control': 'no-store'
        });
        res.end(html);
        return;
      }

      if (pathname === '/api/backup' && req.method === 'GET') {
        if (!fs.existsSync(backupFile)) {
          sendJson(res, 200, { tasks: [], savedAt: null });
          return;
        }
        const data = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
        sendJson(res, 200, data);
        return;
      }

      if (pathname === '/api/backup' && req.method === 'POST') {
        const rawBody = await readRequestBody(req);
        const parsed = JSON.parse(rawBody || '{}');
        if (!Array.isArray(parsed.tasks)) {
          sendJson(res, 400, { error: 'Expected { tasks: [...] }' });
          return;
        }
        fs.mkdirSync(dataDir, { recursive: true });
        const payload = {
          savedAt: new Date().toISOString(),
          taskCount: parsed.tasks.length,
          tasks: parsed.tasks
        };
        const tmpFile = `${backupFile}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf8');
        fs.renameSync(tmpFile, backupFile);
        sendJson(res, 200, { ok: true, savedAt: payload.savedAt, taskCount: payload.taskCount });
        return;
      }

      if (pathname === '/version.json' && req.method === 'GET') {
        const bundle = getUpdateBundle(rootDir);
        sendJson(res, 200, {
          name: bundle.name,
          version: bundle.version,
          buildNumber: bundle.buildNumber,
          releasedAt: bundle.releasedAt,
          changelog: bundle.changelog,
          bundleHash: bundle.bundleHash
        });
        return;
      }

      if (pathname === '/sw.js' && req.method === 'GET') {
        const stampedSw = buildStampedServiceWorker(rootDir);
        setCorsHeaders(res);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(stampedSw);
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      const filePath = resolvePath(pathname);
      if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      setCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || '127.0.0.1';
  const server = createServer(ROOT_DIR);
  server.listen(port, host, () => {
    console.log(`TaskFlow Daily host is running at http://${host}:${port}`);
    console.log(`- Install Offline Desktop App (PWA) from: http://localhost:${port}`);
    console.log(`- Direct Offline HTML download: http://localhost:${port}/api/download-offline`);
    console.log(`- Update check endpoint: http://localhost:${port}/api/version`);
  });
}

module.exports = {
  createServer
};
