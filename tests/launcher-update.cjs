'use strict';

const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {once}=require('node:events');
const {PassThrough}=require('node:stream');
const {execFile,execFileSync}=require('node:child_process');
const {promisify,stripVTControlCharacters}=require('node:util');
const {createHash}=require('node:crypto');
const {gzipSync}=require('node:zlib');
const {coreAddress}=require('../launcher/connection.cjs');
const {collectSources,compareVersions,checkRelease,verifyTarball,downloadRelease,installRelease}=require('../launcher/update.cjs');
const {version}=require('../launcher/package.json');
const {syncSkill}=require('../launcher/skills.cjs');
const repo=path.resolve(__dirname,'..');
const parent=fs.realpathSync.native(os.tmpdir());
const temp=fs.mkdtempSync(path.join(parent,'nodicarta-qa-update-'));
const fileName='nodicarta-'+version+'.tgz';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const metadata=bytes=>({version,fileName,available:true,size:bytes.length,sha256:hash(bytes)});
let archive,meta;

before(()=>{
    execFileSync(process.execPath,[path.join(repo,'tools/release/pack-launcher.mjs'),temp],{windowsHide:true});
    archive=fs.readFileSync(path.join(temp,fileName));
    meta=metadata(archive);
    assert.equal(fs.readFileSync(path.join(temp,fileName+'.sha256'),'utf8'),meta.sha256+'  '+fileName+'\n');
});
after(()=>{
    assert.equal(path.dirname(fs.realpathSync.native(temp)),parent);
    assert.match(path.basename(temp),/^nodicarta-qa-update-[A-Za-z0-9]+$/);
    fs.rmSync(temp,{recursive:true,force:true});
});

test('versions are strict, numeric and independent of floating point precision',()=>{
    for (const [a,b] of [['3.0.10','3.0.2'],['1.10.0','1.2.90'],['2.0.0','1.99.99'],
        ['0.0.9007199254740993','0.0.9007199254740992']]) {
        assert.equal(compareVersions(a,b),1);
        assert.equal(compareVersions(b,a),-1);
    }
    assert.equal(compareVersions('0.0.0','0.0.0'),0);
    for (const bad of [null,1,['1.0.1'],'','1','1.1','01.1.1','1.01.1','1.1.01','1.1.1.1','1.0.0+build',
        '1.0.0-beta','v1.0.0','1.0.0\n',' 1.0.0','0.-1.0']) {
        assert.throws(()=>compareVersions(bad,version));
        assert.throws(()=>compareVersions(version,bad));
    }
});

test('sources are deduplicated and carry no login data, with a validated environment default',t=>{
    const saved=process.env.NODICARTA_UPDATE_URL;
    t.after(()=>{
        if (saved===undefined) delete process.env.NODICARTA_UPDATE_URL;
        else process.env.NODICARTA_UPDATE_URL=saved;
    });
    process.env.NODICARTA_UPDATE_URL='https://TWO.example:443';
    const first={url:'https://one.example/mcp',get secret(){throw Error('Read a credential');}};
    const lan=coreAddress('http://10.2.3.4:5050');
    const data={grants:[first,first,lan,{url:'https://two.example/mcp'}]};
    const sources=collectSources(data);
    assert.deepEqual(sources.map(x=>x.display),['https://two.example','https://one.example','http://10.2.3.4:5050']);
    assert.deepEqual(sources[2],{...lan,display:'http://10.2.3.4:5050'});
    assert.ok(sources.every(x=>!('secret' in x)));
    process.env.NODICARTA_UPDATE_URL='http://public.example';
    assert.throws(()=>collectSources(data));
    delete process.env.NODICARTA_UPDATE_URL;
    assert.throws(()=>collectSources({grants:[{url:lan.url}]}));
});

// Build small USTAR fixtures for invalid entries without extracting untrusted paths.
function entry(name,contents,type='0') {
    const data=Buffer.from(contents);
    const header=Buffer.alloc(512);
    header.write(name);
    header.write('0000644\0',100);
    header.write(data.length.toString(8).padStart(11,'0')+'\0',124);
    header.fill(32,148,156);
    header.write(type,156);
    header.write('ustar\0'+'00',257);
    header.write(header.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);
    return Buffer.concat([header,data,Buffer.alloc((512-data.length%512)%512)]);
}
const pack=(...entries)=>gzipSync(Buffer.concat([...entries,Buffer.alloc(1024)]));
const manifest=JSON.stringify({name:'nodicarta',version});
const valid=entry('package/package.json',manifest);

