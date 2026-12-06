// Minimal PostgREST adapter for testing the real handler against real PostgreSQL
// functions in PGlite; no production access or provider credentials.
const {A,B}=require('./runtime.cjs');
const identifier=s=>{if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s))throw Error('Invalid test identifier');return '"'+s+'"'};
function adapter(db){
 return {
 auth:{getUser:async token=>({data:{user:token==='test-session'?{id:A}:null},error:token==='test-session'?null:Error('invalid')}),admin:{getUserById:async id=>({data:{user:[A,B].includes(id)?{id}:null},error:null})}},
 rpc:async(name,args={})=>{try{const result=await db.query(`select ${identifier(name)}(${Object.keys(args).map((k,n)=>identifier(k)+'=> $'+(n+1)).join(',')}) result`,Object.values(args));return {data:result.rows[0]?.result,error:null}}catch(error){return {data:null,error}}},
 from(table){
  let method='select',columns='*',data,filters=[],single=false,maybe=false,returning=false,order=[],limit,conflict;
  const b={
   select(c='*'){columns=c;returning=true;return b},insert(v){method='insert';data=v;return b},upsert(v,opts){method='upsert';data=v;conflict=opts.onConflict;return b},update(v){method='update';data=v;return b},delete(){method='delete';return b},
   eq(k,v){filters.push([k,'=',v]);return b},gt(k,v){filters.push([k,'>',v]);return b},in(k,v){filters.push([k,'in',v]);return b},not(k,op,v){if(op!=='is'||v!==null)throw Error('unsupported');filters.push([k,'is not null']);return b},
   order(k,opts={}){order.push(identifier(k)+(opts.ascending===false?' desc':' asc')+(opts.nullsFirst?' nulls first':''));return b},limit(n){limit=n;return b},single(){single=true;return b},maybeSingle(){single=true;maybe=true;return b},
   async then(resolve,reject){
    try{
     const params=[],param=v=>{params.push(v);return '$'+params.length};
     const selection=columns==='*'?'*':columns.split(',').map(identifier).join(',');
     let sql;
     if(method==='insert'||method==='upsert'){
      const keys=Object.keys(data);sql=`insert into ${identifier(table)} (${keys.map(identifier)}) values (${keys.map(k=>param(data[k]))})`;
      if(method==='upsert')sql+=` on conflict (${conflict.split(',').map(identifier)}) do update set ${keys.map(k=>identifier(k)+'=excluded.'+identifier(k)).join(',')}`;
     } else {
      sql=method==='select'?`select ${selection} from ${identifier(table)}`:method==='delete'?`delete from ${identifier(table)}`:`update ${identifier(table)} set ${Object.keys(data).map(k=>identifier(k)+'='+param(data[k])).join(',')}`;
      if(filters.length)sql+=' where '+filters.map(([k,op,v])=>op==='is not null'?identifier(k)+' is not null':op==='in'?identifier(k)+' in ('+v.map(param).join(',')+')':identifier(k)+op+param(v)).join(' and ');
     }
     if(method==='select') {if(order.length)sql+=' order by '+order.join(',');if(limit)sql+=' limit '+Number(limit)}
     else if(returning)sql+=' returning '+selection;
     const result=await db.query(sql,params);
     if(single&&result.rows.length!==1&&!(maybe&&result.rows.length===0))throw Error('row not found');
     return resolve({data:single?(result.rows[0]||null):result.rows,error:null});
    }catch(error){return resolve({data:null,error})}
   }
  };return b;
 }
 };
}
module.exports={adapter};
