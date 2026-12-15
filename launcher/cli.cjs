#!/usr/bin/env node
'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {t,accessLabel}=require('./locale.cjs');
const {version}=require('./package.json');
const {serve}=require('./mcp.cjs');
let state,logins,screen;
// The menu can check a second Core after replacing the package on disk.
let installedVersion=version;
const print=message=>screen?screen.print(message):console.log(message);
const warning=message=>screen?screen.print(message):console.error(message);
const {coreAddress,checkConnection,keyPattern}=require('./connection.cjs');
const {syncSkill}=require('./skills.cjs');

const label=g=>display(g.name)+' '+g.projectId+' ('+accessLabel(g,true)+') '+g.url;
// Only expand exact command names. Never abbreviate options, paths or IDs.
const shortcuts=new Map([
    ['login','l'], ['projects','p'], ['status','s'], ['bind','b'], ['unbind','u'],
    ['logout','o'], ['rotate','r'], ['migrate','mg'], ['setup','i'], ['skill','k'], ['mcp','m'],
    ['update','up'], ['help','h'], ['version','v']
]);
const commands=new Map(Array.from(shortcuts,([name,abbr])=>[abbr,name]));
const expand=word=>commands.get(word)??word;
function help(topic) {
    const lines=[
        ['login','[URL]',t('添加 API 密钥，按提示选择项目','Add an API key and select a project')],
        ['projects','[--json]',t('查看本机密钥、授权项目和目录','List local keys, projects, access and folders')],
        ['status','[--json]',t('核对当前目录和项目权限','Verify this folder and its access')],
        ['bind','[PROJECT_ID]',t('将当前目录绑定到指定项目','Bind the current directory to one project')],
        ['unbind','[PATH]',t('只解绑指定根目录，默认当前目录','Unbind one root only (default: current folder)')],
        ['logout','[KEY_ID]',t('移除本机密钥并解除其全部绑定','Remove a local key and all its bindings')],
        ['rotate','LOCAL_KEY_ID',t('用 Core 轮转后的新密钥更新本机绑定','Apply a rotated Core key to local bindings')],
        ['migrate','[KEY_ID]',t('升级旧版单项目授权，保留原有绑定','Upgrade a legacy key, keeping bindings')],
        ['setup','[--client ID|list]',t('同步 Skill，打印或写入 MCP 配置','Sync the Skill and print or install MCP settings')],
        ['skill','status [--json]',t('检查 Skill，可用 update 同步随包版本','Check the Skill. Use update to sync it')],
        ['update','[URL]',t('检查或更新启动器，脚本用 --check --json','Check or update launcher. Use --check --json for scripts')],
        ['mcp','',t('由智能体通过标准输入输出启动','Start the stdio service for an MCP host')],
        ['help','[COMMAND]',t('查看命令用法和示例','Show command help and examples')],
        ['version','',t('查看启动器版本','Show launcher version')]
    ];
    const more={
        login:['nodicarta login https://core.example.org',
            'nodicarta login URL --token-stdin',
            'nodicarta login [URL] --replace [--key-id KEY_ID]',
            t('在终端提示时输入 API 密钥。管道模式不绑定目录。','Enter the API key at the hidden prompt. Pipe mode never binds a folder.')],
        bind:['nodicarta bind PROJECT_ID --path PATH','nodicarta bind PROJECT_ID --key-id KEY_ID','nodicarta bind PROJECT_ID --replace',
            t('先运行 nodicarta projects 复制 ID。仅在确认改绑时使用 --replace。','Copy IDs from nodicarta projects. Use --replace only to rebind intentionally.')],
        unbind:[process.platform==='win32'?'nodicarta unbind "D:\\Work\\Project A"':'nodicarta unbind "/work/Project A"',
            t('即使目录已删除，也可指定原路径。不会删除项目文件或其他绑定。','The old path works after deletion. Project files and other bindings are preserved.')],
        logout:[t('仅从本机移除密钥。要撤销整把 API 密钥，请到 Core 的连接器页面操作。','To revoke the API key itself, open Connectors in Core.')],
        rotate:['ndct r LOCAL_KEY_ID','nodicarta rotate LOCAL_KEY_ID --token-stdin',
            t('先在 Core 轮转，再用 ndct p 中的完整本机密钥 ID 选择要更新的记录。密钥只在隐藏提示或私有管道内输入。',
                'Rotate in Core first. Select the full local key ID shown by ndct p. Enter the new key at the hidden prompt or via a private pipe.')],
        migrate:[t('多把旧密钥可用 ndct p 查看本机密钥 ID。','Use ndct p to find the local ID for each legacy key.')],
        skill:['ndct k s   nodicarta skill status','ndct k u   nodicarta skill update',
            'nodicarta skill install|status|update|remove [--skills-dir PATH] [--json]'],
        update:['ndct up','ndct up --check','ndct up https://core.example.org',
            'nodicarta update [URL] [--check] [--yes] [--no-skill] [--allow-downgrade]',
            'ndct update [URL] --check --json',
            t('默认使用 NODICARTA_UPDATE_URL 或本机已保存的 Core 地址。只从可信来源安装。',
                'Defaults to NODICARTA_UPDATE_URL or a saved Core URL. Install only from a trusted source.'),
            t('--check 仅检查，--yes 或 -y 跳过安装确认，--no-skill 保留现有 Skill，--allow-downgrade 允许降级。',
                '--check only checks. --yes or -y skips install confirmation. --no-skill keeps the existing Skill. --allow-downgrade permits an older version.')],
        setup:['nodicarta setup [--no-skill] [--skills-dir PATH]',
            'ndct setup --client list [--json]',
            'ndct setup --client ID [--dry-run] [--config-path FILE] [--no-skill] [--skills-dir PATH] [--json]',
            'ndct setup --client cursor --dry-run']
    };
    const selected=topic ? lines.filter(row=>row[0]===topic) : lines;
    if (!selected.length) throw Error(t('未知命令。输入 nodicarta 查看常用命令。','Unknown command. Run nodicarta for help.'));
    const output=['Nodicarta '+version+' · '+(topic||t('常用命令','Quick reference')),'',
        t('  简写     完整命令','  Short    Full command')];
    for(const [name,args,meaning] of selected)
        output.push(('  ndct '+shortcuts.get(name)).padEnd(11)+('nodicarta '+name+(args?' '+args:'')).padEnd(36)+meaning);
    const examples=topic ? more[topic] : [
        t('切换当前目录的项目','Switch this folder to another project'),
        '  ndct p','  ndct b PROJECT_ID --replace',
        t('把 PROJECT_ID 换成项目 ID。绑定变更后请重新连接 MCP。','Replace PROJECT_ID with the project ID. Reconnect MCP after binding changes.'),
        t('输入 ndct h u 查看解绑示例。简写和完整命令可混用。','Try ndct h u for unbinding examples. Short and full names can be mixed.')
    ];
    if(examples) output.push('',...examples);
    print(output.join('\n'));
}

