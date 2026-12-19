/**
 * 官方活动页真签名签到（无头 Edge / Chrome）。
 *
 * 豆包从 2026-10 起对纯 HTTP 的 landing/checkin 请求返回 710010702（系统错误），
 * 即使 detail 显示今日可签也会失败。可靠路径是打开官方「天天领额度」页面，
 * 让页面自己的 bdms.js 生成签名，用 CDP 的原生鼠标事件点击「立即签到」。
 *
 * 这里刻意不注入页面脚本、不调用 Runtime.enable：只读页面 DOM、只发 CDP 鼠标事件，
 * 并用 Network.getResponseBody 收接口响应。每个账号使用独立的持久化浏览器目录，
 * 登录 Cookie 只同步鉴权字段，绝不写入状态文件或日志。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { normalizeCookie, probeCheckinAccount, CODE_LOGIN_INVALID } from './checkin.js'

export const SAMANTHA_VERSION = '2.38.16'
export const CAMPAIGN_REFERER = 'https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry'
export const RISK_BLOCKED_CODE = 710010702
const CHECKIN_PATH = '/alice/ug/campaign/landing/checkin'
const AUTH_SYNC_COOKIE_ALLOW = new Set([
  'sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard', 'uid_tt', 'uid_tt_ss', 'odin_tt',
  'passport_csrf_token', 'passport_csrf_token_default', 'passport_auth_status',
  'passport_auth_status_ss', 'store-region', 'store-region-src', 'sid_ucp_v1', 'ssid_ucp_v1',
])

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 本机可用的 Chromium 内核浏览器路径（可用 DSH_DOUBAO_BROWSER_PATH 显式指定）。 */
export function findBrowser() {
  const fromEnv = typeof process.env.DSH_DOUBAO_BROWSER_PATH === 'string' ? process.env.DSH_DOUBAO_BROWSER_PATH.trim() : ''
  if (fromEnv !== '' && fs.existsSync(fromEnv)) return fromEnv
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
  return candidates.find(candidate => fs.existsSync(candidate)) || ''
}

/** 取一个本机空闲端口给 CDP 用。 */
export function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = address && typeof address === 'object' ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/** 隐形无头浏览器参数：独立持久 profile，禁用自动化标记与翻译弹窗。 */
export function buildStealthBrowserArgs({ port, profileDir, headless = true } = {}) {
  const args = [
    ...(headless ? ['--headless=new'] : []),
    '--disable-blink-features=AutomationControlled',
    '--no-proxy-server',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--window-size=1280,900',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    'about:blank',
  ]
  return args
}

