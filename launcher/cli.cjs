#!/usr/bin/env node
'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {t}=require('./locale.cjs');
const {version}=require('./package.json');
const {serve}=require('./mcp.cjs');
let state,logins;
const {coreAddress,keyPattern}=require('./connection.cjs');
const {syncSkill}=require('./skills.cjs');

const accessName=mode=>mode==='readWrite'?t('读写','readWrite'):t('只读','readOnly');
const label=g=>display(g.name)+' '+g.projectId+' ('+accessName(g.accessMode)+') '+g.url;
// Only expand exact command names. Never abbreviate options, paths or IDs.
const shortcuts=new Map([
    ['login','l'], ['projects','p'], ['status','s'], ['bind','b'], ['unbind','u'],
    ['logout','o'], ['migrate','mg'], ['setup','i'], ['skill','k'], ['mcp','m'],
    ['help','h'], ['version','v']
]);
const commands=new Map(Array.from(shortcuts,([name,abbr])=>[abbr,name]));
const expand=word=>commands.get(word)??word;
function help(topic) {
    const lines=[
        ['login','[URL]',t('登录 Core，按提示选择项目','Sign in to Core and choose a project')],
        ['projects','',t('查看登录 ID、项目 ID、权限和目录','List login IDs, projects, access and folders')],
        ['status','',t('核对当前目录和项目权限','Verify this folder and its access')],
        ['bind','[PROJECT_ID]',t('将当前目录绑定到指定项目','Bind the current directory to one project')],
        ['unbind','[PATH]',t('只解绑指定根目录，默认当前目录','Unbind one root only (default: current folder)')],
        ['logout','[LOGIN_ID]',t('退出该登录，并解除它的所有绑定','Remove one login and all its bindings')],
        ['migrate','[LOGIN_ID]',t('升级旧版单项目登录，保留原有绑定','Upgrade a legacy login, retaining bindings')],
        ['setup','[--no-skill]',t('安装或更新 Skill，输出 MCP 配置','Install/update the Skill and print MCP settings')],
        ['skill','status',t('检查 Skill，可用 update 同步随包版本','Check the Skill. Use update to sync it')],
        ['mcp','',t('由智能体通过标准输入输出启动','Start the stdio service for an MCP host')],
        ['help','[COMMAND]',t('查看命令用法和示例','Show command help and examples')],
        ['version','',t('查看启动器版本','Show launcher version')]
    ];
    const more={
        login:['nodicarta login https://core.example.org',
            'nodicarta login URL --token-stdin',
            'nodicarta login [URL] --replace [--login LOGIN_ID]',
            t('在终端提示时输入 API 密钥。管道模式不绑定目录。','Enter the API key at the hidden prompt. Pipe mode never binds a folder.')],
        bind:['nodicarta bind PROJECT_ID --login LOGIN_ID','nodicarta bind PROJECT_ID --replace',
            t('先运行 nodicarta projects 复制 ID。仅在确认改绑时使用 --replace。','Copy IDs from nodicarta projects. Use --replace only to rebind intentionally.')],
        unbind:[process.platform==='win32'?'nodicarta unbind "D:\\Work\\Project A"':'nodicarta unbind "/work/Project A"',
            t('即使目录已删除，也可指定原路径。不会删除项目文件或其他绑定。','The old path works after deletion. Project files and other bindings are preserved.')],
        logout:[t('仅退出指定的本机登录。要撤销整把 API 密钥，请到 Core 的连接器页面操作。','To revoke the API key itself, open Connectors in Core.')],
        migrate:[t('有多个旧登录时，请先用 nodicarta projects 查登录 ID。','Use nodicarta projects to pick an ID if there are multiple legacy logins.')],
        skill:['ndct k s   nodicarta skill status','ndct k u   nodicarta skill update',
            'nodicarta skill install|status|update|remove [--skills-dir PATH]'],
        setup:['nodicarta setup [--no-skill] [--skills-dir PATH]']
    };
    const selected=topic ? lines.filter(row=>row[0]===topic) : lines;
    if (!selected.length) throw Error(t('未知命令。输入 nodicarta 查看常用命令。','Unknown command. Run nodicarta for help.'));
    const output=['Nodicarta '+version+' · '+(topic||t('常用命令','Quick reference')),'',
        t('  简写     完整命令','  Short    Full command')];
    for(const [name,args,meaning] of selected)
        output.push(('  ndct '+shortcuts.get(name)).padEnd(11)+('nodicarta '+name+(args?' '+args:'')).padEnd(31)+meaning);
    const examples=topic ? more[topic] : [
        t('切换当前目录的项目','Switch this folder to another project'),
        '  ndct p','  ndct b PROJECT_ID --replace',
        t('把 PROJECT_ID 换成项目 ID。绑定变更后请重新连接 MCP。','Replace PROJECT_ID with the project ID. Reconnect MCP after binding changes.'),
        t('输入 ndct h u 查看解绑示例。简写和完整命令可混用。','Try ndct h u for unbinding examples. Short and full names can be mixed.')
    ];
    if(examples) output.push('',...examples);
    console.log(output.join('\n'));
}

