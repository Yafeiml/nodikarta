// node tests/core-settings-embeddings.cjs path/to/ProjectHub.Core.dll
// Use the real owner/member login, MCP clients and index worker on a disposable Core.
'use strict';
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const {createServer} = require('node:http');
const {setTimeout: sleep} = require('node:timers/promises');
const fixture = require('./core-activity.cjs');
const {remote} = require('./core-connectors.cjs');
const {browser, form, csrf, page} = require('./core-team.cjs');
const {fixtureCaptcha} = require('./login-challenge-fixture.cjs');

const settings = '/settings';
const testRoute = settings + '?handler=Test';
const query = '降价了吗';
const search = (client, text = query) => client.tool('search_project_knowledge', {query:text});

async function checkAccess({origin, data}, post, projectId, fields) {
    const person = browser(origin);
    async function denied(path) {
        const token = csrf(await page(person, path));
        for (const response of [await person(settings), await form(person, testRoute, token, fields)]) {
            if (response.status === 302) assert.equal(new URL(response.headers.get('location'), origin).pathname, '/login');
            else assert.ok([401,403].includes(response.status), 'Owner authentication required');
        }
    }
    await denied('/login');
    const username = 'Editor', password = randomUUID();
    const invite = await post('/team?handler=Save', {username, ['access_' + projectId]:'readWrite'});
    assert.equal(invite.status, 200);
    const code = (await invite.text()).match(/id="invitation-code"[^>]*value="(nci_[A-F0-9]{64})"/)?.[1];
    assert.ok(code);
    const joined = await form(person, '/join', csrf(await page(person, '/join')),
        {username, code, password, confirmPassword:password});
    assert.equal(joined.status, 302);
    const login = await page(person, '/login');
    const challengeId = login.match(/name="challengeId" value="([^"]+)"/)[1];
    const captcha = fixtureCaptcha(data('SELECT current_database()'), challengeId, data);
    const signed = await form(person, '/login', csrf(login), {username, password, challengeId, captcha});
    assert.equal(signed.headers.get('location'), '/member');
    await denied('/member');
}

