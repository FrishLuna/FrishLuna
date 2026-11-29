import assert from 'node:assert/strict'
import { isDuplicate, reset } from '../app/server/dedupe.js'

const ev = (text, uin = '123456', gid = '738897007', at = 1795920824000) => ({
  text, uin, senderUid: `u_${uin}`, at,
  chat: { type: 'group', id: gid }
})

reset()
assert.equal(isDuplicate(ev('#fl'), 1795920824000), false, '首条应放行')
assert.equal(isDuplicate(ev('#fl', '123456', '738897007', 1795920824361), 1795920824361), true, '361ms 后同条应丢弃')
assert.equal(isDuplicate(ev('#fl', '999999', '738897007', 1795920824400), 1795920824400), false, '不同发送者应放行')
assert.equal(isDuplicate(ev('#fl', '123456', '999999', 1795920824500), 1795920824500), false, '不同群应放行')
assert.equal(isDuplicate(ev('hello', '123456', '738897007', 1795920824600), 1795920824600), false, '不同文本应放行')
assert.equal(isDuplicate(ev('#fl', '123456', '738897007', 1795920826600), 1795920826600), false, '超过 TTL 应放行')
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
