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
 * 签到器：手动 runNow() + 每日定时 schedule()。
 *
 * 幂等设计：
 *   · 同一天同一账号成功签过 → 定时触发时跳过（force 强制重查，供手动按钮用）
 *   · 立即执行时若已有任务在跑则直接返回当前状态（不并发）
 *   · 失败不写「今日已签」，下一轮会重试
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
} = {}) {
  let timer = null
  let running = false

  const isEnabled = () => (typeof enabledOf === 'function' ? enabledOf() === true : enabled === true)
  const hour = () => {
    const value = typeof hourOf === 'function' ? Number(hourOf()) : CHECKIN_DEFAULT_HOUR
    return Number.isInteger(value) && value >= 0 && value <= 23 ? value : CHECKIN_DEFAULT_HOUR
  }
  const minute = () => {
    const value = typeof minuteOf === 'function' ? Number(minuteOf()) : CHECKIN_DEFAULT_MINUTE
    return Number.isInteger(value) && value >= 0 && value <= 59 ? value : CHECKIN_DEFAULT_MINUTE
  }

  /** 立即签到一轮。force=true 时忽略「今日已签」去重（手动按钮用）。 */
  async function runNow(reason = 'manual', { force = false } = {}) {
    if (running) return readCheckinState(statePath)
    running = true
    try {
      const list = Array.isArray(accounts?.()) ? accounts().filter(account => account?.enabled !== false) : []
      const previous = readCheckinState(statePath)
      const today = dayKey(now())
      const results = { ...(previous.results ?? {}) }
      let signedCount = 0
      let skipped = 0
      let rewardAmount = 0

      for (const account of list) {
        const last = results[account.id]
        const alreadyToday = reason === 'scheduled' && !force && last?.day === today && last?.ok === true
        if (alreadyToday) {
          skipped += 1
          continue
        }
        const probe = await checkinAccount(account, { fetchImpl, userAgent })
        results[account.id] = {
          ok: probe.ok,
          loggedIn: probe.loggedIn,
          code: probe.code,
          status: probe.status,
          day: today,
          checkedAt: now().toISOString(),
          ...(probe.signed === undefined ? {} : { signed: probe.signed }),
          ...(probe.alreadySigned === undefined ? {} : { alreadySigned: probe.alreadySigned }),
          ...(probe.rewardAmount === undefined ? {} : { rewardAmount: probe.rewardAmount }),
          ...(probe.totalAmount === undefined ? {} : { totalAmount: probe.totalAmount }),
          ...(probe.continuousDays === undefined ? {} : { continuousDays: probe.continuousDays }),
          ...(probe.detail === undefined ? {} : { detail: probe.detail }),
        }
        if (probe.ok) {
          signedCount += 1
          rewardAmount += Number(probe.rewardAmount) || 0
          log('info', probe.alreadySigned
            ? `账号 ${account.id} 今日已签到（连续 ${probe.continuousDays ?? 0} 天）`
            : `账号 ${account.id} 签到成功 +${probe.rewardAmount ?? 0} 额度（连续 ${probe.continuousDays ?? 0} 天）`)
        } else {
          log('warn', `账号 ${account.id} 签到未完成：${probe.detail ?? '未知错误'}（业务码 ${probe.code}）`)
        }
      }

      const state = {
        version: 1,
        lastRun: now().toISOString(),
        lastDay: today,
        reason,
        signedCount,
        skipped,
        rewardAmount,
        results,
      }
      try {
        writeCheckinState(state, statePath)
      } catch (error) {
        log('warn', `签到状态写入失败: ${error?.message}`)
      }
      return state
    } finally {
      running = false
    }
  }

  function schedule() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (isEnabled() !== true) return
    timer = setTimeout(() => {
      timer = null
      void runNow('scheduled').finally(schedule)
    }, nextCheckinDelay(now(), hour(), minute()))
    timer.unref?.()
  }

  /** 开关变化后重新安排（volatile 改动立即生效）。 */
  function reschedule() {
    if (isEnabled() !== true) {
      if (timer !== null) clearTimeout(timer)
      timer = null
      return
    }
    schedule()
  }

  return {
    runNow,
    schedule,
    reschedule,
    stop() {
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
    readState: () => readCheckinState(statePath),
    running: () => running,
    nextRunAt() {
      if (isEnabled() !== true || timer === null) return null
      return new Date(now().getTime() + nextCheckinDelay(now(), hour(), minute())).toISOString()
    },
  }
}
