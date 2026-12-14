// Invoked by core-activity.cjs with its authenticated console and disposable database.
const assert = require('node:assert/strict');
const {createHash, randomUUID} = require('node:crypto');
const checkKnowledgeSearch = require('./core-knowledge-search.cjs');

function remote(origin, token, headers = {}) {
    let counter = 0;
    async function request(method, params, extraHeaders = {}) {
        return fetch(origin + '/mcp', {
            method: 'POST',
            redirect: 'manual',
            headers: {'Content-Type':'application/json', Accept:'application/json, text/event-stream',
                Authorization:'Bearer ' + token, ...headers, ...extraHeaders},
            body: JSON.stringify({jsonrpc:'2.0', id:++counter, method, params})
        });
    }

    async function rpc(method, params) {
        const reply = await request(method, params);
        assert.equal(reply.status, 200, method);
        const raw = await reply.text();
        const result = reply.headers.get('content-type')?.includes('text/event-stream')
            ? raw.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5))).find(msg=>msg.id)
            : JSON.parse(raw);
        assert.ok(result?.result, method + ' missing MCP result');
        return result.result;
    }

    async function tool(name, args, expectedError) {
        const result = await rpc('tools/call', {name, arguments:args});
        const text = result.content?.find(block=>block.type === 'text')?.text;
        if (expectedError) {
            assert.ok(result.isError, name + ' should have failed');
            assert.match(text, expectedError);
            return;
        }
        assert.ok(!result.isError, name + ' failed');
        return result.structuredContent ?? JSON.parse(text);
    }
    return {request, rpc, tool};
}