/** 把浏览器真实 Chrome 版本对齐到 UA 和 Client Hints。 */
export function buildMatchedSamanthaOverride(rawBrowserUa = '', clientVersion = SAMANTHA_VERSION) {
  const m = String(rawBrowserUa || '').match(/(?:Headless)?Chrome\/([\d.]+)/)
  const fullChromeVer = m ? m[1] : '131.0.0.0'
  const majorVer = fullChromeVer.split('.')[0] || '131'
  const ver = String(clientVersion || SAMANTHA_VERSION).trim() || SAMANTHA_VERSION
  return {
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${fullChromeVer} Safari/537.36 SamanthaDoubao/${ver}`,
    acceptLanguage: 'zh-CN,zh;q=0.9',
    platform: 'Win32',
    userAgentMetadata: {
      brands: [
        { brand: 'Not(A:Brand', version: '99' },
        { brand: 'Chromium', version: majorVer },
        { brand: 'Google Chrome', version: majorVer },
      ],
      fullVersionList: [
        { brand: 'Not(A:Brand', version: '99.0.0.0' },
        { brand: 'Chromium', version: fullChromeVer },
        { brand: 'Google Chrome', version: fullChromeVer },
      ],
      fullVersion: fullChromeVer,
      platform: 'Windows',
      platformVersion: '15.0.0',
      architecture: 'x86',
      model: '',
      mobile: false,
      bitness: '64',
      wow64: false,
    },
  }
}

export function buildHumanMouseTrail(fromX, fromY, toX, toY, steps = 8) {
  const count = Math.max(2, Math.min(20, Number(steps) || 8))
  const points = []
  for (let i = 1; i <= count; i++) {
    const t = i / count
    const ease = 1 - Math.pow(1 - t, 2)
    const wave = i === count ? 0 : Math.sin(t * Math.PI) * 6
    points.push({
      x: Math.round((fromX + (toX - fromX) * ease + wave) * 10) / 10,
      y: Math.round((fromY + (toY - fromY) * ease - wave * 0.5) * 10) / 10,
    })
  }
  return points
}

/** 只同步登录鉴权 Cookie，保留浏览器 profile 自己维护的反爬 Cookie。 */
export function filterAuthCookiesForProfile(cookieHeader = '') {
  const out = []
  for (const pair of String(cookieHeader || '').split(';').map(s => s.trim()).filter(Boolean)) {
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1).trim()
    if (AUTH_SYNC_COOKIE_ALLOW.has(name) && value !== '') out.push({ name, value })
  }
  return out
}

/** 每个账号独立的持久浏览器 profile，避免把账号互相串用。 */
export function profileDirFor(accountId, root = path.join(os.homedir(), '.dsh-doubao', 'browser-profiles')) {
  const hash = createHash('sha256').update(`dsh-doubao-work:${accountId ?? 'account'}`).digest('hex').slice(0, 20)
  const dir = path.join(root, hash)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.ws = null
    this.nextId = 0
    this.pending = new Map()
    this.listeners = new Map()
  }

  onEvent(method, handler) {
    let set = this.listeners.get(method)
    if (!set) { set = new Set(); this.listeners.set(method, set) }
    set.add(handler)
    return () => set.delete(handler)
  }

  async connect() {
    const WS = globalThis.WebSocket
    if (!WS) throw new Error('当前 Node 没有全局 WebSocket')
    await new Promise((resolve, reject) => {
      const ws = new WS(this.wsUrl)
      this.ws = ws
      let opened = false
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), 15_000)
      ws.addEventListener('open', () => { opened = true; clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); if (!opened) reject(new Error('CDP 连接失败')) }, { once: true })
      ws.addEventListener('message', event => {
        let msg
        try { msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)) } catch { return }
        if (msg.id === undefined && typeof msg.method === 'string') {
          const handlers = this.listeners.get(msg.method)
          if (handlers) for (const fn of handlers) { try { fn(msg.params ?? {}) } catch {} }
          return
        }
        const fut = this.pending.get(msg.id)
        if (!fut) return
        this.pending.delete(msg.id)
        if (msg.error) fut.reject(new Error(`CDP ${msg.error.message ?? 'error'}`))
        else fut.resolve(msg.result ?? {})
      })
    })
  }

  close() {
    try { this.ws?.close() } catch {}
    for (const fut of this.pending.values()) fut.reject(new Error('CDP 已关闭'))
    this.pending.clear()
    this.listeners.clear()
  }

  call(method, params = {}, timeoutMs = 20_000) {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      if (!this.ws) { reject(new Error('CDP 未连接')); return }
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP ${method} 超时`)) }, timeoutMs)
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      try { this.ws.send(JSON.stringify({ id, method, params })) } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error) }
    })
  }
}

async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!res.ok) throw new Error(`CDP HTTP ${res.status}`)
  return res.json()
}

async function launchStealthCdp(exe, port, profileDir, timeoutMs) {
  const child = spawn(exe, buildStealthBrowserArgs({ port, profileDir, headless: true }), { stdio: 'ignore', windowsHide: true })
  const deadline = Date.now() + timeoutMs
  let target = null
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break
    try {
      const targets = await listTargets(port)
      target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null
      if (target) break
    } catch {}
    await sleep(250)
  }
  if (!target) { await killChild(child); return null }
  return { child, target }
}

