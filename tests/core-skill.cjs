// node tests/core-skill.cjs path/to/ProjectHub.Core.dll
// Uses the same disposable database as core-activity and Python's standard ZIP reader.
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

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
        assert.equal(body, source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
        assert.doesNotMatch(body, /ncm_[\da-f]{32}|nodicarta_[\da-f]{8}|Bearer\s+\S+|https?:\/\/|[A-Z]:\\/i);
        for (const [,link] of body.matchAll(/\]\(([^)]+)\)/g)) {
            assert.ok(names.includes(path.posix.join(path.posix.dirname(name),link)), 'Broken reference '+link);
        }
        files[name] = body;
    }
    assert.match(files['SKILL.md'], /^---\nname: nodicarta\ndescription: .+\n---\n/);
    for (const name of names.slice(1)) assert.ok(files['SKILL.md'].includes('('+name+')'));
    return files;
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
    const csrf = page.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)[1];
    const keys = new Set();
    for (const accessMode of ['readOnly','readWrite']) {
        const form = new URLSearchParams({projectId,accessMode,name:'Private '+accessMode,requestId:randomUUID(),__RequestVerificationToken:csrf});
        const html = await (await admin('/connectors?handler=Create',{method:'POST',body:form})).text();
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
        assert.deepEqual(await download(),initial);
    }
    assert.equal(keys.size,2);
    await restartBinary(process.argv[2]);
    assert.deepEqual(await download(),initial);
    console.log('PASS authenticated skill ZIP, exact files, scoped instructions, restart, sha256',
        createHash('sha256').update(initial).digest('hex'));
}

module.exports = {readSkillZip};
if (require.main === module) require('./core-activity.cjs')(check).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
