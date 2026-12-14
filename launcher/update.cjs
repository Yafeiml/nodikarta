'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {gunzipSync}=require('node:zlib');
const {spawnSync}=require('node:child_process');
const {coreAddress,checkConnection,directLanRequest}=require('./connection.cjs');
const {syncSkill}=require('./skills.cjs');
const {t}=require('./locale.cjs');
const {version:localVersion}=require('./package.json');

const OFFICIAL_CLOUD_URL = null;
const maxSize=10*1024*1024;
const versionPattern=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const validVersion=value=>typeof value==='string' && versionPattern.test(value);
const fileName=version=>'nodicarta-'+version+'.tgz';
const invalidRelease=()=>Error(t('Core 返回的启动器版本信息无效。','Invalid launcher release information from Core.'));

// Only project the address fields. Never pass an account or a login to the transport.
function collectSources(data) {
    const sources=new Map();
    function add(target) {
        checkConnection(target);
        const {url,lanApproval}=target;
        sources.set(url,{url,lanApproval,display:new URL(url).origin});
    }
    if (process.env.NODICARTA_UPDATE_URL) add(coreAddress(process.env.NODICARTA_UPDATE_URL));
    for (const {url,lanApproval} of data.grants) add({url:coreAddress(url).url,lanApproval});
    if (OFFICIAL_CLOUD_URL) add(coreAddress(OFFICIAL_CLOUD_URL));
    return [...sources.values()];
}

function compareVersions(a,b) {
    if (!validVersion(a)||!validVersion(b))
        throw Error(t('版本号须为 X.Y.Z 格式。','Expected an X.Y.Z version.'));
    const left=a.split('.'),right=b.split('.');
    for (let i=0;i<3;i++) {
        const x=left[i],y=right[i];
        // Compare decimal digits directly so large components cannot lose precision.
        if (x.length!==y.length) return x.length<y.length?-1:1;
        if (x!==y) return x<y?-1:1;
    }
    return 0;
}

async function request(target,kind,limit,fetchImpl) {
    checkConnection(target);
    const release=kind==='release';
    const send=target.lanApproval?directLanRequest:fetchImpl;
    const endpoint=new URL('/launcher/'+kind,target.url);
    let response;
    try {
        response=await send(endpoint,{
            method:'GET',redirect:'error',credentials:'omit',
            signal:AbortSignal.timeout(release?30000:60000),
            headers:{Accept:release?'application/json':'application/gzip'}
        });
    } catch (cause) {
        throw Error(t('无法连接 Core，请核对地址和网络。更新不允许重定向。',
            'Cannot reach Core. Check the URL and connection. Redirects are not allowed.'),{cause});
    }
    const {status,body}=response;
    if (status!==200 || response.redirected) {
        await body?.cancel();
        if (release && (status===404||status===405))
            throw Error(t('此 Core 尚未提供自动更新接口（需要 Core 3.0.2+）。请在 Core 后台「智能体接入」手动下载。',
                'This Core has no automatic update endpoint (requires Core 3.0.2+). Download manually from Agent access in Core.'));
        throw Error(t('更新请求失败，不允许重定向。','Update request failed. Redirects are not allowed.')+' HTTP '+status);
    }
    if (release && response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') {
        await body?.cancel();
        throw invalidRelease();
    }
    let length=0;
    const bytes=Buffer.alloc(limit);
    for await (const chunk of body) {
        if (length+chunk.byteLength>limit) throw Error(t('更新响应超过允许的大小。','Update response exceeds the size limit.'));
        bytes.set(chunk,length);
        length+=chunk.byteLength;
    }
    return bytes.subarray(0,length);
}

