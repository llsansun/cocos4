const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),crypto=require('node:crypto'),os=require('node:os');
const cli=path.resolve(process.env.COCOS_CLI_ROOT||path.resolve(__dirname,'../../../../cocos-cli'));
require(path.join(cli,'node_modules/ts-node')).register({transpileOnly:true,skipProject:true,compilerOptions:{target:'ES2022',module:'CommonJS',moduleResolution:'node'}});
const driver=process.env.COCOS_PLAYTEST_DRIVER||path.join(cli,'src/lib/playtest/browser.ts');
const {verifyGoal}=require(driver);
if(!process.argv[2])throw Error('Usage: node verify.cjs <web root> [engine cc.js] [report dir] [passed|failed]');
const web=path.resolve(process.argv[2]);
const engine=path.resolve(process.argv[3]||path.join(web,'engine/cc.js'));
const output=path.resolve(process.argv[4]||path.join(os.tmpdir(),'cocos-ui-mask-report'));
const expected=process.argv[5]||'passed';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
async function main(){
 const raw=await fs.readFile(process.env.COCOS_PLAYTEST_GOAL||path.join(__dirname,'cli.goal.json')),goal=JSON.parse(raw),build=JSON.parse(await fs.readFile(path.join(web,'build.json')));
 const mime={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.json':'application/json'};
 const server=http.createServer(async(req,res)=>{try{const r=decodeURIComponent(new URL(req.url,'http://local').pathname).replace(/^\//,'')||'index.html',file=r==='engine/cc.js'?engine:path.resolve(web,r);if(file!==engine&&!file.startsWith(web+'/'))throw Error('outside');res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');res.setHeader('Cache-Control','no-store');res.end(await fs.readFile(file));}catch{res.statusCode=404;res.end();}});
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 let report;try{report=await verifyGoal({url:'http://127.0.0.1:'+server.address().port+'/index.html',goal,outputDir:output,expectedBuildId:build.buildId,startupTimeoutMs:30000,stepTimeoutMs:1500});}finally{await new Promise(done=>server.close(done));}
 const actions=report.steps.filter(s=>s.action),maskReceipts=actions.map(s=>({step:s.id,localPoint:s.action.localPoint,resolved:s.action.resolved}));
 const summary={expectedStatus:expected,status:report.status,goalSha256:sha(raw),build:report.build,runId:report.runId,steps:report.steps.map(s=>({id:s.id,status:s.status})),checks:report.steps.reduce((n,s)=>n+s.checks.length,0),diffs:report.diffs,maskReceipts,uiTrace:report.lastObservation?.render.uiTrace,label:report.lastObservation?.scene.byId['path:/Canvas/MaskPanel/ParentLabel']?.components.find(c=>c.type==='cc.Label'),files:{engine:{path:engine,sha256:sha(await fs.readFile(engine))},runtime:{path:path.join(web,'runtime.mjs'),sha256:sha(await fs.readFile(path.join(web,'runtime.mjs')))},driver:{path:driver,sha256:sha(await fs.readFile(driver))}}};
 await fs.writeFile(path.join(output,'summary.json'),JSON.stringify(summary,null,2)+'\n');
 console.log(JSON.stringify({status:summary.status,steps:summary.steps,checks:summary.checks,diffs:summary.diffs,maskReceipts:summary.maskReceipts,uiTraceStatus:summary.uiTrace?.status,label:summary.label}));
 assert.equal(report.status,expected,'expected replay status');assert.equal(actions.length,2,'both physical clicks attempted');
 for(const [index,step] of actions.entries()){assert.equal(step.status,'passed','real input step '+step.id);const checks=step.action.resolved.inputMaskChecks;assert.equal(checks.status,'available');assert.equal(checks.masks.length,1);assert.equal(checks.masks[0].engineInputHit,index===0,'engine mask actual hit '+step.id);}
 if(expected==='passed'){
  const observed=report.lastObservation;
  assert.equal(observed.gameplay.components['path:/Canvas::MaskClickController[2]'].fields.clicks,1);
  const count=observed.events.filter(e=>e.kind==='ui-event'&&e.detail.eventType==='click'&&e.detail.nodeId===goal.steps[1].action.target).length;
  assert.equal(count,1,'exactly one real button action');assert.equal(report.browserErrorCount??0,0);
  const trace=observed.render.uiTrace,labelNode=observed.scene.byId['path:/Canvas/MaskPanel/ParentLabel'],label=labelNode.components.find(c=>c.type==='cc.Label'),mesh=label.meshGeometry;
  assert.equal(trace.frame,observed.frame,'trace and observation share the same completed frame');
  const submission=trace.submissions.find(s=>s.id===mesh.submissionId);
  assert(submission,'label mesh refers to a real submission');
  assert.equal(submission.nodeUuid,labelNode.sourceUuid);assert.equal(submission.componentUuid,label.sourceUuid);
  assert.deepEqual(submission.batchIds,mesh.batchIds);
  for(const id of mesh.batchIds){const batch=trace.batches.find(b=>b.id===id);assert(batch,'referenced batch exists');assert(batch.submissionIds.includes(submission.id));assert.equal(batch.submittedToScene,true);}
 }
}
main().catch(error=>{console.error(error.stack||String(error));process.exitCode=1;});
