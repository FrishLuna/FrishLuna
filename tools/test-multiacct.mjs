import assert from 'node:assert/strict'
import { isDuplicate, reset } from '../app/server/dedupe.js'

/* pid 模拟两个 QQ 进程：68=主号、69=Plus；__pid 是 accounts.js 打的非枚举标记 */
const ev = (text, uin = '123456', gid = '738897007', at = 1795920824000, pid = 68) => ({
  text, uin, senderUid: `u_${uin}`, at, __pid: pid,
  chat: { type: 'group', id: gid }
})

reset()
assert.equal(isDuplicate(ev('#fl'), 1795920824000), false, '主号首条应放行')
assert.equal(isDuplicate(ev('#fl', '123456', '738897007', 1795920824361), 1795920824361), true, '同账号 361ms 后同条应丢弃')
assert.equal(isDuplicate(ev('#fl', '123456', '738897007', 1795920824400, 69), 1795920824400), false, '★另一账号同条必须放行（两号都要回）')
assert.equal(isDuplicate(ev('#fl', '999999', '738897007', 1795920824400), 1795920824400), false, '不同发送者应放行')
assert.equal(isDuplicate(ev('#fl', '123456', '999999', 1795920824500), 1795920824500), false, '不同群应放行')
assert.equal(isDuplicate(ev('hello', '123456', '738897007', 1795920824600), 1795920824600), false, '不同文本应放行')
assert.equal(isDuplicate(ev('#fl', '123456', '738897007', 1795920826600), 1795920826600), false, '超过 TTL 应放行')
assert.equal(isDuplicate(ev('#fl', '123456', '738897007', 1795920826700, 69), 1795920826700), true, 'Plus 账号自己重复的那份仍要丢弃')
/* msgId 参与去重：同 msgId 仍拦，合法连发相同文本（不同 msgId）放行 */
const evMid = (mid, ms) => ({ text: '哈哈', uin: '123456', senderUid: 'u_123456', at: ms, __pid: 68, msgId: mid, chat: { type: 'group', id: '738897007' } })
assert.equal(isDuplicate(evMid('m_aaa', 1795920830000), 1795920830000), false, '带 msgId 首条放行')
assert.equal(isDuplicate(evMid('m_aaa', 1795920830100), 1795920830100), true, '同 msgId 重复上报仍丢弃')
assert.equal(isDuplicate(evMid('m_bbb', 1795920830200), 1795920830200), false, '连发相同文本不同 msgId 放行')
/* 混合链路：真管道带 msgId+msgSeq，伪内核回灌只带 msgSeq —— 同一条消息两份都得拦 */
const evFull = (mid, seq, ms) => ({ text: '行吗', uin: '1000000001', senderUid: 'u_1000000001', at: ms, __pid: 68, msgId: mid, msgSeq: seq, chat: { type: 'group', id: '738897007' } })
const evSeqOnly = (seq, ms) => ({ text: '行吗', uin: '1000000001', senderUid: 'u_1000000001', at: ms, __pid: 68, msgSeq: seq, chat: { type: 'group', id: '738897007' } })
assert.equal(isDuplicate(evFull('m_eee', 88, 1795920840000), 1795920840000), false, '混合场景真管道首份放行')
assert.equal(isDuplicate(evSeqOnly(88, 1795920840100), 1795920840100), true, '★只有 msgSeq 的回灌重复必须拦截')
assert.equal(isDuplicate(evFull('m_fff', 89, 1795920840200), 1795920840200), false, '另一条真消息（不同 seq）仍放行')
assert.equal(isDuplicate(evFull('m_eee', 88, 1795920840300), 1795920840300), true, '真管道自身的重复仍拦截')
console.log('dedupe OK')

// getSelfIdFor: 指名账号必须返回该账号 uin，不是全局单值
const { pool } = await import('../app/server/accounts.js')
const kernel = await import('../app/server/kernel.js')
kernel.setSelfId(2181445109)
pool.ensure(68)
pool.ensure(69)
pool.setIdentity(68, 2181445109, 'ChengMax')
pool.setIdentity(69, 3998783585, 'ChengPlus')
assert.equal(kernel.getSelfId(), 2181445109, '全局仍是主号')
assert.equal(kernel.getSelfIdFor('3998783585'), 3998783585, '按 uin 查应返回 Plus')
assert.equal(kernel.getSelfIdFor('69'), 3998783585, '按 pid 查应返回 Plus')
assert.equal(kernel.getSelfIdFor('2181445109'), 2181445109, '按 uin 查主号')
assert.equal(kernel.getSelfIdFor('999'), 2181445109, '查不到退回全局')
console.log('getSelfIdFor OK')
process.exit(0)
