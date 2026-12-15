// node tests/core-update-check.cjs path/to/ProjectHub.Core.dll
// Real Core, owner/member sessions and index worker. Both HTTP providers are loopback fixtures.
'use strict';
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const {createServer} = require('node:http');
const {resolve} = require('node:path');
const {setTimeout: sleep} = require('node:timers/promises');
const fixture = require('./core-activity.cjs');
const {remote} = require('./core-connectors.cjs');
const {browser, form, csrf, page} = require('./core-team.cjs');
const {fixtureCaptcha} = require('./login-challenge-fixture.cjs');
const current = require('../launcher/package.json').version;
const repository = 'https://github.com/Yafeiml/nodikarta';
const stable = {tag_name:'v9.9.9', draft:false, prerelease:false, html_url:'https://untrusted.invalid/release'};

async function until(check, label) {
    for (const end = Date.now() + 15000; Date.now() < end; await sleep(100)) {
        if (await check()) return;
    }
    throw Error('Timed out waiting for ' + label);
}

function noUpdate(html) {
    assert.ok(!/release-badge|release-tip|releases\/tag\/|v9\.9\.9/.test(html), 'Unexpected update information');
}

function checkRails(html, version, backoff = false, english = false) {
    const title = (english ? 'New version v' : '新版本 v') + version;
    const rails = html.replace(/&#x([a-f0-9]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
        .split('class="rail-foot"').slice(1);
    assert.equal(rails.length, 2, 'Desktop and mobile footers');
    const tips = new Set();
    for (const rail of rails) {
        const settings = rail.match(/class="rail-settings"[^>]*>\s*(<a\b[\s\S]*?<\/a>)/)?.[1];
        assert.ok(settings?.includes('href="/settings"') && !settings.includes('idx-n'));
        assert.equal(settings.match(/class="seal-dot"/g)?.length ?? 0, backoff ? 1 : 0);
        if (backoff) assert.match(settings, /<span(?=[^>]*class="seal-dot")(?=[^>]*role="img")(?=[^>]*aria-label="[^"]+")(?=[^>]*title="[^"]+")/);
        assert.ok(rail.includes('Core v' + current));
        const github = rail.match(/<a\b[^>]*class="rail-github"[^>]*>[\s\S]*?<\/a>/)?.[0];
        const badge = rail.match(/<a\b[^>]*class="release-badge"[^>]*>\s*new\s*<\/a>/)?.[0];
        assert.ok(github?.includes('href="' + repository + '"') && github.includes('<svg'));
        assert.ok(github.includes('width="16"') && github.includes('height="16"') && github.includes('fill="currentColor"'));
        assert.ok(badge?.includes('href="' + repository + '/releases/tag/v' + version + '"'));
        for (const link of [badge, github]) assert.ok(link.includes('target="_blank"') && link.includes('rel="noopener noreferrer"'));
        const id = badge.match(/aria-describedby="([^"]+)"/)?.[1];
        const tip = rail.match(/<span\b[^>]*class="release-tip"[^>]*>[^<]+<\/span>/)?.[0];
        assert.ok(id && tip?.includes('id="' + id + '"') && tip.includes('role="tooltip"'));
        assert.ok(badge.includes('title="' + title + '"') && tip.includes('>' + title + '</span>'));
        tips.add(id);
    }
    assert.equal(tips.size, 2);
    assert.ok(!html.includes('untrusted.invalid'));
}

async function checkAudience({origin, data, admin}, token, projectId) {
    const person = browser(origin);
    const login = await page(person, '/login');
    noUpdate(login);
    // Once the owner exists, GET /setup redirects. A stale form renders the closed setup page.
    const setup = await form(person, '/setup', csrf(login), {});
    assert.equal(setup.status, 409);
    noUpdate(await setup.text());
    const username = 'Reviewer', password = randomUUID();
    const invite = await form(admin, '/team?handler=Save', token, {username, ['access_' + projectId]:'readOnly'});
    assert.equal(invite.status, 200);
    const code = (await invite.text()).match(/id="invitation-code"[^>]*value="(nci_[A-F0-9]{64})"/)?.[1];
    assert.ok(code);
    const joined = await form(person, '/join', csrf(await page(person, '/join')), {username, code, password, confirmPassword:password});
    assert.equal(joined.status, 302);
    const challengeId = login.match(/name="challengeId" value="([^"]+)"/)[1];
    const captcha = fixtureCaptcha(data('SELECT current_database()'), challengeId, data);
    const signed = await form(person, '/login', csrf(login), {username, password, challengeId, captcha});
    assert.equal(signed.headers.get('location'), '/member');
    const member = await page(person, '/member');
    assert.ok(member.includes('class="app-footer"'));
    noUpdate(member);
    console.log('PASS login, closed setup and authenticated member receive no update details');
}