function validatePackageMeta({version,fileName:name,size,sha256}) {
    if (!validVersion(version) || name!==fileName(version) ||
        typeof sha256!=='string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        !Number.isInteger(size) || size<1 || size>maxSize) throw invalidRelease();
}

async function checkRelease(target,{currentVersion=localVersion,fetchImpl=fetch}={}) {
    const bytes=await request(target,'release',64*1024,fetchImpl);
    let meta;
    try { meta=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
    catch { throw invalidRelease(); }
    if (!validVersion(meta?.version) || meta.fileName!==fileName(meta.version) || typeof meta.available!=='boolean')
        throw invalidRelease();
    const diff=compareVersions(meta.version,currentVersion);
    const result={currentVersion,remoteVersion:meta.version,fileName:meta.fileName,sourceUrl:new URL(target.url).origin};
    if (!meta.available) return {...result,status:'unavailable'};
    validatePackageMeta(meta);
    return {...result,sha256:meta.sha256,size:meta.size,
        status:diff===0?'up-to-date':diff>0?'update-available':'downgrade'};
}

const invalidArchive=()=>Error(t('启动器 tar 安装包格式无效。','Invalid launcher tar archive.'));
function safePath(name) {
    if (!name || name.startsWith('/') || /[\\:\x00-\x1f]/.test(name) || name.split('/').includes('..'))
        throw Error(t('安装包包含不安全的路径。','Unsafe archive path.'));
    return name;
}

// PAX lengths count bytes (including the length and newline), not characters.
function paxPath(data) {
    let name;
    for (let start=0;start<data.length;) {
        const space=data.indexOf(32,start);
        if (space<0 || space-start>8) throw invalidArchive();
        const length=data.toString('latin1',start,space);
        const end=start+Number(length);
        if (!/^[1-9]\d*$/.test(length) || end<=space+2 || end>data.length || data[end-1]!==10)
            throw invalidArchive();
        const record=data.toString('utf8',space+1,end-1);
        if (/[\r\n\0]/.test(record)) throw invalidArchive();
        if (record.startsWith('path=')) name=safePath(record.slice(5));
        // Reject overrides that would give npm a different view of entry boundaries or links.
        if (/^(size=|linkpath=|GNU\.sparse\.)/.test(record)) throw invalidArchive();
        start=end;
    }
    return name;
}

function readManifest(tar) {
    let manifest,nextPath;
    const seen=new Set();
    const block=512;
    if (tar.length%block) throw invalidArchive();
    for (let offset=0;offset<tar.length;) {
        const header=tar.subarray(offset,offset+block);
        if (header.every(b=>b===0)) {
            if (!manifest || nextPath || tar.length-offset<2*block || tar.subarray(offset).some(b=>b!==0))
                throw invalidArchive();
            return manifest;
        }
        const field=(start,end)=>header.toString('utf8',start,end).split('\0')[0];
        const octal=(start,end)=>{
            const value=field(start,end).trim();
            if (!/^[0-7]+$/.test(value)) throw invalidArchive();
            return parseInt(value,8);
        };
        const checksum=header.reduce((sum,b,i)=>sum+(i>=148&&i<156?32:b),0);
        if (field(257,262)!=='ustar' || octal(148,156)!==checksum) throw invalidArchive();
        const size=octal(124,136);
        offset+=block;
        if (size>tar.length-offset) throw invalidArchive();
        const data=tar.subarray(offset,offset+size);
        offset+=Math.ceil(size/block)*block;
        const prefix=field(345,500);
        const raw=safePath((prefix?prefix+'/':'')+field(0,100));
        const type=field(156,157);
        if (type==='x'||type==='g') {
            const name=paxPath(data);
            if (type==='g' && name) throw invalidArchive();
            nextPath=name??nextPath;
            continue;
        }
        const entry=nextPath??raw;
        nextPath=undefined;
        const directory=type==='5';
        if (directory ? size!==0 : type!=='' && type!=='0') throw invalidArchive();
        // npm strips the first path segment. Reject aliases, including duplicate
        // destinations on Windows, even after finding a valid manifest.
        const name=directory?entry.replace(/\/$/,''):entry;
        const parts=name.split('/');
        if (parts[0]!=='package' || !directory && parts.length<2 ||
            parts.some(part=>!part || /[. ]$/.test(part)) || seen.has(name.toLowerCase())) throw invalidArchive();
        seen.add(name.toLowerCase());
        if (!directory && name==='package/package.json') {
            try { manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data)); }
            catch { throw invalidArchive(); }
        }
    }
    throw invalidArchive();
}

function verifyTarball(buffer,expected) {
    if (!Buffer.isBuffer(buffer) || buffer.length!==expected.size || buffer.length>maxSize)
        throw Error(t('启动器安装包大小不符。','Launcher package size mismatch.'));
    if (createHash('sha256').update(buffer).digest('hex')!==expected.sha256)
        throw Error(t('启动器安装包 SHA-256 校验失败。','Launcher package SHA-256 mismatch.'));
    if (buffer[0]!==0x1f || buffer[1]!==0x8b) throw Error(t('安装包不是 gzip 文件。','Expected a gzip package.'));
    const tar=gunzipSync(buffer,{maxOutputLength:20*1024*1024});
    const pkg=readManifest(tar);
    if (pkg.name!=='nodicarta' || !validVersion(pkg.version) || pkg.version!==(expected.version??expected.remoteVersion))
        throw Error(t('启动器包名或版本不符。','Launcher package name or version mismatch.'));
}

