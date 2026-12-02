/* 多账号同群入站去重：只丢弃「同一个 QQ 进程」重复上报的同一条消息。
 * 关键：去重键必须含来源账号（__pid / __selfId），否则两个号收到同一条
 * 命令时，后到的那份会被误判成重复丢弃，变成「只有一个号回」。
 * 事件带 msgId 时键里带上：同一条消息的重复上报 msgId 必相同，仍会被拦；
 * 用户连发的相同文本是不同 msgId，不再被误杀。
 * 混合形态（真管道带 msgId、伪内核回灌只有 msgSeq）：带 msgId 的那份
 * 同时登记纯文本键，缺 msgId 的重复上报由文本键兜住。 */

const TTL_MS = 2500
const MAX = 512
const seen = new Map()

function partsOf (ev) {
  const chat = ev && ev.chat
  const group = chat && chat.type === 'group'
  const peer = String((chat && chat.id) || '')
  const who = String((ev && (ev.senderUid || ev.uin)) || '')
  const text = String((ev && ev.text) || '')
  /* 来源账号：优先 pid（启动即稳定），其次认主后的 uin */
  const src = String((ev && (ev.__pid || ev.__selfId)) || '')
  if (!peer || !who || !text) return null
  const mid = String((ev && ev.msgId) || '')
  const seq = String((ev && ev.msgSeq) || '')
  return { base: `${group ? 'g' : 'p'}:${src}:${peer}:${who}`, mid, seq, text }
}

/** 同一条消息在 TTL 内重复出现 → 返回 true 表示应丢弃。 */
export function isDuplicate (ev, now = Date.now()) {
  const p = partsOf(ev)
  if (!p) return false
  /* 带消息标识按 mid → seq 顺序查，都未中才放行；
     不查文本键，否则连发相同文本（不同 msgId）会被误杀 */
  const keys = []
  if (p.mid) keys.push(`${p.base}:${p.mid}:${p.text}`)
  if (p.seq) keys.push(`${p.base}#${p.seq}:${p.text}`)
  for (const k of keys) {
    const last = seen.get(k) || 0
    if (now - last < TTL_MS) return true
  }
  if (!keys.length) {
    const k = `${p.base}:${p.text}`
    const last = seen.get(k) || 0
    if (now - last < TTL_MS) return true
    seen.set(k, now)
  } else {
    /* 首份顺带登记文本键：另一条链路连 msgSeq 都丢时由它兜住 */
    const k = `${p.base}:${p.text}`
    if (!seen.has(k)) seen.set(k, now)
    for (const k2 of keys) seen.set(k2, now)
  }
  if (seen.size > MAX) {
    for (const [key, t] of seen) if (now - t >= TTL_MS) seen.delete(key)
    if (seen.size > MAX) seen.clear()
  }
  return false
}

export function reset () { seen.clear() }
