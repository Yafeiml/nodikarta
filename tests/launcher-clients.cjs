// node --test tests/launcher-clients.cjs
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {once}=require('node:events');
const {execFile,execFileSync,spawnSync}=require('node:child_process');
const {randomBytes,randomUUID,createHash}=require('node:crypto');
const {gunzipSync}=require('node:zlib');
const {installClient}=require('../launcher/clients.cjs');
const {version}=require('../launcher/package.json');
const cli=fs.realpathSync.native(require.resolve('../launcher/cli.cjs'));
const launcher={command:process.execPath,args:[cli,'mcp']};
const windows=process.platform==='win32';
const read=file=>fs.readFileSync(file,'utf8');
const token=prefix=>prefix+randomBytes(32).toString('hex');
const noCredentials=value=>assert.ok(!/nc[mlfiu]_[a-f0-9]{64}/i.test(value),'Plaintext credential exposed');

function fixture(t) {
    const parent=fs.realpathSync.native(os.tmpdir());
    const root=fs.mkdtempSync(path.join(parent,'nodicarta-clients-'));
    t.after(()=>{
        assert.equal(path.dirname(fs.realpathSync.native(root)),parent);
        assert.match(path.basename(root),/^nodicarta-clients-[A-Za-z0-9]+$/);
        fs.rmSync(root,{recursive:true});
    });
    const home=path.join(root,'profile'),cwd=path.join(root,'sample project');
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);
    const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
        !/^(?:NODICARTA_.*|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NODE_OPTIONS)$/i.test(name)));
    Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:path.join(home,'roaming'),LOCALAPPDATA:home,
        NODICARTA_HOME:path.join(root,'state')});
    function run(args,expected=0,input='') {
        return new Promise((resolve,reject)=>{
            const child=execFile(process.execPath,[cli,...args],{cwd,env,windowsHide:true,timeout:30000},
                (error,stdout,stderr)=>{
                    try {
                        noCredentials(stdout+stderr);
                        assert.equal(error ? error.code : 0,expected,args[0]+' exit code. '+stderr);
                        resolve({stdout,stderr});
                    } catch (err) { reject(err); }
                });
            child.stdin.end(input);
        });
    }
    async function json(args,expected=0) {
        const {stdout}=await run([...args,'--json'],expected);
        assert.doesNotMatch(stdout,/nc[mlfiu]_/i);
        return JSON.parse(stdout);
    }
    return {root,home,cwd,env,run,json};
}

function unchanged(configPath,install) {
    const original=read(configPath);
    fs.utimesSync(configPath,1000000000,1000000000);
    const before=fs.statSync(configPath,{bigint:true});
    assert.equal(install().action,'unchanged');
    const after=fs.statSync(configPath,{bigint:true});
    assert.equal(after.mtimeNs,before.mtimeNs);
    assert.equal(after.ino,before.ino);
    assert.equal(read(configPath),original);
}

const sections={cursor:'mcpServers',vscode:'servers','claude-desktop':'mcpServers',
    windsurf:'mcpServers',cline:'mcpServers',trae:'mcpServers',opencode:'mcp'};
