'use strict';

const {t}=require('./locale.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {checkConnection,keyIdentity,keyPattern,loginPattern,project,sameAccess} = require('./connection.cjs');

const windows = process.platform === 'win32';
const defaultHome = windows ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'Nodicarta', 'Launcher')
    : path.join(os.homedir(), '.nodicarta');
const home = process.env.NODICARTA_HOME || defaultHome;
if (!path.isAbsolute(home)) throw Error(t('NODICARTA_HOME 必须是绝对路径。','NODICARTA_HOME must be absolute.'));
const file = path.join(home, 'state.json');
const absent = p => fs.lstatSync(p, {throwIfNoEntry:false}) === undefined;

function checkPrivate(target, folder) {
    const st = fs.lstatSync(target);
    if (!(folder ? st.isDirectory() : st.isFile() && st.nlink===1) ||
        (!windows && (st.uid!==process.getuid() || (st.mode & 0o077))))
        throw Error(t('Nodicarta 存储位置不安全。请使用仅当前用户可访问的目录和未链接的普通文件。','Unsafe Nodicarta storage. Use a private directory and regular files.'));
}

function load() {
    if (!absent(home)) checkPrivate(home,true);
    if (absent(file)) return {format:1,grants:[],bindings:[]};
    checkPrivate(file,false);
    let data;
    try { data=JSON.parse(fs.readFileSync(file,'utf8')); } catch {}
    if (![1,2].includes(data?.format) || !Array.isArray(data.grants) || !Array.isArray(data.bindings))
        throw Error(t('启动器状态无效。请用自己的备份恢复。','Invalid launcher state. Restore your private backup.'));
    return data;
}

// Only short local mutations hold this exclusive lock. A crashed owner leaves a
// visible error, not an invitation to overwrite a possibly live process's file.
function assertUnchanged(snapshot,current=load()) {
    if (JSON.stringify(snapshot)!==JSON.stringify(current))
        throw Error(t('操作期间本机授权信息已变更。请运行 ndct p 核对后重试。','Local keys changed during this operation. Check nodicarta projects and retry.'));
}

function change(fn,snapshot) {
    fs.mkdirSync(home,{recursive:true,mode:0o700});
    checkPrivate(home,true);
    const lock=path.join(home,'write.lock'),tmp=path.join(home,randomUUID()+'.tmp');
    try { fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600}); }
    catch { throw Error(t('启动器状态已锁定。请稍后重试，或检查状态目录中的 write.lock 文件。','State locked. Retry or check write.lock in the launcher directory.')); }
    try {
        const state=load();
        if (snapshot) assertUnchanged(snapshot,state);
        const result=fn(state);
        fs.writeFileSync(tmp,JSON.stringify(state)+'\n',{flag:'wx',mode:0o600,flush:true});
        fs.renameSync(tmp,file);
        return result;
    } finally {
        fs.rmSync(tmp,{force:true});
        fs.rmSync(lock,{force:true});
    }
}

// Provisioning takes place outside the lock. A concurrent logout, rebind or
// token rotation must never be overwritten by a delayed server response.
function commit(snapshot,fn) {
    return change(data=>{
        data.format=2;
        return fn(data);
    },snapshot);
}

// Never send the credential on a command line or log child output. Preserve
// the v1 DPAPI context for old single-project credentials until migration.
function protect(value, grant, decrypt=false) {
    if (!windows) return value; // private user-owned 0700/0600 storage
    const fn=decrypt?'Unprotect':'Protect';
    const script="$ErrorActionPreference='Stop';$v=[Console]::ReadLine();$e=[Convert]::FromBase64String([Console]::ReadLine());"+
        "$b=[Security.Cryptography.ProtectedData]::"+fn+"([Convert]::FromBase64String($v),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);"+
        "[Console]::Write([Convert]::ToBase64String($b))";
    const context=grant.kind==='launcher' ? ['login',grant.url,grant.id,grant.digest]
        : [grant.url,grant.projectId,grant.accessMode,grant.id];
    if (grant.audience!==undefined) context.push(grant.audience);
    const entropy=Buffer.from(context.join('\0')).toString('base64');
    const val=decrypt ? value : Buffer.from(value).toString('base64');
    const r=spawnSync('pwsh.exe',['-NoLogo','-NonInteractive','-NoProfile','-Command',script],
        {encoding:'utf8',windowsHide:true,timeout:15000,cwd:home,input:val+'\n'+entropy+'\n'});
    if (r.status!==0 || !r.stdout?.trim()) throw Error(t('Windows 凭据保护失败。请检查 PowerShell 7 和当前用户账号。','Windows credential protection failed. Check PowerShell 7 and the current user.'));
    return decrypt ? Buffer.from(r.stdout,'base64').toString('utf8') : r.stdout;
}

const fingerprintKey=key=>createHash('sha256').update(key).digest('hex');