async function downloadRelease(target,meta,{fetchImpl=fetch}={}) {
    const expected={...meta,version:meta.remoteVersion??meta.version};
    validatePackageMeta(expected);
    const buffer=await request(target,'package',expected.size,fetchImpl);
    verifyTarball(buffer,expected);
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nodicarta-update-'));
    const file=path.join(dir,expected.fileName);
    try {
        fs.writeFileSync(file,buffer,{flag:'wx',mode:0o600});
        return file;
    } catch (error) {
        fs.rmSync(dir,{recursive:true,force:true});
        throw error;
    }
}

function npm(args,cwd,runner) {
    const windows=process.platform==='win32';
    const cli=path.resolve(path.dirname(process.execPath),windows?'node_modules':'../lib/node_modules','npm/bin/npm-cli.js');
    let command='npm';
    if (fs.existsSync(cli)) {
        command=process.execPath;
        args=[cli,...args];
    } else if (windows) {
        // cmd expands %variables% even in quotes. Only the fallback needs shell syntax checks.
        if (args.some(arg=>/[&|<>()^%!"\x00-\x1f]/.test(arg)))
            throw Error(t('npm.cmd 无法安全使用此路径。','Cannot safely pass this path to npm.cmd.'));
        command=process.env.ComSpec;
        args=['/d','/c','npm.cmd',...args];
    }
    // Install from the private directory, independent of the current project's .npmrc.
    const result=runner(command,args,{
        cwd,encoding:'utf8',windowsHide:true,shell:false,stdio:['ignore','pipe','pipe'],
        env:{...process.env,npm_config_offline:'true',npm_config_audit:'false',npm_config_update_notifier:'false'}
    });
    if (result.error) throw result.error;
    if (result.status!==0) throw Error(t('npm 操作失败，请检查全局目录的写入权限。',
        'npm failed. Check write access to the global installation directory.')+' ('+(result.status??result.signal)+')');
    return result.stdout;
}

const prefixArgs=prefix=>prefix?['--prefix',path.resolve(prefix)]:[];

function installTarball(tgzPath,{prefix,runner=spawnSync}={}) {
    const name=path.basename(tgzPath);
    const match=/^nodicarta-(.+)\.tgz$/.exec(name);
    if (!path.isAbsolute(tgzPath) || !validVersion(match?.[1])) throw invalidRelease();
    npm(['install','-g','--ignore-scripts',...prefixArgs(prefix),tgzPath],path.dirname(tgzPath),runner);
}

function installedPackage(cwd,version,prefix,runner=spawnSync) {
    const modules=npm(['root','-g',...prefixArgs(prefix)],cwd,runner).trim();
    if (!path.isAbsolute(modules)) throw invalidRelease();
    const installed=path.join(modules,'nodicarta');
    const pkg=JSON.parse(fs.readFileSync(path.join(installed,'package.json'),'utf8'));
    if (pkg.name!=='nodicarta'||pkg.version!==version)
        throw Error(t('npm 安装结果与目标版本不符。','Installed launcher does not match the requested version.'));
    return installed;
}

function updateSkill(installed,skipSkill) {
    if (skipSkill) return {message:t('已跳过 Skill 更新。','Skipped Skill update.')};
    const root=path.join(os.homedir(),'.agents','skills');
    const hint=t('可按需运行 ndct k u。','Run ndct k u if needed.');
    if (!fs.existsSync(path.join(root,'nodicarta','.nodicarta-managed.json')))
        return {message:t('本机 Skill 未由启动器托管。','No launcher-managed Skill found.')+' '+hint};
    try {
        // Reuse the ownership and local edit checks without executing downloaded JS.
        return syncSkill({root,source:path.join(installed,'skill'),action:'update'});
    } catch (error) {
        return {message:t('Skill 未同步。','Skill was not synced.')+' '+error.message+' '+hint};
    }
}

async function installRelease(target,meta,options={}) {
    const {prefix=process.env.npm_config_prefix||process.env.NPM_CONFIG_PREFIX,runner,skipSkill}=options;
    const tgzPath=await downloadRelease(target,meta,options);
    const dir=path.dirname(tgzPath);
    try {
        installTarball(tgzPath,{prefix,runner});
        const installed=installedPackage(dir,meta.remoteVersion??meta.version,prefix,runner);
        return updateSkill(installed,skipSkill);
    } finally {
        fs.rmSync(dir,{recursive:true,force:true});
    }
}

module.exports={collectSources,compareVersions,checkRelease,verifyTarball,downloadRelease,installTarball,installRelease};