for (const [id,section] of Object.entries(sections)) {
    test(id+' creates, merges, backs up and avoids rewriting identical entries',t=>{
        const {root}=fixture(t);
        const configPath=path.join(root,'client settings','mcp.json');
        const backup=configPath+'.nodicarta.bak';
        const install=()=>installClient(id,{configPath});
        const entry=id==='vscode'?{type:'stdio',...launcher}:id==='opencode'?
            {type:'local',command:[process.execPath,cli,'mcp'],enabled:true}:launcher;
        const preview=installClient(id,{configPath,dryRun:true});
        assert.equal(preview.client,id);
        assert.equal(preview.configPath,configPath);
        assert.equal(preview.format,'json');
        assert.ok(preview.name);
        assert.equal(preview.action,'created');
        assert.deepEqual(preview.preview,entry);
        assert.ok(!fs.existsSync(path.dirname(configPath)));
        assert.equal(install().action,'created');
        assert.deepEqual(JSON.parse(read(configPath)),{[section]:{nodicarta:entry}});
        unchanged(configPath,install);
        assert.ok(!fs.existsSync(backup));

        const old={command:'old-node',args:['old-cli','mcp'],env:{obsolete:true}};
        const original={theme:'custom',[section]:{other:{command:'keep'},nodicarta:old}};
        const body=JSON.stringify(original);
        fs.writeFileSync(configPath,body,{mode:0o600});
        assert.equal(installClient(id,{configPath,dryRun:true}).action,'updated');
        assert.equal(read(configPath),body);
        assert.ok(!fs.existsSync(backup));
        const result=install();
        assert.equal(result.action,'updated');
        assert.equal(result.backupPath,backup);
        original[section].nodicarta=entry;
        assert.deepEqual(JSON.parse(read(configPath)),original);
        noCredentials(read(configPath));
        if (!windows) assert.equal(fs.statSync(backup).mode&0o077,0);
        unchanged(configPath,install);
        assert.equal(read(backup),body);
    });
}

test('Codex appends the missing TOML table and updates only its own keys',t=>{
    const {root}=fixture(t);
    const configPath=path.join(root,'config.toml'),backup=configPath+'.nodicarta.bak';
    const install=()=>installClient('codex',{configPath});
    const header='[mcp_servers.nodicarta]';
    const check=()=>{
        const content=read(configPath);
        assert.equal(content.split(header).length,2);
        assert.ok(content.includes('command = '+JSON.stringify(process.execPath)));
        const args=content.match(/^args = (\[.*\])/m);
        assert.ok(args);
        assert.deepEqual(JSON.parse(args[1]),[cli,'mcp']);
        noCredentials(content);
        unchanged(configPath,install);
    };
    assert.equal(install().action,'created');
    check();
    assert.ok(!fs.existsSync(backup));
    const before='# preferences\r\nmodel = "example"\r\n[mcp_servers.other]\r\ncommand = "keep" # keep\r\n';
    fs.writeFileSync(configPath,before);
    install();
    assert.ok(read(configPath).startsWith(before));
    assert.equal(read(backup),before);
    check();
    const after='[mcp_servers.nodicarta_extra]\r\ncommand = "untouched"\r\n# last note\r\n';
    const body=before+header+'  # launcher\r\n# host notes\r\ncommand = "old-node"  # Node\r\n'+
        'args = [\r\n  "old-cli", "mcp",\r\n]\r\nextra = "obsolete" # keep comment\r\n'+after;
    fs.writeFileSync(configPath,body);
    const result=install();
    assert.equal(result.action,'updated');
    assert.equal(result.backupPath,backup);
    assert.equal(read(backup),body);
    const content=read(configPath);
    assert.ok(content.startsWith(before));
    assert.ok(content.endsWith(after));
    assert.ok(content.includes(header+'  # launcher\r\n# host notes\r\ncommand = '+JSON.stringify(process.execPath)+'  # Node\r\n'));
    assert.ok(content.includes('# keep comment\r\n'));
    assert.doesNotMatch(content,/old-node|old-cli|obsolete/);
    check();
});

test('Codex ignores table-like text inside strings and recognizes equivalent multiline args',t=>{
    const {root}=fixture(t);
    const configPath=path.join(root,'config.toml');
    const text='notes = """\n[mcp_servers.nodicarta]\n# example\n"""\n'+
        '[mcp_servers.nodicarta] # launcher\nargs = [\n  '+JSON.stringify(cli)+',\n  "mcp",\n]\n'+
        'command = '+JSON.stringify(process.execPath)+' # Node\n[[other]]\nvalue = 42\n';
    fs.writeFileSync(configPath,text);
    unchanged(configPath,()=>installClient('codex',{configPath}));
    assert.ok(!fs.existsSync(configPath+'.nodicarta.bak'));
});