const cancelled=()=>Error(t('已取消操作。','Cancelled.'));
const display=value=>JSON.stringify(value).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'');

async function chooseNumber(count,message=t('输入要绑定的项目序号，回车跳过：','Project number to bind (Enter to skip): ')) {
    for (;;) {
        const entry=await prompt(message);
        if (!entry) return;
        if (/^[1-9][0-9]*$/.test(entry) && Number(entry)<=count) return Number(entry)-1;
        console.error(t('请输入列表中的序号。','Choose a number from the list.'));
    }
}
async function chooseBinding(choices,compact=false) {
    console.log(t('当前目录：','Current directory: ')+display(process.cwd()));
    for(const [index,{account,item}] of choices.entries()) {
        if (compact) {
            console.log((index+1)+'. '+display(item.name)+' ('+accessName(item.accessMode)+') · '+account.url);
            if (choices.some(c=>c.item!==item && c.item.name===item.name))
                console.log('   '+t('项目 ID：','Project ID: ')+item.projectId+' · '+t('登录 ID：','Login ID: ')+account.id);
            continue;
        }
        console.log((index+1)+'. '+label({...item,url:account.url}));
        console.log('   '+t('登录 ID：','Login ID: ')+account.id);
    }
    return chooseNumber(choices.length);
}

// Avoid terminal echo before the prompt is visible. Never use a piped line
// as a human confirmation and never forward pasted lines to the next prompt.
async function prompt(message,hidden=false) {
    const input=process.stdin;
    if (!input.isTTY || !input.setRawMode || !process.stderr.isTTY)
        throw Error(t('请在终端登录。自动化请指定地址并使用 --token-stdin。','Use an interactive terminal, or supply a URL and --token-stdin.'));
    const raw=input.isRaw;
    input.setRawMode(true);
    try {
        return await new Promise((resolve,reject)=>{
            let value='';
            const finish=err=>{
                input.off('data',collect);
                input.off('end',cancel);
                input.off('error',cancel);
                if (err) reject(err);
                else resolve(value.trim());
            };
            const cancel=()=>finish(Object.assign(cancelled(),{interrupted:true}));
            const collect=chunk=>{
                for (const ch of chunk.toString()) {
                    if (ch==='\x03'||ch==='\x04') return cancel();
                    if (ch==='\r'||ch==='\n') return finish();
                    if (ch==='\b'||ch==='\x7f') {
                        if (!hidden && value) process.stderr.write('\b \b');
                        value=value.slice(0,-1);
                        continue;
                    }
                    if (ch<' ' || value.length >= (hidden ? 256 : 2048)) return cancel();
                    value+=ch;
                    if (!hidden) process.stderr.write(ch);
                }
            };
            input.once('end',cancel);
            input.once('error',cancel);
            input.on('data',collect);
            input.resume();
            process.stderr.write(message);
        });
    } finally {
        input.pause();
        input.setRawMode(raw);
        process.stderr.write('\n');
    }
}

async function confirm(message,defaultYes) {
    for (;;) {
        const answer=(await prompt(message+(defaultYes?' [Y/n] ':' [y/N] '))).toLowerCase();
        if (!answer) return defaultYes;
        if (['y','yes','是'].includes(answer)) return true;
        if (['n','no','否'].includes(answer)) return false;
        process.stderr.write(t('请输入 y 或 n。\n','Enter y or n.\n'));
    }
}

