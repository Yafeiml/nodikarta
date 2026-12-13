// Run from the disposable Core activity fixture. No project material leaves loopback.
const assert = require('node:assert/strict');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createServer} = require('node:http');
const {once} = require('node:events');
const {remote} = require('./core-connectors.cjs');

module.exports = async function checkMemoryJobs({origin, owner, data, admin, restart, eventually}) {
    function fixture(label, mode = 'readWrite', project = randomUUID()) {
        const connector = randomUUID();
        const token = 'ncm_' + randomBytes(32).toString('hex').toUpperCase();
        const digest = createHash('sha256').update(token).digest('hex');
        data(`INSERT INTO projects(id,name,owner_id,request_id) VALUES('${project}','${label}','${owner}',gen_random_uuid())
            ON CONFLICT DO NOTHING;
            INSERT INTO connector_keys(id,owner_id,request_id,token_digest)
            VALUES('${connector}','${owner}',gen_random_uuid(),decode('${digest}','hex'));
            INSERT INTO connectors(id,key_id,project_id,name,access_mode,request_id)
            SELECT id,id,'${project}','${label}','${mode}',request_id FROM connector_keys WHERE id='${connector}';`);
        return {project, connector, ...remote(origin, token)};
    }
    const writer = fixture('Review worker');
    const reader = fixture('Reader', 'readOnly', writer.project);
    const foreign = fixture('Independent project');
    const project = writer.project;
    const queued = {requestId: randomUUID(), summary:'这批陈列架先试制三套，批量生产待定。', evidence:'工单 WORK-233'};
    const queue = (fields, client = writer) => client.tool('queue_memory_review', fields);
    const tools = async client => (await client.rpc('tools/list', {})).tools.map(t=>t.name);
    assert.ok(!(await tools(writer)).includes('queue_memory_review'));
    let calls = 0;
    const provider = createServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        calls++;
        const input = JSON.parse(body);
        const summary = JSON.parse(input.messages[1].content).Summary;
        const draft = {title:'陈列架试制计划', body:'先试制三套，量产待定。', aliases:['样架计划' + calls]};
        const content = summary === 'no change' ? '{"skip":true}' :
            summary === 'bad response' ? 'missing-json' : JSON.stringify(draft);
        res.setHeader('content-type','application/json');
        res.end(JSON.stringify({choices:[{message:{content}}]}));
    });
    provider.listen(0,'127.0.0.1');
    await once(provider,'listening');
    const config = {
        ProjectHub__MemoryReview__Enabled:'true',
        ProjectHub__MemoryReview__Endpoint:'http://127.0.0.1:' + provider.address().port + '/v1/chat/completions',
        ProjectHub__MemoryReview__ProjectIds:project,
        ProjectHub__MemoryReview__Model:'fixture'
    };
    const state = id => data(`SELECT status FROM memory_jobs WHERE id='${id}'`);
    try {
        await restart(config);
        assert.ok((await tools(writer)).includes('queue_memory_review'));
        assert.ok(!(await tools(reader)).includes('queue_memory_review'));
        assert.ok(!(await tools(foreign)).includes('queue_memory_review'));
        await foreign.tool('queue_memory_review', queued, /forbidden/);
        await reader.tool('queue_memory_review', queued, /forbidden/);
        await writer.tool('queue_memory_review', {...queued, summary:'password=fixture'}, /invalid_argument/);
        await writer.tool('queue_memory_review', {...queued, summary:'密码：测试数据'}, /invalid_argument/);
        assert.equal(calls,0);
        const result = await queue(queued);
        assert.equal(result.jobId,queued.requestId);
        await writer.tool('check_project_memory',{requestId:queued.requestId,title:'Collision'},/idempotency_conflict/);
        await queue(queued);
        await writer.tool('queue_memory_review', {...queued, evidence:'other'}, /idempotency_conflict/);
        const skipped = await queue({...queued,requestId:randomUUID(), summary:'no change'});
        await eventually(()=>state(queued.requestId)==='proposed' && state(skipped.jobId)==='unchanged','review completion',25);
        assert.equal(calls,2);
        const receipt = id => writer.tool('get_memory_receipt',{requestId:id});
        assert.equal((await receipt(skipped.jobId)).outcome,'unchanged');
        await reader.tool('get_memory_receipt',{requestId:skipped.jobId},/not_found/);
        assert.equal(data(`SELECT count(*) FROM knowledge_versions WHERE project_id='${project}'`),'0');
        const proposal = JSON.parse(data(`SELECT proposal FROM memory_checks WHERE request_id='${queued.requestId}'`));
        assert.equal(proposal.evidence,queued.evidence);
        assert.equal((await reader.tool('get_project_snapshot',{task:'陈列架'})).items.length,0);
        const page = await admin('/memory?projectId='+project);
        assert.equal(page.status,200);
        const html = await page.text();
        assert.ok(html.includes('WORK-233'));
        assert.equal(data(`SELECT source_summary FROM memory_checks WHERE request_id='${result.jobId}'`),queued.summary);
        const csrf = html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
        const rejection = await admin('/memory?handler=Review',{method:'POST',
            body:new URLSearchParams({projectId:project,connectorId:writer.connector,requestId:result.jobId,
                decision:'reject',__RequestVerificationToken:csrf})});
        assert.equal(rejection.status,302);
        assert.equal((await queue(queued)).outcome,'rejected');
        const repeat = await queue({...queued,requestId:randomUUID()});
        await eventually(()=>state(repeat.jobId)==='rejected','suppress repeated source after rejection');
        assert.equal((await receipt(repeat.jobId)).outcome,'rejected');
        assert.equal(data(`SELECT count(*) FROM memory_checks WHERE project_id='${project}' AND source_summary IS NOT NULL`),'0');
        const invalid = await queue({...queued,requestId:randomUUID(), summary:'bad response'});
        await eventually(()=>data(`SELECT attempts FROM memory_jobs WHERE id='${invalid.jobId}'`)==='1','malformed result');
        data(`UPDATE memory_jobs SET retry_at=now(), attempts=2 WHERE id='${invalid.jobId}'`);
        await restart(config);
        await eventually(()=>state(invalid.jobId)==='failed','bounded invalid response retries');
        assert.equal((await receipt(invalid.jobId)).outcome,'failed');
        assert.equal(data(`SELECT count(*) FROM memory_jobs WHERE source_summary IS NOT NULL AND project_id='${project}'`),'0');
        const overview = await reader.tool('get_memory_overview',{});
        assert.equal(overview.total,0);
        for (const body of ['同一范围的方案 A','同一范围的方案 B']) {
            await writer.tool('submit_knowledge_commit',{title:body,body,evidence:'测试样张',validity:{kind:'decision',scope:'门店印刷'}});
        }
        const check = await reader.tool('get_memory_overview',{});
        assert.equal(check.total,2);
        assert.equal(check.issues.filter(row=>row.issue==='scope_review').length,2);
        console.log('PASS model scope, extraction, retries, proposal isolation and same-scope diagnostics');
    } finally {
        provider.close();
        await restart({});
    }
    await require('./core-semantic-search.cjs')({
        project, save:input=>writer.tool('submit_knowledge_commit',input),
        brief:task=>reader.tool('get_project_snapshot',{task}),
        foreignSearch:query=>foreign.tool('search_project_knowledge',{query}), restart
    });
};