test('Codex refuses to redefine an inline nodicarta table as a section',t=>{
    const {root}=fixture(t);
    const configPath=path.join(root,'config.toml');
    const original='[mcp_servers]\nnodicarta = { command = "old", args = ["mcp"] }\n';
    fs.writeFileSync(configPath,original);
    assert.throws(()=>installClient('codex',{configPath}));
    assert.equal(read(configPath),original);
    assert.ok(!fs.existsSync(configPath+'.nodicarta.bak'));
});

test('JSON merge preserves large integer literals outside the Nodicarta entry',t=>{
    const {root}=fixture(t);
    const configPath=path.join(root,'mcp.json');
    const original='{"mcpServers":{"other":{"project":9007199254740993}}}';
    fs.writeFileSync(configPath,original);
    installClient('cursor',{configPath});
    assert.match(read(configPath),/"project"\s*:\s*9007199254740993\b/);
    assert.deepEqual(JSON.parse(read(configPath)).mcpServers.nodicarta,launcher);
    assert.equal(read(configPath+'.nodicarta.bak'),original);
});

test('a failed atomic replacement leaves the original and its backup intact',t=>{
    const {root}=fixture(t);
    const configPath=path.join(root,'mcp.json'),backup=configPath+'.nodicarta.bak';
    fs.writeFileSync(configPath,'{}');
    const rename=fs.renameSync;
    const promotion=t.mock.method(fs,'renameSync',(from,to)=>{
        if (to===configPath) {
            assert.equal(path.dirname(from),root);
            assert.equal(read(backup),'{}');
            throw Error('promotion failed');
        }
        return rename(from,to);
    });
    try { assert.throws(()=>installClient('cursor',{configPath}),/promotion failed/); }
    finally { promotion.mock.restore(); }
    assert.equal(read(configPath),'{}');
    assert.equal(read(backup),'{}');
});

test('a client edit after backup is kept instead of being overwritten by setup',t=>{
    const {root}=fixture(t);
    const configPath=path.join(root,'mcp.json'),backup=configPath+'.nodicarta.bak';
    const changed='{"client":"edited"}';
    fs.writeFileSync(configPath,'{}');
    const rename=fs.renameSync;
    const edit=t.mock.method(fs,'renameSync',(from,to)=>{
        rename(from,to);
        if (to===backup) fs.writeFileSync(configPath,changed);
    });
    try { assert.throws(()=>installClient('cursor',{configPath})); }
    finally { edit.mock.restore(); }
    assert.equal(read(configPath),changed);
    assert.equal(read(backup),'{}');
});

test('unreadable JSON or an invalid container is never replaced or backed up',t=>{
    const {root}=fixture(t);
    const configPath=path.join(root,'mcp.json');
    for (const body of ['{','null','[]','42','"bad"','{"mcpServers":[]}']) {
        fs.writeFileSync(configPath,body);
        assert.throws(()=>installClient('cursor',{configPath}));
        assert.equal(read(configPath),body);
        assert.ok(!fs.existsSync(configPath+'.nodicarta.bak'));
    }
});

test('reject a link anywhere above the config, even with missing subdirectories',t=>{
    const {root,home}=fixture(t);
    const link=path.join(root,'linked');
    fs.symlinkSync(home,link,windows?'junction':'dir');
    assert.throws(()=>installClient('cursor',{configPath:path.join(link,'sub','mcp.json')}));
    assert.deepEqual(fs.readdirSync(home),[]);
});

