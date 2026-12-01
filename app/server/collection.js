import * as kernel from './kernel.js'
import * as flash from './flash.js'

/* 收藏（微云 collector.fcg）。不是 OIDB：自定义二进制信封 = 16 字节头 + head protobuf + body protobuf。
   信封头：magic(4) + version(2) + totalLen(4,BE) + bodyLen(4,BE) + reserved(2)。
   timeStamp 是 uint64 全 1（翻页游标起点），必须 BigInt varint —— Number 会丢精度。 */

const MAGIC = Buffer.from([0x20, 0x13, 0x03, 0x29])
const VERSION = Buffer.from([0x00, 0x01])
const ENDPOINT = 'https://collector.weiyun.com/collector.fcg'
const HOST = 'collector.weiyun.com'
const OPERATION_ID = 20000
const TICKET_TYPE = 27
const APP_ID = 5004
const PAGE_SIZE = 50
const MAX_COUNT = 500
const MAX_PAGES = 40
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const INITIAL_TIMESTAMP = 0xffffffffffffffffn
const CLIENT_VERSION = 0x6105f5e164fn

/* BigInt varint：timeStamp/clientVersion 双向都用 BigInt，避免 Number 精度截断 */
function viBig (n) {
  let v = BigInt(n)
  if (v < 0n) v = 0n
  const out = []
  while (v >= 128n) { out.push(Number(v & 0x7fn) + 128); v >>= 7n }
  out.push(Number(v))
  return out
}
function tagBig (f, w) { return viBig(BigInt(f) * 8n + BigInt(w)) }

function pvBig (out, f, n, force) {
  const v = BigInt(n == null ? 0 : n)
  if (!force && v === 0n) return
  out.push(...tagBig(f, 0), ...viBig(v))
}
function pbBig (out, f, bytes, force) {
  if (bytes == null) return
  if (bytes.length === 0 && !force) return
  out.push(...tagBig(f, 2), ...viBig(BigInt(bytes.length)))
  for (let i = 0; i < bytes.length; i += 1) out.push(bytes[i])
}
function psBig (out, f, s, force) {
  if (s == null || (s === '' && !force)) return
  pbBig(out, f, Buffer.from(String(s), 'utf8'), true)
}

/* 请求头：{1:uin, 2:sequence, 3:commandType=1, 4:operationId, 5:clientVersion, 6:platform=4,
   7:ticketType, 10:reserved=0, 11:ticket(pskey), 14:8, 15:9} */
export function collectionHeadHex ({ uin, sequence = 1, pskey }) {
  const out = []
  pvBig(out, 1, BigInt(uin || 0), true)
  pvBig(out, 2, sequence, true)
  pvBig(out, 3, 1, true)
  pvBig(out, 4, OPERATION_ID, true)
  pvBig(out, 5, CLIENT_VERSION, true)
  pvBig(out, 6, 4, true)
  pvBig(out, 7, TICKET_TYPE, true)
  pvBig(out, 10, 0, true)
  psBig(out, 11, pskey, true)
  pvBig(out, 14, 8, true)
  pvBig(out, 15, 9, true)
  return Buffer.from(out).toString('hex')
}

/* 请求体：{1:operation{ 20000:getCollectionList{1:0,2:0,3:0,4:timeStamp,5:orderType=2,
   6:groupId=0,7:count,8:searchDown=1,9:0} }} */
export function collectionBodyHex ({ timeStamp = INITIAL_TIMESTAMP, count = PAGE_SIZE } = {}) {
  const req = []
  pvBig(req, 1, 0, true)
  pvBig(req, 2, 0, true)
  pvBig(req, 3, 0, true)
  pvBig(req, 4, BigInt(timeStamp), true)
  pvBig(req, 5, 2, true)
  pvBig(req, 6, 0n, true)
  pvBig(req, 7, count, true)
  pvBig(req, 8, 1, true)
  pvBig(req, 9, 0, true)
  const op = []
  pbBig(op, OPERATION_ID, Buffer.from(req), true)
  const body = []
  pbBig(body, 1, Buffer.from(op), true)
  return Buffer.from(body).toString('hex')
}

/* 信封：16 字节头 + head + body，total/bodyLen 大端 */
export function collectionEnvelopeHex (headHex, bodyHex) {
  const head = Buffer.from(String(headHex || ''), 'hex')
  const body = Buffer.from(String(bodyHex || ''), 'hex')
  const total = 16 + head.length + body.length
  const out = Buffer.allocUnsafe(total)
  MAGIC.copy(out, 0)
  VERSION.copy(out, 4)
  out.writeUInt32BE(total, 6)
  out.writeUInt32BE(body.length, 10)
  out.writeUInt16BE(0, 14)
  head.copy(out, 16)
  body.copy(out, 16 + head.length)
  return out
}

/* 解析响应信封：校验 magic/version/长度，拆 head（标识区）与 body（尾部 bodyLen 字节） */
export function decodeCollectionEnvelope (buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || [])
  if (b.length <= 16) throw new Error('收藏响应过短')
  if (!b.subarray(0, 4).equals(MAGIC)) throw new Error('收藏响应标识不符')
  if (!b.subarray(4, 6).equals(VERSION)) throw new Error('收藏响应版本不支持')
  const total = b.readUInt32BE(6)
  if (total !== b.length) throw new Error(`收藏响应长度不符：${total} != ${b.length}`)
  const bodyLen = b.readUInt32BE(10)
  if (bodyLen === 0 || bodyLen >= total - 16) throw new Error('收藏响应主体长度非法')
  const bodyOffset = total - bodyLen
  return {
    head: flash.rd(b.subarray(16, bodyOffset)),
    body: flash.rd(b.subarray(bodyOffset))
  }
}

