// Pack only reviewed sources and the same five Skill files embedded in Core.
import {readFileSync, mkdtempSync, mkdirSync, copyFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const src=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const dir=mkdtempSync(join(tmpdir(),'nodicarta-release-'));
const out=resolve(process.argv[2]??'artifacts/launcher');
try {
    mkdirSync(out,{recursive:true});
    const files=['package.json','cli.cjs','clients.cjs','guide.cjs','terminal.cjs','locale.cjs','connection.cjs','logins.cjs','mcp.cjs','state.cjs','skills.cjs','update.cjs','README.md','README.zh-CN.md'];
    for(const file of files)copyFileSync(join(src,'launcher',file),join(dir,file));
    copyFileSync(join(src,'LICENSE'),join(dir,'LICENSE'));
    const refs=['SKILL.md',...['recall','sync','handoff','verification'].map(k=>'references/'+k+'.md')];
    mkdirSync(join(dir,'skill/references'),{recursive:true});
    for(const file of refs){
        const body=readFileSync(join(src,'skills/nodicarta',file),'utf8').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
        writeFileSync(join(dir,'skill',file),body);
    }
    const {name,version}=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
    assert.equal(name,'nodicarta');
    assert.match(version,/^\d+\.\d+\.\d+$/);
    assert.ok(readFileSync(join(src,'src/ProjectHub.Core/ProjectHub.Core.csproj'),'utf8').includes('<Version>'+version+'</Version>'));
    const proc=process.platform==='win32' ? [process.env.ComSpec,'/d','/c','npm.cmd'] : ['npm'];
    // npm 12 keys results by package name. Older npm versions return an array.
    const report=JSON.parse(execFileSync(proc[0],[...proc.slice(1),'pack','--ignore-scripts','--json'],{cwd:dir,encoding:'utf8'}));
    const result=Array.isArray(report)?report[0]:report[name];
    assert.deepEqual(result.files.map(x=>x.path).sort(),[...files,'LICENSE',...refs.map(x=>'skill/'+x)].sort());
    assert.equal(result.filename,name+'-'+version+'.tgz');
    const packed=readFileSync(join(dir,result.filename));
    const sha=createHash('sha256').update(packed).digest('hex');
    writeFileSync(join(out,result.filename),packed);
    writeFileSync(join(out,result.filename+'.sha256'),sha+'  '+result.filename+'\n');
    console.log(sha,result.filename);
}finally{
    rmSync(dir,{recursive:true,force:true});
}
