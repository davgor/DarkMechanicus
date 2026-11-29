/**
 * A small ZIP reader and writer on node:zlib, for the Antics art originals archive (docs/antics/art-originals.md).
 * Development-time only. The reader takes stored and deflated entries; the writer stores every entry (PNGs are already
 * compressed) with a fixed timestamp, in the order given, so the same files always give the same archive bytes.
 */
import { crc32, inflateRawSync } from 'node:zlib'

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
/** 1980-01-01 00:00, the earliest DOS date: archive bytes never depend on the clock. */
const DOS_TIME = 0
const DOS_DATE = (0 << 9) | (1 << 5) | 1
const UTF8_FLAG = 0x0800

/** The offset of the end-of-central-directory record (the last 22 bytes plus at most a 64 KiB comment). */
function endRecord(buf) {
  for (let pos = buf.length - 22; pos >= Math.max(0, buf.length - 22 - 0xffff); pos--) {
    if (buf.readUInt32LE(pos) === END) return pos
  }
  throw new Error('not a ZIP archive (no end of central directory)')
}

/** One entry's bytes, from its local header at `offset`: stored or deflated, CRC-checked. */
function entryData(buf, { name, method, crc, size, offset }) {
  if (buf.readUInt32LE(offset) !== LOCAL) throw new Error(`corrupt ZIP local header for ${name}`)
  const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28)
  const body = buf.subarray(start, start + size)
  if (method !== 0 && method !== 8) throw new Error(`${name}: unsupported ZIP compression method ${method}`)
  const data = method === 0 ? Buffer.from(body) : inflateRawSync(body)
  if (crc32(data) !== crc) throw new Error(`${name}: CRC mismatch in the ZIP archive`)
  return data
}

/** Reads every file entry of a ZIP archive: a Map of entry name to its bytes. Directory entries are skipped. */
export function readZip(buf) {
  const end = endRecord(buf)
  const count = buf.readUInt16LE(end + 10)
  let pos = buf.readUInt32LE(end + 16)
  const entries = new Map()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(pos) !== CENTRAL) throw new Error('corrupt ZIP central directory')
    const nameLength = buf.readUInt16LE(pos + 28)
    const entry = {
      name: buf.toString('utf8', pos + 46, pos + 46 + nameLength), method: buf.readUInt16LE(pos + 10),
      crc: buf.readUInt32LE(pos + 16), size: buf.readUInt32LE(pos + 20), offset: buf.readUInt32LE(pos + 42)
    }
    pos += 46 + nameLength + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32)
    if (!entry.name.endsWith('/')) entries.set(entry.name, entryData(buf, entry))
  }
  return entries
}

/** A stored (uncompressed) ZIP of `files`, an array of [name, bytes] written in that order. */
export function writeZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, data] of files) {
    const nameBytes = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(LOCAL, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(UTF8_FLAG, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(CENTRAL, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(UTF8_FLAG, 8)
    central.writeUInt16LE(DOS_TIME, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data)
    centrals.push(central, nameBytes)
    offset += 30 + nameBytes.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(END, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}