test('reject a symlink at the config file itself',t=>{
    const {root}=fixture(t);
    const configPath=path.join(root,'mcp.json'),other=path.join(root,'other.json');
    fs.writeFileSync(other,'{}');
    try { fs.symlinkSync(other,configPath,'file'); }
    catch (error) {
        if (windows&&error.code==='EPERM') return t.skip('Windows file symlink permission unavailable');
        throw error;
    }
    assert.throws(()=>installClient('cursor',{configPath}));
    assert.ok(fs.lstatSync(configPath).isSymbolicLink());
    assert.equal(read(other),'{}');
    assert.ok(!fs.existsSync(configPath+'.nodicarta.bak'));
    fs.renameSync(configPath,configPath+'.nodicarta.bak');
    fs.writeFileSync(configPath,'{"old":true}');
    assert.throws(()=>installClient('cursor',{configPath}));
    assert.ok(fs.lstatSync(configPath+'.nodicarta.bak').isSymbolicLink());
    assert.equal(read(configPath),'{"old":true}');
    assert.equal(read(other),'{}');
});

test('setup lists platform-specific paths and previews without installing or exposing user settings',async t=>{
    const {root,env,home,run,json}=fixture(t);
    const base=windows?env.APPDATA:path.join(home,process.platform==='darwin'?'Library/Application Support':'.config');
    const user=path.join(base,'Code/User');
    const paths={
        cursor:path.join(home,'.cursor/mcp.json'),
        vscode:path.join(user,'mcp.json'),
        'claude-desktop':path.join(base,'Claude/claude_desktop_config.json'),
        windsurf:path.join(home,'.codeium/windsurf/mcp_config.json'),
        cline:path.join(user,'globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json'),
        trae:path.join(base,'Trae/User/mcp.json'),
        opencode:path.join(home,'.config/opencode/opencode.json'),
        codex:path.join(home,'.codex/config.toml')
    };
    // The native locale probe can initialize PowerShell's AppData on first launch.
    await run(['--version']);
    const snapshot=()=>fs.readdirSync(home,{recursive:true}).sort();
    const before=snapshot();
    const clients=await json(['setup','--client','list']);
    assert.deepEqual(clients.map(c=>c.id).sort(),Object.keys(paths).sort());
    for (const item of clients) {
        assert.ok(item.name);
        assert.equal(item.configPath,paths[item.id]);
        assert.equal(item.format,item.id==='codex'?'toml':'json');
        assert.equal(item.exists,false);
    }
    const args=['setup','--client=cursor','--dry-run'];
    const preview=await json(args);
    assert.equal(preview.dryRun,true);
    assert.equal(preview.client,'cursor');
    assert.equal(preview.configPath,paths.cursor);
    assert.equal(preview.action,'created');
    assert.deepEqual(preview.preview,launcher);
    assert.deepEqual(snapshot(),before);
    assert.ok(!fs.existsSync(path.dirname(paths.cursor)));
    assert.ok(!fs.existsSync(path.join(home,'.agents','skills')));
    const configPath=path.join(root,'private file.json');
    const body=JSON.stringify({mcpServers:{other:{env:{key:token('ncm_')}}},user:token('ncf_')});
    fs.writeFileSync(configPath,body);
    const existing=await json([...args,'--config-path',configPath]);
    assert.equal(existing.configPath,configPath);
    assert.deepEqual(existing.preview,launcher);
    assert.equal(read(configPath),body);
    assert.ok(!fs.existsSync(configPath+'.nodicarta.bak'));
    const privatePath=path.join(root,token('ncf_'),'mcp.json');
    const redacted=await json([...args,'--config-path',privatePath]);
    assert.notEqual(redacted.configPath,privatePath);
    assert.ok(!fs.existsSync(path.dirname(privatePath)));
    for (const invalid of [['--dry-run'],['--config-path',configPath],['--client','list','--dry-run'],
        ['--client=list','--config-path',configPath],['--client','unknown']])
        await run(['setup',...invalid],1);
    assert.deepEqual(snapshot(),before);
    const legacy=JSON.stringify({mcpServers:{nodicarta:launcher}},null,2)+'\n';
    assert.equal((await run(['setup','--no-skill'])).stdout,legacy);
    assert.equal((await run(['setup','--no-skill','--json'])).stdout,legacy);
});

