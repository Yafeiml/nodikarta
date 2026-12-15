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
    async function expectError(client,name,args,code,nextTool){
        const result=await client.rpc('tools/call',{name,arguments:args});
        assert.equal(result.isError,true,name);
        const error=result.structuredContent?.error;
        assert.equal(error?.code,code,name);
        assert.ok(error.message?.trim() && error.hint?.trim());
        assert.equal(result.content[0].text,code+' '+error.message);
        assert.equal(error.nextTool,nextTool);
        assert.equal(Object.hasOwn(error,'nextTool'),nextTool!==undefined);
        const details=JSON.stringify(result.structuredContent);
        for(const hidden of [id,foreign,'SecretRef','Restricted source','ncm_','StackTrace','ProjectHub.Core'])
            assert.ok(!details.includes(hidden));
        if(client===published || client===external)
            assert.doesNotMatch(details,/get_knowledge_history|get_memory_receipt|list_publications|list_project_apis|submit_knowledge_commit|propose_|get_memory_overview/);
        return error.hint;
    }
    assert.deepEqual(await list(published),common.slice().sort());
    assert.deepEqual(await list(external),[...common,'submit_feedback'].sort());
    assert.ok((await list(reader)).includes('list_project_apis'));
    assert.ok(!(await list(reader)).includes('list_feedback'));
    for(const client of [reader,writer]){
        const descriptor=(await client.rpc('tools/list',{})).tools.find(t=>t.name==='list_publications');
        assert.equal(descriptor?.annotations?.readOnlyHint,true);
    }
    for(const client of [published,external])
        await client.tool('list_publications',{history:true},/forbidden/);
    assert.equal((await post('/connectors?handler=Update',{keyId,keyVersion:2,projectIds:id,accessModes:'readWrite'})).status,409);
    for(const name of ['get_memory_overview','get_knowledge_history','list_assets','get_asset','get_asset_decisions','download_asset',
        'verify_knowledge_quotes','get_memory_receipt','submit_knowledge_commit','queue_memory_review','check_project_memory','list_project_apis',
        'get_project_brief','list_feedback_groups','get_api_definition','propose_api_change','propose_publication','list_feedback','get_feedback_detail','claim_feedback'])
        await external.tool(name,{},/forbidden/);
    console.log('PASS tool disclosure, direct-call isolation and stale permission update refused');
    phase='permission-aware error details';
    for(const client of [published,external]){
        const invalid=await expectError(client,'get_project_snapshot',{projectId:'invalid'},'invalid_argument','list_projects');
        assert.match(invalid,/projectId/);
        const denied=await expectError(client,'get_knowledge_history',{projectId:id},'forbidden','list_projects');
        assert.ok(denied.includes('accessMode') && denied.includes('audience'));
    }
    await expectError(reader,'list_publications',{projectId:foreign},'forbidden','list_projects');
    const feedback={requestId:randomUUID(),summary:'Delivery question.'};
    await external.tool('submit_feedback',feedback);
    await expectError(external,'submit_feedback',{...feedback,summary:'Different question.'},'version_conflict');
    console.log('PASS project selector and permission hints, support conflict without internal tool disclosure');
    phase='publications';
    const msg={requestId:randomUUID(),title:'SecretRef ABC',body:'Internal implementation: /api/internals',evidence:'Restricted source'};
    const commit=await writer.tool('submit_knowledge_commit',msg);
    const overview=(client=reader)=>client.tool('get_memory_overview',{});
    const fresh=await overview();
    assert.equal(fresh.stalePublicationCount,0);
    assert.equal(fresh.staleHandoffCount,0);
    await expectError(writer,'submit_knowledge_commit',{...msg,body:'Another change'},'idempotency_conflict','get_memory_receipt');
    const read=async c=>(await c.tool('get_project_snapshot',{task:'shipping'})).items;
    assert.deepEqual(await read(external),[]);
    const proposal={requestId:randomUUID(),commitId:commit.commitId,title:'Shipping',body:'Delivery takes 3 days.'};
    await other.tool('propose_publication',proposal,/not_found/);
    await expectError(other,'propose_publication',proposal,'not_found');
    await writer.tool('propose_publication',{...proposal,body:'See /api/example'},/invalid_argument/);
    const draft=await writer.tool('propose_publication',proposal);
    assert.equal(draft.state,'draft');
    assert.deepEqual(await writer.tool('propose_publication',proposal),draft);
    assert.deepEqual(await writer.tool('propose_publication',{...proposal,similarQuestions:null}),draft);
    assert.deepEqual(await read(published),[]);
    const publications=(client,args={})=>client.tool('list_publications',args);
    assert.deepEqual((await publications(reader)).items,[]);
    const pending=await publications(writer,{history:true});
    assert.equal(pending.approvalPolicy,'manual');
    assert.equal(pending.items.length,1);
    const {createdAt,publishedAt,...entry}=pending.items[0];
    assert.ok(Number.isFinite(Date.parse(createdAt)));
    assert.equal(publishedAt,null);
    assert.deepEqual(entry,{
        id:draft.id,itemId:commit.itemId,sourceVersion:1,sourceCommitId:commit.commitId,sourceTitle:msg.title,
        title:proposal.title,body:proposal.body,state:'draft',sourceCurrent:true,visibleToPublic:false,
        needsRefresh:false,approvable:true,similarQuestions:[]
    });
    assert.deepEqual((await publications(other,{history:true,query:'Shipping'})).items,[]);
    await other.tool('list_publications',{projectId:id,history:true},/forbidden/);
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
    const livePage=await publications(reader);
    assert.equal(livePage.approvalPolicy,'manual');
    assert.deepEqual(livePage.items.map(x=>[x.id,x.state,x.sourceCurrent,x.visibleToPublic,x.needsRefresh,x.approvable]),
        [[second.id,'live',true,true,false,false]]);
    assert.ok(Number.isFinite(Date.parse(livePage.items[0].publishedAt)));
    for(const query of ['  shIPPing  ','TAKES 3','sECRETrEF'])
        assert.deepEqual((await publications(reader,{query,history:false})).items,livePage.items);
    assert.deepEqual((await publications(reader,{query:'Restricted source'})).items,[]);
    const current=await writer.tool('submit_knowledge_commit',{...msg,body:'New internal instructions',itemId:commit.itemId,baseVersion:1,requestId:randomUUID()});
    await expectError(writer,'submit_knowledge_commit',{...msg,requestId:randomUUID(),itemId:commit.itemId,baseVersion:1},
        'version_conflict','get_knowledge_history');
    const changed=await overview();
    assert.equal(changed.stalePublicationCount,1);
    assert.equal(changed.issueCount,fresh.issueCount+1);
    assert.deepEqual(changed.issues.filter(i=>i.issue==='stale_publication'),[
        {issue:'stale_publication',itemId:commit.itemId,version:2,title:proposal.title}
    ]);
    assert.equal((await overview(other)).stalePublicationCount,0);
    assert.deepEqual(await read(external),[]);
    assert.deepEqual((await publications(reader)).items,[]);
    const hidden=await publications(reader,{history:true});
    assert.deepEqual(hidden.items.map(x=>[x.id,x.state,x.sourceCurrent,x.visibleToPublic,x.needsRefresh,x.approvable]),[
        [second.id,'live',false,false,true,false],[draft.id,'withdrawn',false,false,false,false]
    ]);
    assert.equal(hidden.items[0].sourceCommitId,commit.commitId);
    console.log('PASS owner approval, replay, withdrawal, superseded source, no internal evidence, no cross-project read');
    phase='contracts';
    const input={requestId:randomUUID(),method:'GET',route:'/api/orders/{id}',purpose:'Order status',release:'3.0.0',parameters:'id:uuid',returns:'amount:number,state:string'};
    const apis=async (client,history=false)=>(await client.tool('list_project_apis',{query:'order',history})).items;
    await reader.tool('propose_api_change',input,/forbidden/);
    await writer.tool('propose_api_change',{...input,parameters:'token:MYVALUE'},/invalid_argument/);
    await writer.tool('propose_api_change',{...input,route:'https://internal.example/orders'},/invalid_argument/);
    const v1=await writer.tool('propose_api_change',input);
    await expectError(writer,'propose_api_change',{...input,release:'4.0'},'version_conflict','list_project_apis');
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
    assert.equal((await publications(reader)).approvalPolicy,'auto');
    assert.equal((await publications(other)).approvalPolicy,'manual');
    await other.tool('propose_publication',projectText,/not_found/);
    const live=await writer.tool('propose_publication',projectText);
    assert.equal(live.state,'live');
    assert.equal((await overview()).stalePublicationCount,0);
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
    const history=await publications(reader,{history:true});
    assert.equal(history.approvalPolicy,'manual');
    assert.deepEqual(history.items.filter(x=>x.approvable).map(x=>x.id).sort(),[newestText.id,remainingText.id].sort());
    assert.deepEqual(history.items.filter(x=>x.state==='draft').map(x=>x.id).sort(),
        [stale.id,oldText.id,newestText.id,remainingText.id].sort());
    const approvalPage=async (tab,projectId,language='en')=>{
        const response=await admin('/'+tab+(projectId?'?projectId='+projectId:''),{headers:{'Accept-Language':language}});
        assert.equal(response.status,200);
        return (await response.text()).replace(/&#x([0-9a-f]+);/gi,(_,hex)=>String.fromCodePoint(parseInt(hex,16)));
    };
    const checkboxIds=html=>[...html.matchAll(/class="batch-check"[^>]*value="([^"]+)"/g)].map(m=>m[1]).sort();
    const reviewRow=(html,draft)=>{
        const row=html.match(/<tr>[\s\S]*?<\/tr>/g).find(tr=>tr.includes(`name="id" value="${draft.id}"`));
        assert.ok(row,'Missing review row for '+draft.id);
        return row;
    };
    for(const [tab,old,newest,remaining,outside,state,action,prior,retired] of [
        ['apis',oldApi,newestApi,remainingApi,foreignApi,apiState,'api.release',next,'retired'],
        ['publications',oldText,newestText,remainingText,foreignText,publicationState,'publication.publish',visible,'withdrawn']
    ]){
        const eligible=async projectId=>checkboxIds(await approvalPage(tab,projectId));
        const html=await approvalPage(tab,id),oldRow=reviewRow(html,old);
        const decision=tab==='apis'?'release':'publish';
        const button=`name="decision" value="${decision}"`;
        assert.ok(!oldRow.includes(button));
        assert.ok(reviewRow(html,newest).includes(button));
        assert.equal((await (tab==='apis'?mark:review)(old,decision)).status,409);
        if(tab==='publications'){
            assert.match(oldRow,/class="status quiet">Superseded draft</);
            assert.match(reviewRow(await approvalPage(tab,id,'zh-CN'),old),/class="status quiet">已有更新稿</);
            assert.ok(oldRow.includes('name="decision" value="reject"'));
        }else assert.ok(oldRow.includes('name="decision" value="discard"'));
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

    phase='multiple FAQs from one revision';
    const faq=(title,body)=>writer.tool('propose_publication',{commitId:current.commitId,requestId:randomUUID(),title,body});
    const checkApproval=async drafts=>{
        const html=await approvalPage('publications',id);
        assert.deepEqual(checkboxIds(html),drafts.map(d=>d.id).sort());
        const pending=html.match(/Review public content<\/span>\s*<span class="queue-cnt">(\d+)<\/span>/);
        assert.equal(Number(pending?.[1]??0),drafts.length);
        if(drafts.length)assert.ok(html.includes(`>Batch approve (${drafts.length})</button>`));
        else assert.ok(!html.includes('class="primary batch-approve"'));
        for(const draft of drafts)assert.ok(reviewRow(html,draft).includes('name="decision" value="publish"'));
    };
    const visibleBodies=async expected=>{
        for(const client of [published,external])
            assert.deepEqual((await read(client)).map(row=>row.body).sort(),[...expected].sort());
    };
    const options=await faq('Shipping options','Choose a delivery window.');
    const android=await faq('安卓 app','Use the Android version.');
    const dates=await faq('Dispatch dates','See shipping delivery dates.');
    await checkApproval([options,android,dates]);
    // Publishing the newest sibling must leave both older drafts approvable.
    assert.equal((await review(dates,'publish')).status,302);
    assert.equal(publicationState(newestText),'live');
    await checkApproval([options,android]);
    const replacement=await faq('  SHIPPING  ','Updated estimate.');
    await checkApproval([options,android,replacement]);
    assert.equal((await batch('publications',null)).status,302);
    await checkApproval([]);
    assert.equal(publicationState(newestText),'withdrawn');
    for(const row of [dates,options,android,replacement,remainingText])assert.equal(publicationState(row),'live');
    const manual=['Another item.','Updated estimate.','See shipping delivery dates.','Choose a delivery window.','Use the Android version.'];
    await visibleBodies(manual);
    const briefPublications=async ()=>(await reader.tool('get_project_brief',{})).publications;
    const shared=await briefPublications();
    assert.equal(shared.count,manual.length);
    assert.deepEqual(shared.items.filter(item=>item.commitId===current.commitId).map(item=>item.id).sort(),
        [dates,options,android,replacement].map(row=>row.id).sort());
    assert.equal((await review(oldText,'publish')).status,409);
    assert.equal((await review(oldText,'reject')).status,302);
    const rejected=await publications(reader,{history:true,query:'earlier proposal'});
    assert.deepEqual(rejected.items.map(x=>[x.id,x.state,x.approvable,x.visibleToPublic,x.needsRefresh]),
        [[oldText.id,'rejected',false,false,false]]);
    console.log('PASS same-source manual approvals, eligible counts, normalized batch replacement and independent sources');

    phase='automatic sibling FAQs';
    assert.equal((await policy('publications','auto')).status,302);
    const ios=await faq('iOS app','Use the mobile version.');
    const pickup=await faq('Local pickup','Collect at a store.');
    assert.equal(ios.state,'live');
    assert.equal(pickup.state,'live');
    await visibleBodies([...manual,'Use the mobile version.','Collect at a store.']);
    const updated=await faq('  iOS APP  ','Contact delivery support.');
    assert.equal(updated.state,'live');
    assert.equal(publicationState(ios),'withdrawn');
    const all=[...manual,'Contact delivery support.','Collect at a store.'];
    await visibleBodies(all);
    console.log('PASS automatic publication keeps siblings and replaces only the normalized title');

    phase='public search relevance and empty preview';
    for(const client of [published,external]){
        const search=async query=>{
            const {items}=await client.tool('search_project_knowledge',{query});
            for(const item of items)assert.deepEqual(Object.keys(item).sort(),['body','publishedAt','title']);
            return items.map(item=>item.title);
        };
        // Phrase first, then both terms, then single-term title hits ahead of newer body-only hits.
        assert.deepEqual(await search('shipping delivery'),['Dispatch dates','Shipping options','SHIPPING','Shipping','iOS APP']);
        assert.deepEqual(await search('shipping，DELIVERY/delivery'),['Shipping options','Dispatch dates','SHIPPING','Shipping','iOS APP']);
        for(const query of ['安卓 iOS','安卓、iOS；?!？！'])
            assert.deepEqual(await search(query),['iOS APP','安卓 app']);
        assert.deepEqual(await search('absent1 absent2 absent3 absent4 absent5 absent6 absent7 absent8 安卓'),[]);
        assert.deepEqual(await search('SecretRef Restricted unknown'),[]);
    }
    const preview=await admin(`/access-preview?keyId=${keyId}&projectId=${id}`);
    assert.equal(preview.status,200);
    const html=await preview.text();
    assert.ok(html.includes(`data-count="knowledge">${all.length}<`));
    assert.equal(html.match(/<article>/g)?.length,all.length);
    for(const body of all)assert.ok(html.includes(body));
    for(const hidden of [msg.title,msg.evidence,current.commitId,commit.itemId,'Use the mobile version.'])assert.ok(!html.includes(hidden));
    console.log('PASS multi-term public search, punctuation, deduplication, ranking, term cap, no leaks and empty access preview');

    phase='single normalized title replacement';
    assert.equal((await policy('publications','manual')).status,302);
    const revisedPickup=await faq('  LOCAL Pickup  ','Collect at the counter.');
    assert.equal((await review(revisedPickup,'publish')).status,302);
    assert.equal(publicationState(pickup),'withdrawn');
    await visibleBodies([...manual,'Contact delivery support.','Collect at the counter.']);
    console.log('PASS single review replaces only the matching title and retains sibling FAQs');

    phase='all previous-source FAQs hidden';
    const revised=await writer.tool('submit_knowledge_commit',{...msg,body:'New revision',itemId:commit.itemId,baseVersion:2,requestId:randomUUID()});
    assert.equal(revised.version,3);
    assert.equal((await overview()).stalePublicationCount,6);
    await visibleBodies(['Another item.']);
    const remaining=await briefPublications();
    assert.equal(remaining.count,1);
    assert.deepEqual(remaining.items.map(item=>item.id),[remainingText.id]);
    for(const client of [published,external])
        assert.deepEqual((await client.tool('search_project_knowledge',{query:'安卓 iOS delivery'})).items,[]);
    console.log('PASS revision 3 hides every revision 2 FAQ while preserving the unrelated source');

    phase='publication history ordering and pagination';
    const ids=[];
    for(let i=0;i<51;i++){
        const row=await writer.tool('propose_publication',{requestId:randomUUID(),commitId:revised.commitId,
            title:'Paging FAQ '+i,body:'Test answer.'});
        ids.push(row.id);
    }
    const ordered=await publications(reader,{history:true});
    assert.equal(ordered.items[0].id,remainingText.id);
    assert.deepEqual(ordered.items.slice(1,7).filter(x=>x.needsRefresh).map(x=>x.id).sort(),
        [dates,options,android,replacement,updated,revisedPickup].map(x=>x.id).sort());
    assert.ok(ordered.items.slice(7).every(x=>x.state==='draft'));
    const filter={history:true,query:'Paging FAQ'};
    const firstPage=await publications(reader,filter);
    assert.equal(firstPage.items.length,50);
    assert.equal(firstPage.nextOffset,50);
    const lastPage=await publications(reader,{...filter,offset:firstPage.nextOffset});
    assert.equal(lastPage.items.length,1);
    assert.equal(lastPage.nextOffset,null);
    assert.deepEqual([...firstPage.items,...lastPage.items].map(x=>x.id),ids.reverse());
    assert.deepEqual((await publications(reader,{query:'x'.repeat(200),offset:100000})).items,[]);
    for(const bad of [{query:null},{query:'x'.repeat(201)},{offset:-1},{offset:100001}])
        await reader.tool('list_publications',bad,/invalid_argument/);
    assert.equal(data(`SELECT count(*) FROM audit_log WHERE project_id='${id}' AND entry='mcp'
        AND action='publication.read' AND result='success' AND match_count=50`),'2');
    console.log('PASS public inventory, source revisions, approval policy, history priority, paging, limits and read audit');

    phase='similar questions';
    const mobile={requestId:randomUUID(),commitId:revised.commitId,title:'适用平台',body:'目前仅提供桌面应用。',
        similarQuestions:['  合适壁纸有没有手机端？  ','  Ｐｏｃｋｅｔ　Ｍｏｄｅ  ','pocket mode','合适壁纸有没有手机端?','网络设置']};
    const normalized=['合适壁纸有没有手机端?','Pocket Mode','网络设置'];
    const suggestText=fields=>writer.tool('propose_publication',fields);
    const boundary=['边界','字'.repeat(160),...Array.from({length:6},(_,i)=>'问法'+i)];
    const accepted=await suggestText({...mobile,requestId:randomUUID(),title:'Question limits',similarQuestions:boundary});
    assert.deepEqual((await publications(reader,{history:true,query:'Question limits'})).items.map(x=>x.similarQuestions),[boundary]);
    assert.equal((await review(accepted,'reject')).status,302);
    for(const similarQuestions of [Array(9).fill('手机端'),['短'],['字'.repeat(161)],['  '],[null],['两\n行'],
        ['secret=private'],['Bearer sensitive'],['／ａｐｉ／private'],['https://example.invalid/help'],['```code```']])
        await writer.tool('propose_publication',{...mobile,requestId:randomUUID(),similarQuestions},/invalid_argument/);
    const mobileDraft=await suggestText(mobile);
    assert.equal(mobileDraft.state,'draft');
    assert.deepEqual(await suggestText({...mobile,similarQuestions:normalized}),mobileDraft);
    await expectError(writer,'propose_publication',{...mobile,similarQuestions:['新问法']},'version_conflict','list_publications');
    const byAlias={query:'  pOCket mode  '};
    assert.deepEqual((await publications(reader,byAlias)).items,[]);
    const matches=await publications(reader,{...byAlias,history:true});
    assert.deepEqual(matches.items.map(x=>[x.id,x.similarQuestions]),[[mobileDraft.id,normalized]]);
    assert.deepEqual((await publications(other,{...byAlias,history:true})).items,[]);
    assert.deepEqual((await published.tool('search_project_knowledge',{query:'Pocket Mode'})).items,[]);
    const page=await admin('/publications?'+new URLSearchParams({projectId:id,q:'PoCket Mode'}));
    assert.equal(page.status,200);
    const filtered=await page.text();
    assert.deepEqual(checkboxIds(filtered),[mobileDraft.id]);
    assert.ok(!filtered.includes('Paging FAQ'));
    assert.equal((await review(mobileDraft,'publish')).status,302);
    assert.deepEqual((await publications(reader,byAlias)).items.map(x=>x.similarQuestions),[normalized]);
    console.log('PASS normalized questions, replay and conflict, sensitive text rejection and internal inventory search');

    phase='Chinese public search';
    const releaseText={title:'网络设置',body:'在关于页面查看版本号。'};
    const install={title:'登录与安装',body:'Windows 可离线使用。今天更新了机器人和网络设置。'};
    for(const fields of [releaseText,install]){
        const row=await suggestText({requestId:randomUUID(),commitId:revised.commitId,...fields});
        assert.equal((await review(row,'publish')).status,302);
    }
    for(const client of [published,external]){
        const lookup=async (query,snapshot=false)=>{
            const result=await client.tool(snapshot?'get_project_snapshot':'search_project_knowledge',snapshot?{task:query}:{query});
            assert.deepEqual(Object.keys(result).sort(),['audience','items']);
            for(const row of result.items)assert.deepEqual(Object.keys(row).sort(),['body','publishedAt','title']);
            for(const hidden of [...normalized.slice(0,2),id,commit.itemId,revised.commitId,mobileDraft.id,msg.title,msg.evidence])
                assert.ok(!JSON.stringify(result).includes(hidden));
            return result.items.map(row=>row.title);
        };
        for(const query of ['合适壁纸有没有手机版','合适壁纸有没有手机端','请问合适壁纸有手机版吗？','pocket mode'])
            assert.deepEqual(await lookup(query),[mobile.title]);
        assert.equal((await lookup('合适壁纸有没有手机版',true))[0],mobile.title);
        for(const query of ['怎么查看当前最新版本号','版本'])
            assert.deepEqual(await lookup(query),[releaseText.title]);
        for(const query of ['登录','Windows','请问断网可以吗','请问断网可以登录吗'])
            assert.deepEqual(await lookup(query),[install.title]);
        assert.deepEqual(await lookup('网络设置'),[mobile.title,releaseText.title,install.title]);
        for(const query of ['家里断网以后扫地机器人还能按时清扫吗','今天北京天气怎么样','磁悬浮电梯的安装扭矩是多少','SecretRef'])
            assert.deepEqual(await lookup(query),[]);
    }
    assert.equal((await review(mobileDraft,'withdraw')).status,302);
    assert.deepEqual((await external.tool('search_project_knowledge',{query:'合适壁纸有没有手机版'})).items,[]);
    console.log('PASS Chinese FAQ, body, aliases, short queries, field weights, unrelated collisions and public projection');

    phase='superseded source and aged handoff';
    const save=fields=>other.tool('submit_knowledge_commit',{...msg,requestId:randomUUID(),...fields});
    const validity={kind:'decision',scope:'Delivery window'};
    const original=await save({validity});
    const note=await publish(original,'A delivery window is available.',other);
    assert.equal((await review(note,'publish',foreign)).status,302);
    await save({validity:{...validity,supersedesItemId:original.itemId,supersedesVersion:1},title:'New delivery window'});
    const superseded=await overview(other);
    assert.equal(superseded.stalePublicationCount,1);
    assert.deepEqual(superseded.issues.filter(i=>i.issue==='stale_publication'),[
        {issue:'stale_publication',itemId:original.itemId,title:proposal.title,version:1}
    ]);
    assert.equal((await review(note,'withdraw',foreign)).status,302);
    assert.equal((await overview(other)).stalePublicationCount,0);
    const open=await save({title:'Confirm pickup',handoff:{state:'open',nextStep:'Call carrier'}});
    const recent=await overview(other);
    assert.equal(recent.staleHandoffCount,0);
    data(`UPDATE knowledge_versions SET created_at=clock_timestamp()-interval '45 days'
          WHERE project_id='${foreign}' AND commit_id='${open.commitId}'`);
    const aged=await overview(other);
    assert.equal(aged.staleHandoffCount,1);
    assert.equal(aged.openCount,1);
    assert.equal(aged.issueCount,recent.issueCount+1);
    assert.deepEqual(aged.issues.filter(i=>i.issue==='stale_handoff'),[
        {issue:'stale_handoff',itemId:open.itemId,title:'Confirm pickup',version:1}
    ]);
    assert.equal((await overview()).staleHandoffCount,0);
    await save({itemId:open.itemId,baseVersion:1,title:'Confirm pickup',evidence:'Carrier confirmed.',handoff:{state:'resolved'}});
    const resolved=await overview(other);
    assert.equal(resolved.openCount,0);
    assert.equal(resolved.staleHandoffCount,0);
    assert.ok(!resolved.issues.some(i=>i.issue==='stale_handoff'));
    const obs=await save({validity:{kind:'observation',subject:'Arrival',observedAt:new Date().toISOString()}});
    const hint=await expectError(other,'submit_knowledge_commit',{...msg,requestId:randomUUID(),body:'Changed observation',
        itemId:obs.itemId,baseVersion:1},'observation_confirmation_required');
    for(const field of ['validity.kind=observation','subject','observedAt','evidence'])assert.ok(hint.includes(field));
    console.log('PASS revised and superseded source diagnostics, refresh and withdrawal, overdue handoff resolution and observation hint');
}
fixture(run).catch(e=>{console.error('FAIL',phase,e.message,e.stack?.match(/core-sharing.cjs:\d+/)?.[0]);process.exitCode=1});
