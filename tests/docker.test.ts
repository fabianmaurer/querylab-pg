import {test,expect} from 'vitest'
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
const cli=resolve(process.env.PACKED||'dist/cli.js')
const cwd=mkdtempSync(join(tmpdir(),'QueryLab spaces '))
const run=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[cli,...args],{cwd,encoding:'utf8'}))
const example=(n:string)=>JSON.parse(readFileSync('examples/'+n+'.json','utf8'))
test('disposable tiny demo',()=>{let r=run('demo','--fixture','tiny');expect(r.arms[0].count).toBe(50);expect(r.arms[1].digest).toBe(r.arms[0].digest);expect(run('cleanup')).toEqual([])},120000)
test('official client, negative controls, fresh trials, reconnect, CLI parity and proposal',async()=>{
const labId='space',args=[cli,'mcp','--lab',labId]
run('lab','create','--fixture','tiny','--name',labId,'--indexed')
let client:Client
async function open(){client=new Client({name:'e2e',version:'1'});await client.connect(new StdioClientTransport({command:process.execPath,args,cwd}));expect((await client.listTools()).tools.length).toBeGreaterThanOrEqual(8)}
const send=async(name:string,args:any)=>client.callTool({name,arguments:args})
async function ok(name:string,args:any){const r=await send(name,args);expect(r.isError,JSON.stringify(r.content)).toBeFalsy();expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(8192);return r.structuredContent as any}
async function wait(jobId:string){for(let i=0;i<500;i++){let j=await ok('get_job',{jobId});if(['complete','failed','cancelled','interrupted'].includes(j.state))return j;await delay(100)}throw Error('poll timeout')}
try{
await open()
expect((await ok('inspect_lab',{labId})).indexes).toHaveLength(2)
expect((await send('inspect_lab',{labId,unexpected:true})).isError).toBeTruthy()
const {experimentId}=await ok('create_experiment',{labId,workloadId:'mixed',seed:42})
const enqueue=(candidate:any)=>ok('submit_candidate',{experimentId,candidate,mode:'smoke'})
const item=example('candidate'),x=item.indexes[0]
for(const candidate of [{...item,indexes:[x,x,x]},{...item,indexes:[{...x,keys:[...x.keys,x.keys[0]]}]},...['select pg_sleep(1)','select * from pg_catalog.pg_class','select 1; select 2','with t as (delete from bench.trips returning *) select * from t','select id into foo from bench.trips','select * from bench.trips for update',example('date').rewrites.R3.replace('$2','1')].map(R3=>({indexes:[],rewrites:{R3}}))]){
expect((await send('submit_candidate',{experimentId,candidate,mode:'smoke'})).isError).toBeTruthy()}
const bad=await enqueue(example('wrong'))
expect((await wait(bad.jobId)).error).toMatch(/CASE_MISMATCH edge/)
const cancel=await enqueue(example('both'))
await ok('cancel_job',{jobId:cancel.jobId})
expect((await wait(cancel.jobId)).state).toBe('cancelled')
let last
for(const n of ['empty','cover','arrivals','settlement','date','candidate']){
const job=await enqueue(example(n));last=await wait(job.jobId);expect(last.state,JSON.stringify(last)).toBe('complete')}
expect((await enqueue(item)).jobId).toBe(last.jobId)
await client!.close();await open()
expect((await ok('get_job',{jobId:last.jobId})).outcome).toBe(last.outcome)
const comparison=run('compare','--experiment',experimentId,'--json')
const r=await ok('compare_candidates',{experimentId,candidateIds:[last.candidateId]})
expect(r.decision).toBe(comparison.decision)
expect(comparison.alternatives.find((a:any)=>a.changes===0).added).toBe(0)
const accepted=comparison.alternatives.find((a:any)=>a.changes&&a.outcome==='provisional')||comparison.alternatives.find((a:any)=>a.changes===0)
const proposal=await ok('export_proposal',{experimentId,candidateId:accepted.candidateId})
expect(proposal.status).toBe('UNCONFIRMED');expect(existsSync(join(cwd,proposal.artifacts[0]))).toBe(true)
expect((await ok('inspect_workload',{labId,experimentId,candidateId:last.candidateId,caseId:'R1_132M'})).diagnostics.A.R1_132M.plan.scans.length).toBeGreaterThan(0)
}finally{await client!?.close();run('lab','stop','--name',labId)}
},300000)
