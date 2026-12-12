/* 群公告：走网页接口 web.qun.qq.com（读列表 / 删一条）。
   登录态复用 qzone 那套（ptlogin2 跳 qun 域 + OIDB 按域补 p_skey），bkn 按网页口径 djb2(5381)。
   权限：普通成员即可读（实测 8 个成员群都能拿到 feeds，不只 inst）；不在群里回 ec=13。
   响应里的 role 是网页口径（1=成员、2=群主、3=管理员），与内核 0xFE7_3 的 1=群主、2=管理员不是一套，别混用。
   read_only 实测在成员与管理员身份下都为 0，不是权限位。
   发送公告不在这里：走内核 OIDB（kernel 的 send_group_notice）。 */

import http from 'node:http'
import https from 'node:https'
import { qzoneAuth, cookieToStr, bknOf } from './qzone.js'
import * as kernel from './kernel.js'

let lastDbg = ''
const REFERER = 'https://web.qun.qq.com/mannounce/index.html?_wv=1031&_bid=148'

function postForm (url, form, cookie) {
  return new Promise((resolve, reject) => {
    let u
    try { u = new URL(url) } catch (e) { return reject(e) }
    const isHttps = u.protocol === 'https:'
    const mod = isHttps ? https : http
    const body = Buffer.from(form, 'utf8')
    const req = mod.request({
      hostname: u.hostname,
      port: Number(u.port) || (isHttps ? 443 : 80),
      path: (u.pathname || '/') + (u.search || ''),
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': body.length,
        Cookie: cookie,
        Referer: REFERER
      },
      timeout: 15000
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('timeout', () => req.destroy(new Error('群公告接口请求超时')))
    req.on('error', reject)
    req.end(body)
  })
}

/** 群官网要 qun.qq.com 域的网页登录态（实测校验点，改一处就废）：
 *  - cookie 必须同时有 skey 与 p_skey，缺 p_skey 回 ec=1 no login（qun 域的 p_skey 被 p_skey_forbid，只能 OIDB 0x102A_0 补）；
 *  - body 的 bkn 只能由 skey 算，用 p_skey 算回 ec=4 bkn error；URL 上的 bkn 服务端不校验；
 *  - uin / p_uin 不能空也不能缺，否则回 ec=2「skey type @ not allowed」而不是 no login。 */
async function auth () {
  const { jar, uin } = await qzoneAuth('https://qun.qq.com/')
  const skey = String(jar.skey || '')
  const pskey = String(jar.p_skey || '')
  lastDbg = 'uin=' + (jar.uin || '') + ' skeylen=' + skey.length + ' pskeylen=' + pskey.length
  if (!skey || !pskey) throw new Error('群公告需要登录态：qun.qq.com 的 skey/p_skey 没拿全｜' + lastDbg)
  const bodyBkn = bknOf({ skey })
  const urlBkn = bknOf({ skey: pskey })
  const acct = String(uin || kernel.getSelfId() || '')
  /* 只发必要的 ASCII 项：jar 里有 ptnick_xxx（昵称可能含中文），
     HTTP 头塞非 ASCII 会被服务端解析失败，回 no login */
  const need = ['uin', 'p_uin', 'skey', 'p_skey', 'pt2gguin', 'RK', 'ptcz', 'pt4_token', 'airkey', 'ETK']
  const j = {}
  for (const k of need) if (jar[k]) j[k] = String(jar[k]).replace(/[^\x20-\x7e]/g, '')
  j.uin = String(jar.uin || ('o' + acct)); j.p_uin = String(jar.p_uin || ('o' + acct))
  return { cookie: cookieToStr(j), bodyBkn, urlBkn }
}

function parseJson (text) {
  const s = String(text || '').trim()
  if (!s) throw new Error('群公告接口返回空响应')
  try { return JSON.parse(s) } catch {}
  /* 有些响应包一层变量赋值，剥掉前缀再试 */
  const m = s.match(/^[\w.$]+\s*=\s*([\s\S]*?);?\s*$/)
  if (m) { try { return JSON.parse(m[1]) } catch {} }
  throw new Error('群公告接口返回的不是 JSON：' + s.slice(0, 120))
}

const imgUrl = (id) => 'https://gdynamic.qpic.cn/gdynamic/' + id + '/0'
const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0 }

/* 公告正文以 HTML 实体存储（换行是 &#10;、空格是 &nbsp;），原样给出会让客户端显示成乱码。
   只解码实体，标签保留（正文里可能有 <img>/<a>）。 */
