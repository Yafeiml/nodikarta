// node tests/core-groups.cjs <published Core DLL>
'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');
const {fixtureCaptcha}=require('./login-challenge-fixture.cjs');
const {browser,form,csrf,page}=require('./core-team.cjs');
let phase='bootstrap';
async function run({origin,admin,submitForm,data}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const db=data('SELECT current_database()');
    assert.match(db,/^nodicarta_activity_qa_[a-f0-9]{10}$/);
    const ownerToken=csrf(await page(admin,'/team/groups'));
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    }
    const a=await project('Engineering'), b=await project('Manual');
    const groupUrl='/team/groups?handler=Save';
    const group=(fields,request=admin,token=ownerToken)=>form(request,groupUrl,token,{operation:'save',version:0,...fields});
    const create={name:'Frontend',['access_'+a]:'readOnly',['access_'+b]:'published'};
    assert.equal((await group(create,admin,'')).status,400);
    assert.equal((await group({name:'Invalid',['access_'+a]:'support'})).status,400);
    assert.equal((await group({...create,members:randomUUID()})).status,409);
    assert.equal((await group(create)).status,302);
    assert.equal((await group({...create,name:'frontend'})).status,409);
    const g=data("SELECT id FROM access_groups WHERE name='Frontend'");
    assert.ok((await page(admin,'/team/groups?edit='+g)).includes('value="published" selected'));
    const username='Sana',password=randomUUID();
    const save=fields=>form(admin,'/team?handler=Save',ownerToken,fields);
    const invite=await save({username,group:g+':1'});
    assert.equal(invite.status,200);
    const code=(await invite.text()).match(/id="invitation-code"[^>]*value="(nci_[A-F0-9]{64})"/)?.[1];
    assert.ok(code);
    const member=data("SELECT id FROM team_members WHERE username='Sana'");
    const version=()=>data("SELECT version FROM team_members WHERE id='"+member+"'");
    assert.equal(data("SELECT count(*) FROM team_projects"),'0');
    assert.equal((await group({...create,id:g,version:1})).status,409);
    assert.equal((await group({name:'Incomplete',id:g,version:2,['access_'+a]:'readOnly'})).status,400);
    await save({username:'Stale',group:g+':1'});
    assert.equal(data("SELECT count(*) FROM team_members"),'1');
    console.log('PASS group-only invitation, duplicate names, CSRF, stale edit, stale invite and incomplete input');

    phase='sign in';
    const person=browser(origin);
    assert.equal((await form(person,'/join',csrf(await page(person,'/join')),{username,code,password,confirmPassword:password})).status,302);
    const login=await page(person,'/login');
    const challengeId=login.match(/name="challengeId" value="([^"]+)"/)[1];
    const captcha=fixtureCaptcha(db,challengeId,data);
    assert.equal((await form(person,'/login',csrf(login),{username,password,challengeId,captcha})).status,302);
    const portal=await page(person,'/member'),token=csrf(portal);
    assert.ok(portal.includes('Manual') && portal.includes('Engineering'));
    assert.ok([302,403].includes((await person('/team/groups')).status));
    assert.ok([302,403].includes((await group(create,person,token)).status));
    const key=async projectId=>{
        const response=await form(person,'/member?handler=Key',token,
            {operation:'issue',version:version(),projectId,keyVersion:0,requestId:randomUUID()});
        assert.equal(response.status,200);
        const secret=(await response.text()).match(/id="member-key"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
        assert.ok(secret);
        return secret;
    };
    async function provision(value,action,args={},expected=200) {
        const response=await fetch(origin+'/launcher/'+action,{method:'POST',redirect:'manual',
            headers:{Authorization:'Bearer '+value,'Content-Type':'application/json'},body:JSON.stringify(args)});
        assert.equal(response.status,expected);
        if(expected===200) return response.json();
    }
    const scope=async value=>(await remote(origin,value).tool('list_projects',{})).items[0];
    const denied=async value=>assert.equal((await remote(origin,value).request('tools/list',{})).status,401);
    const directory=async value=>{
        const login=(await provision(value,'login')).loginToken;
        return {login,folder:(await provision(login,'bind',{projectId:a,bindingId:randomUUID()})).token};
    };
    phase='grant change';
    const first=await key(a),manual=await key(b);
    assert.equal((await scope(first)).accessMode,'readOnly');
    assert.ok(!(await remote(origin,manual).rpc('tools/list',{})).tools.some(t=>t.name==='get_knowledge_history'));
    const before=await directory(first);
    const edit={...create,id:g,version:2,members:member,['access_'+a]:'readWrite'};
    assert.deepEqual((await Promise.all([group(edit),group(edit)])).map(r=>r.status).sort(),[302,409]);
    await denied(first);
    await denied(before.folder);
    await provision(before.login,'projects',{},401);
    assert.equal((await scope(manual)).projectId,b);
    const expanded=await key(a), bound=await directory(expanded);
    assert.equal((await scope(bound.folder)).accessMode,'readWrite');
    console.log('PASS member isolation, simultaneous changes, personal keys, launcher sessions and folders on expansion');

    phase='overlapping grants';
    async function service(name,accessModes) {
        const result=await form(admin,'/connectors?handler=Create',ownerToken,
            {requestId:randomUUID(),name,projectIds:a,accessModes});
        assert.equal(result.status,200);
        const value=(await result.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
        assert.ok(value);
        return remote(origin,value);
    }
    const desk=await service('Support','support'),peer=await service('Peer','readWrite');
    const {feedbackId}=await desk.tool('submit_feedback',{requestId:randomUUID(),summary:'Cannot find print settings'});
    const request={feedbackId,baseVersion:1,requestId:randomUUID()};
    assert.equal((await remote(origin,bound.folder).tool('claim_feedback',request)).version,2);
    const available=async()=> (await peer.tool('list_feedback',{state:'available'})).items.length;
    assert.equal((await group({name:'Backup',members:member,['access_'+a]:'readWrite'})).status,302);
    const second=data("SELECT id FROM access_groups WHERE name='Backup'");
    assert.equal((await save({memberId:member,version:version(),['access_'+a]:'readOnly'})).status,302);
    assert.equal((await group({...edit,version:3,['access_'+a]:'none'})).status,302);
    assert.equal((await scope(bound.folder)).accessMode,'readWrite');
    await provision(bound.login,'projects');
    assert.equal(await available(),0);
    await peer.tool('claim_feedback',{feedbackId,baseVersion:2,requestId:randomUUID()},/version_conflict/);
    assert.equal((await group({operation:'delete',version:1,id:second})).status,302);
    await denied(bound.folder);
    await denied(expanded);
    await provision(bound.login,'projects',{},401);
    assert.equal(await available(),1);
    const takeover=await peer.tool('claim_feedback',{feedbackId,baseVersion:2,requestId:randomUUID()});
    assert.equal(takeover.version,3);
    assert.equal(await available(),0);
    console.log('PASS active claim protected, immediate handoff to a second editor after last write grant is lost');
    const reduced=await key(a);
    assert.equal((await scope(reduced)).accessMode,'readOnly');
    assert.equal((await scope(manual)).projectId,b);
    console.log('PASS unchanged inherited access keeps credentials, removal falls back to direct access with a new key');

    phase='last grant';
    assert.equal((await save({memberId:member,version:version(),['access_'+a]:'none'})).status,302);
    await denied(reduced);
    assert.equal((await group({operation:'delete',id:g,version:4})).status,302);
    await denied(manual);
    assert.ok((await page(person,'/member')).includes('data-empty-access'));
    assert.equal(data('SELECT count(*) FROM team_effective_projects'),'0');
    assert.equal((await group({name:'Rejoin',members:member,['access_'+a]:'readOnly'})).status,302);
    const last=await key(a);
    const groupId=data("SELECT id FROM access_groups WHERE name='Rejoin'");
    assert.equal((await form(admin,'/team?handler=Remove',ownerToken,{memberId:member,version:version()})).status,302);
    await denied(last);
    assert.equal(data('SELECT count(*) FROM group_members'),'0');
    assert.equal((await group({name:'Rejoin',id:groupId,version:1,members:member,['access_'+a]:'readOnly'})).status,409);
    assert.equal((await person('/member')).status,302);
    console.log('PASS empty workspace, re-grant, offboarding, stale membership rejection and member cookie invalidation');
}
fixture(run).catch(error=>{
    console.error('FAILED',phase,error.stack?.match(/core-groups\.cjs:\d+/)?.[0],error.code||error.name,
        typeof error.actual==='number'?error.actual:'');
    process.exitCode=1;
});
