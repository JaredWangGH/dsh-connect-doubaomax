import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * client.js 冒烟测试：在假宿主环境里加载 bundle（window.__ModuleLoader__ +
 * 假 react），断言设置区块/图标注册、locale 注册、configForms 晚绑定。
 */
const CLIENT_SOURCE = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/**
 * 假 react：createElement 返回 {type, props, children} 树；hooks 带「槽位持久化」，
 * 首次渲染时执行 useEffect，setState 会触发重渲染。这样能测到「fetch 拿到数据后
 * 卡片重绘成什么」，而不只是首帧的静态文案。
 */
function makeFakeReact() {
  const store = []
  let cursor = 0
  let rerender = null
  const react = {
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children: children.flat().filter(Boolean),
    }),
    useState: init => {
      const index = cursor
      cursor += 1
      if (!(index in store)) store[index] = typeof init === 'function' ? init() : init
      const set = next => {
        store[index] = typeof next === 'function' ? next(store[index]) : next
        if (rerender !== null) rerender()
      }
      return [store[index], set]
    },
    // 只在首次渲染执行一次（依赖不变的真实语义在此简化）
    useEffect: fn => {
      const index = cursor
      cursor += 1
      if (!store[index]) {
        store[index] = true
        fn()
      }
    },
    useRef: value => {
      const index = cursor
      cursor += 1
      if (!(index in store)) store[index] = { current: value }
      return store[index]
    },
    useCallback: fn => {
      const index = cursor
      cursor += 1
      if (!(index in store)) store[index] = fn
      return store[index]
    },
    useMemo: fn => {
      const index = cursor
      cursor += 1
      if (!(index in store)) store[index] = fn()
      return store[index]
    },
  }
  return {
    react,
    /** 渲染一次，返回 createElement 树。 */
    render(component, props) {
      cursor = 0
      return component(props)
    },
    /** 注册重渲染回调：setState 后由它把最新树写进 lastTree。 */
    onRerender(component, props) {
      const box = { tree: null }
      rerender = () => {
        box.tree = this.render(component, props)
      }
      return box
    },
  }
}

function loadClientBundle(extraWindow = {}) {
  const registrations = { loader: null, slots: [], locales: [] }
  const fakeWindow = {
    __ModuleLoader__: {
      load: bundle => { registrations.loader = bundle },
    },
    ...extraWindow,
  }
  // 同一个 react 实例贯穿 bundle 与测试渲染器：store 与 rerender 必须共享，
  // 否则组件里的 setState 触发不到测试侧的重渲染
  const reactHarness = makeFakeReact()
  const sandbox = new Function('window', 'require', `${CLIENT_SOURCE}\n;//# sourceURL=client.test.js`)
  sandbox(fakeWindow, name => {
    if (name === 'react') return reactHarness.react
    throw new Error(`unexpected require: ${name}`)
  })
  assert.ok(registrations.loader, 'bundle must call __ModuleLoader__.load')
  const exports = registrations.loader.factory(() => reactHarness.react)
  assert.equal(exports.name, 'dsh-connect-doubaomax-client')
  assert.deepEqual(exports.inject, ['slots', 'locale'])
  return { exports, registrations, react: reactHarness }
}

/**
 * 用假 fetch 驱动卡片：先渲染一次（useEffect 拉 status），等 Promise 落定，
 * 再由 setState 触发的重渲染拿到最终树。返回扁平文本。
 */
async function renderCardWithStatus(statusPayload) {
  const { exports, react } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  const props = section.entry.inject()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => statusPayload })
  try {
    const box = react.onRerender(section.component, props)
    box.tree = react.render(section.component, props)
    // 让 useEffect 里的 fetch.then 落定，setState 会同步触发 rerender
    await new Promise(resolve => setTimeout(resolve, 0))
    const texts = []
    const walk = node => {
      if (node === null || node === undefined || typeof node !== 'object') return
      for (const child of Array.isArray(node.children) ? node.children : []) {
        if (typeof child === 'string') texts.push(child)
        else walk(child)
      }
    }
    walk(box.tree)
    return texts.join('|')
  } finally {
    globalThis.fetch = originalFetch
  }
}

function makeFakeCtx({ withForms = true } = {}) {
  const effects = []
  const slotRegistrations = []
  const disposers = []
  const registeredCopy = {}
  // 注册句柄：unregister 时从记录中移除（模拟宿主真实卸载语义，
  // 这样 rebind「先卸旧再注册」后记录里只剩最新一条）
  const track = handle => {
    slotRegistrations.push(handle)
    return () => {
      const index = slotRegistrations.indexOf(handle)
      if (index >= 0) slotRegistrations.splice(index, 1)
    }
  }
  const ctx = {
    effect: (fn, label) => { effects.push({ fn, label }); fn() },
    get: name => (name === 'configForms' && withForms ? {
      whileServed: (candidates, register) => {
        // 模拟宿主：立即进入 served 态
        const dispose = register(new Set(candidates))
        disposers.push(dispose)
        return dispose
      },
      get: ns => ({ namespace: ns, getSnapshot: () => ({ value: {} }), set: () => {} }),
    } : undefined),
    slots: {
      inject: (name, setup) => {
        const handle = { name }
        const innerDispose = setup()
        const unregister = track(handle)
        return () => { unregister(); if (typeof innerDispose === 'function') innerDispose() }
      },
      register: (entry, component) => track({ entry, component }),
    },
    locale: {
      // 存下注册的文案，bind 返回真翻译（断言中文渲染内容）
      register: (ns, copy) => { registeredCopy[ns] = copy },
      bind: ns => key => registeredCopy[ns]?.zh?.[key] ?? `${ns}:${key}`,
    },
  }
  return { ctx, effects, slotRegistrations, disposers }
}

