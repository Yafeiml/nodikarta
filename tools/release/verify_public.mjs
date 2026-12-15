// Run against the current public stable release: node tools/release/verify_public.mjs 3.1.0 [sha256:IMAGE_CONFIG_HASH]
// Run local checks before publishing. launcher-clients covers setup --client and --json,
// core-sharing covers similarQuestions, Chinese search and structured MCP errors,
// and core-tool-parity checks server.json and all four hosts' plugin manifests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const version = process.argv[2];
assert.match(version ?? '', /^\d+\.\d+\.\d+$/, 'Supply the published stable version.');
const expectedImage = process.argv[3];
if (expectedImage) assert.match(expectedImage, /^sha256:[a-f0-9]{64}$/);
const repo = 'Yafeiml/nodikarta';
const image = 'yafeiml/nodikarta-core';
const tag = 'v' + version;

async function get(url, headers = {}) {
  const response = await fetch(url, {headers: {'User-Agent': 'Nodicarta-release-verification', ...headers},
    signal: AbortSignal.timeout(180_000)});
  if (!response.ok) throw new Error(`${new URL(url).origin}${new URL(url).pathname}: HTTP ${response.status}`);
  return response;
}

const release = await (await get(`https://api.github.com/repos/${repo}/releases/latest`)).json();
assert.equal(release.tag_name, tag);
assert.equal(release.draft, false);
assert.equal(release.prerelease, false);
const name = `nodikarta-core-${version}-linux-amd64.tar.gz`;
const asset = release.assets.find(item => item.name === name);
assert.ok(asset && asset.size > 0);
const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
assert.equal(asset.browser_download_url, url);
const checksum = (await (await get(url + '.sha256')).text()).trim().split(/\s+/);
assert.equal(checksum[1], name);
assert.equal(asset.digest, 'sha256:' + checksum[0]);
const hash = createHash('sha256');
let bytes = 0;
for await (const chunk of (await get(url)).body) {
  hash.update(chunk);
  bytes += chunk.length;
}
assert.equal(bytes, asset.size);
assert.equal(hash.digest('hex'), checksum[0]);
console.log(`Verified ${name} (${bytes} bytes).`);

if (version !== '2.0.0') {
  const cli = `nodicarta-${version}.tgz`;
  const download = `https://github.com/${repo}/releases/download/${tag}/${cli}`;
  const pack = Buffer.from(await (await get(download)).arrayBuffer());
  const sha = createHash('sha256').update(pack).digest('hex');
  assert.equal((await (await get(download + '.sha256')).text()).trim(),sha+'  '+cli);
  const entry = release.assets.find(a => a.name === cli);
  assert.equal(entry?.size,pack.length);
  assert.equal(entry.digest,'sha256:'+sha);
  console.log(`Verified ${cli} (${pack.length} bytes).`);
}

// Anonymous registry access must work for the image actually documented in this tag.
const guide = await (await get(`https://raw.githubusercontent.com/${repo}/${tag}/deploy/public/init.sh`)).text();
const match = guide.match(/ghcr\.io\/yafeiml\/nodikarta-core:(\d+\.\d+\.\d+)/);
assert.ok(match, 'Deployment defaults must name a published Core version.');
assert.equal(match[1], version);
const token = (await (await get(`https://ghcr.io/token?service=ghcr.io&scope=repository:${image}:pull`)).json()).token;
const manifestHeaders = {Authorization: 'Bearer ' + token, Accept: [
  'application/vnd.oci.image.manifest.v1+json', 'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json', 'application/vnd.docker.distribution.manifest.list.v2+json'
].join(', ')};
const base = `https://ghcr.io/v2/${image}`;
const response = await get(`${base}/manifests/${match[1]}`, manifestHeaders);
const digest = response.headers.get('docker-content-digest');
assert.match(digest ?? '', /^sha256:[a-f0-9]{64}$/);
let manifest = await response.json();
if (manifest.manifests) {
  const target = manifest.manifests.find(item => item.platform.os === 'linux' && item.platform.architecture === 'amd64');
  assert.ok(target, 'Core must include Linux amd64.');
  manifest = await (await get(`${base}/manifests/${target.digest}`, manifestHeaders)).json();
}
if (expectedImage) assert.equal(manifest.config.digest, expectedImage, 'Registry image differs from the tested archive.');
const config = await (await get(`${base}/blobs/${manifest.config.digest}`, {Authorization: 'Bearer ' + token})).json();
assert.equal(config.os, 'linux');
assert.equal(config.architecture, 'amd64');
assert.equal(config.config.Labels['org.opencontainers.image.version'], match[1]);
console.log(`Verified anonymous Linux amd64 manifest: ghcr.io/${image}@${digest}.`);