async function checkOriginals({writer, reader, foreign, admin, project}) {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 0"/></svg>');
    const publish = {requestId:randomUUID(), name:'Print proof', purpose:'Review proof', fileName:'proof.svg',
        contentBase64:svg.toString('base64')};
    await reader.tool('publish_asset', publish, /forbidden/);
    const first = await writer.tool('publish_asset', publish);
    assert.deepEqual(await writer.tool('publish_asset', publish), first);
    const pinned = {assetId:first.assetId, version:first.version};
    const second = await writer.tool('publish_asset', {...publish, requestId:randomUUID(),
        assetId:first.assetId, baseVersion:first.version,
        contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')});
    assert.equal(second.version, 2);
    await foreign.tool('download_asset', pinned, /not_found/);
    const metadata = await reader.tool('get_asset', pinned);
    const chunks = [];
    for (let offset=0; offset != null;) {
        const chunk = await reader.tool('download_asset', {...pinned, offset, length:19});
        assert.equal(chunk.offset, offset);
        chunks.push(Buffer.from(chunk.contentBase64, 'base64'));
        assert.ok(chunk.nextOffset == null || chunk.nextOffset > offset);
        offset = chunk.nextOffset;
    }
    const original = Buffer.concat(chunks);
    assert.deepEqual(original, svg);
    assert.equal(createHash('sha256').update(original).digest('hex'), metadata.sha256);
    const page = await admin('/projects/' + project + '?tab=assets&objectId=' + first.assetId + '&version=1');
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes('Codex writer'));
    console.log('PASS remote publish retry, original chunks, SHA-256, connector attribution and project isolation');
    return pinned;
}

async function checkProposals({writer, reader, admin, projectId, otherProject, csrf, saved, pinned}) {
    const propose = (input, failure) => writer.tool('propose_knowledge_change', input, failure);
    const receipt = requestId => writer.tool('get_memory_receipt', {requestId});
    const review = (requestId, decision, override = {}) => admin('/memory?handler=Review', {
        method:'POST', body:new URLSearchParams({projectId, connectorId:writer.id, requestId,
            decision, __RequestVerificationToken:csrf, ...override})
    });
    const history = () => reader.tool('get_knowledge_history', {itemId:saved.itemId});
    const idea = {title:'Print choice', body:'Purple concept', evidence:'Still under review',
        requestId:randomUUID(), itemId:saved.itemId, baseVersion:saved.version,
        assetRefs:[{role:'evidence', ...pinned, locator:'First test'}]};
    await reader.tool('propose_knowledge_change', idea, /forbidden/);
    await propose({...idea, aliases:['!']}, /invalid_argument/);
    await propose({...idea, aliases:['##']}, /invalid_argument/);
    await propose({...idea, assetRefs:[{role:'evidence',...pinned,assetId:randomUUID()}]}, /not_found/);
    const draft = await propose(idea);
    assert.equal(draft.outcome, 'proposed');
    assert.deepEqual(await propose(idea), draft);
    await propose({...idea,requestId:saved.requestId}, /idempotency_conflict/);
    await propose({...idea,body:'Changed after submission'}, /idempotency_conflict/);
    assert.equal((await history()).items.length, 1);
    assert.equal((await review(draft.requestId, 'approve', {projectId:otherProject})).status, 404);
    assert.equal((await review(draft.requestId, 'approve', {__RequestVerificationToken:''})).status, 400);
    const view = await admin('/memory?projectId=' + projectId);
    assert.equal(view.status, 200);
    const html = await view.text();
    assert.ok(html.includes('Blue on paper') && html.includes(idea.body) && html.includes(idea.evidence));
    assert.equal((await review(draft.requestId, 'reject')).status, 302);
    const repeated = await propose({...idea, requestId:randomUUID()});
    assert.equal(repeated.outcome, 'rejected');
    assert.equal(repeated.requestId, draft.requestId);
    const pending = await writer.tool('check_project_memory', {title:idea.title});
    const replay = {...idea, requestId:pending.requestId};
    assert.deepEqual(await propose(replay), repeated);
    assert.deepEqual(await propose(replay), repeated);
    assert.equal((await receipt(pending.requestId)).outcome, 'unchanged');
    assert.equal((await history()).items.length, 1);

    const newer = await propose({...idea, requestId:randomUUID(), evidence:'Updated proof'});
    const competing = await propose({...idea, requestId:randomUUID(), body:'Orange proof'});
    const approvals = await Promise.all([review(newer.requestId, 'approve'), review(newer.requestId, 'approve')]);
    assert.deepEqual(approvals.map(item=>item.status), [302,302]);
    const adopted = await receipt(newer.requestId);
    assert.equal(adopted.outcome, 'saved');
    assert.equal(adopted.version, 2);
    const conflict = await review(competing.requestId, 'approve');
    assert.equal(conflict.status, 409);
    const conflictPage = await conflict.text();
    assert.ok(conflictPage.includes('Orange proof') && conflictPage.includes('Updated proof'));
    assert.equal((await receipt(competing.requestId)).error, 'version_conflict');
    assert.equal((await review(competing.requestId, 'reject')).status, 302);
    const versions = (await history()).items;
    assert.equal(versions.length, 2);
    assert.equal(versions[0].commitId, adopted.commitId);
    assert.equal(versions[0].assetRefs[0].assetId, pinned.assetId);
    const blocked = await propose({...idea, baseVersion:2, requestId:randomUUID(), evidence:'Requires revalidation'});
    console.log('PASS proposal isolation, owner CSRF, rejection suppression, concurrent approval and stale evidence');
    return async () => {
        assert.equal((await review(blocked.requestId, 'approve')).status, 409);
        assert.equal((await history()).items.length, 2);
        assert.equal((await review(blocked.requestId, 'reject')).status, 302);
    };
}

module.exports = async function checkConnectors({origin, admin, submitForm, data}) {
    const project = async name => {
        const requestId = randomUUID();
        await submitForm('/projects', {name, requestId});
        return data(`SELECT id FROM projects WHERE request_id='${requestId}'`);
    };
    const first = await project('Connector QA');
    const second = await project('Foreign QA');
    const csrf = (await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    const post = (handler, values) => admin('/connectors?handler=' + handler, {method:'POST', body:new URLSearchParams(values)});
    const issue = async (projectId, name, accessMode) => {
        const payload = {projectId, name, accessMode, requestId:randomUUID(), __RequestVerificationToken:csrf};
        const responses = await Promise.all([post('Create', payload), post('Create', payload)]);
        assert.deepEqual(responses.map(r=>r.status).sort(), [200,409]);
        const issued = responses.find(r=>r.ok);
        assert.match(issued.headers.get('cache-control'), /no-store/);
        const html = await issued.text();
        const token = html.match(/<code id="connector-token"[^>]*class="secret-plain"[^>]*>(ncm_[A-F0-9]{64})<\/code>/)?.[1];
        assert.ok(token && html.includes('Streamable HTTP') && html.includes('mcpServers'));
        assert.ok(!/octop-config|codex-config|bearer_token_env_var|X-Nodicarta-Client/i.test(html));
        const prompt=html.match(/<textarea id="agent-setup"[^>]*>([^<]+)<\/textarea>/)?.[1];
        assert.ok(prompt && prompt.includes(projectId) && prompt.includes(accessMode) && !prompt.includes(token));
        const digest = createHash('sha256').update(token).digest('hex');
        const id = data(`SELECT c.id FROM connectors c JOIN connector_keys k ON k.id=c.key_id
            WHERE k.token_digest=decode('${digest}','hex') AND c.project_id='${projectId}'`);
        assert.match(id, /^[a-f0-9-]{36}$/);
        assert.ok(!(await (await admin('/connectors')).text()).includes(token));
        return {id, token, ...remote(origin, token)};
    };

    assert.equal((await fetch(origin + '/connectors', {redirect:'manual'})).status, 302);
    assert.equal((await post('Create', {projectId:first, name:'Bad', accessMode:'readWrite', requestId:randomUUID()})).status, 400);
    assert.equal((await post('Create', {projectId:randomUUID(), name:'Bad', accessMode:'readWrite', requestId:randomUUID(),
        __RequestVerificationToken:csrf})).status, 409);
    const writer = await issue(first, 'Codex writer', 'readWrite');
    const reader = await issue(first, 'Octop reader', 'readOnly');
    const foreign = await issue(second, 'Foreign reader', 'readOnly');
    const list = await (await admin('/projects')).text();
    const projectRow = list.split('data-project-id="' + first + '"')[1].split('</tr>')[0];
    assert.match(projectRow, /data-count="connectors"><a [^>]+>2<\/a>/);
    assert.equal((await writer.request('tools/list', {}, {Origin:'https://example.invalid'})).status, 403);
    assert.equal((await remote(origin, 'invalid').request('tools/list', {})).status, 401);
    const tools = (await reader.rpc('tools/list', {})).tools.map(t=>t.name);
    assert.ok(tools.includes('get_project_snapshot') && !tools.includes('submit_knowledge_commit'));
    const identity = await reader.tool('list_projects', {});
    assert.deepEqual(identity.items.map(p=>p.projectId), [first]);
    const content = {title:'Print choice', body:'Blue on paper', evidence:'Test proof'};
    await reader.tool('submit_knowledge_commit', content, /forbidden/);
    assert.equal(data(`SELECT count(*) FROM knowledge_versions WHERE project_id='${first}'`), '0');
    await checkKnowledgeSearch({
        save: fields => writer.tool('submit_knowledge_commit', fields),
        search: query => reader.tool('search_project_knowledge', {query}),
        brief: task => reader.tool('get_project_snapshot', {task}),
        foreignSearch: query => foreign.tool('search_project_knowledge', {query})
    });
    console.log('PASS connector credentials, role checks and Chinese current/historical lookup');
    const note = {title:'青瓦书市周六早场摊主卸货入口',body:'暂走东门，离摊位近。',evidence:'初勘',
        validity:{kind:'decision',scope:'青瓦书市周六早场摊主进场'}};
    const adopt = fields => writer.tool('submit_knowledge_commit',fields);
    const initial = await adopt(note);
    const revision = {itemId:initial.itemId,baseVersion:1,title:note.title,evidence:'现场会转述复勘单 QW-7826',
        body:'东门坡道和送菜车动线冲突，改走北门，那里有独立卸货位。',aliases:['北门卸货位','周六早场卸货'],
        handoff:{state:'open',nextStep:'告知周六值班员',pendingApproval:'周日尚未确定'}};
    const savedDecision = await adopt(revision);
    assert.equal(savedDecision.version,2);
    const firstAnswer = await reader.tool('get_project_snapshot',{task:'青瓦书市周末一早来摆摊的人，车开到哪边下货？为什么这么安排，有什么依据？两天都一样吗？'});
    assert.equal(firstAnswer.items[0]?.commitId,savedDecision.commitId);
    assert.deepEqual(firstAnswer.items[0].handoff,revision.handoff);
    assert.match(firstAnswer.items[0].evidence,/QW-7826/);
    const overview = () => reader.tool('get_memory_overview',{});
    assert.equal((await overview()).open[0].version,2);
    const withNotes = await adopt({...revision,baseVersion:2,handoff:undefined,evidence:'补充佐证 QW-7826'});
    assert.equal((await overview()).open[0].version,withNotes.version);
    const closed = {...revision,baseVersion:3,body:'周六值班员已经收到，周日活动取消。',evidence:'执行回执',
        handoff:{state:'resolved'}};
    await writer.tool('submit_knowledge_commit',{...closed,handoff:{...closed.handoff,nextStep:'不应残留'}},/invalid_argument/);
    await adopt(closed);
    assert.equal((await overview()).openCount,0);
    const after = await reader.tool('get_knowledge_history',{itemId:initial.itemId});
    assert.equal(after.items[0].handoff.state,'resolved');
    assert.equal(after.items[2].handoff.pendingApproval,revision.handoff.pendingApproval);
    console.log('PASS paraphrase replay, evidence and pending approvals, inherited and resolved handoffs');

    const check = await writer.tool('check_project_memory', {title:content.title});
    assert.equal(check.outcome, 'pending');
    const requestId = check.requestId;
    const commit = () => writer.tool('submit_knowledge_commit', {...content, requestId});
    const [saved, replay] = await Promise.all([commit(), commit()]);
    assert.equal(saved.outcome, 'saved');
    assert.equal(saved.commitId, replay.commitId);
    const incorrect = randomUUID();
    await writer.tool('submit_knowledge_commit',{...content,requestId:incorrect,itemId:saved.itemId,
        baseVersion:saved.version,validity:{kind:'decision',scope:'Test',
            supersedesItemId:saved.itemId,supersedesVersion:saved.version}},/omit validity/i);
    assert.equal((await writer.tool('get_memory_receipt',{requestId:incorrect})).outcome,'failed');
    assert.deepEqual(await writer.tool('get_memory_receipt', {requestId}), saved);
    await writer.tool('submit_knowledge_commit', {...content, requestId, body:'Other'}, /idempotency_conflict/);
    await reader.tool('get_memory_receipt', {requestId}, /not_found/);
    const history = await reader.tool('get_knowledge_history', {itemId:saved.itemId});
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].connectorId, writer.id);
    assert.equal(history.items[0].evidence, content.evidence);
    assert.deepEqual((await foreign.tool('get_knowledge_history', {itemId:saved.itemId})).items, []);
    assert.equal(data(`SELECT count(*) FROM audit_log WHERE request_id='${requestId}' AND connector_id='${writer.id}'
        AND action='knowledge.commit' AND result='success'`), '1');
    const activity = await admin('/projects/' + first + '?tab=activity&source=connector:' + writer.id);
    assert.equal(activity.status, 200);
    const rows = [...(await activity.text()).matchAll(/<tr data-activity-id=".*?<\/tr>/gs)].map(r=>r[0]);
    assert.ok(rows.some(row=>row.includes('Codex writer')) && rows.every(row=>!row.includes('Octop reader')));
    await require('./core-assets.cjs')({writer,reader,foreign,origin,admin,project:first});
    const pinned = await checkOriginals({writer, reader, foreign, admin, project:first});
    const afterRevocation = await checkProposals({writer, reader, admin, projectId:first,
        otherProject:second, csrf, saved, pinned});
    const revoke = await post('Revoke', {connectorId:writer.id, __RequestVerificationToken:csrf});
    assert.equal(revoke.status, 302);
    assert.equal((await writer.request('tools/list', {})).status, 401);
    await afterRevocation();
    const detail = await admin('/projects/' + first + '?objectId=' + saved.itemId + '&version=' + saved.version);
    assert.equal(detail.status, 200);
    assert.ok((await detail.text()).includes('Codex writer'));
    const receipts = await admin('/memory?projectId=' + first);
    assert.equal(receipts.status, 200);
    assert.ok((await receipts.text()).includes(requestId));
    console.log('PASS check, receipt, concurrent replay, activity source filter and attribution after revocation');

    const handoffProject = await project('Handoff pagination QA');
    await require('./core-assets.cjs').checkHandoffs({
        writer: await issue(handoffProject,'Handoff writer','readWrite'),
        reader: await issue(handoffProject,'Handoff reader','readOnly'),
        foreign,admin,project:handoffProject,otherProject:second
    });
};
module.exports.remote = remote;