async function run(context) {
    const {origin, admin, data, submitForm, restartBinary} = context;
    assert.equal(data('SELECT max(version) FROM schema_version'), '21');
    assert.equal(data('SELECT enabled FROM embedding_settings'), 'f');
    const initial = await page(admin, settings);
    assert.match(initial, /href="\/settings"/);
    assert.match(initial, /id="embedding-enabled"/);
    assert.match(initial, /role="switch"/);
    let token = csrf(initial);
    const post = (path, fields) => form(admin, path, token, fields);
    const save = fields => post(settings + '?handler=Save', fields);
    async function issue(projectId, mode) {
        const reply = await post('/connectors?handler=Create',
            {name:mode, requestId:randomUUID(), projectIds:projectId, accessModes:mode});
        assert.equal(reply.status, 200);
        const key = (await reply.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/i)?.[1];
        assert.ok(key);
        return remote(origin, key);
    }
    async function project(name, title) {
        const requestId = randomUUID();
        await submitForm('/projects', {name, requestId});
        const id = data(`SELECT id FROM projects WHERE request_id='${requestId}'`);
        assert.match(id, /^[a-f0-9-]{36}$/);
        const writer = await issue(id, 'readWrite');
        const published = await issue(id, 'published');
        const source = {title:'Internal ' + name, body:'Cost sheet ' + name, evidence:'Private proof ' + name};
        const commit = await writer.tool('submit_knowledge_commit', {...source, requestId:randomUUID()});
        const article = {title, body:'本周起执行新标准。', similarQuestions:['优惠活动' + name]};
        const draft = await writer.tool('propose_publication', {...article, requestId:randomUUID(), commitId:commit.commitId});
        assert.equal((await post('/publications?handler=Review', {projectId:id, id:draft.id, decision:'publish'})).status, 302);
        return {id, writer, published, source, commit, article, draft};
    }
    const a = await project('West', '价格下调通知'), b = await project('North', '北区促销');
    const support = await issue(a.id, 'support');
    // A lexical title hit outranks the body hit until the latter also wins the vector search.
    const keyword = '本周起';
    const sibling = await a.writer.tool('propose_publication', {requestId:randomUUID(), commitId:a.commit.commitId,
        title:keyword, body:'门店营业时间有所调整。'});
    assert.equal((await post('/publications?handler=Review', {projectId:a.id, id:sibling.id, decision:'publish'})).status, 302);
    assert.deepEqual((await search(support, keyword)).items.map(row=>row.title), [keyword, a.article.title]);
    // Model a pre-existing live row whose text would now be rejected at submission time.
    data(`INSERT INTO publication_drafts (id, project_id, item_id, source_version, title, body, similar_questions, author_id, request_id, state, published_at)
          SELECT gen_random_uuid(),project_id,item_id,source_version,'Legacy entry','Old hours',ARRAY['token: fixture-only'],author_id,gen_random_uuid(),'live',now()
          FROM publication_drafts WHERE id='${a.draft.id}'`);
    await a.writer.tool('submit_knowledge_commit',
        {requestId:randomUUID(), title:'Sensitive', body:'token: fixture-only', evidence:'Private proof'});
    await a.writer.tool('propose_publication',
        {requestId:randomUUID(), commitId:a.commit.commitId, title:'Pending draft', body:'Unapproved answer'});
    for (const client of [a.writer, a.published, support, b.published])
        assert.deepEqual((await search(client)).items, [], 'The question must have no lexical matches');

    const calls = [];
    let unavailable = false;
    let holdFailure;
    const node = createServer(async (request, response) => {
        let body = '';
        request.setEncoding('utf8');
        for await (const chunk of request) body += chunk;
        const {input, model} = JSON.parse(body);
        calls.push({path:request.url, authorization:request.headers.authorization, input, model});
        if (request.url === '/redirect') return response.writeHead(307, {Location:'/unexpected'}).end();
        if (unavailable) {
            if (holdFailure) await holdFailure();
            return response.writeHead(503).end();
        }
        const rows = input.map((text, index) => ({index, embedding:
            text === query || text === keyword || text.includes('Cost sheet') || text.includes('优惠活动') ? [4,0,0] : [0,2,0]}));
        response.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({data:rows.reverse()}));
    });
    node.listen(0, '127.0.0.1');
    await once(node, 'listening');
    const base = 'http://127.0.0.1:' + node.address().port;
    const apiKey = randomUUID();
    const config = {enabled:true, endpoint:base + '/v1/embeddings', model:'catalog', dimensions:3, minSimilarity:0.6};
    async function probe(fields, ok = true) {
        const response = await post(testRoute, {...config, ...fields});
        assert.equal(response.status, ok ? 200 : 400);
        const body = await response.text();
        assert.ok(!body.includes(apiKey), 'Probe exposed the key');
        const result = JSON.parse(body);
        assert.equal(result.ok, ok);
        if (ok) {
            assert.equal(result.dimensions, 3);
            assert.ok(Number.isInteger(result.latencyMs) && result.latencyMs >= 0);
        } else assert.ok(result.error?.trim());
    }
    async function waitForIndex(previous = '') {
        const end = Date.now() + 25000;
        while (Date.now() < end) {
            const key = data(`SELECT index_key FROM knowledge_embeddings WHERE index_key<>'${previous}'
                GROUP BY index_key HAVING count(DISTINCT project_id) FILTER (WHERE embedding IS NOT NULL)=2
                    AND count(*) FILTER (WHERE embedding IS NULL)=1
                INTERSECT SELECT index_key FROM publication_embeddings
                GROUP BY index_key HAVING count(DISTINCT project_id) FILTER (WHERE embedding IS NOT NULL)=2
                    AND count(embedding)=3 AND count(*) FILTER (WHERE embedding IS NULL)=1`);
            if (key) {
                assert.match(key, /^[A-Fa-f0-9]{64}$/);
                return key;
            }
            await sleep(350);
        }
        throw Error('Timed out waiting for both projects and both index tables');
    }
    async function checkRecall({writer, published, article, commit, id, draft, source}, client = published) {
        const internal = await search(writer);
        assert.equal(internal.retrieval.mode, 'hybrid');
        assert.deepEqual(internal.items.map(row => [row.commitId,row.matchSource]), [[commit.commitId,'vector']]);
        const result = await search(client);
        assert.deepEqual(Object.keys(result).sort(), ['audience','items']);
        assert.deepEqual(result.items.map(row => row.title), [article.title]);
        const [row] = result.items;
        assert.deepEqual(Object.keys(row).sort(), ['body','publishedAt','title']);
        assert.equal(row.body, article.body);
        assert.ok(Number.isFinite(Date.parse(row.publishedAt)));
        for (const hidden of [id,draft.id,commit.itemId,commit.commitId,...Object.values(source),...article.similarQuestions])
            assert.ok(!JSON.stringify(result).includes(hidden), 'Public projection leaked private data');
    }
    async function checkBackoff() {
        const backoff = 400;
        // Both indexes are complete. Only this disposable child uses the shorter cooldown.
        await restartBinary(undefined, {ProjectHub__Embeddings__BackoffMs:String(backoff)});
        token = csrf(await page(admin, settings));
        await checkRecall(a);
        await checkRecall(b);
        await probe({});
        async function checkWarning(expected) {
            const html = (await page(admin, settings)).replace(/&#x([a-f0-9]+);/gi,
                (_, code) => String.fromCodePoint(parseInt(code, 16)));
            const badge = '<span class="status bad">节点异常 · 冷却退避中，查询已回退词法</span>';
            assert.equal(html.includes(badge), expected, 'Unexpected backoff warning state');
            if (expected) assert.ok(html.match(/<div class="embedding-coverage">([\s\S]*?)<\/div>/)?.[1].includes(badge));
        }
        async function trip() {
            unavailable = true;
            const before = calls.length;
            for (let i = 1; i <= 2; i++) {
                const result = await search(a.writer, a.source.title);
                assert.equal(result.retrieval.fallback, 'vector_error');
                assert.equal(result.items[0].commitId, a.commit.commitId);
                assert.equal(calls.length, before + i);
            }
        }
        async function checkBypass() {
            const before = calls.length;
            const start = performance.now();
            const [internal, other, published, customer] = await Promise.all([
                search(a.writer, a.source.title), search(b.writer, b.source.title),
                search(a.published, keyword), search(support, keyword)
            ]);
            assert.ok(performance.now() - start < backoff, 'Keyword searches waited on the provider');
            assert.equal(calls.length, before, 'A blocked search reached the provider');
            for (const [result, project] of [[internal, a], [other, b]]) {
                assert.equal(result.retrieval.mode, 'lexical');
                assert.equal(result.retrieval.fallback, 'vector_backoff');
                assert.equal(result.items[0].commitId, project.commit.commitId);
            }
            for (const result of [published, customer]) {
                assert.deepEqual(Object.keys(result).sort(), ['audience','items']);
                assert.deepEqual(result.items.map(row => row.title), [keyword, a.article.title]);
            }
        }

        await checkWarning(false);
        await trip();
        await Promise.all([checkWarning(true), checkBypass()]);
        await sleep(backoff + 50);

        // Keep the half-open probe in flight until the other clients have already received their results.
        const entered = Promise.withResolvers(), release = Promise.withResolvers();
        holdFailure = () => { entered.resolve(true); return release.promise; };
        const before = calls.length;
        const pending = search(a.writer);
        try {
            assert.equal(await Promise.race([entered.promise, pending.then(() => false)]), true, 'Missing half-open probe');
            await Promise.all([checkWarning(false), checkBypass()]);
            assert.equal(calls.length, before + 1);
        } finally {
            holdFailure = undefined;
            release.resolve();
        }
        const started = performance.now();
        assert.equal((await pending).retrieval.fallback, 'vector_error');
        unavailable = false;
        await probe({model:'different'});
        await sleep(backoff + 50);
        // A failed probe doubles the cooldown. A successful test of a different model cannot reset it.
        await Promise.all([checkWarning(true), checkBypass()]);
        await probe({endpoint:base + '/v1/./embeddings'});
        await checkRecall(a);
        assert.ok(performance.now() - started < backoff * 2, 'Recovery waited for the doubled cooldown');
        await checkWarning(false);

        await trip();
        await checkWarning(true);
        unavailable = false;
        await sleep(backoff + 50);
        await checkRecall(a);
        await checkWarning(false);
        await restartBinary();
        token = csrf(await page(admin, settings));
        console.log('PASS 503 circuit breaker, lexical bypass, single half-open probe, doubled delay and manual/automatic recovery');
    }
    try {
        await checkAccess(context, post, a.id, config);
        assert.equal((await form(admin, testRoute, '', config)).status, 400);
        for (const endpoint of ['http://example.org', 'http://169.254.169.254/latest', 'http://0.0.0.0/',
            'https://[fe80::1]/', 'https://[::]/', 'https://224.0.0.1/', 'https://[::ffff:169.254.169.254]/',
            base + '/?query', base + '/#fragment', base.replace('127', 'user@127')]) {
            const response = await save({...config, endpoint, apiKey});
            assert.equal(response.status, 400, endpoint);
            assert.ok(!(await response.text()).includes(apiKey), 'Validation echoed the key');
        }
        assert.equal(calls.length, 0);
        await probe({endpoint:base + '/redirect'}, false);
        assert.deepEqual(calls.map(call => call.path), ['/redirect']);
        await probe({dimensions:4}, false);
        await probe({apiKey, dimensions:''});
        assert.equal(calls.at(-1).input.length, 1);
        assert.ok(calls.at(-1).authorization === 'Bearer ' + apiKey);
        assert.equal(data('SELECT enabled,protected_api_key IS NULL FROM embedding_settings'), 'f|t');
        console.log('PASS owner-only settings, antiforgery, unsafe endpoints, redirects and non-persistent probe');

        assert.equal((await save({...config, apiKey})).status, 302);
        const encrypted = data('SELECT protected_api_key FROM embedding_settings');
        assert.ok(encrypted && !encrypted.includes(apiKey));
        assert.equal(data("SELECT count(*) FROM audit_log WHERE action='settings.embeddings'"), '1');
        const first = await waitForIndex();
        assert.ok(calls.some(call => call.input.some(text => text.includes(a.article.similarQuestions[0]))));
        assert.ok(calls.every(call => call.input.every(text => !/Private proof|fixture-only|Pending draft|Unapproved answer/.test(text))));
        const html = await page(admin, settings);
        assert.ok(!html.includes(apiKey) && !html.includes(encrypted) && html.includes(apiKey.slice(-4)));
        assert.match(html, /2\/3/);
        assert.match(html, /3\/4/);
        const notes = async () => (await page(admin, '/projects/' + b.id + '?tab=knowledge'))
            .match(/<aside class="marginalia"[^>]*>([\s\S]*?)<\/aside>/)[1];
        assert.match(await notes(), /href="\/settings"/);
        await probe({});
        assert.ok(calls.at(-1).authorization === 'Bearer ' + apiKey);
        for (const fields of [{clearApiKey:true}, {endpoint:base + '/v1/Embeddings'}, {endpoint:base + '/other'}]) {
            await probe(fields);
            assert.equal(calls.at(-1).authorization, undefined, 'Do not reuse the old key');
        }
        await checkRecall(a);
        await checkRecall(a, support);
        await checkRecall(b);
        assert.deepEqual((await search(support, keyword)).items.map(row=>row.title), [a.article.title, keyword]);
        assert.deepEqual((await support.tool('get_project_snapshot', {task:query})).items.map(row=>row.title),
            [a.article.title, 'Legacy entry', keyword]);
        unavailable = true;
        assert.deepEqual((await search(support)).items, []);
        assert.deepEqual((await search(support, keyword)).items.map(row=>row.title), [keyword, a.article.title]);
        assert.equal((await search(support, a.article.title)).items[0].title, a.article.title);
        unavailable = false;
        await probe({}); // The sensitive-query assertion must run with the circuit closed.
        const before = calls.length;
        await search(support, 'token: confidential');
        assert.equal(calls.length, before, 'Sensitive search was sent to the provider');
        console.log('PASS hot enable, encrypted storage, key destination checks, global indexing, public/support RRF and snapshot order');

        const revision = () => data('SELECT index_revision FROM embedding_settings');
        const oldRevision = revision();
        assert.equal((await post(settings + '?handler=Rebuild', {})).status, 302);
        assert.notEqual(revision(), oldRevision);
        const rebuilt = await waitForIndex(first);
        for (const marker of [a.source.body,b.source.body,a.article.title,b.article.title])
            assert.ok(calls.slice(before).some(call => call.input.some(text => text.includes(marker))), 'Missing rebuild: ' + marker);
        await checkRecall(a);
        await checkBackoff();
        await a.writer.tool('submit_knowledge_commit', {...a.source, requestId:randomUUID(), body:'Revised terms',
            itemId:a.commit.itemId, baseVersion:a.commit.version});
        assert.equal(data(`SELECT count(*) FROM publication_embeddings WHERE publication_id='${a.draft.id}'
            AND index_key='${rebuilt}' AND embedding IS NOT NULL`), '1');
        for (const client of [a.published, support]) {
            assert.deepEqual((await search(client)).items, []);
            assert.deepEqual((await client.tool('get_project_snapshot', {task:query})).items, []);
        }
        await restartBinary();
        token = csrf(await page(admin, settings));
        await checkRecall(b);
        assert.ok(calls.at(-1).authorization === 'Bearer ' + apiKey);
        assert.equal((await save({enabled:false})).status, 302);
        const stopped = calls.length;
        assert.equal((await search(b.writer)).retrieval.mode, 'lexical');
        assert.deepEqual((await search(b.published)).items, []);
        assert.equal((await search(b.published, b.article.title)).items[0].title, b.article.title);
        assert.ok(calls.slice(stopped).every(call => !call.input.includes(query) && !call.input.includes(b.article.title)));
        assert.doesNotMatch(await notes(), /href="\/settings"/);
        assert.equal(data('SELECT endpoint,model FROM embedding_settings'), config.endpoint + '|' + config.model);
        assert.ok(data('SELECT protected_api_key FROM embedding_settings') === encrypted);
        assert.equal((await save({...config, endpoint:base + '/other', apiKey:''})).status, 302);
        assert.equal(data('SELECT protected_api_key IS NULL FROM embedding_settings'), 't');
        await probe({endpoint:base + '/other'});
        assert.ok(calls.filter(call => call.path === '/other').every(call => !call.authorization));
        console.log('PASS rebuild, stale source exclusion, restart, immediate lexical fallback and credential removal');

        const envKey = randomUUID();
        await restartBinary(undefined, {ProjectHub__Embeddings__Enabled:'true', ProjectHub__Embeddings__Endpoint:config.endpoint,
            ProjectHub__Embeddings__Model:'managed', ProjectHub__Embeddings__ApiKey:envKey, ProjectHub__Embeddings__ProjectIds:'*'});
        const locked = await page(admin, settings);
        token = csrf(locked);
        assert.ok(locked.includes('managed') && !locked.includes(envKey));
        assert.match(locked.replace(/&#x([a-f0-9]+);/gi, (_, code) => String.fromCodePoint(parseInt(code,16))), /环境变量.*只读/);
        assert.equal((await save({enabled:false})).status, 403);
        assert.equal((await post(settings + '?handler=Rebuild', {})).status, 403);
        assert.equal((await post(testRoute, config)).status, 403);
        assert.equal(data('SELECT enabled,model FROM embedding_settings'), 't|catalog');
        // The three denied attempts above and subsequent probes share one POST partition.
        for (let i = 3; i < 30; i++) assert.equal((await post(testRoute, config)).status, 403);
        assert.equal((await post(testRoute, config)).status, 429);
        console.log('PASS read-only environment override, refusal of owner mutations and 30 POSTs/minute');
    } finally {
        node.close();
        node.closeAllConnections();
    }
}

fixture(run).catch(error => {
    console.error('FAIL', error.message, error.stack?.match(/core-settings-embeddings\.cjs:\d+/)?.[0]);
    process.exitCode = 1;
});
