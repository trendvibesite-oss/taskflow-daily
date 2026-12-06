const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_MARKER_START = '<!-- APP_ROOT_START -->';
const ROOT_MARKER_END = '<!-- APP_ROOT_END -->';

/**
 * Safely serialize JSON for embedding inside an HTML <script> tag.
 * Escapes '<' to prevent premature </script> closing inside CSS/JS payloads.
 */
function safeJsonForHtml(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

/**
 * Extract inner content of the app root container from public/index.html.
 */
function extractAppRootHtml(indexHtml) {
  const startIdx = indexHtml.indexOf(ROOT_MARKER_START);
  const endIdx = indexHtml.indexOf(ROOT_MARKER_END);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error('Could not find APP_ROOT_START / APP_ROOT_END markers in public/index.html');
  }
  const block = indexHtml.slice(startIdx + ROOT_MARKER_START.length, endIdx).trim();
  const openTag = '<div id="app-root">';
  const closeTag = '</div>';
  if (!block.startsWith(openTag) || !block.endsWith(closeTag)) {
    throw new Error('APP_ROOT block must wrap a single <div id="app-root">...</div>');
  }
  return block.slice(openTag.length, block.length - closeTag.length).trim();
}

/**
 * Read version metadata and all client app source files into a single update bundle.
 */
