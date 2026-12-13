// node tests/core-sharing.cjs path/to/ProjectHub.Core.dll
// Synthetic owner, projects, keys and records. The fixture drops its isolated DB.
'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');
let phase='setup';
async function run({origin,admin,submitForm,data}){
    const project=async name=>{
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    };
    const id=await project('West'), foreign=await project('North');
    const csrf=(await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    const post=(path,fields,token=csrf)=>admin(path,{method:'POST',body:new URLSearchParams({__RequestVerificationToken:token,...fields})});
    async function issue(mode,p=id){
        const requestId=randomUUID();
        const reply=await post('/connectors?handler=Create',{name:'Test '+mode,requestId,projectIds:p,accessModes:mode});
        assert.equal(reply.status,200);
        const key=(await reply.text()).match(/id="connector-token"[^>]*value="(ncm_[a-fA-F0-9]{64})"/)?.[1];
        assert.ok(key);
        return {client:remote(origin,key),keyId:data("SELECT id FROM connector_keys WHERE request_id='"+requestId+"'")};
    }
    const {client:writer}=await issue('readWrite'),{client:reader}=await issue('readOnly');
    const {client:external,keyId}=await issue('support'),{client:published}=await issue('published');
    const {client:other}=await issue('readWrite',foreign);
    const list=async c=>(await c.rpc('tools/list',{})).tools.map(t=>t.name).sort();
    const common=['list_projects','get_project_snapshot','search_project_knowledge'];
    assert.deepEqual(await list(published),common.slice().sort());
    assert.deepEqual(await list(external),[...common,'submit_feedback'].sort());
    assert.ok((await list(reader)).includes('list_project_apis'));
    assert.ok(!(await list(reader)).includes('list_feedback'));
    assert.equal((await post('/connectors?handler=Update',{keyId,keyVersion:2,projectIds:id,accessModes:'readWrite'})).status,409);
    for(const name of ['get_memory_overview','get_knowledge_history','list_assets','get_asset','get_asset_decisions','download_asset',
        'verify_knowledge_quotes','get_memory_receipt','submit_knowledge_commit','queue_memory_review','check_project_memory','list_project_apis',
        'get_project_brief','list_feedback_groups','get_api_definition','propose_api_change','propose_publication','list_feedback','get_feedback_detail','claim_feedback'])
        await external.tool(name,{},/forbidden/);
    console.log('PASS tool disclosure, direct-call isolation and stale permission update refused');
    phase='publications';
    const msg={requestId:randomUUID(),title:'SecretRef ABC',body:'Internal implementation: /api/internals',evidence:'Restricted source'};
    const commit=await writer.tool('submit_knowledge_commit',msg);
    const read=async c=>(await c.tool('get_project_snapshot',{task:'shipping'})).items;
    assert.deepEqual(await read(external),[]);
    const proposal={requestId:randomUUID(),commitId:commit.commitId,title:'Shipping',body:'Delivery takes 3 days.'};
    await other.tool('propose_publication',proposal,/not_found/);
    await writer.tool('propose_publication',{...proposal,body:'See /api/example'},/invalid_argument/);
    const draft=await writer.tool('propose_publication',proposal);
    assert.deepEqual(await writer.tool('propose_publication',proposal),draft);
    assert.deepEqual(await read(published),[]);
    const review=(draft,decision,projectId=id)=>post('/publications?handler=Review',{projectId,id:draft.id,decision});
    assert.equal((await review(draft,'publish',foreign)).status,409);
    assert.equal((await post('/publications?handler=Review',{id:draft.id,projectId:id,decision:'publish'},'')).status,400);
    assert.equal((await admin('/publications?projectId='+id)).status,200);
    assert.equal((await review(draft,'publish')).status,302);
    assert.equal((await review(draft,'publish')).status,409);
    for(const c of [external,published]){
        const items=await read(c);
        assert.equal(items.length,1);
        assert.equal(items[0].body,proposal.body);
        assert.deepEqual(Object.keys(items[0]).sort(),['body','publishedAt','title']);
        assert.deepEqual((await c.tool('search_project_knowledge',{query:'SecretRef'})).items,[]);
    }
    assert.equal((await review(draft,'withdraw')).status,302);
    assert.deepEqual(await read(published),[]);
    const second=await writer.tool('propose_publication',{...proposal,requestId:randomUUID()});
    assert.equal((await review(second,'publish')).status,302);
    assert.equal((await read(external)).length,1);
    await writer.tool('submit_knowledge_commit',{...msg,body:'New internal instructions',itemId:commit.itemId,baseVersion:1,requestId:randomUUID()});
    assert.deepEqual(await read(external),[]);
    console.log('PASS owner approval, replay, withdrawal, superseded source, no internal evidence, no cross-project read');
    phase='contracts';
    const input={requestId:randomUUID(),method:'GET',route:'/api/orders/{id}',purpose:'Order status',release:'3.0.0',parameters:'id:uuid',returns:'amount:number,state:string'};
    const apis=async (client,history=false)=>(await client.tool('list_project_apis',{query:'order',history})).items;
    await reader.tool('propose_api_change',input,/forbidden/);
    await writer.tool('propose_api_change',{...input,parameters:'token:MYVALUE'},/invalid_argument/);
    await writer.tool('propose_api_change',{...input,route:'https://internal.example/orders'},/invalid_argument/);
    const v1=await writer.tool('propose_api_change',input);
    assert.deepEqual(await writer.tool('propose_api_change',input),v1);
    assert.deepEqual(await apis(reader),[]);
    assert.equal((await apis(reader,true))[0].state,'draft');
    const mark=(row,decision)=>post('/apis?handler=Review',{projectId:id,id:row.id,decision});
    assert.equal((await admin('/apis?projectId='+id)).status,200);
    assert.equal((await mark(v1,'release')).status,302);
    assert.equal((await apis(reader))[0].id,v1.id);
    await other.tool('get_api_definition',{apiId:v1.id},/not_found/);
    const v2=await writer.tool('propose_api_change',{...input,baseVersion:1,requestId:randomUUID(),release:'3.0.1'});
    assert.equal((await apis(reader))[0].id,v1.id);
    assert.equal((await mark(v2,'release')).status,302);
    assert.equal((await apis(reader))[0].version,2);
    assert.equal((await reader.tool('get_api_definition',{apiId:v1.id})).items[0].state,'retired');
    assert.equal((await mark(v2,'retire')).status,302);
    assert.deepEqual(await apis(reader),[]);
    console.log('PASS internal-only API contracts, structured fields, versioned releases and retirement');
}
fixture(run).catch(e=>{console.error('FAIL',phase,e.message,e.stack?.match(/core-sharing.cjs:\d+/)?.[0]);process.exitCode=1});
