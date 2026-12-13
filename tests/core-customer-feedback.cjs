// node tests/core-customer-feedback.cjs <published Core DLL>
// The temporary connector, opaque customer proofs and synthetic tickets never
// leave this fixture. Keep error reports free of HTTP headers and response data.
'use strict';
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');
const customerHeader='X-Nodicarta-Customer',receiptHeader='X-Nodicarta-Receipt';
const secret=prefix=>prefix+randomBytes(32).toString('hex').toUpperCase();
let phase='setup';

async function run({origin,admin,submitForm,data}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const csrf=(await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    const post=(path,fields,grants=[])=>{
        const body=new URLSearchParams({...fields,__RequestVerificationToken:csrf});
        for(const [id,mode] of grants) {
            body.append('projectIds',id);
            body.append('accessModes',mode);
        }
        return admin(path,{method:'POST',body});
    };
    const grantUrl='/connectors?handler=';
    const key=async response=>{
        assert.equal(response.status,200);
        const token=(await response.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
        assert.ok(token);
        return token;
    };
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    }
    const p=await project('Example store'),q=await project('Another store');
    async function issue(name,grants) {
        const requestId=randomUUID();
        const token=await key(await post(grantUrl+'Create',{name,requestId},grants));
        const keyId=data("SELECT id FROM connector_keys WHERE request_id='"+requestId+"'");
        return {token,keyId};
    }
    const shared=await issue('Support',[[p,'support'],[q,'support']]);
    const other=await issue('Other support',[[p,'support']]);
    const writer=await issue('Analyst',[[p,'readWrite']]);
    const dev=remote(origin,writer.token);
    const alpha=secret('ncu_'),beta=secret('ncu_'),legacy=secret('ncf_');
    const client=(subject,store=p,token=shared.token)=>remote(origin,token,
        {'X-Nodicarta-Project':store,...(subject?{[customerHeader]:subject}:{})});
    const a=client(alpha),b=client(beta),anon=client(null),newSession=client(alpha);
    const wrongProject=client(alpha,q),wrongGrant=client(alpha,p,other.token);
    const old=remote(origin,shared.token,{'X-Nodicarta-Project':p,[receiptHeader]:legacy});
    const tools=async c=>(await c.rpc('tools/list',{})).tools;
    const names=async c=>(await tools(c)).map(t=>t.name).filter(n=>n.includes('feedback')).sort();
    const mine='list_my_feedback',status='get_feedback_status',confirm='confirm_feedback_result',submit='submit_feedback';
    const requestId=randomUUID(), input={requestId,summary:'Small order has no pickup option'};
    const list=(c,options={})=>c.tool(mine,options);
    const read=(c,feedbackId)=>c.tool(status,{feedbackId});

    phase='transport';
    assert.deepEqual(await names(a),[confirm,status,mine,submit]);
    assert.deepEqual(await names(old),[confirm,status]);
    assert.deepEqual(await names(anon),[submit]);
    assert.ok(!/receiptSecret|customerDigest|customerId|ncu_|ncf_/.test(JSON.stringify(await tools(a))));
    for(const headers of [
        {[customerHeader]:'customer-a'}, {[customerHeader]:alpha.toLowerCase()},
        {[customerHeader]:legacy}, {[customerHeader]:alpha+','+beta}, {[receiptHeader]:alpha},
        {[customerHeader]:alpha,[receiptHeader]:legacy}
    ]) assert.equal((await anon.request('tools/list',{},headers)).status,403);
    assert.equal((await dev.request('tools/list',{}, {[customerHeader]:alpha})).status,403);
    for(const client of [anon,old,dev]) await client.tool(mine,{},/forbidden/);
    await old.tool(submit,input,/forbidden/);
    await a.tool('get_feedback_detail',{feedbackId:randomUUID()},/forbidden/);
    await a.tool('get_project_brief',{},/forbidden/);
    for(const args of [{customerId:'another customer'},{receiptSecret:'example'},{customerDigest:'other'}])
        await a.tool(mine,args,/invalid_argument/);
    await a.tool(submit,{...input,customerId:'another customer'},/invalid_argument/);
    await a.tool(submit,{...input,summary:alpha},/invalid_argument/);
    console.log('PASS trusted, legacy and submit-only tools; ambiguous proofs, chat identities and raw credentials refused');

    phase='same key and same request';
    const [one,two]=await Promise.all([a,b].map(c=>c.tool(submit,input)));
    assert.notEqual(one.feedbackId,two.feedbackId);
    for(const t of [one,two]) assert.deepEqual(Object.keys(t).sort(),['feedbackId','received','replay']);
    const id=one.feedbackId, second=two.feedbackId;
    assert.deepEqual(await newSession.tool(submit,input),{...one,replay:true});
    await b.tool(submit,{...input,summary:'Different issue'},/version_conflict/);
    const noSubject=await anon.tool(submit,input);
    assert.ok(noSubject.feedbackId!==id && noSubject.feedbackId!==second);
    assert.deepEqual(await anon.tool(submit,input),{received:true,replay:true});
    await anon.tool(status,{feedbackId:id},/forbidden/);
    await a.tool(status,{feedbackId:noSubject.feedbackId},/not_found/);
    assert.deepEqual((await list(newSession)).items.map(t=>t.feedbackId),[id]);
    assert.deepEqual((await list(b)).items.map(t=>t.feedbackId),[second]);
    for(const c of [b,wrongProject,wrongGrant,old]) {
        await c.tool(status,{feedbackId:id},/not_found/);
        await c.tool(confirm,{feedbackId:id,requestId,resolved:true,baseVersion:1},/not_found/);
    }
    await a.tool(status,{feedbackId:second},/not_found/);
    await a.tool(status,{feedbackId:randomUUID()},/not_found/);
    for(const c of [wrongProject,wrongGrant]) {
        assert.deepEqual((await list(c)).items,[]);
        assert.notEqual((await c.tool(submit,input)).feedbackId,id);
    }
    const multi=remote(origin,shared.token,{[customerHeader]:alpha});
    await multi.tool(mine,{},/invalid_argument/);
    assert.deepEqual((await list(multi,{projectId:p})).items.map(t=>t.feedbackId),[id]);
    await multi.tool(status,{projectId:q,feedbackId:id},/not_found/);
    console.log('PASS concurrent identical requests, loss recovery, anonymous boundary, same-key customer, connector and project isolation');

    phase='customer decision';
    async function publish(feedbackId,version,reply) {
        await dev.tool('claim_feedback',{feedbackId,baseVersion:version,requestId:randomUUID()});
        await dev.tool('submit_feedback_analysis',{feedbackId,baseVersion:version+1,requestId:randomUUID(),
            analysis:'Restricted warehouse note',suggestedReply:'Unreviewed instructions'});
        assert.equal((await post('/feedback?handler=Review',{feedbackId,projectId:p,version:version+2,decision:'publish',reply})).status,302);
    }
    const answerA='Select the north counter.',answerB='Pick up at the south desk.';
    await publish(id,1,answerA);
    await publish(second,1,answerB);
    const firstPage=await list(newSession);
    assert.ok(firstPage.untrustedInput);
    assert.equal(firstPage.items[0].summary,input.summary);
    assert.equal(firstPage.items[0].reply,answerA);
    assert.deepEqual(Object.keys(firstPage.items[0]).sort(),['createdAt','feedbackId','reply','state','summary','version']);
    assert.ok(!/Restricted|Unreviewed|south desk/.test(JSON.stringify(firstPage)));
    assert.ok(!JSON.stringify(await list(b)).includes(answerA));
    const reopen={feedbackId:id,baseVersion:4,resolved:false,requestId};
    for (const resolved of [true,false]) await b.tool(confirm,{...reopen,resolved},/not_found/);
    assert.equal((await read(a,id)).version,4);
    const results=await Promise.all([newSession,a].map(c=>c.tool(confirm,reopen)));
    assert.deepEqual(results.map(i=>i.replay).sort(),[false,true]);
    assert.equal((await read(a,id)).state,'reopened');
    assert.ok(!JSON.stringify(await list(a)).includes(answerA));
    await a.tool(confirm,{...reopen,resolved:true},/version_conflict/);
    await a.tool(confirm,{...reopen,requestId:randomUUID()},/version_conflict/);
    await publish(id,5,'Revised collection instructions.');
    const close={...reopen,baseVersion:8,resolved:true};
    await b.tool(confirm,close,/not_found/);
    await a.tool(confirm,{...close,baseVersion:4},/version_conflict/);
    assert.equal((await newSession.tool(confirm,close)).state,'resolved');
    assert.equal((await a.tool(confirm,close)).replay,true);
    assert.equal((await read(b,second)).state,'answered');
    assert.equal((await b.tool(confirm,{...reopen,feedbackId:second,resolved:true})).state,'resolved');
    assert.equal(data("SELECT count(*) FROM feedback_events WHERE ticket_id='"+id+"' AND request_id='"+requestId+"'"),'3');
    assert.equal(data("SELECT count(*) FROM audit_log WHERE object_id='"+id+"' AND request_id='"+requestId+"' AND action IN ('feedback.submit','feedback.confirm') AND result='success'"),'3');
    console.log('PASS two private replies, replayed submission UUID on reopen and close, duplicate, stale and foreign confirmations');

    phase='paging and metadata';
    for(let i=0;i<20;i++) await a.tool(submit,{requestId:randomUUID(),summary:'Personal A report '+i});
    const first=await list(a),next=await list(a,{page:2});
    assert.ok(first.hasMore && !next.hasMore);
    assert.equal(new Set([...first.items,...next.items].map(t=>t.feedbackId)).size,21);
    assert.equal((await list(b)).items.length,1);
    assert.deepEqual((await list(b,{page:2})).items,[]);
    await a.tool(mine,{page:0},/invalid_argument/);
    assert.equal(data('SELECT count(DISTINCT customer_digest) FROM feedback_tickets'),'4');
    assert.equal(data('SELECT count(*) FROM feedback_tickets WHERE receipt_digest IS NOT NULL'),'0');
    for(const table of ['feedback_tickets','feedback_events','audit_log']) {
        const rows=data('SELECT to_jsonb(r)::text FROM '+table+' r');
        for(const value of [alpha,beta,legacy,shared.token]) {
            assert.ok(!rows.includes(value));
            assert.ok(!rows.includes(createHash('sha256').update(value).digest('hex')));
        }
        if(table==='audit_log') assert.ok(!rows.includes(input.summary) && !rows.includes(answerA));
    }
    console.log('PASS isolated paging and scoped digests; proofs, raw digests, replies and summaries absent from activity');

    phase='rotation and revocation';
    const rotated=await key(await post(grantUrl+'Rotate',{keyId:shared.keyId,keyVersion:1}));
    assert.equal((await a.request('tools/list',{})).status,401);
    const afterA=client(alpha,p,rotated),afterB=client(beta,p,rotated);
    assert.equal((await read(afterA,id)).state,'resolved');
    await afterB.tool(status,{feedbackId:id},/not_found/);
    assert.equal((await post(grantUrl+'Revoke',{connectorId:shared.keyId})).status,302);
    for(const c of [afterA,afterB]) assert.equal((await c.request('tools/list',{})).status,401);
    console.log('PASS key rotation preserves reporter scope and revocation stops both customers');
}

module.exports=run;
if(require.main===module) fixture(run).catch(error=>{
    const line=error.stack?.match(/core-customer-feedback\.cjs:(\d+)/)?.[1];
    console.error('FAIL '+phase+(line?' line '+line:'')+' '+(error.code||error.name));
    process.exitCode=1;
});
