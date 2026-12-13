'use strict';

const {t}=require('./locale.cjs');

const {isIPv4} = require('node:net');

// Only canonical IP literals may opt in. Never trust a hostname based on
// its spelling, a DNS lookup, or URL parsing of shorthand/octal addresses.
function coreAddress(input) {
    const invalid = () => { throw Error(t('请使用 HTTPS 地址、本机回环地址或私有 IPv4 的 HTTP 地址。','Use an HTTPS Core URL, a loopback URL or a private IPv4 HTTP address.')); };
    const parts = typeof input==='string' && /^(https?):\/\/([^\s\\/?#@]+)(?:\/|\/mcp\/?)?$/i.exec(input);
    if (!parts || /[\x00-\x1f\x7f]/.test(input)) invalid();
    let endpoint;
    try { endpoint=new URL(input); } catch { invalid(); }
    if (endpoint.port==='0' || parts[2].endsWith(':')) invalid();
    const url=new URL('/mcp',endpoint).href;
    if (endpoint.protocol==='https:') return {url};
    const host=endpoint.hostname;
    if (parts[2].replace(/:\d+$/,'').toLowerCase()!==host) invalid();
    if (['localhost','127.0.0.1','[::1]'].includes(host)) return {url};
    if (!isIPv4(host)) invalid();
    const [first,second]=host.split('.').map(Number);
    if (first===10 || first===172 && second>=16 && second<=31 || first===192 && second===168)
        return {url,lanApproval:url};
    invalid();
}

function checkConnection({url,lanApproval}) {
    const expected=coreAddress(url);
    if (url!==expected.url || lanApproval!==expected.lanApproval)
        throw Error(t('请使用 HTTPS，或运行 ndct l 确认此局域网 HTTP 地址和端口。','Use HTTPS or confirm this exact LAN HTTP address in nodicarta login.'));
}

// The LAN exception covers only the literal destination, never a configured
// HTTP proxy. Do not follow redirects or use the global fetch dispatcher.
function directLanRequest(endpoint,options) {
    const {request}=require('node:http');
    const {Readable}=require('node:stream');
    return new Promise((resolve,reject)=>{
        const {headers,signal,method,body}=options;
        const req=request(endpoint,{method,headers,signal,agent:false},res=>{
            if (res.statusCode!==200) {
                res.destroy();
                return resolve({status:res.statusCode});
            }
            const type=res.headers['content-type'] ?? '';
            resolve({status:200,body:Readable.toWeb(res),headers:new Headers({'content-type':type})});
        });
        req.once('error',reject);
        req.end(body);
    });
}

const keyPattern=/^ncm_[0-9a-f]{64}$/i;
const loginPattern=/^ncl_[0-9a-f]{64}$/i;
const idPattern=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function project(item) {
    if (typeof item?.projectId!=='string'||!idPattern.test(item.projectId)||
        typeof item.name!=='string'||!item.name.trim()||/nc[ml]_[0-9a-f]{64}/i.test(item.name)||
        !['readWrite','readOnly'].includes(item.accessMode)) throw Error(t('项目身份信息无效。','Invalid project identity.'));
    return {projectId:item.projectId.toLowerCase(),name:item.name,accessMode:item.accessMode};
}

// Keep provisioning separate from JSON-RPC. Only allow the protocol's own
// arguments on the wire. In particular, no local paths or state objects.
async function provision(target,action,token,{projectId,bindingId}={}) {
    checkConnection(target);
    if (!['login','projects','bind','unbind','logout'].includes(action) ||
        !(action==='login'?keyPattern:loginPattern).test(token))
        throw Error(t('启动器授权无效。','Invalid launcher authorization.'));
    if ((action==='bind' && !idPattern.test(projectId)) ||
        (['bind','unbind'].includes(action) && !idPattern.test(bindingId)))
        throw Error(t('目录绑定请求无效。','Invalid binding request.'));
    const payload=action==='bind'?{projectId,bindingId}:action==='unbind'?{bindingId}:{};
    let res;
    try {
        const send=target.lanApproval?directLanRequest:fetch;
        res=await send(new URL('/launcher/'+action,target.url),{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
            headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:'Bearer '+token},
            body:JSON.stringify(payload)
        });
    } catch { throw Error(t('无法连接 Core，请检查服务器地址和网络。','Cannot contact Core. Check the server address and connection.')); }
    if (res.status!==200) {
        await res.body?.cancel();
        if (action==='login' && res.status===404) return null;
        if (res.status===401 && ['unbind','logout'].includes(action)) return;
        const message=res.status===401?t('登录已失效，请运行 ndct l 重新登录。','Core rejected this login. Sign in again.'):
            res.status===403?t('当前登录未获该项目的访问权限。','The project is not authorized for this login.'):
            res.status===409?t('绑定冲突，请核对当前目录后重试。','Binding conflict. Check the current directory and retry.'):
            t('Core 未能完成启动器请求。','Core could not complete this launcher request.');
        throw Object.assign(Error(message),{status:res.status});
    }
    try {
        if (res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') throw Error();
        let raw='';
        for await (const chunk of res.body.pipeThrough(new TextDecoderStream('utf-8',{fatal:true}))) {
            raw+=chunk;
            if (raw.length>4*1024*1024) throw Error();
        }
        const data=JSON.parse(raw);
        if (action==='login'||action==='projects') {
            const items=data.items.map(project);
            if (new Set(items.map(p=>p.projectId)).size!==items.length) throw Error();
            if (action==='projects') return items;
            if (!loginPattern.test(data.loginToken)) throw Error();
            return {items,loginToken:data.loginToken};
        }
        if (action==='bind') {
            if (!keyPattern.test(data.token)||data.projectId!==projectId) throw Error();
            return {...project(data),token:data.token};
        }
        if (data.ok!==true) throw Error();
    } catch { throw Error(t('Core 返回的启动器信息无效，请核对登录状态后重试。','Invalid launcher response from Core. Check the current login before retrying.')); }
}

module.exports={coreAddress,checkConnection,directLanRequest,provision,keyPattern,loginPattern};
