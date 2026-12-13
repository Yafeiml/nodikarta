'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes}=require('node:crypto');

test('subject is stable across sessions, separated by account, namespace and channel key', async()=>{
    const {customerHeaders}=await import('../tools/channels/customer.mjs');
    const key=randomBytes(32),subject=(k,c,u)=>customerHeaders(k,c,u)['X-Nodicarta-Customer'];
    const a=subject(key,'tenant/a','customer:31');
    assert.match(a,/^ncu_[A-F0-9]{64}$/);
    assert.ok(a===subject(Buffer.from(key),'tenant/a','customer:31'));
    assert.ok(a!==subject(key,'tenant/b','customer:31'));
    assert.ok(a!==subject(key,'tenant/a','customer:32'));
    assert.ok(a!==subject(key,'tenant/acustomer',':31'));
    assert.ok(a!==subject(randomBytes(32),'tenant/a','customer:31'));
});

test('missing, ambiguous or unstable identity cannot become a shared subject', async()=>{
    const {customerHeaders}=await import('../tools/channels/customer.mjs');
    const key=randomBytes(32);
    for(const invalid of ['',null,{},undefined,[],0,'\n','  ','x\t','a\0','z'.repeat(513),'\uD800']) {
        assert.throws(()=>customerHeaders(key,'desk',invalid));
        assert.throws(()=>customerHeaders(key,invalid,'guest'));
    }
    assert.throws(()=>customerHeaders(randomBytes(31),'desk','guest'));
});