test('client bundle：apply 注册设置区块与图标', () => {
  const { exports } = loadClientBundle()
  const { ctx, effects, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  assert.ok(effects.some(effect => effect.label === 'dsh-connect-doubaomax: settings copy'))
  assert.ok(effects.some(effect => effect.label === 'dsh-connect-doubaomax: settings namespace binding'))
  const sections = slotRegistrations.filter(entry => entry.entry?.name === 'settings.section')
  assert.equal(sections.length, 1)
  assert.equal(sections[0].entry.id, 'dsh-connect-doubaomax')
  assert.equal(typeof sections[0].component, 'function')
  const icons = slotRegistrations.filter(entry => entry.entry?.name === 'settings.section.icon')
  assert.equal(icons.length, 1)
  // inject 注入参数形状（卡片 props 契约）
  const injected = sections[0].entry.inject()
  assert.equal(injected.surface, 'settings')
  assert.equal(typeof injected.t, 'function')
  assert.ok(injected.settingsScope, 'settingsScope bound via configForms.whileServed')
})

test('client bundle：configForms 缺席时优雅降级（只注册槽，不抛错）', () => {
  const { exports } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx({ withForms: false })
  exports.apply(ctx)
  const sections = slotRegistrations.filter(entry => entry.entry?.name === 'settings.section')
  assert.equal(sections.length, 1)
  const injected = sections[0].entry.inject()
  assert.equal(injected.settingsScope, undefined)
})

test('client bundle：卡片渲染核心分组（无 JSX，纯 createElement 树）', () => {
  const { exports } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  const props = section.entry.inject()
  const tree = section.component(props)
  const texts = []
  // fake createElement 把 children 平铺存进 node.children（字符串元素即文本）
  const walk = node => {
    if (node === null || node === undefined || typeof node !== 'object') return
    for (const child of Array.isArray(node.children) ? node.children : []) {
      if (typeof child === 'string') texts.push(child)
      else walk(child)
    }
  }
  walk(tree)
  const flat = texts.join('|')
  assert.match(flat, /DoubaoWork/)
  assert.match(flat, /账号池/)
  assert.match(flat, /每日保活巡检/)
  // CLI 后端区块（0.3.0 新增）：后端选择 + CLI 状态 + 重新探测按钮
  assert.match(flat, /上游后端/)
  assert.match(flat, /豆包 CLI/)
  assert.match(flat, /后端选择/)
  assert.match(flat, /重新探测 CLI/)
  // 首次使用引导区块（0.3.0 新增）：没配好要让用户看到「装什么、跑什么」
  assert.match(flat, /首次使用引导/)
  assert.match(flat, /重新检查接入方式/)
})

test('client bundle：引导区块把未配置的修复步骤渲染成可复制文本', async () => {
  const flat = await renderCardWithStatus({
    setup: {
      ready: false,
      pending: false,
      summary: { cliInstalled: false },
      steps: [
        { id: 'credentials', title: '豆包登录态', status: 'todo', detail: '未找到豆包登录态', fix: ['写入 ~/.dsh-doubao/credentials.json'] },
        { id: 'cli', title: '豆包 CLI', status: 'todo', detail: '未检测到 doubao 命令', fix: ['npm i -g @bytedance/doubao-cli', 'doubao login'] },
      ],
    },
  })
  assert.match(flat, /尚未配置完成/)
  assert.match(flat, /npm i -g @bytedance\/doubao-cli/)
  assert.match(flat, /doubao login/)
  assert.match(flat, /修复步骤/)
})

test('client bundle：引导快照 pending 时显示「尚未检查」而不是空白', async () => {
  const flat = await renderCardWithStatus({ setup: { ready: false, pending: true, steps: [], summary: {} } })
  assert.match(flat, /尚未检查/)
})

test('client bundle：接入可用时引导显示 ✓ 而不是报警', async () => {
  const flat = await renderCardWithStatus({
    setup: {
      ready: true,
      pending: false,
      summary: { cliReady: true, cliInstalled: true, cliVersion: '2.37.2' },
      steps: [{ id: 'ready', title: '可用接入方式', status: 'done', detail: '仅 CLI 可用', fix: [] }],
    },
  })
  assert.match(flat, /接入可用/)
  assert.doesNotMatch(flat, /尚未配置完成/)
})

test('client bundle：登录区块在 status.login 缺席时整块不渲染', async () => {
  // 宿主没装配登录能力时给一个会失败的按钮比不显示更糟
  const flat = await renderCardWithStatus({
    cli: { installed: true, version: '2.37.2', loggedIn: false, models: [] },
    setup: { ready: false, pending: true, steps: [], summary: {} },
  })
  assert.doesNotMatch(flat, /扫码登录豆包 CLI/)
})

test('client bundle：未登录时登录区块给出「扫码登录」入口', async () => {
  const flat = await renderCardWithStatus({
    cli: { installed: true, version: '2.37.2', loggedIn: false, models: [] },
    login: { active: false },
    setup: { ready: false, pending: true, steps: [], summary: {} },
  })
  assert.match(flat, /扫码登录豆包 CLI/)
  assert.match(flat, /未登录/)
  assert.match(flat, /扫码登录/)
  // 说明必须写明「插件不读取、不存储任何凭据」
  assert.match(flat, /不读取、不存储任何凭据/)
})

test('client bundle：已登录时入口变成「重新扫码登录」', async () => {
  const flat = await renderCardWithStatus({
    cli: { installed: true, version: '2.37.2', loggedIn: true, models: ['doubao-2.1-pro'] },
    login: { active: false },
    setup: { ready: true, pending: false, steps: [], summary: {} },
  })
  assert.match(flat, /扫码登录豆包 CLI/)
  assert.match(flat, /已登录/)
  assert.match(flat, /重新扫码登录/)
})

// ── 0.5.0 修的第二个真实缺陷：CLI 与桌面端模型清单被合并成一份 ─────────────
// 现场：模型选择器里同一个上游模型出现两次（静态表友好名 + CLI 的 person-* 名）。
// 修法：宿主侧 status.models 由 catalogForBackend(effectiveBackend, …) 算出，
// 二选一；卡片只展示这一份，不再自己拼接 CLI 清单。

test('client bundle：当前生效区块展示 status.models（CLI 后端只列 CLI 清单）', async () => {
  const flat = await renderCardWithStatus({
    backend: 'auto',
    effectiveBackend: 'cli',
    models: ['deepseek-v4-flash', 'kimi-k3'],
    defaultModel: 'deepseek-v4-flash',
    cli: { installed: true, version: '2.37.2', loggedIn: true, models: ['9', 'person-deepseek-v4-1-flash-261017'] },
    setup: { ready: true, pending: false, steps: [], summary: {} },
  })
  assert.match(flat, /当前生效（只读测量值）/)
  assert.match(flat, /CLI（豆包 CLI 自己的登录态）/)
  assert.match(flat, /2：deepseek-v4-flash, kimi-k3/)
  assert.match(flat, /deepseek-v4-flash/)
})

test('client bundle：当前生效区块在 HTTP 后端时标记 HTTP 且模型清单来自静态表', async () => {
  const flat = await renderCardWithStatus({
    effectiveBackend: 'http',
    models: ['auto', 'doubao-2.1-lite'],
    defaultModel: 'doubao-2.1-lite',
    cli: { installed: true, version: '2.37.2', loggedIn: true, models: [] },
    setup: { ready: true, pending: false, steps: [], summary: {} },
  })
  assert.match(flat, /HTTP（复用桌面端 cookie）/)
  assert.match(flat, /2：auto, doubao-2\.1-lite/)
})

test('client bundle：没有可路由模型时给出可读提示而不是空白', async () => {
  const flat = await renderCardWithStatus({
    effectiveBackend: 'cli',
    models: [],
    defaultModel: 'deepseek-v4-flash',
    cli: { installed: true, version: '2.37.2', loggedIn: false, models: [] },
    setup: { ready: false, pending: false, steps: [], summary: {} },
  })
  assert.match(flat, /暂无；CLI 需先登录才会拉取清单/)
})

test('声明 dsh.client 的包必须在 exports 暴露 ./client 且目标文件存在（宿主冷启动硬校验）', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  if (pkg.dsh?.client) {
    const target = pkg.exports?.['./client']
    assert.ok(typeof target === 'string', 'exports["./client"] 缺失：宿主 client-modules 会拒绝组合并使整个 host-boot 失败')
    const resolved = new URL(`../${target.replace(/^\.\//, '')}`, import.meta.url)
    assert.ok(fs.existsSync(resolved), `exports["./client"] 指向的文件不存在: ${target}`)
    assert.ok(CLIENT_SOURCE.includes('__ModuleLoader__'), '客户端 bundle 应保持宿主 ModuleLoader 加载格式')
  }
})

