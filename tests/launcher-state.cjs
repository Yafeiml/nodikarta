// node --test tests/launcher-state.cjs
'use strict';
const assert = require('node:assert/strict');
const { t: localized } = require('../launcher/locale.cjs');
const {randomBytes,randomUUID} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const windows = process.platform === 'win32';
const linkType = windows ? 'junction' : 'dir';
const key = () => 'ncm_' + randomBytes(32).toString('hex').toUpperCase();
const url = 'https://example.invalid/mcp';

// Load independent instances to model a running bridge and a separate CLI.
// Neither sees the actual user profile or any real credentials.
function instance(home,entry='../launcher/state.cjs') {
    const env = process.env.NODICARTA_HOME;
    const id = require.resolve('../launcher/state.cjs');
    const moduleId = require.resolve(entry);
    delete require.cache[id];
    delete require.cache[moduleId];
    process.env.NODICARTA_HOME = home;
    try { return require(moduleId); }
    finally {
        delete require.cache[id];
        delete require.cache[moduleId];
        if (env === undefined) delete process.env.NODICARTA_HOME;
        else process.env.NODICARTA_HOME = env;
    }
}

function fixture(t) {
    const parent = fs.realpathSync.native(os.tmpdir());
    const root = fs.mkdtempSync(path.join(parent,'nodicarta-state-'));
    const home = path.join(root,'private state');
    const file = path.join(home,'state.json');
    t.after(() => {
        assert.equal(path.dirname(fs.realpathSync.native(root)),parent);
        assert.match(path.basename(root),/^nodicarta-state-[A-Za-z0-9]+$/);
        fs.rmSync(root,{recursive:true});
    });
    const state = instance(home), bridge = instance(home);
    function folder(...parts) {
        const dir = path.join(root,...parts);
        fs.mkdirSync(dir,{recursive:true,mode:0o700});
        return dir;
    }
    function login(projectId=randomUUID(),endpoint=url) {
        const identity={projectId,name:'Shared title',accessMode:'readOnly'};
        const token=key();
        const id=state.saveLogin(endpoint,token,identity);
        return {identity,id,token};
    }
    const resolve=dir=>bridge.resolve({roots:[dir]});
    return {state,bridge,folder,root,home,file,login,resolve};
}

test('a menu confirmation cannot overwrite a binding changed in a second terminal', t => {
    const {state,bridge,login,folder}=fixture(t);
    const root=folder('project'),first=login(),second=login();
    state.bind(root,first.id);
    const shown=state.load();
    const fresh=bridge.bind(root,second.id,true);
    const changed=localized(/授权信息已变更/,/Local keys changed/);
    assert.throws(()=>state.assertUnchanged(shown),changed);
    assert.throws(()=>state.bind(root,first.id,true,shown),changed);
    assert.equal(state.findBinding(state.load(),root).bindingId,fresh.bindingId);
});

test('an explicit private state directory protects project credentials and preserves the write lock', t => {
    assert.throws(()=>instance('relative-state'),localized(/绝对路径/,/absolute/));
    const {home,file,state,login}=fixture(t);
    assert.deepEqual(state.load().grants,[]);
    assert(!fs.existsSync(home));
    const {id,identity,token}=login();
    const grant=state.choose(state.load(),id);
    if (windows) {
        assert.ok(!fs.readFileSync(file,'utf8').includes(token),'Token was not protected on disk');
        assert.ok(state.credentials(grant).token===token);
        // A cached decryption must not let changed grant metadata bypass DPAPI.
        for (const patch of [{accessMode:'readWrite'},{audience:'published'},{projectId:randomUUID()},{url:'https://other.invalid/mcp'}])
            assert.throws(()=>state.credentials({...grant,...patch}),localized(/凭据保护失败/,/protection/));
    } else {
        assert.equal(fs.statSync(home).mode & 0o777,0o700);
        assert.equal(fs.statSync(file).mode & 0o777,0o600);
        fs.chmodSync(file,0o644);
        assert.throws(()=>state.load(),localized(/存储位置不安全/,/Unsafe/));
        fs.chmodSync(file,0o600);
        fs.chmodSync(home,0o755);
        assert.throws(()=>state.load(),localized(/存储位置不安全/,/Unsafe/));
        fs.chmodSync(home,0o700);
    }
    assert.equal(state.saveLogin(url,token,identity),id);
    const lock=path.join(home,'write.lock');
    fs.writeFileSync(lock,'another process');
    assert.throws(()=>state.logout(id),localized(/已锁定/,/locked/));
    assert.equal(fs.readFileSync(lock,'utf8'),'another process');
    assert.equal(state.load().grants.length,1);
});

