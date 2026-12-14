// node tests/core-multiproject.cjs <published Core DLL>
// All projects, identities and credentials are synthetic, on the disposable activity fixture.
'use strict';
const assert = require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');

const read='readOnly', write='readWrite';
const commit='submit_knowledge_commit', snapshot='get_project_snapshot', receipt='get_memory_receipt';
const denied=/project|forbidden|invalid_argument|not_found/i;
const uuid=/^[0-9a-f-]{36}$/;
const message={title:'Scope test',body:'Unapproved example',evidence:'Synthetic test'};
const rows=items=>items.map(({projectId,accessMode})=>[projectId,accessMode]).sort();
const projects=async client=>rows((await client.tool('list_projects',{})).items);
const tools=async client=>(await client.rpc('tools/list',{})).tools;
const blocked=async client=>assert.equal((await client.request('tools/list',{})).status,401);
const pinned=(origin,token,id)=>remote(origin,token,{'X-Nodicarta-Project':id});
let phase='setup';

async function run({origin,admin,submitForm,data}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(data('SELECT max(version) FROM schema_version'),'19');
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        const id=data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
        assert.match(id,uuid);
        return id;
    }
    const a=await project('Alpha'), b=await project('Beta'), c=await project('Gamma');
    assert.equal(data("SELECT count(*) FROM projects WHERE api_approval='manual' AND publication_approval='manual'"),'3');
    const csrf=(await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    function post(handler,fields,grants=[]) {
        const body=new URLSearchParams({__RequestVerificationToken:csrf,...fields});
        for(const [id,mode] of grants) {
            body.append('projectIds',id);
            if(mode) body.append('accessModes',mode);
        }
        return admin('/connectors?handler='+handler,{method:'POST',body});
    }
    async function issue(name,grants,legacy=false) {
        const requestId=randomUUID();
        const fields={name,requestId};
        if(legacy) [fields.projectId,fields.accessMode]=grants[0];
        const response=await post('Create',fields,legacy?[]:grants);
        assert.equal(response.status,200);
        assert.match(response.headers.get('cache-control'),/no-store/);
        const token=(await response.text()).match(/id="connector-token"[^>]*value="(ncm_[A-F0-9]{64})"/)?.[1];
        assert.ok(token,'one key returned on successful creation');
        const keyId=data("SELECT id FROM connector_keys WHERE request_id='"+requestId+"'");
        assert.match(keyId,uuid);
        const replay=await post('Create',fields,legacy?[]:grants);
        assert.equal(replay.status,409);
        assert.ok(!(await replay.text()).includes(token));
        const update=(keyVersion,grants,extra={})=>post('Update',{keyId,keyVersion,...extra},grants);
        const revoke=()=>post('Revoke',{connectorId:keyId});
        return {...remote(origin,token),keyId,token,update,revoke};
    }
    phase='issue and update validation';
    const mixed=[[a,write],[b,read]], both=[[a,write],[b,write]];
    for(const grants of [[],[[a,read],[a,write]],[[a,read],[b]],[[a,'unknown']],[[a,read],[randomUUID(),write]]]) {
        const r=await post('Create',{name:'Bad key',requestId:randomUUID()},grants);
        assert.ok([400,409].includes(r.status),'reject empty, duplicate, mismatched, invalid or unavailable grants');
    }
    assert.equal(data('SELECT count(*) FROM connector_keys'),'0');
    const key=await issue('Shared',mixed);
    const separate=await issue('Separate',[[a,read]],true);
    const alpha=pinned(origin,key.token,a), beta=pinned(origin,key.token,b);
    assert.deepEqual(await projects(key),mixed.slice().sort());
    assert.deepEqual(await projects(separate),[[a,read]]);
    assert.equal((await key.update(1,both,{__RequestVerificationToken:''})).status,400);
    for(const grants of [[],[[a,read],[a,write]],[[a,read],[randomUUID(),write]]])
        assert.ok([400,409].includes((await key.update(1,grants)).status));
    assert.deepEqual(await projects(key),mixed.slice().sort());
    assert.ok(!(await (await admin('/connectors')).text()).includes(key.token));

    phase='MCP project selection';
    const schema=await tools(key);
    assert.ok(schema.some(t=>t.name===commit));
    for(const tool of schema.filter(t=>t.name!=='list_projects')) {
        assert.ok(tool.inputSchema.properties?.projectId,tool.name);
        assert.ok(tool.inputSchema.required?.includes('projectId'),tool.name);
    }
    assert.deepEqual(await projects(alpha),[[a,write]]);
    assert.deepEqual(await projects(beta),[[b,read]]);
    assert.ok((await tools(alpha)).some(t=>t.name===commit));
    assert.ok(!(await tools(beta)).some(t=>t.name===commit));
    assert.ok((await tools(separate)).every(t=>!t.inputSchema.required?.includes('projectId')));
    assert.ok((await separate.tool(snapshot,{})).items);
    for(const id of [c,'bad-id',a+','+b])
        assert.ok([400,403,404].includes((await pinned(origin,key.token,id).request('tools/list',{})).status));
    for(const selector of [{},{projectId:c},{projectId:'wrong'},{projectId:null}]) {
        await key.tool(snapshot,selector,denied);
        await key.tool(commit,{...selector,...message},denied);
    }
    await key.tool(commit,{projectId:b,...message},/forbidden/);
    await alpha.tool(commit,{projectId:b,...message},denied);
    await beta.tool(snapshot,{projectId:a},denied);
    await separate.tool(snapshot,{projectId:b},denied);
    assert.equal(data('SELECT count(*) FROM knowledge_versions'),'0');
    console.log('PASS many-to-many issuance, validation, project selection, pinned headers and mixed permissions');

    phase='request and project isolation';
    const requestId=randomUUID(), assetRequest=randomUUID();
    async function writeProject(projectId,label) {
        const original={projectId,requestId:assetRequest,name:label,purpose:'Proof',fileName:'proof.svg',
            contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><title>'+label+'</title></svg>').toString('base64')};
        const asset=await key.tool('publish_asset',original);
        assert.deepEqual(await key.tool('publish_asset',original),asset);
        const pinned={assetId:asset.assetId,version:asset.version};
        const note={...message,requestId,projectId,body:label,assetRefs:[{...pinned,role:'evidence',locator:'title'}]};
        const result=await key.tool(commit,note);
        assert.equal(result.outcome,'saved');
        assert.deepEqual(await key.tool(commit,note),result);
        return {result,pinned,original};
    }
    const first=await writeProject(a,'Indigo');
    await key.tool(receipt,{projectId:b,requestId},/not_found/);
    await separate.tool(receipt,{requestId},/not_found/);
    const edits=await Promise.all([key.update(1,both),key.update(1,both)]);
    assert.deepEqual(edits.map(r=>r.status).sort(),[302,409]);
    assert.equal((await key.update(1,mixed)).status,409);
    assert.deepEqual(await projects(key),both.slice().sort());
    const second=await writeProject(b,'Saffron');
    assert.notEqual(first.result.commitId,second.result.commitId);
    assert.notEqual(first.pinned.assetId,second.pinned.assetId);
    for(const [projectId,local,other] of [[a,first,second],[b,second,first]]) {
        assert.deepEqual(await key.tool(receipt,{projectId,requestId}),local.result);
        const history=async itemId=>(await key.tool('get_knowledge_history',{projectId,itemId})).items;
        assert.deepEqual(await history(other.result.itemId),[]);
        const [revision]=await history(local.result.itemId);
        assert.equal(revision.commitId,local.result.commitId);
        assert.equal(revision.assetRefs[0].assetId,local.pinned.assetId);
        const quote=await key.tool('verify_knowledge_quotes',{projectId,commitId:revision.commitId,quotes:revision.body});
        assert.equal(quote.items[0].commitId,revision.commitId);
        assert.equal(quote.quoteCheck.allFound,true);
        await key.tool('verify_knowledge_quotes',{projectId,commitId:other.result.commitId,quotes:revision.body},/not_found/);
        assert.equal((await key.tool('download_asset',{projectId,...local.pinned})).contentBase64,local.original.contentBase64);
        await key.tool('download_asset',{projectId,...other.pinned},/not_found/);
        const brief=await key.tool(snapshot,{projectId});
        assert.deepEqual(brief.items.map(t=>t.itemId),[local.result.itemId]);
        assert.equal(data("SELECT count(*) FROM audit_log a JOIN connectors c ON c.id=a.connector_id AND a.project_id=c.project_id "+
            "WHERE c.key_id='"+key.keyId+"' AND a.project_id='"+projectId+"' AND a.action='knowledge.commit' "+
            "AND a.request_id='"+requestId+"' AND a.result='success' AND a.object_id='"+local.result.itemId+"'"),'1');
    }
    console.log('PASS concurrent key-version guard, identical request IDs across projects, original bytes, revisions, evidence and audit');

    phase='directory sessions';
    async function launcher(auth,action,values={},expected=[200,204]) {
        const response=await fetch(origin+'/launcher/'+action,{method:'POST',redirect:'manual',
            headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(values)});
        assert.ok(expected.includes(response.status),action+' returned '+response.status);
        const raw=await response.text();
        assert.ok(!raw.includes(auth),action+' reflected supplied credentials');
        if(!response.ok || !raw) return;
        assert.match(response.headers.get('cache-control')||'',/no-store/);
        return JSON.parse(raw);
    }
    const login=await launcher(key.token,'login');
    assert.ok(/^ncl_/.test(login.loginToken));
    assert.deepEqual(rows(login.items),both.slice().sort());
    const session=login.loginToken;
    const status=async()=>rows((await launcher(session,'projects')).items);
    assert.deepEqual(await status(),both.slice().sort());
    await blocked(remote(origin,session));
    await launcher(key.token,'projects',{},[401,403]);
    await launcher(session,'bind',{projectId:a},[400]);
    await launcher(session,'projects',{projectId:a},[400]);
    await launcher(session,'bind',{bindingId:randomUUID(),projectId:c},[403,404]);
    async function bind(session,projectId) {
        const bindingId=randomUUID();
        const child=await launcher(session,'bind',{bindingId,projectId});
        assert.ok(/^ncm_/.test(child.token) && child.token!==key.token);
        assert.equal(child.projectId,projectId);
        const client=remote(origin,child.token);
        assert.deepEqual(await projects(client),[[projectId,child.accessMode]]);
        await launcher(child.token,'login',{},[401,403]);
        return {...client,bindingId,token:child.token};
    }
    const x=await bind(session,a), y=await bind(session,a), z=await bind(session,b);
    assert.ok(new Set([x.token,y.token,z.token]).size===3);
    await launcher(session,'bind',{bindingId:x.bindingId,projectId:b},[409]);
    await x.tool(snapshot,{projectId:b},denied);
    assert.ok([403,404].includes((await pinned(origin,x.token,b).request('tools/list',{})).status));
    const nextLogin=(await launcher(key.token,'login')).loginToken;
    const next=await bind(nextLogin,a);
    await launcher(nextLogin,'unbind',{bindingId:x.bindingId});
    assert.deepEqual(await projects(x),[[a,write]]);
    await launcher(session,'unbind',{bindingId:x.bindingId});
    await blocked(x);
    assert.deepEqual(await projects(y),[[a,write]]);
    assert.deepEqual(await projects(z),[[b,write]]);
    await launcher(nextLogin,'logout');
    await blocked(next);
    await launcher(nextLogin,'projects',{},[401,403]);
    assert.deepEqual(await status(),both.slice().sort());
    console.log('PASS launcher login credential separation, project-limited directory tokens, selective unbind and session logout');

    phase='revoke, restore and edit';
    const draft=await key.tool('propose_knowledge_change',{...message,projectId:a,requestId:randomUUID()});
    assert.equal(draft.outcome,'proposed');
    const author=data("SELECT id FROM connectors WHERE key_id='"+key.keyId+"' AND project_id='"+a+"'");
    assert.equal((await key.update(2,[[a,read]])).status,302);
    const approval=await admin('/memory?handler=Review',{method:'POST',body:new URLSearchParams({
        projectId:a,connectorId:author,requestId:draft.requestId,decision:'approve',__RequestVerificationToken:csrf})});
    assert.equal(approval.status,409,'A downgraded key cannot publish its pending proposal');
    assert.deepEqual(await projects(key),[[a,read]]);
    assert.deepEqual(await status(),[[a,read]]);
    assert.ok(!(await tools(key)).some(t=>t.name===commit));
    await key.tool(snapshot,{},denied);
    await key.tool(commit,{projectId:a,...message},/forbidden/);
    await key.tool(snapshot,{projectId:b},denied);
    assert.deepEqual((await key.tool(snapshot,{projectId:a})).items.map(t=>t.itemId),[first.result.itemId]);
    if((await y.request('tools/list',{})).status===200) {
        assert.deepEqual(await projects(y),[[a,read]]);
        await y.tool(commit,message,/forbidden/);
    } else await blocked(y);
    await blocked(z);
    assert.equal((await key.update(3,mixed)).status,302);
    await blocked(z);
    assert.deepEqual(await projects(key),mixed.slice().sort());
    await key.tool(receipt,{projectId:b,requestId},/not_found/);
    assert.equal(data("SELECT count(*),count(revoked_at) FROM connectors WHERE key_id='"+key.keyId+
        "' AND project_id='"+b+"'"),'2|1');
    const final=await bind(session,b);
    assert.equal((await key.revoke()).status,302);
    await blocked(final);
    await blocked(y);
    await blocked(key);
    await launcher(session,'projects',{},[401,403]);
    await launcher(key.token,'login',{},[401,403]);
    assert.ok([404,409].includes((await key.update(4,mixed)).status));
    assert.equal(data("SELECT count(*) FROM connectors WHERE key_id='"+key.keyId+"' AND revoked_at IS NULL"),'0');
    assert.deepEqual((await separate.tool('get_knowledge_history',{itemId:first.result.itemId})).items.map(i=>i.commitId),[first.result.commitId]);
    assert.equal((await separate.update(1,[[b,write]])).status,302);
    await separate.tool(snapshot,{},denied);
    await separate.tool(snapshot,{projectId:a},denied);
    assert.equal((await separate.tool(snapshot,{projectId:b})).items[0].itemId,second.result.itemId);
    assert.equal(data("SELECT count(*) FROM audit_log a WHERE to_jsonb(a)::text ~ 'nc[ml]_[A-Fa-f0-9]{64}'"),'0');
    console.log('PASS demotion, removal, no implicit project switching, old tokens stay revoked, one-key revocation and independent access');

    phase='key rotation authorization and identity';
    const name='主开发', target=await issue(name,mixed);
    const {keyId}=target, form={keyId,keyVersion:1};
    const rotate=()=>post('Rotate&projectId='+b,form);
    const loginFor=async client=>{
        const opened=await launcher(client.token,'login');
        const refreshed=await launcher(opened.loginToken,'projects');
        for (const result of [opened,refreshed]) {
            assert.equal(result.keyId,keyId);
            assert.equal(result.keyName,name);
            assert.deepEqual(rows(result.items),mixed.slice().sort());
        }
        assert.ok(!('loginToken' in refreshed));
        return opened.loginToken;
    };
    const originalLogin=await loginFor(target), anotherLogin=await loginFor(target);
    const originalWriter=await bind(originalLogin,a), originalReader=await bind(anotherLogin,b);
    const unaffectedLogin=(await launcher(separate.token,'login')).loginToken;
    const unaffectedFolder=await bind(unaffectedLogin,b);
    const proofId=randomUUID();
    const before=await target.tool(commit,{...message,projectId:a,requestId:proofId});
    assert.equal(before.outcome,'saved');
    const identity=()=>data("SELECT id,key_id,project_id,name,access_mode,created_at,revoked_at FROM connectors "+
        "WHERE key_id='"+keyId+"' ORDER BY id");
    const grantsBefore=identity();
    const countLogins=()=>data("SELECT count(*) FROM launcher_logins WHERE key_id='"+keyId+"'");
    assert.equal(countLogins(),'2');
    const unauthorized=await fetch(origin+'/connectors?handler=Rotate',{method:'POST',redirect:'manual',
        body:new URLSearchParams({...form,__RequestVerificationToken:csrf})});
    assert.ok([302,400,401,403].includes(unauthorized.status));
    assert.equal((await post('Rotate',{...form,__RequestVerificationToken:''})).status,400);
    assert.equal((await post('Rotate',{...form,keyVersion:0})).status,400);
    assert.equal((await post('Rotate',{keyVersion:1})).status,400);
    for (const unavailable of [randomUUID(),key.keyId]) {
        const version=unavailable===key.keyId ? data("SELECT version FROM connector_keys WHERE id='"+unavailable+"'") : 1;
        const rejected=await post('Rotate',{keyId:unavailable,keyVersion:version});
        assert.ok([404,409].includes(rejected.status));
        assert.ok(!/ncm_[a-f0-9]{64}/i.test(await rejected.text()));
    }
    assert.deepEqual(await projects(target),mixed.slice().sort());
    assert.equal(countLogins(),'2');

    phase='concurrent rotation and single-use response';
    const attempts=await Promise.all([rotate(),rotate()]);
    assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
    const won=attempts.find(r=>r.status===200);
    const lost=attempts.find(r=>r.status===409);
    assert.match(won.headers.get('cache-control')||'',/no-store/);
    const html=await won.text();
    const replacement=html.match(/id="connector-token"[^>]*value="(ncm_[0-9A-F]{64})"/)?.[1];
    assert.ok(replacement && replacement!==target.token && !html.includes(target.token));
    assert.equal(new Set(html.match(/ncm_[a-f0-9]{64}/ig)).size,1);
    assert.ok(!Array.from(won.headers.values()).some(value=>value.includes(replacement)));
    const replay=await rotate();
    assert.equal(replay.status,409);
    for (const r of [lost,replay,await admin('/connectors')])
        assert.ok(!/nc[ml]_[a-f0-9]{64}/i.test(await r.text()),'no credentials after successful rotation');
    assert.equal((await target.update(1,both)).status,409);
    assert.equal(data("SELECT version FROM connector_keys WHERE id='"+keyId+"'"),'2');
    assert.equal(identity(),grantsBefore);
    assert.equal(countLogins(),'0');
    for (const old of [target,originalWriter,originalReader]) await blocked(old);
    await launcher(target.token,'login',{},[401]);
    for (const old of [originalLogin,anotherLogin]) {
        await launcher(old,'projects',{},[401]);
        await launcher(old,'bind',{projectId:a,bindingId:randomUUID()},[401]);
    }
    assert.deepEqual(await projects(separate),[[b,write]]);
    assert.deepEqual(await projects(unaffectedFolder),[[b,write]]);
    assert.deepEqual(rows((await launcher(unaffectedLogin,'projects')).items),[[b,write]]);
    console.log('PASS rotation rejects unauthorized, revoked and stale attempts, one concurrent winner invalidates only its own credentials');

    phase='rotated key history, permissions and audit';
    const rotated=remote(origin,replacement);
    assert.deepEqual(await projects(rotated),mixed.slice().sort());
    await rotated.tool(snapshot,{},denied);
    await rotated.tool(commit,{...message,projectId:b},/forbidden/);
    assert.deepEqual(await rotated.tool(receipt,{projectId:a,requestId:proofId}),before);
    const [oldVersion]=(await rotated.tool('get_knowledge_history',{projectId:a,itemId:before.itemId})).items;
    assert.equal(oldVersion.commitId,before.commitId);
    const successor=await loginFor({token:replacement});
    await bind(successor,a);
    await bind(successor,b);
    assert.equal(data("SELECT count(*) FROM audit_log WHERE action='connector.rotated'"),'2');
    assert.equal(data("SELECT count(DISTINCT c.project_id) FROM audit_log l JOIN connectors c "+
        "ON c.id=l.object_id AND c.project_id=l.project_id WHERE l.action='connector.rotated' "+
        "AND l.result='success' AND c.key_id='"+keyId+"'"),'2');
    assert.equal(data("SELECT count(*) FROM audit_log a WHERE to_jsonb(a)::text ~ 'nc[ml]_[A-Fa-f0-9]{64}'"),'0');
    console.log('PASS rotation preserves key and grant identity, project scopes, history, receipts and one sanitized audit event per project');
}

fixture(run).catch(err=>{
    // Never emit raw responses, submitted headers or temporary credentials.
    const line=err.stack?.match(/core-multiproject\.cjs:(\d+):/)?.[1];
    const message=String(err.message).replace(/nc[ml]_[A-Za-z0-9_-]+/gi,'[redacted]');
    console.error('FAIL '+phase+(line?' (line '+line+')':'')+' '+message.slice(0,280));
    process.exitCode=1;
});
