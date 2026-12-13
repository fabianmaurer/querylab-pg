import {existsSync,readdirSync} from 'node:fs'
import {check,hash,name,load,save,render,sql,type Candidate} from './core.js'
import {run,jobPath} from './jobs.js'
import {score} from './stats.js'
export function directory(e:string,k:string){return run(e)+'/candidates/'+name.parse(k)}
function summary(e:string,k:string){
const path=directory(e,k),m=load(run(e)+'/manifest.json'),job=load(path+'/job.json'),spec=load(path+'/spec.json')
check(hash(m)===job.manifest&&hash(spec)===job.fingerprint,'SOURCE_MISMATCH')
const stored=load(path+'/summary.json')
if(stored.speed){
const pairs=stored.speed.pairs.map((_:unknown,i:number)=>Object.fromEntries(['A','B'].map(a=>[a,load(path+'/trials/'+i+'/'+a+'/metrics.json')])))
check(hash({...score(pairs,m.limits,m.seed,spec),mode:job.mode,candidateId:k})===hash(stored),'SOURCE_MISMATCH')}
return stored}
export function compare(e:string,selected?:string[]){
const dir=run(e),m=load(dir+'/manifest.json')
const all=readdirSync(dir+'/candidates').filter(k=>existsSync(directory(e,k)+'/summary.json')).map(k=>summary(e,k))
const noise=all.some(r=>r.reasons.includes('NOISY')&&r.speed.pairs.length>=6)
const rows=all.filter(r=>!selected||selected.includes(r.candidateId)).sort((a,b)=>Number(b.outcome==='confirmed')-Number(a.outcome==='confirmed')||(b.speed?.estimate||0)-(a.speed?.estimate||0)||a.added-b.added||a.changes-b.changes||a.candidateId.localeCompare(b.candidateId))
const winner=!noise&&rows.find(r=>r.outcome==='confirmed')
const decision=winner?winner.candidateId:'keep'
const comparison={version:1,experimentId:e,decision,noise,alternatives:['keep',...rows]}
const fmt=(x:any)=>x?x.estimate.toFixed(3)+' ['+x.low.toFixed(3)+', '+x.high.toFixed(3)+']':'—'
if(!selected){
save(dir+'/comparison.json',comparison)
save(dir+'/report.md',['# QueryLab comparison','Recommended option **'+decision+'**.'+(noise?' Noisy unchanged control. Repeat on a quiet host.':''),'Fixture '+m.fixture+', seed '+m.seed+'. Lower latency is better. Ratios show paired geometric means and descriptive 95% intervals.','| Candidate | Mode | Outcome | Read speedup | Write ratio | Added bytes | Reason |','|---|---|---|---|---|---:|---|',...rows.map(r=>['',r.candidateId,r.mode,r.outcome,fmt(r.speed),fmt(r.write),r.added??'—',r.reasons.join(', ')||(decision===r.candidateId?'selected':noise?'noisy control':'ranked lower'),''].join('|')),'','Warm cache, serial pairs on one host. No global cache flush. Six pairs offer limited precision. p95 below 100 samples is exploratory. Results cover these cases only. Writes use a single synchronous client. Check raw timings and plans before deployment. Index builds may block writes. Review locks, storage, rollback and deployment strategy separately.','## Reproduce','From the repository root with this active lab, create a fresh experiment with the same limits and seed. Replace EXP with its ID.','~~~sh','node dist/cli.js experiment create --lab '+m.lab+' --workload mixed --seed '+m.seed+' --limits '+dir+'/limits.json',...rows.map(r=>'node dist/cli.js candidate run --experiment EXP --mode '+r.mode+' --file '+directory(e,r.candidateId)+'/spec.json'),'~~~',...rows.flatMap(r=>['## '+r.candidateId,'| Query or case | Baseline ms | Candidate ms | Change ms |','|---|---:|---:|---:|',...Object.entries(r.queries||{}).map(([k,v]:[string,any])=>'|'+k+'|'+[v.baselineMs,v.candidateMs,v.deltaMs].map(x=>x.toFixed(3)).join('|')+'|'),''])].join('\n'))
save(dir+'/limits.json',m.limits)}
return comparison}
export function proposal(e:string,k:string){
const path=directory(e,k),r=summary(e,k),spec:Candidate=load(path+'/spec.json'),dir=run(e)+'/proposal/'+k
check(r.speed&&['confirmed','provisional','inconclusive'].includes(r.outcome),'INVALID_SPEC cannot export failed or rejected candidate')
const status=compare(e).decision===k?'confirmed':'UNCONFIRMED',header='-- REVIEW ONLY '+status+'. Index builds may block writes. Review deployment and locks.\n'
save(dir+'/forward.sql',header+spec.indexes.map(i=>render(i).sql).join('\n'))
save(dir+'/rollback.sql',header+spec.indexes.map(i=>'DROP INDEX "bench"."'+render(i).n+'";').reverse().join('\n'))
for(const [q,text] of Object.entries(spec.rewrites)){save(dir+'/'+q+'.original.sql',sql[q]);save(dir+'/'+q+'.replacement.sql',text)}
return {status,artifacts:readdirSync(dir).map(f=>dir+'/'+f)}}
export function planSummary(doc:any){let scans:any[]=[]
function walk(p:any){scans.push({node:p['Node Type'],index:p['Index Name'],rows:p['Actual Rows'],estimate:p['Plan Rows'],error:p['Actual Rows']-p['Plan Rows'],hits:p['Shared Hit Blocks'],reads:p['Shared Read Blocks'],spill:p['Temp Written Blocks']});p.Plans?.forEach(walk)}
walk(doc.Plan);return {scans:scans.slice(0,12),planningMs:doc['Planning Time'],executionMs:doc['Execution Time']}}
