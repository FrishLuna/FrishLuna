// 行为对齐 OneBot v11 规范
// int32 message_id ↔ 内核 msgId 双向映射。
// 口径：自增、不复用、禁随机数；LRU 4096 双向。
// 持久化（P2）：每次新映射写一行 msgids，重启时从库里恢复最近 4096 条，
// 自增号从库里 MAX(id) 接着发 —— 重启后旧 message_id 依然能撤回/回复。
import * as store from './store.js'

const LIMIT = 4096
/* 内存号段起点：与库自增号段（从 1 起）错开，库暂时写失败时也不会与恢复后的号撞车 */
const MEM_ID_BASE = 1000000000

/** 双向 LRU：正向 id→msgId，反向 msgId→id */
let fwd = new Map()
let rev = new Map()
/** OneBot id → { peer, chatType }：撤回/表情回应要知道「这条消息在哪个会话」 */
let meta = new Map()
let counter = 0
let restored = false
let volatile = false

/** 测试口：纯内存模式，不读不写库（自测不得污染真实映射库） */
export function setVolatile (v = true) {
  volatile = !!v
  if (volatile) restored = true
}

function lruTouch (m, k, v) {
  if (m.has(k)) m.delete(k)
  m.set(k, v)
  while (m.size > LIMIT) {
    const first = m.keys().next().value
    const evicted = m.get(first)
    m.delete(first)
    if (m === fwd) meta.delete(evicted)
  }
}

/** 映射键带账号前缀：不同账号下同名内核 msgId 各自独立，不能互相覆盖会话信息 */
function mkey (kernelMsgId, account) {
  const a = account ? String(account) : ''
  return a ? a + ':' + String(kernelMsgId) : String(kernelMsgId)
}

/** 键 → 纯内核 msgId（剥掉账号前缀） */
function stripKey (key) {
  const i = key.indexOf(':')
  return i > 0 ? key.slice(i + 1) : key
}

/** 一次性把库里的映射灌回内存（懒执行，避免模块加载期就开库） */
function restore () {
  if (restored) return
  restored = true
  if (volatile) return
  try {
    counter = store.maxMsgIdId()
    for (const r of store.recentMsgIds(LIMIT).reverse()) {
      const id = Number(r.id)
      const kid = String(r.kernelId || '')
      if (!id || !kid) continue
      lruTouch(fwd, id, kid)
      lruTouch(rev, kid, id)
      meta.set(kid, { peer: String(r.peer || ''), chatType: Number(r.chatType) || 1, account: String(r.account || '') })
    }
  } catch { /* 库不可用就纯内存跑 */ }
}

/**
 * 内核 msgId（字符串）→ OneBot int32。
 * @param {string|number} kernelMsgId
 * @param {{peer?:string, chatType?:number, account?:string}} [info] 会话信息（撤回/贴表情要用）
 * @returns {number}
 */
export function toOneBotId (kernelMsgId, info) {
  restore()
  const acct = info && info.account ? String(info.account) : ''
  const key = mkey(kernelMsgId, acct)
  if (info && (info.peer || info.chatType || acct)) {
    if (meta.has(key)) meta.delete(key)
    meta.set(key, { peer: String(info.peer || ''), chatType: Number(info.chatType) || 1, account: acct })
    while (meta.size > LIMIT) meta.delete(meta.keys().next().value)
  }
  if (rev.has(key)) {
    const id = rev.get(key)
    lruTouch(fwd, id, key)
    lruTouch(rev, key, id)
    if (meta.has(key)) lruTouch(meta, key, meta.get(key))
    return id
  }
  /* 号由库分配（自增主键），保证重启后不回退、不撞号。
     库写失败时走高位内存号段：不能从 1 往上数 —— 库恢复后下一次成功插入也会发 1，
     两条消息就撞号了，旧 message_id 会指到别人的消息 */
  const dbId = volatile ? 0 : store.putMsgId(key, info && info.peer, info && info.chatType, info && info.account)
  let id = Number(dbId) || 0
  if (!id) {
    if (counter < MEM_ID_BASE) counter = MEM_ID_BASE
    counter += 1
    if (counter > 2147483647) counter = MEM_ID_BASE
    id = counter
  } else if (id > counter) {
    counter = id
  }
  lruTouch(fwd, id, key)
  lruTouch(rev, key, id)
  return id
}

/** 内核 msgId → 已登记的 OneBot id（只查不建；没有返回 null） */
export function fromKernelId (kernelMsgId, account) {
  restore()
  const key = mkey(kernelMsgId, account)
  const id = rev.get(key)
  if (id === undefined) return null
  lruTouch(fwd, id, key)
  lruTouch(rev, key, id)
  return id
}

/**
 * OneBot id → 内核 msgId；不在表内（含重启后且库里也没有）返回 null。
 * @returns {string | null}
 */
export function toKernelId (onebotId) {
  restore()
  const key = Number(onebotId)
  if (!Number.isInteger(key)) return null
  const v = fwd.get(key)
  if (v === undefined) return null
  lruTouch(fwd, key, v)
  lruTouch(rev, v, key)
  if (meta.has(v)) lruTouch(meta, v, meta.get(v))
  return stripKey(v)
}

/** 当前占用条数（自测用） */
export function size () {
  restore()
  return fwd.size
}

/**
 * 这条 OneBot 消息 id 属于哪个会话（撤回/贴表情时补上 peer）。
 * @returns {{peer:string, chatType:number} | null}
 */
export function metaOf (onebotId) {
  restore()
  const key = Number(onebotId)
  if (!Number.isInteger(key)) return null
  const v = fwd.get(key)
  if (v === undefined) return null
  /* 直接用带前缀的原始键取会话信息，不能拿剥过前缀的值去查 */
  return meta.get(v) || null
}

/** 清空内存表（重启语义；仅测试与重置时用，不删库） */
export function reset () {
  fwd = new Map()
  rev = new Map()
  meta = new Map()
  counter = 0
  restored = volatile
}
