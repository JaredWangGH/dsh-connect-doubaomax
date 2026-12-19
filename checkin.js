/**
 * 每日自动签到（对应 workbuddy 的 auto-checkin）：调用豆包「天天领额度」的真实签到接口。
 *
 * 协议（与 dsh-checkin-all / dsh-model 的豆包 provider 一致，MIT）：
 *   POST https://www.doubao.com/alice/ug/campaign/v3/detail/       任务面板（含今天签没签、连续天数、累计额度）
 *   POST https://www.doubao.com/alice/ug/campaign/landing/checkin  领取（服务端幂等，重复领返回 idempotent:true）
 *
 * 只支持个人豆包账号：工作版 / 飞书企业账号的任务面板里没有 daily_signin 任务。
 * 请求需要豆包电脑版网页的平台参数 + 每个账号稳定的 web_id / tea_uuid（由账号 seed 派生）。
 *
 * 旧版实现是「每天用登录态访问一次首页 + preference 探针」，并不产生真实签到；
 * 0.9.0 起改为真正的签到接口。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const CHECKIN_STATE_PATH = path.join(os.homedir(), '.dsh-doubao', 'checkin-state.json')
export const CHECKIN_STATE_ENV = 'DSH_DOUBAO_CHECKIN_STATE_FILE'

/** 任务面板（含今日签到状态）。 */
export const CHECKIN_DETAIL_URL = 'https://www.doubao.com/alice/ug/campaign/v3/detail/'
/** 领取签到奖励。 */
export const CHECKIN_CLAIM_URL = 'https://www.doubao.com/alice/ug/campaign/landing/checkin'
/** 签到活动分组（电脑端「天天领额度」）。 */
export const CHECKIN_CAMPAIGN_GROUP = 'pc_incentive_task_mvp_v3'

/** 登录已过期的业务码。 */
export const CODE_LOGIN_INVALID = 710012001
/** 登录态有效，但账号没有可领的签到活动（工作版 / 飞书企业账号）。 */
export const CODE_NO_ACTIVITY = 710010702
/** 服务端拒绝领取（系统错误 / 当日风控）。与「没有签到任务」的数值相同，但发生场景不同。 */
export const CODE_RISK_BLOCKED = 710010702

/** 默认签到时刻（本地时区）。 */
export const CHECKIN_DEFAULT_HOUR = 8
export const CHECKIN_DEFAULT_MINUTE = 10

const CLIENT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) DoubaoDesktop/2.32.6 Chrome/147.0.7727.149 Safari/537.36'

/** 电脑端网页平台参数（与豆包网页版签到请求一致）。 */
export const CHECKIN_COMMON_PARAMS = Object.freeze({
  version_code: '20800',
  language: 'zh',
  device_platform: 'web',
  doubao_device_platform: 'web',
  aid: '497858',
  real_aid: '497858',
  pkg_type: 'release_version',
  pc_version: '2.32.6',
  doubao_pc_version: '5.72.66',
  samantha_web: '1',
  web_platform: 'desktop',
  'use-olympus-account': '1',
  web_tab_id: '0',
})

