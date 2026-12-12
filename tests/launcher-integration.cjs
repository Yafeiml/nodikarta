// node tests/launcher-integration.cjs <published Core DLL> [absolute path to packaged cli.cjs]
// Runs only against core-activity's temporary loopback Core and PostgreSQL database.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {once}=require('node:events');
const {createInterface}=require('node:readline');
const {pathToFileURL}=require('node:url');
const fixture=require('./core-activity.cjs');
const {remote}=require('./core-connectors.cjs');

// The fixture reserves argv[3] for a previous Core build, never pass it the CLI.
const [override,...rest]=process.argv.splice(3);
const cli=override??path.resolve(__dirname,'../launcher/cli.cjs');
const secrets=new Set();
let phase='fixture startup';
function checkOutput(value) {
    assert.ok(!/ncm_[a-f0-9]{64}/i.test(value)&&![...secrets].some(s=>value.includes(s)),'Credential exposed');
}
function deadline(promise,ms) {
    let timer;
    return Promise.race([promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Deadline exceeded')),ms);
    })]).finally(()=>clearTimeout(timer));
}

async function run({origin,admin,submitForm,data}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const tmp=fs.realpathSync.native(os.tmpdir());
    const root=fs.mkdtempSync(path.join(tmp,'nodicarta-cli-'));
    const workspace=path.join(root,'design studio'), child=path.join(workspace,'draft');
    const other=path.join(root,'第二项目'), empty=path.join(root,'unbound');
    const home=path.join(root,'state'), user=path.join(root,'profile');
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
        !/^(?:NODICARTA_.*|HOME|LOCALAPPDATA|APPDATA|USERPROFILE|NODE_OPTIONS)$/i.test(key)));
    Object.assign(env,{NODICARTA_HOME:home,HOME:user,LOCALAPPDATA:user,APPDATA:user,USERPROFILE:user});
    const sessions=[];
    function command(cwd,args,expected=0,input='') {
        const result=spawnSync(process.execPath,[cli,...args],{input,env,cwd,encoding:'utf8',windowsHide:true,timeout:30000});
        checkOutput(result.stdout+'\n'+result.stderr);
        assert.equal(result.status,expected,args[0]+' exit status');
        return result.stdout;
    }
    async function launch(cwd,roots=null) {
        const proc=spawn(process.execPath,[cli,'mcp'],{env,cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
        const stopped=once(proc,'close');
        let errors='',counter=0;
        proc.stderr.setEncoding('utf8').on('data',s=>errors+=s);
        proc.stdin.on('error',()=>{}); // An early exit is reported by EOF or stopped.
        sessions.push(async()=>{
            let code;
            try { proc.stdin.end(); [code]=await deadline(stopped,6000); }
            finally { if (proc.exitCode===null) proc.kill(); }
            checkOutput(errors);
            assert.equal(code,0,'MCP exit');
        });
        const source=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
        const send=msg=>proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
        const host={roots};
        async function rpc(method,params={}) {
            const id=++counter;
            send({id,method,params});
            for (;;) {
                const line=await deadline(source.next(),20000);
                assert.ok(!line.done,'Unexpected MCP EOF');
                checkOutput(line.value);
                const reply=JSON.parse(line.value);
                if (reply.method==='roots/list') {
                    assert.ok(host.roots && method!=='initialize','Unexpected roots request');
                    send({id:reply.id,result:{roots:host.roots.map(dir=>({uri:pathToFileURL(dir).href}))}});
                    continue;
                }
                assert.equal(reply.id,id);
                assert.ok(reply.result&&!reply.error,'Expected an MCP result');
                return reply.result;
            }
        }
        const hello=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:roots?{roots:{listChanged:true}}:{},
            clientInfo:{name:'test-host',version:'1.0.0'}});
        assert.ok(hello.capabilities.tools);
        send({method:'notifications/initialized'});
        host.tools=async()=> (await rpc('tools/list')).tools.map(t=>t.name);
        host.call=async(name,args={},expectError=false)=>{
            const result=await rpc('tools/call',{name,arguments:args});
            assert.equal(!!result.isError,expectError,name+' result');
            const value=result.content?.find(c=>c.type==='text')?.text;
            if (expectError || name==='nodicarta_status') return value;
            return result.structuredContent??JSON.parse(value);
        };
        return host;
    }
    async function project(name) {
        const requestId=randomUUID();
        await submitForm('/projects',{name,requestId});
        return data("SELECT id FROM projects WHERE request_id='"+requestId+"'");
    }
    async function post(handler,fields) {
        const html=await (await admin('/connectors')).text();
        const csrf=html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
        return admin('/connectors?handler='+handler,{method:'POST',body:new URLSearchParams({...fields,__RequestVerificationToken:csrf})});
    }
    async function grant(projectId,accessMode) {
        const requestId=randomUUID();
        const res=await post('Create',{projectId,name:'QA '+requestId,accessMode,requestId});
        assert.equal(res.status,200);
        const token=(await res.text()).match(/id="connector-token"[^>]*value="(ncm_[0-9A-F]{64})"/)?.[1];
        assert.ok(token);
        secrets.add(token);
        return {projectId,accessMode,token,id:data("SELECT id FROM connectors WHERE request_id='"+requestId+"'")};
    }
    const revoke=async g=>assert.equal((await post('Revoke',{connectorId:g.id,projectId:g.projectId})).status,302);
    const change=body=>({title:'Shared title',body,evidence:'Synthetic fixture',requestId:randomUUID()});
    try {
        phase='temporary grants';
        for (const dir of [child,other,empty,user]) fs.mkdirSync(dir,{recursive:true,mode:0o700});
        const a=await grant(await project('Alpha'),'readWrite');
        const b=await grant(await project('Beta'),'readOnly');
        // Seed a conflicting record in B. The temporary writer is revoked before any CLI login.
        const seed=await grant(b.projectId,'readWrite');
        const original=await remote(origin,seed.token).tool('submit_knowledge_commit',change('Beta only'));
        await revoke(seed);
        phase='login and bind';
        for (const g of [a,b]) {
            const result=command(empty,['login',origin,'--token-stdin'],0,g.token+'\n');
            assert.ok(result.includes(g.projectId)&&result.includes(g.accessMode));
        }
        command(empty,['bind'],1);
        command(empty,['status'],2);
        for (const [dir,g] of [[workspace,a],[other,b]]) {
            command(dir,['bind',g.projectId]);
            const status=command(dir,['status']);
            assert.ok(status.includes(g.projectId)&&status.includes(g.accessMode)&&status.includes('Verified by Core'));
        }
        assert.ok(command(child,['status']).includes(a.projectId));
        assert.deepEqual(fs.readdirSync(workspace),['draft']);
        assert.deepEqual(fs.readdirSync(other),[]);
        console.log('PASS two private logins, ambiguous bind denied, two folder bindings and Core status');

        phase='stdio and project scopes';
        const writer=await launch(child);
        // Deliberately launch a roots-aware session in A, but give it B as its sole workspace.
        const reader=await launch(workspace,[other]);
        const save='submit_knowledge_commit', history='get_knowledge_history';
        assert.ok((await writer.tools()).includes(save));
        assert.ok(!(await reader.tools()).includes(save));
        for(const [host,g] of [[writer,a],[reader,b]]) {
            const {items}=await host.call('list_projects');
            assert.deepEqual(items.map(p=>[p.projectId,p.accessMode]),[[g.projectId,g.accessMode]]);
        }
        const input=change('Alpha only');
        const saved=await writer.call(save,input);
        assert.equal(saved.outcome,'saved');
        assert.equal((await writer.call(save,input)).commitId,saved.commitId);
        assert.equal((await writer.call(history,{itemId:saved.itemId})).items[0].body,input.body);
        assert.equal((await reader.call(history,{itemId:original.itemId})).items[0].body,'Beta only');
        assert.deepEqual((await reader.call(history,{itemId:saved.itemId})).items,[]);
        assert.deepEqual((await writer.call(history,{itemId:original.itemId})).items,[]);
        await reader.call(save,change('Rejected'),true);
        await writer.call(save,{...change('Wrong project'),itemId:original.itemId,baseVersion:1},true);
        assert.equal((await reader.call(history,{itemId:original.itemId})).items.length,1);
        console.log('PASS cwd and roots sessions, isolated reads, idempotent write and read-only/cross-project rejection');

        phase='unbound and switched roots';
        const unbound=await launch(empty);
        assert.deepEqual(await unbound.tools(),['nodicarta_status']);
        assert.match(await unbound.call('nodicarta_status'),/bind/);
        await unbound.call(history,{itemId:saved.itemId,roots:[workspace]},true);
        const multi=await launch(workspace,[workspace,other]);
        assert.deepEqual(await multi.tools(),['nodicarta_status']);
        reader.roots=[workspace];
        await reader.call(save,change('Stale root'),true);
        assert.deepEqual(await reader.tools(),['nodicarta_status']);
        console.log('PASS unbound, ambiguous and changed roots fail closed');

        phase='unbind, rebind and revocation';
        command(workspace,['unbind']);
        command(child,['status'],2);
        await writer.call(save,change('Stale writer'),true);
        command(workspace,['bind',a.projectId]);
        assert.deepEqual(await writer.tools(),['nodicarta_status']);
        const fresh=await launch(child);
        assert.equal((await fresh.call(history,{itemId:saved.itemId})).items.length,1);
        await revoke(a);
        command(child,['status'],1);
        await fresh.call(save,change('Revoked'),true);
        assert.deepEqual(await fresh.tools(),['nodicarta_status']);
        command(other,['status']);
        for (const g of [a,b]) {
            assert.equal(data("SELECT count(*) FROM knowledge_versions WHERE project_id='"+g.projectId+"'"),'1');
            command(empty,['logout',g.projectId]);
        }
        assert.ok(!command(empty,['projects']).includes(a.projectId));
        console.log('PASS unbind, stale process after rebind, fresh connection, Core revocation, unaffected sibling and logout');
    } finally {
        const stopped=await Promise.allSettled(sessions.map(stop=>stop()));
        assert.equal(path.dirname(root),tmp);
        assert.ok(path.basename(root).startsWith('nodicarta-cli-'));
        fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
        assert.ok(stopped.every(x=>x.status==='fulfilled'),'CLI cleanup');
    }
}

if (!process.argv[2] || !path.isAbsolute(cli) || rest.length || !fs.existsSync(cli)) {
    console.error('Usage: node tests/launcher-integration.cjs <Core DLL> [absolute path to cli.cjs]');
    process.exitCode=1;
} else fixture(run).catch(err=>{
    // A test assertion can carry a serialized response. Report only the phase and local line number.
    const line=err.stack?.match(/launcher-integration\.cjs:(\d+):/)?.[1];
    console.error('FAIL launcher integration at '+phase+(line?' (line '+line+')':''));
    process.exitCode=1;
});