const cancelled=()=>Error(t('已取消操作。','Cancelled.'));
const display=value=>JSON.stringify(value).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'');

async function chooseNumber(count,message=t('输入要绑定的项目序号，回车跳过：','Project number to bind (Enter to skip): '),zeroCancels=false) {
    for (;;) {
        const entry=await prompt(message);
        if (!entry || (zeroCancels && entry==='0')) return;
        if (/^[1-9][0-9]*$/.test(entry) && Number(entry)<=count) return Number(entry)-1;
        console.error(t('请输入列表中的序号。','Choose a number from the list.'));
    }
}
async function chooseBinding(choices,root) {
    console.log(t('目标目录：','Target folder: ')+display(root));
    for(const [index,{account,item}] of choices.entries()) {
        console.log((index+1)+'. '+label({...item,url:account.url}));
        console.log('   '+state.displayKey(account)+'  '+t('本机密钥 ID：','Local key ID: ')+account.id);
    }
    return chooseNumber(choices.length);
}

// Avoid terminal echo before the prompt is visible. Never use a piped line
// as a human confirmation and never forward pasted lines to the next prompt.
async function prompt(message,hidden=false) {
    if (screen) return screen.prompt(message,hidden);
    const input=process.stdin;
    if (!input.isTTY || !input.setRawMode || !process.stderr.isTTY)
        throw Error(t('请在终端添加密钥。自动化请指定地址并使用 --token-stdin。','Use an interactive terminal, or supply a URL and --token-stdin.'));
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
        warning(t('请输入 y 或 n。\n','Enter y or n.\n'));
    }
}