test('real npm tarball, integrity, gzip, manifest, trailing entries and PAX paths',()=>{
    verifyTarball(archive,meta);
    const tampered=Buffer.from(archive);
    tampered[50]^=1;
    assert.throws(()=>verifyTarball(tampered,meta),/SHA-256/);
    assert.throws(()=>verifyTarball(archive,{...meta,size:meta.size-1}),/size|大小/);
    assert.throws(()=>verifyTarball(archive,{...meta,version:'0.0.0'}),/version|版本/);
    const raw=Buffer.from('no gzip here');
    assert.throws(()=>verifyTarball(raw,metadata(raw)),/gzip/);
    const pax=pack(entry('PaxHeader','29 path=package/package.json\n','x'),entry('package/short',manifest));
    verifyTarball(pax,metadata(pax));
    for (const invalid of [
        pack(entry('package/package.json',JSON.stringify({name:'other',version}))),
        pack(entry('package/cli.cjs','')),
        pack(valid,valid),
        pack(valid,entry('../escape','')),
        pack(valid,entry('/absolute','')),
        pack(valid,entry('package/../escape','')),
        pack(valid,entry('C:\\escape','')),
        pack(valid,entry('other/package.json',manifest)),
        pack(valid,entry('package/Package.json',manifest)),
        pack(valid,entry('package/package.json.',manifest)),
        pack(valid,entry('package/files/','payload','5')),
        pack(valid,entry('package/files/','payload')),
        pack(valid,entry('package/link','','2')),
        pack(valid,entry('PaxHeader','18 path=../escape\n','x'),entry('package/safe','')),
        gzipSync(Buffer.alloc(20*1024*1024+1))
    ]) assert.throws(()=>verifyTarball(invalid,metadata(invalid)));
});

