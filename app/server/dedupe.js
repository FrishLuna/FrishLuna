/* 多账号同群入站去重：两个 QQ 进程会各自上报同一条群消息，
 * 文本层按「会话 + 发送者 + 文本 + 时间窗」判重，避免命令回双份。 */

const TTL_MS = 2500
const MAX = 512
const seen = new Map()

function keyOf (ev) {
  const chat = ev && ev.chat
  const group = chat && chat.type === 'group'
  const peer = String((chat && chat.id) || '')
  const who = String((ev && (ev.senderUid || ev.uin)) || '')
  const text = String((ev && ev.text) || '')
  if (!peer || !who || !text) return ''
  return `${group ? 'g' : 'p'}:${peer}:${who}:${text}`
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
