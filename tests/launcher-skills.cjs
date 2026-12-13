// node --test tests/launcher-skills.cjs
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { t: localized } = require('../launcher/locale.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { syncSkill } = require('../launcher/skills.cjs');

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(parent, 'nodicarta-skill-'));
  const source = path.join(dir, 'package', 'nodicarta');
  const root = path.join(dir, 'user', 'skills');
  const target = path.join(root, 'nodicarta');
  const guide = path.join(target, 'SKILL.md');
  const marker = path.join(target, '.nodicarta-managed.json');
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync.native(dir)), parent);
    assert.match(path.basename(dir), /^nodicarta-skill-[A-Za-z0-9]+$/);
    fs.rmSync(dir, {recursive:true});
  });
  fs.cpSync(path.resolve(__dirname,'../skills/nodicarta'),source,{recursive:true});
  const run = action => syncSkill({source,root,action}).status;
  return {dir,source,root,target,guide,marker,run};
}

test('status is read-only, update refreshes only the managed skill, remove leaves siblings intact', t => {
  const {root,target,source,guide,run} = fixture(t);
  assert.equal(run('status'),'missing');
  assert.match(syncSkill({source,root,action:'status'}).message,localized(/尚未安装/,/is not installed/));
  assert.equal(run('remove'),'missing');
  assert(!fs.existsSync(root));
  assert.equal(run('install'),'installed');
  const other = path.join(root,'another-skill');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other,'SKILL.md'),'private');
  const original = fs.readFileSync(guide);
  assert.deepEqual(original,fs.readFileSync(path.join(source,'SKILL.md')));
  assert.equal(run('install'),'current');
  assert.match(syncSkill({source,root,action:'status'}).message,localized(/已与随包版本一致/,/is current/));
  fs.appendFileSync(path.join(source,'references','recall.md'),'\nnew guidance');
  assert.equal(run('status'),'outdated');
  assert.equal(run('update'),'updated');
  assert.equal(run('update'),'current');
  assert.match(fs.readFileSync(path.join(target,'references','recall.md'),'utf8'),/new guidance$/);
  assert.equal(run('remove'),'removed');
  assert.deepEqual(fs.readdirSync(root),['another-skill']);
  assert.equal(fs.readFileSync(path.join(other,'SKILL.md'),'utf8'),'private');
});

test('only a byte-identical standalone copy can be adopted and only by an install or update', t => {
  const {source,target,guide,marker,run} = fixture(t);
  fs.cpSync(source,target,{recursive:true});
  assert.equal(run('status'),'unmanaged');
  assert.throws(()=>run('remove'),localized(/未受管/,/unmanaged/));
  assert(!fs.existsSync(marker));
  fs.appendFileSync(guide,'\nmy edits');
  for(const action of ['install','update','remove']) assert.throws(()=>run(action),localized(/未受管/,/unmanaged/));
  assert.match(fs.readFileSync(guide,'utf8'),/my edits$/);
  fs.copyFileSync(path.join(source,'SKILL.md'),guide);
  assert.equal(run('install'),'adopted');
  assert.equal(run('status'),'current');
});

for(const change of ['extra file','extra directory','changed content','missing file','invalid manifest']) {
  test('refuse overwrite or removal after '+change, t => {
    const {target,marker,guide,run} = fixture(t);
    run('install');
    if(change==='extra file') fs.writeFileSync(path.join(target,'references','notes.txt'),'user');
    if(change==='extra directory') fs.mkdirSync(path.join(target,'other'));
    if(change==='changed content') fs.appendFileSync(guide,' ');
    if(change==='missing file') fs.unlinkSync(guide);
    if(change==='invalid manifest') fs.writeFileSync(marker,'{"hashes":{"../SKILL.md":"x"}}');
    assert.equal(run('status'),'modified');
    for(const action of ['install','update','remove']) assert.throws(()=>run(action),localized(/修改过/,/modified/));
    assert(fs.existsSync(target));
    if(change==='extra file') assert.equal(fs.readFileSync(path.join(target,'references','notes.txt'),'utf8'),'user');
  });
}