async function checkBackoff({origin, admin}, token, projectId, endpoint, provider) {
    const issue = await form(admin, '/connectors?handler=Create', token,
        {requestId:randomUUID(), name:'Indexer', projectIds:projectId, accessModes:'readWrite'});
    assert.equal(issue.status, 200);
    const key = (await issue.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
    assert.ok(key);
    const writer = remote(origin, key);
    await writer.tool('submit_knowledge_commit', {requestId:randomUUID(), title:'Reference', body:'Office hours', evidence:'Schedule'});
    const config = {enabled:true, endpoint, model:'catalog', dimensions:3};
    const settings = handler => form(admin, '/settings?handler=' + handler, token, config);
    assert.equal((await settings('Save')).status, 302);
    const search = async () => (await writer.tool('search_project_knowledge', {query:'Reference'})).retrieval;
    await until(async () => (await search()).mode === 'hybrid', 'real vector index');
    checkRails(await page(admin, '/settings'), '9.9.9');
    provider.failing = true;
    for (let i = 0; i < 2; i++) assert.equal((await search()).fallback, 'vector_error');
    assert.equal((await search()).fallback, 'vector_backoff');
    checkRails(await page(admin, '/projects'), '9.9.9', true);
    provider.failing = false;
    const probe = await settings('Test');
    assert.equal(probe.status, 200);
    assert.equal((await probe.json()).ok, true);
    assert.equal((await search()).mode, 'hybrid');
    checkRails(await page(admin, '/projects'), '9.9.9');
    console.log('PASS both settings links show the backoff dot only during a real vector outage');
}

async function main() {
    const calls = [], provider = {failing:false};
    const pending = Promise.withResolvers();
    let reply = {body:stable, wait:pending.promise};
    const server = createServer(async (req, res) => {
        if (req.url === '/embeddings') {
            let body = '';
            for await (const chunk of req) body += chunk;
            if (provider.failing) return res.writeHead(503).end();
            const data = JSON.parse(body).input.map((_, index) => ({index, embedding:[1,0,0]}));
            return res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({data}));
        }
        calls.push({url:req.url, method:req.method, headers:req.headers});
        if (req.url !== '/latest') return res.writeHead(404).end();
        const {status = 200, body, wait} = reply;
        await wait;
        res.writeHead(status, {'Content-Type':'application/json', ...(status === 302 ? {Location:'/redirected'} : {})});
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    process.env.ProjectHub__UpdateCheck__FeedUrl = base + '/latest';
    process.env.ProjectHub__UpdateCheck__IntervalMinutes = '1';
    process.env.ProjectHub__UpdateCheck__Enabled = 'false';
    process.env.ASPNETCORE_WEBROOT = resolve(__dirname, '../src/ProjectHub.Core/wwwroot');
    try {
        await fixture(async context => {
            const {admin, restartBinary, getLog, data, submitForm} = context;
            const home = () => page(admin, '/projects');
            noUpdate(await home());
            assert.equal(calls.length, 0, 'Disabled check contacted the mock');
            const logStart = getLog().length;
            const restart = () => restartBinary(undefined, {ProjectHub__UpdateCheck__Enabled:'true'});
            await restart();
            await until(() => calls.length, 'initial release request');
            noUpdate(await home()); // The feed is still waiting for this very page to finish.
            pending.resolve();
            await until(async () => (await home()).includes('release-badge'), 'stable update');
            checkRails(await home(), '9.9.9');
            assert.equal(calls.length, 1);
            const {headers, method, url} = calls[0];
            assert.equal(method, 'GET');
            assert.equal(url, '/latest');
            assert.equal(headers['user-agent'], 'Nodicarta-Core/' + current);
            assert.equal(headers.accept, 'application/vnd.github+json');
            assert.deepEqual(Object.keys(headers).sort(), ['accept','host','user-agent']);
            console.log('PASS disabled check, nonblocking startup, anonymous feed, fixed GitHub links and distinct tooltips');

            const requestId = randomUUID();
            await submitForm('/projects', {requestId, name:'Catalog'});
            const projectId = data(`SELECT id FROM projects WHERE request_id='${requestId}'`);
            assert.match(projectId, /^[a-f0-9-]{36}$/);
            const token = csrf(await home());
            await checkAudience(context, token, projectId);
            await checkBackoff(context, token, projectId, base + '/embeddings', provider);

            const [major, minor] = current.split('.').map(Number);
            const next = [major, minor + 10, 0].join('.');
            reply = {body:{tag_name:next}};
            await restart();
            await until(async () => (await home()).includes('release-badge'), 'numeric comparison without v prefix');
            const english = await admin('/projects', {headers:{'Accept-Language':'en'}});
            assert.equal(english.status, 200);
            checkRails(await english.text(), next, false, true);
            console.log('PASS numeric version comparison, optional v prefix and English tooltip');

            for (reply of [
                {body:{tag_name:'v' + current}}, {body:{tag_name:'1.99.99'}},
                {body:{...stable, prerelease:true}}, {body:{...stable, draft:true}},
                {body:{tag_name:'v9.9.9-rc.1'}}, {body:{tag_name:'v9.9.9\n'}},
                {body:'{'}, {body:{...stable, note:'x'.repeat(256 * 1024)}},
                {status:201, body:stable}, {status:302, body:stable}, {status:500, body:stable}
            ]) {
                const before = calls.length;
                await restart();
                await until(() => calls.length > before, 'feed request');
                noUpdate(await home());
                assert.equal(calls.length, before + 1);
            }
            const before = calls.length;
            await restartBinary(); // Drain both log streams from the last enabled process.
            noUpdate(await home());
            assert.equal(calls.length, before, 'Disabled check contacted the mock after restart');
            const log = getLog().slice(logStart);
            assert.ok(!/^(fail|crit):|Unhandled exception/im.test(log), 'Core emitted error logs');
            // Razor already logs the Cache-Control override on every form, even with checks disabled.
            for (const [line] of log.matchAll(/^warn:.*$/gim))
                assert.ok(line === 'warn: Microsoft.AspNetCore.Antiforgery.DefaultAntiforgery[8]', 'Unexpected Core warning');
            assert.ok(calls.every(call => call.url === '/latest'), 'Unexpected redirect');
            console.log('PASS equal, older, draft, prerelease, malformed, oversized, redirect and other non-200 responses stay quiet');
        });
    } finally {
        pending.resolve();
        server.close();
        server.closeAllConnections();
    }
}

main().catch(error => {
    console.error('FAIL', error.message, error.stack?.match(/core-update-check\.cjs:\d+/)?.[0]);
    process.exitCode = 1;
});