/** 本地日期键（YYYY-MM-DD），用于「今天签过了吗」。 */
export function dayKey(now = new Date()) {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 每个账号一组稳定的网页标识（由账号 seed 派生，账号之间不同）。 */
export function deviceIdsFor(seed) {
  const h = createHash('sha256').update(`doubao-dev:${seed}`).digest()
  return {
    web_id: '76' + [...h.subarray(0, 8)].map(b => b % 10).join(''),
    tea_uuid: [...h.subarray(8, 16)].map(b => b % 10).join('').padEnd(16, '7'),
  }
}

/** 账号没有显式 seed 时，用账号 id 派生一个稳定值（同账号跨重启一致）。 */
export function seedOf(account) {
  const seed = typeof account?.seed === 'string' || typeof account?.seed === 'number'
    ? String(account.seed).trim()
    : ''
  return seed !== '' ? seed : `dsh-doubao-work:${account?.id ?? 'account'}`
}

export function checkinUrl(base, seed) {
  return `${base}?${new URLSearchParams({
    ...CHECKIN_COMMON_PARAMS,
    ...deviceIdsFor(seed),
    device_id: '',
    region: '',
    sys_region: '',
  })}`
}

/** 规整 Cookie：去掉 "Cookie:" 前缀与换行。 */
export function normalizeCookie(raw) {
  return String(raw || '').replace(/^\s*cookie\s*:\s*/i, '').replace(/[\r\n]+/g, ' ').replace(/\s*;\s*/g, '; ').replace(/;\s*$/, '').trim()
}

/**
 * 清理会写进状态 / 日志的错误文案：把 Cookie、授权头与常见 Token 遮盖掉。
 * 看板和签到日志只展示脱敏后的 detail，原始 Cookie 永不落盘。
 */
export function redactSensitive(value) {
  let text = String(value ?? '')
  text = text.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|npm_[A-Za-z0-9_]{8,}|sk-[A-Za-z0-9_-]{8,})/g, '[已隐藏]')
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [已隐藏]')
  text = text.replace(/((?:^|[\s;,(])(?:sessionid(?:_ss)?|sid_tt|sid_guard|uid_tt(?:_ss)?|odin_tt|passport_csrf_token(?:_default)?|passport_auth_status(?:_ss)?|sid_ucp_v1|ssid_ucp_v1|access_token|refresh_token|authorization|cookie|set-cookie)\s*[=:]\s*)[^;\s,，。)]+/gi, '$1[已隐藏]')
  return text.length > 500 ? `${text.slice(0, 500)}…` : text
}

/**
 * 把一次 fetch 的 JSON 响应归一成 { ok, loggedIn, code, status, ... }。
 * 永不抛错；网络错误 / 超时 / 非 JSON 都降级为失败并带 detail。
 */
