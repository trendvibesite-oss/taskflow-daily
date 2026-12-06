const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { createServer } = require('../scripts/local-host');
const { getUpdateBundle, buildOfflineHtml, buildVercelSite, extractAppRootHtml } = require('../build-offline');

const ROOT_DIR = path.resolve(__dirname, '..');

function httpRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET', headers: options.headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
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

async function runTests() {
  console.log('1. Testing extractAppRootHtml and getUpdateBundle...');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const extracted = extractAppRootHtml(indexHtml);
  assert(extracted.includes('Create Task'), 'Extracted HTML should contain Create Task tab');
  assert(extracted.includes('Under Process'), 'Extracted HTML should contain Under Process tab');
  assert(extracted.includes('Finish'), 'Extracted HTML should contain Finish tab');

  const bundle = getUpdateBundle(ROOT_DIR);
  assert.strictEqual(bundle.version, '1.0.0');
  assert.ok(bundle.bundleHash && bundle.bundleHash.length === 12, 'Bundle hash should be 12 hex chars');
  assert.ok(bundle.styles.includes('.app-shell'), 'Bundle CSS should be included');
  assert.ok(bundle.dbJs.includes('TaskFlowDB'), 'Bundle db.js should be included');
  assert.ok(bundle.appJs.includes('initApp'), 'Bundle app.js should be included');

  console.log('2. Testing standalone TaskFlow-Offline.html generation...');
  const offlineHtml = buildOfflineHtml(ROOT_DIR);
  assert.ok(offlineHtml.startsWith('<!DOCTYPE html>'), 'Offline HTML should start with doctype');
  assert.ok(offlineHtml.includes('<script id="embedded-bundle" type="application/json">'), 'Should embed JSON bundle');
  assert.ok(offlineHtml.includes('readRuntimeBundle'), 'Should include runtime IndexedDB updater bootstrapper');
  // Verify </script> was safely escaped inside embedded bundle JSON
  const jsonStart = offlineHtml.indexOf('<script id="embedded-bundle" type="application/json">') + '<script id="embedded-bundle" type="application/json">'.length;
  const jsonEnd = offlineHtml.indexOf('</script>', jsonStart);
  const parsedEmbedded = JSON.parse(offlineHtml.slice(jsonStart, jsonEnd));
  assert.strictEqual(parsedEmbedded.version, '1.0.0');
  assert.strictEqual(parsedEmbedded.bundleHash, bundle.bundleHash);

  console.log('3. Testing live host server endpoints, CORS, backup, and update detection...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-test-'));
  try {
    copyDirRecursive(path.join(ROOT_DIR, 'public'), path.join(tmpRoot, 'public'));
    fs.copyFileSync(path.join(ROOT_DIR, 'version.json'), path.join(tmpRoot, 'version.json'));

    const server = createServer(tmpRoot);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const health = await httpRequest(`${baseUrl}/api/health`);
      assert.strictEqual(health.status, 200);
      assert.strictEqual(JSON.parse(health.body).ok, true);

      // Verify CORS & Private Network Access headers
      const preflight = await httpRequest(`${baseUrl}/api/version`, { method: 'OPTIONS' });
      assert.strictEqual(preflight.status, 204);
      assert.strictEqual(preflight.headers['access-control-allow-origin'], '*');
      assert.strictEqual(preflight.headers['access-control-allow-private-network'], 'true');

      // Check initial version & stamped Service Worker
      const ver1 = JSON.parse((await httpRequest(`${baseUrl}/api/version`)).body);
      assert.strictEqual(ver1.version, '1.0.0');
      const sw1 = await httpRequest(`${baseUrl}/sw.js`);
      assert.strictEqual(sw1.status, 200);
      assert.ok(sw1.body.includes(`taskflow-v1.0.0-${ver1.bundleHash}`));

      // Check downloadable offline HTML endpoint
      const dlRes = await httpRequest(`${baseUrl}/api/download-offline`);
      assert.strictEqual(dlRes.status, 200);
      assert.ok(dlRes.headers['content-disposition'].includes('TaskFlow-Offline-v1.0.0.html'));
      assert.ok(dlRes.body.includes('TaskFlow Daily'));

      // Check static manifest & PNG icons
      const manifestRes = await httpRequest(`${baseUrl}/manifest.webmanifest`);
      assert.strictEqual(manifestRes.status, 200);
      const manifest = JSON.parse(manifestRes.body);
      assert.strictEqual(manifest.display, 'standalone');
      const iconRes = await httpRequest(`${baseUrl}/icons/icon-192.png`);
      assert.strictEqual(iconRes.status, 200);
      assert.strictEqual(iconRes.headers['content-type'], 'image/png');

      // Check host backup POST and GET
      const sampleTasks = [
        { id: 't1', date: '2026-12-06', title: 'Daily standup', status: 'created', priority: 'medium' },
        { id: 't2', date: '2026-12-05', title: 'Code review', status: 'finished', priority: 'high' }
      ];
      const postBackup = await httpRequest(`${baseUrl}/api/backup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tasks: sampleTasks })
      });
      assert.strictEqual(postBackup.status, 200);
      assert.strictEqual(JSON.parse(postBackup.body).taskCount, 2);

      const getBackup = JSON.parse((await httpRequest(`${baseUrl}/api/backup`)).body);
      assert.strictEqual(getBackup.tasks.length, 2);
      assert.strictEqual(getBackup.tasks[0].date, '2026-12-06');

      // Simulate shipping a feature update (bump version.json to 1.1.0 in tmpRoot)
      const nextVer = {
        name: 'TaskFlow Daily',
        version: '1.1.0',
        buildNumber: 2,
        releasedAt: '2026-12-07',
        changelog: ['Added new test feature in v1.1.0']
      };
      fs.writeFileSync(path.join(tmpRoot, 'version.json'), JSON.stringify(nextVer, null, 2));

      const ver2 = JSON.parse((await httpRequest(`${baseUrl}/api/version`)).body);
      assert.strictEqual(ver2.version, '1.1.0');
      assert.strictEqual(ver2.buildNumber, 2);
      assert.notStrictEqual(ver2.bundleHash, ver1.bundleHash);

      const updateBundle = JSON.parse((await httpRequest(`${baseUrl}/api/update-bundle`)).body);
      assert.strictEqual(updateBundle.version, '1.1.0');
      assert.deepStrictEqual(updateBundle.changelog, ['Added new test feature in v1.1.0']);

      const sw2 = await httpRequest(`${baseUrl}/sw.js`);
      assert.ok(sw2.body.includes(`taskflow-v1.1.0-${ver2.bundleHash}`), 'SW cache tag must update automatically');

      // Path traversal guard
      const traversalRes = await httpRequest(`${baseUrl}/../package.json`);
      assert.strictEqual(traversalRes.status, 404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    console.log('4. Testing Vercel static build output...');
    assert.ok(!fs.existsSync(path.join(ROOT_DIR, 'server.js')), 'Root server.js must not exist (triggers Vercel Node entrypoint auto-detection)');
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
    assert.strictEqual(vercelConfig.framework, null);
    assert.strictEqual(vercelConfig.outputDirectory, 'dist');
    const vercelOut = path.join(tmpRoot, 'dist');
    const built = buildVercelSite(tmpRoot, vercelOut);
    assert.strictEqual(built.bundle.version, '1.1.0');
    assert.ok(fs.existsSync(path.join(vercelOut, 'index.html')), 'dist/index.html must exist');
    assert.ok(fs.existsSync(path.join(vercelOut, 'TaskFlow-Offline.html')), 'dist/TaskFlow-Offline.html must exist');
    assert.ok(fs.existsSync(path.join(vercelOut, 'api', 'version.json')), 'dist/api/version.json must exist');
    assert.ok(fs.existsSync(path.join(vercelOut, 'api', 'update-bundle.json')), 'dist/api/update-bundle.json must exist');
    assert.ok(fs.existsSync(path.join(vercelOut, 'icons', 'icon-192.png')), 'dist/icons/icon-192.png must exist');
    const builtSw = fs.readFileSync(path.join(vercelOut, 'sw.js'), 'utf8');
    assert.ok(builtSw.includes(`taskflow-v1.1.0-${built.bundle.bundleHash}`), 'Built sw.js must contain cache stamp');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log('All automated server & bundler tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
