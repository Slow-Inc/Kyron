import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createFlow } from './oauth.mjs'
import { createTrial } from './calendar.mjs'

const nonce = () => randomBytes(24).toString('hex')
const button = (path, label) => '<form method="post" action="' + path + '"><button>' + label + '</button></form>'
const home = '<a href="/">กลับหน้าเริ่มต้น</a>'
const shell = (title, content) => `<!doctype html><html lang="th"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>KYRON · Calendar</title>
<style>body{background:#f6f7f9;color:#19273a;font:17px/1.7 system-ui,sans-serif;margin:0}
main{max-width:33rem;margin:8vh auto;padding:2rem}small{letter-spacing:.12em;font-weight:700;color:#256055}
h1{line-height:1.3;font-size:1.8rem}button{border:0;border-radius:9px;padding:.8rem 1rem;background:#185947;color:white;
font:inherit;cursor:pointer;width:100%}form{margin:1rem 0}a{color:#185947}hr{border:0;border-top:1px solid #ccd4d9;margin:2rem 0}</style>
<main><small>KYRON · CALENDAR SANDBOX</small><h1>${title}</h1>${content}</main></html>`

function proposedSlot() {
  const bangkok = new Date(Date.now() + 7 * 3600000)
  bangkok.setUTCDate(bangkok.getUTCDate() + 1)
  bangkok.setUTCHours(3, 0, 0, 0)
  return { start: bangkok.toISOString(), end: new Date(+bangkok + 900000).toISOString() }
}

export function handle(config, send = fetch, log = console.log) {
  const { origin, host, pathname } = new URL(config.redirect)
  let session
  function clear() {
    clearTimeout(session?.timer)
    session = undefined
  }
  return async (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    const page = (status, title, detail = home) => res.writeHead(status).end(shell(title, detail))
    const deny = () => page(403, 'ลิงก์หมดอายุหรือคำขอไม่ตรงกับรอบนี้')
    const post = req.method === 'POST'
    if (req.headers.host !== host || (post && req.headers.origin !== origin)) return deny()
    const url = new URL(req.url, origin)
    if (url.origin !== origin) return deny()
    const path = url.pathname
    if (req.method === 'GET' && path === '/') {
      return page(200, 'ทดสอบ Google Calendar',
        'ตรวจเวลาว่างในปฏิทินหลักสำหรับวันพรุ่งนี้ เวลา 10:00–10:15 น. ตามเวลาไทย โดยไม่อ่านชื่อกิจกรรม' +
        button('/read', 'ตรวจเวลาว่างอย่างเดียว') + '<hr>' +
        'โหมดผู้จัดนัดจะขอสิทธิ์สร้างปฏิทินแยกและจัดการกิจกรรมในปฏิทินที่แอปสร้าง คุณต้องยืนยันอีกครั้งก่อนสร้างจริง' +
        button('/organizer', 'เชื่อมต่อ Google ในฐานะผู้จัดนัด'))
    }
    if (post && ['/read', '/organizer'].includes(path)) {
      clear()
      const flow = createFlow(config, send)
      session = { flow, cookie: 'kyronCalendar=' + nonce(), timer: setTimeout(clear, 600000).unref() }
      res.setHeader('Set-Cookie', session.cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=600')
      return res.writeHead(303, { Location: flow.begin(path === '/organizer').href }).end()
    }
    const current = session
    if (!current || !req.headers.cookie?.split(/; */).includes(current.cookie)) return deny()
    try {
      if (req.method === 'GET' && path === pathname) {
        const grant = await current.flow.finish(Object.fromEntries(url.searchParams))
        const slot = proposedSlot()
        const trial = createTrial(grant.token, slot, send, config.receipt)
        const free = await trial.available()
        if (session !== current) return deny()
        log('FreeBusy verified')
        const day = new Date(slot.start).toLocaleDateString('th-TH', { dateStyle: 'long', timeZone: 'Asia/Bangkok' })
        const when = '<p>' + day + ' เวลา 10:00–10:15 น. (กรุงเทพฯ)</p>'
        if (!free || !grant.organizer || (config.receipt && existsSync(config.receipt))) {
          clear()
          const title = !free ? 'ช่วงนี้ไม่ว่าง' : grant.organizer ? 'พบการจองครั้งก่อน กรุณาตรวจผลก่อน' : 'ช่วงนี้ว่าง'
          return page(200, title, when + '<p>รอบนี้ไม่มีการสร้างนัด</p>' + home)
        }
        current.action = '/approve/' + nonce()
        current.trial = trial
        return page(200, 'ช่วงนี้ว่าง ต้องการจองไหม', when +
          '<p>สร้างปฏิทินใหม่ KYRON Sandbox และนัดส่วนตัว KYRON Calendar Test หนึ่งรายการ โดยไม่เชิญใครและไม่แจ้งเตือน ทั้งสองรายการจะยังอยู่หลังการทดสอบ</p>' +
          button(current.action, 'ยืนยันสร้างปฏิทินและนัดทดสอบ') + button('/cancel', 'ยกเลิกโดยไม่สร้างนัด'))
      }
      if (post && path === '/cancel') {
        clear()
        log('Cancelled before booking')
        return page(200, 'ยกเลิกแล้ว ไม่ได้สร้างนัด')
      }
      if (post && path === current.action && current.trial) {
        clear()
        await current.trial.book(true)
        log('Calendar event confirmed')
        return page(200, 'สร้างนัดทดสอบแล้ว', 'ตรวจสอบ KYRON Calendar Test ในปฏิทิน KYRON Sandbox ได้เลย')
      }
      return deny()
    } catch (error) {
      if (session === current) clear()
      const uncertain = path.startsWith('/approve/') && error.message !== 'Conflict'
      const status = error.message === 'Conflict' ? 'เวลานี้ไม่ว่างแล้ว ไม่มีการจอง' :
        uncertain ? 'ตรวจปฏิทินก่อนลองใหม่ ระบบยังไม่ยืนยันผล' : 'เชื่อมต่อไม่สำเร็จหรือไม่ได้รับสิทธิ์ครบ'
      log(status, /^(Calendar HTTP \d+|Denied|Missing scope|Token exchange failed|Unavailable)$/.test(error.message) ? error.message : '')
      return page(400, status)
    }
  }
}

if (import.meta.main) {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, GOOGLE_REDIRECT_URI: redirect } = process.env
  if (!clientId || !clientSecret || redirect !== 'http://127.0.0.1:8788/oauth/google/callback') {
    throw Error('Check .env.calendar.local')
  }
  const server = createServer(handle({ clientId, clientSecret, redirect, receipt: '.kyron-calendar-attempt.json' }))
  server.listen(8788, '127.0.0.1', () => console.log('Ready http://127.0.0.1:8788/'))
  setTimeout(() => server.close(), 1800000).unref()
}