test('setup syncs the Skill by default, --no-skill leaves it alone and skill actions emit JSON',async t=>{
    const {root,home,json}=fixture(t);
    const skills=path.join(root,'custom skills'),guide=path.join(skills,'nodicarta','SKILL.md');
    const options=['--skills-dir',skills];
    async function skill(action,status) {
        const result=await json(['skill',action,...options]);
        assert.equal(result.action,action);
        assert.equal(result.root,skills);
        assert.equal(result.status,status);
        assert.ok(result.message);
    }
    await skill('status','missing');
    const setup=['setup','--client','cursor',...options];
    const installed=await json([...setup,'--no-skill']);
    assert.equal(installed.dryRun,false);
    assert.equal(installed.action,'created');
    assert.equal(installed.configPath,path.join(home,'.cursor/mcp.json'));
    assert.deepEqual(JSON.parse(read(installed.configPath)),{mcpServers:{nodicarta:launcher}});
    assert.ok(!fs.existsSync(skills));
    const listed=await json(['setup','--client=list']);
    assert.deepEqual(listed.filter(c=>c.exists).map(c=>c.id),['cursor']);
    fs.writeFileSync(installed.configPath,'{}');
    const updated=await json(setup);
    assert.ok(updated.skill);
    assert.equal(updated.backupPath,installed.configPath+'.nodicarta.bak');
    assert.equal(read(updated.backupPath),'{}');
    assert.ok(fs.existsSync(guide));
    await skill('status','current');
    await skill('update','current');
    await skill('remove','removed');
    await skill('install','installed');
});