// ── 0.4.3 修的真实缺陷：configForms 晚就绪时卡片停在只读形态 ───────────────
// 现场：截图里「网关选项」「上游后端」两块只有标题、没有任何下拉框与输入框。
// 原因是 `ctx.get('configForms')` 在 apply 时同步探一次，Host 的客户端插件
// 服务尚未注册就永远拿不到 → settingsScope 恒为 undefined → 走只读降级分支。

test('client bundle：configForms 晚于卡片就绪时，晚到后仍渲染出可编辑输入框', async () => {
  const { exports, react } = loadClientBundle()
  const lateCallbacks = []
  const slotRegistrations = []
  const track = handle => {
    slotRegistrations.push(handle)
    return () => {
      const index = slotRegistrations.indexOf(handle)
      if (index >= 0) slotRegistrations.splice(index, 1)
    }
  }
  const forms = {
    whileServed: (candidates, register) => {
      const dispose = register(new Set(candidates))
      return dispose
    },
    get: ns => ({ namespace: ns }),
  }
  const registeredCopy = {}
  const ctx = {
    effect: (fn) => { fn() },
    // apply 时 configForms 还没注册
    get: () => undefined,
    inject: (names, callback) => { lateCallbacks.push({ names, callback }) },
    slots: {
      inject: (name, setup) => {
        const handle = { name }
        const inner = setup()
        const unregister = track(handle)
        return () => { unregister(); if (typeof inner === 'function') inner() }
      },
      register: (entry, component) => track({ entry, component }),
    },
    locale: {
      register: (ns, copy) => { registeredCopy[ns] = copy },
      bind: ns => key => registeredCopy[ns]?.zh?.[key] ?? `${ns}:${key}`,
    },
  }
  exports.apply(ctx)
  // 宿主稍后注册 configForms，cordis 触发 inject 回调
  assert.equal(lateCallbacks.length, 1, '应通过 ctx.inject 等待 configForms')
  assert.deepEqual(lateCallbacks[0].names, ['configForms'])
  lateCallbacks[0].callback({ configForms: forms })

  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  assert.ok(section, '晚绑定后必须重新注册插槽（渲染器按 entry 身份缓存 inject 结果）')
  const props = section.entry.inject()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ setup: { ready: true, steps: [] }, cli: null, login: null }) })
  try {
    // onRerender 注册回调后，fetch 落定的 setState 会重写 box.tree
    const box = react.onRerender(section.component, props)
    box.tree = react.render(section.component, props)
    await new Promise(resolve => setTimeout(resolve, 0))
    const inputs = []
    const walk = node => {
      if (node === null || node === undefined || typeof node !== 'object') return
      // 假 react 的元素形状是 { type, props, children }（type 是标签名或组件）
      const tag = node.type ?? ''
      if (tag === 'select' || tag === 'input') inputs.push(node)
      for (const child of Array.isArray(node.children) ? node.children : []) walk(child)
    }
    walk(box.tree)
    const selects = inputs.filter(node => node.type === 'select')
    assert.ok(selects.length >= 4, `应渲染出后端与网关下拉框，实际 ${selects.length} 个 select`)
    assert.ok(inputs.some(node => node.type === 'input' && node.props?.type === 'text'), '应渲染出 cliPath/cliWorkspace 文本框')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('client bundle：留痕区块展示会话复用模式与落盘状态', async () => {
  const flat = await renderCardWithStatus({
    conversationMode: 'single',
    conversations: { count: 1, persisted: true, file: '/Users/x/.dsh-doubao/conversations.json' },
    effectiveBackend: 'cli',
    models: ['deepseek-v4-flash'],
    defaultModel: 'deepseek-v4-flash',
    cli: { installed: true, version: '2.37.2', loggedIn: true, models: ['deepseek-v4-flash'] },
  })
  assert.match(flat, /豆包侧的留痕/)
  assert.match(flat, /固定复用同一条豆包会话/)
  assert.match(flat, /1 条（进程重启后仍复用，不会新开）/)
  assert.match(flat, /已落盘/)
  // 关键告知：豆包侧历史删不掉，只能力求少留
  assert.match(flat, /没有删除会话的命令/)
})

test('client bundle：未落盘时提示重载会新开一条豆包会话', async () => {
  const flat = await renderCardWithStatus({
    conversationMode: 'per-chat',
    conversations: { count: 3, persisted: false, file: '' },
    effectiveBackend: 'http',
    models: ['auto'],
    defaultModel: 'auto',
    cli: { installed: false, version: '', loggedIn: false, models: [] },
  })
  assert.match(flat, /每个对话各一条豆包会话/)
  assert.match(flat, /仅内存（重载插件会丢，豆包侧会新开一条）/)
})

test('client bundle：签到区块展示开关/时刻/下次触发/逐账号结果', async () => {
  const flat = await renderCardWithStatus({
    effectiveBackend: 'http',
    models: ['auto'],
    defaultModel: 'auto',
    checkin: {
      enabled: true,
      hour: 8,
      minute: 10,
      nextRunAt: '2026-11-24T00:10:00.000Z',
      lastRun: '2026-11-23T00:10:03.000Z',
      lastDay: '2026-11-23',
      signedCount: 1,
      skipped: 0,
      rewardAmount: 150,
      accounts: [{ id: 'account-1', ok: true, day: '2026-11-23', rewardAmount: 150, continuousDays: 3, alreadySigned: false }],
    },
    cli: { installed: false, version: '', loggedIn: false, models: [] },
  })
  assert.match(flat, /每日自动签到/)
  assert.match(flat, /签到时刻/)
  assert.match(flat, /下一次/)
  assert.match(flat, /最近一次/)
  assert.match(flat, /成功 1 个账号/)
  assert.match(flat, /account-1：签到成功/)
  assert.match(flat, /额度 \+150/)
  assert.match(flat, /连续 3 天/)
  assert.match(flat, /立即签到/)
  // 关键告知：调用豆包真实签到接口，工作版 / 企业账号不支持
  assert.match(flat, /天天领额度/)
  assert.match(flat, /工作版 \/ 飞书企业账号/)
})

test('client bundle：签到未启用时显示未排程，失效账号带业务码', async () => {
  const flat = await renderCardWithStatus({
    effectiveBackend: 'http',
    models: ['auto'],
    defaultModel: 'auto',
    checkin: {
      enabled: false,
      hour: 8,
      minute: 10,
      nextRunAt: null,
      lastRun: null,
      lastDay: null,
      signedCount: 0,
      skipped: 0,
      accounts: [{ id: 'account-1', ok: false, day: '2026-11-23', code: 710012001 }],
    },
    cli: { installed: false, version: '', loggedIn: false, models: [] },
  })
  assert.match(flat, /未启用/)
  assert.match(flat, /还没跑过/)
  assert.match(flat, /成功 0 个账号/)
  assert.match(flat, /account-1：未签到（业务码 710012001）/)
})

test('client bundle：status.checkin 缺席时签到只读行降级为未知而不是崩', async () => {
  const flat = await renderCardWithStatus({
    effectiveBackend: 'http',
    models: ['auto'],
    defaultModel: 'auto',
    cli: { installed: false, version: '', loggedIn: false, models: [] },
  })
  // 区块标题在（表单区仍可编辑开关），只读行提示未知
  assert.match(flat, /每日自动签到/)
  assert.ok(!flat.includes('NaN'))
})

test('client bundle：卡片是「页头 + 面板 tab + 五个面板」结构（0.8.0 视觉重做）', () => {
  const { exports } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  const tree = section.component(section.entry.inject())

  // 收集全树的 className 集合，确认容器与 tab 栏都用了 CSS 类而不是内联样式
  const classes = new Set()
  const walkNode = node => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (typeof node.props?.className === 'string') {
      for (const cls of node.props.className.split(' ')) if (cls !== '') classes.add(cls)
    }
    for (const child of Array.isArray(node.children) ? node.children : []) walkNode(child)
  }
  walkNode(tree)
  assert.ok(classes.has('dsm-doubaowork-card'), '根容器要有卡片类名')
  assert.ok(classes.has('dsm-doubaowork-panels'), '要有面板 tab 栏')
  assert.ok(classes.has('dsm-doubaowork-panel-tab-active'), '默认要有一个激活的 tab')

  // 五个面板都必须挂载（hidden 只隐藏不卸载，切回去不重拉数据）
  const panels = []
  const collectPanels = node => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dsm-doubaowork-panel')) panels.push(node)
    for (const child of Array.isArray(node.children) ? node.children : []) collectPanels(child)
  }
  collectPanels(tree)
  assert.equal(panels.length, 5, '概览/网关/模型/账号/诊断五个面板都要在树上')
  const visible = panels.filter(panel => panel.props.hidden !== true)
  assert.equal(visible.length, 1, '同一时刻只应有一个面板可见')
})

