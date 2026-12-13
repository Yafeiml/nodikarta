'use strict';

const {t}=require('./locale.cjs');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const state=require('./state.cjs');
const {identify}=require('./mcp.cjs');
const {provision,keyIdentity,sameAccess}=require('./connection.cjs');

const managed=g=>g.kind==='launcher';
const projects=g=>managed(g)?g.items:[g];
const projectOf=(g,b)=>managed(g)?b.projectId:g.projectId;
const pinned=(snapshot,b)=>state.directoryGrant(state.choose(snapshot,b.grant),b);

// Match by local key and project together. A second key for the same
// project neither inherits this key's folders nor makes it look bound.
function projectFolders(data,account,item) {
    return data.bindings.filter(b=>b.grant===account.id && projectOf(account,b)===item.projectId);
}

function accessChanged(account,item,folders) {
    return folders.some(b=>!sameAccess(managed(account)?b:account,item));
}

function bindingStatus(data,account,item,folders=projectFolders(data,account,item)) {
    if (!folders.length) {
        const other=data.grants.some(g=>g.id!==account.id && g.url===account.url && projectFolders(data,g,item).length);
        return other?t('未绑定 · 其他密钥有绑定记录','Unbound · binding recorded for another key'):t('未绑定','Unbound');
    }
    const changed=accessChanged(account,item,folders);
    const label=folders.length===1?t('已绑定','Bound'):t('已绑定 '+folders.length+' 个目录','Bound to '+folders.length+' folders');
    return changed?label+t(' · 权限已变更，请改绑',' · access changed, rebind'):label;
}

async function verify(grant) {
    const identity=await identify(state.credentials(grant));
    if (identity.projectId!==grant.projectId || !sameAccess(identity,grant))
        throw Error(t('项目或权限已变更。请在 Core 中核对后重新绑定。','The project or access changed. Check Core and bind again.'));
    return identity;
}

// The only place where an API key is sent to a new Core is /launcher/login.
// Re-login can reuse an existing login without collecting another secret.
async function refresh(account) {
    return managed(account) ? provision(account,'projects',state.loginToken(account)) : {items:[account]};
}

// The network read never holds the local lock. Commit only validated response
// data, and only if no other terminal has changed the snapshot meanwhile.
function saveCatalogs(snapshot,catalogs) {
    if (!catalogs.size) return;
    state.commit(snapshot,data=>{
        for (const account of data.grants) {
            const catalog=catalogs.get(account.id);
            if (catalog && managed(account)) Object.assign(account,catalog);
        }
    });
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
    if (!sameAccess(item,result)) throw Error(t('项目权限已变更。请运行 ndct p 核对。','Project permissions changed. Check nodicarta projects.'));
    const sealed=state.sealBinding(account,binding,result);
    await verify(state.directoryGrant(account,sealed));
    return sealed;
}

function assertDirectory(binding) {
    if (!state.findBinding({bindings:[binding]},binding.root))
        throw Error(t('原目录已变更。请核对绑定后再继续。','The original directory changed. Check the binding before continuing.'));
}

