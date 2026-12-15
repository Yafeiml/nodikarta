// node tests/core-skill.cjs path/to/ProjectHub.Core.dll
// Uses the same disposable database as core-activity and Python's standard ZIP reader.
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {remote} = require('./core-connectors.cjs');

function checkSyncGuidance(files) {
    const skill = files['SKILL.md'], sync = files['references/sync.md'];
    const description = skill.split('\n')[2];
    assert.match(description,/API contract updates and release receipts/);
    assert.match(description,/功能或接口变更.*验收.*发布上线.*回复前.*接口与公开资料草稿/);
    const scope = skill.split('## 确认范围')[1].split('##')[0];
    const gate = skill.split('## 按任务使用')[1].split('\n4. ')[1].split('\n')[0];
    const intro = sync.split('\n1. ')[0];
    for (const text of [scope,intro]) {
        assert.match(text,/每轮.*当前可见.*list_projects/);
        assert.match(text,/压缩摘要.*过期断连/);
    }
    for (const text of [gate,intro]) {
        for (const term of ['功能','架构','HTTP 接口','验收','上线','委派','主智能体','回复前'])
            assert.ok(text.includes(term),'Missing sync trigger: '+term);
    }
    assert.match(gate,/回复前.*同主题原文与版本.*references\/sync\.md.*submit_knowledge_commit.*outcome=saved/);
    const policy = sync.split('\n7. ')[1];
    for (const text of [gate,policy]) {
        for (const name of ['propose_publication','propose_api_change']) assert.ok(text.includes(name));
    }
    assert.match(policy,/审批策略.*自动生效.*草稿.*`state`.*`draft`/);

    for (const text of [skill,sync]) assert.doesNotMatch(text,/无需等待用户提醒|立即|主动|自动判断/);
    const publication = skill.split('**公开资料**')[1].split('**接口文档**')[0];
    const baseline = sync.split('## 公开资料治理与基线清单')[1];
    for (const text of [publication,baseline]) {
        for (const term of ['list_publications(history=true)','待审草稿','approvalPolicy','needsRefresh=true','一问一主题',
            'get_memory_overview','stale_publication','stale_handoff'])
            assert.ok(text.includes(term),'Missing publication guidance: '+term);
        assert.match(text,/propose_publication.*similarQuestions.*最多 8 条.*脱敏.*内部信息.*链接/);
    }
    assert.match(publication,/references\/sync\.md.*基线清单.*修订.*刷新/);
    assert.match(publication,/不同标题.*同名标题.*替换旧稿/);
    assert.match(baseline,/仅授权拟稿.*auto.*本地草稿.*不提交/);
    assert.match(baseline,/修订.*发版.*itemId.*needsRefresh=true.*授权.*原标题.*commitId.*propose_publication.*visibleToPublic=true/);
    assert.match(baseline,/初始化.*盘点.*内部证据.*指出缺口.*不编造/);
    for (const topic of [
        /产品定位.*中英文名称.*简称.*别名/, /支持.*暂不支持.*规划中.*平台/,
        /最新版本号.*查看方式.*分发渠道.*更新差异/, /正版获取途径.*登录.*未登录.*功能/,
        /高频功能.*默认行为.*配额.*冷却/, /报错.*风控弹窗.*自助.*人工.*不含内部风控细节.*代码.*接口路径/
    ]) assert.match(baseline,topic);
    assert.match(baseline,/标题.*自然提问.*正文.*核心名词.*中英文同义词/);
}

