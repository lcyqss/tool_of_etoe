/**
 * 把 dist 打包成 Android 端可热更新的「版本化界面包」：
 *   dist/web-bundle/bundle.zip     （所有静态文件，不含 web-bundle 自身）
 *   dist/web-bundle/manifest.json  （版本、zip 校验和、文件清单校验和）
 *
 * 放在 /web-bundle/ 而不是 /download/：宿主 Caddy 的 /download/* 指向 APK 目录，
 * /web-bundle/* 会直接由 web 容器提供，部署时只需重建 web 容器。
 * 纯 Node 实现 zip（deflate），不引入额外依赖，Docker/Alpine 构建也能直接跑。
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(scriptDir, "../dist");
const outDir = path.join(distDir, "web-bundle");

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function listFiles(dir, prefix = "") {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    const st = statSync(full);
    if (st.isDirectory()) {
      if (prefix === "" && name === "web-bundle") continue; // 输出目录自身不进包，避免递归
      out.push(...listFiles(full, rel));
    } else if (st.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
  const year = Math.max(1980, d.getFullYear());
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const date = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

/** 创建 store 或 deflate 压缩的 zip Buffer */
function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const now = new Date();
  const { time, date } = dosDateTime(now);

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

if (!statSync(distDir, { throwIfNoEntry: false })?.isDirectory()) {
  throw new Error(`dist 不存在：${distDir}，请先 vite build`);
}

const files = listFiles(distDir);
if (!files.includes("index.html")) throw new Error("dist 缺少 index.html");
const entries = files.map((name) => ({ name, data: readFileSync(path.join(distDir, name)) }));

// 版本号由全部文件内容决定：内容没变版本就不变，客户端可据此跳过重复下载
const versionHash = createHash("sha256");
for (const e of entries) versionHash.update(`${e.name}:${sha256(e.data)}\n`);
const version = versionHash.digest("hex").slice(0, 16);

const zip = createZip(entries);
const manifest = {
  schema: 1,
  version,
  zipUrl: "/web-bundle/bundle.zip",
  sha256: sha256(zip),
  size: zip.length,
  builtAt: new Date().toISOString(),
  files: Object.fromEntries(entries.map((e) => [e.name, { size: e.data.length, sha256: sha256(e.data) }])),
};

mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, "bundle.zip"), zip);
writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`web-bundle ${version}: ${entries.length} files, zip ${zip.length} bytes`);
