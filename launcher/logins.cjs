'use strict';

const {t}=require('./locale.cjs');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const state=require('./state.cjs');
const {identify}=require('./mcp.cjs');
const {provision}=require('./connection.cjs');

const managed=g=>g.kind==='launcher';
const projects=g=>managed(g)?g.items:[g];
const projectOf=(g,b)=>managed(g)?b.projectId:g.projectId;
const pinned=(snapshot,b)=>state.directoryGrant(state.choose(snapshot,b.grant),b);

async function verify(grant) {
    const identity=await identify(state.credentials(grant));
    if (identity.projectId!==grant.projectId || identity.accessMode!==grant.accessMode)
        throw Error(t('项目或权限已变更。请在 Core 中核对后重新绑定。','The project or access changed. Check Core and bind again.'));
    return identity;
}

// The only place where an API key is sent to a new Core is /launcher/login.
// Re-login can reuse an existing login without collecting another secret.
async function refresh(account) {
    return managed(account) ? provision(account,'projects',state.loginToken(account)) : [account];
}

async function release(account,action,bindingId) {
    if (managed(account)) await provision(account,action,state.loginToken(account),{bindingId});
}

async function cleanup(fn) {
    try { await fn(); }
    catch { console.error(t('未能撤销旧凭据或未使用的凭据。请在 Core 中检查此 API 密钥。','Could not revoke the old or unused credential. Review this API key in Core.')); }
}

async function issue(account,binding,item) {
    const result=await provision(account,'bind',state.loginToken(account),
        {projectId:item.projectId,bindingId:binding.bindingId});
    if (item.accessMode!==result.accessMode) throw Error(t('项目权限已变更。请运行 ndct p 核对。','Project permissions changed. Check nodicarta projects.'));
    const sealed=state.sealBinding(account,binding,result);
    await verify(state.directoryGrant(account,sealed));
    return sealed;
}

function assertDirectory(binding) {
    if (!state.findBinding({bindings:[binding]},binding.root))
        throw Error(t('原目录已变更。请核对绑定后再继续。','The original directory changed. Check the binding before continuing.'));
}

async function exchange(snapshot,target,key,{replace=false,loginId,migrate}={}) {
    const candidates=snapshot.grants.filter(g=>g.url===target.url);
    const same=candidates.find(g=>managed(g)&&g.digest===state.fingerprintKey(key));
    if (same && !replace && !migrate) {
        try {
            const items=await refresh(same);
            state.commit(snapshot,data=>{state.choose(data,same.id).items=items;});
            return {...same,items};
        } catch (err) {
            if (err.status!==401) throw err;
        }
    }
    const reply=await provision(target,'login',key);
    if (!reply) {
        if (migrate||loginId||candidates.some(managed))
            throw Error(t('此 Core 不支持启动器登录。请检查服务端版本。','This Core does not support launcher logins. Check the server version.'));
        // A legacy server must expose exactly one project.
        const identity=await identify({...target,token:key});
        const id=state.saveLogin(target.url,key,identity,replace,target.lanApproval);
        return state.choose(state.load(),id);
    }
    let account,old;
    try {
        if (!reply.items.length) throw Error(t('此 API 密钥尚未获得任何项目的授权。','No projects are authorized for this API key.'));
        account=state.createAccount(target,key,reply);
        const overlaps=candidates.filter(g=>projects(g).some(p=>reply.items.some(i=>i.projectId===p.projectId)));
        if (migrate) {
            old=migrate;
            if (same||reply.items.length!==1||reply.items[0].projectId!==old.projectId||
                reply.items[0].accessMode!==old.accessMode)
                throw Error(t('迁移需要密钥仍仅授权原项目，且权限没有变化。','Migration requires the same single project and unchanged permissions.'));
        } else if (loginId) {
            old=overlaps.find(g=>g.id===loginId);
            if (!old || same && same!==old) throw Error(t('请核对登录 ID 和已授权的项目。','Check the login ID and authorized projects.'));
        } else if (same) {
            old=same;
        } else if (replace) {
            if (overlaps.length>1) throw Error(t('请用 --login 登录ID 指定要替换的登录。','Specify the login to replace with --login LOGIN_ID.'));
            old=overlaps[0];
        } else {
            // Upgrade an old copy of the same credential. Keep unrelated
            // credentials distinct even when they share authorized projects.
            old=overlaps.find(g=>!managed(g)&&state.credentials(g).token===key);
        }
        const previous=snapshot.bindings.filter(b=>b.grant===old?.id);
        const next=[];
        for (const b of previous) {
            assertDirectory(b);
            const item=reply.items.find(i=>i.projectId===projectOf(old,b));
            if (!item||(!replace&&item.accessMode!==(managed(old)?b:old).accessMode))
                throw Error(t('此登录无法保留原有绑定。请核对项目权限。','This login cannot preserve the existing bindings. Check the project permissions.'));
            next.push(await issue(account,{root:b.root,stamp:b.stamp,grant:account.id,bindingId:randomUUID()},item));
        }
        state.commit(snapshot,data=>{
            for (const b of previous) assertDirectory(b);
            if (old) {
                data.grants=data.grants.filter(g=>g.id!==old.id);
                data.bindings=data.bindings.filter(b=>b.grant!==old.id);
            }
            data.grants.push(account);
            data.bindings.push(...next);
        });
    } catch (error) {
        // Revokes all new child credentials, including an interrupted bind.
        await cleanup(()=>provision(target,'logout',reply.loginToken));
        throw error;
    }
    if (old) await cleanup(()=>release(old,'logout'));
    return account;
}

