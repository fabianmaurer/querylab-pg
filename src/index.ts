import {id,one,load,labInfo,labPath,check,home,name,hash} from './core.js'
import {create,stop,verify} from './postgres.js'
import {experiment,submit,execute,locked,run} from './jobs.js'
import {compare,directory} from './report.js'
import {existsSync,readdirSync} from 'node:fs'
import {workload} from './workload.js'
export {doctor} from './postgres.js'
export {call,schemas,type Operation} from './api.js'
export {candidateSchema,indexSchema,type Candidate} from './core.js'
export {defaults,type Limits,type Mode} from './stats.js'
export {prepare} from './source.js'
export {compare,proposal} from './report.js'
export async function createLab(lab:string,fixture='tiny',indexed=false){return locked(lab,async()=>{const l=await create(lab,fixture,indexed);return {lab,fixture,indexed,meta:l.meta}})}
export async function stopLab(lab:string){return locked(lab,async()=>{const l=labInfo(lab);check(l.status!=='stopped');stop(l);return {lab,status:l.status}})}
export function cleanupPreview(){if(!existsSync(home+'/labs'))return []
return readdirSync(home+'/labs').filter(f=>f.endsWith('.json')).flatMap(f=>{const l=labInfo(f.slice(0,-5));if(l.status==='stopped')return []
try{verify(l);return [{lab:l.lab,status:l.status,container:l.container,expired:Date.now()-l.created>=86400000}]}catch{return []}})}
export async function recreate(e:string){const m=load(run(e)+'/manifest.json');check(hash(workload)===m.workload,'SOURCE_MISMATCH')
const l=labInfo(m.lab);check(l.created===m.created,'SOURCE_MISMATCH')
if(l.status!=='stopped'){check(Date.now()-l.created>=86400000,'LAB_BUSY');await stopLab(m.lab)}
const fresh=await createLab(m.lab,m.fixture,m.indexed)
check(fresh.meta.source===m.meta.source&&hash(fresh.meta.checks)===hash(m.meta.checks),'SOURCE_MISMATCH')
return experiment(m.lab,m.seed,m.limits,m.weights,m.hidden)}
export async function demo(){
const lab='tiny-'+id()
return locked(lab,async()=>{const l=await create(lab)
try{const {experimentId:e}=experiment(lab);const summary=await execute(await submit(e,one,'smoke'));check('speed' in summary,summary.reasons.join(','))
const path=directory(e,summary.candidateId)+'/trials/0/'
const arms=['A','B'].map(a=>({...load(path+a+'/checks.json').R1_132M,ms:load(path+a+'/metrics.json').groups.R1.mean}))
return {experimentId:e,arms,decision:compare(e).decision,outcome:summary.outcome,report:run(e)+'/report.md'}}finally{stop(l)}})}
