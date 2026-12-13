#!/usr/bin/env node
// Local, review-only export: node tools/api/extract-openapi.mjs openapi.json 3.0.0 > drafts.json
// Only the six data fields of propose_api_change are generated. Inspect them
// before adding a fresh requestId and checking baseVersion against Core.
import {readFileSync,statSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const methods=new Set(['get','post','put','patch','delete','head','options']);
const sensitive=/nc[mlfi]_|bearer|password|passwd|secret|token|api[_ -]?key|credential|private[_ -]?key|authorization|cookie|密码|密钥|令牌|口令|凭据|[0-9a-f]{24}|\d{8}|[A-Za-z0-9_+-]{40}/iu;
const record=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const check=ok=>{if(!ok) throw new Error('Unsupported input')};
const fieldName=s=>typeof s==='string' && /^[A-Za-z_][a-zA-Z0-9_.-]{0,79}$/.test(s) && !sensitive.test(s);
const formats=new Map([['string:uuid','uuid'],['string:date','date'],['string:date-time','datetime'],
    ['integer:int32','integer'],['integer:int64','integer'],['number:double','number'],['number:float','number']]);

function schema(s) {
    check(record(s) && !['$ref','$dynamicRef','anyOf','oneOf','allOf','not','if','then','else',
        'patternProperties','discriminator','prefixItems','dependentSchemas'].some(k=>k in s));
    check(!s.nullable && !s.readOnly && !s.writeOnly && !s.additionalProperties);
}
function simple(s) {
    schema(s);
    check(['string','integer','number','boolean'].includes(s.type));
    if(s.format===undefined) return s.type;
    check(typeof s.format==='string');
    const mapped=formats.get(s.type+':'+s.format);
    check(mapped);
    return mapped;
}
function add(fields,name,type,required) {
    check(fieldName(name) && !fields.has(name) && typeof required==='boolean');
    fields.set(name,name+(required?'':'?')+':'+type);
}
function jsonFields(fields,content,required) {
    check(record(content) && Object.keys(content).length===1);
    const media=content['application/json'];
    check(record(media) && !('$ref' in media));
    const body=media.schema;
    schema(body);
    check(body.type==='object' && record(body.properties) && !body.format);
    const names=body.required===undefined?[]:body.required;
    check(Array.isArray(names) && names.every(n=>fieldName(n)&&Object.hasOwn(body.properties,n)));
    const must=new Set(names);
    for(const [name,s] of Object.entries(body.properties)) {
        schema(s);
        if(s.type==='array') {
            check(!s.format);
            simple(s.items);
            add(fields,name,'array',required&&must.has(name));
        } else add(fields,name,simple(s),required&&must.has(name));
    }
}
function describe(fields) {
    const text=Array.from(fields.values()).join(',');
    check(text.length<=1000);
    return text;
}
function draft(route,item,method,op,release) {
    check(methods.has(method) && record(op) && !('$ref' in item) && !('$ref' in op) && !op.deprecated);
    check(route.length<=300 && route.startsWith('/') && !route.includes('..') && !sensitive.test(route));
    const pathFields=new Set();
    for(const part of route==='/'?[]:route.slice(1).split('/')) {
        if(part.startsWith('{') && part.endsWith('}')) {
            const key=part.slice(1,-1);
            check(fieldName(key) && !pathFields.has(key));
            pathFields.add(key);
        } else check(/^[A-Za-z0-9_-]+$/.test(part));
    }
    // No description, operationId, host, vendor extensions, examples or
    // arbitrary values. Summaries are untrusted, short plain titles only.
    const purpose=op.summary;
    check(typeof purpose==='string' && purpose.length<=160 && purpose.trim().length>0 &&
        /^[\p{L}\p{N} _，。·-]+$/u.test(purpose) && !sensitive.test(purpose));
    const inputs=new Map(),outputs=new Map();
    for(const source of [item,op]) {
        if(source.parameters===undefined) continue;
        check(Array.isArray(source.parameters));
        for(const p of source.parameters) {
            check(record(p) && !('$ref' in p) && !('content' in p) && ['path','query'].includes(p.in));
            if(p.in==='path') check(p.required===true && pathFields.delete(p.name));
            add(inputs,p.name,simple(p.schema),p.required===undefined?false:p.required);
        }
    }
    check(pathFields.size===0);
    if(op.requestBody!==undefined) {
        const body=op.requestBody;
        check(['post','put','patch'].includes(method) && record(body) && !('$ref' in body));
        check(body.required===undefined || typeof body.required==='boolean');
        jsonFields(inputs,body.content,body.required===true);
    }
    check(record(op.responses));
    const success=Object.keys(op.responses).filter(k=>/^2(?:\d\d|XX)$/.test(k));
    check(success.length===1 && !success[0].endsWith('XX'));
    const response=op.responses[success[0]];
    check(record(response) && !('$ref' in response));
    if(response.content!==undefined) jsonFields(outputs,response.content,true);
    return {method:method.toUpperCase(),route,purpose:purpose.trim(),release,
        parameters:describe(inputs),returns:describe(outputs)};
}

export function extractCatalog(file,release) {
    check(file && !/^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(file));
    const info=statSync(file);
    check(info.isFile() && info.size<=8*1024*1024);
    const document=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    check(record(document) && typeof document.openapi==='string' && /^3\.[012]\.\d+$/.test(document.openapi)
        && record(document.paths));
    let index=0;
    const drafts=[],skipped=[];
    for(const [route,item] of Object.entries(document.paths)) {
        if(!record(item)||'$ref' in item) {skipped.push(++index);continue}
        for(const [method,op] of Object.entries(item)) {
            if(['summary','description','parameters','servers'].includes(method)||method.startsWith('x-')) continue;
            index++;
            try {drafts.push(draft(route,item,method,op,release))}
            catch {skipped.push(index)}
        }
    }
    return {drafts,skipped};
}
if (import.meta.main ?? (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)) {
    try {
        const [file,release,...extra]=process.argv.slice(2);
        check(!extra.length && typeof release==='string' && /^v?\d+(?:\.\d+){0,3}(?:[-+][a-z0-9][a-z0-9.+-]*)?$/i.test(release)
            && release.length<=80 && !sensitive.test(release));
        const {drafts,skipped}=extractCatalog(file,release);
        for(const number of skipped) console.error(number);
        console.log(JSON.stringify(drafts,null,2));
    } catch {
        console.error('Expected local OpenAPI 3 JSON (up to 8 MiB) and an approved version. No drafts produced.');
        process.exitCode=1;
    }
}