async function migrate(selector) {
    const snapshot=state.load();
    const old=state.choose({grants:snapshot.grants.filter(g=>!managed(g))},selector);
    const {url,lanApproval,token}=state.credentials(old);
    return exchange(snapshot,{url,lanApproval},token,{migrate:old});
}

async function bind(root,selector,loginId,replace=false,choose,{snapshot=state.load(),guided=false}={}) {
    // Every bind observes the live catalog. If several logins can select
    // this project, never choose the first record or a cached permission.
    const explicit=snapshot.grants.find(g=>g.id===selector);
    const accounts=loginId ? snapshot.grants.filter(g=>g.id===loginId) : explicit?[explicit]:snapshot.grants;
    const choices=[];
    for (const account of accounts) {
        let items;
        try { items=await refresh(account); }
        catch (error) {
            // In the menu the user must explicitly pick a live grant. A stale
            // login must not prevent a different, valid one from being used.
            if (!guided || accounts.length===1) throw error;
            console.error(t('无法刷新此登录，已跳过：','Skipped an unavailable login: ')+account.id);
            continue;
        }
        for (const item of items)
            if (!selector||selector===item.projectId||selector===account.id)
                choices.push({account,items,item});
    }
    if (!choices.length || (choices.length>1 && !choose))
        throw Error(t('请运行 ndct p 查看并选择一个项目。需要区分多个登录时，请使用 ndct b 项目ID --login 登录ID。','Select one project from nodicarta projects. If needed, use bind PROJECT_ID --login LOGIN_ID.'));
    const index=choices.length===1 && !guided ? 0 : await choose(choices);
    if (index===undefined) return;
    if (guided) state.assertUnchanged(snapshot);
    const {account,items,item}=choices[index];
    if (!managed(account)) {
        await verify(account);
        const {existing}=state.planBinding(snapshot,root,account.id,undefined,replace);
        const binding=state.bind(root,account.id,replace,snapshot);
        if (existing && existing.bindingId!==binding.bindingId)
            await cleanup(()=>release(state.choose(snapshot,existing.grant),'unbind',existing.bindingId));
        return binding;
    }
    const {binding,existing}=state.planBinding(snapshot,root,account.id,item.projectId,replace);
    if (!binding) {
        await verify(pinned(snapshot,existing));
        return existing;
    }
    let sealed;
    try {
        sealed=await issue(account,binding,item);
        state.commit(snapshot,data=>{
            assertDirectory(binding);
            state.choose(data,account.id).items=items;
            if (existing) data.bindings=data.bindings.filter(b=>b.bindingId!==existing.bindingId);
            data.bindings.push(sealed);
        });
    } catch(error) {
        if (error.status!==409) await cleanup(()=>release(account,'unbind',binding.bindingId));
        throw error;
    }
    if (existing) await cleanup(()=>release(state.choose(snapshot,existing.grant),'unbind',existing.bindingId));
    return sealed;
}

async function unbind(root,snapshot=state.load()) {
    const existing=snapshot.bindings.find(b=>!path.relative(b.root,path.resolve(root)));
    if (!existing) throw Error(t('此目录没有独立绑定。运行 ndct s 查看当前项目的根目录。','No binding at this exact root. Use nodicarta status to find the project root.'));
    state.assertUnchanged(snapshot);
    await release(state.choose(snapshot,existing.grant),'unbind',existing.bindingId);
    state.commit(snapshot,data=>{data.bindings=data.bindings.filter(b=>b.bindingId!==existing.bindingId);});
}

async function logout(selector,snapshot=state.load()) {
    const account=state.choose(snapshot,selector);
    state.assertUnchanged(snapshot);
    await release(account,'logout');
    state.commit(snapshot,data=>{
        data.grants=data.grants.filter(g=>g.id!==account.id);
        data.bindings=data.bindings.filter(b=>b.grant!==account.id);
    });
}

module.exports={exchange,migrate,refresh,projects,projectOf,pinned,verify,bind,unbind,logout};