export async function checkinAccount(account, { fetchImpl = fetch, userAgent = '', timeoutMs = 20000 } = {}) {
  const cookie = normalizeCookie(typeof account?.cookie === 'string' ? account.cookie : '')
  const ua = userAgent !== '' ? userAgent : CLIENT_UA
  const seed = seedOf(account)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('签到超时')), timeoutMs)

  const post = async (url, body) => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://www.doubao.com/pc/agent-explore',
        Origin: 'https://www.doubao.com',
        'User-Agent': ua,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    return { status: response.status, json }
  }

  try {
    if (cookie === '' || !/(^|;\s*)sessionid=/.test(cookie)) {
      return { ok: false, loggedIn: false, code: CODE_LOGIN_INVALID, status: 0, detail: '缺少 sessionid Cookie' }
    }

    // 1) 任务面板：今天签没签、连续天数、累计额度
    const detail = await post(checkinUrl(CHECKIN_DETAIL_URL, seed), { campaign_group_code: CHECKIN_CAMPAIGN_GROUP })
    if (detail.json === null) return { ok: false, loggedIn: false, code: -1, status: detail.status, detail: '签到接口返回无法解析' }
    const detailCode = Number(detail.json.code)
    if (detailCode === CODE_LOGIN_INVALID) {
      return { ok: false, loggedIn: false, code: detailCode, status: detail.status, detail: '登录已过期，请重新登录豆包' }
    }
    if (detailCode !== 0) {
      return { ok: false, loggedIn: false, code: detailCode, status: detail.status, detail: String(detail.json.msg ?? detail.json.message ?? '') }
    }
    const data = detail.json.data ?? {}
    const tasks = Array.isArray(data.tasks) ? data.tasks : []
    const task = tasks.find(t => t?.task_kind === 'daily_signin')
    if (task === undefined) {
      // 工作版 / 飞书企业账号：有任务面板但没有每日签到玩法
      return { ok: false, loggedIn: true, code: CODE_NO_ACTIVITY, status: detail.status, detail: '这个账号没有「每日签到」任务（工作版 / 飞书企业账号不支持）' }
    }
    const c = task?.daily_checkin ?? {}
    const rewardAmount = Number(c.reward?.reward_amount) || 0
    const totalAmount = Number(data.progress?.total_amount) || 0
    const continuousDays = Number(c.continuous_days) || 0

    if (c.checked_in_today === true) {
      return { ok: true, loggedIn: true, code: 0, status: detail.status, signed: true, alreadySigned: true, rewardAmount, totalAmount, continuousDays }
    }

    // 2) 领取：服务端幂等，重复领返回 idempotent:true
    const claim = await post(checkinUrl(CHECKIN_CLAIM_URL, seed), { scene: CHECKIN_CAMPAIGN_GROUP })
    if (claim.json === null) return { ok: false, loggedIn: true, code: -1, status: claim.status, detail: '签到接口返回无法解析', rewardAmount, totalAmount, continuousDays }
    const claimCode = Number(claim.json.code)
    if (claimCode === CODE_LOGIN_INVALID) {
      return { ok: false, loggedIn: false, code: claimCode, status: claim.status, detail: '登录已过期，请重新登录豆包' }
    }
    if (claimCode === CODE_NO_ACTIVITY) {
      return { ok: false, loggedIn: true, code: claimCode, status: claim.status, detail: '这个账号没有可领的签到活动（工作版 / 飞书企业账号不支持）' }
    }
    if (claimCode !== 0) {
      return { ok: false, loggedIn: true, code: claimCode, status: claim.status, detail: String(claim.json.msg ?? claim.json.message ?? '') }
    }
    const d = claim.json.data ?? {}
    const alreadySigned = d.idempotent === true
    const credit = Number(d.reward_amount) || rewardAmount || 0
    return { ok: true, loggedIn: true, code: 0, status: claim.status, signed: true, alreadySigned, rewardAmount: credit, totalAmount, continuousDays }
  } catch (error) {
    return {
      ok: false,
      loggedIn: false,
      code: -1,
      status: 0,
      detail: error?.name === 'AbortError' ? '签到超时' : (error?.message ?? String(error)),
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 只读查询今日签到状态（只请求 detail，不领取），供状态看板和浏览器签到预检使用。
 * state: 'already' | 'not_signed' | 'unavailable' | 'logged_out' | 'failed'
 */
export async function probeCheckinAccount(account, { fetchImpl = fetch, userAgent = '', timeoutMs = 20000 } = {}) {
  const cookie = normalizeCookie(typeof account?.cookie === 'string' ? account.cookie : '')
  const ua = userAgent !== '' ? userAgent : CLIENT_UA
  const seed = seedOf(account)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('签到超时')), timeoutMs)
  try {
    if (cookie === '' || !/(^|;\s*)sessionid=/.test(cookie)) {
      return { ok: false, loggedIn: false, code: CODE_LOGIN_INVALID, status: 0, state: 'logged_out', detail: '缺少 sessionid Cookie' }
    }
    const response = await fetchImpl(checkinUrl(CHECKIN_DETAIL_URL, seed), {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://www.doubao.com/pc/agent-explore',
        Origin: 'https://www.doubao.com',
        'User-Agent': ua,
      },
      body: JSON.stringify({ campaign_group_code: CHECKIN_CAMPAIGN_GROUP }),
      signal: controller.signal,
    })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    if (json === null) return { ok: false, loggedIn: false, code: -1, status: response.status, state: 'failed', detail: '签到接口返回无法解析' }
    const code = Number(json.code)
    if (code === CODE_LOGIN_INVALID) {
      return { ok: false, loggedIn: false, code, status: response.status, state: 'logged_out', detail: '登录已过期，请重新登录豆包' }
    }
    if (code !== 0) {
      return { ok: false, loggedIn: false, code, status: response.status, state: 'failed', detail: String(json.msg ?? json.message ?? '') }
    }
    const data = json.data ?? {}
    const tasks = Array.isArray(data.tasks) ? data.tasks : []
    const task = tasks.find(t => t?.task_kind === 'daily_signin')
    if (task === undefined) {
      return { ok: false, loggedIn: true, code: CODE_NO_ACTIVITY, status: response.status, state: 'unavailable', noTask: true, detail: '这个账号没有「每日签到」任务（工作版 / 飞书企业账号不支持）' }
    }
    const c = task?.daily_checkin ?? {}
    const rewardAmount = Number(c.reward?.reward_amount) || 0
    const totalAmount = Number(data.progress?.total_amount) || 0
    const continuousDays = Number(c.continuous_days) || 0
    if (c.checked_in_today === true) {
      return { ok: true, loggedIn: true, code: 0, status: response.status, signed: true, alreadySigned: true, checked: true, rewardAmount, totalAmount, continuousDays, state: 'already' }
    }
    return { ok: false, loggedIn: true, code: 0, status: response.status, signed: false, alreadySigned: false, checked: false, rewardAmount, totalAmount, continuousDays, state: 'not_signed', detail: '今日还没有签到' }
  } catch (error) {
    return {
      ok: false, loggedIn: false, code: -1, status: 0, state: 'failed',
      detail: error?.name === 'AbortError' ? '签到超时' : (error?.message ?? String(error)),
    }
  } finally {
    clearTimeout(timer)
  }
}