async function serve(t,handle) {
    const server=http.createServer((req,res)=>{
        let body='';
        req.setEncoding('utf8');
        req.on('data',chunk=>{body+=chunk;});
        req.on('end',()=>{
            const result=handle(req,body?JSON.parse(body):undefined);
            res.writeHead(result?200:401,{'Content-Type':'application/json'});
            res.end(JSON.stringify(result??{error:token('ncf_')}));
        });
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    return 'http://127.0.0.1:'+server.address().port;
}

test('status and projects use live grants, honor exit codes and keep credentials private',async t=>{
    const {cwd,run,json}=fixture(t);
    const unbound=await json(['status'],2);
    assert.equal(unbound.bound,false);
    assert.equal(unbound.cwd,cwd);
    assert.equal(unbound.verified,false);
    assert.deepEqual(await json(['projects']),{cwd,keys:[]});
    const key=token('ncm_'),loginToken=token('ncl_'),folderToken=token('ncm_');
    const item={projectId:randomUUID(),name:'Help desk',accessMode:'readOnly',audience:'support'};
    const catalog={keyId:randomUUID(),keyName:'QA',items:[item]};
    let revoked=false;
    const origin=await serve(t,(req,body)=>{
        const auth=req.headers.authorization;
        if (revoked) return;
        if (req.url==='/launcher/login'&&auth==='Bearer '+key) return {...catalog,loginToken};
        if (req.url==='/launcher/projects'&&auth==='Bearer '+loginToken) return catalog;
        if (req.url==='/launcher/bind'&&auth==='Bearer '+loginToken&&body.projectId===item.projectId)
            return {...item,token:folderToken};
        if (req.url==='/mcp'&&auth==='Bearer '+folderToken&&body.params.name==='list_projects')
            return {jsonrpc:'2.0',id:body.id,result:{structuredContent:{items:[item]}}};
    });
    await run(['login',origin,'--token-stdin'],0,key+'\n');
    await run(['bind',item.projectId]);
    const status=await json(['status']);
    assert.equal(status.bound,true);
    assert.equal(status.verified,true);
    assert.equal(status.cwd,cwd);
    assert.equal(status.root,cwd);
    assert.equal(status.projectId,item.projectId);
    assert.equal(status.projectName,item.name);
    assert.equal(status.accessMode,item.accessMode);
    assert.equal(status.audience,item.audience);
    assert.equal(status.url,origin+'/mcp');
    assert.ok(status.keyLabel);
    const list=await json(['projects']);
    assert.equal(list.cwd,cwd);
    assert.equal(list.keys.length,1);
    const [account]=list.keys;
    assert.deepEqual(Object.keys(account).sort(),['id','kind','label','projects','url','verified']);
    assert.equal(account.verified,true);
    assert.equal(account.kind,'launcher');
    assert.equal(account.url,status.url);
    assert.ok(account.id&&account.label);
    assert.deepEqual(account.projects,[{...item,folders:[cwd],accessChanged:false}]);
    catalog.items=[{...item,audience:'published'}];
    const changed=await json(['projects']);
    assert.equal(changed.keys[0].projects[0].accessChanged,true);
    revoked=true;
    const denied=await json(['status'],1);
    assert.equal(denied.bound,true);
    assert.equal(denied.verified,false);
    assert.ok(denied.error);
    const failed=await json(['projects'],1);
    assert.equal(failed.keys[0].verified,false);
    assert.ok(failed.keys[0].error);
});

test('update --check --json only reads release metadata and --json alone is rejected',async t=>{
    const {run,json}=fixture(t);
    const requests=[];
    const sha256=createHash('sha256').update('abc').digest('hex');
    const origin=await serve(t,req=>{
        requests.push([req.method,req.url,req.headers.authorization]);
        return {version,fileName:'nodicarta-'+version+'.tgz',available:true,size:3,sha256};
    });
    const result=await json(['update',origin,'--check']);
    assert.ok(result.message);
    assert.deepEqual(result,{status:'up-to-date',sourceUrl:origin,currentVersion:version,remoteVersion:version,
        sha256,size:3,message:result.message});
    const invalid=await run(['update',origin,'--json'],1);
    assert.match(invalid.stderr+invalid.stdout,/--check --json/);
    assert.deepEqual(requests,[['GET','/launcher/release',undefined]]);
});

test('mcp warns only when both input and output are terminals',t=>{
    const {env,cwd}=fixture(t);
    const ping={jsonrpc:'2.0',id:1,method:'ping'};
    for (const stdin of [false,true]) for (const stdout of [false,true]) {
        // Set just the terminal flags in an isolated child. Use real pipes for the JSON-RPC probe.
        const init='process.stdin.isTTY='+stdin+';process.stdout.isTTY='+stdout+';require(process.argv[1])';
        const result=spawnSync(process.execPath,['-e',init,cli,'mcp'],{env,cwd,encoding:'utf8',windowsHide:true,
            input:JSON.stringify(ping)+'\n',timeout:10000});
        assert.ifError(result.error);
        if (stdin&&stdout) {
            assert.equal(result.stdout,'');
            assert.match(result.stderr,/nodicarta mcp/);
            assert.match(result.stderr,/ndct setup --client cursor/);
        } else {
            assert.equal(result.status,0);
            assert.deepEqual(JSON.parse(result.stdout),{jsonrpc:'2.0',id:1,result:{}});
        }
    }
});

test('the reviewed npm tarball contains the actual clients module',t=>{
    const {root}=fixture(t);
    const packer=path.resolve(__dirname,'../tools/release/pack-launcher.mjs');
    execFileSync(process.execPath,[packer,root],{windowsHide:true,timeout:60000});
    const file='nodicarta-'+version+'.tgz';
    const archive=fs.readFileSync(path.join(root,file));
    assert.equal(read(path.join(root,file+'.sha256')),createHash('sha256').update(archive).digest('hex')+'  '+file+'\n');
    const tar=gunzipSync(archive);
    for (let at=0;at<tar.length&&tar[at];) {
        const name=tar.toString('utf8',at,at+100).split('\0')[0];
        const size=parseInt(tar.toString('ascii',at+124,at+136),8);
        at+=512;
        if (name==='package/clients.cjs') {
            assert.deepEqual(tar.subarray(at,at+size),fs.readFileSync(require.resolve('../launcher/clients.cjs')));
            return;
        }
        at+=Math.ceil(size/512)*512;
    }
    assert.fail('Missing package/clients.cjs');
});