test('client bundle：模板字面量样式表被注入到 <head> 且带 data-plugin-css 去重键', () => {
  // 用假 document 再加载一次 bundle，断言注入行为（真实宿主里 document 一定存在）
  const injected = []
  const fakeDocument = {
    querySelector: () => null,
    createElement: () => {
      const node = { dataset: {}, textContent: '' }
      injected.push(node)
      return node
    },
    head: { appendChild: () => {} },
  }
  const originalDocument = globalThis.document
  globalThis.document = fakeDocument
  try {
    loadClientBundle()
  } finally {
    if (originalDocument === undefined) delete globalThis.document
    else globalThis.document = originalDocument
  }
  assert.equal(injected.length, 1, '应注入一个 <style>')
  const styleTag = injected[0]
  assert.equal(styleTag.dataset.pluginCss, 'dsh-connect-doubaomax/client.css')
  assert.match(styleTag.textContent, /\.dsm-doubaowork-card\{/)
  // 面板 hidden 必须带 !important，否则类选择器的 display 会压过 UA 的 [hidden]
  assert.match(styleTag.textContent, /\.dsm-doubaowork-panel\[hidden\]\{display:none!important\}/)
})

test('client bundle：始终注册 main 全页；侧边栏行默认不注册，status.sidebarPanelEnabled 后注册', async () => {
  const { exports } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ sidebarPanelEnabled: true }) })
  try {
    exports.apply(ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
  } finally { globalThis.fetch = originalFetch }
  const main = slotRegistrations.filter(entry => entry.entry?.name === 'main')
  assert.equal(main.length, 1)
  assert.equal(main[0].entry.key, 'dsh-connect-doubaomax')
  const pageProps = main[0].entry.inject()
  assert.equal(pageProps.surface, 'page')
  assert.equal(typeof pageProps.backToConversation, 'function')
  assert.equal(typeof pageProps.onOpenSettings, 'function')
  const rows = slotRegistrations.filter(entry => entry.entry?.name === 'sidebar.panellist')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].entry.id, 'dsh-connect-doubaomax')
  assert.equal(rows[0].entry.order, 2)
  assert.equal(rows[0].entry.label(), 'DoubaoWork')
  // 图标是蓝底白色豆包图案（非空 svg），并带 aria-label
  const icon = rows[0].component({ size: 18, active: true })
  assert.equal(icon.type, 'svg')
  assert.match(icon.props['aria-label'], /豆包/)
  assert.equal(icon.props['aria-label'], 'DoubaoWork 白色豆包图标')
  assert.ok(icon.children.length >= 2)
})