async function readToken(fromPipe,message) {
    if (!fromPipe) return prompt(message??t('请粘贴 Core API 密钥（输入隐藏），按回车继续：','Paste the Core API key (hidden), then press Enter: '),true);
    if(process.stdin.isTTY) throw Error(t('请仅通过私有管道使用 --token-stdin。','Use --token-stdin only with a private pipe.'));
    let value='';
    for await (const chunk of process.stdin) {
        value+=chunk;
        if(value.length>256) throw Error(t('请只输入一把 API 密钥。','Expected a single connector token.'));
    }
    return value.trim();
}

async function approveAddress(target,pipe,updating=false) {
    checkConnection(target);
    if (!target.lanApproval) return;
    if (updating) {
        if (pipe) throw Error(t('局域网 HTTP 更新需要在终端手动确认，请改用 HTTPS。','LAN HTTP updates require interactive confirmation. Use HTTPS instead.'));
        warning(t('警告：HTTP 更新包和校验值可能被篡改。请仅在可信局域网使用，建议改用 HTTPS。',
            'Warning: HTTP allows tampering with both the package and its checksum. Only proceed on a trusted LAN. Prefer HTTPS.')+'\n'+new URL(target.url).origin);
    } else {
        if (pipe) throw Error(t('通过局域网 HTTP 添加密钥需要手动确认。使用 --token-stdin 时请改用 HTTPS。','LAN HTTP requires interactive confirmation. Use HTTPS for --token-stdin.'));
        warning(t('警告：HTTP 会明文传输连接器令牌和项目资料。请仅在可信局域网使用，建议改用 HTTPS。','Warning: HTTP exposes the connector token and project data in plaintext. Only proceed on a trusted LAN. Prefer HTTPS.')+'\n'+target.url+'\n');
    }
    if (!await confirm(t('信任此地址并继续使用 HTTP？','Trust this address and continue over HTTP?'),false)) throw cancelled();
}

async function update(address,{check,yes,skipSkill,allowDowngrade,json}) {
    const {collectSources,checkRelease,installRelease}=require('./update.cjs');
    if (json&&!check) throw Error(t('请先用 ndct update --check --json 查看版本。','Use ndct update --check --json to check the version first.'));
    const interactive=!json&&process.stdin.isTTY&&process.stdout.isTTY&&process.stderr.isTTY;
    let target;
    if (address!==undefined||process.env.NODICARTA_UPDATE_URL)
        target=coreAddress(address??process.env.NODICARTA_UPDATE_URL);
    else {
        const sources=collectSources(require('./state.cjs').load());
        if (sources.length===1) target=sources[0];
        else if (!interactive) throw Error(t('请指定 Core 地址（ndct up URL）或设置 NODICARTA_UPDATE_URL。',
            'Supply a Core URL (ndct up URL) or set NODICARTA_UPDATE_URL.'));
        else target=await require('./guide.cjs').chooseUpdateSource(sources,{chooseNumber,prompt});
    }
    if (!target) return;
    await approveAddress(target,!interactive,true);
    const meta=await checkRelease(target,{currentVersion:installedVersion});
    const {status,sourceUrl,currentVersion,remoteVersion,sha256=null,size=null}=meta;
    const message={
        unavailable:t('此 Core 尚未提供启动器安装包。','Launcher package unavailable on this Core.'),
        'up-to-date':t('启动器已是最新版本。','The launcher is up to date.'),
        'update-available':t('有新版本可用。','Update available.'),
        downgrade:allowDowngrade?t('可降级到此版本。','Downgrade available.'):
            t('来源版本低于当前版本，已拒绝降级。如需降级请指定 --allow-downgrade。',
                'The source version is older. Downgrade refused. Use --allow-downgrade to proceed.')
    }[status];
    if (json) return printJson({status,sourceUrl,currentVersion,remoteVersion,sha256,size,message});
    print(sourceUrl+'  ·  v'+currentVersion+' → v'+remoteVersion);
    if (status!=='unavailable') print(size+' B  ·  SHA-256 '+sha256);
    if (!check&&status==='downgrade'&&!allowDowngrade) throw Error(message);
    print(message);
    if (check||status==='up-to-date'||status==='unavailable') return;
    if (!yes) {
        if (!interactive) throw Error(t('请在终端确认安装，或使用 --yes。','Confirm installation in a terminal or use --yes.'));
        if (!await confirm(t('信任此来源并安装启动器？','Trust this source and install the launcher?'),false)) return;
    }
    const result=await installRelease(target,meta,{skipSkill});
    installedVersion=meta.remoteVersion;
    print(t('已安装启动器 ','Launcher installed: ')+'v'+installedVersion);
    print(result.message);
    print(t('请按需重新连接 MCP。','Reconnect MCP if needed.'));
}