test('reject traversal, symlinks at the root, target and nested directories, and linked files', t => {
  const {root,target,source,guide,run} = fixture(t);
  assert.throws(()=>syncSkill({source,root:root+path.sep+'..',action:'install'}),localized(/上级目录/,/traversal/));
  fs.mkdirSync(path.dirname(root),{recursive:true});
  const type = process.platform==='win32'?'junction':'dir';
  fs.symlinkSync(source,root,type);
  assert.throws(()=>run('install'),localized(/不含链接/,/links/));
  fs.unlinkSync(root);
  fs.mkdirSync(root);
  fs.symlinkSync(source,target,type);
  assert.throws(()=>run('remove'),localized(/不含链接/,/links/));
  fs.unlinkSync(target);
  run('install');
  const refDir=path.join(target,'references');
  fs.renameSync(refDir,path.join(root,'saved'));
  fs.symlinkSync(path.join(source,'references'),refDir,type);
  assert.throws(()=>run('remove'),localized(/不含链接/,/links/));
  fs.unlinkSync(refDir);
  fs.renameSync(path.join(root,'saved'),refDir);
  fs.linkSync(guide,path.join(root,'hardlink'));
  assert.throws(()=>run('remove'),localized(/未链接/,/unlinked/));
  assert(fs.existsSync(guide));
});

test('missing bundled resources or a promotion failure keep the last managed copy intact', t => {
  const {source,root,target,guide,marker,run} = fixture(t);
  run('install');
  const previous=fs.readFileSync(guide), receipt=fs.readFileSync(marker);
  fs.unlinkSync(path.join(source,'SKILL.md'));
  assert.throws(()=>run('update'),localized(/不完整/,/Incomplete/));
  fs.writeFileSync(path.join(source,'SKILL.md'),'new version');
  const rename=fs.renameSync;
  const fail=t.mock.method(fs,'renameSync',(from,to)=>{
    if(path.basename(from)==='new' && to===target) throw new Error('promotion failed');
    rename(from,to);
  });
  try { assert.throws(()=>run('update'),/promotion failed/); }
  finally { fail.mock.restore(); }
  assert.deepEqual(fs.readdirSync(root),['nodicarta']);
  assert.deepEqual(fs.readFileSync(guide),previous);
  assert.deepEqual(fs.readFileSync(marker),receipt);
  assert.equal(run('install'),'updated');
});

test('an interrupted operation blocks a second swap without touching recovery data', t => {
  const {root,source,guide,run} = fixture(t);
  run('install');
  const previous=fs.readFileSync(guide);
  const lock=path.join(root,'.nodicarta-sync');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock,'note'),'recovery');
  fs.appendFileSync(path.join(source,'SKILL.md'),'new release');
  for(const action of ['install','update','remove']) assert.throws(()=>run(action),localized(/已中断/,/interrupted/));
  assert.equal(fs.readFileSync(path.join(lock,'note'),'utf8'),'recovery');
  assert.deepEqual(fs.readFileSync(guide),previous);
});

test('edits made while staging are restored instead of being deleted by the swap', t => {
  const {source,guide,target,root,run} = fixture(t);
  run('install');
  fs.appendFileSync(path.join(source,'SKILL.md'),'updated bundle');
  const rename=fs.renameSync;
  const change=t.mock.method(fs,'renameSync',(from,to)=>{
    if(from===target) fs.appendFileSync(guide,'my late edit');
    rename(from,to);
  });
  try { assert.throws(()=>run('update'),localized(/安装期间 Skill 文件发生变化/,/changed during installation/)); }
  finally { change.mock.restore(); }
  assert.deepEqual(fs.readdirSync(root),['nodicarta']);
  assert.match(fs.readFileSync(guide,'utf8'),/my late edit$/);
  assert.equal(run('status'),'modified');
});
