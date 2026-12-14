'use strict';

// Only loaded for the interactive menu. No terminal control in MCP or pipes.
const os=require('node:os');
const path=require('node:path');
const state=require('./state.cjs');
const logins=require('./logins.cjs');
const {version}=require('./package.json');
const {t,accessLabel}=require('./locale.cjs');

const ansi=process.stdout.isTTY && process.env.TERM!=='dumb' && !('NO_COLOR' in process.env)
    && process.env.FORCE_COLOR!=='0' && process.stdout.hasColors?.();
const paint=code=>text=>ansi?'\x1b['+code+'m'+text+'\x1b[0m':String(text);
const accent=paint('1;36'),bold=paint('1'),muted=paint('90'),good=paint('32'),warn=paint('33');
const clean=text=>String(text).replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,'�');
const width=text=>Array.from(text.replace(/\x1b\[[\d;]*m/g,''),x=>x.codePointAt(0)>=0x2e80?2:1)
    .reduce((a,b)=>a+b,0);
const short=id=>clean(id).slice(0,8);
const host=g=>clean(g.url).replace(/\/mcp$/,'').replace(/^https:\/\//,'');
const access=item=>(item.accessMode==='readWrite'?good:accent)(accessLabel(item));
const row=(n,title)=>'  '+accent(n)+'   '+title;
const field=(title,value)=>'  '+muted(title)+'   '+value;
const line=()=>muted('─'.repeat(Math.max(12,Math.min(60,(process.stdout.columns||64)-4))));
let screen;
const print=(text,n)=>screen?screen.print(text,n):console.log(text);
const option=(n,text)=>print(row(n,text),n);
const title=text=>screen?screen.section(text):print('\n  '+bold(text)+'\n  '+line());
const info=text=>print('  '+text);
const bindLabel=g=>bold(clean(g.name))+'  '+access(g);
const keyPrompt=()=>screen?t('输入密钥序号','Key number'):t('输入密钥序号，回车取消：','Key number (Enter to cancel): ');
const reconnect=t('请重新连接 MCP。','Reconnect MCP.');
const entries=['login','bind','status','projects','unbind','logout','skill','help','setup','rotate','update'];
const aliases=['l','b','s','p','u','o','k','h','i','r','up'];

function keyName(data,g) {
    const label=state.displayKey(g);
    const duplicate=data.grants.some(other=>other.id!==g.id && state.displayKey(other)===label);
    return duplicate?label+' · #'+short(g.id):label;
}

function projectLine(data,g,p,folders,verified=true) {
    const status=logins.bindingStatus(data,g,p,folders);
    const color=!folders.length||!verified?muted:logins.accessChanged(g,p,folders)?warn:good;
    if (!verified) return clean(p.name)+'  '+muted(t('上次','Last known')+' '+accessLabel(p))+'  '+color(status);
    return bindLabel(p)+'  '+color(status);
}

// Keep the path suffix visible in a narrow menu. Always show the whole
// path again before an operation that can affect a folder.
function folderSummary(root) {
    const text=clean(root);
    const room=Math.max(16,(process.stdout.columns||80)-18);
    if (width(text)<=room) return text;
    const prefix=path.parse(text).root+'…';
    let tail='',remaining=room-width(prefix);
    for (const c of Array.from(text).reverse()) {
        remaining-=width(c);
        if (remaining<0) break;
        tail=c+tail;
    }
    return prefix+tail;
}

function workspace(data,session,compact=false) {
    const cwd=process.cwd();
    const columns=process.stdout.columns;
    const exact=data.bindings.find(b=>!path.relative(b.root,cwd));
    const active=state.findBinding(data,cwd);
    const binding=exact||active;
    const lines=[];
    const key=binding?state.choose(data,binding.grant):data.grants.length===1?data.grants[0]:null;
    if (!binding) lines.push(screen?'  '+muted('○ ')+t('当前目录未绑定项目','Unbound workspace'):
        field(t('项目','Project'),muted(t('当前目录未绑定项目。','Unbound workspace.'))));
    if (binding && !exact) lines.push(field(t('根目录','Bound root'),folderSummary(binding.root)));
    if (key) {
        const problem=session.issues.get(key.id);
        const unchecked=!!binding && session.failedBinding===binding.bindingId;
        const live=session.catalogs.get(key.id);
        const items=live??logins.projects(key);
        const current=binding&&logins.projectOf(key,binding);
        const heading=field(binding?t('当前密钥','Current key'):t('本机密钥','Local key'),accent(keyName(data,key)));
        const endpoint=muted(host(key));
        if (screen) {
            lines.push('  '+accent(keyName(data,key)));
            if (!compact) lines.push('  '+endpoint,'');
        } else if (width(heading)+width(endpoint)+2<columns) lines.push(heading+'  '+endpoint);
        else lines.push(heading,'    '+endpoint);
        if (binding && (!active || problem || unchecked || !items.some(p=>p.projectId===current)))
            lines.push(field(t('原项目','Previous project'),clean(logins.pinned(data,binding).name)+'  '+
                warn(!active?t('目录已变更','Folder changed'):problem??(unchecked?t('目录权限未通过核验','Access not verified'):t('授权已变更','Access changed')))));
        if (problem && !binding) lines.push('  '+warn(problem));
        if (!problem && !unchecked && (!binding||active)) {
            const caption=live?t('本次查询','This session'):t('本机记录，选 4 刷新','Local record, 4 to refresh');
            const heading=t('授权项目','Authorized projects');
            lines.push('  '+(screen?bold(heading+' '+items.length)+muted(' · '+caption):muted(heading+' · '+caption)));
            const ordered=items.slice().sort((a,b)=>Number(b.projectId===current)-Number(a.projectId===current));
            const limit=screen?6:Math.max(1,Math.min(6,(process.stdout.rows||24)-17));
            const indent=Math.min(18,Math.max(8,...ordered.slice(0,limit).map(p=>width(clean(p.name)))));
            for (const p of ordered.slice(0,limit)) {
                const here=active&&p.projectId===current;
                const folders=logins.projectFolders(data,key,p);
                if (screen) {
                    const name=clean(p.name),status=logins.bindingStatus(data,key,p,folders);
                    const changed=logins.accessChanged(key,p,folders);
                    const tint=changed?warn:live&&folders.length?good:muted;
                    const permission=live?access(p):muted(accessLabel(p));
                    lines.push('  '+(here?accent('› '):'  ')+(here?bold(name):name)+
                        ' '.repeat(Math.max(2,indent-width(name)+2))+permission+'  '+tint(status));
                } else lines.push('  '+(here?accent('>'):' ')+'  '+projectLine(data,key,p,folders,!!live));
            }
            if (items.length>limit) lines.push('     '+muted(t('选 4 查看全部 '+items.length+' 个项目','Choose 4 for all '+items.length+' projects')));
        }
    } else if (!data.grants.length) {
        if (screen) {
            lines.push('  '+muted(t('本机尚未添加密钥','No local API keys')));
            if (!compact) lines.push('', '  '+bold(t('首次使用','Get started')),
                '  '+accent('1')+'  '+t('输入 Core 地址和 API 密钥','Enter your Core URL and API key'),
                '  '+accent('2')+'  '+t('选择项目要使用的目录','Choose a project folder'));
        } else lines.push('  '+warn(t('本机尚未添加密钥。选择 1 添加 API 密钥。','No API keys. Choose 1 to add a key.')));
    } else {
        lines.push('  '+muted(t('本机有 '+data.grants.length+' 把密钥，选 4 查看授权项目。',
            data.grants.length+' local keys. Choose 4 to see authorized projects.')));
    }
    return lines;
}

const descriptions=[
        t('添加密钥','Add API key'),
        t('绑定或切换项目','Bind or switch project'),t('核对当前权限','Verify access'),
        t('授权项目','Authorized projects'),t('解绑目录','Unbind a folder'),
        t('移除本机密钥','Remove local key'),t('检查或更新 Skill','Check or update Skill'),
        t('命令帮助','Command help'),t('查看 MCP 配置','Show MCP settings'),t('更换密钥','Replace rotated key'),
        t('检查或更新启动器','Check or update launcher')
    ];
const options=entries.map((name,index)=>({
    name,index,label:descriptions[index],alias:aliases[index],number:String(index+1),
    words:[['key','密钥'],['folder','目录'],['access','权限'],['list','项目'],['folder','目录'],
        ['key','密钥'],['skills'],['commands','帮助'],['mcp'],['key','密钥','轮转'],
        ['update','upgrade','更新','升级','launcher','启动器']][index]
}));

async function menu(data,prompt,session) {
    if (screen) {
        const wide=workspace(data,session),narrow=workspace(data,session,true);
        return screen.menu(options,compact=>compact?narrow:wide);
    }
    const summary=workspace(data,session);
    const columns=process.stdout.columns;
    const lines=['','  '+accent('Nodicarta')+'   '+muted('v'+version)+'   '+bold(t('操作向导','Workspace menu')),
        '  '+line(),field(t('目录','Folder'),folderSummary(process.cwd()))];
    lines.push(...summary);
    const actions=descriptions.map((name,i)=>row(i+1,name));
    lines.push('');
    if (process.stdout.columns>=64) {
        const half=Math.ceil(actions.length/2);
        for (let i=0;i<half;i++) {
            const right=actions[i+half];
            lines.push(actions[i]+(right?' '.repeat(32-width(actions[i]))+right:''));
        }
    } else lines.push(...actions);
    lines.push(row(0,t('退出向导','Exit menu')),'  '+line());
    print(lines.join('\n'));
    const answer=(await prompt('  '+accent('>')+' '+t('请选择操作，回车退出：','Choose an action (Enter to exit): '))).toLowerCase();
    if (!answer || answer==='0'||answer==='q') return;
    const count=lines.length+1;
    if (ansi && columns===process.stdout.columns && columns>=48 && count<process.stdout.rows && width(answer)<8 &&
        lines.every(x=>width(x)<columns))
        process.stdout.write('\x1b['+count+'A\r\x1b[J');
    return entries[/^[1-9]\d*$/.test(answer)&&Number(answer)<=entries.length?Number(answer)-1:aliases.indexOf(answer)]||'unknown';
}

async function chooseUpdateSource(sources,{chooseNumber,prompt}) {
    if (sources.length) {
        title(t('选择更新来源','Choose an update source'));
        sources.forEach((source,i)=>option(i+1,source.display));
        option(sources.length+1,t('输入其他自托管 / 商业版地址','Enter another self-hosted or cloud URL'));
        const index=await chooseNumber(sources.length+1,screen?t('选择来源','Source number'):
            t('来源序号，回车取消：','Source number (Enter to cancel): '));
        if (index===undefined) return;
        if (index<sources.length) return sources[index];
    }
    const url=await prompt(t('自托管或商业版 Core 地址，回车取消：','Self-hosted or cloud Core URL (Enter to cancel): '));
    if (url) return require('./connection.cjs').coreAddress(url);
}

function groupProjects(choices) {
    // Names may collide, and two distinct Core servers may share project IDs.
    const groups=new Map();
    choices.forEach(({account,item},index)=>{
        const key=JSON.stringify([account.url,item.projectId]);
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(index);
    });
    return [...groups.values()];
}

async function selectProject(data,choices,chooseNumber) {
    const groups=groupProjects(choices);
    const servers=new Set(choices.map(c=>c.account.url));
    const names=new Set(),duplicates=new Set();
    for (const [i] of groups) {
        const name=clean(choices[i].item.name);
        if (names.has(name)) duplicates.add(name);
        names.add(name);
    }
    if (servers.size===1) info(muted('Core  '+host(choices[0].account)));
    for (const [i,indices] of groups.entries()) {
        const {item,account}=choices[indices[0]];
        const name=clean(item.name);
        const details=[bold(name)];
        if (servers.size>1) details.push(muted(host(account)));
        if (duplicates.has(name)) details.push(muted('#'+short(item.projectId)));
        if (indices.length===1) {
            details.push(access(item),muted(logins.bindingStatus(data,account,item)));
            if (data.grants.length>1) details.push(muted(keyName(data,account)));
        } else details.push(muted(indices.length+t(' 把密钥',' keys')));
        option(i+1,details.join('  '));
    }
    const selected=groups[await chooseNumber(groups.length,screen?t('选择项目','Project number to bind'):undefined)];
    if (!selected || selected.length===1) return selected?.[0];
    title(t('选择 API 密钥','Choose an API key')+' · '+clean(choices[selected[0]].item.name));
    for (const [i,index] of selected.entries()) {
        const {account,item}=choices[index];
        const folders=logins.projectFolders(data,account,item);
        option(i+1,keyName(data,account)+'  '+access(item)+'  '+logins.bindingStatus(data,account,item,folders));
        for (const b of folders) info('    '+muted(clean(b.root)));
    }
    return selected[await chooseNumber(selected.length,keyPrompt())];
}

function resolveFolder(entry) {
    const quoted=entry.length>=2 && (entry[0]==='"'||entry[0]==="'") && entry.at(-1)===entry[0];
    const input=quoted?entry.slice(1,-1):entry;
    if (!input.trim() || /[\x00-\x1f]/.test(input))
        throw Error(t('请输入现有目录的路径。','Enter the path of an existing folder.'));
    if (process.platform==='win32' && (/^[a-z]:(?![\\/])/i.test(input)||/^[\\/]{2}/.test(input)))
        throw Error(t('请使用带盘符的本地绝对路径或相对路径。','Use a local drive path or a relative path.'));
    return path.resolve(input);
}

async function pickTarget(data,{chooseNumber,prompt}) {
    title(t('绑定或切换项目','Bind or switch project'));
    option(1,t('使用当前目录','Use this folder')+'  '+muted(clean(process.cwd())));
    option(2,t('输入其他目录路径','Enter another folder path'));
    const choice=await chooseNumber(2,screen?t('选择目录','Choose a folder'):t('选择目录，回车取消：','Choose a folder (Enter to cancel): '));
    if (choice===undefined) return;
    const entry=choice===0?process.cwd():await prompt(t('目录路径，回车取消：','Folder path (Enter to cancel): '));
    if (!entry) return;
    const root=resolveFolder(entry);
    const target=state.inspectRoot(data,root);
    print(field(t('目标目录','Target folder'),clean(target.root)));
    if (target.existing) print(field(t('原项目','Current project'),bindLabel(logins.pinned(data,target.existing))));
    return target;
}

function reportIssue(session,g,error) {
    const reason=error.status===401?t('本机授权已失效','Local authorization expired'):
        error.status===403?t('没有项目权限','Access denied'):t('暂时无法核对','Unavailable');
    session.issues.set(g.id,reason);
    session.catalogs.delete(g.id);
    return reason;
}

async function bindFolder(data,ui,session,loginId) {
    const target=await pickTarget(data,ui);
    if (!target) return;
    const {root,existing,stamp}=target;
    const onUnavailable=(g,error)=>info(warn(reportIssue(session,g,error))+'  '+muted(keyName(data,g)+' · '+host(g)));
    const choose=async choices=>{
        for (const {account,items} of choices) {
            session.issues.delete(account.id);
            if (account.kind==='launcher') session.catalogs.set(account.id,items);
        }
        const index=await selectProject(data,choices,ui.chooseNumber);
        if (index===undefined || !existing) return index;
        const old=logins.pinned(data,existing);
        const {item,account}=choices[index];
        print(field(t('目录','Folder'),clean(root)));
        print(field(t('原绑定','Previous'),bindLabel(old)+'  '+muted(host(old)+' · '+keyName(data,state.choose(data,existing.grant)))));
        print(field(t('新绑定','New'),bindLabel(item)+'  '+muted(host(account)+' · '+keyName(data,account))));
        if (await ui.confirm(t('确认替换目标目录的绑定？','Replace this folder binding?'),false)) return index;
    };
    const b=await logins.bind(root,undefined,loginId,!!existing,choose,{snapshot:data,stamp,onUnavailable});
    if (!b) return info(muted(t('未更改目录绑定。','No binding changed.')));
    const g=logins.pinned(state.load(),b);
    info(good(t('已绑定','Bound'))+'  '+clean(b.root)+' → '+bindLabel(g)+'  '+reconnect);
}

async function unbindFolder(data,ui) {
    if (!data.bindings.length) return info(t('本机没有已绑定的目录。','No bound folders.'));
    title(t('解绑目录','Unbind a folder'));
    data.bindings.forEach((b,i)=>option(i+1,clean(b.root)+'  '+bindLabel(logins.pinned(data,b))));
    const b=data.bindings[await ui.chooseNumber(data.bindings.length,screen?t('输入解绑序号','Folder number to unbind'):t('输入解绑序号，回车取消：','Folder number to unbind (Enter to cancel): '))];
    if (!b) return;
    info(clean(b.root)+' → '+bindLabel(logins.pinned(data,b))+'  '+keyName(data,state.choose(data,b.grant)));
    if (!await ui.confirm(t('只解绑这个目录并保留项目文件？','Unbind this folder and keep its files?'),false)) return;
    await logins.unbind(b.root,data);
    info(good(t('目录已解绑。','Directory unbound.'))+' '+reconnect);
}

function newSession() {
    return {issues:new Map(),catalogs:new Map()};
}

async function listFolders(data,session=newSession(),selection=false,details=false) {
    if (!details) title(selection==='rotate'?t('更换密钥','Replace rotated key'):
        selection?t('移除本机密钥','Remove a local key'):t('授权项目','Authorized projects'));
    if (!data.grants.length) return info(t('本机尚未添加密钥。运行 ndct l 添加。','No API keys. Run ndct l to add one.'));
    let failed=false;
    const updates=new Map();
    for (const [i,g] of data.grants.entries()) {
        let current=g,items=[],problem;
        if (!selection) {
            try {
                const catalog=await logins.refresh(g);
                items=catalog.items;
                session.issues.delete(g.id);
                if (g.kind==='launcher') {
                    session.catalogs.set(g.id,items);
                    current={...g,...catalog};
                    if (catalog.keyId && (g.keyId!==catalog.keyId || g.keyName!==catalog.keyName ||
                        JSON.stringify(g.items)!==JSON.stringify(items))) updates.set(g.id,catalog);
                }
            } catch(err) {
                problem=reportIssue(session,g,err);
                failed=true;
            }
        }
        const name=accent(keyName(data,current))+'  '+muted(details?clean(g.url):host(g));
        if (i) print('');
        if (selection) option(i+1,name); else print('  '+name);
        if (details) info(t('本机密钥 ID：','Local key ID: ')+g.id);
        const saved=data.bindings.filter(b=>b.grant===g.id);
        if (selection) {
            if (session.issues.has(g.id)) info('    '+warn(session.issues.get(g.id)));
            info('    '+muted(logins.projects(g).map(p=>clean(p.name)).join(' · ')));
            for (const b of saved) info('    '+clean(b.root));
            continue;
        }
        if (problem) info(warn(problem+' · '+t('本机记录','Local record')));
        else if (g.kind!=='launcher') info(muted(t('旧版单项目授权 · 本机记录','Legacy key · local record')));
        for (const p of items) {
            const folders=logins.projectFolders(data,g,p);
            info('  '+projectLine(data,g,p,folders)+(details?'  '+p.projectId:''));
            for (const b of folders) info('      '+muted(clean(b.root)));
        }
        // Never present inaccessible projects as live grants.
        const granted=new Set(items.map(p=>p.projectId));
        for (const b of saved) {
            if (granted.has(logins.projectOf(g,b))) continue;
            const reason=session.issues.has(g.id)?t('仅本机记录','Local record only'):t('已无授权','No longer authorized');
            info('  '+clean(logins.pinned(data,b).name)+'  '+warn(reason)+'  '+clean(b.root));
        }
    }
    logins.saveCatalogs(data,updates);
    if (!selection && data.grants.some(g=>!g.keyHint))
        info(muted(t('部分旧记录没有密钥首尾。重新添加原有效密钥可补全脱敏显示。',
            'Some older keys lack a hint. Add the same key again to show its masked value.')));
    return failed;
}

async function action(name,data,ui,session) {
    const {chooseNumber,confirm,main}=ui;
    if (name==='login') {
        const g=await ui.login(undefined,false,false,undefined,true);
        if (!g) return;
        session.issues.delete(g.id);
        session.catalogs.set(g.id,logins.projects(g));
        info(good(t('已添加密钥','API key added'))+'  '+state.displayKey(g)+'  '+host(g));
        return bindFolder(state.load(),ui,session,g.id);
    }
    if ((name==='bind'||name==='logout'||name==='rotate') && !data.grants.length)
        return info(t('本机尚未添加密钥，请先选择 1。','No API keys. Choose 1 to add a key first.'));
    if (name==='bind') return bindFolder(data,ui,session);
    if (name==='unbind') return unbindFolder(data,ui);
    if (name==='projects') return listFolders(data,session,false);
    if (name==='logout'||name==='rotate') {
        await listFolders(data,session,name);
        const account=data.grants[await chooseNumber(data.grants.length,keyPrompt())];
        if (!account) return;
        if (name==='rotate') {
            const updated=await ui.applyRotation(data,account);
            if (updated) {
                session.issues.delete(updated.id);
                session.catalogs.set(updated.id,logins.projects(updated));
            }
            return;
        }
        const affected=data.bindings.filter(b=>b.grant===account.id);
        info(host(account)+'  '+keyName(data,account));
        for (const b of affected) info(clean(b.root));
        if (!await confirm(t('从本机移除此密钥并解除其全部 '+affected.length+' 个目录绑定？',
            'Remove this key locally and unbind all '+affected.length+' folders?'),false)) return;
        await logins.logout(account.id,data);
        info(good(t('已移除本机密钥。','Local key removed.'))+' '+reconnect);
        return;
    }
    if (name==='status') {
        const b=state.findBinding(data,process.cwd());
        if (!b) return info(t('当前目录未绑定项目。','Unbound workspace.'));
        const g=logins.pinned(data,b);
        info(clean(b.root)+' → '+bindLabel(g)+'  '+muted(host(g)+' · '+keyName(data,state.choose(data,b.grant))));
        session.failedBinding=b.bindingId;
        await logins.verify(g);
        session.failedBinding=null;
        info(good(t('Core 已确认项目权限。','Verified by Core.')));
        return;
    }
    if (name==='skill') {
        const root=path.join(os.homedir(),'.agents','skills');
        const current=ui.skill(root,'status');
        info(current.message);
        if (['missing','outdated'].includes(current.status) &&
            await confirm(t('安装随包的 Nodicarta Skill？','Install the bundled Nodicarta Skill?'),false))
            info(ui.skill(root,'update').message);
        return;
    }
    if (name==='update') {
        const target=await chooseUpdateSource(require('./update.cjs').collectSources(data),ui);
        if (target) return main(['update',target.url]);
        return;
    }
    if (name==='setup') return main(['setup','--no-skill']);
    if (name==='help') return main(['help']);
    info(warn(t('请输入菜单中的数字或字母。','Choose a listed number or letter.')));
}

async function guide(ui) {
    screen=ui.screen;
    const session=newSession();
    for (;;) {
        const data=state.load();
        try {
            const name=await menu(data,ui.prompt,session);
            if (!name) return;
            try {
                await action(name,data,ui,session);
            } catch (error) {
                if (error.interrupted||error.back) throw error;
                info(warn(ui.errorText(error)));
            }
            if (screen && await screen.result()) return;
        } catch (error) {
            if (error.interrupted) return;
            if (error.back) continue;
            throw error;
        }
    }
}

module.exports={guide,groupProjects,resolveFolder,listFolders,chooseUpdateSource};
