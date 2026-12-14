// node tests/core-key-projects.cjs <published ProjectHub.Core.dll>
// Synthetic keys and projects on the disposable loopback PostgreSQL fixture.
'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');

const read='readOnly', write='readWrite', published='published', support='support';
const snapshot='get_project_snapshot', search='search_project_knowledge', history='get_knowledge_history';
const commit='submit_knowledge_commit', submit='submit_feedback', detail='get_feedback_detail';
const publicTools=['list_projects',snapshot,search].sort();
const supportTools=[...publicTools,submit].sort();
const tools=async client=>(await client.rpc('tools/list',{})).tools;
const names=async client=>(await tools(client)).map(t=>t.name).sort();
const blocked=async client=>assert.equal((await client.request('tools/list',{})).status,401);
const uuid=/^[0-9a-f-]{36}$/;
let phase='setup';

// A public or support grant remains readOnly in storage. Internal grants keep
// the original wire shape so old single-project clients still recognize them.
function grants(items,expected) {
    const actual=items.map(({projectId,accessMode,audience})=>[projectId,accessMode,audience]);
    assert.deepEqual(actual.sort(),expected.map(([id,mode])=>mode===published || mode===support
        ? [id,read,mode] : [id,mode,undefined]).sort());
}
const projects=async (client,expected)=>grants((await client.tool('list_projects',{})).items,expected);

