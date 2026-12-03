const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
function fixture({failure=false,gate=null,cleanupStall=false}={}){
 const file='src/pages/dashboard/binDetail.tsx',source=fs.readFileSync(file,'utf8'),tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let declaration;
 function visit(n){if(ts.isVariableDeclaration(n)&&n.name.getText(tree)==='handleUpdateItem')declaration=n.getText(tree);ts.forEachChild(n,visit);}visit(tree);
 let busy=false,closed=false,uploads=0;const writes=[],cleanups=[],messages=[];
 const scope={console:{error(){}},itemUpdateLock:{current:false},itemName:'Tool',itemDescription:'Description',itemCuantity:3,itemValue:'25',itemTags:['tool'],itemForSale:true,itemSaleStatus:'for_sale',itemSalePrice:'25',itemSaleUrl:'',effectiveUserId:'owner',currentItem:{id:'item',imageUrl:'old-photo'},selectedImage:'new-photo',selectedFile:{name:'photo.jpg'},
  buildSalePayload:()=>({sale_status:'for_sale',sale_price:'25'}),setIsSavingItem:v=>busy=v,setIsEditItemOpen:v=>closed=!v,setItems(){},resetItemForm(){},t:key=>key,inventoryError:()=> 'error',toast:{error:m=>messages.push(m),success:m=>messages.push(m)},
  uploadInventoryImage:async()=>{uploads++;return 'new-photo';},updateInventoryRecord:async(table,owner,id,data)=>{writes.push({table,owner,id,data});if(gate)await gate;if(failure)throw Error('Rejected');return {id,...data};},removeStoredImage:async url=>{cleanups.push(url);if(cleanupStall)await new Promise(()=>{});},
 };
 const code=ts.transpileModule(`const ${declaration};`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return {scope,writes,cleanups,messages,run:vm.runInNewContext(`${code}\nhandleUpdateItem`,scope),state:()=>({busy,closed,uploads})};
}
test('Web edit guards double submission and saves photo and sale fields together',async()=>{
 let release;const gate=new Promise(r=>release=r),f=fixture({gate});const first=f.run();await new Promise(r=>setImmediate(r));assert.equal(f.state().busy,true);await f.run();release();await first;
 assert.equal(f.writes.length,1);assert.equal(f.writes[0].owner,'owner');assert.equal(f.writes[0].data.sale_status,'for_sale');assert.equal(f.writes[0].data.quantity,'3');assert.equal(f.state().closed,true);assert.equal(f.state().busy,false);
});
test('Rejected web edit preserves previous photo and keeps form open',async()=>{
 const f=fixture({failure:true});await f.run();assert.equal(f.cleanups.length,0);assert.equal(f.state().closed,false);assert.equal(f.state().busy,false);
});
test('A confirmed web edit is not blocked by previous photo cleanup',async()=>{
 const f=fixture({cleanupStall:true});await f.run();assert.equal(f.state().closed,true);assert.equal(f.state().busy,false);assert.deepEqual(f.cleanups,['old-photo']);
});
test('Editing text without replacing a photo neither uploads nor deletes it',async()=>{
 const f=fixture();f.scope.selectedImage='old-photo';f.scope.selectedFile=null;await f.run();assert.equal(f.state().uploads,0);assert.equal(f.cleanups.length,0);assert.equal(f.writes[0].data.imageUrl,undefined);
});
