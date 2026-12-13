#!/usr/bin/env node
// Compare the reviewable catalog fields only. No network, Core credentials or writes.
import {extractCatalog} from './extract-openapi.mjs';

function catalog(file,side) {
    const {drafts,skipped}=extractCatalog(file);
    // A skipped endpoint could appear to have been removed or added.
    if (skipped.length) {
        console.error(side+' contains unsupported operations ('+skipped.length+').');
        throw new Error('Incomplete catalog');
    }
    const entries=new Map();
    for(const {method,route,purpose,parameters,returns} of drafts) {
        entries.set(method+' '+route,{method,route,purpose,
            parameters:parameters.split(',').sort().join(','),
            returns:returns.split(',').sort().join(',')});
    }
    return entries;
}

function compare(before,after) {
    const added=[],changed=[],removed=[];
    const keys=new Set([...before.keys(),...after.keys()]);
    for(const key of [...keys].sort()) {
        const left=before.get(key),right=after.get(key);
        const {method,route}=left??right;
        if(!left) added.push({method,route});
        else if(!right) removed.push({method,route});
        else {
            const fields=['purpose','parameters','returns'].filter(field=>left[field]!==right[field]);
            if(fields.length) changed.push({method,route,fields});
        }
    }
    return {added,changed,removed};
}

try {
    const args=process.argv.slice(2);
    const failOnChange=args.includes('--fail-on-change');
    if(failOnChange) args.splice(args.indexOf('--fail-on-change'),1);
    if(args.length!==2 || args.some(arg=>arg.startsWith('--'))) throw new Error('Arguments');
    const result=compare(catalog(args[0],'Baseline'),catalog(args[1],'Candidate'));
    console.log(JSON.stringify(result,null,2));
    if(failOnChange && (result.changed.length || result.removed.length)) process.exitCode=2;
} catch {
    console.error('No comparison produced. Expected two supported local OpenAPI 3 JSON files (up to 8 MiB each) and optional --fail-on-change.');
    process.exitCode=1;
}
