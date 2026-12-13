// node tests/core-team.cjs <published Core DLL>
// Two distinct browser sessions, disposable loopback Core and PostgreSQL only.
'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');
const {fixtureCaptcha}=require('./login-challenge-fixture.cjs');

function browser(origin) {
    const jar=new Map();
    return async (path,options={})=>{
        const Cookie=Array.from(jar,([k,v])=>k+'='+v).join('; ');
        const response=await fetch(origin+path,{...options,redirect:'manual',headers:{Cookie}});
        for(const line of response.headers.getSetCookie()) {
            const [name, ...values]=line.split(';')[0].split('=');
            jar.set(name,values.join('='));
        }
        return response;
    };
}
const form=(request,url,csrf,fields)=>request(url,{method:'POST',body:new URLSearchParams({...fields,__RequestVerificationToken:csrf})});
const csrf=html=>html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)?.[1];
async function page(request,path) {
    const response=await request(path);
    assert.equal(response.status,200,path);
    const html=await response.text();
    assert.ok(csrf(html),'missing verification token');
    return html;
}
let phase='bootstrap';
async function run({origin,admin,submitForm,data}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const db=data('SELECT current_database()');
    assert.match(db,/^nodicarta_activity_qa_[a-f0-9]{10}$/);
    const ownerToken=csrf(await page(admin,'/team'));
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        const id=data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
        assert.match(id,/^[a-f0-9-]{36}$/);
        return id;
    }
    const a=await project('Engineering'), b=await project('Manual'), hidden=await project('Private');
    const scopes={['access_'+a]:'readWrite',['access_'+b]:'published'};
    const username='Ava', password=randomUUID();
    const save=fields=>form(admin,'/team?handler=Save',ownerToken,fields);
    phase='invitations';
    assert.equal((await form(admin,'/team?handler=Save','',{username,...scopes})).status,400);
    assert.equal((await save({username:'fixture',...scopes})).status,400);
    assert.equal((await save({username,['access_'+a]:'support'})).status,400);
    const invite=await save({username,...scopes});
    assert.equal(invite.status,200);
    assert.match(invite.headers.get('cache-control'),/no-store/);
    const code=(await invite.text()).match(/id="invitation-code"[^>]*value="(nci_[A-F0-9]{64})"/)?.[1];
    assert.ok(code,'one-time code missing');
    assert.equal((await save({username:'ava',...scopes})).status,400);
    const members=await page(admin,'/team');
    assert.ok(!members.includes(code));
    const memberId=members.match(/data-member-id="([a-f0-9-]{36})"/)?.[1];
    assert.ok(memberId);
    assert.ok((await page(admin,'/team?edit='+memberId)).includes('value="readWrite" selected'));
    const person=browser(origin);
    assert.equal((await person('/member?handler=Skill')).status,302);
    assert.equal((await person('/member?handler=Launcher')).status,302);
    async function join(cred=code,name=username) {
        const token=csrf(await page(person,'/join'));
        return form(person,'/join',token,{username:name,code:cred,password,confirmPassword:password});
    }
    assert.equal((await join(code,'DifferentUser')).status,400);
    const acceptance=await Promise.all([join(),join()]);
    assert.deepEqual(acceptance.map(r=>r.status).sort(),[302,400]);
    assert.equal(data('SELECT count(*) FROM team_members WHERE invite_digest IS NOT NULL'),'0');
    for(const state of ['expired','cancelled']) {
        const extra=await save({username:state,...scopes});
        const temporary=(await extra.text()).match(/id="invitation-code"[^>]*value="(nci_[A-F0-9]{64})"/)?.[1];
        assert.ok(temporary);
        const id=data("SELECT id FROM team_members WHERE username='"+state+"'");
        if(state==='expired') {
            data("UPDATE team_members SET invite_expires_at=now()-interval '1 second' WHERE id='"+id+"'");
            assert.equal((await join(temporary,state)).status,400);
        }
        assert.equal((await form(admin,'/team?handler=Remove',ownerToken,{memberId:id,version:1})).status,302);
        assert.equal((await join(temporary,state)).status,400);
    }
    console.log('PASS owner-only invitation, reserved username, invalid scope, antiforgery, bound username and one-time concurrent redemption');

    phase='session isolation';
    async function login(who,secret=password) {
        const html=await page(who,'/login');
        const challengeId=html.match(/name="challengeId" value="([^"]+)"/)[1];
        const captcha=fixtureCaptcha(db,challengeId,data);
        return form(who,'/login',csrf(html),{username,password:secret,challengeId,captcha});
    }
    const signed=await login(person);
    assert.equal(signed.status,302);
    assert.equal(signed.headers.get('location'),'/member');
    const home=await page(person,'/member');
    const token=csrf(home);
    const bundle=await person('/member?handler=Skill');
    assert.equal(bundle.status,200);
    assert.match(bundle.headers.get('content-type'),/application\/zip/);
    const installed=await person('/member?handler=Launcher');
    assert.equal(installed.status,home.includes('id="member-install"')?200:404);
    if(installed.ok) assert.match(installed.headers.get('content-type'),/application\/gzip/);
    await installed.body?.cancel();
    assert.ok(home.includes('Engineering')&&home.includes('Manual')&&!home.includes('Private'));
    for(const route of ['/projects','/connectors','/team','/account/password','/projects/'+hidden,'/feedback','/publications','/apis','/memory']) {
        const guarded=await person(route);
        assert.ok([302,403].includes(guarded.status),route);
        const write=await form(person,route,token,{projectId:a,requestId:randomUUID(),name:'Blocked'});
        assert.ok([302,403].includes(write.status),route+' POST');
    }
    assert.notEqual((await admin('/member')).status,200);
    assert.ok([302,403].includes((await form(person,'/team?handler=Remove',token,{memberId,version:2})).status));
    assert.equal((await person('/')).headers.get('location'),'/member');
    console.log('PASS shared sign-in with distinct member cookie, scoped projects and owner-only routes denied');

    phase='personal project keys';
    const key=(projectId,other={})=>form(person,'/member?handler=Key',token,
        {operation:'issue',version:2,projectId,keyVersion:0,requestId:randomUUID(),...other});
    const secret=async response=>{
        assert.equal(response.status,200);
        assert.match(response.headers.get('cache-control'),/no-store/);
        const html=await response.text();
        const text=html.match(/id="member-key"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
        assert.ok(text,'issued credential not found');
        return text;
    };
    assert.equal((await key(hidden)).status,409);
    const first=await Promise.all([key(a),key(a)]);
    assert.deepEqual(first.map(r=>r.status).sort(),[200,409]);
    const direct=await secret(first.find(r=>r.status===200));
    const keyId=data("SELECT key_id FROM connectors WHERE project_id='"+a+"'");
    const limited=await secret(await key(b,{accessMode:'readWrite',audience:'internal'}));
    const portal=await page(person,'/member');
    assert.ok(!portal.includes(direct) && !portal.includes(limited));
    const remoteKey=remote(origin,direct);
    const allowed=async token=>(await remote(origin,token).tool('list_projects',{})).items;
    const denied=async token=>assert.equal((await remote(origin,token).request('tools/list',{})).status,401);
    const publicTools=(await remote(origin,limited).rpc('tools/list',{})).tools.map(tool=>tool.name);
    assert.deepEqual((await allowed(direct)).map(p=>p.projectId),[a]);
    assert.deepEqual((await allowed(limited)).map(p=>p.projectId),[b]);
    assert.equal((await allowed(limited))[0].accessMode,'readOnly');
    assert.ok(!publicTools.includes('download_asset')&&!publicTools.includes('get_knowledge_history'));
    await remoteKey.tool('submit_knowledge_commit',{requestId:randomUUID(),title:'Team proof',body:'Internal only',evidence:'Fixture'});
    assert.equal((await key(b,{operation:'revoke',keyId,keyVersion:1})).status,409);
    assert.equal((await form(admin,'/connectors?handler=Rotate',ownerToken,{keyId,keyVersion:1})).status,409);
    const update=await form(admin,'/connectors?handler=Update',ownerToken,{keyId,keyVersion:1,projectIds:hidden,accessModes:'readWrite'});
    assert.ok([400,409].includes(update.status));
    console.log('PASS per-project key issuance, simultaneous requests, published-only tool surface and ownership isolation');

    phase='rotation and downgrade';
    async function provision(value,action,args={},expected=200) {
        const response=await fetch(origin+'/launcher/'+action,{method:'POST',redirect:'manual',
            headers:{Authorization:'Bearer '+value,'Content-Type':'application/json'},body:JSON.stringify(args)});
        assert.equal(response.status,expected);
        if(expected===200) return response.json();
    }
    const login1=(await provision(direct,'login')).loginToken;
    const replacement=await secret(await key(a,{operation:'rotate',keyId,keyVersion:1}));
    assert.ok(direct!==replacement);
    await denied(direct);
    await provision(login1,'projects',{},401);
    const login2=(await provision(replacement,'login')).loginToken;
    const folder=(await provision(login2,'bind',{projectId:a,bindingId:randomUUID()})).token;
    assert.equal((await allowed(folder))[0].accessMode,'readWrite');
    const changed=await save({memberId,version:2,...scopes,['access_'+a]:'readOnly'});
    assert.equal(changed.status,302);
    await denied(replacement);
    await denied(folder);
    await provision(login2,'projects',{},401);
    assert.equal((await allowed(limited))[0].projectId,b);
    assert.equal((await key(a)).status,409);
    const reader=await secret(await key(a,{version:3}));
    assert.equal((await allowed(reader))[0].accessMode,'readOnly');
    await remote(origin,reader).tool('submit_knowledge_commit',{},/forbidden/);
    const readKey=data("SELECT key_id FROM connectors WHERE project_id='"+a+"' AND revoked_at IS NULL");
    assert.equal((await key(a,{operation:'revoke',version:3,keyId:readKey,keyVersion:1})).status,302);
    await denied(reader);
    const finalKey=await secret(await key(a,{version:3}));
    const finalLogin=(await provision(finalKey,'login')).loginToken;
    const finalFolder=(await provision(finalLogin,'bind',{projectId:a,bindingId:randomUUID()})).token;
    console.log('PASS rotation and downgrade invalidate raw key, launcher login and directory while sibling project stays available');

    phase='password and removal';
    const second=browser(origin);
    assert.equal((await login(second)).status,302);
    const newPassword=randomUUID();
    const passwordResult=await form(person,'/member?handler=Password',token,
        {currentPassword:password,newPassword,confirmPassword:newPassword});
    assert.equal(passwordResult.status,302);
    assert.equal((await second('/member')).status,302);
    assert.equal((await login(person,newPassword)).status,302);
    const remove=version=>form(admin,'/team?handler=Remove',ownerToken,{memberId,version});
    assert.equal((await remove(2)).status,302);
    assert.equal((await allowed(finalKey))[0].projectId,a);
    assert.equal((await remove(3)).status,302);
    await denied(finalKey);
    await denied(finalFolder);
    await provision(finalLogin,'projects',{},401);
    await denied(limited);
    assert.equal((await person('/member')).status,302);
    assert.equal((await person('/member?handler=Skill')).status,302);
    assert.equal(data("SELECT count(*) FROM knowledge_versions WHERE title='Team proof'"),'1');
    assert.equal(data('SELECT count(*) FROM team_projects'),'0');
    assert.equal(data('SELECT count(*) FROM connector_keys WHERE revoked_at IS NULL'),'0');
    for(const raw of [code,direct,limited,replacement,reader,finalKey,finalLogin,finalFolder])
        assert.equal(data("SELECT count(*) FROM audit_log WHERE to_jsonb(audit_log)::text LIKE '%"+raw+"%'"),'0');
    console.log('PASS password session invalidation, stale change rejection, offboarding, historical attribution and redacted audit');
}
module.exports={browser,form,csrf,page};
if(require.main===module) fixture(run).catch(error=>{
    console.error('FAILED',phase,error.stack?.match(/core-team\.cjs:\d+/)?.[0],error.code||error.name);
    process.exitCode=1;
});
