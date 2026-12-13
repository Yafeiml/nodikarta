// node tests/core-delegation.cjs path/to/ProjectHub.Core.dll
// Temporary loopback projects and synthetic identities only.
'use strict';
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');
const {fixtureCaptcha}=require('./login-challenge-fixture.cjs');
const {browser,form,csrf,page}=require('./core-team.cjs');

async function prepare({origin,admin,submitForm,data}){
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const db=data('SELECT current_database()');
    assert.match(db,/^nodicarta_activity_qa_[a-f0-9]{10}$/);
    const ownerToken=csrf(await page(admin,'/team'));
    const ownerPost=(path,fields,token=ownerToken)=>form(admin,path,token,fields);
    async function project(name){
        const requestId=randomUUID();
        await submitForm('/projects',{requestId,name});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    }
    const a=await project('Northwind'),b=await project('Contoso');
    const groupFields={name:'Support',operation:'save',['access_'+a]:'readWrite'};
    const groupUrl='/team/groups?handler=Save';
    assert.equal((await ownerPost(groupUrl,{...groupFields,version:0})).status,302);
    const group=data('SELECT id FROM access_groups');
    const username='Riley',password=randomUUID();
    const invite=await ownerPost('/team?handler=Save',{username,group:group+':1',['access_'+b]:'readOnly'});
    assert.equal(invite.status,200);
    const code=(await invite.text()).match(/id="invitation-code"[^>]*value="(nci_[A-F0-9]{64})"/)?.[1];
    assert.ok(code);
    const member=data("SELECT id FROM team_members WHERE username='Riley'");
    const version=()=>data("SELECT version FROM team_members WHERE id='"+member+"'");
    const path='/team?handler=Delegate';
    const grant=(operation='grant',projectId=a)=>({memberId:member,version:version(),projectId,operation});
    assert.equal((await ownerPost(path,grant())).status,409,'pending invite');
    const person=browser(origin);
    assert.equal((await form(person,'/join',csrf(await page(person,'/join')),
        {username,code,password,confirmPassword:password})).status,302);
    const login=await page(person,'/login');
    const challengeId=login.match(/name="challengeId" value="([^"]+)"/)[1];
    const captcha=fixtureCaptcha(db,challengeId,data);
    assert.equal((await form(person,'/login',csrf(login),{username,password,challengeId,captcha})).status,302);
    const token=csrf(await page(person,'/member'));
    const memberPost=(url,fields,value=token)=>form(person,url,value,fields);
    const offer=await memberPost('/member?handler=Key',
        {operation:'issue',projectId:a,version:version(),keyVersion:0,requestId:randomUUID()});
    const apiKey=(await offer.text()).match(/id="member-key"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
    assert.ok(apiKey);
    const personal=remote(origin,apiKey);
    async function issue(name,accessModes,projectIds=a){
        const response=await ownerPost('/connectors?handler=Create',{name,accessModes,projectIds,requestId:randomUUID()});
        assert.equal(response.status,200);
        const key=(await response.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
        assert.ok(key);
        return key;
    }
    const deskKey=await issue('Desk','support');
    const otherDeskKey=await issue('Other desk','support',b);
    const desk=(key=deskKey)=>remote(origin,key,{'X-Nodicarta-Customer':'ncu_'+randomBytes(32).toString('hex').toUpperCase()});
    const alice=desk(),bob=desk(),other=desk(otherDeskKey);
    const dev=remote(origin,await issue('Analyst','readWrite'));
    const foreign=remote(origin,await issue('Second analyst','readWrite',b));
    const submit=async(support,summary)=>(await support.tool('submit_feedback',{requestId:randomUUID(),summary})).feedbackId;
    const assess=async(analyst,feedbackId,baseVersion=1)=>{
        await analyst.tool('claim_feedback',{requestId:randomUUID(),feedbackId,baseVersion});
        await analyst.tool('submit_feedback_analysis',{requestId:randomUUID(),feedbackId,baseVersion:baseVersion+1,
            analysis:'Duplicate shipping labels were generated in the dispatch queue.',
            suggestedReply:'We have corrected the shipping label. Please check your order.'});
    };
    const ticket=await submit(alice,'My order shows two shipping labels.');
    await assess(dev,ticket);
    return {origin,db,a,b,ticket,username,password,ownerPost,memberPost,path,person,member,version,
        grant,apiKey,personal,alice,bob,other,dev,foreign,submit,assess,group,groupFields,groupUrl};
}
let phase='setup';
async function run(args){
    const {admin,data}=args;
    const {a,b,ticket,ownerPost,memberPost,path,person,member,version,grant,apiKey,personal,
        alice,bob,other,dev,foreign,submit,assess,group,groupFields,groupUrl}=await prepare(args);
    const route='/member/feedback',project=route+'?projectId='+a;
    const work=project+'&feedbackId='+ticket;
    const delegation=async()=> {
        const html=await page(person,work);
        const id=html.match(/name="delegationId"[^>]*value="([a-f0-9-]{36})"/)?.[1];
        assert.ok(id);
        return id;
    };
    phase='delegation checks';
    assert.equal((await person(work)).status,404);
    assert.equal((await admin(work)).status,302);
    assert.equal((await ownerPost(path,grant(),'')).status,400);
    assert.equal((await ownerPost(path,grant('grant',b))).status,409);
    assert.ok([302,403].includes((await memberPost(path,grant())).status));
    const prior=grant();
    const race=await Promise.all([ownerPost(path,prior),ownerPost(path,prior)]);
    assert.deepEqual(race.map(r=>r.status).sort(),[302,409]);
    assert.equal((await ownerPost(path,grant())).status,409);
    assert.equal((await ownerPost(path,{...prior,operation:'revoke'})).status,409);
    const home=await page(person,'/member');
    assert.ok(home.includes(project)&&!home.includes(route+'?projectId='+b));
    assert.ok(!(await personal.rpc('tools/list',{})).tools.some(t=>/delegate|publish_reply|approve/.test(t.name)));
    for(const url of ['/team','/feedback','/connectors','/access-preview','/team/groups','/projects','/account/password'])
        assert.ok([302,403].includes((await person(url)).status));
    console.log('PASS owner-only delegation, pending and read-only denial, CSRF, stale forms and simultaneous grant');
    phase='limited review';
    const cross=await submit(other,'Contoso invoice issue.');
    await assess(foreign,cross);
    assert.equal((await person(route+'?projectId='+b)).status,404);
    assert.equal((await person(project+'&feedbackId='+cross)).status,404);
    const inbox=await page(person,project);
    assert.ok(!inbox.includes('Contoso invoice')&&!inbox.includes('dispatch queue'));
    const detail=await page(person,work);
    assert.ok(detail.includes('dispatch queue') && !detail.includes(apiKey));
    assert.doesNotMatch(detail,/nc[ulm]_[0-9a-f]{64}/i);
    const reply='Checked. Only one shipping label is active.';
    const approve={projectId:a,feedbackId:ticket,delegationId:await delegation(),version:3,action:'publish',reply};
    const post=(extras={},token)=>memberPost(route,{...approve,...extras},token);
    assert.equal((await post({},'')).status,400);
    assert.equal((await post({action:'confirm'})).status,400);
    assert.equal((await post({projectId:b,feedbackId:cross})).status,404);
    assert.equal((await post({feedbackId:cross})).status,409);
    assert.equal((await post({reply:'Duplicate shipping labels were generated in the dispatch queue.'})).status,400);
    assert.equal((await post({reply:'Bearer private-key'})).status,400);
    assert.equal((await post({reply:'Check /api/internal/shipping'})).status,400);
    assert.equal((await post({version:4})).status,409);
    assert.equal((await post({action:'return'})).status,302);
    assert.equal((await post()).status,409);
    assert.equal((await person(work)).status,404);
    await assess(dev,ticket,4);
    console.log('PASS exact project, current queue only, no credential disclosure, invalid reply denial and return for analysis');
    phase='revocation';
    approve.version=6;
    assert.equal((await ownerPost(path,grant('revoke'))).status,302);
    assert.equal((await post()).status,404);
    assert.equal((await ownerPost(path,grant())).status,302);
    assert.equal((await post()).status,404);
    approve.delegationId=await delegation();
    assert.equal((await personal.request('tools/list',{})).status,200);
    const own=await submit(bob,'Shipment notification missing.');
    await assess(personal,own);
    assert.ok(!(await page(person,project+'&feedbackId='+own)).includes('name="delegationId"'));
    for(const action of ['publish','return'])
        assert.equal((await post({action,feedbackId:own,version:3})).status,409);
    assert.equal((await memberPost('/feedback?handler=Review',{...approve,feedbackId:own,version:3,decision:'publish'})).status,302);
    assert.equal((await bob.tool('get_feedback_status',{feedbackId:own})).state,'inProgress');
    console.log('PASS stale assignment after re-grant, personal keys unchanged, no self-approval or owner-route fallback');

    phase='follow-up';
    const concurrent=await Promise.all([post(),post()]);
    assert.deepEqual(concurrent.map(r=>r.status).sort(),[302,409]);
    const visible=()=>alice.tool('get_feedback_status',{feedbackId:ticket});
    assert.deepEqual(await visible(),{feedbackId:ticket,version:7,state:'answered',reply});
    await bob.tool('get_feedback_status',{feedbackId:ticket},/not_found/);
    const follow=work+'&view=followup';
    const followHtml=await page(person,follow);
    assert.ok(followHtml.includes(reply)&&!followHtml.includes('dispatch queue'));
    const contact={action:'followup',version:7};
    assert.equal((await post({...contact,projectId:b})).status,404);
    assert.equal((await post(contact)).status,302);
    assert.equal((await post(contact)).status,302);
    assert.equal((await person(follow)).status,404);
    assert.deepEqual(await visible(),{feedbackId:ticket,version:7,state:'answered',reply});
    const audit=data("SELECT action FROM audit_log WHERE actor_id='"+member+"' AND object_id='"+ticket+"' ORDER BY id");
    assert.deepEqual(audit.split(/\r?\n/),['feedback.return','feedback.publish','feedback.followup']);
    assert.equal(data("SELECT member_id FROM feedback_followups WHERE ticket_id='"+ticket+"'"),member);
    assert.ok((await page(admin,'/feedback?projectId='+a+'&feedbackId='+ticket)).includes('Riley'));
    await alice.tool('confirm_feedback_result',{feedbackId:ticket,baseVersion:7,resolved:true,requestId:randomUUID()});
    assert.equal((await visible()).state,'resolved');
    console.log('PASS one approval, correct customer only, idempotent contact, actual actor audit and reporter confirmation');
    phase='loss of group';
    const update=access=>ownerPost(groupUrl,{...groupFields,members:member,id:group,
        version:data("SELECT version FROM access_groups WHERE id='"+group+"'"),['access_'+a]:access});
    assert.equal((await update('readOnly')).status,302);
    assert.equal((await person(project)).status,404);
    assert.equal((await update('readWrite')).status,302);
    assert.equal((await person(project)).status,404);
    assert.equal((await ownerPost(path,grant())).status,302);
    const restored=await page(person,project+'&feedbackId='+own);
    assert.ok(!restored.includes('name="delegationId"'),'historic key author must still be blocked');
    assert.equal((await ownerPost('/team?handler=Remove',{memberId:member,version:version()})).status,302);
    assert.equal((await person(project)).status,302);
    assert.equal(data("SELECT count(*) FROM feedback_reviewers"),'0');
    assert.equal(data("SELECT count(*) FROM audit_log WHERE object_id='"+member+"' AND action='feedback.undelegate'"),'3');
    console.log('PASS group downgrade ends review, access restoration cannot revive delegation, historic keys and offboarding');
}
module.exports={prepare};
if(require.main===module)fixture(run).catch(e=>{
    const line=e.stack?.match(/core-delegation\.cjs:(\d+)/)?.[1];
    console.error('FAIL',phase,line,e.code||e.name,typeof e.actual==='number'?e.actual:'');
    process.exitCode=1;
});
