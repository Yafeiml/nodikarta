'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes,randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {coreAddress,checkConnection,project}=require('../launcher/connection.cjs');
const {identify}=require('../launcher/mcp.cjs');
const {t,resolveLanguage,accessLabel}=require('../launcher/locale.cjs');

test('CLI and menu share project labels for all access levels, including legacy grants',()=>{
    const read={projectId:randomUUID(),name:'Sample',accessMode:'readOnly'};
    const write={...read,accessMode:'readWrite'};
    assert.deepEqual(project(read),read);
    for (const [item,label] of [
        [read,t('内部资料 · 只读','Internal · Read')],
        [write,t('内部资料 · 读写','Internal · Edit')],
        [project({...read,audience:'published'}),t('公开资料 · 只读','Public · Read')],
        [project({...read,audience:'support'}),t('公开资料 · 含反馈','Public · Feedback')]
    ]) {
        assert.equal(accessLabel(item),label);
        assert.equal(accessLabel(item,true),label);
    }
    for (const audience of ['published','support']) assert.throws(()=>project({...write,audience}));
    for (const audience of ['unknown',null,[]]) assert.throws(()=>project({...read,audience}));
});

test('menu groups only the same project on the same Core and preserves every login',()=>{
    const {groupProjects,resolveFolder}=require('../launcher/guide.cjs');
    const choice=(url,projectId,accessMode)=>({account:{url},item:{name:'Sample',projectId,accessMode}});
    assert.deepEqual(groupProjects([
        choice('https://one.example/mcp','a','readOnly'),
        choice('https://one.example/mcp','b','readOnly'),
        choice('https://one.example/mcp','a','readWrite'),
        choice('https://two.example/mcp','a','readOnly')
    ]),[[0,2],[1],[3]]);
    const name='中文 path';
    assert.equal(resolveFolder('"'+name+'"'),path.resolve(name));
    assert.equal(resolveFolder("'"+name+"'"),path.resolve(name));
    assert.throws(()=>resolveFolder('""'));
});