async function serve(t,handler) {
    const requests=[];
    const server=http.createServer((request,response)=>{
        requests.push({url:request.url,method:request.method,headers:request.headers});
        handler(request,response);
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(async()=>{
        await new Promise(resolve=>server.close(resolve));
        for (const {method,headers} of requests) {
            assert.equal(method,'GET');
            for (const key of ['authorization','cookie','origin','proxy-authorization']) assert.ok(!(key in headers));
        }
    });
    const origin='http://127.0.0.1:'+server.address().port;
    return {origin,target:coreAddress(origin),requests};
}

test('bounded JSON and package streams, status codes, strict metadata, no redirects or credentials',async t=>{
    let response,contentType='application/json; charset=utf-8',status=200;
    const {target,requests}=await serve(t,(req,res)=>{
        res.writeHead(status,{'Content-Type':contentType,Location:'/unexpected'});
        res.write(response.subarray(0,5));
        res.end(response.subarray(5));
    });
    response=Buffer.from(JSON.stringify(meta));
    for (const [currentVersion,expected] of [['0.0.0','update-available'],[version,'up-to-date'],['999.0.0','downgrade']])
        assert.equal((await checkRelease(target,{currentVersion})).status,expected);
    response=Buffer.from(JSON.stringify({version,fileName,available:false}));
    assert.equal((await checkRelease(target)).status,'unavailable');
    for (const patch of [{version:'1.01.0'},{fileName:'../'+fileName},{available:1},{available:undefined},{size:0},
        {size:0.1},{size:10485761},{sha256:'A'.repeat(64)},{sha256:'a'.repeat(63)}]) {
        response=Buffer.from(JSON.stringify({...meta,...patch}));
        await assert.rejects(checkRelease(target));
    }
    response=Buffer.from(' '.repeat(64*1024)+JSON.stringify(meta));
    await assert.rejects(checkRelease(target),/limit|大小/);
    response=Buffer.from(JSON.stringify(meta));
    contentType='text/plain';
    await assert.rejects(checkRelease(target));
    status=405;
    await assert.rejects(checkRelease(target),/3\.0\.2\+/);
    status=307;
    await assert.rejects(downloadRelease(target,meta),/redirect|重定向/i);
    status=200;
    response=Buffer.concat([archive,Buffer.from('!')]);
    await assert.rejects(downloadRelease(target,meta),/limit|大小/);
    response=archive;
    await assert.rejects(downloadRelease(target,{...meta,sha256:'0'.repeat(64)}),/SHA-256/);
    await assert.rejects(downloadRelease(target,{...meta,fileName:'../'+fileName}));
    let file;
    await assert.rejects(installRelease(target,meta,{prefix:temp,runner:(exe,args,options)=>{
        file=args.at(-1);
        assert.equal(options.shell,false);
        assert.deepEqual(args.slice(-6),['install','-g','--ignore-scripts','--prefix',temp,file]);
        assert.deepEqual(fs.readFileSync(file),archive);
        if (process.platform!=='win32') assert.equal(fs.statSync(path.dirname(file)).mode&0o777,0o700);
        return {status:1};
    }}),/npm/);
    assert.ok(file && !fs.existsSync(path.dirname(file)));
    assert.ok(requests.every(x=>['/launcher/release','/launcher/package'].includes(x.url)));
});

test('Release Core exposes only the public launcher files and observes package changes',async()=>{
    const source=path.join(repo,'src/ProjectHub.Core/bin/Release/net10.0');
    const copy=path.join(temp,'core');
    const dist=path.join(copy,'launcher-dist');
    fs.mkdirSync(dist,{recursive:true});
    for (const name of fs.readdirSync(source)) {
        if (name.endsWith('.dll')||name.endsWith('.json')) fs.copyFileSync(path.join(source,name),path.join(copy,name));
    }
    const file=path.join(dist,fileName);
    fs.writeFileSync(file,archive);
    await require('./core-activity.cjs')(async({origin,admin,restartBinary})=>{
        await restartBinary(path.join(copy,'ProjectHub.Core.dll'));
        const get=async(route,status=200,headers={})=>{
            const response=await fetch(origin+'/launcher/'+route,{headers,redirect:'manual'});
            assert.equal(response.status,status,route);
            assert.match(response.headers.get('cache-control'),/no-store/);
            assert.equal(response.headers.get('x-content-type-options'),'nosniff');
            return response;
        };
        const release=await get('release');
        assert.match(release.headers.get('content-type'),/^application\/json\b/);
        assert.deepEqual(await release.json(),meta);
        const response=await get('package');
        assert.equal(response.headers.get('content-type'),'application/gzip');
        assert.equal(response.headers.get('content-disposition'),'attachment; filename="'+fileName+'"');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()),archive);
        for (const route of ['release','package']) await get(route,403,{Origin:'https://other.example'});
        for (const route of ['login','projects','bind','unbind','logout'])
            assert.equal((await fetch(origin+'/launcher/'+route,{method:'POST',redirect:'manual'})).status,401);
        for (const route of ['/connectors?handler=Launcher','/member?handler=Launcher'])
            assert.equal((await fetch(origin+route,{redirect:'manual'})).status,302,route);
        const download=await admin('/connectors?handler=Launcher');
        assert.equal(download.status,200);
        assert.deepEqual(Buffer.from(await download.arrayBuffer()),archive);
        const changed=Buffer.from(archive);
        changed[10]^=1;
        fs.writeFileSync(file,changed);
        fs.utimesSync(file,new Date(100000),new Date(100000));
        assert.deepEqual(await (await get('release')).json(),metadata(changed));
        const absent=async()=>{
            assert.deepEqual(await (await get('release')).json(),{version,fileName,available:false});
            await get('package',404);
        };
        fs.truncateSync(file,0);
        await absent();
        fs.truncateSync(file,10*1024*1024+1);
        await absent();
        fs.unlinkSync(file);
        await absent();
        const linked=path.join(copy,'linked');
        fs.mkdirSync(linked);
        fs.writeFileSync(path.join(linked,fileName),archive);
        fs.rmdirSync(dist);
        fs.symlinkSync(linked,dist,process.platform==='win32'?'junction':'dir');
        await absent();
        fs.unlinkSync(dist);
        fs.mkdirSync(dist);
        fs.writeFileSync(file,archive);
        assert.deepEqual(await (await get('release')).json(),meta);
    });
});

function sandbox(name) {
    const home=path.join(temp,name),prefix=path.join(home,'global packages'),state=path.join(home,'state');
    fs.mkdirSync(state,{recursive:true,mode:0o700});
    const env={...process.env};
    for (const key of Object.keys(env)) {
        if (/^(npm_config_|nodicarta_)/i.test(key)) delete env[key];
    }
    Object.assign(env,{HOME:home,USERPROFILE:home,TEMP:home,TMP:home,TMPDIR:home,
        NODICARTA_HOME:state,npm_config_prefix:prefix,npm_config_cache:path.join(home,'cache'),
        npm_config_userconfig:path.join(home,'.npmrc'),npm_config_offline:'true'});
    const probe=execFileSync(process.execPath,['-p',
        'JSON.stringify([require("node:os").homedir(),require("node:os").tmpdir(),process.env.npm_config_prefix])'],
        {env,encoding:'utf8',windowsHide:true});
    assert.deepEqual(JSON.parse(probe),[home,home,prefix]);
    const grants=items=>fs.writeFileSync(path.join(state,'state.json'),JSON.stringify({
        format:2,grants:items.map(x=>({...coreAddress(x),secret:'unused'})),bindings:[]
    }),{mode:0o600});
    async function run(args,{code=0,cli=path.join(repo,'launcher/cli.cjs'),source}={}) {
        const vars=source?{...env,NODICARTA_UPDATE_URL:source}:env;
        const result=await promisify(execFile)(process.execPath,[cli,...args],
            {cwd:home,env:vars,windowsHide:true,timeout:30000}).catch(error=>{
                if (!Number.isInteger(error.code)) throw error;
                return error;
            });
        const output=result.stdout+result.stderr;
        assert.equal(result.code??0,code,output);
        return output;
    }
    return {home,prefix,grants,run};
}

