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
const keyHint=key=>key.slice(0,8)+'••••'+key.slice(-4);
let phase='fixture startup';
function checkOutput(value) {
    assert.ok(!/nc[ml]_[a-f0-9]{64}/i.test(value)&&
        ![...secrets].some(s=>value.includes(s)||value.includes(s.slice(8,-4))),'Credential exposed');
}
function deadline(promise,ms) {
    let timer;
    return Promise.race([promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Deadline exceeded')),ms);
    })]).finally(()=>clearTimeout(timer));
}

async function run({origin,admin,submitForm,data}) {
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const {t}=require(path.join(path.dirname(cli),'locale.cjs'));
    const permission=mode=>mode==='readWrite'?t('内部资料 · 读写','Internal · Edit'):t('内部资料 · 只读','Internal · Read');
    const tmp=fs.realpathSync.native(os.tmpdir());
    const root=fs.mkdtempSync(path.join(tmp,'nodicarta-cli-'));
    const workspace=path.join(root,'design studio'), child=path.join(workspace,'draft');
    // A directory can have the same name as a command alias.
    const other=path.join(root,'第二项目'), empty=path.join(root,'b');
    const home=path.join(root,'state'), user=path.join(root,'profile');
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
        !/^(?:NODICARTA_.*|HOME|LOCALAPPDATA|APPDATA|USERPROFILE|NODE_OPTIONS)$/i.test(key)));
    Object.assign(env,{NODICARTA_HOME:home,HOME:user,LOCALAPPDATA:user,APPDATA:user,USERPROFILE:user});
    const sessions=[];
    function command(cwd,args,expected=0,input='') {
        const result=spawnSync(process.execPath,[cli,...args],{input,env,cwd,encoding:'utf8',windowsHide:true,timeout:30000});
        checkOutput(result.stdout+'\n'+result.stderr);
        if (result.status!==expected) console.error(args[0]+' unexpected exit '+result.status+' '+result.stderr.slice(0,180));
        assert.equal(result.status,expected,args[0]+' exit status');
        return expected===1 ? result.stderr : result.stdout;
    }
    async function launch(cwd,roots=null,commandName='mcp',clientInfo={name:'test-host',version:'1.0.0'}) {
        const proc=spawn(process.execPath,[cli,commandName],{env,cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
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
            clientInfo:clientInfo??undefined});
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
        const body=new URLSearchParams({__RequestVerificationToken:csrf});
        for (const [field,value] of Object.entries(fields))
            for (const part of [].concat(value)) body.append(field,part);
        return admin('/connectors?handler='+handler,{method:'POST',body});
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
            assert.ok(result.includes(g.projectId)&&result.includes(permission(g.accessMode)));
            assert.ok(result.includes(t('已添加密钥','API key added')));
            assert.ok(result.includes(t('本机密钥 ID','Local key ID')));
            assert.ok(result.includes(keyHint(g.token)));
        }
        command(empty,['bind'],1);
        command(empty,['status'],2);
        for (const [dir,g] of [[workspace,a],[other,b]]) {
            if (dir===other) {
                command(workspace,['b',g.projectId,'--path',path.relative(workspace,other)]);
                command(workspace,['b',a.projectId,'--path',other],1);
                assert.ok(command(workspace,['status']).includes(a.projectId));
            } else command(dir,['bind',g.projectId]);
            const status=command(dir,['status']);
            assert.ok(status.includes(g.projectId)&&status.includes(permission(g.accessMode)));
            assert.ok(status.includes(t('Core 已确认项目权限','Verified by Core')));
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
        for (const info of [null,{name:'nci_0123456789abcdef',version:'1.0.0'}]) {
            const anonymous=await launch(child,null,'mcp',info);
            assert.ok((await anonymous.tools()).includes(save));
        }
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
        phase='stdio host attribution';
        assert.equal(data(`SELECT client_name,client_version FROM audit_log
            WHERE action='knowledge.commit' AND request_id='${input.requestId}' AND connector_id='${a.id}'`),'test-host|1.0.0');
        assert.equal(data(`SELECT count(DISTINCT action) FROM audit_log WHERE connector_id='${a.id}'
            AND client_name='test-host' AND client_version='1.0.0'
            AND action IN ('connector.lookup','connector.discover','knowledge.history')`),'3');
        assert.equal(data(`SELECT count(*),count(*) FILTER (WHERE client_name IS NULL AND client_version IS NULL)
            FROM audit_log WHERE connector_id='${a.id}' AND action='connector.discover'`),'3|2');
        console.log('PASS sanitized MCP host and version on identity, discovery, reads and writes, anonymous sessions stay unlabelled');
        phase='stdio and project scopes';
        if((await writer.tools()).includes('get_project_brief')) {
            for (const [host,g,own,foreign] of [[writer,a,saved,original],[reader,b,original,saved]]) {
                const brief=await host.call('get_project_brief');
                assert.equal(brief.projectId,g.projectId);
                assert.ok(JSON.stringify(brief).includes(own.itemId));
                assert.ok(!JSON.stringify(brief).includes(foreign.itemId));
            }
            assert.ok((await writer.tools()).includes('list_feedback_groups'));
            assert.ok(!(await reader.tools()).includes('list_feedback_groups'));
            await reader.call('list_feedback_groups',{},true);
            console.log('PASS per-folder project brief and feedback group isolation');
        }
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
        assert.ok(command(workspace,['u']).includes(t('目录已解绑','Directory unbound')));
        assert.ok(command(workspace,['u'],1).includes(t('此目录没有独立绑定','No binding at this exact root')));
        assert.ok(command(child,['s'],2).includes(t('当前目录未绑定项目','Unbound workspace')));
        console.log('PASS native CLI messages on first and repeated unbind, then unbound status');
        await writer.call(save,change('Stale writer'),true);
        command(workspace,['b',a.projectId]);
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

        if (data("SELECT to_regclass('projecthub.launcher_logins') IS NULL")==='t') {
            console.log('PASS legacy Core single-project login');
            return;
        }
        phase='multiple projects via one login';
        const stateText=()=>fs.readFileSync(path.join(home,'state.json'),'utf8');
        const readState=()=>JSON.parse(stateText());
        const make=async(projects,accessModes,name)=>{
            const requestId=randomUUID();
            const result=await post('Create',{requestId,name:name??'QA '+requestId,projectIds:projects,accessModes});
            assert.equal(result.status,200);
            const token=(await result.text()).match(/id="connector-token"[^>]*value="(ncm_[0-9A-F]{64})"/)?.[1];
            assert.ok(token);
            secrets.add(token);
            return {id:data("SELECT id FROM connector_keys WHERE request_id='"+requestId+"'"),token};
        };
        const update=async(g,keyVersion,projectIds,accessModes)=>{
            const res=await post('Update',{keyId:g.id,keyVersion,projectIds,accessModes});
            assert.equal(res.status,302);
        };
        const keyName='主开发';
        const shared=await make([a.projectId,b.projectId],['readWrite','readOnly'],keyName);
        const keyLabel=keyName+' · '+shared.id.slice(0,8);
        const login=()=>command(empty,['l',origin,'--token-stdin'],0,shared.token+'\n');
        const first=login();
        assert.ok(first.includes(a.projectId)&&first.includes(b.projectId));
        assert.ok(first.includes(keyHint(shared.token)));
        assert.equal(first,login());
        assert.equal(readState().bindings.length,0);
        assert.equal(readState().grants.length,1);
        assert.equal(data('SELECT count(*) FROM launcher_logins'),'1');
        command(empty,['b'],1);
        command(workspace,['b',a.projectId]);
        command(other,['bind',b.projectId]);
        assert.equal(data('SELECT count(*) FROM launcher_bindings'),'2');
        const [firstBinding,secondBinding]=readState().bindings;
        assert.notEqual(firstBinding.bindingId,secondBinding.bindingId);
        assert.ok(firstBinding.secret&&secondBinding.secret&&firstBinding.secret!==secondBinding.secret);
        assert.ok(!stateText().includes(shared.token));
        if (process.platform==='win32') checkOutput(stateText());

        phase='restore old local API key hint';
        // Model a launcher login created before hints were stored. Adding the
        // same key must enrich the record without replacing either binding.
        const previousState=readState();
        const priorKey=previousState.grants[0];
        assert.equal(priorKey.keyHint,keyHint(shared.token));
        assert.equal(priorKey.keyId,shared.id);
        assert.equal(priorKey.keyName,keyName);
        delete priorKey.keyHint;
        delete priorKey.keyId;
        delete priorKey.keyName;
        fs.writeFileSync(path.join(home,'state.json'),JSON.stringify(previousState));
        const missingId=stateText();
        command(empty,['rotate',priorKey.id,'--token-stdin'],1,shared.token+'\n');
        assert.ok(missingId===stateText(),'an unattended rotation cannot infer an unknown key identity');
        const refreshedList=command(empty,['p']);
        assert.ok(!refreshedList.includes(keyHint(shared.token)));
        assert.ok(refreshedList.includes(keyLabel));
        const refreshed=readState();
        assert.equal(refreshed.grants[0].keyId,shared.id);
        assert.equal(refreshed.grants[0].keyName,keyName);
        assert.equal(refreshed.grants[0].id,priorKey.id);
        assert.deepEqual(refreshed.bindings,previousState.bindings);
        assert.ok(command(workspace,['s']).includes(keyLabel));
        assert.equal(login(),first);
        const enriched=readState();
        assert.equal(enriched.grants.length,1);
        assert.equal(enriched.grants[0].id,priorKey.id);
        assert.equal(enriched.grants[0].keyHint,keyHint(shared.token));
        assert.deepEqual(enriched.bindings,previousState.bindings);
        assert.ok(!stateText().includes(shared.token));
        if (process.platform==='win32') checkOutput(stateText());
        assert.equal(data('SELECT count(*) FROM launcher_logins'),'1');
        assert.equal(data('SELECT count(*) FROM launcher_bindings'),'2');
        assert.ok(command(empty,['p']).includes(keyHint(shared.token)));
        console.log('PASS refresh fills in the original Core key name and ID, re-adding restores the mask without rotating folders');

        phase='verify mixed scopes after hint restoration';
        const hostA=await launch(workspace,null,'m'),hostB=await launch(other);
        for (const [client,grant] of [[hostA,a],[hostB,b]]) {
            const {items}=await client.call('list_projects');
            assert.deepEqual(items.map(x=>x.projectId),[grant.projectId]);
            assert.equal((await client.tools()).includes(save),grant.accessMode==='readWrite');
        }
        await hostA.call('list_projects',{projectId:b.projectId},true);
        await hostA.call(save,{...change('Wrong project'),projectId:b.projectId},true);
        assert.deepEqual((await hostA.call(history,{itemId:original.itemId})).items,[]);
        assert.equal((await hostB.call(history,{itemId:original.itemId})).items[0].body,'Beta only');
        await hostB.call(save,change('Not allowed'),true);
        const sharedWrite=await hostA.call(save,change('Shared writer'));
        assert.equal(sharedWrite.outcome,'saved');
        console.log('PASS multi-project login, deduplicated login, distinct credentials, scoped MCP and mixed permissions');

        phase='different keys for the same project';
        const overlapping=await make([a.projectId],['readOnly']);
        const sharedId=readState().grants[0].id;
        command(empty,['login',origin,'--token-stdin'],0,overlapping.token+'\n');
        const secondId=readState().grants.find(g=>g.id!==sharedId).id;
        assert.equal(data('SELECT count(*) FROM launcher_logins'),'2');
        command(empty,['bind',a.projectId],1);
        command(empty,['bind',a.projectId,'--login',secondId]);
        const viaLogin=readState().bindings;
        command(empty,['b',a.projectId,'--key-id',secondId]);
        assert.deepEqual(readState().bindings,viaLogin);
        assert.ok(command(empty,['status']).includes(permission('readOnly')));
        assert.ok(command(workspace,['status']).includes(permission('readWrite')));
        command(empty,['bind',a.projectId,'--login',sharedId],1);
        command(empty,['bind',a.projectId,'--key-id',sharedId],1);
        command(empty,['bind',a.projectId,'--login',secondId,'--key-id',sharedId,'--replace'],1);
        assert.deepEqual(readState().bindings,viaLogin);
        const oldCredential=await launch(empty);
        assert.ok(!(await oldCredential.tools()).includes(save));
        command(empty,['b',a.projectId,'--login',sharedId,'--replace']);
        const viaReplacement=readState().bindings;
        command(empty,['bind',a.projectId,'--key-id',sharedId]);
        assert.deepEqual(readState().bindings,viaReplacement);
        assert.deepEqual(await oldCredential.tools(),['nodicarta_status']);
        assert.ok(command(empty,['status']).includes(permission('readWrite')));
        assert.equal(data('SELECT count(*) FROM launcher_bindings'),'3');
        command(empty,['o',secondId]);
        command(root,['u','b']);
        command(empty,['s'],2);
        assert.ok(command(workspace,['s']).includes(a.projectId));
        assert.ok(command(other,['s']).includes(b.projectId));
        assert.equal(data('SELECT count(*) FROM launcher_bindings'),'2');
        assert.equal(data('SELECT count(*) FROM launcher_logins'),'1');
        console.log('PASS --key-id and legacy --login select the same credential, replacement retires only one');

        phase='changed permissions and new project';
        const c=await project('Gamma');
        await update(shared,1,[a.projectId,b.projectId,c],['readOnly','readOnly','readWrite']);
        assert.deepEqual(await hostA.tools(),['nodicarta_status']);
        command(workspace,['status'],1);
        command(other,['status']);
        assert.ok(command(empty,['p']).includes(c));
        command(empty,['bind',c]);
        command(empty,['status']);
        command(workspace,['bind',a.projectId,'--replace']);
        assert.ok(command(workspace,['status']).includes(permission('readOnly')));
        command(other,['unbind']);
        assert.deepEqual(await hostB.tools(),['nodicarta_status']);
        command(workspace,['status']);
        await update(shared,2,[c],['readWrite']);
        command(workspace,['status'],1);
        command(empty,['status']);
        command(other,['logout',readState().grants[0].id]);
        assert.equal(data('SELECT count(*) FROM launcher_bindings'),'0');
        assert.equal(data('SELECT count(*) FROM launcher_logins'),'0');
        console.log('PASS permission change, explicit rebind, newly authorized project, removal, unbind and logout');

        phase='rotate one key with two folders';
        const scopes=[a.projectId,b.projectId],modes=['readWrite','readOnly'];
        const target=await make(scopes,modes,keyName);
        // Neither a matching title nor identical project permissions establish identity.
        const lookalike=await make(scopes,modes,keyName);
        const independent=await make([a.projectId],['readOnly'],'Independent');
        const label=keyName+' · '+target.id.slice(0,8);
        const localIds=[];
        for (const g of [target,independent]) {
            command(empty,['l',origin,'--token-stdin'],0,g.token+'\n');
            localIds.push(readState().grants.find(grant=>grant.keyId===g.id).id);
        }
        const [targetId,independentId]=localIds;
        command(workspace,['b',a.projectId,'--key-id',targetId]);
        command(other,['b',b.projectId,'--key-id',targetId]);
        command(empty,['b',a.projectId,'--key-id',independentId]);
        const oldWriter=await launch(workspace),oldReader=await launch(other),untouched=await launch(empty);
        const note=await oldWriter.call(save,change('Rotation evidence'));
        assert.equal(note.outcome,'saved');
        assert.ok(!(await oldReader.tools()).includes(save));
        assert.ok(!(await untouched.tools()).includes(save));
        const rotateRemote=async keyVersion=>{
            const response=await post('Rotate',{keyId:target.id,keyVersion});
            assert.equal(response.status,200);
            const token=(await response.text()).match(/id="connector-token"[^>]*value="(ncm_[0-9A-F]{64})"/)?.[1];
            assert.ok(token && !secrets.has(token));
            secrets.add(token);
            return token;
        };
        const replaceLocally=(token,expected=0,cmd='rotate')=>
            command(empty,[cmd,targetId,'--token-stdin'],expected,token+'\n');
        const originalState=stateText();
        const priorRotation=readState();
        const counts=()=>data('SELECT (SELECT count(*) FROM launcher_logins),(SELECT count(*) FROM launcher_bindings)');
        assert.equal(counts(),'2|3');
        replaceLocally(lookalike.token,1);
        assert.ok(originalState===stateText());
        assert.equal(counts(),'2|3');
        assert.ok((await oldWriter.tools()).includes(save));
        const successor=await rotateRemote(1);
        assert.equal(counts(),'1|1');
        assert.deepEqual(await oldWriter.tools(),['nodicarta_status']);
        assert.deepEqual(await oldReader.tools(),['nodicarta_status']);
        assert.ok((await untouched.tools()).includes(history));
        replaceLocally(lookalike.token,1,'r');
        replaceLocally(target.token,1);
        assert.ok(originalState===stateText());
        assert.equal(counts(),'1|1');
        replaceLocally(successor);
        const rotated=readState();
        assert.equal(rotated.grants.length,2);
        assert.equal(rotated.bindings.length,3);
        assert.equal(counts(),'2|3');
        const nextKey=rotated.grants.find(g=>g.id===targetId);
        assert.equal(nextKey.keyName,keyName);
        assert.equal(nextKey.keyId,target.id);
        assert.equal(nextKey.keyHint,keyHint(successor));
        assert.ok(!stateText().includes(successor));
        assert.deepEqual(rotated.grants.find(g=>g.id===independentId),priorRotation.grants.find(g=>g.id===independentId));
        for(const old of priorRotation.bindings) {
            const fresh=rotated.bindings.find(b=>b.root===old.root);
            if(old.grant===independentId) { assert.deepEqual(fresh,old); continue; }
            assert.equal(fresh.grant,targetId);
            assert.equal(fresh.projectId,old.projectId);
            assert.equal(fresh.accessMode,old.accessMode);
            assert.notEqual(fresh.bindingId,old.bindingId);
            assert.ok(fresh.secret!==old.secret);
            const verified=command(fresh.root,['s']);
            assert.ok(verified.includes(label)&&verified.includes(keyHint(successor)));
        }
        assert.ok(command(empty,['p']).includes(label));
        const afterWriter=await launch(workspace),afterReader=await launch(other);
        assert.equal((await afterWriter.call(history,{itemId:note.itemId})).items[0].commitId,note.commitId);
        assert.ok(!(await afterReader.tools()).includes(save));
        assert.equal((await afterReader.call('list_projects')).items[0].projectId,b.projectId);
        assert.equal((await untouched.call('list_projects')).items[0].projectId,a.projectId);
        assert.deepEqual(await oldWriter.tools(),['nodicarta_status']);
        console.log('PASS same-name and same-grant impostor rejected, atomic two-folder key replacement preserves independent access and history');

        phase='deny key replacement after a permission change';
        await update(target,2,scopes,['readWrite','readWrite']);
        const widened=await rotateRemote(3);
        const beforeWidening=stateText();
        replaceLocally(widened,1,'r');
        assert.ok(beforeWidening===stateText());
        assert.equal(counts(),'1|1','an aborted replacement must leave no new login or folder credentials');
        command(workspace,['s'],1);
        command(other,['s'],1);
        assert.ok(command(empty,['s']).includes(permission('readOnly')));
        command(empty,['o',targetId]);
        command(empty,['o',independentId]);
        assert.equal(counts(),'0|0');
        console.log('PASS changed permissions block automatic rebinding with no partially issued credentials');

        phase='migration of existing single-project login';
        // Seed the isolated fixture with v1 records, using the same protection as 2.1.2.
        const legacy=await make([a.projectId],['readWrite']);
        const oldScript=`
            const state=require('./state.cjs');
            const {url,token,projectId,roots}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
            const id=state.saveLogin(url,token,{projectId,accessMode:'readWrite',name:'Alpha'});
            for(const root of roots) state.bind(root,id);
        `;
        const oldHome=path.join(root,'legacy');
        const legacyDir=path.join(root,'legacy-project');
        fs.mkdirSync(legacyDir);
        env.NODICARTA_HOME=oldHome;
        const previous=spawnSync(process.execPath,['-e',oldScript],{
            input:JSON.stringify({url:origin+'/mcp',token:legacy.token,projectId:a.projectId,roots:[workspace,legacyDir]}),
            env,cwd:path.dirname(cli),encoding:'utf8',windowsHide:true,timeout:30000
        });
        assert.equal(previous.status,0);
        const legacyState=()=>fs.readFileSync(path.join(oldHome,'state.json'),'utf8');
        const before=legacyState();
        assert.equal(JSON.parse(before).format,1);
        command(workspace,['status']);
        await update(legacy,1,[a.projectId],['readOnly']);
        command(empty,['migrate'],1);
        assert.ok(before===legacyState());
        assert.equal(data('SELECT count(*) FROM launcher_logins'),'0');
        await update(legacy,2,[a.projectId],['readWrite']);
        const moved=path.join(root,'moved');
        fs.renameSync(legacyDir,moved);
        fs.mkdirSync(legacyDir);
        try {
            command(empty,['migrate'],1);
            assert.ok(before===legacyState());
            assert.equal(data('SELECT count(*) FROM launcher_logins'),'0');
            assert.equal(data('SELECT count(*) FROM launcher_bindings'),'0');
        } finally {
            fs.rmdirSync(legacyDir);
            fs.renameSync(moved,legacyDir);
        }
        command(empty,['mg']);
        const after=JSON.parse(legacyState());
        assert.equal(after.format,2);
        assert.equal(after.bindings.length,2);
        assert.equal(after.grants.length,1);
        assert.ok(!legacyState().includes(legacy.token));
        assert.equal(data('SELECT count(*) FROM launcher_bindings'),'2');
        for (const dir of [workspace,legacyDir]) assert.ok(command(dir,['status']).includes(a.projectId));
        command(other,['logout']);
        assert.equal(data('SELECT count(*) FROM launcher_bindings'),'0');
        console.log('PASS v1 migration unchanged on conflict, two new credentials with original directory scopes');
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
