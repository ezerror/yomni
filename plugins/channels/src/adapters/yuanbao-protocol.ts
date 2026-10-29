import { createHash, createHmac } from "node:crypto";

// ConnMsg/TIM wire schema and signatures adapted from MIT octop-gateway 1.0.0.
export type YuanbaoJson = Record<string, unknown>;
export interface YuanbaoHead {
  type: number;
  command: string;
  sequence: number;
  id: string;
  module: string;
  ack: boolean;
  status: number;
}
export const yuanbaoObject = (value: unknown): YuanbaoJson =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as YuanbaoJson)
    : {};
export const yuanbaoString = (value: unknown): string =>
  value == null ? "" : String(value);

export function yuanbaoVarint(value: number | bigint): Buffer {
  let remaining = BigInt.asUintN(64, BigInt(value));
  const bytes: number[] = [];
  do {
    const part = Number(remaining & 127n);
    remaining >>= 7n;
    bytes.push(part | (remaining ? 128 : 0));
  } while (remaining);
  return Buffer.from(bytes);
}

export function yuanbaoField(
  number: number,
  value: number | bigint | string | Uint8Array,
): Buffer {
  if (typeof value === "number" || typeof value === "bigint")
    return Buffer.concat([yuanbaoVarint(number * 8), yuanbaoVarint(value)]);
  const bytes =
    typeof value === "string" ? Buffer.from(value) : Buffer.from(value);
  return Buffer.concat([
    yuanbaoVarint(number * 8 + 2),
    yuanbaoVarint(bytes.length),
    bytes,
  ]);
}

export function yuanbaoFields(
  bytes: Uint8Array,
): Map<number, Array<Buffer | bigint>> {
  const data = Buffer.from(bytes);
  let offset = 0;
  const read = (): bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (offset >= data.length) throw new Error("Truncated Yuanbao frame.");
      const byte = data[offset++];
      if (shift === 63n && byte > 1) throw new Error("Invalid Yuanbao varint.");
      value |= BigInt(byte & 127) << shift;
      if (!(byte & 128)) return value;
    }
    throw new Error("Invalid Yuanbao varint.");
  };
  const result = new Map<number, Array<Buffer | bigint>>();
  while (offset < data.length) {
    const tag = read();
    const number = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (!number) throw new Error("Invalid Yuanbao field.");
    let value: Buffer | bigint;
    if (wire === 0) value = read();
    else if (wire === 2 || wire === 1 || wire === 5) {
      const length = wire === 2 ? Number(read()) : wire === 1 ? 8 : 4;
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > data.length - offset
      )
        throw new Error("Truncated Yuanbao field.");
      value = data.subarray(offset, offset + length);
      offset += length;
    } else throw new Error("Unsupported Yuanbao wire type.");
    const values = result.get(number) || [];
    values.push(value);
    result.set(number, values);
  }
  return result;
}

export function yuanbaoBytes(
  fields: Map<number, Array<Buffer | bigint>>,
  number: number,
): Buffer {
  const value = fields.get(number)?.[0];
  return Buffer.isBuffer(value) ? value : Buffer.alloc(0);
}
export function yuanbaoNumber(
  fields: Map<number, Array<Buffer | bigint>>,
  number: number,
): number {
  const value = fields.get(number)?.[0];
  return typeof value === "bigint" ? Number(value) : 0;
}
export function yuanbaoFrame(
  head: Partial<YuanbaoHead>,
  data: Uint8Array = Buffer.alloc(0),
): Buffer {
  const encoded = Buffer.concat([
    head.type ? yuanbaoField(1, head.type) : Buffer.alloc(0),
    yuanbaoField(2, head.command || ""),
    yuanbaoField(3, head.sequence || 0),
    yuanbaoField(4, head.id || ""),
    yuanbaoField(5, head.module || ""),
    ...(head.ack ? [yuanbaoField(6, 1)] : []),
  ]);
  return Buffer.concat([
    yuanbaoField(1, encoded),
    ...(data.length ? [yuanbaoField(2, data)] : []),
  ]);
}