test('CLI checks sources, versions and errors without downloading or implicitly trusting LAN HTTP',async t=>{
    const {run,grants}=sandbox('checks');
    let remote=version,status=200;
    const {origin,requests}=await serve(t,(req,res)=>{
        res.writeHead(status,{'Content-Type':'application/json',Location:'/unexpected'});
        res.end(JSON.stringify({...meta,version:remote,fileName:'nodicarta-'+remote+'.tgz'}));
    });
    const check=['up','--check'];
    assert.match(await run(check,{code:1}),/NODICARTA_UPDATE_URL/);
    grants([origin,origin]);
    const current=await run(check);
    assert.match(current,/up to date|已是最新/);
    assert.ok(current.includes(origin)&&current.includes(meta.sha256)&&current.includes(String(meta.size)));
    grants([origin,'https://other.example']);
    assert.match(await run(check,{code:1}),/NODICARTA_UPDATE_URL/);
    remote='99.0.10';
    assert.match(await run(check,{source:origin}),/Update available|有新版本/);
    assert.match(await run([...check,origin],{source:'http://public.example'}),/99\.0\.10/);
    assert.match(await run(['up',origin],{code:1}),/--yes/);
    remote='0.1.0';
    assert.match(await run([...check,origin]),/--allow-downgrade/);
    assert.match(await run(['up',origin,'-y'],{code:1}),/--allow-downgrade/);
    assert.match(await run([...check,origin,'--allow-downgrade']),/Downgrade available|可降级/);
    status=404;
    assert.match(await run([...check,origin],{code:1}),/3\.0\.2\+.*(手动下载|Download manually)/);
    status=302;
    assert.match(await run([...check,origin],{code:1}),/redirect|重定向/i);
    assert.match(await run([...check,'http://public.example'],{code:1}),/HTTPS/);
    assert.match(await run(['up','http://192.168.10.2','--yes'],{code:1}),/LAN HTTP|局域网 HTTP/);
    assert.ok(requests.every(x=>x.url==='/launcher/release'));
});