// Only derive this during API key entry. The local login and folder credentials
// have unrelated bytes and must never be used to build a display hint.
function keyHint(key) {
    if (!keyPattern.test(key)) throw Error(t('API 密钥格式无效。','Invalid API key format.'));
    return 'ncm_'+key.slice(4,8)+'••••'+key.slice(-4);
}

function displayKey(account) {
    const hint=account?.keyHint;
    const masked=typeof hint==='string' && /^ncm_[a-fA-F0-9]{4}••••[a-fA-F0-9]{4}$/.test(hint);
    const identity=keyIdentity(account??{});
    if (identity) return identity.keyName+' · '+identity.keyId.slice(0,8)+(masked?'  '+hint:'');
    if (masked) return hint;
    const id=String(account?.id??'').slice(0,8);
    return t('本机编号 #','Local ID #')+(/^[a-f0-9]{8}$/i.test(id)?id:'—');
}

function createAccount({url,lanApproval},key,reply,id=randomUUID()) {
    const {items,loginToken}=reply;
    checkConnection({url,lanApproval});
    if (!keyPattern.test(key)||!loginPattern.test(loginToken)) throw Error(t('密钥授权信息无效。','Invalid key authorization.'));
    // A first login protects its credential before committing the state file.
    fs.mkdirSync(home,{recursive:true,mode:0o700});
    checkPrivate(home,true);
    const account={kind:'launcher',id,url,lanApproval,digest:fingerprintKey(key),keyHint:keyHint(key),...keyIdentity(reply),items};
    account.secret=protect(loginToken,account);
    return account;
}

function loginToken(account) {
    if (account.kind!=='launcher') throw Error(t('此密钥的旧版授权需要迁移。请先运行 ndct mg。','This legacy key requires migration.'));
    checkConnection(account);
    const token=protect(account.secret,account,true);
    if (!loginPattern.test(token)) throw Error(t('启动器授权凭据无效。','Invalid launcher credential.'));
    return token;
}

// The login credential is intentionally absent from the MCP identity.
function directoryGrant(account,binding) {
    if (account.kind!=='launcher') return account;
    if (!binding.secret||!binding.projectId||binding.grant!==account.id)
        throw Error(t('此目录需要绑定项目。请运行 ndct b。','This directory needs a project binding.'));
    return {...project(binding),id:binding.bindingId,secret:binding.secret,url:account.url,lanApproval:account.lanApproval};
}

function sealBinding(account,binding,identity) {
    const {token}=identity;
    if (!keyPattern.test(token)||fingerprintKey(token)===account.digest)
        throw Error(t('Core 未签发独立的目录绑定凭据。','Core must issue a dedicated binding credential.'));
    const b={...binding,...project(identity),secret:token};
    b.secret=protect(token,directoryGrant(account,b));
    return b;
}

function saveLogin(url,token,identity,replace,lanApproval) {
    checkConnection({url,lanApproval});
    return change(state=>{
        if(state.grants.some(g=>g.kind==='launcher' && g.url===url))
            throw Error(t('此 Core 此前支持按密钥授权。请核对当前服务端版本。','This Core previously supported key authorization. Check the server version.'));
        const old=state.grants.find(g=>g.url===url && g.projectId===identity.projectId);
        const grant={...identity,url,id:randomUUID(),lanApproval,keyHint:keyHint(token)};
        if(old && !replace) {
            if(sameAccess(old,grant) && protect(old.secret,old,true)===token) {
                old.lanApproval=lanApproval;
                old.keyHint=grant.keyHint;
                return old.id;
            }
            throw Error(t('此项目已有其他授权。确认需要更换后，请运行 ndct l --replace。','A different grant exists for this project. Use login --replace to rotate it explicitly.'));
        }
        if(old && old.audience!==grant.audience && state.bindings.some(b=>b.grant===old.id))
            throw Error(t('此密钥无法保留原有绑定。请核对项目权限。','This key cannot preserve the existing bindings. Check the project permissions.'));
        grant.secret=protect(token,grant);
        if(old) {
            state.grants.splice(state.grants.indexOf(old),1);
            for (const b of state.bindings.filter(b=>b.grant===old.id)) {
                b.grant=grant.id;
                b.bindingId=randomUUID();
            }
        }
        state.grants.push(grant);
        return grant.id;
    });
}

function choose(state,selector) {
    const matches=selector ? state.grants.filter(g=>g.id===selector || g.projectId===selector ||
        g.items?.length===1 && g.items[0].projectId===selector) : state.grants;
    if (matches.length!==1) throw Error(t('请运行 ndct p 查看已有密钥，并指定一个本机密钥 ID。','Use nodicarta projects to select one local key ID.'));
    return matches[0];
}

function logout(selector) {
    change(state=>{
        const grant=choose(state,selector);
        state.grants=state.grants.filter(g=>g.id!==grant.id);
        state.bindings=state.bindings.filter(b=>b.grant!==grant.id);
    });
}

