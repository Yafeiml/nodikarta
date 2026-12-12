#!/usr/bin/env node
'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {version}=require('./package.json');
const {serve,identify}=require('./mcp.cjs');
const state=require('./state.cjs');
const {coreAddress}=require('./connection.cjs');
const {syncSkill}=require('./skills.cjs');

const usage='Nodicarta '+version+'\n'+[
    'setup [--no-skill]                     print the one-time stdio MCP configuration',
    'login [URL] [--replace]                sign in and optionally bind this directory',
    'login URL --token-stdin [--replace]    private pipe, no prompts or binding',
    'projects                               list local logins and binding roots',
    'bind [project-id|login-id] [--replace] bind the current directory',
    'status                                 verify the current directory and access',
    'unbind [path]                          remove a local root, even after deletion',
    'logout [project-id|login-id]           remove the local login and its bindings',
    'skill install|update|status|remove     manage the bundled Skill',
    'mcp                                    serve on stdin and stdout',
    'Use --skills-dir PATH with setup or skill to select your client’s skills directory.'
].join('\n');
const keyPattern=/^ncm_[A-F0-9]{64}$/i;
const label=g=>JSON.stringify(g.name).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'')+
    ' '+g.projectId+' ('+g.accessMode+') '+g.url;
const language=process.env.LC_ALL||process.env.LC_MESSAGES||
    (process.platform!=='win32' && process.env.LANG)||Intl.DateTimeFormat().resolvedOptions().locale;
const t=(zh,en)=>/^zh(?:[-_.]|$)/i.test(language) ? zh : en;
const cancelled=()=>Error(t('已取消操作。','Cancelled.'));
const display=value=>JSON.stringify(value).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'');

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
            const cancel=()=>finish(cancelled());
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
    if (!fromPipe) return prompt(t('请粘贴项目连接器令牌（输入隐藏），按回车继续：','Paste the project connector token (hidden), then press Enter: '),true);
    if(process.stdin.isTTY) throw Error('Use --token-stdin only with a private pipe.');
    let value='';
    for await (const chunk of process.stdin) {
        value+=chunk;
        if(value.length>256) throw Error('Expected a single connector token.');
    }
    return value.trim();
}

async function login(address,pipe,replace) {
    if (!address) address=await prompt(t('请输入 Core 地址（含 http:// 或 https://）：','Core URL (include http:// or https://): '));
    let target;
    try { target=coreAddress(address); }
    catch { throw Error(t('请输入 HTTPS 根地址或 /mcp 地址。HTTP 仅限本机回环或局域网私有 IPv4 地址。','Enter an HTTPS Core URL or /mcp endpoint. HTTP requires loopback or a private LAN IPv4 address.')); }
    const {url,lanApproval}=target;
    if (lanApproval) {
        if (pipe) throw Error('LAN HTTP requires interactive confirmation. Use HTTPS for --token-stdin.');
        process.stderr.write(t('警告：HTTP 会明文传输连接器令牌和项目资料。请仅在可信局域网使用，建议改用 HTTPS。','Warning: HTTP exposes the connector token and project data in plaintext. Only proceed on a trusted LAN. Prefer HTTPS.')+'\n'+url+'\n');
        if (!await confirm(t('信任此地址并继续使用 HTTP？','Trust this address and continue over HTTP?'),false)) throw cancelled();
    }
    const token=await readToken(pipe);
    if(!keyPattern.test(token)) throw Error(t('令牌格式不正确，请使用项目连接器令牌。','Expected a Nodicarta project connector token.'));
    const identity=await identify({...target,token});
    const id=state.saveLogin(url,token,identity,replace,lanApproval);
    if (pipe) return console.log('Signed in: '+label({...identity,url})+'\nLogin ID: '+id);
    const access=identity.accessMode==='readWrite'?t('读写','readWrite'):t('只读','readOnly');
    console.log(t('登录成功','Signed in')+' · '+display(identity.name)+' ('+access+')\n'+url+'\n'+
        t('项目 ID：','Project ID: ')+identity.projectId+'\n'+t('登录 ID：','Login ID: ')+id);
    const cwd=process.cwd();
    if (!await confirm(t('是否绑定当前工作目录 ','Bind the current directory ')+display(cwd)+'?',true))
        return console.log(t('登录已保存。要稍后绑定，请在项目目录运行 ','Login saved. To bind later, run this from your project: ')+'nodicarta bind '+id);
    // Login --replace rotates a credential. It never authorizes rebinding.
    try { state.bind(cwd,id); }
    catch (err) { throw Error(t('已保存登录，未更改目录绑定。','Login saved. Directory binding unchanged. ')+err.message); }
    console.log(t('已绑定，请重新连接 MCP。','Bound. Reconnect MCP.'));
}

