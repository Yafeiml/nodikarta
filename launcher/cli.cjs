#!/usr/bin/env node
'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {version}=require('./package.json');
const {serve,identify}=require('./mcp.cjs');
const state=require('./state.cjs');
const {syncSkill}=require('./skills.cjs');

const usage='Nodicarta '+version+'\n'+[
    'setup [--no-skill]                     print the one-time stdio MCP configuration',
    'login URL [--token-stdin] [--replace]  sign in with a project connector',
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
function endpoint(address) {
    let url;
    try {url=new URL(address);} catch {}
    if (!url || url.username || url.password || url.search || url.hash || !['/','/mcp'].includes(url.pathname) ||
        !(url.protocol==='https:' || (url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))))
        throw Error('Enter your HTTPS Core URL. HTTP is allowed only for loopback tests.');
    return new URL('/mcp',url).href;
}

async function readToken(fromPipe) {
    const input=process.stdin;
    if (fromPipe) {
        if(input.isTTY) throw Error('Use --token-stdin only with a private pipe.');
        let value='';
        for await (const chunk of input) {
            value+=chunk;
            if(value.length>256) throw Error('Expected a single connector token.');
        }
        return value.trim();
    }
    if(!input.isTTY || !input.setRawMode) throw Error('Use an interactive terminal or --token-stdin.');
    process.stderr.write('Paste the project connector token (hidden), then press Enter: ');
    const raw=input.isRaw;
    input.setRawMode(true);
    try {
        return await new Promise((resolve,reject)=>{
            let value='';
            const finish=()=>{
                input.removeListener('end',cancel);
                input.removeListener('data',collect);
            };
            const cancel=()=>{finish();reject(Error('Login cancelled.'));};
            const collect=chunk=>{
                for(const ch of chunk.toString()) {
                    if(ch==='\x03'||ch==='\x04') return cancel();
                    if(ch==='\r'||ch==='\n') {finish();return resolve(value.trim());}
                    if(ch==='\b'||ch==='\x7f') value=value.slice(0,-1);
                    else value+=ch;
                    if(value.length>256) return cancel();
                }
            };
            input.once('end',cancel);
            input.on('data',collect);
        });
    } finally {
        input.setRawMode(raw);
        input.pause();
        process.stderr.write('\n');
    }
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
        params(1);
        const url=endpoint(args[0]),token=await readToken(pipe);
        if(!keyPattern.test(token)) throw Error('Expected a Nodicarta project connector token.');
        const identity=await identify({url,token});
        const id=state.saveLogin(url,token,identity,replace);
        return console.log('Signed in: '+label({...identity,url})+'\nLogin ID: '+id);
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
