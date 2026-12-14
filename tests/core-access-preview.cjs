// node tests/core-access-preview.cjs path/to/published/ProjectHub.Core.dll
// Runs entirely on loopback, using disposable PostgreSQL data and synthetic keys.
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
    const id=await project('Northwind'),foreign=await project('Contoso');
    const csrf=(await (await admin('/connectors')).text()).match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    const post=(path,fields,token=csrf)=>admin(path,{method:'POST',body:new URLSearchParams({__RequestVerificationToken:token,...fields})});
    async function issue(name,mode){
        const requestId=randomUUID();
        const reply=await post('/connectors?handler=Create',{name,requestId,projectIds:id,accessModes:mode});
        assert.equal(reply.status,200);
        const key=(await reply.text()).match(/id="connector-token"[^>]*value="(ncm_[a-fA-F0-9]{64})"/)?.[1];
        assert.ok(key);
        return {client:remote(origin,key),keyId:data("SELECT id FROM connector_keys WHERE request_id='"+requestId+"'")};
    }
    const writer=await issue('Engineering','readWrite'),reader=await issue('Analyst','readOnly');
    const support=await issue('Support','support'),published=await issue('Documentation','published');
    const path=({keyId,memberId},project=id)=>'/access-preview?'+(keyId?'keyId='+keyId:'memberId='+memberId)+'&projectId='+project;
    const query=async (identity,keyword)=>{
        const res=keyword==null?await admin(path(identity)):await post(path(identity),{keyword});
        assert.equal(res.status,200);
        const html=await res.text();
        assert.ok(!html.includes('ncm_') && !html.includes('token_digest'));
        return html;
    };
    const privateText='Restricted engineering policy';
    const source='Warehouse protocol';
    const publicText='Delivery takes three days.';
    const commit=await writer.client.tool('submit_knowledge_commit',{requestId:randomUUID(),title:'Shipping contract',body:privateText,evidence:source});
    const draft=await writer.client.tool('propose_publication',{requestId:randomUUID(),commitId:commit.commitId,title:'Shipping time',body:publicText});
    const api=await writer.client.tool('propose_api_change',{requestId:randomUUID(),method:'GET',route:'/api/orders/{id}',
        purpose:'Order status',release:'3.0.0',parameters:'id:uuid',returns:'amount:number,state:string'});
    assert.equal((await post('/apis?handler=Review',{projectId:id,id:api.id,decision:'release'})).status,302);
    await writer.client.tool('publish_asset',{requestId:randomUUID(),name:'Sample proof',purpose:'Review',
        fileName:'proof.svg',contentBase64:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')});
    const review=decision=>post('/publications?handler=Review',{id:draft.id,projectId:id,decision});
    const before=()=>data('SELECT (SELECT count(*) FROM connector_keys),(SELECT count(*) FROM connectors),(SELECT count(*) FROM knowledge_versions)');
    const baseline=before();
    phase='route isolation';
    assert.equal((await fetch(origin+path(writer),{redirect:'manual'})).status,302);
    assert.equal((await admin(path(writer,foreign))).status,404);
    assert.equal((await admin(path(writer)+'&memberId='+randomUUID())).status,400);
    assert.equal((await admin(path(writer)+'&projectId='+foreign)).status,400);
    assert.equal((await admin(path(support)+'&audience=internal')).status,400);
    assert.equal((await post(path(support),{keyword:'shipping'},'')).status,400);
    assert.equal((await post(path(support),{keyword:'a'.repeat(513)})).status,400);
    assert.ok((await (await admin('/connectors')).text()).includes('/access-preview?keyId='+writer.keyId));
    assert.ok(!(await query(support)).includes(publicText));
    assert.equal((await review('publish')).status,302);
    phase='grant projection';
    const tools=async identity=>(await identity.client.rpc('tools/list',{})).tools.map(t=>t.name).sort();
    for(const identity of [writer,reader,support,published]){
        const html=await query(identity,'shipping');
        const back=html.match(/name="returnUrl"[^>]*value="([^"]+)"/)?.[1];
        assert.equal(back?.replaceAll('&amp;','&'),path(identity));
        assert.deepEqual([...html.matchAll(/<code data-preview-tool[^>]*>(\w+)<\/code>/g)].map(m=>m[1]).sort(),await tools(identity));
        if(identity===support){
            assert.ok(html.includes('data-support-access') && !html.includes('X-Nodicarta-Customer'));
            assert.ok(!html.includes('data-preview-tool>get_feedback_status'));
            assert.ok(!html.includes('data-preview-tool>confirm_feedback_result'));
        }
        const internal=identity===writer||identity===reader;
        assert.equal(html.includes('data-preview-tool>list_publications</code>'),internal);
        assert.equal(html.includes(privateText),internal);
        assert.equal(html.includes(source),internal);
        assert.ok(html.includes('data-count="knowledge">1<'));
        for(const count of ['assets','apis'])assert.ok(html.includes('data-count="'+count+'">'+Number(internal)+'<'));
        if(!internal){
            assert.ok(html.includes(publicText));
            assert.ok(!html.includes(commit.commitId) && !html.includes(commit.itemId));
            assert.ok(!(await query(identity,'Restricted')).includes('<article>'));
        }
    }
    console.log('PASS four audience projections match MCP, hidden evidence, no elevation or cross-project access');
    phase='team and effective grants';
    const memberId=randomUUID(),groupId=randomUUID(),member={memberId};
    const owner=data('SELECT id FROM owner_account');
    data("INSERT INTO team_members(id,owner_id,username,invite_expires_at,invite_digest) VALUES('"+memberId+"','"+owner+"','Reviewer',now()+interval '1 day',decode('AABB','hex'));"+
         "INSERT INTO team_projects(member_id,project_id,access_mode,audience) VALUES('"+memberId+"','"+id+"','readOnly','published')");
    assert.equal((await admin(path(member))).status,404);
    data("UPDATE team_members SET joined_at=now(),invite_digest=NULL,password_hash='unused' WHERE id='"+memberId+"'");
    assert.ok((await (await admin('/team')).text()).includes('/access-preview?memberId='+memberId));
    assert.ok((await query(member)).includes(publicText));
    assert.ok(!(await query(member)).includes(privateText));
    data("INSERT INTO access_groups(id,owner_id,name) VALUES('"+groupId+"','"+owner+"','Developers');"+
         "INSERT INTO group_members(group_id,member_id) VALUES('"+groupId+"','"+memberId+"');"+
         "INSERT INTO group_projects(group_id,project_id,access_mode,audience) VALUES('"+groupId+"','"+id+"','readWrite','internal'),('"+groupId+"','"+foreign+"','readOnly','internal')");
    const expanded=await query(member,'shipping');
    assert.ok(expanded.includes(privateText) && expanded.includes('submit_knowledge_commit') && expanded.includes('Contoso'));
    assert.equal((await admin(path(member,foreign))).status,200);
    data("DELETE FROM group_members WHERE member_id='"+memberId+"'");
    assert.ok(!(await query(member)).includes(privateText));
    assert.equal((await admin(path(member,foreign))).status,404);
    data("UPDATE team_members SET removed_at=now(),password_hash=NULL WHERE id='"+memberId+"'");
    assert.equal((await post(path(member),{keyword:'shipping'})).status,404);
    console.log('PASS pending member blocked, direct and group grants, project switching, removal and downgrade');
    phase='withdrawal and revocation';
    assert.equal((await review('withdraw')).status,302);
    assert.ok(!(await query(support,'shipping')).includes(publicText));
    assert.equal((await post('/connectors?handler=Revoke',{connectorId:support.keyId})).status,302);
    assert.equal((await admin(path(support))).status,404);
    assert.equal((await post(path(support),{keyword:'shipping'})).status,404);
    assert.equal(before(),baseline);
    console.log('PASS withdrawn material hidden, stale URL/form denied, no new keys, grants or knowledge');
    phase='superseded source';
    const next=await writer.client.tool('propose_publication',{requestId:randomUUID(),commitId:commit.commitId,title:'Shipping time',body:publicText});
    assert.equal((await post('/publications?handler=Review',{projectId:id,id:next.id,decision:'publish'})).status,302);
    assert.ok((await query(published)).includes(publicText));
    await writer.client.tool('submit_knowledge_commit',{requestId:randomUUID(),itemId:commit.itemId,baseVersion:1,
        title:'Shipping contract',body:'Terms under review',evidence:source});
    const stale=await query(published,'shipping');
    assert.ok(!stale.includes(publicText) && stale.includes('data-count="knowledge">0<'));
    console.log('PASS outdated public text omitted when the source changes');
}
fixture(run).catch(e=>{console.error('FAIL',phase,e.message,e.stack?.match(/core-access-preview\.cjs:\d+/)?.[0]);process.exitCode=1});
