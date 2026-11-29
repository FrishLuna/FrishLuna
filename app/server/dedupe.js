/* 多账号同群入站去重：只丢弃「同一个 QQ 进程」重复上报的同一条消息。
 * 关键：去重键必须含来源账号（__pid / __selfId），否则两个号收到同一条
 * 命令时，后到的那份会被误判成重复丢弃，变成「只有一个号回」。 */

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
  return `${group ? 'g' : 'p'}:${src}:${peer}:${who}:${text}`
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