async function killChild(child) {
  if (!child) return
  try { child.kill() } catch {}
  if (process.platform === 'win32' && child.pid) {
    await new Promise(resolve => {
      try { execFile('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 3000 }, () => resolve()) }
      catch { resolve() }
    })
  }
}

const PAGE_PROBE_EXPRESSION = `(() => {
  const text = (document.body?.innerText || '').trim();
  const card = document.querySelector('[data-reward-code="daily_signin"]');
  if (!card) {
    return JSON.stringify({
      ready: false,
      clientOnly: text.includes('仅支持在豆包电脑版参与'),
      regionBan: location.pathname.includes('region-ban'),
      loginWall: location.search.includes('loginSuccessBackUrl') || (Boolean(document.querySelector('[class*="login"], [class*="qrcode"]')) && text.length > 0),
    });
  }
  const btns = [...card.querySelectorAll('button, [role="button"]')];
  const signBtn = btns.find(b => /签到|领取/.test(b.innerText || '') && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  const rewarded = Boolean(card.querySelector('[class*="rewarded"]')) || (!signBtn && /每日签到/.test(card.innerText || ''));
  if (signBtn) {
    signBtn.scrollIntoView({ block: 'center', inline: 'center' });
    const r = signBtn.getBoundingClientRect();
    return JSON.stringify({ ready: true, canSign: true, rewarded: false, x: r.left + r.width / 2, y: r.top + r.height / 2, label: signBtn.innerText.trim() });
  }
  return JSON.stringify({ ready: true, canSign: false, rewarded });
})()`

/** 把页面/网络层返回的签到响应归一成业务结果（导出以便单测）。 */
export function interpretCheckinResponse(text, before = {}) {
  let json = null
  try { json = JSON.parse(text) } catch {}
  if (json === null || typeof json !== 'object') {
    return { kind: 'unparsed', state: 'unverified' }
  }
  const code = Number(json.code)
  if (code === RISK_BLOCKED_CODE) return { kind: 'blocked', code, state: 'blocked', riskBlocked: true, detail: '豆包拒绝了这次签到（710010702），可能已触发当日限制；今天不再自动重试。' }
  if (code === CODE_LOGIN_INVALID) return { kind: 'logged_out', code, state: 'logged_out', loggedIn: false, detail: '登录已过期，请重新登录豆包' }
  if (code === 0 && (json?.data?.checked_in === true || json?.data?.idempotent === true)) {
    const already = json?.data?.idempotent === true
    return {
      kind: 'success',
      code: 0,
      state: already ? 'already' : 'signed',
      alreadySigned: already,
      signed: true,
      rewardAmount: Number(json?.data?.reward_amount) || Number(before?.rewardAmount) || 0,
      continuousDays: Number(json?.data?.continuous_days) || Number(before?.continuousDays) || 0,
      detail: already ? '今天已签到' : '签到成功',
    }
  }
  if (code === 0) return { kind: 'success_unconfirmed', code: 0, state: 'unverified', detail: '接口已返回但未能确认是否签到成功' }
  return { kind: 'failed', code, state: 'failed', detail: String(json.msg ?? json.message ?? `业务码 ${code}`) }
}

/**
 * 用官方活动页 + CDP 鼠标点击完成一次签到。
 * 返回结构与 checkinAccount 对齐（另有 state / via / riskBlocked），永不抛错。
 */
export async function browserCheckinAccount(account, {
  fetchImpl = fetch,
  userAgent = '',
  log = () => {},
  timeoutMs = 60_000,
  browserPath = '',
  profileRoot = '',
  now = () => new Date(),
} = {}) {
  const via = 'browser'
  const cookie = normalizeCookie(typeof account?.cookie === 'string' ? account.cookie : '')
  try {
    // 1) 只读 detail 预检：已签 / 无任务 / 登录失效都不启动浏览器
    const before = await probeCheckinAccount(account, { fetchImpl, userAgent, timeoutMs: 20_000 })
    if (before.ok === true) return { ...before, state: 'already', via }
    if (before.loggedIn !== true || before.code === CODE_LOGIN_INVALID || before.noTask === true) {
      return { ...before, via }
    }
    if (before.code !== 0) return { ...before, via, detail: before.detail || '查询签到状态失败' }

    if (cookie === '' || !/(^|;\s*)sessionid=/.test(cookie)) {
      return { ok: false, loggedIn: false, code: CODE_LOGIN_INVALID, status: 0, state: 'logged_out', detail: '缺少 sessionid Cookie', via }
    }
    const exe = String(browserPath || '').trim() || findBrowser()
    if (!exe || !fs.existsSync(exe)) {
      return { ...before, ok: false, state: 'no_browser', via, detail: '本机没有找到 Edge 或 Chrome，无法打开官方活动页签到。' }
    }

    const deadline = Date.now() + timeoutMs
    let port = 0
    try { port = await findFreePort() } catch (error) { return { ...before, ok: false, state: 'error', via, detail: `找不到本机空闲端口：${error?.message ?? error}` } }
    const profileRootFinal = profileRoot || path.join(os.homedir(), '.dsh-doubao', 'browser-profiles')
    const profileDir = profileDirFor(account?.id, profileRootFinal)
    const launched = await launchStealthCdp(exe, port, profileDir, Math.min(12_000, Math.max(3_000, deadline - Date.now())))
    if (!launched) return { ...before, ok: false, state: 'error', via, detail: '无头浏览器启动超时，未能建立调试连接。' }
    const { child, target } = launched
    let cdp = null
    try {
      cdp = new CdpClient(target.webSocketDebuggerUrl)
      await cdp.connect()
      const version = await cdp.call('Browser.getVersion').catch(() => ({}))
      await cdp.call('Network.enable')
      await cdp.call('Page.enable')
      await cdp.call('Emulation.setUserAgentOverride', buildMatchedSamanthaOverride(version?.userAgent))

      const pendingCheckin = new Map()
      let checkinResp = null
      cdp.onEvent('Network.requestWillBeSent', params => {
        const url = String(params?.request?.url || '')
        if (url.includes(CHECKIN_PATH)) pendingCheckin.set(params.requestId, { url, status: 0 })
      })
      cdp.onEvent('Network.responseReceived', params => {
        const rec = pendingCheckin.get(params.requestId)
        if (rec) rec.status = Number(params?.response?.status || 0)
      })
      cdp.onEvent('Network.loadingFinished', params => {
        if (!pendingCheckin.has(params.requestId)) return
        void cdp.call('Network.getResponseBody', { requestId: params.requestId }, 5_000).then(body => {
          const text = body?.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : String(body?.body ?? '')
          checkinResp = { status: pendingCheckin.get(params.requestId)?.status ?? 0, text: text.slice(0, 4000) }
        }).catch(() => {})
      })

      for (const { name, value } of filterAuthCookiesForProfile(cookie)) {
        await cdp.call('Network.setCookie', { name, value, domain: '.doubao.com', path: '/', secure: true }).catch(() => {})
      }

      await cdp.call('Page.navigate', { url: CAMPAIGN_REFERER })
      const readyDeadline = Math.min(deadline - 8_000, Date.now() + 22_000)
      let cardState = null
      let moveStep = 0
      while (Date.now() < readyDeadline) {
        await sleep(700)
        moveStep += 1
        await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 220 + (moveStep * 47) % 480, y: 170 + (moveStep * 31) % 300 }).catch(() => {})
        const res = await cdp.call('Runtime.evaluate', { returnByValue: true, expression: PAGE_PROBE_EXPRESSION }).catch(() => null)
        let parsed = null
        try { parsed = res?.result?.value ? JSON.parse(res.result.value) : null } catch {}
        if (parsed?.ready) { cardState = parsed; break }
        if (parsed?.regionBan) return { ...before, ok: false, state: 'failed', via, detail: '活动页被豆包地区限制拦截，请检查网络地区后重试。' }
        if (parsed?.clientOnly) return { ...before, ok: false, state: 'client_only', via, detail: '活动页提示仅支持在豆包电脑版参与。' }
      }
      if (!cardState) return { ...before, ok: false, state: 'error', via, detail: '等待官方活动页签到卡片超时。' }
      if (!cardState.canSign && cardState.rewarded) return { ...before, ok: true, state: 'already', signed: true, alreadySigned: true, via }
      if (!cardState.canSign) return { ...before, ok: false, state: 'not_ready', via, detail: '活动页没有出现可点击的签到按钮。' }

      await sleep(600)
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 260, y: 195 }).catch(() => {})
      await sleep(300)
      for (const pt of buildHumanMouseTrail(260, 195, cardState.x, cardState.y, 8)) {
        await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y })
        await sleep(50)
      }
      await sleep(120)
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: cardState.x, y: cardState.y, button: 'left', clickCount: 1 })
      await sleep(75)
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cardState.x, y: cardState.y, button: 'left', clickCount: 1 })

      const settleDeadline = Math.min(deadline - 4_000, Date.now() + 9_000)
      while (Date.now() < settleDeadline && !checkinResp) await sleep(350)
      if (checkinResp?.text) {
        const verdict = interpretCheckinResponse(checkinResp.text, before)
        if (verdict.kind === 'blocked' || verdict.kind === 'logged_out') {
          return { ...before, ...verdict, ok: false, loggedIn: verdict.kind !== 'logged_out', status: checkinResp.status, via }
        }
        if (verdict.kind === 'success') {
          const after = await probeCheckinAccount(account, { fetchImpl, userAgent }).catch(() => null)
          return {
            ...before, ...(after ?? {}),
            ok: true,
            loggedIn: true,
            code: 0,
            status: checkinResp.status,
            signed: true,
            alreadySigned: verdict.alreadySigned === true,
            rewardAmount: Number(after?.rewardAmount) || Number(verdict.rewardAmount) || Number(before.rewardAmount) || 0,
            totalAmount: Number(after?.totalAmount) || Number(before.totalAmount) || 0,
            continuousDays: Number(after?.continuousDays) || Number(verdict.continuousDays) || Number(before.continuousDays) || 0,
            state: verdict.state,
            via,
          }
        }
        if (verdict.kind === 'failed') return { ...before, ok: false, state: 'failed', code: verdict.code, status: checkinResp.status, detail: verdict.detail, via }
      }

      // 没拿到可解析的响应时，用只读 detail 复核是否其实已签到成功
      const after = await probeCheckinAccount(account, { fetchImpl, userAgent }).catch(() => null)
      if (after?.ok === true) {
        return { ...before, ...after, ok: true, signed: true, alreadySigned: false, state: 'signed', via }
      }
      return { ...before, ok: false, state: 'failed', code: checkinResp ? -1 : (after?.code ?? -1), status: checkinResp?.status ?? after?.status ?? 0, detail: '已点击签到按钮，但没能确认签到成功；请稍后刷新状态。', via }
    } finally {
      try { await cdp?.call('Browser.close', {}, 1500) } catch {}
      try { cdp?.close() } catch {}
      await killChild(child)
    }
  } catch (error) {
    return {
      ok: false, loggedIn: false, code: -1, status: 0,
      state: 'error', via,
      detail: error?.name === 'TimeoutError' ? '浏览器签到超时' : (error?.message ?? String(error)),
    }
  }
}