async function readToken(fromPipe) {
    if (!fromPipe) return prompt(t('请粘贴 Core API 密钥（输入隐藏），按回车继续：','Paste the Core API key or connector token (hidden), then press Enter: '),true);
    if(process.stdin.isTTY) throw Error(t('请仅通过私有管道使用 --token-stdin。','Use --token-stdin only with a private pipe.'));
    let value='';
    for await (const chunk of process.stdin) {
        value+=chunk;
        if(value.length>256) throw Error(t('请只输入一把 API 密钥。','Expected a single connector token.'));
    }
    return value.trim();
}

async function login(address,pipe,replace,loginId,guided=false) {
    if (!address) address=await prompt(t('请输入 Core 地址（含 http:// 或 https://）：','Core URL (include http:// or https://): '));
    if (guided && !address) return;
    let target;
    try { target=coreAddress(address); }
    catch { throw Error(t('请输入 HTTPS 根地址或 /mcp 地址。HTTP 仅限本机回环或局域网私有 IPv4 地址。','Enter an HTTPS Core URL or /mcp endpoint. HTTP requires loopback or a private LAN IPv4 address.')); }
    const {url,lanApproval}=target;
    if (lanApproval) {
        if (pipe) throw Error(t('局域网 HTTP 登录需要手动确认。使用 --token-stdin 时请改用 HTTPS。','LAN HTTP requires interactive confirmation. Use HTTPS for --token-stdin.'));
        process.stderr.write(t('警告：HTTP 会明文传输连接器令牌和项目资料。请仅在可信局域网使用，建议改用 HTTPS。','Warning: HTTP exposes the connector token and project data in plaintext. Only proceed on a trusted LAN. Prefer HTTPS.')+'\n'+url+'\n');
        if (!await confirm(t('信任此地址并继续使用 HTTP？','Trust this address and continue over HTTP?'),false)) throw cancelled();
    }
    const token=await readToken(pipe);
    if(!keyPattern.test(token)) throw Error(t('请使用有效的 Core API 密钥。','Expected a Nodicarta API key.'));
    const account=await logins.exchange(state.load(),target,token,{replace,loginId});
    const {id}=account;
    const items=logins.projects(account);
    if (!account.kind) console.error(t('旧版 Core 仅支持单项目令牌。升级 Core 后请执行 nodicarta migrate。','Legacy Core uses a single project token. Run nodicarta migrate after upgrading Core.'));
    if (pipe) {
        for (const item of items) console.log(t('登录成功：','Signed in: ')+label({...item,url}));
        return console.log(t('登录 ID：','Login ID: ')+id);
    }
    console.log(t('登录成功','Signed in')+' · '+url+'\n'+t('登录 ID：','Login ID: ')+id);
    for (const [index,item] of items.entries()) {
        const access=accessName(item.accessMode);
        console.log((items.length>1?(index+1)+'. ':'')+display(item.name)+' ('+access+') · '+item.projectId);
    }
    const cwd=process.cwd();
    if (guided && state.load().bindings.some(b=>!path.relative(b.root,cwd)))
        return console.log(t('已保存登录。当前绑定未变，选择 2 可切换项目。','Login saved. Choose 2 to switch the current binding.'));
    let selected;
    if (items.length>1) {
        console.log(t('当前目录：','Current directory: ')+display(cwd));
        selected=items[await chooseNumber(items.length)];
    } else if (items.length && await confirm(t('是否绑定当前工作目录 ','Bind the current directory ')+display(cwd)+'?',true))
        selected=items[0];
    if (!selected)
        return console.log(t('登录已保存。要稍后绑定，请在项目目录运行 ','Login saved. To bind later, run this from your project: ')+
            'nodicarta bind '+(items.length===1?id:t('项目ID','PROJECT_ID')+' --login '+id));
    // Login --replace rotates a credential. It never authorizes rebinding.
    try { await logins.bind(cwd,selected.projectId,id); }
    catch (err) { throw Error(t('已保存登录，未更改目录绑定。','Login saved. Directory binding unchanged. ')+errorText(err)); }
    console.log(t('已绑定，请重新连接 MCP。','Bound. Reconnect MCP.'));
}

function skill(root,action) {
    const packed=path.join(__dirname,'skill');
    const source=fs.existsSync(packed)?packed:path.join(__dirname,'../skills/nodicarta');
    return syncSkill({source,root,action});
}