export function decodeYuanbaoFrame(bytes: Uint8Array): {
  head: YuanbaoHead;
  data: Buffer;
} {
  const fields = yuanbaoFields(bytes);
  const head = yuanbaoFields(yuanbaoBytes(fields, 1));
  return {
    head: {
      type: yuanbaoNumber(head, 1),
      command: yuanbaoBytes(head, 2).toString(),
      sequence: yuanbaoNumber(head, 3),
      id: yuanbaoBytes(head, 4).toString(),
      module: yuanbaoBytes(head, 5).toString(),
      ack: !!yuanbaoNumber(head, 6),
      status: yuanbaoNumber(head, 10),
    },
    data: yuanbaoBytes(fields, 2),
  };
}

export function yuanbaoStatus(bytes: Uint8Array): number {
  return yuanbaoNumber(yuanbaoFields(bytes), 1);
}

export function yuanbaoAuth(
  bot: string,
  source: string,
  token: string,
  route = "",
  operationSystem: string = process.platform,
): Buffer {
  const auth = Buffer.concat([
    yuanbaoField(1, bot),
    yuanbaoField(2, source),
    yuanbaoField(3, token),
  ]);
  const device = Buffer.concat([
    yuanbaoField(1, "1.0.0"),
    yuanbaoField(2, operationSystem),
    yuanbaoField(10, "17"),
    yuanbaoField(24, "1.0.0"),
  ]);
  return Buffer.concat([
    yuanbaoField(1, "ybBot"),
    yuanbaoField(2, auth),
    yuanbaoField(3, device),
    ...(route ? [yuanbaoField(5, route)] : []),
  ]);
}

function messageContent(content: YuanbaoJson): Buffer {
  const fields: Buffer[] = [];
  for (const [number, key] of [
    [1, "text"],
    [2, "uuid"],
    [4, "data"],
    [5, "desc"],
    [6, "ext"],
    [7, "sound"],
    [10, "url"],
    [12, "file_name"],
  ] as const)
    if (content[key])
      fields.push(yuanbaoField(number, yuanbaoString(content[key])));
  for (const [number, key] of [
    [3, "image_format"],
    [9, "index"],
    [11, "file_size"],
  ] as const)
    if (content[key]) fields.push(yuanbaoField(number, Number(content[key])));
  for (const raw of Array.isArray(content.image_info_array)
    ? content.image_info_array
    : []) {
    const image = yuanbaoObject(raw);
    const parts: Buffer[] = [];
    for (const [number, key] of [
      [1, "type"],
      [2, "size"],
      [3, "width"],
      [4, "height"],
    ] as const)
      if (image[key]) parts.push(yuanbaoField(number, Number(image[key])));
    if (image.url) parts.push(yuanbaoField(5, yuanbaoString(image.url)));
    fields.push(yuanbaoField(8, Buffer.concat(parts)));
  }
  for (const [key, value] of Object.entries(yuanbaoObject(content.ext_map)))
    fields.push(
      yuanbaoField(
        999,
        Buffer.concat([
          yuanbaoField(1, key),
          yuanbaoField(2, yuanbaoString(value)),
        ]),
      ),
    );
  return Buffer.concat(fields);
}

export function yuanbaoMessagePayload(options: {
  id: string;
  from: string;
  to: string;
  group: boolean;
  body: YuanbaoJson[];
  ref?: string;
  privateGroup?: string;
}): Buffer {
  const fields = [
    yuanbaoField(1, options.id),
    yuanbaoField(2, options.to),
    yuanbaoField(3, options.from),
  ];
  for (const element of options.body)
    fields.push(
      yuanbaoField(
        options.group ? 6 : 5,
        Buffer.concat([
          yuanbaoField(1, yuanbaoString(element.msg_type)),
          yuanbaoField(2, messageContent(yuanbaoObject(element.msg_content))),
        ]),
      ),
    );
  if (options.group && options.ref) fields.push(yuanbaoField(7, options.ref));
  if (!options.group && options.privateGroup)
    fields.push(yuanbaoField(6, options.privateGroup));
  return Buffer.concat(fields);
}