test('mixed project audiences survive binding and cannot change during automatic key replacement',async t=>{
    const {state,home,folder,resolve}=fixture(t);
    const logins=instance(home,'../launcher/logins.cjs');
    const read={projectId:randomUUID(),name:'Internal',accessMode:'readOnly'};
    const published={...read,projectId:randomUUID(),name:'Public',audience:'published'};
    const support={...read,projectId:randomUUID(),name:'Help',audience:'support'};
    const catalog={keyId:randomUUID(),keyName:'Mixed',items:[read,published,support]};
    const requests=[];
    let binding;
    t.mock.method(globalThis,'fetch',async (endpoint,{body})=>{
        const action=endpoint.pathname.split('/').pop();
        requests.push(action);
        const {id,projectId}=JSON.parse(body);
        if (action==='login') return Response.json({...catalog,loginToken:key().replace('ncm_','ncl_')});
        if (action==='projects') return Response.json(catalog);
        if (action==='bind') {
            binding=catalog.items.find(p=>p.projectId===projectId);
            return Response.json({...binding,token:key()});
        }
        if (action==='mcp') return Response.json({jsonrpc:'2.0',id,result:{structuredContent:{items:[binding]}}});
        if (action==='logout'||action==='unbind') return Response.json({ok:true});
        throw Error('Unexpected request');
    });
    const account=await logins.exchange(state.load(),{url},key());
    assert.deepEqual(account.items,catalog.items);
    const dir=folder('published');
    await logins.bind(dir,published.projectId,account.id);
    assert.equal(resolve(dir).audience,'published');
    const snapshot=state.load(),old=state.choose(snapshot,account.id);
    for (const audience of [undefined,'support']) {
        const changed={...published,audience};
        catalog.items[1]=changed;
        assert.match(logins.bindingStatus(snapshot,old,changed),localized(/权限已变更/,/access changed/));
        const start=requests.length;
        await assert.rejects(logins.rotate(snapshot,old,key()),localized(/保留原有绑定/,/preserve/));
        await assert.rejects(logins.exchange(snapshot,{url},key(),{replace:true,loginId:old.id}),localized(/保留原有绑定/,/preserve/));
        assert.deepEqual(requests.slice(start),['login','logout','login','logout']);
        assert.deepEqual(state.load(),snapshot);
    }
    await logins.bind(dir,published.projectId,account.id,true);
    assert.equal(resolve(dir).audience,'support');
    const refreshed=state.load();
    await logins.rotate(refreshed,state.choose(refreshed,account.id),key());
    assert.equal(resolve(dir).audience,'support');
});

test('key hints accept only masked API keys and never use a stored credential as a label',t=>{
    const {state}=fixture(t);
    const id=randomUUID(), token='ncm_AbCd'+'9'.repeat(56)+'1a2B';
    const hint=state.keyHint(token);
    assert.equal(hint,'ncm_AbCd••••1a2B');
    assert.equal(state.displayKey({id,keyHint:hint}),hint);
    assert.throws(()=>state.keyHint(token.replace('ncm_','ncl_')));
    for (const value of [undefined,token,'ncm_…',hint+'\x1b[2J',{},[hint]]) {
        const label=state.displayKey({id,keyHint:value,secret:token,digest:state.fingerprintKey(token)});
        assert.equal(label,localized('本机编号 #','Local ID #')+id.slice(0,8));
    }
});