function showBinding(binding) {
    if (!binding) return console.log(t('未更改目录绑定。','No binding changed.'));
    const g=logins.pinned(state.load(),binding);
    console.log(t('已将 '+display(binding.root)+' 绑定到 '+label(g)+'。请重新连接 MCP。',
        'Bound '+display(binding.root)+' to '+label(g)+'. Reconnect MCP.'));
}

function showMenu(data,exact,active) {
    const root=exact||active;
    console.log('\nNodicarta '+version+' · '+t('操作向导','Workspace menu'));
    console.log(t('当前目录：','Folder: ')+display(process.cwd()));
    if (root) {
        const g=logins.pinned(data,root);
        console.log((active?t('本机绑定：','Local binding: '):t('原目录已变更，绑定未生效：','Folder changed, inactive binding: '))+
            display(g.name)+' ('+accessName(g.accessMode)+') · '+g.url);
        if (!exact) console.log(t('绑定根目录：','Bound root: ')+display(root.root));
    } else {
        console.log(t('当前目录未绑定项目。','Unbound workspace.'));
    }
    if (!data.grants.length)
        console.log(t('本机尚未登录。选择 1，输入 Core 地址和 API 密钥。','No local logins. Choose 1 to enter your Core URL and API key.'));
    else if (!root)
        console.log(t('已有登录，选择 2 可直接绑定项目。','Already signed in. Choose 2 to bind a project.'));
    const actions=[
        ['login',data.grants.length?t('添加登录','Add a login'):t('登录 Core','Sign in to Core')],
        ['bind',exact?t('切换或重新绑定项目','Switch or rebind project'):t('绑定当前目录','Bind this folder')],
        ['status',t('核对当前权限','Verify access')],
        ['projects',t('查看项目和目录','List projects and folders')],
        ['unbind',t('解绑当前目录','Unbind this folder')],
        ['logout',t('退出一份登录','Remove a login')],
        ['skill',t('检查或更新 Skill','Check or update Skill')],
        ['help',t('查看全部命令','Show all commands')],
        ['setup',t('查看 MCP 配置','Show MCP configuration')]
    ];
    console.log('');
    const choices=new Map();
    for (const [i,[command,title]] of actions.entries()) {
        let hint='';
        if (active && !exact && (command==='bind'||command==='unbind'))
            hint=t('仅限绑定根目录','bound root only');
        else if (command==='unbind' && !exact)
            hint=t('未绑定','not bound');
        else if ((command==='logout'||command==='bind') && !data.grants.length)
            hint=t('请先登录','sign in first');
        const key=shortcuts.get(command);
        choices.set(String(i+1),command);
        choices.set(key,command);
        console.log('  '+(i+1)+'  '+title+'  ('+key+')'+(hint?' · '+hint:''));
    }
    console.log('  0  '+t('退出向导','Exit')+'  (q)');
    return choices;
}

async function guidedAction(action,data,exact,active) {
    if (active && !exact && (action==='bind'||action==='unbind'))
        return console.log(t('请在绑定根目录操作：','Run this from the bound root: ')+display(active.root));
    if (action==='unbind' && !exact) return console.log(t('当前目录没有独立绑定。','No binding at this exact root.'));
    if ((action==='bind'||action==='logout') && !data.grants.length)
        return console.log(t('本机尚未登录，请先选择 1。','No local logins. Choose 1 to sign in first.'));
    if (action==='login') return login(undefined,false,false,undefined,true);
    if (action==='bind') {
        const choose=async choices=>{
            const index=await chooseBinding(choices,true);
            if (index===undefined || !exact) return index;
            const before=logins.pinned(data,exact);
            const {item,account}=choices[index];
            console.log(t('原绑定：','Previous: ')+label(before));
            console.log(t('新绑定：','New: ')+label({...item,url:account.url}));
            if (await confirm(t('确认替换当前目录的绑定？','Replace this folder binding?'),false)) return index;
        };
        return showBinding(await logins.bind(process.cwd(),undefined,undefined,!!exact,choose,{guided:true,snapshot:data}));
    }
    if (action==='unbind') {
        const g=logins.pinned(data,exact);
        console.log(display(exact.root)+' → '+label(g));
        if (!await confirm(t('只解绑这个目录并保留项目文件？','Unbind this folder and keep its files?'),false)) return;
        await logins.unbind(exact.root,data);
        return console.log(t('目录已解绑，请重新连接 MCP。','Directory unbound. Reconnect MCP.'));
    }
    if (action==='logout') {
        for (const [i,g] of data.grants.entries()) {
            console.log((i+1)+'. '+g.url+' · '+g.id);
            console.log('   '+logins.projects(g).map(p=>display(p.name)).join(', '));
        }
        const index=await chooseNumber(data.grants.length,t('输入登录序号，回车取消：','Login number (Enter to cancel): '));
        if (index===undefined) return;
        const g=data.grants[index];
        const affected=data.bindings.filter(b=>b.grant===g.id);
        for (const b of affected) console.log('  '+display(b.root));
        if (!await confirm(t('确认退出该登录并解除其全部 '+affected.length+' 个目录绑定？',
                'Remove this login and all '+affected.length+' folder bindings?'),false)) return;
        await logins.logout(g.id,data);
        return console.log(t('已退出本机登录，请重新连接 MCP。','Local login removed. Reconnect MCP.'));
    }
    if (action==='skill') {
        const root=path.join(os.homedir(),'.agents','skills');
        const current=skill(root,'status');
        console.log(current.message);
        if (['missing','outdated'].includes(current.status) &&
            await confirm(t('安装随包的 Nodicarta Skill？','Install the bundled Nodicarta Skill?'),false))
            console.log(skill(root,'update').message);
        return;
    }
    if (action==='setup') return main(['setup','--no-skill']);
    return main([action]);
}

