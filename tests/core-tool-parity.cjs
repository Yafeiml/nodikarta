// node tests/core-tool-parity.cjs path/to/ProjectHub.Core.dll
// Use the disposable activity fixture. Discovery never queues a model job.
'use strict';
const assert = require('node:assert/strict');
const {randomBytes, randomUUID} = require('node:crypto');
const {readFileSync, readdirSync} = require('node:fs');
const {join} = require('node:path');
const fixture = require('./core-activity.cjs');
const {remote} = require('./core-connectors.cjs');

const file = name => join(__dirname, '..', name);
const read = name => readFileSync(file(name), 'utf8');
const core = name => read('src/ProjectHub.Core/' + name);

function declaredTools() {
    const names = new Set();
    for (const source of ['RemoteMemory.cs', 'WorkspaceTools.cs', 'FeedbackTools.cs', 'ProjectBriefTools.cs']) {
        for (const [,args] of core(source).matchAll(/^\s*\[McpServerTool\s*\(([^)]*)\)/gm)) {
            const name = args.match(/\bName\s*=\s*"([^"]+)"/)?.[1];
            assert.ok(name, 'Missing tool name in ' + source);
            assert.ok(!names.has(name), 'Duplicate tool declaration: ' + name);
            names.add(name);
        }
    }
    return names;
}

function checkActions(names) {
    const filter = core('RemoteMemory.cs').split('filters.AddCallToolFilter(')[1];
    const actions = filter?.match(/activity\.Action\s*=\s*request\.Params\?\.Name\s+switch\s*\{([^{}]+)\}\s*;/)?.[1];
    assert.ok(actions, 'Missing AddCallToolFilter action switch');
    const mapped = new Set();
    // Handle shared arms (list_project_apis or get_api_definition) and named constants.
    const arms = actions.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').split(',').map(s => s.trim()).filter(Boolean);
    assert.match(arms.pop(), /^_\s*=>\s*"connector\.lookup"$/);
    for (const arm of arms) {
        const [pattern, action] = arm.split(/\s*=>\s*/);
        assert.match(action, /^(?:"[\w.]+"|\w+\.\w+)$/, 'Unrecognized action: ' + arm);
        for (const label of pattern.split(/\s+or\s+/)) {
            const name = label.match(/^"([^"]+)"$/)?.[1];
            assert.ok(name && names.has(name), 'Unknown tool in action switch: ' + label);
            assert.ok(!mapped.has(name), 'Duplicate tool action: ' + name);
            if (name !== 'list_projects') assert.notEqual(action, '"connector.lookup"', name);
            mapped.add(name);
        }
    }
    // list_projects has no project scope and can use the connector.lookup default.
    for (const name of names) {
        if (name !== 'list_projects') assert.ok(mapped.has(name), 'Missing action for ' + name);
    }
}

async function discover({admin, submitForm, data, origin, restartBinary}) {
    const requestId = randomUUID();
    await submitForm('/projects', {name:'Tool discovery', requestId});
    const project = data("SELECT id FROM projects WHERE request_id='" + requestId + "'");
    assert.match(project, /^[a-f0-9-]{36}$/);
    await restartBinary(process.argv[2], {
        ProjectHub__MemoryReview__Enabled:'true',
        ProjectHub__MemoryReview__Endpoint:origin + '/v1/chat/completions',
        ProjectHub__MemoryReview__Model:'fixture',
        ProjectHub__MemoryReview__ProjectIds:project
    });
    const html = await (await admin('/connectors')).text();
    const csrf = html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)?.[1];
    assert.ok(csrf, 'Missing connector form token');
    async function list(mode, headers) {
        const body = new URLSearchParams({name:'Parity ' + mode, requestId:randomUUID(),
            projectIds:project, accessModes:mode, __RequestVerificationToken:csrf});
        const response = await admin('/connectors?handler=Create', {method:'POST', body});
        assert.equal(response.status, 200, mode);
        const token = (await response.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
        assert.ok(token, 'Missing connector for ' + mode);
        const client = remote(origin, token, headers);
        const names = new Set();
        let cursor;
        do {
            const page = await client.rpc('tools/list', {cursor});
            for (const {name} of page.tools) {
                assert.ok(!names.has(name), 'Duplicate in ' + mode + ': ' + name);
                names.add(name);
            }
            cursor = page.nextCursor;
        } while (cursor);
        return names;
    }
    const internal = await list('readWrite');
    const support = await list('support', {'X-Nodicarta-Customer':'ncu_' + randomBytes(32).toString('hex').toUpperCase()});
    assert.ok(internal.has('queue_memory_review'), 'Review not enabled for internal writer');
    assert.ok(support.has('list_my_feedback'), 'Customer identity not recognized');
    return new Set([...internal, ...support]);
}