async function login(address,pipe,replace,loginId,guided=false) {
    if (!address) address=await prompt(t('请输入 Core 地址（含 http:// 或 https://）：','Core URL (include http:// or https://): '));
    if (guided && !address) return;
    let target;
    try { target=coreAddress(address); }
    catch { throw Error(t('请输入 HTTPS 根地址或 /mcp 地址。HTTP 仅限本机回环或局域网私有 IPv4 地址。','Enter an HTTPS Core URL or /mcp endpoint. HTTP requires loopback or a private LAN IPv4 address.')); }
    const {url}=target;
    await approveAddress(target,pipe);
    if (screen) screen.print('Core   '+url);
    const token=await readToken(pipe);
    if(!keyPattern.test(token)) throw Error(t('请使用有效的 Core API 密钥。','Expected a Nodicarta API key.'));
    const account=await logins.exchange(state.load(),target,token,{replace,loginId});
    const {id}=account;
    const items=logins.projects(account);
    if (!account.kind) warning(t('旧版 Core 仅支持单项目令牌。升级 Core 后请执行 nodicarta migrate。','Legacy Core uses a single project token. Run nodicarta migrate after upgrading Core.'));
    if (pipe) {
        for (const item of items) console.log(t('已添加密钥：','API key added: ')+state.displayKey(account)+' · '+label({...item,url}));
        return console.log(t('本机密钥 ID：','Local key ID: ')+id);
    }
    if (guided) return account;
    console.log(t('已添加密钥','API key added')+'  '+state.displayKey(account)+' · '+url+'\n'+t('本机密钥 ID：','Local key ID: ')+id);
    for (const [index,item] of items.entries()) {
        const access=accessLabel(item,true);
        console.log((items.length>1?(index+1)+'. ':'')+display(item.name)+' ('+access+') · '+item.projectId);
    }
    const cwd=process.cwd();
    let selected;
    if (items.length>1) {
        console.log(t('当前目录：','Current directory: ')+display(cwd));
        selected=items[await chooseNumber(items.length)];
    } else if (items.length && await confirm(t('是否绑定当前工作目录 ','Bind the current directory ')+display(cwd)+'?',true))
        selected=items[0];
    if (!selected)
        return console.log(t('密钥已添加。要稍后绑定，请在项目目录运行 ','API key saved. To bind later, run this from your project: ')+
            'nodicarta bind '+(items.length===1?id:t('项目ID','PROJECT_ID')+' --key-id '+id));
    // Login --replace rotates a credential. It never authorizes rebinding.
    try { await logins.bind(cwd,selected.projectId,id); }
    catch (err) { throw Error(t('密钥已添加，未更改目录绑定。','API key saved. Directory binding unchanged. ')+errorText(err)); }
    console.log(t('已绑定，请重新连接 MCP。','Bound. Reconnect MCP.'));
}