function canonical(p) {
    if (!path.isAbsolute(p)) throw Error(t('请使用目录的绝对路径。','Expected an absolute directory.'));
    const root=fs.realpathSync.native(p);
    if (!fs.statSync(root).isDirectory()) throw Error(t('请指定一个目录。','Expected a directory.'));
    return root;
}
function fingerprint(p) {
    const stat=fs.statSync(p,{bigint:true});
    if (!stat.ino) throw Error(t('无法获取此目录的稳定标识。','Directory has no stable file identity.'));
    return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
}
const within=(base,p)=>{
    const rel=path.relative(base,p);
    return !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep);
};
function inspectRoot(state,root) {
    const actual=canonical(root);
    if (path.relative(root,actual)) throw Error(t('请直接使用项目的实际路径，避免使用目录链接。','Use the real project path, not a directory link.'));
    root=actual;
    if (path.dirname(root)===root || within(root,canonical(os.homedir())) || within(root,home) || within(home,root))
        throw Error(t('请绑定项目目录。不能绑定磁盘根目录、用户主目录或启动器状态目录。','Bind a project directory, not the drive, home or launcher state directory.'));
    const existing=state.bindings.find(b=>within(b.root,root)||within(root,b.root));
    if (existing && path.relative(existing.root,root))
        throw Error(t('项目根目录不能相互嵌套。请选择其他目录或使用已绑定的根目录。','Overlapping project roots are not allowed. Choose a different folder or use the bound root.'));
    return {root,existing,stamp:fingerprint(root)};
}
function planBinding(state,root,grantId,projectId,replace=false) {
    const target=inspectRoot(state,root);
    const {existing,stamp}=target;
    root=target.root;
    if(existing) {
        if (!replace && existing.stamp===stamp && existing.grant===grantId && existing.projectId===projectId)
            return {existing};
        if (!replace) throw Error(t('此路径已有绑定。请运行 ndct s 核对，确认需要改绑后再使用 ndct b --replace。','This path is already registered. Check it before using bind --replace.'));
    }
    return {existing,binding:{root,grant:grantId,bindingId:randomUUID(),stamp}};
}

function bind(root,grantId,replace=false,snapshot) {
    return change(state=>{
        const grant=choose(state,grantId);
        if (grant.kind==='launcher') throw Error(t('此绑定需要 Core 授权。','This binding requires Core authorization.'));
        const {existing,binding}=planBinding(state,root,grant.id,undefined,replace);
        if (!binding) return existing;
        if (existing) state.bindings.splice(state.bindings.indexOf(existing),1);
        state.bindings.push(binding);
        return binding;
    },snapshot);
}
function unbind(root) {
    // An explicit, absolute stale path can be removed even after deletion.
    root=path.resolve(root);
    change(state=>{
        const b=state.bindings.find(b=>!path.relative(b.root,root));
        if (!b) throw Error(t('此目录没有独立绑定。运行 ndct s 查看当前项目的根目录。','No binding at this exact root. Use nodicarta status to find the project root.'));
        state.bindings.splice(state.bindings.indexOf(b),1);
    });
}

function findBinding(state,dir) {
    const actual=canonical(dir);
    if (path.relative(dir,actual)) return null;
    dir=actual;
    const matches=state.bindings.filter(b=>within(b.root,dir));
    if (matches.length!==1) return null;
    const b=matches[0];
    if (path.relative(canonical(b.root),b.root) || fingerprint(b.root)!==b.stamp) return null;
    // A nested checkout never inherits an enclosing project's grant.
    while(path.relative(dir,b.root)) {
        if (['.git','.hg','.svn'].some(marker=>!absent(path.join(dir,marker)))) return null;
        const parent=path.dirname(dir);
        if (parent===dir) return null;
        dir=parent;
    }
    return b;
}

let cached;
function credentials(g) {
    if (g.kind==='launcher') throw Error(t('启动器授权凭据不能直接访问 MCP。','A launcher credential cannot access MCP.'));
    checkConnection(g);
    if(!cached || ['id','secret','url','accessMode','audience','projectId'].some(k=>cached[k]!==g[k]))
        cached={...g,token:protect(g.secret,g,true)};
    return {url:g.url,token:cached.token,projectId:g.projectId,accessMode:g.accessMode,lanApproval:g.lanApproval,
        ...(g.audience!==undefined?{audience:g.audience}:{})};
}
function resolve({roots}) {
    if (roots!==null && (!Array.isArray(roots)||roots.length!==1)) return null;
    const state=load(), b=findBinding(state,roots===null?process.cwd():roots[0]);
    if(!b) return null;
    return {...credentials(directoryGrant(choose(state,b.grant),b)),bindingId:b.bindingId};
}
module.exports={load,saveLogin,choose,credentials,logout,bind,unbind,findBinding,resolve,keyHint,displayKey,
    commit,assertUnchanged,createAccount,loginToken,directoryGrant,fingerprintKey,inspectRoot,planBinding,sealBinding};
