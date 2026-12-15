// Windows: build Core Release, then run node tests/core-activity.cjs. Uses a disposable DB on the local development PostgreSQL.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { resolve, join, dirname } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdtempSync, rmSync } = require('node:fs');
const {fixtureCaptcha} = require('./login-challenge-fixture.cjs');

const distro = process.env.PROJECTHUB_WSL_DISTRO || 'Ubuntu-26.04-LTS';
const database = 'nodicarta_activity_qa_' + randomBytes(5).toString('hex');
const password = randomBytes(24).toString('hex');
const sql = (target, input) => {
    const command = spawnSync('wsl.exe', ['-d', distro, '-u', 'root', '--', 'docker', 'exec', '-i', 'dev-postgresql',
        'psql', '-qXAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', target], {input, encoding:'utf8', windowsHide:true, timeout:20000});
    if (command.status !== 0) throw Error('Fixture SQL failed: ' + (command.stderr || '').split('\n')[0].slice(0, 160));
    return command.stdout.trim();
};
const data = query => sql(database, 'SET search_path TO projecthub,public;\n' + query);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function eventually(check, label, seconds=12) {
    for (let end=Date.now()+seconds*1000; Date.now()<end;) {
        if (await check()) return;
        await sleep(250);
    }
    throw Error('Timed out: ' + label);
}
async function checkMcpClients({reader, writer, project, admin}) {
    // The local proxy is trusted at this point. Use a reserved subnet so we can
    // check every audit row, including the absence of extra initialize events.
    const at = (key, ip, ua, headers={}) => key.as({'X-Forwarded-For':'198.51.100.'+ip,'User-Agent':ua,...headers});
    const initialize = (client, name, version) => client.rpc('initialize', {
        protocolVersion:'2025-11-25', capabilities:{}, clientInfo:{name,version}
    });
    const metadata = (name,version) => ({_meta:{'io.modelcontextprotocol/clientInfo':{name,version}}});
    const label = (name,version) => ({'X-Nodicarta-Client':name,'X-Nodicarta-Client-Version':version});
    const expected = [];
    async function discover(key, ip, ua, name, version, headers={}, params={}) {
        const {tools}=await at(key,ip,ua,headers).rpc('tools/list',params);
        assert.equal(tools.some(t=>t.name==='submit_knowledge_commit'),key===writer,'Client cannot change grants');
        expected.push([ip,key.id,'connector.discover',name,version]);
    }

    await initialize(at(reader,1,'node',label('Explicit','2.1')),'Ignored','1.0');
    await discover(reader,1,'node',null,null);
    await discover(reader,2,'undici',null,null);
    await discover(reader,3,'python-httpx/0.28.1',null,null);
    await discover(reader,4,'Cursor/0.49.1','Cursor','0.49.1');
    await discover(reader,5,'Mozilla/5.0 (Ignored/1.0) AppleWebKit/537.36 CherryStudio/1.2.0','CherryStudio','1.2.0');
    await discover(reader,6,'CURL/8.0 standalone','standalone',null);
    await discover(reader,14,'node',null,null,{},metadata(['not a name'],'3'));
    await discover(reader,15,'node',null,null,{},metadata('bad\nname','3'));
    const custom='QA & Studio';
    await discover(reader,7,'Cursor/0.49.1',custom,'3.5.0',label(custom,'3.5.0'),metadata('Protocol','9'));
    await discover(reader,8,'node',null,null);
    await discover(reader,9,'node','a'.repeat(64),'v'.repeat(48),label('a'.repeat(64),'v'.repeat(48)));
    for (const [i,version] of ['v'.repeat(49),'has space','a,b','a\tb'].entries())
        await discover(reader,10+i,'node','QA',null,label('QA',version),metadata('Protocol','9'));

    const qwen=at(reader,20,'node');
    await initialize(qwen,'qwenpaw-client','1.2.0');
    await discover(reader,20,'node','qwenpaw-client','1.2.0');
    assert.deepEqual((await qwen.tool('list_projects',{})).items.map(p=>p.projectId),[project]);
    expected.push([20,reader.id,'connector.lookup','qwenpaw-client','1.2.0']);
    await discover(reader,21,'node','qwenpaw-client','1.2.0');
    await discover(writer,20,'node',null,null);
    await Promise.all([initialize(qwen,'qwenpaw-client','1.2.0'),
        initialize(at(reader,22,'undici'),'cursor-vscode','0.50')]);
    await discover(reader,20,'node','qwenpaw-client','1.2.0');
    await discover(reader,22,'undici','cursor-vscode','0.50');
    await discover(reader,20,'undici',null,null);
    await discover(reader,22,'node',null,null);
    await discover(reader,23,'node',null,null);
    const denied=await at(reader,22,'undici').rpc('tools/call',{
        name:'submit_knowledge_commit', arguments:{requestId:randomUUID(),title:'Denied',body:'Denied',evidence:'Denied'},
        ...metadata('Writer & tests','9.0')
    });
    assert.ok(denied.isError);
    assert.match(denied.content[0].text,/forbidden/);
    expected.push([22,reader.id,'knowledge.commit','Writer & tests','9.0']);

    // A changed fingerprint on the same exact key must still block cross-IP matches.
    await initialize(at(writer,30,'node'),'claude-ai','1');
    await discover(writer,30,'node','claude-ai','2',{},metadata(' claude-ai ',' 2 '));
    await discover(writer,30,'node','claude-ai','2');
    await discover(writer,31,'node',null,null);
    await discover(writer,30,'node','codex-cli','3',label('Codex, Octop','42'),metadata('codex-cli','3'));
    await discover(writer,30,'node','codex-cli','3');
    await discover(writer,32,'node',null,null);

    // Exercise the SDK's July 2026 transport as well as _meta on legacy requests.
    const revision='2026-07-28';
    const headers={'MCP-Protocol-Version':revision,'Mcp-Method':'tools/list'};
    const params={_meta:{'io.modelcontextprotocol/protocolVersion':revision,
        'io.modelcontextprotocol/clientCapabilities':{},
        'io.modelcontextprotocol/clientInfo':{name:'Modern Client',version:'4.2'}}};
    await discover(writer,33,'node','Modern Client','4.2',headers,params);
    await discover(writer,33,'node','Override',null,{...headers,'X-Nodicarta-Client':'Override'},params);
    await discover(writer,33,'node','Modern Client','4.2');

    let rows;
    await eventually(()=>{
        rows=JSON.parse(data(`SELECT coalesce(json_agg(json_build_array(
            source_ip - inet '198.51.100.0', connector_id, action, client_name, client_version)), '[]')
            FROM audit_log WHERE source_ip << inet '198.51.100.0/24' AND project_id='${project}' AND entry='mcp'`));
        return rows.length>=expected.length;
    },'MCP client audit rows');
    assert.deepEqual(rows.sort(),expected.sort());
    const activity=async client=>{
        const result=await admin('/projects/'+project+'?tab=activity&client='+encodeURIComponent(client));
        assert.equal(result.status,200);
        return result.text();
    };
    const page=await activity(custom);
    assert.equal(page.match(/data-activity-id=/g)?.length,1);
    assert.ok(page.includes('<td>QA &amp; Studio</td>') && page.includes('<dd><code>3.5.0</code></dd>'));
    for (const name of ['QwenPaw','Cursor','Claude Desktop','Codex'])
        assert.equal(page.split('name="client" value="'+name+'"').length,2,'One filter option for '+name);
    const filtered=await activity('QwenPaw');
    assert.equal(filtered.match(/data-activity-id=/g)?.length,4);
    for (const fragment of ['<td>QwenPaw</td>','<dd><code>qwenpaw-client</code></dd>','<dd><code>1.2.0</code></dd>'])
        assert.equal(filtered.split(fragment).length-1,4,fragment);
    console.log('PASS client headers, stateless initialize and request metadata, shared-key isolation, UA fallback and version details');
}
async function main(webCheck) {
    assert.match(database, /^nodicarta_activity_qa_[a-f0-9]{10}$/);
    const folder = mkdtempSync(join(tmpdir(),'nodicarta-activity-qa-'));
    const dll = resolve(process.argv[2] || 'src/ProjectHub.Core/bin/Release/net10.0/ProjectHub.Core.dll');
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    await new Promise(resolve => server.close(resolve));
    let proc, closed, log = '', roleCreated = false, dbCreated = false;
    const stop = async () => {
        if (proc && proc.exitCode === null) proc.kill();
        if (closed) await closed;
    };
    // Optional second DLL argument exercises a real in-place schema 10 upgrade on this disposable database.
    const previous = process.argv[3] && resolve(process.argv[3]);
    const start = async (trustedProxy='', overrides={}, binary=dll) => {
        proc = spawn('dotnet',[binary],{cwd:webCheck ? dirname(binary) : folder,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{
            ProjectHub__UpdateCheck__Enabled:'false', ...process.env,
            ASPNETCORE_URLS:origin, ConnectionStrings__Core:`Host=127.0.0.1;Port=5432;Database=${database};Username=${database};Password=${password}`,
            ProjectHub__LocalHttp:'true', ProjectHub__KeyDirectory:folder, ProjectHub__TrustedProxy:trustedProxy,
            ProjectHub__MemoryReview__Enabled:'false', ProjectHub__Embeddings__Enabled:'false', ...overrides}});
        closed = once(proc,'close');
        for(const stream of [proc.stdout,proc.stderr]) stream.on('data',chunk => {log += chunk.toString();});
        await eventually(async () => {
            if (proc.exitCode !== null) throw Error('Fixture Core exited before readiness');
            return fetch(origin+'/login').then(r => r.status===200, () => false);
        },'Core startup');
    };
    const cookies = new Map();
    async function admin(path, options={}) {
        const cookie = Array.from(cookies, ([k,v])=>k+'='+v).join('; ');
        const reply = await fetch(origin+path,{...options,redirect:'manual',headers:{...options.headers,Cookie:cookie}});
        for (const line of reply.headers.getSetCookie()) {
            const pair=line.split(';')[0], split=pair.indexOf('=');
            cookies.set(pair.slice(0,split),pair.slice(split+1));
        }
        return reply;
    }
    async function submitForm(path, fields) {
        const form=await admin(path);
        const html=await form.text();
        const token=html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/);
        assert.ok(token,'CSRF token missing from '+path);
        if (path === '/login') {
            fields.challengeId = html.match(/name="challengeId" value="([^"]+)"/)[1];
            fields.captcha = fixtureCaptcha(database, fields.challengeId, data);
        }
        const result=await admin(path,{method:'POST',body:new URLSearchParams({...fields,__RequestVerificationToken:token[1]})});
        assert.equal(result.status,302);
    }
    try {
        sql('postgres',`CREATE ROLE ${database} LOGIN PASSWORD '${password}';`);
        roleCreated = true;
        sql('postgres',`CREATE DATABASE ${database} OWNER ${database};`);
        dbCreated = true;
        await start('',{},previous || dll);
        const setup=log.match(/:\s*([0-9A-F]{32})\b/);
        assert.ok(setup,'Missing bootstrap code in disposable service output');
        await submitForm('/setup',{code:setup[1],username:'fixture',password,confirmPassword:password});
        await submitForm('/login',{username:'fixture',password});
        if (webCheck) {
            assert.ok(!previous, 'Supply only the current published Core DLL for UI checks');
            const restartBinary = async (binary = dll, overrides = {}) => {
                await stop();
                await start('', overrides, resolve(binary));
            };
            return await webCheck({origin, cookies, admin, submitForm, data, restartBinary, getLog: () => log});
        }
        const owner=data("SELECT id FROM owner_account");
        const project=randomUUID(), other=randomUUID();
        const historical=randomUUID(), oldKnowledge=randomUUID(), oldAsset=randomUUID();
        const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>');
        data(`INSERT INTO projects(id,owner_id,name,request_id)
            VALUES('${project}','${owner}','One',gen_random_uuid()),('${other}','${owner}','Two',gen_random_uuid());`);
        if (previous) {
            assert.equal(data('SELECT max(version) FROM schema_version'),'10');
            // Seed immutable source records in the old schema. No client installation or pairing is needed.
            data(`INSERT INTO devices(id,edge_id,owner_id,label,reported_label,instance_nonce)
                VALUES('${historical}',gen_random_uuid(),'${owner}','Historical fixture','Historical fixture','migration');
                INSERT INTO knowledge_versions(project_id,item_id,version,device_id,title,body,evidence)
                VALUES('${project}','${oldKnowledge}',1,'${historical}','Legacy entry','Legacy text','Proof 34');
                INSERT INTO asset_versions(project_id,asset_id,version,device_id,name,purpose,tags,file_name,content_type,content,sha256)
                VALUES('${project}','${oldAsset}',1,'${historical}','Legacy original','Migration','{}','old.svg','image/svg+xml',
                    decode('${svg.toString('hex')}','hex'),'${createHash('sha256').update(svg).digest('hex')}');
                INSERT INTO knowledge_asset_refs(project_id,item_id,knowledge_version,position,role,asset_id,asset_version,locator)
                VALUES('${project}','${oldKnowledge}',1,1,'used','${oldAsset}',1,'original');
                INSERT INTO audit_log(actor_id,device_id,project_id,action,object_id,object_version)
                VALUES('${historical}','${historical}','${project}','knowledge.commit','${oldKnowledge}',1);`);
            const record = () => JSON.parse(data(`SELECT record FROM knowledge_records WHERE item_id='${oldKnowledge}'`));
            const original = record();
            await stop();
            await start();
            assert.ok(Number(data('SELECT max(version) FROM schema_version'))>=13);
            const current = record();
            for (const key of ['itemId','commitId','version','title','body','evidence','validity','assetRefs','createdAt'])
                assert.deepEqual(current[key], original[key], key);
        }
        const home = await (await admin('/projects')).text();
        assert.ok(home.includes('href="/connectors"') && !home.includes('href="/devices"'));
        for (const path of ['/devices','/v1/projects','/v1/device-pairings'])
            assert.equal((await admin(path)).status,404,'Retired route should not respond: '+path);
        const {remote} = require('./core-connectors.cjs');
        const connector = (name, mode) => {
            const id=randomUUID();
            const token='ncm_'+randomBytes(32).toString('hex').toUpperCase();
            const digest=createHash('sha256').update(token).digest('hex');
            data(`INSERT INTO connector_keys(id,owner_id,request_id,token_digest)
                VALUES('${id}','${owner}',gen_random_uuid(),decode('${digest}','hex'));
                INSERT INTO connectors(id,key_id,project_id,name,access_mode,request_id)
                SELECT id,id,'${project}','${name}','${mode}',request_id FROM connector_keys WHERE id='${id}'`);
            return {id, token, as: headers=>remote(origin,token,headers)};
        };
        const writer=connector('Writer & tests','readWrite');
        const reader=connector('Read-only','readOnly');
        const codex=writer.as({'X-Nodicarta-Client':'Codex','X-Nodicarta-Client-Version':'0.5.0','X-Forwarded-For':'192.0.2.199'});
        const octop=reader.as({'X-Nodicarta-Client':'Octop'});
        const projectPage='/projects/'+project;
        if (previous) {
            const history=await octop.tool('get_knowledge_history',{itemId:oldKnowledge});
            assert.equal(history.items[0].evidence,'Proof 34');
            assert.equal(history.items[0].assetRefs[0].assetId,oldAsset);
            const bytes=await octop.tool('download_asset',{assetId:oldAsset,version:1});
            assert.deepEqual(Buffer.from(bytes.contentBase64,'base64'),svg);
            for (const url of ['?tab=knowledge&objectId='+oldKnowledge,'?tab=assets&objectId='+oldAsset,'?tab=activity']) {
                const response=await admin(projectPage+url);
                assert.equal(response.status,200);
                const page=await response.text();
                assert.ok(page.includes('Historical fixture') && !page.includes('href="/devices'),url);
            }
            console.log('PASS migration preserves session, historical source, content, asset references and original bytes');
        } else {
            assert.equal(data("SELECT to_regclass('projecthub.devices') IS NULL AND to_regclass('projecthub.device_pairings') IS NULL"),'t');
            console.log('PASS new installation exposes only project connectors');
        }
        const list = await octop.rpc('tools/list',{});
        assert.ok(list.tools.length > 0);
        await eventually(() => data(`SELECT count(*) FROM audit_log WHERE connector_id='${reader.id}'
            AND action='connector.discover' AND is_diagnostic AND client_name='Octop'
            AND project_id='${project}' AND match_count=${list.tools.length}`) === '1', 'tool discovery');
        assert.equal(data(`SELECT count(*) FROM audit_log WHERE connector_id='${reader.id}' AND action='connector.lookup'`),'0');
        console.log('PASS tool discovery attributed separately from project access');
        const body={requestId:randomUUID(),title:'Activity fixture',body:'Private body',evidence:'Private evidence'};
        const saved=await codex.tool('submit_knowledge_commit',body);
        const item=saved.itemId;
        const replay=await writer.as({'X-Nodicarta-Client':'Antigravity'}).tool('submit_knowledge_commit',body);
        assert.equal(replay.commitId,saved.commitId);
        assert.equal(data(`SELECT count(*),min(object_id::text),min(object_version),min(client_name),min(client_version),min(entry),
            bool_and(host(source_ip)='127.0.0.1') FROM audit_log
            WHERE action='knowledge.commit' AND request_id='${body.requestId}' AND connector_id='${writer.id}'`),
            `1|${item}|1|Codex|0.5.0|mcp|t`);
        const marker='private_search_'+randomBytes(8).toString('hex');
        const names=['Claude Code','Codex','Octop','Antigravity','Unexpected','mcp'];
        const invalid=['a'.repeat(65),'Codex, Octop','','bad\tname'];
        const probes=[...names,...invalid];
        await Promise.all(probes.map(client=>reader.as({'X-Nodicarta-Client':client,'X-Nodicarta-Client-Version':'1.0'})
            .tool('search_project_knowledge',{query:marker})));
        const searchWhere=`connector_id='${reader.id}' AND action='knowledge.search' AND match_count=0`;
        await eventually(()=>Number(data('SELECT count(*) FROM audit_log WHERE '+searchWhere))===probes.length,'read telemetry');
        const reports=JSON.parse(data('SELECT json_agg(json_build_array(client_name,client_version)) FROM audit_log WHERE '+searchWhere));
        assert.deepEqual(reports.sort(),[...names.map(name=>[name,'1.0']),...invalid.map(()=>[null,null])].sort());
        const filter=projectPage+'?tab=activity&client=Codex&action=knowledge.commit';
        const displayed=await admin(filter);
        assert.equal(displayed.status,200);
        assert.ok((await displayed.text()).includes('Writer &amp; tests'),'Connector label must be escaped in HTML');
        console.log('PASS MCP client attribution, header validation, Razor escaping and retry deduplication');

        assert.equal((await remote(origin,'invalid').request('tools/list',{})).status,401);
        await octop.tool('submit_knowledge_commit',{...body,requestId:randomUUID()},/forbidden/);
        await eventually(()=>data(`SELECT count(*) FROM audit_log WHERE connector_id='${reader.id}' AND result='forbidden'
            AND project_id='${project}'`)==='1','denied write');
        assert.equal(data(`SELECT count(*) FROM audit_log WHERE project_id='${other}'`),'0');
        assert.ok(!log.includes(marker) && !log.includes(writer.token) && !log.includes(reader.token));
        assert.equal(data(`SELECT count(*) FROM audit_log a WHERE to_jsonb(a)::text LIKE '%${marker}%'`),'0');
        console.log('PASS rejection isolation, trusted IP boundary and search privacy');

        data(`CREATE FUNCTION test_block_diagnostic() RETURNS trigger LANGUAGE plpgsql AS $f$
            BEGIN IF NEW.is_diagnostic THEN RAISE EXCEPTION 'intentional telemetry outage'; END IF; RETURN NEW; END $f$;
            CREATE TRIGGER test_diag BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION test_block_diagnostic();`);
        const history=()=>octop.tool('get_knowledge_history',{itemId:item});
        const historyWhere=`action='knowledge.history' AND object_id='${item}' AND connector_id='${reader.id}'`;
        assert.equal((await history()).items[0].commitId,saved.commitId);
        await eventually(()=>data("SELECT missed_count>0 AND first_missed_at<=last_missed_at FROM activity_coverage")==='t','coverage recovery',25);
        assert.equal(data("SELECT count(*) FROM audit_log WHERE "+historyWhere),'0');
        data("DROP TRIGGER test_diag ON audit_log; DROP FUNCTION test_block_diagnostic();");
        assert.equal((await history()).items[0].commitId,saved.commitId);
        await eventually(()=>data("SELECT count(*) FROM audit_log WHERE "+historyWhere)==='1','recovery');
        console.log('PASS read remains available during diagnostic sink failure, gap persists, capture resumes');

        data("UPDATE audit_log SET occurred_at=now()-interval '31 days' WHERE action='knowledge.search'; UPDATE audit_log SET occurred_at=now()-interval '8 days' WHERE action='knowledge.commit' AND result='success';");
        await stop();
        await start('127.0.0.1');
        await eventually(()=>data("SELECT count(*) FROM audit_log WHERE action='knowledge.search'")==='0','diagnostic expiry');
        assert.equal(data("SELECT count(*) FROM audit_log WHERE action='knowledge.commit' AND result='success' AND source_ip IS NULL AND client_name='Codex'"),'1');
        assert.equal((await codex.tool('get_memory_receipt',{requestId:body.requestId})).commitId,saved.commitId);
        assert.equal(data("SELECT count(*) FROM audit_log WHERE source_ip IS NOT NULL AND "+historyWhere),'1');
        await codex.tool('search_project_knowledge',{query:'fixture'});
        await eventually(()=>data("SELECT count(*) FROM audit_log WHERE action='knowledge.search' AND host(source_ip)='192.0.2.199'")==='1','configured trusted proxy');
        console.log('PASS expired reads removed, old IP cleared and write receipt preserved');
        await checkMcpClients({reader,writer,project,admin});

        const published=await codex.tool('publish_asset',{requestId:randomUUID(),name:'Audit logo',purpose:'Fixture SVG',
            fileName:'logo.svg',contentBase64:svg.toString('base64')});
        const asset=published.assetId;
        assert.equal((await admin(projectPage+'?tab=knowledge&objectId='+item+'&version=1')).status,200);
        assert.equal((await admin(projectPage+'?tab=assets&objectId='+asset+'&version=1')).status,200);
        const file=await admin(projectPage+'?handler=Download&assetId='+asset+'&version=1',
            {headers:{'X-Nodicarta-Client':'Fake','X-Nodicarta-Client-Version':'1.0','User-Agent':'Cursor/1.0'}});
        assert.equal(file.status,200);
        assert.deepEqual(Buffer.from(await file.arrayBuffer()),svg);
        await eventually(()=>data(`SELECT count(*) FROM audit_log WHERE project_id='${project}' AND entry='admin'
            AND actor_id='${owner}' AND connector_id IS NULL AND object_version=1 AND object_id IN ('${item}','${asset}') AND action IN ('knowledge.history','asset.get','asset.download')`)==='3','administrator reads');
        assert.equal(data("SELECT count(*) FROM audit_log WHERE entry='admin' AND (client_name IS NOT NULL OR client_version IS NOT NULL)"),'0');
        const count=data("SELECT count(*) FROM audit_log");
        const activityPage=await admin(projectPage+'?tab=activity&view=all');
        assert.equal(activityPage.status,200);
        assert.ok((await activityPage.text()).includes('data-activity-id='),'Activity list failed to render persisted rows');
        assert.equal(data("SELECT count(*) FROM audit_log"),count,'Activity page should not audit itself');
        console.log('PASS authenticated administrator reads and exact original download attributed to admin, activity view creates no event');
        await require('./core-connectors.cjs')({origin, admin, submitForm, data});
        const restart = async env => { await stop(); await start('',env); };
        await require('./core-memory-jobs.cjs')({origin, owner, data, admin, restart, eventually});
        await require('./core-admin-auth.cjs')(origin, database, data, password, async () => { await stop(); await start(); });
    } finally {
        await stop();
        if(dbCreated) sql('postgres',`DROP DATABASE ${database};`);
        if(roleCreated) sql('postgres',`DROP ROLE ${database};`);
        assert.equal(resolve(folder,'..'),resolve(tmpdir()));
        rmSync(folder,{recursive:true,force:true});
    }
}
module.exports = main;
if (require.main === module) main().catch(error=>{console.error(error.message);process.exitCode=1;});