async function applyRotation(data,account,pipe=false) {
    if (!account || !data.grants.includes(account))
        throw Error(t('请从 ndct p 复制完整的本机密钥 ID。','Copy the full local key ID from ndct p.'));
    if (pipe && !account.keyId)
        throw Error(t('旧记录缺少 Core 密钥 ID。请先运行 ndct p 刷新，或使用向导 10 手动核对。','No Core key ID on file. Run ndct p to refresh or use menu option 10 to review the key.'));
    await approveAddress(account,pipe);
    if (!pipe) {
        const affected=data.bindings.filter(b=>b.grant===account.id);
        print(state.displayKey(account)+'  '+account.url);
        for (const b of affected) {
            const g=logins.pinned(data,b);
            print('  '+display(b.root)+' → '+display(g.name)+' ('+accessLabel(g,true)+')');
        }
        if (!account.keyId)
            warning(t('旧记录没有 Core 密钥 ID，无法自动确认是否为同一把密钥。原授权仍有效时请先选 4 刷新。',
                'The original Core key ID is missing. If the old authorization still works, choose 4 to refresh it first.'));
        if (!await confirm(t('使用已在 Core 轮转的新密钥更新本机的 '+affected.length+' 个目录绑定？',
            'Apply the new key from Core to '+affected.length+' local folder bindings?'),false)) return;
    }
    const key=await readToken(pipe,t('请粘贴已轮转的新 API 密钥（输入隐藏）：','New API key (hidden): '));
    if (!pipe&&!key) return;
    if (!keyPattern.test(key)) throw Error(t('请使用有效的 Core API 密钥。','Expected a Nodicarta API key.'));
    const updated=await logins.rotate(data,account,key,pipe?undefined:async candidate=>{
        print(t('新密钥：','New key: ')+state.displayKey(candidate));
        for (const item of candidate.items) print('  '+label({...item,url:account.url}));
        return confirm(t('已与 Core 核对密钥名称、编号和全部授权，确认接替？',
            'Have you checked the name, ID and all grants against Core and confirmed the replacement?'),false);
    });
    if (!updated) return;
    print(t('已更换本机密钥。请重新连接 MCP。','Local key updated. Reconnect MCP.')+'  '+state.displayKey(updated));
    return updated;
}

function skill(root,action) {
    const packed=path.join(__dirname,'skill');
    const source=fs.existsSync(packed)?packed:path.join(__dirname,'../skills/nodicarta');
    return syncSkill({source,root,action});
}

// Only pass explicitly selected fields here. Paths and display names can
// themselves contain pasted credentials, even when no secret field is used.
function printJson(value) {
    print(JSON.stringify(value,(_key,item)=>typeof item==='string' ? redact(item) : item,2));
}

function setup({client,configPath,dryRun,skip,root,json}) {
    if ((!client||client==='list')&&(dryRun||configPath))
        throw Error(t('--dry-run 和 --config-path 需要用 --client 指定具体客户端。',
            '--dry-run and --config-path require a specific --client ID.'));
    const clients=require('./clients.cjs');
    if (client==='list') {
        const list=clients.listClients();
        if (json) return printJson(list);
        for (const {id,name,format,configPath,exists} of list)
            print(id+'  '+name+'  '+format.toUpperCase()+'  '+(exists?t('已存在','exists'):t('未创建','missing'))+'  '+display(configPath));
        return;
    }
    const cliRealPath=fs.realpathSync.native(__filename);
    if (!client) {
        if (!skip) {
            const result=skill(root,'install');
            if (!json) console.error(result.message);
        }
        const config={mcpServers:{nodicarta:{command:process.execPath,args:[cliRealPath,'mcp']}}};
        return json?printJson(config):print(JSON.stringify(config,null,2));
    }
    const options={configPath,cliRealPath,dryRun};
    let synced;
    if (!dryRun&&!skip) {
        // Reject an invalid destination before changing the managed Skill.
        clients.installClient(client,{...options,dryRun:true});
        synced=skill(root,'install');
    }
    const result=clients.installClient(client,options);
    const {name,action,backupPath,preview}=result;
    if (json) return printJson({client,configPath:result.configPath,action,dryRun,skill:synced,backupPath,preview});
    if (synced) print(synced.message);
    const outcome={
        created:dryRun?t('将新建','Would create'):t('已新建','Created'),
        updated:dryRun?t('将更新','Would update'):t('已更新','Updated'),
        unchanged:t('配置未变','Unchanged')
    }[action];
    print(name+' · '+outcome+'  '+display(result.configPath));
    if (backupPath) print(t('备份文件 ','Backup ')+display(backupPath));
    if (dryRun) print(typeof preview==='string'?preview:JSON.stringify(preview,null,2));
}

// The JSON label identifies the key without the human-readable token hint.
const keyLabel=({id,keyName,keyId})=>state.displayKey({id,keyName,keyId});

