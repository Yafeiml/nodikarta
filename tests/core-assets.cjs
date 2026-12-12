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
