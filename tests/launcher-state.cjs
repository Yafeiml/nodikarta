// node --test tests/launcher-state.cjs
'use strict';
const assert = require('node:assert/strict');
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
function instance(home) {
    const env = process.env.NODICARTA_HOME;
    const id = require.resolve('../launcher/state.cjs');
    delete require.cache[id];
    process.env.NODICARTA_HOME = home;
    try { return require(id); }
    finally {
        delete require.cache[id];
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

test('an explicit private state directory protects project credentials and preserves the write lock', t => {
    assert.throws(()=>instance('relative-state'),/absolute/);
    const {home,file,state,login}=fixture(t);
    assert.deepEqual(state.load().grants,[]);
    assert(!fs.existsSync(home));
    const {id,identity,token}=login();
    const grant=state.choose(state.load(),id);
    if (windows) {
        assert.ok(!fs.readFileSync(file,'utf8').includes(token),'Token was not protected on disk');
        assert.ok(state.credentials(grant).token===token);
        // A cached decryption must not let changed grant metadata bypass DPAPI.
        for (const patch of [{accessMode:'readWrite'},{projectId:randomUUID()},{url:'https://other.invalid/mcp'}])
            assert.throws(()=>state.credentials({...grant,...patch}),/protection/);
    } else {
        assert.equal(fs.statSync(home).mode & 0o777,0o700);
        assert.equal(fs.statSync(file).mode & 0o777,0o600);
        fs.chmodSync(file,0o644);
        assert.throws(()=>state.load(),/Unsafe/);
        fs.chmodSync(file,0o600);
        fs.chmodSync(home,0o755);
        assert.throws(()=>state.load(),/Unsafe/);
        fs.chmodSync(home,0o700);
    }
    assert.equal(state.saveLogin(url,token,identity),id);
    const lock=path.join(home,'write.lock');
    fs.writeFileSync(lock,'another process');
    assert.throws(()=>state.logout(id),/locked/);
    assert.equal(fs.readFileSync(lock,'utf8'),'another process');
    assert.equal(state.load().grants.length,1);
});

test('overlapping roots, nested checkouts, sibling prefixes and ambiguous roots fail closed', t => {
    const {folder,login,state,bridge,resolve,home,root}=fixture(t);
    const {id,token}=login();
    const project=folder('workspace','设计 A'), child=folder('workspace','设计 A','src','lib');
    const sibling=folder('workspace','设计 A-old');
    for(const broad of [path.parse(root).root,root,home,folder('private state','child')])
        assert.throws(()=>state.bind(broad,id));
    assert.throws(()=>state.bind('relative',id),/absolute/);
    const binding=state.bind(project,id);
    assert.equal(state.bind(project,id).bindingId,binding.bindingId);
    assert.throws(()=>state.bind(child,id,true),/Overlapping/);
    assert.throws(()=>state.bind(path.dirname(project),id,true),/Overlapping/);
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
    assert.throws(()=>state.unbind(folder('A','child')));
    state.unbind(a);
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
    try { assert.throws(()=>state.load(),/Unsafe/); }
    finally { fs.unlinkSync(home); }
    fs.mkdirSync(home,{mode:0o700});
    fs.writeFileSync(file,'invalid',{mode:0o600});
    assert.throws(()=>state.load(),/Invalid/);
    fs.linkSync(file,path.join(root,'shared'));
    assert.throws(()=>state.load(),/Unsafe/);
});