export function readCheckinState(statePath = CHECKIN_STATE_PATH) {
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    if (state === null || typeof state !== 'object') return { results: {} }
    return state.version === 1 || state.results ? state : { results: {} }
  } catch {
    return { results: {} }
  }
}

export function writeCheckinState(state, statePath = CHECKIN_STATE_PATH) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true })
  const tmp = `${statePath}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, statePath)
}

/**
 * 距下一次签到执行的毫秒数（每天固定本地时刻；已过则顺延到明天同一时刻）。
 */
export function nextCheckinDelay(now = new Date(), hour = CHECKIN_DEFAULT_HOUR, minute = CHECKIN_DEFAULT_MINUTE) {
  const next = new Date(now)
  next.setHours(hour, minute, 0, 0)
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
  return next.getTime() - now.getTime()
}

/**
 * 签到器：手动 runNow() + 每日定时 schedule() + 只读 refreshStatus()。
 *
 * 0.9.4 起：
 *   · 结果写入 logs（按账号保留最近 20 条），绝不写 cookie / 会话内容
 *   · state.results 记录最近一次签到，state.statuses 记录最近一次只读状态
 *   · 710010702 当日熔断：同一账号当天出现后不再自动重试
 *   · 启动/打开时若已过签到时刻且今天还没签 → 自动补一次（catchup）
 */
export function createCheckin({
  accounts,
  log = () => {},
  statePath = CHECKIN_STATE_PATH,
  fetchImpl = fetch,
  userAgent = '',
  enabled = false,
  enabledOf = null,
  hourOf = null,
  minuteOf = null,
  now = () => new Date(),
  checkinImpl = null,
  probeImpl = null,
  catchUpDelayMs = 1200,
} = {}) {
  let timer = null
  let timerAt = 0
  let running = false
  let refreshing = false

  const isEnabled = () => (typeof enabledOf === 'function' ? enabledOf() === true : enabled === true)
  const hour = () => {
    const value = typeof hourOf === 'function' ? Number(hourOf()) : CHECKIN_DEFAULT_HOUR
    return Number.isInteger(value) && value >= 0 && value <= 23 ? value : CHECKIN_DEFAULT_HOUR
  }
  const minute = () => {
    const value = typeof minuteOf === 'function' ? Number(minuteOf()) : CHECKIN_DEFAULT_MINUTE
    return Number.isInteger(value) && value >= 0 && value <= 59 ? value : CHECKIN_DEFAULT_MINUTE
  }
  const listAccounts = () => (Array.isArray(accounts?.()) ? accounts().filter(account => account?.enabled !== false) : [])

  function stateLabel(probe) {
    if (typeof probe?.state === 'string' && probe.state !== '') return probe.state
    if (probe?.ok === true) return probe?.alreadySigned === true ? 'already' : 'signed'
    if (probe?.noTask === true) return 'unavailable'
    if (Number(probe?.code) === CODE_LOGIN_INVALID) return 'logged_out'
    if (Number(probe?.code) === CODE_NO_ACTIVITY) return 'unavailable'
    return 'failed'
  }

  function amounts(probe) {
    const out = {}
    for (const key of ['signed', 'alreadySigned']) if (probe?.[key] !== undefined) out[key] = probe[key] === true
    for (const key of ['rewardAmount', 'totalAmount', 'continuousDays']) if (probe?.[key] !== undefined) out[key] = probe[key]
    for (const key of ['detail', 'loggedIn', 'code', 'status']) if (probe?.[key] !== undefined) out[key] = probe[key]
    if (probe?.checked !== undefined) out.checked = probe.checked === true
    return out
  }

  function makeStatus(probe, day, at) {
    const state = stateLabel(probe)
    return {
      ...amounts(probe),
      state,
      day,
      checkedAt: at,
      refreshedAt: at,
      via: probe?.via ?? 'http',
      ...(probe?.riskBlocked === true || state === 'blocked' ? { blocked: true, riskBlocked: true } : {}),
    }
  }

  /**
   * 立即签到一轮。force=true 时忽略「今日已签」去重（手动按钮用）。
   * 当日风控熔断只拦自动流程（scheduled / catchup）：用户手动点按钮仍可再试一次。
   */
  async function runNow(reason = 'manual', { force = false } = {}) {
    if (running || refreshing) return readCheckinState(statePath)
    running = true
    try {
      const list = listAccounts()
      const previous = readCheckinState(statePath)
      const today = dayKey(now())
      const results = { ...(previous.results ?? {}) }
      const statuses = { ...(previous.statuses ?? {}) }
      const logs = { ...(previous.logs && typeof previous.logs === 'object' ? previous.logs : {}) }
      const risks = { ...(previous.risk && typeof previous.risk === 'object' ? previous.risk : {}) }
      let signedCount = 0
      let skipped = 0
      let rewardAmount = 0

      for (const account of list) {
        const id = account?.id
        const last = results[id]
        const automatic = reason === 'scheduled' || reason === 'catchup'
        const alreadyToday = automatic && !force && last?.day === today && last?.ok === true
        if (alreadyToday) { skipped += 1; continue }

        const blockedToday = automatic && !force && risks[id]?.day === today && risks[id]?.blocked === true
        if (blockedToday) {
          const at = last?.checkedAt ?? now().toISOString()
          results[id] = {
            ...(last ?? {}),
            ok: false,
            loggedIn: true,
            code: CODE_RISK_BLOCKED,
            day: today,
            state: 'blocked',
            blocked: true,
            checkedAt: at,
            detail: last?.detail ?? '今日已触发豆包 710010702 限制，已暂停自动重试，明天会自动再试。',
          }
          statuses[id] = { ...(statuses[id] ?? {}), state: 'blocked', blocked: true, day: today, checkedAt: at, refreshedAt: at }
          continue
        }

        let probe
        try {
          probe = typeof checkinImpl === 'function'
            ? await checkinImpl(account, { fetchImpl, userAgent, log })
            : await checkinAccount(account, { fetchImpl, userAgent })
        } catch (error) {
          probe = { ok: false, loggedIn: false, code: -1, status: 0, state: 'failed', detail: error?.message ?? String(error) }
        }
        probe = probe && typeof probe === 'object' ? probe : { ok: false, code: -1, detail: '未知结果' }
        if (probe.detail !== undefined) probe = { ...probe, detail: redactSensitive(probe.detail) }
        const at = now().toISOString()
        const state = stateLabel(probe)
        const entry = { ok: probe.ok === true, ...amounts(probe), state, day: today, checkedAt: at, via: probe.via ?? 'http' }
        if (probe.riskBlocked === true || state === 'blocked') entry.blocked = true
        results[id] = entry
        statuses[id] = makeStatus(probe, today, at)
        if (probe.riskBlocked === true || state === 'blocked') {
          risks[id] = { day: today, blocked: true, code: CODE_RISK_BLOCKED, at }
        } else if (probe.ok === true && risks[id]?.day === today) {
          delete risks[id]
        }

        const logEntry = {
          at, day: today, reason, ok: probe.ok === true, state,
          ...(probe.code !== undefined ? { code: probe.code } : {}),
          ...(probe.detail !== undefined ? { detail: probe.detail } : {}),
          ...(probe.rewardAmount !== undefined ? { rewardAmount: probe.rewardAmount } : {}),
          ...(probe.totalAmount !== undefined ? { totalAmount: probe.totalAmount } : {}),
          ...(probe.continuousDays !== undefined ? { continuousDays: probe.continuousDays } : {}),
          alreadySigned: probe.alreadySigned === true,
          via: probe.via ?? 'http',
        }
        logs[id] = [...(Array.isArray(logs[id]) ? logs[id] : []), logEntry].slice(-20)

        if (probe.ok === true) {
          signedCount += 1
          rewardAmount += Number(probe.rewardAmount) || 0
          log('info', probe.alreadySigned
            ? `账号 ${id} 今日已签到（连续 ${probe.continuousDays ?? 0} 天）`
            : `账号 ${id} 签到成功 +${probe.rewardAmount ?? 0} 额度（连续 ${probe.continuousDays ?? 0} 天）`)
        } else {
          log('warn', `账号 ${id} 签到未完成：${probe.detail ?? '未知错误'}（业务码 ${probe.code}）`)
        }
      }

      const risk = {}
      for (const [id, item] of Object.entries(risks)) if (item?.day === today && item.blocked === true) risk[id] = item
      // 只有「补签这一轮已处理完所有待签账号」才记下 catchUpDay：真正成功（ok）或
      // 已确认账号没有活动 / 当日受限都算处理完。登录过期、网络失败、浏览器异常等
      // 临时失败不记，下次重新打开插件/应用还会补一次（但同一进程内不会立刻循环）。
      const catchUpComplete = reason === 'catchup' && list.every(account => !needsCheckin(account, { results, risk }, today))
      const state = {
        version: 2,
        lastRun: now().toISOString(),
        lastDay: today,
        reason,
        signedCount,
        skipped,
        rewardAmount,
        results,
        statuses,
        logs,
        risk,
        refreshedAt: now().toISOString(),
        catchUpDay: catchUpComplete ? today : (previous.catchUpDay ?? null),
      }
      try { writeCheckinState(state, statePath) } catch (error) { log('warn', `签到状态写入失败: ${error?.message}`) }
      return state
    } finally {
      running = false
    }
  }

  /** 只读刷新所有账号的今日状态（detail），不发领取请求、不改 lastRun / 记录。 */
  async function refreshStatus() {
    if (running || refreshing) return readCheckinState(statePath)
    refreshing = true
    try {
      const previous = readCheckinState(statePath)
      const list = listAccounts()
      const today = dayKey(now())
      const statuses = { ...(previous.statuses ?? {}) }
      const risks = { ...(previous.risk && typeof previous.risk === 'object' ? previous.risk : {}) }
      for (const account of list) {
        const id = account?.id
        let probe
        try {
          probe = typeof probeImpl === 'function'
            ? await probeImpl(account, { fetchImpl, userAgent, log })
            : await probeCheckinAccount(account, { fetchImpl, userAgent })
        } catch (error) {
          probe = { ok: false, loggedIn: false, code: -1, status: 0, state: 'failed', detail: error?.message ?? String(error) }
        }
        probe = probe && typeof probe === 'object' ? probe : { ok: false, code: -1, detail: '未知结果' }
        if (probe.detail !== undefined) probe = { ...probe, detail: redactSensitive(probe.detail) }
        const at = now().toISOString()
        let nextStatus = makeStatus(probe, today, at)
        const blockedToday = risks[id]?.day === today && risks[id]?.blocked === true
        // 只读 detail 永远显示「今日还没签到」；但当天已经被 710010702 熔断时，状态
        // 仍应显示「今日受限」。否则每 5 分钟自动刷新会把 blocked 冲成 not_signed。
        if (blockedToday && probe.ok !== true && nextStatus.state === 'not_signed') {
          nextStatus = {
            ...nextStatus,
            state: 'blocked',
            blocked: true,
            riskBlocked: true,
            detail: '今日已触发豆包 710010702 限制，已暂停自动重试，明天会自动再试。',
          }
        }
        statuses[id] = nextStatus
        if (probe.ok === true && risks[id]?.day === today) delete risks[id]
      }
      const risk = {}
      for (const [id, item] of Object.entries(risks)) if (item?.day === today && item.blocked === true) risk[id] = item
      const next = { ...previous, version: 2, statuses, risk, refreshedAt: now().toISOString() }
      try { writeCheckinState(next, statePath) } catch (error) { log('warn', `签到状态写入失败: ${error?.message}`) }
      return next
    } finally {
      refreshing = false
    }
  }

  /** 这个账号今天是否还需要尝试签到（已签 / 无活动 / 当日受限都不用再试）。 */
  function needsCheckin(account, state, today) {
    const id = account?.id
    const result = state.results?.[id]
    if (result?.day === today && (result?.ok === true || result?.state === 'unavailable')) return false
    if (state.risk?.[id]?.day === today && state.risk[id].blocked === true) return false
    return true
  }

  /** 打开插件 / 启动时：已过今天签到时刻且今天还有账号没签 → 需要补签。 */
  function shouldCatchUp() {
    if (isEnabled() !== true) return false
    const nowDate = now()
    const today = dayKey(nowDate)
    const target = new Date(nowDate)
    target.setHours(hour(), minute(), 0, 0)
    if (nowDate.getTime() < target.getTime()) return false
    const list = listAccounts()
    if (list.length === 0) return false
    const state = readCheckinState(statePath)
    if (state.catchUpDay === today) return false
    // 只看「仍需尝试」的账号：某个账号被熔断不应连累同账号池里的其它账号补签。
    return list.some(account => needsCheckin(account, state, today))
  }

  function clearTimer() {
    if (timer !== null) clearTimeout(timer)
    timer = null
    timerAt = 0
  }

  function schedule({ tryCatchUp = true } = {}) {
    clearTimer()
    if (isEnabled() !== true) return
    const nowMs = now().getTime()
    if (tryCatchUp && shouldCatchUp()) {
      const wait = Math.max(0, Number(catchUpDelayMs) || 0)
      timerAt = nowMs + wait
      timer = setTimeout(() => {
        timer = null
        void runNow('catchup').finally(() => schedule({ tryCatchUp: false }))
      }, wait)
    } else {
      const delay = nextCheckinDelay(now(), hour(), minute())
      timerAt = nowMs + delay
      timer = setTimeout(() => {
        timer = null
        void runNow('scheduled').finally(() => schedule({ tryCatchUp: false }))
      }, delay)
    }
    timer.unref?.()
  }

  /** 开关变化后重新安排（volatile 改动立即生效）。 */
  function reschedule() {
    clearTimer()
    if (isEnabled() !== true) return
    schedule({ tryCatchUp: true })
  }

  return {
    runNow,
    refreshStatus,
    schedule,
    reschedule,
    shouldCatchUp,
    stop() { clearTimer() },
    readState: () => readCheckinState(statePath),
    running: () => running || refreshing,
    nextRunAt() {
      if (isEnabled() !== true || timer === null) return null
      return new Date(timerAt).toISOString()
    },
  }
}