/* 单条收藏 → 扁平字段（summary 只取文本摘要，够展示） */
export function mapCollectionItem (d) {
  const authorBuf = d.f(4)
  const a = authorBuf ? flash.rd(authorBuf) : null
  const sumBuf = d.f(15)
  const s = sumBuf ? flash.rd(sumBuf) : null
  const textBuf = s ? s.f(1) : null
  const text = textBuf ? flash.rd(textBuf) : null
  return {
    cid: d.str(1),
    type: d.num(2),
    status: d.num(3),
    author: {
      type: a ? a.num(1) : 0,
      num_id: a ? String(a.f(2) ?? 0n) : '0',
      str_id: a ? a.str(3) : '',
      group_id: a ? String(a.f(4) ?? 0n) : '0',
      group_name: a ? a.str(5) : '',
      uid: a ? a.str(6) : ''
    },
    bid: d.num(5),
    category: d.num(8),
    create_time: String(d.f(9) ?? 0n),
    collect_time: String(d.f(10) ?? 0n),
    modify_time: String(d.f(11) ?? 0n),
    sequence: String(d.f(12) ?? 0n),
    share_url: d.str(18),
    custom_group_id: d.num(20),
    summary: text ? { text: text.str(1), truncated: text.num(2) === 1 } : null
  }
}

async function weiyunPskey () {
  const r = await kernel.call('get_pskey', { domains: ['weiyun.com'] }, 15000)
  if (!r.ok) throw new Error(`取 pskey 失败：${r.err || r.msg}`)
  const d = typeof r.ret === 'string' ? JSON.parse(r.ret) : r.ret
  const items = (d && (d.items || d.list)) || []
  const hit = items.find((x) => x.domain === 'weiyun.com') || items[0]
  const pskey = String((hit && hit.pskey) || '')
  if (!pskey) throw new Error('未取得 weiyun.com 的 p_skey（登录态可能刚失效，稍后再试）')
  return { pskey, uin: String(kernel.getSelfId() || '') }
}

async function postBinary (headers, body) {
  const res = await fetch(ENDPOINT, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`收藏服务返回 ${res.status}`)
  const ab = await res.arrayBuffer()
  if (ab.byteLength > MAX_RESPONSE_BYTES) throw new Error('收藏响应过大')
  return Buffer.from(ab)
}

/* 读取收藏列表：按 timeStamp 游标翻页直到凑够 count 或到底 */
export async function listCollection ({ category = 0, count = PAGE_SIZE } = {}) {
  const { pskey, uin } = await weiyunPskey()
  if (!uin) throw new Error('本号 uin 还没探到（QQ 刚启动时请稍候）')
  const target = Math.min(Math.max(1, numOr(count, PAGE_SIZE)), MAX_COUNT)
  const wantCategory = Math.max(0, numOr(category, 0))
  const headers = {
    'Content-Type': 'application/octet-stream',
    Cookie: `uin=${uin};vt=${TICKET_TYPE};vi=${pskey};appid=${APP_ID}`,
    Host: HOST,
    Range: 'bytes=0-'
  }
  const items = []
  const seen = new Set()
  let timeStamp = INITIAL_TIMESTAMP
  let sequence = 1
  let hasMore = true
  let pages = 0
  while (items.length < target && hasMore && pages < MAX_PAGES) {
    pages += 1
    const envelope = collectionEnvelopeHex(
      collectionHeadHex({ uin, sequence, pskey }),
      collectionBodyHex({ timeStamp, count: PAGE_SIZE })
    )
    const { head, body } = decodeCollectionEnvelope(await postBinary(headers, envelope))
    const retCode = head.num(101)
    if (retCode) throw new Error(`收藏服务错误 ${retCode}：${head.str(102) || head.str(103)}`)
    const opBuf = body.f(2)
    if (!opBuf) throw new Error('收藏响应缺少 operation')
    const pageBuf = flash.rd(opBuf).f(OPERATION_ID)
    if (!pageBuf) throw new Error('收藏响应缺少 getCollectionList')
    const page = flash.rd(pageBuf)
    hasMore = page.num(3) === 0
    /* 游标必须由整页（过滤前）推进：带 category 过滤时整页不匹配若不推进，
       下一页拿回同一批数据 → 去重全跳过 → 空转到 MAX_PAGES。 */
    let nextTs = null
    for (const raw of page.all(1)) {
      const item = mapCollectionItem(flash.rd(raw))
      if (!item.cid) continue
      const isNew = !seen.has(item.cid)
      if (isNew) seen.add(item.cid)
      const mt = BigInt(item.modify_time || 0)
      if (nextTs === null || mt < nextTs) nextTs = mt
      if (!isNew) continue
      if (wantCategory && item.category !== wantCategory) continue
      items.push(item)
    }
    if (nextTs !== null && nextTs > 0n) timeStamp = nextTs
    sequence += 1
    if (items.length >= target) break
  }
  return { collection_list: items.slice(0, target), has_more: hasMore, total: items.length }
}

function numOr (v, dflt) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : dflt
}