function inspect(args,env={}) {
    // A file cannot be used as a state directory. Help must not touch it.
    const r=spawnSync(process.execPath,[path.join(__dirname,'../launcher/cli.cjs'),...args],{
        env:{...process.env,...env,NODICARTA_HOME:__filename},encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(r.status,0,args.join(' '));
    return r.stdout;
}

test('desktop UI languages override shell locales and unsupported languages use English',()=>{
    for(const platform of ['win32','darwin']) {
        for(const osLanguage of ['zh-CN','zh-Hant-TW','zh']) {
            const env={LC_ALL:'en_GB.UTF-8',LC_MESSAGES:'de_DE',LANG:'C'};
            assert.equal(resolveLanguage({platform,env,osLanguage}),'zh');
        }
        for(const osLanguage of ['en-US','de-DE','ja-JP','zhx']) {
            const env={LC_ALL:'zh_CN.UTF-8',LC_MESSAGES:'zh_CN',LANG:'zh'};
            assert.equal(resolveLanguage({platform,env,osLanguage}),'en');
        }
    }
});

test('Linux messages honor LC_ALL, LC_MESSAGES and LANG in that order',()=>{
    const linux=env=>resolveLanguage({platform:'linux',env,osLanguage:'en-US'});
    assert.equal(linux({LANG:'zh_CN.UTF-8'}),'zh');
    assert.equal(linux({LANG:'fr_FR',LC_MESSAGES:'zh_TW.UTF-8',LC_ALL:''}),'zh');
    assert.equal(linux({LANG:'zh',LC_MESSAGES:'fr_FR',LC_ALL:'zh_CN'}),'zh');
    for(const value of ['C','POSIX','C.UTF-8','es_MX.UTF-8','zhx']) {
        assert.equal(linux({LANG:'zh',LC_MESSAGES:value}),'en');
        assert.equal(linux({LANG:'zh',LC_MESSAGES:'zh',LC_ALL:value}),'en');
    }
});

test('native help follows the OS without reading a login or executing a command',()=>{
    const reference=inspect([]);
    assert.match(reference,t(/常用命令/,/Quick reference/));
    assert.match(reference,/nodicarta unbind[\s\S]*nodicarta logout/);
    assert.match(inspect(['help','unbind']),t(/目录已删除/,/other bindings are preserved/));
    assert.match(inspect(['logout','-h']),t(/移除本机密钥/,/Remove a local key and all its bindings/));
    if (process.platform==='win32'||process.platform==='darwin') {
        for (const locale of ['zh_CN','en_GB','fr_FR','C.UTF-8'])
            assert.equal(inspect(['--help'],{LC_ALL:locale,LC_MESSAGES:locale,LANG:locale}),reference);
    } else {
        assert.match(inspect(['--help'],{LC_ALL:'zh_CN.UTF-8'}),/常用命令/);
        assert.match(inspect(['--help'],{LC_ALL:'fr_FR.UTF-8',LANG:'zh'}),/Quick reference/);
    }
});

test('ndct shares the original CLI, advertises aliases and resolves help without side effects',()=>{
    const {bin,version}=require('../launcher/package.json');
    assert.equal(bin.nodicarta,'cli.cjs');
    assert.equal(bin.ndct,bin.nodicarta);
    assert.equal(inspect(['v']).trim(),version);
    assert.equal(inspect(['h']),inspect(['--help']));
    assert.match(inspect([]),/ndct b\b/);
    assert.match(inspect([]),/ndct up\s+nodicarta update \[URL\]/);
    const update=inspect(['update','--help'],{NODICARTA_UPDATE_URL:'invalid'});
    assert.match(update,/ndct up\nndct up --check\nndct up https:\/\/core\.example\.org/);
    assert.match(update,/nodicarta update \[URL\] \[--check\] \[--yes\] \[--no-skill\] \[--allow-downgrade\]/);
    assert.equal(inspect(['h','up']),update);
    assert.equal(inspect(['h','u']),inspect(['help','unbind']));
    assert.equal(inspect(['--help','b']),inspect(['help','bind']));
    assert.equal(inspect(['-h','o']),inspect(['help','logout']));
    for(const [short,name] of Object.entries({
        l:'login',p:'projects',s:'status',b:'bind',u:'unbind',o:'logout',
        mg:'migrate',i:'setup',k:'skill',m:'mcp',up:'update'
    })) {
        assert.equal(inspect([short,'--help']),inspect([name,'--help']),short);
    }
});

test('skill shortcuts preserve --skills-dir, default to status and update only on request',t=>{
    const parent=fs.realpathSync.native(os.tmpdir());
    const dir=fs.mkdtempSync(path.join(parent,'nodicarta-alias-'));
    t.after(()=>{
        assert.equal(path.dirname(fs.realpathSync.native(dir)),parent);
        assert.match(path.basename(dir),/^nodicarta-alias-[A-Za-z0-9]+$/);
        fs.rmSync(dir,{recursive:true});
    });
    const root=path.join(dir,'skills with spaces');
    const option=['--skills-dir',root];
    const missing=inspect(['skill','status',...option]);
    assert.equal(inspect(['k',...option]),missing);
    assert.equal(inspect(['k','s',...option]),missing);
    assert.ok(!fs.existsSync(root));
    inspect(['k','u',...option]);
    assert.ok(fs.existsSync(path.join(root,'nodicarta','SKILL.md')));
    assert.notEqual(inspect(['k',...option]),missing);
    assert.equal(inspect(['i',...option]),inspect(['setup',...option]));
});

test('HTTPS, explicit ports and loopback addresses do not require LAN consent',()=>{
    for(const origin of ['https://example.org','https://nas.example.org:5443','https://[::1]:8443',
        'http://127.0.0.1:8080','http://localhost','http://[::1]']) {
        for (const suffix of ['','/','/mcp','/mcp/']) {
            const address=coreAddress(origin+suffix);
            assert.deepEqual(address,{url:origin+'/mcp'});
            checkConnection(address);
        }
    }
});

test('consent is required for the exact private IPv4 endpoint on every request',async()=>{
    for (const host of ['10.0.0.1','10.255.255.254','172.16.0.1','172.31.255.254','192.168.0.1','192.168.255.254']) {
        const origin='http://'+host+':8080',url=origin+'/mcp';
        const target=coreAddress(origin);
        assert.deepEqual(target,{url,lanApproval:url});
        checkConnection(target);
        for (const lanApproval of [undefined,true,url.replace(':8080',':8081'),'http://other.invalid/mcp']) {
            assert.throws(()=>checkConnection({url,lanApproval}),/confirm|确认/);
        }
    }
    const token='ncm_'+randomBytes(32).toString('hex');
    await assert.rejects(identify({url:'http://192.168.1.1/mcp',token}),/confirm|确认/);
});

test('no public HTTP, ambiguous addresses, credentials, non-MCP paths or queries',()=>{
    for (const host of ['example.org','192.168.1.100.example.org','172.15.255.255','172.32.0.1','192.167.1.1',
        '192.169.0.1','11.0.0.1','169.254.0.1','0.0.0.0','[::ffff:192.168.1.1]','[fd00::1]',
        '192.168.1.2.','10.0.0.01','0x0a000001','167772161','10.1','127.1','%31%30.0.0.1']) {
        assert.throws(()=>coreAddress('http://'+host));
        assert.throws(()=>checkConnection({url:'http://'+host+'/mcp',lanApproval:'http://'+host+'/mcp'}));
    }
    for (const bad of ['','localhost','file:///tmp','https://user@core','https://core:0','https://core:65536',
        'https://core?','https://core/#','https://core/foo/../mcp','http://10.0.0.1/mcp?token=x',
        'http://localhost\\@other','http://10.0.0.1\t/mcp','https://core/path','http://10.0.0.1:']) {
        assert.throws(()=>coreAddress(bad));
    }
});

test('noninteractive login cannot approve LAN HTTP or infer a missing URL',()=>{
    const token='ncm_'+randomBytes(32).toString('hex');
    for (const args of [['--token-stdin'],['http://192.168.1.10','--token-stdin'],['http://192.168.1.10'],[]]) {
        const r=spawnSync(process.execPath,[path.join(__dirname,'../launcher/cli.cjs'),'login',...args],{
            encoding:'utf8',env:{...process.env,LC_ALL:'C'},input:'y\n'+token+'\n',timeout:5000,windowsHide:true});
        assert.equal(r.status,1);
        const expectChinese=['win32','darwin'].includes(process.platform) && t(true,false);
        assert.match(r.stderr,expectChinese ? /终端|手动确认|参数有误/ : /interactive|--help/);
        assert.ok(!(r.stdout+r.stderr).includes(token));
    }
});