function readSkillZip(bytes) {
    const unpack = spawnSync('python', ['-X', 'utf8', '-c', [
        'import sys, io, zipfile, json',
        'with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:',
        '    assert len(z.infolist()) == 5 and not z.comment',
        '    assert all(f.file_size < 65536 and f.date_time == (1980,1,1,0,0,0) for f in z.infolist())',
        '    assert z.testzip() is None',
        '    print(json.dumps({f.filename: z.read(f).decode("utf-8") for f in z.infolist()}))'
    ].join('\n')], {input: bytes, windowsHide: true});
    if (unpack.error) throw unpack.error;
    assert.equal(unpack.status, 0, unpack.stderr.toString());
    const contents = JSON.parse(unpack.stdout.toString());
    const names = ['SKILL.md', ...['recall','sync','handoff','verification'].map(n => 'references/'+n+'.md')];
    assert.deepEqual(Object.keys(contents).sort(), names.map(n => 'nodicarta/'+n).sort());
    const files = {};
    for (const name of names) {
        const body = contents['nodicarta/'+name];
        const source = fs.readFileSync(path.join(__dirname, '../skills/nodicarta', name), 'utf8');
        assert.doesNotMatch(source,/^\uFEFF|\r/);
        assert.equal(body, source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
        assert.doesNotMatch(body, /ncm_[\da-f]{32}|nodicarta_[\da-f]{8}|Bearer\s+\S+|https?:\/\/|[A-Z]:\\/i);
        for (const [,link] of body.matchAll(/\]\(([^)]+)\)/g)) {
            assert.ok(names.includes(path.posix.join(path.posix.dirname(name),link)), 'Broken reference '+link);
        }
        files[name] = body;
    }
    assert.match(files['SKILL.md'], /^---\nname: nodicarta\ndescription: .+\n---\n/);
    checkSyncGuidance(files);
    for (const name of names.slice(1)) assert.ok(files['SKILL.md'].includes('('+name+')'));
    return files;
}