test('login credentials cannot reach MCP, binding credentials stay separate and stale commits fail',t=>{
    const {state,folder,file,resolve}=fixture(t);
    const project={projectId:randomUUID(),name:'Example',accessMode:'readWrite'};
    const apiKey=key(),loginToken=key().replace('ncm_','ncl_');
    const account=state.createAccount({url},apiKey,{items:[project],loginToken});
    assert.ok(state.loginToken(account)===loginToken);
    assert.throws(()=>state.credentials(account),localized(/不能直接访问 MCP/,/cannot access MCP/));
    const first=state.load();
    state.commit(first,data=>{data.grants.push(account);});
    assert.throws(()=>state.commit(first,()=>{}),localized(/已变更/,/changed/));
    const snapshot=state.load(),dir=folder('second');
    const {binding}=state.planBinding(snapshot,dir,account.id,project.projectId);
    assert.throws(()=>state.sealBinding(account,binding,{...project,token:apiKey}),localized(/独立的目录绑定凭据/,/dedicated/));
    const childKey=key();
    const child=state.sealBinding(account,binding,{...project,token:childKey});
    state.commit(snapshot,data=>{data.bindings.push(child);});
    const credential=resolve(dir);
    assert.ok(credential.token===childKey);
    assert.equal(account.keyHint,state.keyHint(apiKey));
    assert.ok(!('keyHint' in credential));
    assert.equal(credential.projectId,project.projectId);
    assert.ok(!JSON.stringify(credential).includes(loginToken));
    const persisted=fs.readFileSync(file,'utf8');
    assert.ok(!persisted.includes(apiKey));
    if (windows) {
        assert.ok(!persisted.includes(loginToken)&&!persisted.includes(childKey));
        assert.throws(()=>state.loginToken({...account,url:'https://other.invalid/mcp'}),localized(/凭据保护失败/,/protection/));
        const other={...child,bindingId:randomUUID()};
        assert.throws(()=>state.credentials(state.directoryGrant(account,other)),localized(/凭据保护失败/,/protection/));
    } else {
        assert.equal(fs.statSync(file).mode&0o777,0o600);
    }
});

test('overlapping roots, nested checkouts, sibling prefixes and ambiguous roots fail closed', t => {
    const {folder,login,state,bridge,resolve,home,root}=fixture(t);
    const {id,token}=login();
    const project=folder('workspace','设计 A'), child=folder('workspace','设计 A','src','lib');
    const sibling=folder('workspace','设计 A-old');
    for(const broad of [path.parse(root).root,root,home,folder('private state','child')])
        assert.throws(()=>state.bind(broad,id));
    assert.throws(()=>state.bind('relative',id),localized(/绝对路径/,/absolute/));
    const binding=state.bind(project,id);
    assert.equal(state.bind(project,id).bindingId,binding.bindingId);
    assert.throws(()=>state.bind(child,id,true),localized(/不能相互嵌套/,/Overlapping/));
    assert.throws(()=>state.bind(path.dirname(project),id,true),localized(/不能相互嵌套/,/Overlapping/));
    assert.equal(resolve(sibling),null);
    assert.equal(resolve(child).bindingId,binding.bindingId);
    assert.ok(resolve(child).token===token);
    const cwd=process.cwd();
    try {
        process.chdir(child);
        assert.equal(bridge.resolve({roots:null}).bindingId,binding.bindingId);
        for(const roots of [[],[project,sibling],[project,child],[sibling],undefined])
            assert.equal(bridge.resolve({roots}),null);
    } finally { process.chdir(cwd); }
    for(const name of ['.git','.hg','.svn']) {
        const marker=path.join(path.dirname(child),name);
        fs.mkdirSync(marker);
        assert.equal(resolve(child),null);
        fs.rmdirSync(marker);
    }
    fs.writeFileSync(path.join(child,'.git'),'gitdir: elsewhere');
    assert.equal(resolve(child),null);
    const alias=path.join(project,'outside');
    fs.symlinkSync(sibling,alias,linkType);
    assert.equal(resolve(alias),null);
    fs.unlinkSync(alias);
    assert.equal(resolve(project).bindingId,binding.bindingId);
});

