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

// Treat both the response and any previously cached label as untrusted.
// Older servers provide neither field. Do not infer identity from a grant.
function keyIdentity({keyId,keyName}) {
    if (typeof keyId!=='string' || !idPattern.test(keyId) || /^0{8}(-0{4}){3}-0{12}$/.test(keyId) ||
        typeof keyName!=='string' || !keyName.trim() || keyName.length>120 ||
        /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]|nc[mlfiu]_[0-9a-f]{64}/i.test(keyName)) return null;
    return {keyId:keyId.toLowerCase(),keyName:keyName.trim()};
}

function project(item) {
    if (typeof item?.projectId!=='string'||!idPattern.test(item.projectId)||
        typeof item.name!=='string'||!item.name.trim()||/nc[mlfiu]_[0-9a-f]{64}/i.test(item.name)||
        !['readWrite','readOnly'].includes(item.accessMode)||
        item.audience!==undefined && (item.accessMode!=='readOnly'||!['published','support'].includes(item.audience)))
        throw Error(t('项目身份信息无效。','Invalid project identity.'));
    const {projectId,name,accessMode,audience}=item;
    return {projectId:projectId.toLowerCase(),name,accessMode,...(audience?{audience}:{})};
}

// Core omits audience for internal grants, including pre-3.0 records.
const sameAccess=(a,b)=>a.accessMode===b.accessMode && a.audience===b.audience;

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
        const message=res.status===401?t('授权已失效，请用 ndct l 添加有效密钥。','Core rejected this authorization. Add a valid key with ndct l.'):
            res.status===403?t('当前密钥未获该项目的访问权限。','This key has no access to this project.'):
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
            const identity=keyIdentity(data);
            if (!identity && (data.keyId!==undefined || data.keyName!==undefined)) throw Error();
            if (action==='projects') {
                if (target.keyId && identity && identity.keyId!==target.keyId) throw Error();
                return {items,...identity};
            }
            if (typeof data.loginToken!=='string'||!loginPattern.test(data.loginToken)) throw Error();
            return {items,...identity,loginToken:data.loginToken};
        }
        if (action==='bind') {
            if (!keyPattern.test(data.token)||data.projectId!==projectId) throw Error();
            return {...project(data),token:data.token};
        }
        if (data.ok!==true) throw Error();
    } catch { throw Error(t('Core 返回的启动器信息无效，请核对密钥授权后重试。','Invalid launcher response from Core. Check key access before retrying.')); }
}

module.exports={coreAddress,checkConnection,directLanRequest,provision,keyIdentity,keyPattern,loginPattern,project,sameAccess};
