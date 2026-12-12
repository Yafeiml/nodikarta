'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {checkConnection} = require('./connection.cjs');

const windows = process.platform === 'win32';
const defaultHome = windows ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'Nodicarta', 'Launcher')
    : path.join(os.homedir(), '.nodicarta');
const home = process.env.NODICARTA_HOME || defaultHome;
if (!path.isAbsolute(home)) throw Error('NODICARTA_HOME must be absolute.');
const file = path.join(home, 'state.json');
const absent = p => fs.lstatSync(p, {throwIfNoEntry:false}) === undefined;

function checkPrivate(target, folder) {
    const st = fs.lstatSync(target);
    if (!(folder ? st.isDirectory() : st.isFile() && st.nlink===1) ||
        (!windows && (st.uid!==process.getuid() || (st.mode & 0o077))))
        throw Error('Unsafe Nodicarta storage. Use a private directory and regular files.');
}

function load() {
    if (!absent(home)) checkPrivate(home,true);
    if (absent(file)) return {format:1,grants:[],bindings:[]};
    checkPrivate(file,false);
    let data;
    try { data=JSON.parse(fs.readFileSync(file,'utf8')); } catch {}
    if (data?.format!==1 || !Array.isArray(data.grants) || !Array.isArray(data.bindings))
        throw Error('Invalid launcher state. Restore your private backup.');
    return data;
}

// Only short local mutations hold this exclusive lock. A crashed owner leaves a
// visible error, not an invitation to overwrite a possibly live process's file.
function change(fn) {
    fs.mkdirSync(home,{recursive:true,mode:0o700});
    checkPrivate(home,true);
    const lock=path.join(home,'write.lock'),tmp=path.join(home,randomUUID()+'.tmp');
    try { fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600}); }
    catch { throw Error('State locked. Retry or check write.lock in the launcher directory.'); }
    try {
        const state=load(), result=fn(state);
        fs.writeFileSync(tmp,JSON.stringify(state)+'\n',{flag:'wx',mode:0o600,flush:true});
        fs.renameSync(tmp,file);
        return result;
    } finally {
        fs.rmSync(tmp,{force:true});
        fs.rmSync(lock,{force:true});
    }
}

// Never send the credential on a command line, and never log child output.
// On Windows bind the secret to the current user and this Core/project pair.
function protect(value, grant, decrypt=false) {
    if (!windows) return value; // private user-owned 0700/0600 storage
    const fn=decrypt?'Unprotect':'Protect';
    const script="$ErrorActionPreference='Stop';$v=[Console]::ReadLine();$e=[Convert]::FromBase64String([Console]::ReadLine());"+
        "$b=[Security.Cryptography.ProtectedData]::"+fn+"([Convert]::FromBase64String($v),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);"+
        "[Console]::Write([Convert]::ToBase64String($b))";
    const entropy=Buffer.from([grant.url,grant.projectId,grant.accessMode,grant.id].join('\0')).toString('base64');
    const val=decrypt ? value : Buffer.from(value).toString('base64');
    const r=spawnSync('pwsh.exe',['-NoLogo','-NonInteractive','-NoProfile','-Command',script],
        {encoding:'utf8',windowsHide:true,timeout:15000,cwd:home,input:val+'\n'+entropy+'\n'});
    if (r.status!==0 || !r.stdout?.trim()) throw Error('Windows credential protection failed. Check PowerShell 7 and the current user.');
    return decrypt ? Buffer.from(r.stdout,'base64').toString('utf8') : r.stdout;
}

function saveLogin(url,token,identity,replace,lanApproval) {
    checkConnection({url,lanApproval});
    return change(state=>{
        const old=state.grants.find(g=>g.url===url && g.projectId===identity.projectId);
        const grant={...identity,url,id:randomUUID(),lanApproval};
        if(old && !replace) {
            if(old.accessMode===grant.accessMode && protect(old.secret,old,true)===token) {
                old.lanApproval=lanApproval;
                return old.id;
            }
            throw Error('A different grant exists for this project. Use login --replace to rotate it explicitly.');
        }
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
    const matches=selector ? state.grants.filter(g=>g.id===selector || g.projectId===selector) : state.grants;
    if (matches.length!==1) throw Error('Choose exactly one login using nodicarta projects and its ID.');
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
    if (!path.isAbsolute(p)) throw Error('Expected an absolute directory.');
    const root=fs.realpathSync.native(p);
    if (!fs.statSync(root).isDirectory()) throw Error('Expected a directory.');
    return root;
}
function fingerprint(p) {
    const stat=fs.statSync(p,{bigint:true});
    if (!stat.ino) throw Error('Directory has no stable file identity.');
    return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
}
const within=(base,p)=>{
    const rel=path.relative(base,p);
    return !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep);
};
function bind(root,grantId,replace=false) {
    const actual=canonical(root);
    if (path.relative(root,actual)) throw Error('Use the real project path, not a directory link.');
    root=actual;
    if (path.dirname(root)===root || within(root,canonical(os.homedir())) || within(root,home) || within(home,root))
        throw Error('Bind a project directory, not the drive, home or launcher state directory.');
    return change(state=>{
        const grant=choose(state,grantId);
        const existing=state.bindings.find(b=>within(b.root,root)||within(root,b.root));
        const stamp=fingerprint(root);
        if(existing) {
            if (path.relative(existing.root,root)) throw Error('Overlapping project roots are not allowed. Unbind the other root first.');
            if (existing.stamp===stamp && existing.grant===grant.id) return existing;
            if (!replace) throw Error('This path is already registered. Check it before using bind --replace.');
            state.bindings.splice(state.bindings.indexOf(existing),1);
        }
        const binding={root,grant:grant.id,bindingId:randomUUID(),stamp};
        state.bindings.push(binding);
        return binding;
    });
}
function unbind(root) {
    // An explicit, absolute stale path can be removed even after deletion.
    root=path.resolve(root);
    change(state=>{
        const b=state.bindings.find(b=>!path.relative(b.root,root));
        if (!b) throw Error('No binding at this exact root. Use nodicarta status to find the project root.');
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
    checkConnection(g);
    if(!cached || ['id','secret','url','accessMode','projectId'].some(k=>cached[k]!==g[k]))
        cached={...g,token:protect(g.secret,g,true)};
    return {url:g.url,token:cached.token,projectId:g.projectId,accessMode:g.accessMode,lanApproval:g.lanApproval};
}
function resolve({roots}) {
    if (roots!==null && (!Array.isArray(roots)||roots.length!==1)) return null;
    const state=load(), b=findBinding(state,roots===null?process.cwd():roots[0]);
    if(!b) return null;
    return {...credentials(choose(state,b.grant)),bindingId:b.bindingId};
}
module.exports={load,saveLogin,choose,credentials,logout,bind,unbind,findBinding,resolve};