function checkReferences(tools) {
    const dir = 'skills/nodicarta/';
    const refs = readdirSync(file(dir + 'references')).filter(name => name.endsWith('.md'));
    const toolRef = /`((?:list|get|search|verify|submit|propose|check|publish|download|claim|confirm|queue|nodicarta)_\w+)(?:\([^`\r\n]*\))?`/g;
    const referenced = new Set();
    for (const path of ['SKILL.md', ...refs.map(name => 'references/' + name)]) {
        for (const [,name] of read(dir + path).matchAll(toolRef)) {
            if (name === 'nodicarta_status') continue;
            assert.ok(tools.has(name), path + ' references unknown tool ' + name);
            referenced.add(name);
        }
    }
    assert.ok(referenced.has('list_projects'), 'Skill tool references missing');
    for (const path of ['CORE_REMOTE_MCP.md', 'CORE_REMOTE_MCP.zh-CN.md']) {
        // Count the inventory table itself, not an incidental mention elsewhere in the guide.
        const tables = read('docs/operations/' + path).match(/(?:^\|.*\r?\n?)+/gm);
        const inventory = tables?.at(-1);
        assert.ok(inventory, 'No tool inventory in ' + path);
        for (const name of tools) assert.ok(inventory.includes('`' + name + '`'), path + ' missing ' + name);
        for (const [,name] of inventory.matchAll(toolRef)) assert.ok(tools.has(name), path + ' unknown tool ' + name);
    }
    console.log('PASS ' + referenced.size + ' Skill references and both MCP tool inventories');
}

function checkManifests() {
    const version = core('ProjectHub.Core.csproj').match(/<Version>([^<]+)<\/Version>/)?.[1];
    assert.ok(version, 'Missing Core version');
    function checkVersions(value, path) {
        if (!value || typeof value !== 'object') return;
        for (const [key, child] of Object.entries(value)) {
            if (key === 'version') assert.equal(child, version, path + '.version');
            else checkVersions(child, path + '.' + key);
        }
    }
    for (const path of ['server.json', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json',
        '.cursor-plugin/plugin.json', '.cursor-plugin/marketplace.json', '.antigravity-plugin/plugin.json', 'gemini-extension.json']) {
        const text = read(path);
        assert.doesNotMatch(text, /^\uFEFF|\r/, path);
        const manifest = JSON.parse(text);
        const marketplace = path.endsWith('/marketplace.json');
        if (!marketplace) assert.equal(manifest.version, version, path);
        if (marketplace || path === 'server.json') {
            const entries = marketplace ? manifest.plugins : manifest.packages;
            assert.ok(Array.isArray(entries) && entries.length, 'Missing entries in ' + path);
            for (const entry of entries) assert.equal(entry.version, version, path);
        }
        checkVersions(manifest, path);
    }
    console.log('PASS Registry and host manifests match Core ' + version);
}

async function main() {
    const names = declaredTools();
    checkActions(names);
    const tools = await fixture(discover);
    assert.deepEqual([...tools].sort(), [...names].sort(), 'tools/list differs from McpServerTool declarations');
    console.log('PASS ' + tools.size + ' MCP declarations, tools/list and audit actions');
    checkReferences(tools);
    checkManifests();
}

main().catch(error => { console.error(error); process.exitCode = 1; });
