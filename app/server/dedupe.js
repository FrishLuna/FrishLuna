/* 多账号同群入站去重：只丢弃「同一个 QQ 进程」重复上报的同一条消息。
 * 关键：去重键必须含来源账号（__pid / __selfId），否则两个号收到同一条
 * 命令时，后到的那份会被误判成重复丢弃，变成「只有一个号回」。
 * 事件带 msgId 时键里带上：同一条消息的重复上报 msgId 必相同，仍会被拦；
 * 用户连发的相同文本是不同 msgId，不再被误杀。 */

const TTL_MS = 2500
const MAX = 512
const seen = new Map()

function keyOf (ev) {
  const chat = ev && ev.chat
  const group = chat && chat.type === 'group'
  const peer = String((chat && chat.id) || '')
  const who = String((ev && (ev.senderUid || ev.uin)) || '')
  const text = String((ev && ev.text) || '')
  /* 来源账号：优先 pid（启动即稳定），其次认主后的 uin */
  const src = String((ev && (ev.__pid || ev.__selfId)) || '')
  if (!peer || !who || !text) return ''
  /* 带 msgId 就按消息去重：同条重复上报 msgId 相同照样拦，
     合法的连发相同文本（哈哈 ×2）msgId 不同不误杀 */
  const mid = String((ev && (ev.msgId || ev.msgSeq)) || '')
  return `${group ? 'g' : 'p'}:${src}:${peer}:${who}:${mid ? mid + ':' : ''}${text}`
}

/** 同一条消息在 TTL 内重复出现 → 返回 true 表示应丢弃。 */
export function isDuplicate (ev, now = Date.now()) {
  const k = keyOf(ev)
  if (!k) return false
  const last = seen.get(k) || 0
  if (now - last < TTL_MS) return true
  seen.set(k, now)
  if (seen.size > MAX) {
    for (const [key, t] of seen) if (now - t >= TTL_MS) seen.delete(key)
    if (seen.size > MAX) seen.clear()
  }
  return false
}

export function reset () { seen.clear() }
