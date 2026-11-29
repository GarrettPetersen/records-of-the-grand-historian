import assert from 'node:assert/strict';

const stringify=value=>JSON.stringify(value);
const tables={
 units:row=>[row.book,row.chapter,row.id].join(':'),
 people:row=>row.localId,
 candidateDossiers:row=>row.id
};
export function pack(parts) {
 const known={};
 const shared={};
 for(const [field,key] of Object.entries(tables)){
   const seen=new Map();
   for(const part of parts){
     const used=new Set();
     for(const item of part[field]){
       const id=key(item);
       assert(typeof id==='string'&&id.length&&!used.has(id),'Duplicate or missing scope row: '+field+' '+id);
       used.add(id);
       const prev=seen.get(id);
       if(prev){
         assert.equal(stringify(item),stringify(prev.item),'Different versions of shared evidence: '+field+' '+id);
         prev.count++;
       }else seen.set(id,{item,count:1});
     }
   }
   known[field]=seen;
   shared[field]=Object.fromEntries([...seen].filter(([,entry])=>entry.count>1).map(([id,{item}])=>[id,item]));
 }
 const projected=parts.map(part=>Object.fromEntries(Object.entries(part).map(([field,value])=>{
   if(!Object.hasOwn(tables,field)) return [field,value];
   return [field,value.map(item=>{
     const id=tables[field](item);
     return known[field].get(id).count>1?id:item;
   })];
 })));
 return {shared,parts:projected};
}
export function replay(object){
 return object.parts.map(part=>Object.fromEntries(Object.entries(part).map(([field,value])=>{
   if(!Object.hasOwn(tables,field)) return [field,value];
   return [field,value.map(item=>{
     if(typeof item!=='string') return item;
     assert(Object.hasOwn(object.shared[field],item),'Missing shared evidence key: '+item);
     return object.shared[field][item];
   })];
 })));
}