export function yuanbaoHeartbeat(
  from: string,
  to: string,
  group: boolean,
  finished = false,
  now = Date.now(),
): Buffer {
  return Buffer.concat(
    group
      ? [
          yuanbaoField(1, from),
          yuanbaoField(2, ""),
          yuanbaoField(3, to),
          yuanbaoField(4, now),
          yuanbaoField(5, finished ? 2 : 1),
        ]
      : [
          yuanbaoField(1, from),
          yuanbaoField(2, to),
          yuanbaoField(3, finished ? 2 : 1),
        ],
  );
}

export function yuanbaoSignature(
  secret: string,
  nonce: string,
  timestamp: string,
  key: string,
): string {
  return createHmac("sha256", secret)
    .update(nonce + timestamp + key + secret)
    .digest("hex");
}

const encode = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (value) => `%${value.charCodeAt(0).toString(16).toUpperCase()}`,
  );
export function yuanbaoCosSignature(
  method: string,
  path: string,
  headers: Record<string, string>,
  secretId: string,
  secretKey: string,
  start: number,
  expires: number,
): string {
  const time = `${start};${start + expires}`;
  const signKey = createHmac("sha1", secretKey).update(time).digest("hex");
  const sorted = Object.entries(headers)
    .map(([key, value]) => [key.toLowerCase(), encode(value)])
    .sort(([a], [b]) => a.localeCompare(b));
  const keys = sorted.map(([key]) => key).join(";");
  const canonical = `${method.toLowerCase()}\n${path}\n\n${sorted.map(([key, value]) => `${key}=${value}`).join("&")}\n`;
  const toSign = `sha1\n${time}\n${createHash("sha1").update(canonical).digest("hex")}\n`;
  return `q-sign-algorithm=sha1&q-ak=${secretId}&q-sign-time=${time}&q-key-time=${time}&q-header-list=${keys}&q-url-param-list=&q-signature=${createHmac("sha1", signKey).update(toSign).digest("hex")}`;
}

export function yuanbaoImageSize(bytes: Uint8Array): {
  width: number;
  height: number;
} {
  const data = Buffer.from(bytes);
  if (
    data.length >= 24 &&
    data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  )
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (
    data.length >= 10 &&
    ["GIF87a", "GIF89a"].includes(data.subarray(0, 6).toString())
  )
    return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  if (data.length >= 4 && data[0] === 255 && data[1] === 216) {
    for (let offset = 2; offset + 9 < data.length; ) {
      if (data[offset] !== 255) {
        offset++;
        continue;
      }
      if ([192, 194].includes(data[offset + 1]))
        return {
          width: data.readUInt16BE(offset + 7),
          height: data.readUInt16BE(offset + 5),
        };
      const length = data.readUInt16BE(offset + 2);
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  if (
    data.length >= 30 &&
    data.subarray(0, 4).toString() === "RIFF" &&
    data.subarray(8, 12).toString() === "WEBP"
  ) {
    const type = data.subarray(12, 16).toString();
    if (type === "VP8 ")
      return {
        width: data.readUInt16LE(26) & 16383,
        height: data.readUInt16LE(28) & 16383,
      };
    if (type === "VP8X")
      return {
        width: data.readUIntLE(24, 3) + 1,
        height: data.readUIntLE(27, 3) + 1,
      };
    if (type === "VP8L" && data[20] === 47) {
      const bits = data.readUInt32LE(21);
      return { width: (bits & 16383) + 1, height: ((bits >>> 14) & 16383) + 1 };
    }
  }
  return { width: 0, height: 0 };
}
