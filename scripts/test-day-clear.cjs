const assert=require("node:assert/strict");
const db=require("mongoose");
const auth=require.resolve("../src/lib/api/auth.ts");
let role="READ_ONLY";
require.cache[auth]={loaded:true,exports:{
  requireApiSession:async()=>({session:{role,userId:"fixture"}}),
  sessionCanAccessLocation:()=>true,
  forbiddenResponse:()=>new Response(null,{status:403})
}};
global.mongooseCache={connection:{connection:{transaction:async fn=>fn({})}}};
const {POST}=require("../src/app/api/schedule/day/route.ts");
const filter={date:"2026-10-08",locationId:"01234567890123456789abcd"};
const call=(action,revision)=>POST(new Request("http://test/",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...filter,action,revision})}));
let writes=0;
db.models.Location.exists=async()=>true;
const records=[{_id:"1",locked:true}];
for(const name of ["ScheduleAssignment","UnplacedAssignment"]){
  const model=db.models[name];
  model.find=q=>{assert.equal(q.locationId,filter.locationId);assert.equal(q.date,filter.date);return {sort(){return this},session(){return this},lean:async()=>name==="ScheduleAssignment"?records:[]}};
  model.updateMany=model.deleteMany=async q=>{assert.equal(q.locationId,filter.locationId);assert.equal(q.date,filter.date);writes++};
}
db.models.AuditLog.create=async ([row])=>{assert.equal(row.before.assignments.length,2);writes++};
(async()=>{
 assert.equal((await call("delete")).status,403);
 role="ADMIN";
 const first=await (await call("preview")).json();
 assert.equal(first.protectedCount,1);
 records.push({_id:"2"});
 assert.equal((await call("delete",first.revision)).status,409);
 assert.equal(writes,0);
 const fresh=await (await call("preview")).json();
 assert.equal((await call("delete",fresh.revision)).status,200);
 assert.equal(writes,3);
 console.log("Day clear scope, read-only, stale confirmation and audit checks passed.");
})().catch(error=>{console.error(error);process.exitCode=1});
