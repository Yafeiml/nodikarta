// node tests/core-feedback-groups.cjs path/to/ProjectHub.Core.dll
// The loopback fixture provisions an isolated PostgreSQL database and owner.
'use strict';
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const customer='ncu_'+randomBytes(32).toString('hex').toUpperCase();
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');

let phase='setup';
async function run({origin,admin,submitForm,data}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{requestId,name});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    }
    const a=await project('Membership'),b=await project('Unrelated');
    const csrf=(await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    const post=(url,fields)=>admin(url,{method:'POST',body:new URLSearchParams({__RequestVerificationToken:csrf,...fields})});
    async function key(name,mode,projectId=a) {
        const response=await post('/connectors?handler=Create',
            {requestId:randomUUID(),name,projectIds:projectId,accessModes:mode});
        assert.equal(response.status,200);
        const token=(await response.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
        assert.ok(token,'missing test connector');
        return remote(origin,token,mode==='support'?{'X-Nodicarta-Customer':customer}:{});
    }
    const dev=await key('Engineering','readWrite'),otherDev=await key('Other team','readWrite',b);
    const support=await key('Chat','support'),channel=await key('Mail','support'),foreign=await key('Other chat','support',b);
    const reader=await key('Observer','readOnly'),pub=await key('Public','published');
    const groups='list_feedback_groups';
    const queue=(options={},client=dev)=>client.tool('list_feedback',options);
    const list=(client=dev,page=1)=>client.tool(groups,{page});
    const submit=(client,summary,requestId=randomUUID())=>client.tool('submit_feedback',{requestId,summary});
    const names=async client=>(await client.rpc('tools/list',{})).tools.map(t=>t.name);
    const page=async url=>{
        const response=await admin(url);
        assert.equal(response.status,200);
        return response.text();
    };
    phase='project and customer boundaries';
    for(const client of [reader,support,pub]){
        assert.ok(!(await names(client)).includes(groups));
        await client.tool(groups,{},/forbidden/);
    }
    assert.ok((await names(dev)).includes(groups));
    await dev.tool(groups,{page:0},/invalid_argument/);
    assert.deepEqual((await list()).items,[]);
    const summary='Cannot restore membership after a device change in version 3.0';
    const near=summary+' on Windows';
    const requestId=randomUUID();
    const first=await submit(support,summary,requestId);
    const replay=await submit(support,summary,requestId);
    assert.ok(replay.replay);
    const second=await submit(channel,summary.toLowerCase().replace('restore','RESTORE   ')+'。');
    const prior=await submit(support,summary);
    await submit(support,near);
    await submit(support,summary.replace('3.0','3.1'));
    await submit(foreign,summary);
    await submit(foreign,summary+' on Linux');
    data("UPDATE feedback_tickets SET created_at=now()-interval '10 days' WHERE id='"+prior.feedbackId+"'");
    const all=await list();
    assert.equal(all.untrustedInput,true);
    assert.equal(all.items.length,3);
    assert.equal(all.items[0].reports,3);
    const group=all.items[0].groupId;
    const bucket=async()=> (await list()).items.find(g=>g.groupId===group);
    assert.deepEqual(all.items[0].suggestions.map(x=>x.summary),[near]);
    assert.deepEqual([all.items[0].last7Days,all.items[0].previous7Days,all.items[0].open],[2,1,3]);
    assert.equal((await list(otherDev)).items.length,2);
    const reports=await queue({groupId:group});
    assert.deepEqual(reports.items.map(x=>x.feedbackId).sort(),[first,second,prior].map(x=>x.feedbackId).sort());
    assert.equal((await queue({groupId:group},otherDev)).items.length,0);
    const groupPage='/feedback?projectId='+a+'&view=groups';
    const html=await page(groupPage);
    assert.ok(html.includes(group) && html.includes(near) && !html.includes('on Linux'));
    const within=await page('/feedback?projectId='+a+'&groupId='+group);
    assert.ok(within.includes(second.feedbackId) && !within.includes(near));
    assert.equal((await admin('/feedback?view=groups&groupId='+group)).status,400);
    console.log('PASS scoped exact groups and 7-day comparison, separate similar suggestions, retry deduplication and no cross-project visibility');

    phase='owner-only follow-up';
    const publish=async (record,baseVersion,reply)=>{
        const feedbackId=record.feedbackId;
        await dev.tool('claim_feedback',{feedbackId,requestId:randomUUID(),baseVersion});
        await dev.tool('submit_feedback_analysis',{feedbackId,baseVersion:baseVersion+1,
            requestId:randomUUID(),analysis:'Internal check, signed in after transition.'});
        const result=await post('/feedback?handler=Review',{projectId:a,feedbackId,version:baseVersion+2,decision:'publish',reply});
        assert.equal(result.status,302);
    };
    const followup=(version,fields={})=>post('/feedback?handler=FollowUp',{projectId:a,feedbackId:first.feedbackId,version,...fields});
    const pending=async()=> (await queue({state:'followup',groupId:group})).items.map(t=>t.feedbackId);
    const detail=()=>page('/feedback?projectId='+a+'&feedbackId='+first.feedbackId);
    const ticket={feedbackId:first.feedbackId};
    const status=()=>support.tool('get_feedback_status',ticket);
    const confirm=(version,resolved)=>support.tool('confirm_feedback_result',
        {...ticket,baseVersion:version,requestId:randomUUID(),resolved});
    const fields=()=>data("SELECT count(*) FROM audit_log WHERE action='feedback.followup' AND project_id='"+a+"' AND object_id='"+first.feedbackId+"'");
    assert.equal((await followup(1)).status,409);
    await publish(first,1,'Use the account that purchased this membership.');
    await publish(second,1,'Check that you used the original account.');
    assert.deepEqual(await pending(),[first.feedbackId,second.feedbackId]);
    assert.equal((await bucket()).awaitingFollowUp,2);
    assert.ok((await detail()).includes('handler=FollowUp'));
    const before=await status();
    assert.equal((await followup(4,{__RequestVerificationToken:''})).status,400);
    assert.equal((await followup(4,{projectId:b})).status,404);
    assert.equal((await followup(3)).status,409);
    const repeated=await Promise.all([followup(4),followup(4)]);
    assert.ok(repeated.every(r=>r.status===302));
    assert.equal(fields(),'1');
    assert.deepEqual(await status(),before);
    assert.equal((await bucket()).awaitingFollowUp,1);
    assert.deepEqual(await pending(),[second.feedbackId]);
    const due=await page('/feedback?projectId='+a+'&state=followup');
    assert.ok(!due.includes(first.feedbackId)&&due.includes(second.feedbackId));
    assert.ok(!(await detail()).includes('handler=FollowUp'));
    const details=await dev.tool('get_feedback_detail',{feedbackId:first.feedbackId});
    assert.equal(details.events[0].contactedAt,details.ticket.contactedAt);
    assert.ok(details.ticket.contactedAt);
    console.log('PASS owner-only idempotent follow-up recorded against the exact reply, independent second report, customer version unchanged');

    phase='new reply and customer resolution';
    assert.equal((await confirm(4,false)).state,'reopened');
    assert.equal((await followup(4)).status,409);
    await publish(first,5,'Your membership can now be restored in Settings.');
    assert.deepEqual(await pending(),[second.feedbackId,first.feedbackId]);
    assert.equal((await followup(4)).status,409);
    assert.equal((await followup(8)).status,302);
    assert.equal(fields(),'2');
    assert.equal((await confirm(8,true)).state,'resolved');
    assert.equal((await followup(8)).status,409);
    assert.deepEqual(await pending(),[second.feedbackId]);
    assert.equal((await bucket()).open,2);
    assert.equal((await bucket()).reports,3);
    assert.equal(data("SELECT count(*) FROM knowledge_versions"),'0');
    assert.ok(!JSON.stringify(await list()).includes(customer));
    console.log('PASS fresh follow-up after reopening, stale form rejected, no automatic resolution or memory writes');

    phase='paging';
    for(let i=0;i<20;i++) await submit(support,'第二个测试版本遇到的页面加载问题 '+i);
    const firstPage=await list(),secondPage=await list(dev,2);
    assert.equal(firstPage.hasMore,true);
    assert.equal(secondPage.hasMore,false);
    assert.equal(new Set([...firstPage.items,...secondPage.items].map(g=>g.groupId)).size,23);
    assert.ok((await page(groupPage)).includes('number=2'));
    assert.ok((await page(groupPage+'&number=2')).includes('number=1'));
    console.log('PASS stable group pagination and project-filtered web navigation');
}
module.exports=run;
if(require.main===module) fixture(run).catch(error=>{
    const line=error.stack?.match(/core-feedback-groups\.cjs:(\d+)/)?.[1];
    console.error('FAIL '+phase+(line?' line '+line:'')+' '+String(error.message).replace(/nc[flmiu]_[0-9a-z_-]+/gi,'[hidden]').slice(0,160));
    process.exitCode=1;
});