async function run({origin,admin,submitForm,data}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{requestId,name});
        const id=data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
        assert.match(id,uuid);
        return id;
    }
    const a=await project('Alpha'), b=await project('Beta'), c=await project('Gamma');
    const d=await project('Delta'), outside=await project('Outside');
    const csrf=(await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    function post(path,fields,permissions=[],feedback=[]) {
        const body=new URLSearchParams({__RequestVerificationToken:csrf,...fields});
        for(const [id,mode] of permissions) {
            body.append('projectIds',id);
            body.append('accessModes',mode);
        }
        for(const id of feedback) body.append('feedbackProjectIds',id);
        return admin(path,{method:'POST',body});
    }
    const manage=(handler,...args)=>post('/connectors?handler='+handler,...args);
    async function credential(response) {
        assert.equal(response.status,200);
        assert.match(response.headers.get('cache-control')||'',/no-store/);
        const token=(await response.text()).match(/id="connector-token"[^>]*value="(ncm_[0-9A-F]{64})"/)?.[1];
        assert.ok(token,'expected one-time credential');
        return {token,...remote(origin,token),pin:projectId=>remote(origin,token,{'X-Nodicarta-Project':projectId})};
    }
    async function issue(name,permissions,{legacy=false,feedback=[]}={}) {
        const fields={name,requestId:randomUUID()};
        if(legacy) [fields.projectId,fields.accessMode]=permissions[0];
        const client=await credential(await manage('Create',fields,legacy?[]:permissions,feedback));
        const keyId=data("SELECT id FROM connector_keys WHERE request_id='"+fields.requestId+"'");
        assert.match(keyId,uuid);
        return {...client,keyId,revoke:()=>manage('Revoke',{connectorId:keyId}),
            update:(keyVersion,rows,ids)=>manage('Update',{keyId,keyVersion},rows,ids)};
    }
    async function launcher(token,action,params={},status=200) {
        const response=await fetch(origin+'/launcher/'+action,{method:'POST',redirect:'manual',
            headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(params)});
        assert.equal(response.status,status,action);
        if(response.ok) return response.json();
    }
    async function bind(login,projectId,mode) {
        const reply=await launcher(login,'bind',{projectId,bindingId:randomUUID()});
        grants([reply],[[projectId,mode]]);
        assert.ok(/^ncm_/.test(reply.token));
        const folder=remote(origin,reply.token);
        await projects(folder,[[projectId,mode]]);
        return folder;
    }
    const legacy=await issue('Existing read only',[[a,read]],{legacy:true});
    const retired=await issue('Retired',[[a,write]],{legacy:true});
    assert.equal((await retired.revoke()).status,302);
    await blocked(retired);

    phase='mixed key creation';
    const initial=[[a,write],[b,read],[c,published],[d,support]];
    const key=await issue('Mixed',initial);
    const alpha=key.pin(a), beta=key.pin(b), gamma=key.pin(c), delta=key.pin(d);
    function audit(action,rows) {
        const actual=data("SELECT l.project_id,l.detail FROM audit_log l JOIN connectors g "+
            "ON g.id=l.object_id AND g.project_id=l.project_id WHERE g.key_id='"+key.keyId+
            "' AND l.action='"+action+"' AND l.result='success' ORDER BY l.project_id");
        assert.equal(actual,rows.map(([id,mode])=>id+'|'+mode).sort().join('\n'));
    }
    audit('connector.created',initial);
    await projects(key,initial);
    const union=await tools(key);
    for(const t of union.filter(t=>t.name!=='list_projects'))
        assert.ok(t.inputSchema.required?.includes('projectId'),t.name);
    assert.ok(union.some(t=>t.name===commit) && union.some(t=>t.name===submit));
    for(const [id,mode] of initial) {
        const pinned=key.pin(id);
        await projects(pinned,[[id,mode]]);
        const html=await (await admin('/access-preview?keyId='+key.keyId+'&projectId='+id)).text();
        const preview=[...html.matchAll(/<code data-preview-tool[^>]*>(\w+)<\/code>/g)].map(m=>m[1]).sort();
        assert.deepEqual(preview,await names(pinned));
    }
    assert.deepEqual(await names(gamma),publicTools);
    assert.deepEqual(await names(delta),supportTools);
    assert.ok((await names(beta)).includes(history) && !(await names(beta)).includes(commit));
    assert.ok((await names(alpha)).includes(commit) && !(await names(alpha)).includes(submit));
    await key.tool(snapshot,{},/invalid_argument/);
    await key.tool(snapshot,{projectId:outside},/forbidden/);
    assert.equal((await key.pin(outside).request('tools/list',{})).status,403);
    assert.equal((await admin('/access-preview?keyId='+key.keyId+'&projectId='+outside)).status,404);
    await delta.tool(snapshot,{projectId:a},/forbidden/);
    await alpha.tool(snapshot,{projectId:d},/forbidden/);
    console.log('PASS one mixed key, project selectors, pinned tools and matching per-project previews');

    phase='knowledge and published projections';
    const seed=await issue('Fixture publisher',[[b,write],[c,write],[d,write]]);
    const note={title:'Private inventory',body:'Warehouse notes',evidence:'Internal proof'};
    const saved=await key.tool(commit,{projectId:a,...note,requestId:randomUUID()});
    assert.equal(saved.outcome,'saved');
    for(const projectId of [b,c,d,outside])
        await key.tool(commit,{projectId,...note,requestId:randomUUID()},/forbidden/);
    assert.equal(data('SELECT count(*) FROM knowledge_versions'),'1');
    async function publish(projectId,label) {
        const record=await seed.tool(commit,{projectId,...note,requestId:randomUUID()});
        const draft=await seed.tool('propose_publication',{projectId,requestId:randomUUID(),
            commitId:record.commitId,title:'Collection',body:label});
        assert.equal((await post('/publications?handler=Review',{projectId,id:draft.id,decision:'publish'})).status,302);
        return record.itemId;
    }
    const itemB=await publish(b,'Tuesday'), itemC=await publish(c,'Wednesday'), itemD=await publish(d,'Thursday');
    const internal=async (client,itemId)=>{
        const rows=(await client.tool(history,{itemId})).items;
        assert.deepEqual(rows.map(r=>r.evidence),[note.evidence]);
    };
    await internal(beta,itemB);
    for(const [projectId,itemId,answer] of [[c,itemC,'Wednesday'],[d,itemD,'Thursday']]) {
        const result=await key.tool(snapshot,{projectId});
        assert.equal(result.audience,published);
        assert.deepEqual(result.items.map(row=>row.body),[answer]);
        assert.deepEqual(Object.keys(result.items[0]).sort(),['body','publishedAt','title']);
        assert.deepEqual((await key.tool(search,{projectId,query:'Collection'})).items,result.items);
        assert.deepEqual((await key.tool(search,{projectId,query:'Warehouse'})).items,[]);
        await key.tool(history,{projectId,itemId},/forbidden/);
        await key.tool('list_assets',{projectId},/forbidden/);
        await key.tool('get_project_brief',{projectId},/forbidden/);
    }
    phase='submit-only support';
    const report={requestId:randomUUID(),summary:'Counter was closed'};
    for(const projectId of [a,b,c,outside]) await key.tool(submit,{projectId,...report},/forbidden/);
    await gamma.tool(submit,{projectId:d,...report},/forbidden/);
    const {feedbackId}=await key.tool(submit,{projectId:d,...report});
    assert.match(feedbackId,uuid);
    assert.deepEqual(await delta.tool(submit,report),{received:true,replay:true});
    assert.equal((await seed.tool(detail,{projectId:d,feedbackId})).ticket.summary,report.summary);
    await key.tool(detail,{projectId:a,feedbackId},/not_found/);
    for(const name of ['list_feedback','list_my_feedback','get_feedback_status',detail,'claim_feedback','confirm_feedback_result'])
        await key.tool(name,{projectId:d,feedbackId},/forbidden/);
    assert.equal(data('SELECT count(*) FROM feedback_tickets'),'1');
    console.log('PASS internal reads and writes, published answers, support submission without private ticket access');

    phase='per-project changes and directory isolation';
    const login=await launcher(key.token,'login');
    grants(login.items,initial);
    const session=login.loginToken;
    await launcher(session,'bind',{bindingId:randomUUID(),projectId:outside},403);
    const x=await bind(session,a,write), y=await bind(session,b,read), z=await bind(session,c,published);
    const another=(await launcher(key.token,'login')).loginToken;
    const s=await bind(session,d,support), second=await bind(another,d,support);
    await s.tool(detail,{feedbackId},/forbidden/);
    await x.tool(history,{projectId:b,itemId:itemB},/forbidden/);
    const activeIds=()=>data("SELECT project_id,id FROM connectors WHERE key_id='"+key.keyId+"' AND revoked_at IS NULL ORDER BY project_id");
    const before=activeIds();
    // Deliberately reorder the rows. All three changing grants keep readOnly.
    const switched=[[d,read],[c,support],[a,write],[b,published]];
    assert.equal((await key.update(1,[[a,write],[a,support]])).status,400);
    assert.equal((await key.update(1,switched)).status,302);
    assert.equal((await key.update(1,initial)).status,409);
    assert.equal(activeIds(),before);
    audit('connector.permission',[[d,read],[c,support],[b,published]]);
    await projects(key,switched);
    grants((await launcher(session,'projects')).items,switched);
    for(const old of [y,z,s,second]) await blocked(old);
    await internal(x,saved.itemId);
    assert.deepEqual(await names(beta),publicTools);
    assert.deepEqual((await beta.tool(snapshot,{})).items.map(r=>r.body),['Tuesday']);
    await beta.tool(history,{itemId:itemB},/forbidden/);
    assert.deepEqual(await names(gamma),supportTools);
    const otherReport=await gamma.tool(submit,report);
    assert.ok(otherReport.received && !otherReport.replay);
    assert.notEqual(otherReport.feedbackId,feedbackId);
    await seed.tool(detail,{projectId:d,feedbackId:otherReport.feedbackId},/not_found/);
    await internal(delta,itemD);
    await delta.tool(submit,report,/forbidden/);
    await delta.tool(detail,{feedbackId},/forbidden/);
    const newB=await bind(another,b,published), newC=await bind(session,c,support), newD=await bind(session,d,read);
    const edits=[[d,write],[a,read],[c,support]];
    assert.equal((await key.update(2,edits)).status,302);
    await projects(key,edits);
    await blocked(x);
    await blocked(newB);
    await blocked(newD);
    await alpha.tool(commit,{...note,requestId:randomUUID()},/forbidden/);
    assert.equal((await delta.tool(detail,{feedbackId})).ticket.summary,report.summary);
    assert.equal((await beta.request('tools/list',{})).status,403);
    assert.deepEqual(await names(newC),supportTools);
    assert.equal((await key.update(3,initial)).status,302);
    await blocked(newC);
    await blocked(newB);
    await blocked(y);
    await blocked(x);
    await projects(key,initial);
    await delta.tool(detail,{feedbackId},/forbidden/);
    assert.equal(data("SELECT count(*),count(revoked_at) FROM connectors WHERE project_id='"+b+"' AND key_id='"+key.keyId+"'"),'2|1');
    console.log('PASS audience-only changes, read/write transitions, selective directory invalidation and explicit regrant');

    phase='rotation and revocation';
    const folders=[];
    for(const [id,mode] of initial) folders.push(await bind(session,id,mode));
    const preRotation=activeIds();
    const rotated=await credential(await manage('Rotate',{keyId:key.keyId,keyVersion:4}));
    assert.equal(activeIds(),preRotation);
    for(const old of [key,...folders]) await blocked(old);
    await launcher(session,'projects',{},401);
    await projects(rotated,initial);
    await internal(rotated.pin(a),saved.itemId);
    await rotated.tool(detail,{projectId:d,feedbackId},/forbidden/);
    assert.deepEqual(await names(rotated.pin(c)),publicTools);
    const replacement=(await launcher(rotated.token,'login')).loginToken;
    const folder=await bind(replacement,d,support);
    assert.deepEqual(await names(folder),supportTools);
    assert.equal((await key.revoke()).status,302);
    await blocked(folder);
    await blocked(rotated);
    await launcher(replacement,'projects',{},401);
    assert.equal((await key.update(6,initial)).status,409);
    await blocked(retired);
    await projects(legacy,[[a,read]]);
    await internal(legacy,saved.itemId);
    await legacy.tool(commit,{...note,requestId:randomUUID()},/forbidden/);
    console.log('PASS rotation preserves mixed scopes, revocation closes all sessions, legacy read-only and revoked keys stay restricted');

    phase='per-project feedback checkbox';
    const publicRows=[[a,published],[b,published]];
    const toggled=await issue('Feedback checkbox',publicRows,{feedback:[b]});
    await projects(toggled,[[a,published],[b,support]]);
    assert.deepEqual(await names(toggled.pin(a)),publicTools);
    assert.deepEqual(await names(toggled.pin(b)),supportTools);

    const invalid=()=>({name:'Invalid feedback',requestId:randomUUID()});
    const keyCount=data('SELECT count(*) FROM connector_keys');
    assert.equal((await manage('Create',{...invalid(),projectId:a,accessMode:published},[],[a])).status,400);
    for(const [mode,ids] of [
        [read,[a]], [write,[a]], [support,[a]], [published,[a,outside]],
        [published,[a,a.toUpperCase()]], [published,[a.replaceAll('-','')]],
        [published,['not-a-uuid']], [published,['']], [published,['00000000-0000-0000-0000-000000000000']]
    ]) {
        const rows=[[a,mode]];
        assert.equal((await manage('Create',invalid(),rows,ids)).status,400,'create '+mode+' '+ids);
        assert.equal((await toggled.update(1,rows,ids)).status,400,'update '+mode+' '+ids);
    }
    assert.equal(data('SELECT count(*) FROM connector_keys'),keyCount);
    await projects(toggled,[[a,published],[b,support]]);

    assert.equal((await toggled.update(1,publicRows,[a])).status,302);
    await projects(toggled,[[a,support],[b,published]]);
    assert.deepEqual(await names(toggled.pin(a)),supportTools);
    assert.deepEqual(await names(toggled.pin(b)),publicTools);
    assert.equal((await toggled.update(2,publicRows,[b,a])).status,302);
    await projects(toggled,[[a,support],[b,support]]);
    const internalRows=[[a,read],[b,write]];
    assert.equal((await toggled.update(3,internalRows)).status,302);
    await projects(toggled,internalRows);
    assert.ok(!(await names(toggled)).includes(submit));
    assert.equal((await toggled.update(4,publicRows,[a,b])).status,302);
    await projects(toggled,[[a,support],[b,support]]);
    assert.deepEqual(await names(toggled),supportTools);
    assert.equal((await toggled.update(5,publicRows)).status,302);
    await projects(toggled,publicRows);
    assert.deepEqual(await names(toggled),publicTools);
    // The older support value can coexist with a checkbox on a different project.
    assert.equal((await toggled.update(6,[[a,support],[b,published]],[b])).status,302);
    await projects(toggled,[[a,support],[b,support]]);
    console.log('PASS feedback checkbox creation, toggles, internal transitions and invalid feedback rejection');
}

fixture(run).catch(error=>{
    const line=error.stack?.match(/core-key-projects\.cjs:(\d+):/)?.[1];
    const message=String(error.message).replace(/nc[mluf]_[a-z0-9_-]+/gi,'[redacted]');
    console.error('FAIL '+phase+(line?' (line '+line+')':'')+' '+message.slice(0,240));
    process.exitCode=1;
});
