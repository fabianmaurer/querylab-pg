import {validate,edges} from './rewrite.js'
import {existsSync,readdirSync,mkdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {arch,platform} from 'node:os'
import {id,hash,load,save,labInfo,home,name,cap,check,candidateSchema,sql,type Candidate} from './core.js'
import {schedule,score,defaults,limitsSchema,modeSchema,type Mode,type Metrics} from './stats.js'
import {image,verify,using,type Lab} from './postgres.js'
import {arm,ids} from './measure.js'
import {workload,shares,type Case} from './workload.js'
export const run=(e:string)=>'runs/'+name.parse(e),jobPath=(j:string)=>home+'/jobs/'+name.parse(j)+'.json'
export function alive(pid:number){try{process.kill(pid,0);return true}catch{return false}}
export async function locked<T>(lab:string,fn:()=>Promise<T>){const path=home+'/'+name.parse(lab)+'.lock';mkdirSync(home,{recursive:true})
if(existsSync(path)&&!alive(Number(load(path))))unlinkSync(path)
try{writeFileSync(path,String(process.pid),{flag:'wx'})}catch{throw Error('LAB_BUSY')}
try{return await fn()}finally{unlinkSync(path)}}
export function ready(lab:string):Lab{const l=labInfo(lab);check(l.status==='ready'&&Date.now()-l.created<86400000,'LAB_EXPIRED');verify(l);return l}
export function experiment(lab:string,seed=42,limits=defaults,weights=shares,hidden:Case[]=[]){
const l=ready(lab),experimentId=id(),dir=run(experimentId)
const manifest={version:1,tool:'0.1.0',lab,created:l.created,fixture:l.fixture,indexed:l.indexed,meta:l.meta,seed,limits:limitsSchema.parse(limits),weights,hidden,cap,image,arch:arch(),os:platform(),node:process.version,cpu:2,memory:3*2**30,workload:hash(workload),sql:hash(sql)}
save(dir+'/manifest.json',manifest);save(dir+'/workload.json',workload);mkdirSync(dir+'/candidates');return {experimentId,baseline:hash(manifest),remaining:cap.candidates}}
export async function submit(experimentId:string,input:unknown,mode:Mode){
const dir=run(experimentId),m=load(dir+'/manifest.json'),l=ready(m.lab),spec=candidateSchema.parse(input)
modeSchema.parse(mode);await validate(spec)
check(l.created===m.created&&hash(l.meta)===hash(m.meta)&&m.workload===hash(workload)&&hash(cap)===hash(m.cap)&&m.node===process.version&&m.image===image,'SOURCE_MISMATCH')
check((mode==='smoke')===(l.fixture!=='tlc-2024-01'),'INVALID_SPEC fixture mode')
check(spec.indexes.length<=m.limits.maxIndexes,'BUDGET')
spec.indexes.sort((a,b)=>hash(a).localeCompare(hash(b)))
const prior=readdirSync(dir+'/candidates').map(k=>load(dir+'/candidates/'+k+'/job.json'))
const fingerprint=hash(spec),old=prior.find(p=>p.fingerprint===fingerprint&&p.mode===mode)
if(old&&['smoke','scout'].includes(mode))return {...old,duplicate:true}
check(new Set([...prior.map(p=>p.fingerprint),fingerprint]).size<=cap.candidates,'BUDGET')
const jobId=id(),candidateId=id(),path=dir+'/candidates/'+candidateId
const job={jobId,experimentId,candidateId,mode,fingerprint,manifest:hash(m),state:'queued',started:Date.now(),pid:process.pid}
save(path+'/spec.json',spec);save(path+'/job.json',job);save(jobPath(jobId),job);return job}
export const empty:Candidate={indexes:[],rewrites:{}}
export async function execute(job:any){
const {experimentId:e,candidateId,jobId,mode}=job,dir=run(e),path=dir+'/candidates/'+candidateId,m=load(dir+'/manifest.json'),spec:Candidate=load(path+'/spec.json')
const phase=(state:string,detail={})=>{Object.assign(job,{state,elapsedMs:Date.now()-job.started,...detail});save(jobPath(jobId),job)}
function guard(){check(!existsSync(jobPath(jobId)+'.cancel'),'CANCELLED');check(Date.now()-job.started<cap.wall,'TIMEOUT')}
let watchdog:ReturnType<typeof setInterval>|undefined
try{
phase('preparing');const l=ready(m.lab);guard()
check(hash(m)===job.manifest&&hash(spec)===job.fingerprint,'SOURCE_MISMATCH')
watchdog=setInterval(()=>{
try{guard()}catch{
void using(l,'postgres',async c=>{await c.query("SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname='trial' AND state='active'")}).catch(()=>{})
}},500)
const plans=schedule(m.seed,mode,m.hidden.length?m.hidden:undefined)
const keys=await ids(l);save(path+'/schedule.json',{plans,keys});save(dir+'/schedule.json',{latest:candidateId,plans})
phase('validating');await validate(spec);await edges(l,spec,path)
const pairs:Record<string,Metrics>[]=[]
for(const [i,p] of plans.entries()){const pair:Record<string,Metrics>={}
for(const label of p.order){guard();phase('measuring',{pair:i+1,arm:label,pairs:plans.length})
pair[label]=await arm(l,path+'/trials/'+i+'/'+label,label,label==='A'?empty:spec,p,keys,guard,m.weights,m.hidden)}
pairs.push(pair)}
guard();const summary={candidateId,mode,...score(pairs,m.limits,m.seed,spec)}
save(path+'/summary.json',summary);phase('complete',{outcome:summary.outcome});return summary
}catch(err:any){let error=String(err.message);if(err.code==='57014')error='TIMEOUT';try{guard()}catch(x:any){error=x.message}
if(!/^(CASE_MISMATCH|CANCELLED|BUDGET|TIMEOUT|SOURCE_MISMATCH|CLEANUP_PENDING|LAB_EXPIRED|UNSUPPORTED_SQL)/.test(error))error='FAILED '+(err.code||'infrastructure')
const summary={candidateId,mode,outcome:error.startsWith('CASE_MISMATCH')?'rejected':'failed',reasons:[error]}
save(path+'/summary.json',summary);phase(error==='CANCELLED'?'cancelled':'failed',{error,outcome:summary.outcome});return summary}finally{clearInterval(watchdog)}}
