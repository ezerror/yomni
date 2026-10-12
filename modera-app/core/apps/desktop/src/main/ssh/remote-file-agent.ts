/** Runs in one SSH exec channel. No daemon, installation or files on the server. */
export const remoteFileAgent = String.raw`
const fs = require('node:fs/promises');
const readline = require('node:readline');
const handles = new Map();
let nextHandle = 1;
function decode(value) {
  if (value && typeof value.$buffer === 'string') return Buffer.from(value.$buffer, 'base64');
  if (Array.isArray(value)) return value.map(decode);
  return value;
}
function encode(value) {
  if (Buffer.isBuffer(value)) return {$buffer: value.toString('base64')};
  if (value && typeof value.isFile === 'function') {
    const fields = {...value};
    for (const name of ['isFile','isDirectory','isSymbolicLink','isBlockDevice','isCharacterDevice','isFIFO','isSocket']) fields[name] = value[name]();
    return {$stat: fields};
  }
  if (Array.isArray(value)) return value.map(encode);
  return value;
}
const allowed = new Set(['access','chmod','copyFile','lstat','stat','mkdir','mkdtemp','readdir','readFile','readlink','realpath','rename','rm','rmdir','unlink','link','writeFile','appendFile']);
const lines = readline.createInterface({input: process.stdin});
lines.on('line', async line => {
  let request;
  try {
    if (line.length > 48 * 1024 * 1024) throw new Error('File request exceeds limit');
    request = JSON.parse(line);
    const args = request.args.map(decode);
    let value;
    if (request.operation === 'open') {
      if (handles.size >= 256) throw new Error('Remote file handle limit reached');
      const handle = await fs.open(...args);
      const id = nextHandle++;
      handles.set(id, handle);
      value = {$handle:id};
    } else if (request.operation.startsWith('handle:')) {
      const [id, ...values] = args;
      const handle = handles.get(id);
      if (!handle) throw new Error('File handle unavailable');
      const method = request.operation.slice(7);
      if (method === 'read') {
        const [length, position] = values;
        if (!Number.isSafeInteger(length) || length < 0 || length > 32 * 1024 * 1024) throw new Error('Invalid read size');
        const buffer = Buffer.alloc(length);
        const result = await handle.read(buffer, 0, length, position);
        value = {$buffer:buffer.subarray(0, result.bytesRead).toString('base64')};
      } else if (['stat','writeFile','chmod','sync','close','readFile','write','truncate'].includes(method)) {
        value = await handle[method](...values);
        if (method === 'close') handles.delete(id);
      } else throw new Error('Unsupported file handle operation');
    } else {
      if (!allowed.has(request.operation)) throw new Error('Unsupported file operation');
      value = await fs[request.operation](...args);
    }
    process.stdout.write(JSON.stringify({id:request.id, value:encode(value)})+'\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({id:request?.id, error:{message:error.message, code:error.code}})+'\n');
  }
});
lines.on('close', async () => { for (const handle of handles.values()) await handle.close().catch(()=>{}); process.exit(0); });
process.stdout.write(JSON.stringify({ready:true, platform:process.platform, nodeVersion:process.versions.node, home:require('node:os').homedir()})+'\n');
`;