function skill(root,action) {
    const packed=path.join(__dirname,'skill');
    const source=fs.existsSync(packed)?packed:path.join(__dirname,'../skills/nodicarta');
    return syncSkill({source,root,action});
}
async function verify(g) {
    const identity=await identify(state.credentials(g));
    if (identity.projectId!==g.projectId || identity.accessMode!==g.accessMode)
        throw Error('The project or access changed. Check Core and sign in again.');
    return identity;
}

async function main([cmd,...args]) {
    if (!cmd || cmd==='--help'||cmd==='help') return console.log(usage);
    if(cmd==='--version') return console.log(version);
    const flag=name=>{
        const i=args.indexOf(name);
        if(i===-1)return false;
        args.splice(i,1);
        return true;
    };
    const params=(min=0,max=min)=>{
        if(args.length<min || args.length>max || args.some(x=>x.startsWith('-'))) throw Error('Check nodicarta --help.');
    };
    if(cmd==='mcp') {
        params();
        return serve({resolve:state.resolve,version});
    }
    if(cmd==='setup'||cmd==='skill') {
        let root=path.join(os.homedir(),'.agents','skills');
        const i=args.indexOf('--skills-dir');
        if(i!==-1) {
            if(!args[i+1]||args[i+1].startsWith('-')) throw Error('Missing skills directory.');
            root=path.resolve(args[i+1]);
            args.splice(i,2);
        }
        if(cmd==='skill') {
            params(1);
            if(!['install','status','update','remove'].includes(args[0])) throw Error('Check nodicarta skill usage.');
            return console.log(skill(root,args[0]).message);
        }
        const skip=flag('--no-skill');
        params();
        if(!skip) console.error(skill(root,'install').message);
        const file=fs.realpathSync.native(__filename);
        return console.log(JSON.stringify({mcpServers:{nodicarta:{command:process.execPath,args:[file,'mcp']}}},null,2));
    }
    if(cmd==='login') {
        const replace=flag('--replace'),pipe=flag('--token-stdin');
        params(pipe ? 1 : 0,1);
        return login(args[0],pipe,replace);
    }
    if(cmd==='projects') {
        params();
        const data=state.load();
        if(!data.grants.length) console.log('No local logins.');
        for(const g of data.grants){
            console.log(label(g)+'\n  Login ID: '+g.id);
            for(const b of data.bindings.filter(b=>b.grant===g.id)) console.log('  '+JSON.stringify(b.root));
        }
        return;
    }
    if(cmd==='bind') {
        const replace=flag('--replace');
        params(0,1);
        const g=state.choose(state.load(),args[0]);
        await verify(g);
        const b=state.bind(process.cwd(),g.id,replace);
        return console.log('Bound '+JSON.stringify(b.root)+' to '+label(g)+'. Reconnect MCP.');
    }
    if(cmd==='status') {
        params();
        const data=state.load(), b=state.findBinding(data,process.cwd());
        if(!b) {console.log('Unbound workspace.');process.exitCode=2;return;}
        const g=state.choose(data,b.grant);
        console.log('Local binding: '+JSON.stringify(b.root)+' -> '+label(g));
        await verify(g);
        return console.log('Verified by Core.');
    }
    if(cmd==='unbind'){
        params(0,1);
        state.unbind(args[0] || process.cwd());
        return console.log('Directory unbound. Reconnect MCP.');
    }
    if(cmd==='logout'){
        params(0,1);
        state.logout(args[0]);
        return console.log('Local login and its bindings removed. Revoke the connector in Core to invalidate all copies.');
    }
    throw Error('Unknown command. See nodicarta --help.');
}

main(process.argv.slice(2)).catch(err=>{
    const safe=String(err.message||'Unable to complete command').replace(/ncm_[\da-f]+/gi,'[redacted]');
    console.error('Nodicarta: '+safe);
    process.exitCode=1;
});
