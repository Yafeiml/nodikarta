'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {tmpdir}=require('node:os');
const {spawnSync}=require('node:child_process');
const cli=path.resolve(__dirname,'../tools/api/diff-openapi.mjs');
const ci='--fail-on-change';
const spec=paths=>({openapi:'3.1.0',servers:[{url:'https://private.invalid'}],paths});
const field=type=>({type,example:'PRIVATE_VALUE'});
const op=(summary='Find books',properties={id:field('integer')},required=[],parameters=[])=>({
    summary,parameters,description:'PRIVATE_DESCRIPTION',operationId:'PRIVATE_OPERATION',
    responses:{200:{content:{'application/json':{schema:{type:'object',properties,required},example:{id:'PRIVATE_EXAMPLE'}}}}}
});

function run(before,after,...options) {
    const dir=fs.mkdtempSync(path.join(tmpdir(),'ndct-diff-'));
    const files=[];
    try {
        const args=[before,after].map((doc,i)=>{
            if(typeof doc==='string') return doc;
            const file=path.join(dir,'PRIVATE_'+i+'.json');
            fs.writeFileSync(file,Buffer.isBuffer(doc)?doc:JSON.stringify(doc));
            files.push(file);
            return file;
        });
        const result=spawnSync(process.execPath,[cli,...args,...options],{encoding:'utf8',timeout:8000});
        assert.doesNotMatch(result.stdout+result.stderr,/private|ncm_|bearer|example|Find books|queryTerm/i);
        return result;
    } finally {
        for(const file of files) fs.unlinkSync(file);
        fs.rmdirSync(dir);
    }
}

test('lists identities and changed fields only, with stable sorting and an optional CI exit',()=>{
    const before=spec({'/books':{get:op(),post:op()},'/v1':{get:op()}});
    const after=spec({'/v2':{get:op()},'/authors':{get:op()},'/books':{
        get:op('New private title',{id:field('string')},['id'],[{in:'query',name:'queryTerm',schema:field('string')}]),
        delete:op()
    }});
    const report=run(before,after);
    assert.equal(report.status,0);
    assert.equal(report.stderr,'');
    assert.deepEqual(JSON.parse(report.stdout),{
        added:[{method:'DELETE',route:'/books'},{method:'GET',route:'/authors'},{method:'GET',route:'/v2'}],
        changed:[{method:'GET',route:'/books',fields:['purpose','parameters','returns']}],
        removed:[{method:'GET',route:'/v1'},{method:'POST',route:'/books'}]
    });
    const guarded=run(before,after,ci);
    assert.equal(guarded.status,2);
    assert.equal(guarded.stdout,report.stdout);
    assert.equal(run(spec({}),after,ci).status,0);
    assert.equal(run(before,spec({}),ci).status,2);
});

test('field order, examples and metadata do not affect CI, required fields do',()=>{
    const before=spec({'/books':{get:op('Find books',{a:field('string'),b:field('integer')},['b'])}});
    const after=spec({'/books':{get:op('Find books',{b:field('integer'),a:field('string')},['b'])}});
    after.info={version:'9.0.0'};
    const schema=after.paths['/books'].get.responses[200].content['application/json'].schema;
    schema.properties.b.example='PRIVATE_EXTRA';
    const same=run(before,after,ci);
    assert.equal(same.status,0);
    assert.deepEqual(JSON.parse(same.stdout),{added:[],changed:[],removed:[]});
    schema.required.push('a');
    const changed=run(before,after,ci);
    assert.equal(changed.status,2);
    assert.deepEqual(JSON.parse(changed.stdout).changed,[{method:'GET',route:'/books',fields:['returns']}]);
});

test('unsupported, sensitive and malformed input fails without partial diffs or raw paths',()=>{
    const valid=spec({'/books':{get:op()}});
    const ref=spec({'/books':{get:op('Find books',{id:{$ref:'https://private.invalid/never-request'}})}});
    const hidden=spec({'/books':{get:op('Bearer PRIVATE_TITLE')},'/ncm_abcdef':{post:op()}});
    for(const args of [[valid,ref],[ref,valid],[hidden,valid],[valid,Buffer.from('{PRIVATE_')],
        [valid,'https://private.invalid/spec'],[valid,'\\\\PRIVATE_HOST\\spec'],[valid,valid,'--PRIVATE_OPTION'],
        [valid,Buffer.alloc(8*1024*1024+1)],[valid,valid,ci,ci]]) {
        const reply=run(...args);
        assert.equal(reply.status,1);
        assert.equal(reply.stdout,'');
        assert.match(reply.stderr,/No comparison produced/);
    }
});