async function statusJson() {
    const result={bound:false,cwd:process.cwd(),verified:false};
    try {
        const data=state.load(), binding=state.findBinding(data,result.cwd);
        if (!binding) process.exitCode=2;
        else {
            result.bound=true;
            result.root=binding.root;
            const grant=logins.pinned(data,binding);
            Object.assign(result,{projectId:grant.projectId,projectName:grant.name,accessMode:grant.accessMode,
                audience:grant.audience,url:grant.url,keyLabel:keyLabel(state.choose(data,binding.grant))});
            await logins.verify(grant);
            result.verified=true;
        }
    } catch (err) {
        process.exitCode=1;
        result.error=errorText(err);
    }
    printJson(result);
}

async function projectsJson(data) {
    const keys=[], updates=new Map();
    for (const account of data.grants) {
        const {id,url,kind='legacy'}=account;
        const key={id,label:keyLabel(account),url,kind,verified:false,projects:[]};
        keys.push(key);
        try {
            // A legacy refresh returns the local record. Verify its single
            // grant with Core before reporting it as live.
            let items;
            if (kind==='launcher') {
                const catalog=await logins.refresh(account);
                items=catalog.items;
                if (catalog.keyId) {
                    key.label=keyLabel({id,...catalog});
                    if (catalog.keyId!==account.keyId || catalog.keyName!==account.keyName ||
                        JSON.stringify(items)!==JSON.stringify(account.items)) updates.set(id,catalog);
                }
            } else items=[await logins.verify(account)];
            key.projects=items.map(item=>{
                const folders=logins.projectFolders(data,account,item);
                const {projectId,name,accessMode,audience=null}=item;
                return {projectId,name,accessMode,audience,folders:folders.map(b=>b.root),
                    accessChanged:logins.accessChanged(account,item,folders)};
            });
            key.verified=true;
        } catch (err) {
            key.error=errorText(err);
            process.exitCode=1;
        }
    }
    logins.saveCatalogs(data,updates);
    printJson({cwd:process.cwd(),keys});
}

function showBinding(binding) {
    if (!binding) return console.log(t('未更改目录绑定。','No binding changed.'));
    const g=logins.pinned(state.load(),binding);
    console.log(t('已将 '+display(binding.root)+' 绑定到 '+label(g)+'。请重新连接 MCP。',
        'Bound '+display(binding.root)+' to '+label(g)+'. Reconnect MCP.'));
}