async function exchange(snapshot,target,key,{replace=false,loginId,migrate,rotation,confirmLegacy}={}) {
    const candidates=snapshot.grants.filter(g=>g.url===target.url);
    const same=candidates.find(g=>managed(g)&&g.digest===state.fingerprintKey(key));
    if (rotation && same)
        throw Error(t('请使用 Core 轮转后新生成且尚未添加的密钥。','Use a newly rotated key that has not been added yet.'));
    if (same && !replace && !migrate) {
        try {
            const refreshed={...await refresh(same),keyHint:state.keyHint(key)};
            state.commit(snapshot,data=>Object.assign(state.choose(data,same.id),refreshed));
            return {...same,...refreshed};
        } catch (err) {
            if (err.status!==401) throw err;
        }
    }
    const reply=await provision(target,'login',key);
    if (!reply) {
        if (rotation||migrate||loginId||candidates.some(managed))
            throw Error(t('此 Core 不支持按密钥授权。请检查服务端版本。','This Core does not support key authorization. Check the server version.'));
        // A legacy server must expose exactly one project.
        const identity=await identify({...target,token:key});
        const id=state.saveLogin(target.url,key,identity,replace,target.lanApproval);
        return state.choose(state.load(),id);
    }
    let account,old;
    try {
        if (!reply.items.length) throw Error(t('此 API 密钥尚未获得任何项目的授权。','No projects are authorized for this API key.'));
        const overlaps=candidates.filter(g=>projects(g).some(p=>reply.items.some(i=>i.projectId===p.projectId)));
        if (rotation) {
            // A rotation can never select by name, abbreviated ID or overlap.
            old=rotation;
            if (!reply.keyId || old.keyId && old.keyId!==reply.keyId)
                throw Error(t('Core 密钥 ID 不匹配或无法核对。未更改本机绑定。','Missing or mismatched Core key ID. Local bindings were not changed.'));
            if (!old.keyId && (projects(old).length!==reply.items.length ||
                projects(old).some(p=>!reply.items.some(i=>i.projectId===p.projectId&&sameAccess(i,p)))))
                throw Error(t('旧记录无法核对密钥 ID，且授权项目或权限不一致。未更改本机绑定。','The legacy key has different project grants. Local bindings were not changed.'));
        } else if (migrate) {
            old=migrate;
            if (same||reply.items.length!==1||reply.items[0].projectId!==old.projectId||
                !sameAccess(reply.items[0],old))
                throw Error(t('迁移需要密钥仍仅授权原项目，且权限没有变化。','Migration requires the same single project and unchanged permissions.'));
        } else if (loginId) {
            old=overlaps.find(g=>g.id===loginId);
            if (!old || same && same!==old) throw Error(t('请核对本机密钥 ID 和已授权的项目。','Check the local key ID and authorized projects.'));
        } else if (same) {
            old=same;
        } else if (replace) {
            if (overlaps.length>1) throw Error(t('请用 --key-id 本机密钥ID 指定要替换的密钥。','Specify the key to replace with --key-id KEY_ID.'));
            old=overlaps[0];
        } else {
            // Upgrade an old copy of the same credential. Keep unrelated
            // credentials distinct even when they share authorized projects.
            old=overlaps.find(g=>!managed(g)&&state.credentials(g).token===key);
        }
        if (reply.keyId && candidates.some(g=>g!==old && g.keyId===reply.keyId))
            throw Error(t('该 Core 密钥已在本机。轮转后请从向导选择 10 更换密钥。','This Core key already exists locally. Choose 10 in the menu after rotation.'));
        // Never send a login credential to a prompt. On a legacy record a
        // matching catalog alone cannot establish that this is the same key.
        if (rotation && !old.keyId && !await confirmLegacy?.({...keyIdentity(reply),items:reply.items})) {
            await cleanup(()=>provision(target,'logout',reply.loginToken));
            return;
        }
        account=state.createAccount(target,key,reply,rotation?.id);
        const previous=snapshot.bindings.filter(b=>b.grant===old?.id);
        const next=[];
        for (const b of previous) {
            assertDirectory(b);
            const item=reply.items.find(i=>i.projectId===projectOf(old,b));
            // Replacing a key must not silently switch a folder's audience.
            const prior=managed(old)?b:old;
            if (!item || item.audience!==prior.audience || (!replace && item.accessMode!==prior.accessMode))
                throw Error(t('此密钥无法保留原有绑定。请核对项目权限。','This key cannot preserve the existing bindings. Check the project permissions.'));
            next.push(await issue(account,{root:b.root,stamp:b.stamp,grant:account.id,bindingId:randomUUID()},item));
        }
        state.commit(snapshot,data=>{
            for (const b of previous) assertDirectory(b);
            if (rotation) {
                // Keep both the local UUID and the menu order. The new login
                // and all per-folder credentials are installed in one rename.
                const byRoot=new Map(next.map(b=>[b.root,b]));
                data.grants=data.grants.map(g=>g.id===old.id?account:g);
                data.bindings=data.bindings.map(b=>b.grant===old.id?byRoot.get(b.root):b);
                return;
            }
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

async function rotate(snapshot,old,key,confirmLegacy) {
    state.assertUnchanged(snapshot);
    if (!snapshot.grants.includes(old) || old.keyId && !keyIdentity(old))
        throw Error(t('本机密钥记录无效。','Invalid local key record.'));
    const target={url:old.url,lanApproval:old.lanApproval};
    return exchange(snapshot,target,key,{rotation:old,confirmLegacy});
}

async function migrate(selector) {
    const snapshot=state.load();
    const old=state.choose({grants:snapshot.grants.filter(g=>!managed(g))},selector);
    const {url,lanApproval,token}=state.credentials(old);
    return exchange(snapshot,{url,lanApproval},token,{migrate:old});
}

async function bind(root,selector,loginId,replace=false,choose,{snapshot=state.load(),onUnavailable,stamp}={}) {
    // Every bind observes the live catalog. If several logins can select
    // this project, never choose the first record or a cached permission.
    const explicit=snapshot.grants.find(g=>g.id===selector);
    const accounts=loginId ? snapshot.grants.filter(g=>g.id===loginId) : explicit?[explicit]:snapshot.grants;
    const choices=[];
    for (const saved of accounts) {
        let catalog;
        try { catalog=await refresh(saved); }
        catch (error) {
            // In the menu the user must explicitly pick a live grant. A stale
            // login must not prevent a different, valid one from being used.
            if (!onUnavailable) throw error;
            onUnavailable(saved,error);
            continue;
        }
        const {items}=catalog;
        const account=managed(saved)?{...saved,...catalog}:saved;
        for (const item of items)
            if (!selector||selector===item.projectId||selector===account.id)
                choices.push({account,items,item});
    }
    if (!choices.length && stamp)
        throw Error(t('没有可用项目，请核对密钥和项目授权。','No projects available. Check your keys and project access.'));
    if (!choices.length || (choices.length>1 && !choose))
        throw Error(t('请运行 ndct p 查看并选择一个项目。需要区分多把密钥时，请使用 ndct b 项目ID --key-id 本机密钥ID。','Select one project from nodicarta projects. If needed, use bind PROJECT_ID --key-id KEY_ID.'));
    const index=choices.length===1 && !stamp ? 0 : await choose(choices);
    if (index===undefined) return;
    if (stamp) {
        state.assertUnchanged(snapshot);
        assertDirectory({root,stamp});
    }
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
        if (!sameAccess(item,existing))
            throw Error(t('项目或权限已变更。请在 Core 中核对后重新绑定。','The project or access changed. Check Core and bind again.'));
        await verify(pinned(snapshot,existing));
        return existing;
    }
    let sealed;
    try {
        sealed=await issue(account,binding,item);
        state.commit(snapshot,data=>{
            assertDirectory(binding);
            Object.assign(state.choose(data,account.id),{items,...keyIdentity(account)});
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

module.exports={exchange,rotate,migrate,refresh,saveCatalogs,projects,projectOf,projectFolders,accessChanged,bindingStatus,pinned,verify,bind,unbind,logout};
