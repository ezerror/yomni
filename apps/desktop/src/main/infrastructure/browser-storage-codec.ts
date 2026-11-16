/** Structured-clone values cross the migration page without JSON flattening or reserved user keys. */
export const browserStorageCodec = String.raw`
const pack = async root => {
  const nodes = [], seen = new Map();
  const encode = async value => {
    if (value && typeof value === 'object' && seen.has(value)) return seen.get(value);
    const id = nodes.length; nodes.push(null);
    if (value && typeof value === 'object') seen.set(value,id);
    let node;
    if (typeof value === 'bigint') node={t:'bigint',v:String(value)};
    else if (typeof value === 'number') node={t:'number',v:String(value)};
    else if (!value || typeof value !== 'object') node={t:'value',v:value};
    else if (value instanceof File) node={t:'file',bytes:Array.from(new Uint8Array(await value.arrayBuffer())),name:value.name,mime:value.type,modified:value.lastModified};
    else if (value instanceof Blob) node={t:'blob',bytes:Array.from(new Uint8Array(await value.arrayBuffer())),mime:value.type};
    else if (value instanceof Date) node={t:'date',v:String(value.getTime())};
    else if (value instanceof RegExp) node={t:'regexp',source:value.source,flags:value.flags};
    else if (value instanceof ArrayBuffer) node={t:'buffer',bytes:Array.from(new Uint8Array(value))};
    else if (ArrayBuffer.isView(value)) node={t:'view',kind:value.constructor.name,buffer:await encode(value.buffer),offset:value.byteOffset,length:value instanceof DataView?value.byteLength:value.length};
    else if (value instanceof Map) node={t:'map',entries:await Promise.all(Array.from(value,async ([k,v])=>[await encode(k),await encode(v)]))};
    else if (value instanceof Set) node={t:'set',entries:await Promise.all(Array.from(value,encode))};
    else if (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) node={t:Array.isArray(value)?'array':'object',length:value.length,entries:await Promise.all(Object.keys(value).map(async key=>[key,await encode(value[key])]))};
    else throw new Error('Unsupported stored value; the original browser profile is preserved');
    nodes[id]=node;return id;
  };
  return {root:await encode(root),nodes};
};
const unpack = graph => {
  const values = graph.nodes.map(n=>{
    switch(n.t){
      case 'value':return n.v;case 'number':return Number(n.v);case 'bigint':return BigInt(n.v);
      case 'date':return new Date(Number(n.v));case 'regexp':return new RegExp(n.source,n.flags);
      case 'blob':return new Blob([new Uint8Array(n.bytes)],{type:n.mime});
      case 'file':return new File([new Uint8Array(n.bytes)],n.name,{type:n.mime,lastModified:n.modified});
      case 'buffer':return new Uint8Array(n.bytes).buffer;
      case 'map':return new Map();case 'set':return new Set();case 'array':return new Array(n.length);case 'object':return {};
    }
  });
  graph.nodes.forEach((n,i)=>{if(n.t==='view')values[i]=new globalThis[n.kind](values[n.buffer],n.offset,n.length);});
  graph.nodes.forEach((n,i)=>{
    if(n.t==='map')n.entries.forEach(([k,v])=>values[i].set(values[k],values[v]));
    if(n.t==='set')n.entries.forEach(v=>values[i].add(values[v]));
    if(n.t==='object'||n.t==='array')n.entries.forEach(([k,v])=>Object.defineProperty(values[i],k,{value:values[v],enumerable:true,writable:true,configurable:true}));
  });
  return values[graph.root];
};
`;
