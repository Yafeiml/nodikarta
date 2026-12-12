// node tests/core-upgrade-210.cjs <published Core 2.0.0 DLL> <candidate Core 2.1.1 DLL>
// Both services run in sequence on the fixture's loopback port and disposable database.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {basename, resolve} = require('node:path');
const runFixture = require('./core-activity.cjs');
const {remote} = require('./core-connectors.cjs');

function verifyBuild(file, version) {
    assert.equal(basename(file), 'ProjectHub.Core.dll');
    const deps = JSON.parse(readFileSync(file.replace(/\.dll$/, '.deps.json'), 'utf8'));
    assert.ok(deps.libraries['ProjectHub.Core/' + version], 'Expected Core ' + version);
}

async function main() {
    assert.equal(process.argv.length, 4, 'Supply the 2.0.0 and 2.1.1 DLLs in that order.');
    // core-activity reserves the optional second argument for the older schema-10 migration.
    const candidate = resolve(process.argv.pop());
    verifyBuild(process.argv[2], '2.0.0');
    verifyBuild(candidate, '2.1.1');
    await runFixture(async ({origin, admin, submitForm, data, restartBinary}) => {
        assert.equal(data('SELECT max(version) FROM schema_version'), '12');
        const projectRequest = randomUUID();
        await submitForm('/projects', {name:'Catalog', requestId:projectRequest});
        const projectId = data(`SELECT id FROM projects WHERE request_id='${projectRequest}'`);
        assert.match(projectId, /^[a-f0-9-]{36}$/);
        const csrf = (await (await admin('/connectors')).text())
            .match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
        const post = (handler, fields) => admin('/connectors?handler=' + handler, {
            method:'POST', body:new URLSearchParams({...fields, __RequestVerificationToken:csrf})
        });
        async function issue(name, accessMode) {
            const requestId = randomUUID();
            const result = await post('Create', {projectId, name, accessMode, requestId});
            assert.equal(result.status, 200);
            const token = (await result.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
            assert.ok(token, 'Expected a one-time credential from the older release.');
            const id = data(`SELECT id FROM connectors WHERE request_id='${requestId}'`);
            assert.match(id, /^[a-f0-9-]{36}$/);
            return {id, ...remote(origin, token)};
        }
        const writer = await issue('Editor', 'readWrite');
        const reader = await issue('Reader', 'readOnly');
        const revoked = await issue('Retired', 'readWrite');
        assert.equal((await post('Revoke', {connectorId:revoked.id})).status, 302);
        assert.equal((await revoked.request('tools/list', {})).status, 401);

        const proof = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M2 3"/></svg>');
        const asset = await writer.tool('publish_asset', {requestId:randomUUID(), name:'Sample', purpose:'Print test',
            fileName:'proof.svg', contentBase64:proof.toString('base64')});
        const pinned = {assetId:asset.assetId, version:asset.version};
        const first = await writer.tool('submit_knowledge_commit', {
            requestId:randomUUID(), title:'Print proof', body:'Use blue', evidence:'Proof A'
        });
        const change = {itemId:first.itemId, baseVersion:first.version, requestId:randomUUID(),
            title:'Print proof', body:'Use green', evidence:'Proof B',
            assetRefs:[{role:'evidence', ...pinned, locator:'Print test'}],
            handoff:{state:'open', nextStep:'Schedule printing'}};
        const saved = await writer.tool('submit_knowledge_commit', change);
        assert.equal(saved.version, 2);
        const history = () => reader.tool('get_knowledge_history', {itemId:first.itemId});
        const before = await history();
        assert.deepEqual(before.items.map(item => item.commitId), [saved.commitId, first.commitId]);
        assert.equal(before.items[0].connectorId, writer.id);
        assert.equal(before.items[0].assetRefs[0].assetId, asset.assetId);
        const receipt = () => writer.tool('get_memory_receipt', {requestId:change.requestId});
        assert.deepEqual(await receipt(), saved);
        const ledger = () => data(`SELECT count(*) FROM audit_log WHERE connector_id='${writer.id}'
            AND request_id='${change.requestId}' AND action='knowledge.commit' AND result='success'`);
        assert.equal(ledger(), '1');
        console.log('PASS Core 2.0.0 setup, grants, revocation, two revisions, original and receipt');

        await restartBinary(candidate);
        const details = '/connectors?projectId=' + projectId + '&connectorId=' + writer.id + '&receiptId=' + change.requestId;
        const page = await admin(details);
        assert.equal(page.status, 200, 'Admin session must survive the upgrade');
        const html = await page.text();
        const selected = html.split('id="selected-receipt"')[1]?.split('</section>')[0] || '';
        assert.ok(selected.includes(change.requestId) && selected.includes('data-outcome="saved"'));
        const checkGuidance = (pageHtml, connector, writable) => {
            assert.ok(!/ncm_[A-F0-9]{64}/.test(pageHtml), 'An old credential must never be redisplayed');
            const rules = pageHtml.match(/id="connector-guidance"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? '';
            assert.ok(rules.includes('nodicarta_' + connector.id.slice(0, 8)) && rules.includes('get_project_snapshot'));
            assert.equal(rules.includes('submit_knowledge_commit'), writable);
        };
        checkGuidance(html, writer, true);
        const readPage = await admin('/connectors?projectId=' + projectId + '&connectorId=' + reader.id);
        assert.equal(readPage.status, 200);
        checkGuidance(await readPage.text(), reader, false);
        assert.equal((await admin(details.replace(writer.id, reader.id))).status, 404);
        assert.equal((await revoked.request('tools/list', {})).status, 401);
        assert.deepEqual((await reader.tool('list_projects', {})).items.map(p => [p.projectId, p.accessMode]),
            [[projectId, 'readOnly']]);
        await reader.tool('submit_knowledge_commit', change, /forbidden/);
        // The new current-revision flag is computed on read. Every original field must survive.
        assert.deepEqual(await history(), {...before, items:before.items.map((item, i) => ({
            ...item, isCurrent:i === 0
        }))});
        const bytes = await reader.tool('download_asset', pinned);
        assert.deepEqual(Buffer.from(bytes.contentBase64, 'base64'), proof);
        assert.deepEqual(await receipt(), saved);
        assert.deepEqual(await writer.tool('submit_knowledge_commit', change), saved);
        assert.equal(ledger(), '1');
        console.log('PASS Core 2.1.1 reuses sign-in, scoped guidance, old grants, revoked access, history, original, receipt and audit');
    });
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