function checkRules(html,key,modes,english,requiresProject=modes.length>1) {
    const encoded = html.match(/<textarea id="guide-always-on-rule"[^>]*>([\s\S]+?)<\/textarea>/)[1];
    const rules = encoded.replace(/&#x([0-9a-f]+);/gi,(_,hex)=>String.fromCodePoint(parseInt(hex,16)));
    assert.ok(!/Private|[a-f0-9]{8}-[a-f0-9-]{27}|ncm_|https?:|Bearer /i.test(rules),'Private data in project rules');
    assert.deepEqual(rules.match(/nodicarta_[a-f0-9]+/gi),[key]);
    const lines = rules.split('\n');
    assert.equal(lines.length,3);
    lines.forEach((line,i)=>assert.ok(line.startsWith((i+1)+'. ')));
    assert.match(lines[0],/`nodicarta` Skill.*list_projects/);
    assert.match(lines[0],english?/compressed summaries/:/压缩摘要/);
    assert.match(lines[2],english?/local-only/:/仅本地/);
    if (requiresProject) assert.match(lines[0],/projectId/);
    else assert.doesNotMatch(rules,/projectId/i);
    if (english) assert.doesNotMatch(rules,/\p{Script=Han}/u);
    const external = modes.includes('published') || modes.includes('support');
    const canWrite = modes.includes('readWrite');
    if (external) {
        assert.match(rules,english?/only approved public|only from approved public/i:/仅.*已批准.*公开/);
    }
    assert.equal(rules.includes('submit_feedback'),modes.includes('support'));
    if (!canWrite) assert.doesNotMatch(rules,/readWrite|submit_knowledge_commit|outcome=saved|propose_/);
    if (!modes.includes('readOnly') && !canWrite) {
        assert.doesNotMatch(rules,/verify_knowledge_quotes/);
        for (const tool of ['get_project_snapshot','search_project_knowledge']) assert.ok(lines[1].includes(tool),tool);
        assert.match(lines[1],english?/unknown/i:/未知/);
        assert.match(lines[2],english?/credentials/i:/凭据/);
        return;
    }
    if (canWrite) {
        for (const term of ['readWrite','HTTP','submit_knowledge_commit','outcome=saved',english?'before replying':'回复前'])
            assert.ok(lines[1].includes(term),term);
        assert.match(lines[2],/verify_knowledge_quotes/);
    } else {
        assert.match(lines[0],english?/read-only.*Never write/:/只读.*不写入/);
        assert.match(lines[1],english?/verify_knowledge_quotes.*unknown/:/verify_knowledge_quotes.*未知/);
    }
}

async function checkRuleChanges(admin,data,csrf,projects) {
    // Reuse a single key. Removing the writer must also remove its instructions,
    // even though the key still needs an explicit project and retains grant history.
    const requestId = randomUUID();
    let keyId, keyVersion = 0, requiresProject = false;
    for (const modes of [['published'],['support'],['published','support'],['readOnly','support'],
        ['readOnly','readOnly'],['readOnly','readWrite'],['readWrite','support'],['published','readWrite'],['published']]) {
        const fields = keyId ? {keyId,keyVersion} : {name:'Private grants',requestId};
        const body = new URLSearchParams({__RequestVerificationToken:csrf,...fields});
        modes.forEach((mode,i)=>{
            body.append('projectIds',projects[i]);
            body.append('accessModes',mode==='support'?'published':mode);
            if (mode==='support') body.append('feedbackProjectIds',projects[i]);
        });
        const response = await admin('/connectors?handler='+(keyId?'Update':'Create'),{method:'POST',body});
        assert.equal(response.status,keyId?302:200,modes.join(','));
        keyId ??= data(`SELECT id FROM connector_keys WHERE request_id='${requestId}'`);
        assert.match(keyId,/^[a-f0-9-]{36}$/);
        keyVersion++;
        requiresProject ||= modes.length>1;
        for (const lang of ['zh-CN','en']) {
            const page = await admin('/connectors?editKey='+keyId,{headers:{'Accept-Language':lang}});
            assert.equal(page.status,200);
            checkRules(await page.text(),'nodicarta_'+keyId.slice(0,8),modes,lang==='en',requiresProject);
        }
    }
    console.log('PASS bilingual rules for published, support, internal and mixed grants, including removed write access');
}

async function publicSkill(origin, archive, files) {
    async function read(route, contentType, bytes) {
        const response = await fetch(origin+route, {redirect:'manual'});
        assert.equal(response.status,200,route);
        assert.equal(response.headers.get('content-type'),contentType);
        assert.match(response.headers.get('cache-control'),/no-store/);
        assert.equal(response.headers.get('x-content-type-options'),'nosniff');
        if (contentType==='application/zip')
            assert.match(response.headers.get('content-disposition'), /attachment;.*filename="?nodicarta-skill\.zip/);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes,route);
    }
    await read('/skills/nodicarta.zip','application/zip',archive);
    for (const [file,body] of Object.entries(files))
        await read('/skills/nodicarta/'+file,'text/markdown; charset=utf-8',Buffer.from(body));

    // Send raw paths so the client's URL parser cannot remove traversal segments before the request.
    for (const file of ['', 'skill.md', 'SKILL.md/', 'references/other.md', 'references/../SKILL.md',
        'references/%2e%2e/SKILL.md', '..%2FProgram.cs', '%2e%2e%5cProgram.cs', '../nodicarta.zip']) {
        const status = await new Promise((resolve,reject) => {
            http.get(origin,{path:'/skills/nodicarta/'+file},response => {
                response.resume();
                resolve(response.statusCode);
            }).on('error',reject);
        });
        assert.equal(status,404,file);
    }
    console.log('PASS anonymous ZIP and five exact Markdown documents, strict paths and response headers');
}

async function copySecrets({origin,admin,data},csrf,issued) {
    const url = '/connectors?handler=CopySecret';
    const form = fields => new URLSearchParams({__RequestVerificationToken:csrf,...fields});
    const copy = (keyId,language='zh-CN') => admin(url,{
        method:'POST',headers:{'Accept-Language':language},body:form({keyId})
    });
    const verify = async (id,expected) => {
        const response = await copy(id);
        assert.equal(response.status,200);
        assert.match(response.headers.get('cache-control'),/no-store/);
        const json = await response.json();
        assert.deepEqual(Object.keys(json),['token']);
        assert.ok(json.token===expected,'Copied key differs from the issued key');
        const digest = createHash('sha256').update(expected).digest('hex');
        const [stored,encrypted] = data(`SELECT encode(token_digest,'hex'),protected_token FROM connector_keys WHERE id='${id}'`).split('|');
        assert.ok(stored===digest && encrypted && !encrypted.includes(expected),'Key must be protected at rest');
        for (const path of ['/connectors','/connectors?editKey='+id]) {
            const page = await admin(path);
            assert.equal(page.status,200);
            assert.ok(!/ncm_[0-9a-f]{64}/i.test(await page.text()),'A GET page disclosed a key');
        }
    };
    const [{id:keyId,token},{id:other,token:second}] = issued;
    assert.equal((await fetch(origin+url,{method:'POST',redirect:'manual',body:form({keyId})})).status,302);
    assert.equal((await admin(url,{method:'POST',body:new URLSearchParams({keyId})})).status,400);
    const duplicate = form({keyId});
    duplicate.append('keyId',other);
    assert.equal((await admin(url,{method:'POST',body:duplicate})).status,400);
    assert.equal((await copy(randomUUID())).status,404);
    await verify(keyId,token);
    await verify(other,second);
    const change = async handler => admin('/connectors?handler='+handler,{
        method:'POST',body:form(handler==='Rotate'?{keyId,keyVersion:1}:{connectorId:keyId})
    });
    const rotation = await change('Rotate');
    assert.equal(rotation.status,200);
    const rotated = (await rotation.text()).match(/<code id="connector-token"[^>]*>(ncm_[A-F0-9]{64})<\/code>/)?.[1];
    assert.ok(rotated && rotated!==token);
    assert.equal((await change('Rotate')).status,409);
    await verify(keyId,rotated);

    // A ciphertext for a different key and malformed ciphertext are both unusable.
    for (const value of [`(SELECT protected_token FROM connector_keys WHERE id='${keyId}')`,"'broken'"]) {
        data(`UPDATE connector_keys SET protected_token=${value} WHERE id='${other}'`);
        const bad = await copy(other,'en');
        assert.equal(bad.status,409);
        const json = await bad.json();
        assert.deepEqual(Object.keys(json),['message']);
        assert.match(json.message,/decrypt/i);
    }
    data(`UPDATE connector_keys SET protected_token=NULL WHERE id='${other}'`);
    const legacy = await copy(other);
    assert.equal(legacy.status,409);
    assert.deepEqual(await legacy.json(),{message:'旧密钥未留存可复制密文，请在「管理」中轮转密钥后即可随时复制。'});
    assert.match((await (await copy(other,'en')).json()).message,/rotate.*manage/i);
    assert.equal((await change('Revoke')).status,302);
    assert.equal(data(`SELECT protected_token IS NULL FROM connector_keys WHERE id='${keyId}'`),'t');
    assert.equal((await copy(keyId)).status,404);
    data(`INSERT INTO team_members(id,owner_id,username,password_hash,invite_expires_at,joined_at)
          SELECT gen_random_uuid(),id,'Personal','fixture',now(),now() FROM owner_account;
          UPDATE connector_keys SET member_id=(SELECT id FROM team_members) WHERE id='${other}'`);
    assert.equal((await copy(other)).status,404);
    data('UPDATE owner_account SET session_version=session_version+1');
    assert.equal((await copy(other)).status,302);
    console.log('PASS owner session, antiforgery, protected key persistence, rotation, revocation and legacy handling');
}

async function check({ origin, admin, data, restartBinary }) {
    const url = '/connectors?handler=Skill';
    const guest = await fetch(origin+url, {redirect:'manual'});
    assert.equal(guest.status,302);
    async function download() {
        const response = await admin(url);
        assert.equal(response.status,200);
        assert.equal(response.headers.get('content-type'),'application/zip');
        assert.match(response.headers.get('content-disposition'), /attachment;.*filename="?nodicarta-skill\.zip/);
        assert.match(response.headers.get('cache-control'), /no-store/);
        return Buffer.from(await response.arrayBuffer());
    }
    const initial = await download();
    const files = readSkillZip(initial);
    await publicSkill(origin,initial,files);
    const verification = files['references/verification.md'];
    for (const text of [files['SKILL.md'],verification]) {
        for (const key of ['verify_knowledge_quotes','commitId','quotes','matchedText','missingLines','get_knowledge_history'])
            assert.ok(text.includes('`'+key+'`') || text.includes('`quoteCheck.'+key+'`'), 'Missing quote guidance: '+key);
    }
    const example = JSON.parse(verification.match(/```json\n([\s\S]*?)\n```/)[1]);
    assert.deepEqual(Object.keys(example).sort(),['commitId','quotes']);
    assert.match(example.commitId,/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    const lines = example.quotes.split('\n');
    assert.ok(lines.length>=2 && lines.length<=12 && lines.every(line=>line.trim() && line.length<=128));
    const projectId = randomUUID();
    const owner = data('select id from owner_account');
    data("insert into projects(id,owner_id,name,request_id) values('"+projectId+"','"+owner+"','Private sample',gen_random_uuid())");
    const page = await (await admin('/connectors')).text();
    const root = new URL(process.env.ProjectHub__PublicUrl || origin).origin;
    for (const route of ['/mcp','/skills/nodicarta.zip','/skills/nodicarta/SKILL.md'])
        assert.ok(page.includes(root+route),'Missing self-hosted URL for '+route);
    const csrf = page.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    const keys = new Set();
    const issued = [];
    for (const accessMode of ['readOnly','readWrite']) {
        const form = new URLSearchParams({projectId,accessMode,name:'Private '+accessMode,requestId:randomUUID(),__RequestVerificationToken:csrf});
        const html = await (await admin('/connectors?handler=Create',{method:'POST',body:form})).text();
        const token = html.match(/<code id="connector-token"[^>]*>(ncm_[A-F0-9]{64})<\/code>/)?.[1];
        assert.ok(token);
        const id = data(`SELECT id FROM connector_keys WHERE request_id='${form.get('requestId')}'`);
        assert.match(id,/^[a-f0-9-]{36}$/);
        issued.push({id,token});
        const slim = html.match(/<textarea id="skill-guidance"[^>]*>([\s\S]+?)<\/textarea>/)[1];
        const full = html.match(/<textarea id="project-instructions"[^>]*>([\s\S]+?)<\/textarea>/)[1];
        const key = full.match(/nodicarta_[a-f0-9]{8}/i)[0];
        assert.deepEqual(slim.match(/nodicarta_[a-f0-9]+/gi),[key]);
        keys.add(key);
        assert.ok(slim.length < full.length && slim.includes('nodicarta skill'));
        for (const text of [slim,full]) {
            for (const key of ['verify_knowledge_quotes','commitId','matchedText','missingLines','reliability']) assert.ok(text.includes(key));
        }
        assert.ok(!slim.includes(projectId) && !slim.includes('Private'));
        assert.doesNotMatch(slim,/ncm_|https?:|Bearer /i);
        assert.equal(slim.includes('save confirmed changes'),accessMode==='readWrite');
        assert.equal(slim.includes('Read only'),accessMode==='readOnly');
        assert.match(slim,/compressed summaries.*list_projects/);
        if (accessMode==='readWrite') {
            assert.match(slim,/feature.*HTTP API.*acceptance.*releases.*delegated coding.*before replying.*outcome=saved/);
            const {instructions} = await remote(origin,token).rpc('initialize',{
                protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'Skill test',version:'1.0'}
            });
            for (const text of [full,instructions]) {
                for (const term of ['list_projects','compressed conversation summaries','external coding worker',
                    'propose_publication','propose_api_change','manual review','automatic approval','returned state',
                    'list_publications','history=true','approvalPolicy','needsRefresh','similarQuestions'])
                    assert.ok(text.includes(term),term);
            }
        }
        checkRules(html,key,[accessMode],false);
        const english = await admin('/connectors?editKey='+id,{headers:{'Accept-Language':'en'}});
        assert.equal(english.status,200);
        checkRules(await english.text(),key,[accessMode],true);
        assert.deepEqual(await download(),initial);
    }
    assert.equal(keys.size,2);
    const other = randomUUID();
    data(`INSERT INTO projects(id,owner_id,name,request_id) VALUES('${other}','${owner}','Private other',gen_random_uuid())`);
    await checkRuleChanges(admin,data,csrf,[projectId,other]);
    await restartBinary(process.argv[2]);
    assert.deepEqual(await download(),initial);
    await copySecrets({origin,admin,data},csrf,issued);
    console.log('PASS authenticated skill ZIP, exact files, scoped instructions, restart, sha256',
        createHash('sha256').update(initial).digest('hex'));
}

module.exports = {readSkillZip};
if (require.main === module) require('./core-activity.cjs')(check).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