test('client bundle：侧边栏行可卸载（开关关闭后只剩设置区块 + main）', () => {
  const { exports } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  // 默认（fetch 还没回来）不注册侧边栏行
  assert.equal(slotRegistrations.filter(entry => entry.entry?.name === 'sidebar.panellist').length, 0)
  assert.equal(slotRegistrations.filter(entry => entry.entry?.name === 'main').length, 1)
})

// ── 0.9.3 修的真实缺陷：设置窗刚打开（status 还没回来）就点「重新检查接入方式」──
// 现场：摘要显示「正在检查能不能用…」，HTTP 徽章/CLI 徽章都在，但模型清单是
// 「暂无」、默认模型是空、签到行消失，而且一直停在这个状态。
// 根因：POST /setup 只返回引导快照，旧代码却
//   setStatus(current => ({ ...(current ?? {}), setup: data }))
// —— current 还是 null 时，status 被替换成 { setup } 这个部分对象，
// 其它字段（models/defaultModel/cli/checkin/...）全丢，且再没有 GET 来补全。
// 修法：POST 之后统一 reloadStatus() 重拉整份 status，绝不能用 {...null} 造部分对象。

const FULL_STATUS = {
  effectiveBackend: 'http',
  models: ['auto', 'doubao-2.1-lite'],
  defaultModel: 'doubao-2.1-lite',
  cli: { installed: false, version: '', loggedIn: false, models: [] },
  checkin: { enabled: true, hour: 8, minute: 10, lastRun: null, lastDay: null, signedCount: 0, skipped: 0, accounts: [] },
  setup: { ready: true, pending: false, steps: [], summary: {} },
  login: { active: false },
}