test('rotating a login invalidates every previous binding identity; logout and unbind take effect immediately', t => {
    const {folder,state,login,resolve}=fixture(t);
    const {id,identity,token}=login();
    const a=folder('A'),b=folder('B'),c=folder('C');
    const oldA=state.bind(a,id),oldB=state.bind(b,id);
    assert.ok(resolve(a).token===token);
    const next=key(),rw={...identity,accessMode:'readWrite'};
    assert.throws(()=>state.saveLogin(url,next,rw),/replace/);
    assert.equal(resolve(a).bindingId,oldA.bindingId);
    const replacement=state.saveLogin(url,next,rw,true);
    assert.notEqual(replacement,id);
    for(const old of [oldA,oldB]) {
        const current=resolve(old.root);
        assert.notEqual(current.bindingId,old.bindingId);
        assert.ok(current.token===next);
        assert.equal(current.accessMode,'readWrite');
    }
    const other=login(identity.projectId,'https://second.invalid/mcp');
    assert.throws(()=>state.bind(c));
    assert.throws(()=>state.bind(c,identity.projectId));
    assert.throws(()=>state.logout());
    assert.throws(()=>state.bind(a,other.id),/replace/);
    const previous=resolve(a).bindingId;
    assert.notEqual(state.bind(a,other.id,true).bindingId,previous);
    assert.ok(resolve(a).token===other.token);
    assert.equal(resolve(a).url,'https://second.invalid/mcp');
    state.bind(c,other.id);
    assert.throws(()=>state.unbind(folder('A','child')),localized(/此目录没有独立绑定/,/No binding at this exact root/));
    state.unbind(a);
    assert.throws(()=>state.unbind(a),localized(/ndct s 查看当前项目的根目录/,/nodicarta status/));
    assert.equal(resolve(a),null);
    assert.ok(resolve(c).token===other.token);
    state.logout(other.id);
    assert.equal(resolve(c),null);
    assert.ok(resolve(b).token===next);
    state.logout(replacement);
    assert.equal(resolve(b),null);
    assert.deepEqual(state.load().grants,[]);
    assert.deepEqual(state.load().bindings,[]);
});

test('deleting then recreating a directory never inherits its previous grant', t => {
    const {folder,state,login,resolve}=fixture(t);
    const {id}=login();
    const root=folder('reused');
    const original=state.bind(root,id);
    fs.renameSync(root,path.join(path.dirname(root),'archived'));
    fs.mkdirSync(root);
    assert.equal(resolve(root),null);
    assert.throws(()=>state.bind(root,id),/replace/);
    assert.notEqual(state.bind(root,id,true).bindingId,original.bindingId);
    fs.rmdirSync(root);
    state.unbind(root);
    assert.deepEqual(state.load().bindings,[]);
    assert(!fs.existsSync(root));
});

test('links cannot redirect a new MCP session or unbind to another registered project', t => {
    const {folder,state,login,resolve}=fixture(t);
    const {id}=login();
    const a=folder('A'), b=folder('B');
    state.bind(a,id);
    const other=state.bind(b,login().id);
    const inside=path.join(a,'linked');
    fs.symlinkSync(b,inside,linkType);
    try {
        assert.ok(resolve(inside)===null,'A link inside project A must not select project B');
        assert.equal(resolve(b).bindingId,other.bindingId);
    } finally { fs.unlinkSync(inside); }
    fs.rmdirSync(a);
    fs.symlinkSync(b,a,linkType);
    try {
        assert.ok(resolve(a)===null,'A replaced project A must not inherit project B');
        state.unbind(a);
        assert.equal(resolve(b)?.bindingId,other.bindingId);
        assert.equal(state.load().bindings.length,1);
    } finally { fs.unlinkSync(a); }
});

test('private state cannot be redirected using a linked home or hard-linked file', t => {
    const {folder,root,home,file,state}=fixture(t);
    const other=folder('outside');
    fs.symlinkSync(other,home,linkType);
    try { assert.throws(()=>state.load(),localized(/存储位置不安全/,/Unsafe/)); }
    finally { fs.unlinkSync(home); }
    fs.mkdirSync(home,{mode:0o700});
    fs.writeFileSync(file,'invalid',{mode:0o600});
    assert.throws(()=>state.load(),localized(/状态无效/,/Invalid/));
    fs.linkSync(file,path.join(root,'shared'));
    assert.throws(()=>state.load(),localized(/存储位置不安全/,/Unsafe/));
});