test('ndct up installs the real package under an isolated prefix, updates only managed Skill and cleans up',async t=>{
    const {home,prefix,run,grants}=sandbox('upgrade');
    let payload=archive;
    const {origin,requests}=await serve(t,(req,res)=>{
        if (req.url==='/launcher/release') {
            res.writeHead(200,{'Content-Type':'application/json'});
            res.end(JSON.stringify(meta));
        } else {
            res.writeHead(200,{'Content-Type':'application/gzip'});
            res.end(payload);
        }
    });
    grants([origin]);
    const prior=path.join(home,'prior');
    fs.cpSync(path.join(repo,'launcher'),prior,{recursive:true});
    const cli=path.join(prior,'cli.cjs');
    fs.writeFileSync(path.join(prior,'package.json'),JSON.stringify({...require('../launcher/package.json'),version:'1.0.0'}));
    const root=path.join(home,'.agents','skills');
    const source=path.join(prior,'skill');
    fs.cpSync(path.join(repo,'skills/nodicarta'),source,{recursive:true});
    fs.writeFileSync(path.join(source,'SKILL.md'),'old bundled skill');
    syncSkill({root,source,action:'install'});
    const skill=path.join(root,'nodicarta','SKILL.md');
    const clean=()=>assert.deepEqual(fs.readdirSync(home).filter(name=>name.startsWith('nodicarta-update-')),[]);
    payload=Buffer.from(archive);
    payload[3]^=1;
    assert.match(await run(['up','--yes'],{cli,code:1}),/SHA-256/);
    assert.ok(!fs.existsSync(prefix));
    clean();
    payload=archive;
    const output=await run(['up','--yes'],{cli});
    assert.ok(output.includes('v'+version)&&output.includes('MCP'));
    assert.match(output,/已更新 Nodicarta Skill|Updated the Nodicarta skill/i);
    const installed=path.join(prefix,process.platform==='win32'?'':'lib','node_modules/nodicarta');
    assert.equal((await run(['--version'],{cli:path.join(installed,'cli.cjs')})).trim(),version);
    assert.deepEqual(fs.readFileSync(skill),fs.readFileSync(path.join(installed,'skill/SKILL.md')));
    assert.notEqual(fs.readFileSync(skill,'utf8'),'old bundled skill');
    assert.deepEqual(requests.map(r=>r.url),['/launcher/release','/launcher/package','/launcher/release','/launcher/package']);
    clean();
    fs.writeFileSync(skill,'my edits');
    assert.match(await run(['up',origin,'-y'],{cli}),/ndct k u/);
    assert.equal(fs.readFileSync(skill,'utf8'),'my edits');
    assert.match(await run(['update',origin,'-y','--no-skill'],{cli}),/已跳过 Skill|Skipped Skill/);
    assert.equal(fs.readFileSync(skill,'utf8'),'my edits');
    fs.unlinkSync(path.join(root,'nodicarta','.nodicarta-managed.json'));
    fs.writeFileSync(path.join(prior,'package.json'),JSON.stringify({...require('../launcher/package.json'),version:'99.0.0'}));
    assert.match(await run(['up','--allow-downgrade','-y'],{cli}),/ndct k u/);
    assert.equal(fs.readFileSync(skill,'utf8'),'my edits');
    assert.ok(!fs.existsSync(path.join(root,'nodicarta','.nodicarta-managed.json')));
    clean();
});

test('menu 11 and up select an update source in two-column text and the short interactive terminal',async t=>{
    const savedEnv=process.env;
    process.env={...savedEnv,NODICARTA_HOME:path.join(temp,'menu'),TERM:'xterm'};
    for (const key of ['NO_COLOR','FORCE_COLOR','NODICARTA_UPDATE_URL']) delete process.env[key];
    t.after(()=>{process.env=savedEnv;});
    const input=new PassThrough();
    input.isTTY=true;
    input.setRawMode=value=>{input.isRaw=value;};
    let output='';
    const out=Object.assign(new PassThrough(),{isTTY:true,rows:14,columns:82,hasColors:()=>true});
    out.on('data',chunk=>{output+=chunk.toString();});
    for (const [key,value] of Object.entries({stdin:input,stdout:out,stderr:out})) {
        const descriptor=Object.getOwnPropertyDescriptor(process,key);
        Object.defineProperty(process,key,{value,configurable:true});
        t.after(()=>Object.defineProperty(process,key,descriptor));
    }

    const {guide}=require('../launcher/guide.cjs');
    const logs=[],calls=[];
    t.mock.method(console,'log',line=>logs.push(stripVTControlCharacters(line)));
    const answers=['11','http://localhost:3000','up','https://other.example','0'];
    const ui={prompt:async()=>answers.shift(),main:args=>calls.push(args),errorText:error=>{throw error;}};
    await guide(ui);
    assert.deepEqual(calls,[['update','http://localhost:3000/mcp'],['update','https://other.example/mcp']]);
    assert.match(logs[0],/\b5\s+.+\s+11\s+(检查或更新启动器|Check or update launcher)/);
    assert.match(logs[0],/\b6\s+(移除本机密钥|Remove local key)/);
    process.env.NODICARTA_UPDATE_URL='http://localhost:3000';
    answers.push('11','up','https://manual.example','0');
    const picks=[0,1];
    await guide({...ui,chooseNumber:count=>{assert.equal(count,2);return picks.shift();}});
    assert.deepEqual(calls.slice(2),[['update','http://localhost:3000/mcp'],['update','https://manual.example/mcp']]);

    let commands,workspace;
    await guide({screen:{menu(items,summary){commands=items;workspace=summary;}}});
    assert.equal(commands.length,11);
    assert.equal(commands[10].alias,'up');
    const screen=require('../launcher/terminal.cjs').start();
    assert.ok(screen);
    try {
        for (const [keys,command] of [['11','update'],['u','unbind'],['up','update'],['/upgrade','update']]) {
            const selected=screen.menu(commands,workspace);
            if (keys==='11') {
                for (const item of commands) assert.ok(stripVTControlCharacters(output).includes('/'+item.name),item.name);
            }
            input.write(keys+'\r');
            assert.equal(await selected,command);
        }
    } finally { screen.close(); }
});