const STATUS_URL = '/plugins/dsh-connect-doubaomax/status'
const SETUP_URL = '/plugins/dsh-connect-doubaomax/setup'
const CLI_URL = '/plugins/dsh-connect-doubaomax/cli/refresh'
const PROBE_URL = '/plugins/dsh-connect-doubaomax/keepalive/run'

function flatTextOf(node) {
  const texts = []
  const walk = current => {
    if (current === null || current === undefined || typeof current !== 'object') return
    for (const child of Array.isArray(current.children) ? current.children : []) {
      if (typeof child === 'string') texts.push(child)
      else walk(child)
    }
  }
  walk(node)
  return texts.join('|')
}

function findButtonByText(tree, label) {
  let found = null
  const walk = node => {
    if (found !== null || node === null || node === undefined || typeof node !== 'object') return
    if (node.type === 'button' && flatTextOf(node).includes(label)) { found = node; return }
    for (const child of Array.isArray(node.children) ? node.children : []) walk(child)
  }
  walk(tree)
  return found
}

test('client bundle：status 未到时点「重新检查接入方式」不再丢失模型/签到等字段（部分 status 回归）', async () => {
  const { exports, react } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  const props = section.entry.inject()
  const originalFetch = globalThis.fetch
  const calls = []
  let statusCalls = 0
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    calls.push(method + ' ' + url)
    if (url === STATUS_URL) {
      statusCalls += 1
      if (statusCalls === 1) return { ok: false, status: 503, json: async () => ({ error: 'temporarily busy' }) }
      return { ok: true, json: async () => FULL_STATUS }
    }
    if (url === SETUP_URL && method === 'POST') return { ok: true, json: async () => FULL_STATUS.setup }
    throw new Error('unexpected fetch: ' + method + ' ' + url)
  }
  try {
    const box = react.onRerender(section.component, props)
    box.tree = react.render(section.component, props)
    await new Promise(resolve => setTimeout(resolve, 0))
    // 首次 GET 失败 → 没有 status，给可重试的提示而不是假装一切正常
    let flat = flatTextOf(box.tree)
    assert.match(flat, /暂时读不到状态/)
    assert.match(flat, /重新读取状态/)
    const btn = findButtonByText(box.tree, '重新检查接入方式')
    assert.ok(btn, '应该仍能点「重新检查接入方式」')
    await btn.props.onClick()
    flat = flatTextOf(box.tree)
    assert.match(flat, /已经可以用了/)
    assert.match(flat, /2：auto, doubao-2\.1-lite/)
    assert.match(flat, /doubao-2\.1-lite/)
    assert.match(flat, /每日签到已开启（08:10）/)
    assert.doesNotMatch(flat, /暂无；CLI 需先登录才会拉取清单/)
    // POST 之后必须重拉整份 status（不是把 setup 片段拼进 status）
    assert.ok(calls.includes('POST ' + SETUP_URL))
    assert.ok(statusCalls >= 2, 'POST /setup 后应再 GET 一次 /status')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('client bundle：POST /setup 成功但重拉 status 仍失败时保持「读不到状态」，不会谎报已可用', async () => {
  const { exports, react } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  const props = section.entry.inject()
  const originalFetch = globalThis.fetch
  let statusCalls = 0
  let recover = false
  globalThis.fetch = async (url, init = {}) => {
    if (url === STATUS_URL) {
      statusCalls += 1
      if (recover && statusCalls >= 3) return { ok: true, json: async () => FULL_STATUS }
      return { ok: false, status: 503, json: async () => ({ error: 'down' }) }
    }
    if (url === SETUP_URL && init.method === 'POST') return { ok: true, json: async () => FULL_STATUS.setup }
    throw new Error('unexpected fetch: ' + url)
  }
  try {
    const box = react.onRerender(section.component, props)
    box.tree = react.render(section.component, props)
    await new Promise(resolve => setTimeout(resolve, 0))
    const refresh = findButtonByText(box.tree, '重新检查接入方式')
    await refresh.props.onClick()
    let flat = flatTextOf(box.tree)
    assert.match(flat, /暂时读不到状态/)
    assert.doesNotMatch(flat, /已经可以用了/)
    // 点重试按钮能恢复
    recover = true
    const retry = findButtonByText(box.tree, '重新读取状态')
    assert.ok(retry)
    await retry.props.onClick()
    flat = flatTextOf(box.tree)
    assert.match(flat, /已经可以用了/)
    assert.match(flat, /2：auto, doubao-2\.1-lite/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('client bundle：立即巡检只拿巡检结果，不会把整份 status 覆盖成 lastRun/results', async () => {
  const { exports, react } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  const props = section.entry.inject()
  const originalFetch = globalThis.fetch
  let statusCalls = 0
  globalThis.fetch = async (url, init = {}) => {
    if (url === STATUS_URL) {
      statusCalls += 1
      return { ok: true, json: async () => FULL_STATUS }
    }
    if (url === PROBE_URL && init.method === 'POST') {
      // 真实接口回的只是账号池快照，不含 models/setup/checkin 等字段
      return { ok: true, json: async () => ({ lastRun: '2026-12-18T12:00:00.000Z', reason: 'manual', results: {} }) }
    }
    throw new Error('unexpected fetch: ' + url)
  }
  try {
    const box = react.onRerender(section.component, props)
    box.tree = react.render(section.component, props)
    await new Promise(resolve => setTimeout(resolve, 0))
    const probe = findButtonByText(box.tree, '立即巡检')
    assert.ok(probe)
    await probe.props.onClick()
    const flat = flatTextOf(box.tree)
    assert.match(flat, /已经可以用了/)
    assert.match(flat, /2：auto, doubao-2\.1-lite/)
    assert.match(flat, /每日签到已开启（08:10）/)
    assert.ok(statusCalls >= 2, '立即巡检后应重新 GET 整份 status')
  } finally {
    globalThis.fetch = originalFetch
  }
})


function statusWithBoard() {
  const payload = JSON.parse(JSON.stringify(FULL_STATUS))
  payload.accounts = [
    { id: 'a1', label: '主号', enabled: true, health: { ok: true, status: 200 } },
    { id: 'a2', label: '小号', enabled: true, health: { ok: true, status: 200 } },
    { id: 'a3', label: '备用号', enabled: true, health: { ok: true, status: 200 } },
  ]
  payload.checkin = {
    ...payload.checkin,
    lastStatusAt: '2026-12-19T09:30:00.000Z',
    accounts: [
      {
        id: 'a1', state: 'not_signed', ok: false, day: '2026-12-19',
        checkedAt: '2026-12-19T01:00:00.000Z', refreshedAt: '2026-12-19T01:30:00.000Z',
        rewardAmount: 200, continuousDays: 3, totalAmount: 1300,
        detail: '今天还没签，稍后自动补签',
        logs: [
          { at: '2026-12-18T12:25:54.000Z', day: '2026-12-18', reason: 'manual', ok: true, state: 'signed', rewardAmount: 200, continuousDays: 3, via: 'browser' },
          { at: '2026-12-19T01:00:00.000Z', day: '2026-12-19', reason: 'scheduled', ok: false, state: 'blocked', code: 710010702, detail: '系统错误', via: 'browser' },
        ],
      },
      {
        id: 'a2', state: 'signed', ok: true, day: '2026-12-19',
        checkedAt: '2026-12-19T01:05:00.000Z', refreshedAt: '2026-12-19T01:30:00.000Z',
        rewardAmount: 150, continuousDays: 1, totalAmount: 150, detail: '',
        logs: [
          { at: '2026-12-19T01:05:00.000Z', day: '2026-12-19', reason: 'manual', ok: true, state: 'signed', rewardAmount: 150, continuousDays: 1, via: 'http' },
        ],
      },
      { id: 'a3', state: 'pending', ok: null, day: null, logs: [] },
    ],
  }
  return payload
}

test('client bundle：签到状态看板展示每个账号的状态、额度和最近签到日志', async () => {
  const flat = await renderCardWithStatus(statusWithBoard())
  assert.match(flat, /签到状态看板/)
  assert.match(flat, /每 5 分钟自动刷新签到状态（只读，不会触发领取）/)
  assert.match(flat, /最近刷新：/)
  assert.match(flat, /主号 \(a1\)/)
  assert.match(flat, /小号 \(a2\)/)
  assert.match(flat, /备用号 \(a3\)/)
  assert.match(flat, /今日还没签到/)
  assert.match(flat, /今天还没签，稍后自动补签/)
  assert.match(flat, /额度 \+200/)
  assert.match(flat, /连续 3 天/)
  assert.match(flat, /累计 1300/)
  assert.match(flat, /签到日志（2 条）/)
  assert.match(flat, /定时 · 今日受限，已暂停重试/)
  assert.match(flat, /（业务码 710010702）/)
  assert.match(flat, /官方页面：系统错误/)
  assert.match(flat, /手动 · 签到成功 · 额度 \+150 · 连续 1 天 · 接口直签/)
  assert.match(flat, /暂无签到日志/)
  assert.match(flat, /刷新状态/)
})

test('client bundle：刷新状态按钮 POST 只读刷新路由并重拉整份 status', async () => {
  const { exports, react } = loadClientBundle()
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  const props = section.entry.inject()
  const originalFetch = globalThis.fetch
  const calls = []
  let statusCalls = 0
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    calls.push(method + ' ' + url)
    if (url === STATUS_URL) {
      statusCalls += 1
      return { ok: true, json: async () => statusWithBoard() }
    }
    if (url === '/plugins/dsh-connect-doubaomax/checkin/refresh' && method === 'POST') {
      return { ok: true, json: async () => ({ refreshedAt: '2026-12-19T01:30:00.000Z' }) }
    }
    throw new Error('unexpected fetch: ' + method + ' ' + url)
  }
  try {
    const box = react.onRerender(section.component, props)
    box.tree = react.render(section.component, props)
    await new Promise(resolve => setTimeout(resolve, 0))
    const button = findButtonByText(box.tree, '刷新状态')
    assert.ok(button, '看板应有「刷新状态」按钮')
    const before = statusCalls
    await button.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.ok(calls.includes('POST /plugins/dsh-connect-doubaomax/checkin/refresh'))
    assert.ok(statusCalls >= before + 1, '刷新完成后应重拉整份 status')
    assert.match(flatTextOf(box.tree), /签到状态看板/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('client bundle：看板注册 15 秒本地重读与 5 分钟只读刷新两个定时器', async () => {
  const timers = []
  const fakeWindow = {
    setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearInterval: () => {},
  }
  const { exports, react } = loadClientBundle(fakeWindow)
  const { ctx, slotRegistrations } = makeFakeCtx()
  exports.apply(ctx)
  const section = slotRegistrations.find(entry => entry.entry?.name === 'settings.section')
  const props = section.entry.inject()
  const originalFetch = globalThis.fetch
  let statusCalls = 0
  let refreshCalls = 0
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    if (url === STATUS_URL) {
      statusCalls += 1
      return { ok: true, json: async () => statusWithBoard() }
    }
    if (url === '/plugins/dsh-connect-doubaomax/checkin/refresh' && method === 'POST') {
      refreshCalls += 1
      return { ok: true, json: async () => ({ refreshedAt: '2026-12-19T01:30:00.000Z' }) }
    }
    throw new Error('unexpected fetch: ' + method + ' ' + url)
  }
  try {
    const box = react.onRerender(section.component, props)
    box.tree = react.render(section.component, props)
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.deepEqual(timers.map(timer => timer.ms), [15000, 300000])
    assert.equal(statusCalls, 1)
    timers[0].fn()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(statusCalls, 2, '15 秒定时器只重拉本地 status')
    assert.equal(refreshCalls, 0)
    timers[1].fn()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(refreshCalls, 1, '5 分钟定时器应 POST 只读状态刷新')
    assert.ok(statusCalls >= 3, '只读刷新后应重拉 status')
  } finally {
    globalThis.fetch = originalFetch
  }
})