async function guide() {
    for (;;) {
        const data=state.load();
        const exact=data.bindings.find(b=>!path.relative(b.root,process.cwd()));
        const active=state.findBinding(data,process.cwd());
        const choices=showMenu(data,exact,active);
        try {
            const answer=(await prompt(t('请选择操作，回车退出：','Choose an action (Enter to exit): '))).toLowerCase();
            if (['','q','0'].includes(answer)) return;
            if (!choices.has(answer)) {
                console.error(t('请输入菜单中的数字或字母。','Choose a listed number or letter.'));
                continue;
            }
            await guidedAction(choices.get(answer),data,exact,active);
        } catch (err) {
            if (err.interrupted) return;
            console.error(t('脉络：','Nodicarta: ')+errorText(err));
        } finally {
            // A completed menu interaction has its own outcome, independent of
            // the last status/projects query. Direct command exit codes are unchanged.
            process.exitCode=0;
        }
    }
}

async function main([cmd,...args]) {
    cmd=expand(cmd);
    if (cmd===undefined && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY) {
        state=require('./state.cjs');
        logins=require('./logins.cjs');
        return guide();
    }
    if (!cmd || ['-h','--help','help'].includes(cmd)) return help(expand(args[0]));
    if (args.includes('--help')||args.includes('-h')) return help(cmd);
    if(['--version','-v','version'].includes(cmd)) return console.log(version);
    const flag=name=>{
        const i=args.indexOf(name);
        if(i===-1)return false;
        args.splice(i,1);
        return true;
    };
    const params=(min=0,max=min)=>{
        if(args.length<min || args.length>max || args.some(x=>x.startsWith('-'))) throw Error(t('参数有误。运行 ndct 查看命令用法。','Check nodicarta --help.'));
    };
    const loginOption=()=>{
        const i=args.indexOf('--login');
        if (i<0) return;
        if (!args[i+1]||args[i+1].startsWith('-')) throw Error(t('请在 --login 后填写登录 ID。','Missing login ID.'));
        return args.splice(i,2)[1];
    };
    if(cmd==='setup'||cmd==='skill') {
        let root=path.join(os.homedir(),'.agents','skills');
        const i=args.indexOf('--skills-dir');
        if(i!==-1) {
            if(!args[i+1]||args[i+1].startsWith('-')) throw Error(t('请在 --skills-dir 后填写技能目录。','Missing skills directory.'));
            root=path.resolve(args[i+1]);
            args.splice(i,2);
        }
        if(cmd==='skill') {
            params(0,1);
            const action=args[0]==='u'?'update':args[0]==='s'?'status':args[0]??'status';
            if(!['install','status','update','remove'].includes(action)) throw Error(t('技能操作有误。运行 ndct h k 查看用法。','Check nodicarta skill usage.'));
            return console.log(skill(root,action).message);
        }
        const skip=flag('--no-skill');
        params();
        if(!skip) console.error(skill(root,'install').message);
        const file=fs.realpathSync.native(__filename);
        return console.log(JSON.stringify({mcpServers:{nodicarta:{command:process.execPath,args:[file,'mcp']}}},null,2));
    }
    // Load local state only for commands that use it, inside the CLI error boundary.
    state=require('./state.cjs');
    logins=require('./logins.cjs');
    if(cmd==='mcp') {
        params();
        return serve({resolve:state.resolve,version});
    }
    if(cmd==='login') {
        const replace=flag('--replace'),pipe=flag('--token-stdin'),loginId=loginOption();
        if (loginId&&!replace) throw Error(t('登录时只有与 --replace 一起使用才能指定 --login。','Choose an existing login only with login --replace.'));
        params(pipe ? 1 : 0,1);
        return login(args[0],pipe,replace,loginId);
    }
    if(cmd==='migrate') {
        params(0,1);
        const account=await logins.migrate(args[0]);
        return console.log(t('迁移完成，请重新连接 MCP。登录 ID：','Migrated. Reconnect MCP. Login ID: ')+account.id);
    }
    if(cmd==='projects') {
        params();
        const data=state.load();
        if(!data.grants.length) console.log(t('本机尚未登录。运行 ndct l 登录。','No local logins.'));
        for(const g of data.grants){
            console.log(t('登录 ID：','Login ID: ')+g.id+' · '+g.url);
            let items=[];
            try {items=await logins.refresh(g);}
            catch(error) {console.error(errorText(error));process.exitCode=1;}
            for(const item of items) console.log('  '+label({...item,url:g.url}));
            for(const b of data.bindings.filter(b=>b.grant===g.id)) {
                const pid=logins.projectOf(g,b);
                const current=items.some(p=>p.projectId===pid&&p.accessMode===(b.accessMode??g.accessMode));
                console.log('  '+display(b.root)+' -> '+pid+(current?'':t('（请核对授权）',' (check authorization)')));
            }
        }
        return;
    }
    if(cmd==='bind') {
        const replace=flag('--replace'),loginId=loginOption();
        params(0,1);
        const interactive=!args.length && process.stdin.isTTY && process.stderr.isTTY;
        const b=await logins.bind(process.cwd(),args[0],loginId,replace,interactive?chooseBinding:undefined);
        return showBinding(b);
    }
    if(cmd==='status') {
        params();
        const data=state.load(), b=state.findBinding(data,process.cwd());
        if(!b) {console.log(t('当前目录未绑定项目。','Unbound workspace.'));process.exitCode=2;return;}
        const g=logins.pinned(data,b);
        console.log(t('本机绑定：','Local binding: ')+display(b.root)+' -> '+label(g));
        await logins.verify(g);
        return console.log(t('Core 已确认项目权限。','Verified by Core.'));
    }
    if(cmd==='unbind'){
        params(0,1);
        await logins.unbind(args[0] || process.cwd());
        return console.log(t('目录已解绑，请重新连接 MCP。','Directory unbound. Reconnect MCP.'));
    }
    if(cmd==='logout'){
        params(0,1);
        await logins.logout(args[0]);
        return console.log(t('已退出本机登录并解除其全部绑定。如需让所有副本失效，请在 Core 撤销该密钥。','Local login and its bindings removed. Revoke the connector in Core to invalidate all copies.'));
    }
    throw Error(t('未知命令。输入 ndct 查看常用命令。','Unknown command. See nodicarta --help.'));
}

function errorText(err) {
    const reason={
        ENOENT:t('找不到指定的文件或目录。','File or directory not found.'),
        EACCES:t('没有访问权限。','Permission denied.'),
        EPERM:t('没有权限执行此操作。','Operation not permitted.'),
        EBUSY:t('文件或目录正被占用。','File or directory in use.'),
        EEXIST:t('文件或目录已存在。','File or directory already exists.'),
        ENOTDIR:t('指定路径不是目录。','The path is not a directory.'),
        ENOSPC:t('存储空间不足。','Not enough disk space.'),
        EROFS:t('文件系统为只读。','The file system is read-only.')
    }[err.code];
    const message=reason ? reason+(err.path?' '+display(err.path):'') :
        err.message||t('无法完成操作。','Unable to complete command.');
    return message.replace(/nc[ml]_[\da-f]+/gi,t('[已隐藏]','[redacted]'));
}
main(process.argv.slice(2)).catch(err=>{
    console.error(t('脉络：','Nodicarta: ')+errorText(err));
    process.exitCode=1;
});
