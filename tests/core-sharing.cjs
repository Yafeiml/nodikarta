// node tests/core-sharing.cjs path/to/ProjectHub.Core.dll
// Synthetic owner, projects, keys and records. The fixture drops its isolated DB.
'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');
const team=require('./core-team.cjs');
const {fixtureCaptcha}=require('./login-challenge-fixture.cjs');
let phase='setup';
async function run({origin,admin,submitForm,data}){
    const project=async name=>{
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    };
    const id=await project('West'), foreign=await project('North');
    const policyState=projectId=>data(`SELECT api_approval,publication_approval FROM projects WHERE id='${projectId}'`);
    assert.equal(policyState(id),'manual|manual');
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
    assert.equal(draft.state,'draft');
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
    const current=await writer.tool('submit_knowledge_commit',{...msg,body:'New internal instructions',itemId:commit.itemId,baseVersion:1,requestId:randomUUID()});
    assert.deepEqual(await read(external),[]);
    console.log('PASS owner approval, replay, withdrawal, superseded source, no internal evidence, no cross-project read');
    phase='contracts';
    const input={requestId:randomUUID(),method:'GET',route:'/api/orders/{id}',purpose:'Order status',release:'3.0.0',parameters:'id:uuid',returns:'amount:number,state:string'};
    const apis=async (client,history=false)=>(await client.tool('list_project_apis',{query:'order',history})).items;
    await reader.tool('propose_api_change',input,/forbidden/);
    await writer.tool('propose_api_change',{...input,parameters:'token:MYVALUE'},/invalid_argument/);
    await writer.tool('propose_api_change',{...input,route:'https://internal.example/orders'},/invalid_argument/);
    const v1=await writer.tool('propose_api_change',input);
    assert.equal(v1.state,'draft');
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

    phase='owner session and batch scope';
    const policy=(tab,mode,projectId=id)=>post('/'+tab+'?handler=Policy',{projectId,mode});
    const batch=(tab,selection,projectId=id)=>{
        const body=new URLSearchParams({__RequestVerificationToken:csrf,scope:selection?'selected':'all'});
        if(projectId) body.set('projectId',projectId);
        for(const row of selection??[]) body.append('ids',row.id);
        return admin('/'+tab+'?handler=BatchApprove',{method:'POST',body});
    };
    const username='Editor',password=randomUUID();
    const invite=await post('/team?handler=Save',{username,['access_'+id]:'readWrite'});
    assert.equal(invite.status,200);
    const code=(await invite.text()).match(/id="invitation-code"[^>]*value="(nci_[A-F0-9]{64})"/)?.[1];
    assert.ok(code);
    const member=team.browser(origin);
    const token=async path=>team.csrf(await team.page(member,path));
    assert.equal((await team.form(member,'/join',await token('/join'),{username,code,password,confirmPassword:password})).status,302);
    const login=await team.page(member,'/login');
    const challengeId=login.match(/name="challengeId" value="([^"]+)"/)[1];
    const captcha=fixtureCaptcha(data('SELECT current_database()'),challengeId,data);
    const signed=await team.form(member,'/login',team.csrf(login),{username,password,challengeId,captcha});
    assert.equal(signed.headers.get('location'),'/member');
    const memberToken=await token('/member');
    for(const tab of ['apis','publications']){
        for(const [handler,fields] of [['Policy',{mode:'auto'}],['BatchApprove',{scope:'all'}]]){
            const route='/'+tab+'?handler='+handler;
            const denied=await team.form(member,route,memberToken,{projectId:id,...fields});
            assert.ok(denied.status===403 || (denied.status===302 && !denied.headers.get('location').startsWith('/'+tab)),route);
            assert.equal((await post(route,{projectId:id,...fields},'')).status,400);
        }
        assert.equal((await policy(tab,'invalid')).status,400);
        assert.equal((await policy(tab,'auto',randomUUID())).status,409);
        assert.equal((await batch(tab,[])).status,400);
        assert.equal((await batch(tab,[v1,v1])).status,400);
        assert.equal((await batch(tab,Array.from({length:257},()=>({id:randomUUID()})))).status,400);
        assert.equal((await post('/'+tab+'?handler=BatchApprove',{projectId:id,scope:'all',ids:v1.id})).status,400);
    }
    assert.equal(policyState(id),'manual|manual');
    console.log('PASS owner-only policies and batches, CSRF, explicit all scope and bounded distinct selection');

    phase='automatic API releases';
    const suggest=(route,baseVersion=0,client=writer)=>client.tool('propose_api_change',{...input,route,baseVersion,requestId:randomUUID()});
    const apiState=row=>data(`SELECT state FROM api_revisions WHERE id='${row.id}'`);
    assert.equal((await policy('apis','auto')).status,302);
    assert.equal(policyState(id),'auto|manual');
    const third={...input,baseVersion:2,requestId:randomUUID()};
    const auto=await writer.tool('propose_api_change',third);
    assert.equal(auto.state,'live');
    assert.deepEqual(await writer.tool('propose_api_change',third),auto);
    await writer.tool('propose_api_change',{...third,requestId:randomUUID()},/version_conflict/);
    await writer.tool('propose_api_change',{...third,release:'4.0'},/version_conflict/);
    for(const bad of [{route:'/../internal'},{parameters:'password:string'},{purpose:'Bearer sensitive'}])
        await writer.tool('propose_api_change',{...third,baseVersion:3,requestId:randomUUID(),...bad},/invalid_argument/);
    const next=await suggest(input.route,3);
    assert.equal(next.state,'live');
    assert.equal((await writer.tool('propose_api_change',third)).state,'retired');
    assert.deepEqual((await apis(reader)).map(a=>a.id),[next.id]);
    assert.equal((await policy('apis','manual')).status,302);
    console.log('PASS automatic API release, retirement, replay, version conflicts and sensitive field checks');

    phase='automatic publications';
    const projectText={...proposal,commitId:current.commitId,requestId:randomUUID(),body:'Delivery takes two days.'};
    assert.equal((await policy('publications','auto')).status,302);
    assert.equal(policyState(id),'manual|auto');
    assert.equal(policyState(foreign),'manual|manual');
    await other.tool('propose_publication',projectText,/not_found/);
    const live=await writer.tool('propose_publication',projectText);
    assert.equal(live.state,'live');
    assert.deepEqual(await writer.tool('propose_publication',projectText),live);
    await writer.tool('propose_publication',{...projectText,title:'Changed'},/version_conflict/);
    for(const body of ['Bearer sensitive','secret=private','/api/orders','```code```'])
        await writer.tool('propose_publication',{...projectText,requestId:randomUUID(),body},/invalid_argument/);
    const publish=(record,body,client=writer)=>client.tool('propose_publication',{
        ...proposal,commitId:record.commitId,requestId:randomUUID(),body});
    const publicationState=row=>data(`SELECT state FROM publication_drafts WHERE id='${row.id}'`);
    const visible=await publish(current,'Delivery takes one day.');
    assert.equal(visible.state,'live');
    assert.equal((await writer.tool('propose_publication',projectText)).state,'withdrawn');
    const stale=await publish(commit,'Do not use the former estimate.');
    assert.equal(stale.state,'draft');
    for(const client of [published,external])
        assert.deepEqual((await read(client)).map(x=>x.body),['Delivery takes one day.']);
    assert.equal(data(`SELECT count(*) FROM audit_log WHERE project_id='${id}' AND action IN ('api.propose','publication.propose') AND detail='auto'`),'4');
    assert.equal((await policy('publications','manual')).status,302);
    assert.equal(data(`SELECT count(*) FROM audit_log WHERE project_id='${id}' AND action IN ('project.api_approval','project.publication_approval') AND detail IN ('manual','auto')`),'4');
    console.log('PASS automatic publication, withdrawal, replay, external visibility, credential filters and stale source fallback');

    phase='batch release and publication';
    const foreignApi=await suggest('/foreign',0,other);
    const oldApi=await suggest(input.route,4), newestApi=await suggest(input.route,5);
    const remainingApi=await suggest('/remaining');
    const newRecord=client=>client.tool('submit_knowledge_commit',{...msg,requestId:randomUUID()});
    const foreignText=await publish(await newRecord(other),'North region only.',other);
    const oldText=await publish(current,'Earlier proposal.'),newestText=await publish(current,'Latest proposal.');
    const remainingText=await publish(await newRecord(writer),'Another item.');
    for(const [tab,old,newest,remaining,outside,state,action,prior,retired] of [
        ['apis',oldApi,newestApi,remainingApi,foreignApi,apiState,'api.release',next,'retired'],
        ['publications',oldText,newestText,remainingText,foreignText,publicationState,'publication.publish',visible,'withdrawn']
    ]){
        const eligible=async projectId=>{
            const response=await admin('/'+tab+(projectId?'?projectId='+projectId:''));
            assert.equal(response.status,200);
            const html=await response.text();
            return [...html.matchAll(/class="batch-check"[^>]*value="([^"]+)"/g)].map(m=>m[1]).sort();
        };
        assert.deepEqual(await eligible(id),[newest.id,remaining.id].sort());
        assert.deepEqual(await eligible(null),[newest.id,remaining.id,outside.id].sort());
        assert.equal((await batch(tab,[newest,outside])).status,409);
        // Force a failure after both state updates. Audit and release must roll back together.
        data(`CREATE FUNCTION fail_batch_audit() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN RAISE EXCEPTION 'fixture audit failure'; END $$;
            CREATE TRIGGER fail_batch_audit BEFORE INSERT ON audit_log FOR EACH ROW
                WHEN (NEW.action='${action}' AND NEW.object_id='${remaining.id}') EXECUTE FUNCTION fail_batch_audit();`);
        try {
            assert.equal((await batch(tab,[newest,remaining])).status,503);
        } finally {
            data('DROP TRIGGER fail_batch_audit ON audit_log; DROP FUNCTION fail_batch_audit()');
        }
        assert.equal(state(newest),'draft');
        assert.equal(state(remaining),'draft');
        assert.equal(state(prior),'live');
        assert.equal(data(`SELECT count(*) FROM audit_log WHERE action='${action}'
            AND object_id IN ('${newest.id}','${remaining.id}')`),'0');
        const selected=tab==='apis'?[old,newest]:[old,newest,stale];
        assert.equal((await batch(tab,selected)).status,302);
        assert.equal(state(prior),retired);
        assert.equal(state(newest),'live');
        assert.equal(state(old),'draft');
        assert.equal(state(remaining),'draft');
        assert.deepEqual(await eligible(id),[remaining.id]);
        const approvals=await Promise.all([batch(tab,null),batch(tab,null)]);
        assert.deepEqual(approvals.map(r=>r.status),[302,302]);
        assert.equal(state(remaining),'live');
        assert.equal(state(outside),'draft');
        assert.deepEqual(await eligible(id),[]);
        assert.equal((await batch(tab,null,null)).status,302);
        assert.equal(state(outside),'live');
        assert.deepEqual(await eligible(null),[]);
        assert.equal(data(`SELECT count(*),count(DISTINCT object_id) FROM audit_log WHERE action='${action}'
            AND object_id IN ('${newest.id}','${remaining.id}','${outside.id}','${old.id}')`),'3|3');
    }
    assert.equal(publicationState(stale),'draft');
    assert.deepEqual((await read(external)).map(x=>x.body).sort(),['Another item.','Latest proposal.']);
    console.log('PASS cross-project rejection, rollback on audit failure, eligible-only subsets, latest drafts, concurrent project and global batches, per-item audit');
}
fixture(run).catch(e=>{console.error('FAIL',phase,e.message,e.stack?.match(/core-sharing.cjs:\d+/)?.[0]);process.exitCode=1});
