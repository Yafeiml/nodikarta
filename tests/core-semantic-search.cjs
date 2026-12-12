// Exercise the real index worker and MCP search against a loopback embedding provider.
// The supplied callbacks target disposable projects and restart their private Core process.
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const {setTimeout: sleep} = require('node:timers/promises');

module.exports = async function checkSemanticSearch({project, save, brief, foreignSearch, restart}) {
    const calls = [];
    const apiKey = randomUUID();
    const marker = 'QX-' + randomUUID();
    const query = '清早轮到哪个班组';
    const source = {title:'芦苇集散站', body: '拂晓时由青队值守。' + marker, evidence: 'internal-evidence-' + marker};
    const receipt = await save({requestId:randomUUID(),...source});
    assert.ok(receipt.commitId);
    await save({requestId:randomUUID(),title:'Private diagnostic',body:'token: ' + marker,evidence:'Private'});
    assert.equal((await brief(query)).retrieval.mode, 'lexical');
    let behavior = 'ok';
    const server = createServer(async (req,res) => {
        let body = '';
        req.setEncoding('utf8');
        for await (const chunk of req) body += chunk;
        if (req.url !== '/v1/embeddings' || req.headers.authorization !== 'Bearer ' + apiKey) {
            res.writeHead(401).end();
            return;
        }
        const {input,model,dimensions} = JSON.parse(body);
        calls.push({input,model,dimensions});
        if (behavior === 'unavailable') {
            res.writeHead(503).end();
            return;
        }
        const data = input.map((text,index) => {
            const vector = Array(dimensions).fill(0);
            vector[text === query || text.includes(marker) || text === source.title ? 0 : 1] = 4;
            if (behavior === 'invalid') vector.pop();
            return {index,embedding:vector};
        });
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data:data.reverse()}));
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const config = {
        ProjectHub__Embeddings__Enabled:'true',
        ProjectHub__Embeddings__Endpoint:'http://127.0.0.1:' + server.address().port + '/v1/embeddings',
        ProjectHub__Embeddings__Model:'fixture-a',
        ProjectHub__Embeddings__ProjectIds:project,
        ProjectHub__Embeddings__Dimensions:'3',
        ProjectHub__Embeddings__ApiKey:apiKey,
    };
    async function waitForSemanticHit() {
        for (let i=0;i<60;i++) {
            const result = await brief(query);
            if (result.items.some(row=>row.commitId===receipt.commitId && row.matchSource==='vector')) return result;
            await sleep(250);
        }
        throw Error('A semantic match outside the lexical candidate set never appeared');
    }
    try {
        await restart(config);
        const result = await waitForSemanticHit();
        assert.equal(result.retrieval.mode,'hybrid');
        assert.equal(result.retrieval.vectorOnly,1);
        assert.equal(result.items.find(t=>t.commitId===receipt.commitId).matchStrength,'weak');
        assert.equal((await brief(source.title)).items[0].matchSource,'hybrid');
        assert.equal((await brief('token: ' + marker)).retrieval.fallback,'sensitive_query');
        const foreign = await foreignSearch('foreign-only-' + marker);
        assert.equal(foreign.retrieval.fallback,'disabled');
        assert.ok(foreign.items.every(row=>row.commitId!==receipt.commitId));
        for (const mode of ['unavailable','invalid']) {
            behavior = mode;
            const fallback = await brief(source.title);
            assert.equal(fallback.retrieval.mode,'lexical');
            assert.equal(fallback.retrieval.fallback,'vector_error');
            assert.equal(fallback.items[0].commitId,receipt.commitId);
        }
        behavior = 'ok';
        await restart({...config,ProjectHub__Embeddings__Model:'fixture-b',ProjectHub__Embeddings__Dimensions:'4'});
        await waitForSemanticHit();
        assert.ok(calls.some(call=>call.model==='fixture-b' && call.dimensions===4 && call.input.some(t=>t.includes(marker))));
        const before = calls.length;
        await restart({...config,ProjectHub__Embeddings__IndexRevision:'rebuild'});
        await waitForSemanticHit();
        assert.ok(calls.slice(before).some(call=>call.input.some(t=>t.includes(marker))));
        await save({requestId:randomUUID(),itemId:receipt.itemId,baseVersion:receipt.version,
            title:source.title,body:'夜间关闭。',evidence:'新规 B-72'});
        assert.ok((await brief(query)).items.every(row=>row.commitId!==receipt.commitId),
            'A late vector must not restore a superseded revision');
        assert.ok(calls.every(call=>call.input.every(t=>!t.includes(apiKey) && !t.includes('internal-evidence-') &&
            !t.includes('foreign-only-') && !t.includes('token: ' + marker))));
        console.log('PASS embedding opt-in, scoped background index, vector-only recall, fusion, provider fallback and rebuild');
    } finally {
        server.close();
        await restart({});
    }
};