async function main([cmd,...args]) {
    cmd=expand(cmd);
    if (cmd===undefined && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY) {
        state=require('./state.cjs');
        logins=require('./logins.cjs');
        const guide=require('./guide.cjs');
        screen=require('./terminal.cjs').start();
        try {
            const pick=screen?.choose??((count,message)=>chooseNumber(count,message,true));
            return await guide.guide({prompt,chooseNumber:pick,confirm,skill,main,login,applyRotation,errorText,screen});
        } finally {
            screen?.close();
            screen=undefined;
        }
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
    const option=name=>{
        const i=args.findIndex(arg=>arg===name||arg.startsWith(name+'='));
        if (i<0) return;
        const value=args[i]===name?args.splice(i,2)[1]:args.splice(i,1)[0].slice(name.length+1);
        if (!value?.trim()||value.startsWith('-'))
            throw Error(t('请提供参数值 ','Missing value for ')+name);
        return value;
    };
    const params=(min=0,max=min)=>{
        if(args.length<min || args.length>max || args.some(x=>x.startsWith('-'))) throw Error(t('参数有误。运行 ndct 查看命令用法。','Check nodicarta --help.'));
    };
    const loginOption=()=>{
        const i=args.findIndex(arg=>arg==='--key-id'||arg==='--login');
        if (i<0) return;
        if (!args[i+1]||args[i+1].startsWith('-')) throw Error(t('请指定本机密钥 ID。','Missing local key ID.'));
        return args.splice(i,2)[1];
    };
    if(cmd==='update') {
        const json=flag('--json'),check=flag('--check'),yes=flag('--yes')||flag('-y');
        const skipSkill=flag('--no-skill'),allowDowngrade=flag('--allow-downgrade');
        params(0,1);
        return update(args[0],{check,yes,skipSkill,allowDowngrade,json});
    }
    if(cmd==='setup'||cmd==='skill') {
        const root=path.resolve(option('--skills-dir')??path.join(os.homedir(),'.agents','skills'));
        const json=flag('--json');
        if(cmd==='skill') {
            params(0,1);
            const action=args[0]==='u'?'update':args[0]==='s'?'status':args[0]??'status';
            if(!['install','status','update','remove'].includes(action)) throw Error(t('技能操作有误。运行 ndct h k 查看用法。','Check nodicarta skill usage.'));
            const {status,message}=skill(root,action);
            return json?printJson({action,status,root,message}):console.log(message);
        }
        const client=option('--client'),configPath=option('--config-path');
        const dryRun=flag('--dry-run'),skip=flag('--no-skill');
        params();
        return setup({client,configPath,dryRun,skip,root,json});
    }
    if (cmd==='mcp'&&process.stdin.isTTY&&process.stdout.isTTY) {
        return console.error(t('nodicarta mcp 由客户端通过 stdio 启动。请用 ndct setup --client cursor 配置客户端，或运行 ndct 打开向导。',
            'Your client starts nodicarta mcp over stdio. Run ndct setup --client cursor or open the guide with ndct.'));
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
        if (loginId&&!replace) throw Error(t('仅在使用 --replace 替换密钥时指定原密钥 ID。','Choose a local key ID only when replacing a key.'));
        params(pipe ? 1 : 0,1);
        return login(args[0],pipe,replace,loginId);
    }
    if(cmd==='rotate') {
        const pipe=flag('--token-stdin'),id=loginOption();
        params(id?0:1);
        const data=state.load();
        return applyRotation(data,data.grants.find(g=>g.id===(id??args[0])),pipe);
    }
    if(cmd==='migrate') {
        params(0,1);
        const account=await logins.migrate(args[0]);
        return console.log(t('迁移完成，请重新连接 MCP。本机密钥 ID：','Migrated. Reconnect MCP. Local key ID: ')+account.id);
    }
    if(cmd==='projects') {
        const json=flag('--json');
        params();
        if (json) return projectsJson(state.load());
        if (await require('./guide.cjs').listFolders(state.load(),undefined,false,true)) process.exitCode=1;
        return;
    }
    if(cmd==='bind') {
        const replace=flag('--replace'),loginId=loginOption();
        let root=process.cwd();
        const i=args.indexOf('--path');
        if (i!==-1) {
            if (!args[i+1]?.trim() || args[i+1].startsWith('-')) throw Error(t('请在 --path 后填写目录路径。','Supply a folder after --path.'));
            root=path.resolve(args[i+1]);
            args.splice(i,2);
        }
        params(0,1);
        const interactive=!args.length && process.stdin.isTTY && process.stderr.isTTY;
        const b=await logins.bind(root,args[0],loginId,replace,interactive?choices=>chooseBinding(choices,root):undefined);
        return showBinding(b);
    }
    if(cmd==='status') {
        const json=flag('--json');
        params();
        if (json) return statusJson();
        const data=state.load(), b=state.findBinding(data,process.cwd());
        if(!b) {console.log(t('当前目录未绑定项目。','Unbound workspace.'));process.exitCode=2;return;}
        const g=logins.pinned(data,b);
        console.log(t('本机绑定：','Local binding: ')+display(b.root)+' -> '+label(g));
        console.log(t('当前密钥：','Current key: ')+state.displayKey(state.choose(data,b.grant)));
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
        return console.log(t('已移除本机密钥并解除其全部绑定。如需让所有副本失效，请在 Core 撤销该密钥。','Local key and its bindings removed. Revoke the connector in Core to invalidate all copies.'));
    }
    throw Error(t('未知命令。输入 ndct 查看常用命令。','Unknown command. See nodicarta --help.'));
}

function redact(value) {
    return value.replace(/nc[mlfiu]_[\w-]*(?:••••[\da-f]+)?/gi,t('[已隐藏]','[redacted]'));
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
    return redact(message);
}
main(process.argv.slice(2)).catch(err=>{
    console.error(t('脉络：','Nodicarta: ')+errorText(err));
    process.exitCode=1;
});
