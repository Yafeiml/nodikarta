'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {tmpdir}=require('node:os');
const {spawnSync}=require('node:child_process');
const cli=path.resolve(__dirname,'../tools/api/extract-openapi.mjs');

function run(input,version='3.0.0') {
    const dir=fs.mkdtempSync(path.join(tmpdir(),'nodicarta-api-'));
    const file=path.join(dir,'private-source.json');
    try {
        fs.writeFileSync(file,typeof input==='string'?input:JSON.stringify(input));
        return spawnSync(process.execPath,[cli,file,version],{encoding:'utf8',timeout:8000});
    } finally {
        fs.unlinkSync(file);
        fs.rmdirSync(dir);
    }
}
const json=(properties,required=[])=>({'application/json':{
    schema:{type:'object',properties,required},example:{value:'PRIVATE_SAMPLE'}}});
const ok={description:'PRIVATE_DESCRIPTION',headers:{'PRIVATE_HEADER':{}},
    content:json({id:{type:'string',format:'uuid'},active:{type:'boolean'}},['id'])};

test('review-only GET and JSON POST map fields without copying other data',()=>{
    const doc={openapi:'3.1.0',servers:[{url:'https://private.invalid'}],paths:{
        '/api/books/{bookId}':{parameters:[{name:'bookId',in:'path',required:true,schema:{type:'integer',format:'int64'}}],
            get:{summary:'查看图书',description:'PRIVATE_DESCRIPTION',responses:{200:ok},
                parameters:[{name:'published',in:'query',schema:{type:'string',format:'date'}}]}},
        '/api/books':{post:{summary:'Create book','x-codeSamples':['PRIVATE_CODE'],
            requestBody:{required:true,content:json({title:{type:'string',example:'PRIVATE_VALUE'},
                tags:{type:'array',items:{type:'string'}},createdAt:{type:'string',format:'date-time'}},['title'])},
            responses:{201:ok,400:{description:'PRIVATE_ERROR'}}}},
        '/ready':{head:{summary:'Health check',responses:{204:{description:'No content'}}}}
    }};
    const result=run(doc);
    assert.equal(result.status,0);
    assert.equal(result.stderr,'');
    assert.deepEqual(JSON.parse(result.stdout),[
        {method:'GET',route:'/api/books/{bookId}',purpose:'查看图书',release:'3.0.0',
            parameters:'bookId:integer,published?:date',returns:'id:uuid,active?:boolean'},
        {method:'POST',route:'/api/books',purpose:'Create book',release:'3.0.0',
            parameters:'title:string,tags?:array,createdAt?:datetime',returns:'id:uuid,active?:boolean'},
        {method:'HEAD',route:'/ready',purpose:'Health check',release:'3.0.0',parameters:'',returns:''}
    ]);
});

test('unsupported operations produce only their ordinal and never echo raw content',()=>{
    const good={summary:'Book info',responses:{200:ok}};
    const bad=(schema)=>({...good,responses:{200:{content:json({id:schema})}}});
    const result=run({openapi:'3.0.3',paths:{
        '/private':{get:{...good,summary:'Bearer confidential-value'}},
        '/api/../private':{get:good},
        '/path?key=private':{get:good},
        '/header':{get:{...good,parameters:[{in:'header',name:'Private',schema:{type:'string'}}]}},
        '/external':{get:bad({$ref:'https://private.invalid/never-load'})},
        '/local':{get:bad({$ref:'file:///private.json'})},
        '/unsupported':{get:bad({type:'string',format:'unknown'})},
        '/composed':{get:bad({type:'number',anyOf:[{}]})},
        '/key':{get:{...good,summary:'ncm_0123456789abcdef'}},
        '/missing/{id}':{get:good},
        '/code':{get:{...good,summary:'return private();'}},
        '/api/secret':{get:good},
        '/bad':{get:bad({type:'object',properties:{private:{type:'string'}}})},
        '/hidden':{get:{...good,responses:{200:{content:json({api_key:{type:'string'}})}}}},
        '/ok':{get:good}
    }},'v1.2.3-rc.1');
    assert.equal(result.status,0);
    assert.deepEqual(result.stderr.trim().split(/\s+/),Array.from({length:14},(_,i)=>String(i+1)));
    const [draft,...extra]=JSON.parse(result.stdout);
    assert.equal(extra.length,0);
    assert.equal(draft.route,'/ok');
    assert.equal(draft.release,'v1.2.3-rc.1');
    assert.doesNotMatch(result.stdout,/private|secret|api_key|confidential/i);
});

test('invalid documents and version strings fail with a generic diagnostic',()=>{
    for(const [input,version] of [['{bad-private'],[{openapi:'2.0.0',paths:{}}],[{openapi:'3.1.0',paths:{}},'private!']]) {
        const result=run(input,version);
        assert.equal(result.status,1);
        assert.equal(result.stdout,'');
        assert.doesNotMatch(result.stderr,/private|source\.json/i);
    }
});
