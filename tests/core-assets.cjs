// Invoked by the disposable activity fixture with two projects and separate grants.
const assert = require('node:assert/strict');
const {randomUUID, createHash} = require('node:crypto');
const http = require('node:http');

module.exports = async function checkAssets({writer, reader, foreign, origin, admin, project}) {
    const seed = {name:'Shared Logo',purpose:'catalog',fileName:'brand.svg',tags:['原图'],
        contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>').toString('base64')};
    const publish = (payload, error) => writer.tool('publish_asset', payload, error);
    const list = args => reader.tool('list_assets',args);
    const interrupted = {...seed, tags:[], requestId:randomUUID(), name:'Interrupted upload test'};
    const body = Buffer.from(JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call',
        params:{name:'publish_asset',arguments:interrupted}}));
    await new Promise((resolve, reject) => {
        let aborted = false;
        const request = http.request(new URL('/mcp', origin), {method:'POST', headers:{
            Authorization:'Bearer '+writer.token,'Content-Type':'application/json',Accept:'application/json, text/event-stream',
            'Content-Length':body.length,Expect:'100-continue'}});
        request.setTimeout(10000, () => request.destroy(new Error('Core did not start reading the upload')));
        request.on('response', () => reject(new Error('Unexpected final response to the interrupted upload')));
        request.on('error', error => { if (!aborted || error.code !== 'ECONNRESET') reject(error); });
        request.on('close', () => aborted ? resolve() : reject(new Error('Core closed before upload started')));
        request.once('continue', () => request.write(body.subarray(0,body.length-8), () => {
            aborted=true;
            request.destroy();
        }));
        request.flushHeaders();
    });
    assert.deepEqual((await list({query:interrupted.name})).items,[]);
    const recovered = await publish(interrupted);
    assert.equal(recovered.version,1);
    assert.deepEqual(await publish(interrupted),recovered);
    assert.deepEqual((await list({query:interrupted.name})).items,[recovered]);

    const create={...seed,requestId:randomUUID()};
    const [original,duplicate] = await Promise.all([publish(create),publish(create)]);
    assert.deepEqual(original,duplicate);
    await publish({...create,contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')},
        /idempotency_conflict/);
    const revise={assetId:original.assetId,baseVersion:1};
    const updates=[1,2].map(n=>({...seed,...revise,requestId:randomUUID(),name:'Winner '+n}));
    const raced=await Promise.all(updates.map(args=>writer.rpc('tools/call',{name:'publish_asset',arguments:args})));
    const winner=raced.findIndex(reply=>!reply.isError);
    assert.notEqual(winner,-1);
    assert.match(raced[1-winner].content[0].text,/version_conflict/);
    assert.equal((await publish(updates[winner])).version,2);
    const pinned={assetId:original.assetId,version:1};
    const old=await reader.tool('get_asset',pinned);
    assert.equal(old.name,seed.name);

    for(let n=0;n<3;n++) await publish({...seed,requestId:randomUUID(),name:'Entry '+n});
    const page={query:'原图',limit:2};
    const firstPage=await list(page), secondPage=await list({...page,after:firstPage.nextCursor});
    assert.equal(firstPage.items.length,2);
    assert.equal(secondPage.items.length,2);
    assert.equal(secondPage.nextCursor ?? null,null);
    const merged=[...firstPage.items,...secondPage.items];
    assert.equal(new Set(merged.map(x=>x.assetId)).size,4);
    assert.equal(merged.find(x=>x.assetId===original.assetId).version,2);
    assert.equal((await list({query:'Shared Logo'})).items.length,0);
    await reader.tool('list_assets',{limit:101},/invalid_argument/);
    console.log('PASS interrupted upload, retry deduplication, concurrent revisions and current-version pagination');

    const bounded=Buffer.alloc(8*1024*1024,32);
    bounded.write('%PDF-1.7\n');
    bounded.write('\n%%EOF',bounded.length-6);
    const pdf={...seed,fileName:'poster.pdf',requestId:randomUUID(),contentBase64:bounded.toString('base64')};
    const full=await publish(pdf);
    assert.equal(full.size,bounded.length);
    assert.equal(full.sha256,createHash('sha256').update(bounded).digest('hex'));
    const address='/projects/'+project+'?handler=Download&assetId='+full.assetId+'&version=1';
    const response=await admin(address);
    assert.equal(response.status,200);
    assert.equal(Buffer.compare(Buffer.from(await response.arrayBuffer()),bounded),0);
    await publish({...pdf, requestId:randomUUID(), contentBase64:Buffer.concat([bounded,Buffer.from('!')]).toString('base64')},
        /asset_too_large/);
    for(const invalid of [{fileName:'not-png.png'}, {fileName:'unknown.mp4'},
        {contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">').toString('base64')}]) {
        await publish({...seed,requestId:randomUUID(),...invalid},/invalid_asset_format/);
    }
    await reader.tool('publish_asset',{...seed,requestId:randomUUID()},/forbidden/);
    await foreign.tool('get_asset',pinned,/not_found/);
    await foreign.tool('download_asset',pinned,/not_found/);
    console.log('PASS 8 MiB original, 1-byte overrun, invalid format, read-only and cross-project access');
};

module.exports.checkHandoffs = async function checkHandoffs({writer,reader,foreign,admin,project,otherProject}) {
    const save = fields => writer.tool('submit_knowledge_commit',fields);
    const history = itemId => reader.tool('get_knowledge_history',{itemId});
    const overview = openAfter => reader.tool('get_memory_overview',{openAfter});
    const asset = await writer.tool('publish_asset',{requestId:randomUUID(),name:'Poster',purpose:'Review',fileName:'poster.svg',
        contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')});
    const pin = {assetId:asset.assetId,version:asset.version};
    const validity = {kind:'decision',scope:'海报印刷'};
    const a = await save({title:'海报印刷',body:'第一稿打样。',evidence:'R-601',validity,
        assetRefs:[{...pin,role:'deliverable'}],handoff:{state:'open',nextStep:'旧稿送印'}});
    const trace = () => reader.tool('get_asset_decisions',pin);
    assert.equal((await trace()).items[0].isCurrent,true);
    assert.equal((await overview()).openCount,1);
    const b = await save({title:'海报印刷',body:'改为第二稿。',evidence:'R-602',
        validity:{...validity,supersedesItemId:a.itemId,supersedesVersion:a.version}});
    const revision = await save({title:'海报印刷',body:'第二稿打样。',evidence:'R-603',itemId:b.itemId,baseVersion:b.version});
    for (const response of [await trace(),await history(a.itemId),
        await reader.tool('get_project_snapshot',{task:'当时的海报印刷'}),
        await reader.tool('search_project_knowledge',{query:'当时的海报印刷'})]) {
        const prior = response.items.find(x=>x.itemId===a.itemId);
        assert.equal(prior.isCurrent,false);
        assert.equal(prior.evidence,'R-601');
        assert.equal(prior.validity.status,'superseded');
        assert.equal(prior.validity.currentDecision.itemId,b.itemId);
        assert.equal(prior.validity.currentDecision.version,revision.version);
        assert.equal(prior.assetRefs[0].assetId,pin.assetId);
        assert.equal(prior.assetRefs[0].version,pin.version);
    }
    assert.deepEqual((await history(b.itemId)).items.map(x=>x.isCurrent),[true,false]);
    assert.equal((await overview()).openCount,0);
    await foreign.tool('get_asset_decisions',pin,/not_found/);
    const detail = await admin('/projects/'+project+'?objectId='+a.itemId+'&version=1',{headers:{'Accept-Language':'en'}});
    assert.equal(detail.status,200);
    const html = await detail.text();
    assert.ok(html.includes('Superseded') && html.includes('R-601'));
    assert.ok(html.includes('objectId='+b.itemId+'&amp;version='+revision.version));
    console.log('PASS superseded deliverable preserves its evidence and agrees with snapshot, search and history');

    const ids = [];
    let number = 0;
    const add = async () => {
        const n = ++number;
        const row = await save({title:'Handoff '+n,body:'Print proof '+n,evidence:'Proof '+n,
            handoff:{state:'open',nextStep:'Contact vendor '+n,pendingApproval:'Approval '+n}});
        ids.unshift(row.itemId);
    };
    const close = async (itemId,state) => {
        await save({itemId,baseVersion:1,title:'Closed '+itemId,body:'No further action',evidence:'Receipt '+itemId,handoff:{state}});
        ids.splice(ids.indexOf(itemId),1);
        assert.deepEqual((await history(itemId)).items.map(x=>x.handoff.state),[state,'open']);
    };
    const pages = async () => {
        const results = [];
        const seen = [];
        let cursor;
        do {
            const page = await overview(cursor);
            assert.equal(page.openCount,ids.length);
            assert.deepEqual(page.open.map(x=>x.itemId),ids.slice(seen.length,seen.length+30));
            assert.equal(page.openPreviousCursor??null,results.at(-2)?.openNextCursor??null);
            assert.ok(page.open.every(x=>x.handoff.state==='open' && x.version===1));
            seen.push(...page.open.map(x=>x.itemId));
            results.push(page);
            cursor = page.openNextCursor;
            assert.ok(!cursor || seen.length < ids.length && page.open.length===30);
        } while(cursor);
        assert.deepEqual(seen,ids);
        assert.equal(new Set(seen).size,ids.length);
        return results;
    };
    const url = '/memory?projectId='+project;
    const web = async (path,language='en') => {
        const response = await admin(path,{headers:{'Accept-Language':language}});
        assert.equal(response.status,200);
        const html = (await response.text()).match(/<details id="open-handoffs"[^>]*>(.*?)<\/details>/s)?.[1];
        assert.ok(html,'Missing open handoffs panel');
        const href = rel => html.match(new RegExp('rel="'+rel+'" href="([^"]+)"'))?.[1]?.replaceAll('&amp;','&');
        return {html,prev:href('prev'),next:href('next'),ids:[...html.matchAll(/objectId=([a-f\d-]{36})/g)].map(m=>m[1])};
    };
    for (let n=0;n<31;n++) await add();
    const [first] = await pages();
    await foreign.tool('get_memory_overview',{openAfter:first.openNextCursor},/not_found/);
    assert.equal((await admin('/memory?projectId='+otherProject+'&openAfter='+first.openNextCursor)).status,404);
    assert.equal((await admin(url+'&openAfter=invalid')).status,400);
    await close(ids.at(-1),'withdrawn');
    assert.deepEqual((await overview(first.openNextCursor)).open,[]);
    assert.ok((await web(url+'&openAfter='+first.openNextCursor)).prev);
    assert.equal((await pages()).length,1);
    await add();
    assert.equal((await pages()).length,2);
    for (let n=0;n<30;n++) await add();
    const [start,middle,tail] = await pages();
    assert.deepEqual([start,middle,tail].map(x=>x.open.length),[30,30,1]);
    const page1 = await web(url+'&number=2');
    assert.match(page1.html,/Next steps and approvals/);
    assert.ok(page1.next.includes('number=2') && page1.next.includes(start.openNextCursor));
    const page2 = await web(page1.next,'zh-CN');
    assert.match(page2.html.replace(/&#x([0-9a-f]+);/gi,(_,hex)=>String.fromCodePoint(parseInt(hex,16))),/待办与待确认事项/);
    assert.ok(page2.next.includes(middle.openNextCursor));
    const page3 = await web(page2.next);
    assert.equal(page3.next,undefined);
    assert.deepEqual([...page1.ids,...page2.ids,...page3.ids],ids);
    assert.deepEqual((await web(page3.prev)).ids,page2.ids);
    assert.deepEqual((await web(page2.prev)).ids,page1.ids);
    // A closed boundary row and a new arrival must not shift the old page into a duplicate or a gap.
    await close(start.open.at(-1).itemId,'resolved');
    await add();
    assert.deepEqual((await overview(start.openNextCursor)).open,middle.open);
    await pages();
    console.log('PASS open handoff MCP and Web pagination, 31/61 items, stable bookmarks, foreign cursors and closed history');
};