function getUpdateBundle(rootDir = __dirname) {
  const versionRaw = fs.readFileSync(path.join(rootDir, 'version.json'), 'utf8');
  const versionInfo = JSON.parse(versionRaw);

  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  const styles = fs.readFileSync(path.join(rootDir, 'public', 'styles.css'), 'utf8');
  const dbJs = fs.readFileSync(path.join(rootDir, 'public', 'db.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'public', 'app.js'), 'utf8');

  const html = extractAppRootHtml(indexHtml);

  const hash = crypto
    .createHash('sha256')
    .update(versionInfo.version || '')
    .update(String(versionInfo.buildNumber || 1))
    .update(html)
    .update(styles)
    .update(dbJs)
    .update(appJs)
    .digest('hex')
    .slice(0, 12);

  return {
    name: versionInfo.name || 'TaskFlow Daily',
    version: versionInfo.version || '1.0.0',
    buildNumber: Number(versionInfo.buildNumber || 1),
    releasedAt: versionInfo.releasedAt || new Date().toISOString().slice(0, 10),
    changelog: Array.isArray(versionInfo.changelog) ? versionInfo.changelog : [],
    bundleHash: hash,
    html,
    styles,
    dbJs,
    appJs
  };
}

/**
 * Build a stamped sw.js file so every new version or content change produces a fresh Service Worker cache name.
 */
function buildStampedServiceWorker(rootDir = __dirname) {
  const bundle = getUpdateBundle(rootDir);
  const swTemplate = fs.readFileSync(path.join(rootDir, 'public', 'sw.js'), 'utf8');
  return `// Build Stamp: v${bundle.version}-${bundle.bundleHash}\nconst CACHE_NAME = 'taskflow-v${bundle.version}-${bundle.bundleHash}';\n${swTemplate}`;
}

/**
 * Build a self-contained, single-file offline HTML app with an IndexedDB runtime updater.
 */
function buildOfflineHtml(rootDir = __dirname, defaultHost = '') {
  const bundle = getUpdateBundle(rootDir);
  const iconSvgPath = path.join(rootDir, 'public', 'icons', 'icon.svg');
  const iconSvg = fs.existsSync(iconSvgPath)
    ? fs.readFileSync(iconSvgPath, 'utf8')
    : '';
  const faviconUri = iconSvg
    ? `data:image/svg+xml;base64,${Buffer.from(iconSvg, 'utf8').toString('base64')}`
    : '';

  const embeddedPayload = safeJsonForHtml(bundle);
  const serializedDefaultHost = JSON.stringify(String(defaultHost || '')).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${bundle.name} (Offline App)</title>
  ${faviconUri ? `<link rel="icon" type="image/svg+xml" href="${faviconUri}" />` : ''}
  <style id="app-styles"></style>
</head>
<body>
  <div id="app-root">
    <div style="font-family:system-ui,-apple-system,sans-serif;padding:40px;text-align:center;color:#475569;">
      Loading TaskFlow Daily...
    </div>
  </div>

  <script id="embedded-bundle" type="application/json">${embeddedPayload}</script>
  <script>
    window.__TASKFLOW_DEFAULT_HOST__ = ${serializedDefaultHost};
  </script>
  <script>
    (function () {
      function parseVersion(ver) {
        return String(ver || '0.0.0').replace(/^v/i, '').split('.').map(function (n) {
          return parseInt(n, 10) || 0;
        });
      }

      function compareVersions(a, b) {
        var pa = parseVersion(a);
        var pb = parseVersion(b);
        var len = Math.max(pa.length, pb.length);
        for (var i = 0; i < len; i++) {
          var va = pa[i] || 0;
          var vb = pb[i] || 0;
          if (va > vb) return 1;
          if (va < vb) return -1;
        }
        return 0;
      }

      function isRuntimeNewer(runtime, embedded) {
        if (!runtime || !runtime.html || !runtime.styles || !runtime.dbJs || !runtime.appJs) {
          return false;
        }
        var cmp = compareVersions(runtime.version, embedded.version);
        if (cmp > 0) return true;
        if (cmp < 0) return false;
        var rb = Number(runtime.buildNumber || 0);
        var eb = Number(embedded.buildNumber || 0);
        if (rb > eb) return true;
        if (rb < eb) return false;
        return Boolean(runtime.bundleHash && runtime.bundleHash !== embedded.bundleHash && runtime.appliedAt);
      }

      function readRuntimeBundle(callback) {
        if (!('indexedDB' in window)) {
          try {
            var raw = localStorage.getItem('taskflow_runtime_bundle');
            callback(raw ? JSON.parse(raw) : null);
          } catch (e) {
            callback(null);
          }
          return;
        }

        try {
          var req = indexedDB.open('TaskFlowDB', 1);
          req.onupgradeneeded = function (event) {
            var db = event.target.result;
            if (!db.objectStoreNames.contains('tasks')) {
              var taskStore = db.createObjectStore('tasks', { keyPath: 'id' });
              taskStore.createIndex('date', 'date', { unique: false });
              taskStore.createIndex('status', 'status', { unique: false });
              taskStore.createIndex('date_status', ['date', 'status'], { unique: false });
            }
            if (!db.objectStoreNames.contains('meta')) {
              db.createObjectStore('meta', { keyPath: 'key' });
            }
          };
          req.onsuccess = function (event) {
            var db = event.target.result;
            if (!db.objectStoreNames.contains('meta')) {
              db.close();
              callback(null);
              return;
            }
            var tx = db.transaction('meta', 'readonly');
            var store = tx.objectStore('meta');
            var getReq = store.get('runtime_bundle');
            getReq.onsuccess = function () {
              var val = getReq.result ? getReq.result.value : null;
              db.close();
              callback(val);
            };
            getReq.onerror = function () {
              db.close();
              callback(null);
            };
          };
          req.onerror = function () {
            try {
              var raw = localStorage.getItem('taskflow_runtime_bundle');
              callback(raw ? JSON.parse(raw) : null);
            } catch (e) {
              callback(null);
            }
          };
        } catch (err) {
          callback(null);
        }
      }

      function injectScript(code) {
        var script = document.createElement('script');
        script.textContent = code;
        document.body.appendChild(script);
      }

      function boot(bundle, isUpdatedRuntime) {
        window.__TASKFLOW_OFFLINE_FILE__ = true;
        window.__TASKFLOW_BUNDLE_INFO__ = {
          version: bundle.version,
          buildNumber: bundle.buildNumber,
          bundleHash: bundle.bundleHash,
          releasedAt: bundle.releasedAt,
          changelog: bundle.changelog || [],
          isUpdatedRuntime: Boolean(isUpdatedRuntime)
        };

        document.title = (bundle.name || 'TaskFlow Daily') + ' • v' + bundle.version;
        document.getElementById('app-styles').textContent = bundle.styles;
        document.getElementById('app-root').innerHTML = bundle.html;

        injectScript(bundle.dbJs);
        injectScript(bundle.appJs);
      }

      var embedded = JSON.parse(document.getElementById('embedded-bundle').textContent);
      readRuntimeBundle(function (runtime) {
        if (isRuntimeNewer(runtime, embedded)) {
          boot(runtime, true);
        } else {
          boot(embedded, false);
        }
      });
    })();
  </script>
</body>
</html>
`;
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

/**
 * Build the complete static deployment directory for Vercel (or any static host),
 * including static /api/version.json, /api/update-bundle.json, stamped /sw.js, and TaskFlow-Offline.html.
 */
function buildVercelSite(rootDir = __dirname, outDir = path.join(rootDir, 'dist')) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  copyDirRecursive(path.join(rootDir, 'public'), outDir);

  const bundle = getUpdateBundle(rootDir);
  const versionMeta = {
    name: bundle.name,
    version: bundle.version,
    buildNumber: bundle.buildNumber,
    releasedAt: bundle.releasedAt,
    changelog: bundle.changelog,
    bundleHash: bundle.bundleHash
  };

  fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(versionMeta, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, 'sw.js'), buildStampedServiceWorker(rootDir), 'utf8');
  fs.writeFileSync(path.join(outDir, 'TaskFlow-Offline.html'), buildOfflineHtml(rootDir, ''), 'utf8');

  const apiDir = path.join(outDir, 'api');
  fs.mkdirSync(apiDir, { recursive: true });
  fs.writeFileSync(path.join(apiDir, 'version.json'), JSON.stringify(versionMeta, null, 2), 'utf8');
  fs.writeFileSync(path.join(apiDir, 'update-bundle.json'), JSON.stringify(bundle, null, 2), 'utf8');
  fs.writeFileSync(path.join(apiDir, 'health.json'), JSON.stringify({ ok: true, mode: 'static-host' }, null, 2), 'utf8');

  return { outDir, bundle };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--build')) {
    const { outDir, bundle } = buildVercelSite(__dirname);
    console.log(`Built Vercel static output v${bundle.version} (${bundle.bundleHash}) in:`, outDir);
  } else if (args.includes('--write')) {
    const distDir = path.join(__dirname, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    const outPath = path.join(distDir, 'TaskFlow-Offline.html');
    fs.writeFileSync(outPath, buildOfflineHtml(__dirname, 'http://localhost:4173'), 'utf8');
    console.log('Generated offline package at:', outPath);
  } else {
    const bundle = getUpdateBundle(__dirname);
    console.log(JSON.stringify({ version: bundle.version, buildNumber: bundle.buildNumber, bundleHash: bundle.bundleHash }, null, 2));
  }
}

module.exports = {
  getUpdateBundle,
  buildStampedServiceWorker,
  buildOfflineHtml,
  buildVercelSite,
  extractAppRootHtml
};