const ENTITY = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function decodeEntities (s) {
  return String(s == null ? '' : s).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      if (!isFinite(code) || code <= 0 || code > 0x10ffff) return all
      try { return String.fromCodePoint(code) } catch { return all }
    }
    const hit = ENTITY[body.toLowerCase()]
    return hit === undefined ? all : hit
  })
}

function mapFeed (feed, sendToNewMembers) {
  const msg = (feed && feed.msg) || {}
  const pics = Array.isArray(msg.pics) ? msg.pics : []
  const image = pics
    .filter((p) => p && p.id)
    .map((p) => ({ id: String(p.id), url: imgUrl(String(p.id)), height: num(p.h), width: num(p.w) }))
  return {
    notice_id: String((feed && feed.fid) || ''),
    sender_id: num(feed && feed.u),
    publish_time: num(feed && feed.pubt),
    message: { text: decodeEntities(msg.text), image, images: image },
    read_num: num(feed && feed.read_num),
    type: num(feed && feed.type),
    pinned: num(feed && feed.pinned),
    send_to_new_members: !!(sendToNewMembers || num(feed && feed.type) === 20 || num(feed && feed.type) === 1)
  }
}

function collect (collection) {
  if (!collection) return []
  if (Array.isArray(collection)) return collection
  if (typeof collection === 'object') return Object.values(collection)
  return []
}

/* 服务端业务码的含义（逐个实测）：1=登录态无效；2=cookie 里 uin/p_uin 空或 skey 类型不符；
   4=body 的 bkn 用错了 key；13=当前账号不在该群。 */
const EC_HINT = {
  1: '登录态无效（qun.qq.com 的 skey/p_skey 缺失或过期）',
  2: '登录态格式异常（cookie 里 uin/p_uin 不能为空）',
  4: 'bkn 校验失败（body 的 bkn 必须由 skey 计算）',
  13: '当前账号不在该群'
}

function noticeError (where, j) {
  const ec = num(j && j.ec)
  const hint = EC_HINT[ec] ? '｜' + EC_HINT[ec] : ''
  return new Error(where + '失败：ec=' + (j && j.ec) + (j && j.em ? ' / ' + j.em : '') + hint + '｜' + lastDbg)
}

/** 读群公告列表。返回 OneBot 口径 { notices: [...] }
 *  分页：start 默认 -1（首页）；翻页传上一页返回的 next_index（负值，含边界条目，需按 notice_id 去重）。
 *  inst（新成员公告）每页都会重复下发，这里统一按 notice_id 合并。 */
export async function list ({ group_id: groupId, start = -1, count = 20 } = {}) {
  const gid = String(groupId || '').trim()
  if (!gid) throw new Error('缺 group_id')
  const a = await auth()
  const form = new URLSearchParams({
    qid: gid, bkn: a.bodyBkn, ft: '23', s: String(start), n: String(count), i: '1', ni: '1'
  }).toString()
  const r = await postForm('https://web.qun.qq.com/cgi-bin/announce/list_announce?bkn=' + a.urlBkn, form, a.cookie)
  const j = parseJson(r.text)
  if (j.ec !== undefined && num(j.ec) !== 0) throw noticeError('读群公告', j)
  const notices = []
  const seen = new Map()
  const append = (col, inst) => {
    for (const feed of collect(col)) {
      if (!feed || !feed.fid) continue
      const m = mapFeed(feed, inst)
      const idx = seen.get(m.notice_id)
      if (idx === undefined) { seen.set(m.notice_id, notices.length); notices.push(m) }
      else if (inst) notices[idx] = m
    }
  }
  append(j.feeds, false)
  append(j.inst, true)
  return { group_id: gid, count: notices.length, notices, raw_ec: num(j.ec) }
}

/** 删一条群公告（需要管理员权限） */
export async function remove ({ group_id: groupId, notice_id: noticeId } = {}) {
  const gid = String(groupId || '').trim()
  const fid = String(noticeId || '').trim()
  if (!gid) throw new Error('缺 group_id')
  if (!fid) throw new Error('缺 notice_id')
  const a = await auth()
  const form = new URLSearchParams({ bkn: a.bodyBkn, fid, qid: gid }).toString()
  const r = await postForm('https://web.qun.qq.com/cgi-bin/announce/del_feed?bkn=' + a.urlBkn, form, a.cookie)
  const j = parseJson(r.text)
  if (j.ec !== undefined && num(j.ec) !== 0) throw noticeError('删群公告', j)
  return { group_id: gid, notice_id: fid, ok: true }
}
