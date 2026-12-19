/**
 * dsh-connect-doubaomax Web 设置卡片。
 *
 * 与 workbuddy 的 client.js 同构：打包为 `window.__ModuleLoader__.load` bundle，
 * 由 DSH Web GUI 加载；`apply(ctx)` 在设置页注册「豆包工作模式」区块，渲染
 * 网关选项（读写 settingsScope 即插件 Config）+ 账号池健康状态 + 保活巡检。
 *
 * 设计约定（对照 dsh-connect-workbuddy/lib/client.js）：
 * - 无能力探针：ctx.slots.inject('settings.section', …) 本身就是探针，宿主
 *   不声明该 slot 时静默无事，绝不因能力缺失抛错。
 * - configForms softGet：0.1.7 线提供 configForms，0.1.5 线提供 settingsScope；
 *   ctx.get() 对缺席服务返回 undefined，二者皆无时配置组降级为只读说明。
 * - 测量值不进 Config：账号健康/巡检结果来自插件路由 /plugins/<id>/status
 *   （只读 fetch），与 Config 草稿写互不覆盖。
 */
window.__ModuleLoader__.load({
  id: 'dsh-connect-doubaomax',
  factory: (require) => {
    const react = require('react')
    const h = react.createElement

    const SECTION_ID = 'dsh-connect-doubaomax'
    const LOCALE_NAMESPACE = 'settings.doubaowork'
    const NS_CANDIDATES = ['dsh-connect-doubaomax']
    const STATUS_PATH = '/plugins/dsh-connect-doubaomax/status'
    const KEEPALIVE_RUN_PATH = '/plugins/dsh-connect-doubaomax/keepalive/run'
    const CLI_REFRESH_PATH = '/plugins/dsh-connect-doubaomax/cli/refresh'
    const SETUP_PATH = '/plugins/dsh-connect-doubaomax/setup'
    const CHECKIN_RUN_PATH = '/plugins/dsh-connect-doubaomax/checkin/run'
    const CHECKIN_REFRESH_PATH = '/plugins/dsh-connect-doubaomax/checkin/refresh'
    /** 本地 status 轻量轮询（不发豆包请求）；只读 detail 状态刷新每 5 分钟一次。 */
    const CHECKIN_LOCAL_POLL_MS = 15000
    const CHECKIN_REMOTE_REFRESH_MS = 300000
    const LOGIN_START_PATH = '/plugins/dsh-connect-doubaomax/login/start'
    const LOGIN_POLL_PATH = '/plugins/dsh-connect-doubaomax/login/poll'
    const LOGIN_CANCEL_PATH = '/plugins/dsh-connect-doubaomax/login/cancel'
    /** 登录轮询节奏：1.5s 一轮，扫码成功后最迟这么久就能反馈（对齐 workbuddy 的做法）。 */
    const LOGIN_POLL_INTERVAL_MS = 1500

    /**
     * 左侧边栏快捷入口是否显示（模块级 store）。
     *
     * 宿主的 sidebar.panellist 行由**注册元数据**（options.label）生成，组件返回 null
     * 不会隐藏整行（会留下一个空白可点按钮）。所以只能按开关条件注册/卸载这一行，
     * 而这个开关的决定权放在模块级 store：apply 订阅它、卡片保存后通知它。
     * 初始 false；apply 启动时读 status.sidebarPanelEnabled 播种（Host 的答案是权威）。
     */
    let sidebarPanelWanted = false
    const sidebarPanelListeners = new Set()
    function setSidebarPanelWanted(next) {
      const wanted = next === true
      if (sidebarPanelWanted === wanted) return
      sidebarPanelWanted = wanted
      for (const listener of [...sidebarPanelListeners]) {
        try { listener() } catch {}
      }
    }
    function subscribeSidebarPanelWanted(listener) {
      sidebarPanelListeners.add(listener)
      return () => { sidebarPanelListeners.delete(listener) }
    }

    /**
     * 卡片样式表。
     *
     * 与 dsh-connect-workbuddy 同构：颜色走宿主 --dsw-alias-* 变量并带十六进制
     * 回退，尺寸走统一竖向节奏。用 <style> + data-plugin-css
     * 注入到 <head> 并去重，因此本插件仍然零构建：不产出 CSS 文件，也不需要打包器
     * 认识 CSS。
     *
     * `typeof document` 守卫是必须的：客户端单测在无 DOM 的假宿主里加载本 bundle。
     */
    const CARD_CSS = `/* ---------------------------------------------------------------------------
 * 豆包工作模式设置卡片样式。
 *
 * 与 dsh-connect-workbuddy 的 dsm-* 系统同构：颜色全部走宿主 --dsw-alias-*
 * 变量并带十六进制回退；尺寸只用 16px 竖向节奏，
 * 不靠各个区块自带 padding 去凑间距。
 *
 * 类名统一 dsm-doubaowork-* 前缀，避免与其它插件的卡片互相污染。
 * 样式由模块顶层注入到 <head>（<style data-plugin-css=...>），不走 CSS 文件，
 * 因此本插件保持零构建。
 * ------------------------------------------------------------------------- */
.dsm-doubaowork-card{
  --dsm-doubaowork-surface:var(--dsw-alias-bg-layer-1,#17181b);
  display:flex;flex-direction:column;gap:16px;margin:0;padding:16px 0 4px;
  color:var(--dsw-alias-label-primary,#e6e6e6);
  font-size:13px;line-height:1.5;
}

/* ---- 页头 ---- */
.dsm-doubaowork-head{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap;margin:0}
.dsm-doubaowork-head-copy{display:flex;flex-direction:column;gap:4px;flex:1;min-width:200px}
.dsm-doubaowork-title{margin:0;font-size:17px;font-weight:600;line-height:1.35;color:var(--dsw-alias-label-primary,#e6e6e6)}
.dsm-doubaowork-desc{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#999)}
.dsm-doubaowork-badges{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto}

/* ---- 胶囊 ---- */
.dsm-doubaowork-badge{
  display:inline-flex;align-items:center;gap:5px;flex:none;
  padding:2px 9px;border-radius:999px;font-size:12px;font-weight:500;line-height:18px;
  color:var(--dsw-alias-brand-primary,#5686fe);
  background:rgba(86,134,254,.12);border:1px solid rgba(86,134,254,.32);
  white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;
}
.dsm-doubaowork-badge-ok{
  color:var(--dsw-alias-state-success-primary,#22a06b);
  background:rgba(34,160,107,.12);border-color:rgba(34,160,107,.32);
}
.dsm-doubaowork-badge-warn{
  color:var(--dsw-alias-state-warn-primary,#f59e0b);
  background:rgba(245,158,11,.1);border-color:rgba(245,158,11,.32);
}
.dsm-doubaowork-badge-mute{
  color:var(--dsw-alias-label-secondary,#c6c9d0);
  background:transparent;border-color:var(--dsw-alias-border-l2,#3a3d45);
}

/* ---- 面板 tab 栏（吸附在卡片顶部，否则滚到池子就看不清当前所在面板）---- */
.dsm-doubaowork-panels{
  position:sticky;top:-1px;z-index:2;display:flex;align-items:stretch;gap:2px;margin:0;
  border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.24));
  background:var(--dsm-doubaowork-surface,var(--dsw-alias-bg-layer-1,#17181b));
}
.dsm-doubaowork-panel-tab{
  appearance:none;font:inherit;cursor:pointer;border:0;background:transparent;
  padding:7px 11px;margin-bottom:-1px;border-bottom:2px solid transparent;
  color:var(--dsw-alias-label-tertiary,#999);font-size:13px;font-weight:600;line-height:20px;
  white-space:nowrap;transition:color .15s,border-color .15s;
}
.dsm-doubaowork-panel-tab:hover:not(.dsm-doubaowork-panel-tab-active){color:var(--dsw-alias-label-primary,#e6e6e6)}
.dsm-doubaowork-panel-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:1px}
.dsm-doubaowork-panel-tab-active{color:var(--dsw-alias-label-primary,#e6e6e6);border-bottom-color:var(--dsw-alias-brand-primary,#5686fe)}
/* hidden 必须能压过上面的 display:flex：ID/类选择器一旦给了 display，UA 的
   [hidden]{display:none} 就失效，面板会永久绘制（workbuddy 5.20.1 踩过）。 */
.dsm-doubaowork-panel{display:flex;flex-direction:column;gap:18px;margin:0}
.dsm-doubaowork-panel[hidden]{display:none!important}

/* ---- 分组 ---- */
.dsm-doubaowork-section{display:flex;flex-direction:column;gap:10px;margin:0}
.dsm-doubaowork-section-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0}
.dsm-doubaowork-group-title{margin:0;font-size:15px;font-weight:600;line-height:1.4;color:var(--dsw-alias-label-primary,#e6e6e6)}
.dsm-doubaowork-group-desc{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary,#999)}
.dsm-doubaowork-note{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary,#c6c9d0)}
.dsm-doubaowork-hint{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary,#999)}
.dsm-doubaowork-error{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-state-error-primary,#ef4444);white-space:pre-line}
.dsm-doubaowork-ok{color:var(--dsw-alias-state-success-primary,#22a06b)}
.dsm-doubaowork-warn{margin:0;padding:9px 11px;border-radius:9px;font-size:12px;line-height:17px;
  color:var(--dsw-alias-state-warn-primary,#f59e0b);
  background:rgba(245,158,11,.09);border:1px solid rgba(245,158,11,.3)}
.dsm-doubaowork-code{
  margin:0;padding:9px 11px;border-radius:9px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
  font-size:12px;line-height:18px;white-space:pre-wrap;word-break:break-all;
  color:var(--dsw-alias-label-secondary,#c6c9d0);
  background:var(--dsw-alias-bg-layer-1,#17181b);border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.24));
}

/* ---- 开关行：整行可点，说明文字在标签下方，开关用平台原生控件只上色 ---- */
.dsm-doubaowork-switchlist{
  display:flex;flex-direction:column;margin:0;padding:0;list-style:none;
  border:1px solid var(--dsw-alias-border-l2,#3a3d45);border-radius:12px;overflow:hidden;
  background:var(--dsw-alias-bg-layer-2,#232529);
}
.dsm-doubaowork-switchrow{
  display:flex;align-items:flex-start;gap:12px;padding:12px 14px;margin:0;
  border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.24));
}
.dsm-doubaowork-switchrow:first-child{border-top:0}
.dsm-doubaowork-switchrow-copy{display:flex;flex-direction:column;gap:3px;flex:1;min-width:0}
.dsm-doubaowork-switchrow-label{font-size:13px;font-weight:500;line-height:1.45;color:var(--dsw-alias-label-primary,#e6e6e6)}
.dsm-doubaowork-switchrow-desc{font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary,#999)}
.dsm-doubaowork-switch{
  display:inline-flex;align-items:center;justify-content:center;flex:none;margin-top:2px;cursor:pointer;
}
.dsm-doubaowork-switch input{margin:0;cursor:pointer;accent-color:var(--dsw-alias-brand-primary,#5686fe)}
.dsm-doubaowork-switch input:disabled{cursor:default}

/* ---- 字段行 ---- */
.dsm-doubaowork-fields{
  display:flex;flex-direction:column;margin:0;
  border:1px solid var(--dsw-alias-border-l2,#3a3d45);border-radius:12px;overflow:hidden;
  background:var(--dsw-alias-bg-layer-2,#232529);
}
.dsm-doubaowork-field{
  display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 14px;margin:0;
  border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.24));
}
.dsm-doubaowork-field:first-child{border-top:0}
.dsm-doubaowork-field-label{flex:1 1 140px;min-width:0;font-size:13px;line-height:1.45}
.dsm-doubaowork-field-control{flex:0 1 280px;min-width:160px;display:flex;justify-content:flex-end}
.dsm-doubaowork-select,.dsm-doubaowork-input{
  appearance:none;font:inherit;font-size:13px;line-height:20px;width:100%;
  padding:5px 10px;border-radius:8px;color:var(--dsw-alias-label-primary,#e6e6e6);
  background:var(--dsw-alias-bg-layer-1,#17181b);
  border:1px solid var(--dsw-alias-border-l2,#3a3d45);
}
.dsm-doubaowork-select{cursor:pointer;padding-right:26px;
  /* 纯 CSS 箭头：不依赖宿主的图标集（不同 DSH 线图标名不同） */
  background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);
  background-position:calc(100% - 15px) 50%,calc(100% - 10px) 50%;
  background-size:5px 5px,5px 5px;background-repeat:no-repeat}
.dsm-doubaowork-select:focus-visible,.dsm-doubaowork-input:focus-visible{
  outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:1px}
.dsm-doubaowork-input::placeholder{color:var(--dsw-alias-label-dimmed,#777)}

/* ---- 只读测量值行（label + value 两端对齐）---- */
.dsm-doubaowork-kv{display:flex;align-items:baseline;gap:12px;margin:0;padding:7px 0;min-width:0}
.dsm-doubaowork-kv-label{flex:0 0 auto;font-size:12px;color:var(--dsw-alias-label-secondary,#c6c9d0)}
.dsm-doubaowork-kv-value{flex:1 1 auto;min-width:0;font-size:12px;text-align:right;
  color:var(--dsw-alias-label-primary,#e8e9ed);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsm-doubaowork-kv-value-wrap{white-space:normal;word-break:break-all;text-align:right}

/* ---- 表格（逐账号）---- */
.dsm-doubaowork-table{
  display:flex;flex-direction:column;margin:0;padding:0;list-style:none;
  border:1px solid var(--dsw-alias-border-l2,#3a3d45);border-radius:12px;overflow:hidden;
  background:var(--dsw-alias-bg-layer-2,#232529);
}
.dsm-doubaowork-table-row{
  display:flex;align-items:center;gap:10px;padding:9px 14px;margin:0;
  border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.24));font-size:13px;
}
.dsm-doubaowork-table-row:first-child{border-top:0}
.dsm-doubaowork-table-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsm-doubaowork-table-meta{flex:none;font-size:12px;color:var(--dsw-alias-label-tertiary,#999)}
.dsm-doubaowork-dot{display:inline-block;flex:none;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-dimmed,#777)}
.dsm-doubaowork-dot-ok{background:var(--dsw-alias-state-success-primary,#22a06b)}
.dsm-doubaowork-dot-bad{background:var(--dsw-alias-state-error-primary,#ef4444)}
.dsm-doubaowork-dot-warn{background:var(--dsw-alias-state-warn-primary,#f59e0b)}

/* ---- 操作条 ---- */
.dsm-doubaowork-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0}
.dsm-doubaowork-bar-status{flex:1 1 auto;min-width:0;font-size:12px;line-height:18px;
  color:var(--dsw-alias-label-tertiary,#999);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsm-doubaowork-bar-actions{display:flex;gap:8px;flex:none;margin-left:auto}

/* ---- 按钮原语 ---- */
.dsm-doubaowork-btn{
  appearance:none;font:inherit;cursor:pointer;border:1px solid transparent;border-radius:8px;
  padding:5px 14px;font-size:13px;line-height:1.5;white-space:nowrap;
}
.dsm-doubaowork-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:1px}
.dsm-doubaowork-btn:disabled{opacity:.4;cursor:default}
.dsm-doubaowork-btn-outline{
  border-color:var(--dsw-alias-border-l2,#3a3d45);color:var(--dsw-alias-label-secondary,#c6c9d0);
  background:transparent;font-weight:500;
}
.dsm-doubaowork-btn-outline:hover:not(:disabled){
  color:var(--dsw-alias-label-primary,#e6e6e6);border-color:var(--dsw-alias-label-dimmed,#777);
  background:rgba(255,255,255,.04);
}
.dsm-doubaowork-btn-primary{background:var(--dsw-alias-label-primary,#e6e6e6);color:var(--dsw-alias-bg-layer-3,#2a2c33);font-weight:600}
.dsm-doubaowork-btn-primary:hover:not(:disabled){opacity:.9}
.dsm-doubaowork-btn-ghost{border-color:transparent;color:var(--dsw-alias-brand-primary,#5686fe);background:transparent;font-weight:500}
.dsm-doubaowork-btn-ghost:hover:not(:disabled){text-decoration:underline}

/* ---- 引导步骤 ---- */
.dsm-doubaowork-steps{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.dsm-doubaowork-step{display:flex;align-items:flex-start;gap:9px;margin:0;font-size:13px;line-height:1.5}
.dsm-doubaowork-step-mark{flex:none;width:16px;text-align:center;font-weight:700}
.dsm-doubaowork-step-mark-done{color:var(--dsw-alias-state-success-primary,#22a06b)}
.dsm-doubaowork-step-mark-warn{color:var(--dsw-alias-state-warn-primary,#f59e0b)}
.dsm-doubaowork-step-mark-blocked{color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsm-doubaowork-step-mark-todo{color:var(--dsw-alias-label-dimmed,#777)}
.dsm-doubaowork-step-copy{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}
.dsm-doubaowork-step-detail{color:var(--dsw-alias-label-secondary,#c6c9d0)}

/* ---- 扫码登录 ---- */
.dsm-doubaowork-qr{display:flex;flex-direction:column;align-items:center;gap:8px;margin:0;padding:6px 0}
.dsm-doubaowork-qr-img{
  width:220px;height:220px;border-radius:10px;background:#fff;padding:8px;box-sizing:content-box;
  border:1px solid var(--dsw-alias-border-l2,#3a3d45);
}
.dsm-doubaowork-qr-wait{font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary,#c6c9d0);text-align:center}

/* ---- 左侧边栏入口打开的全页（surface=page）---- */
.dsm-doubaowork-page{box-sizing:border-box;height:100%;overflow:auto;display:flex;flex-direction:column;align-items:center;gap:14px;padding:20px clamp(16px,4vw,48px) 48px}
.dsm-doubaowork-page > *{width:100%;max-width:920px}
.dsm-doubaowork-pagebar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0}
.dsm-doubaowork-pagebar-spacer{flex:1 1 auto}
.dsm-doubaowork-hero{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:0;padding:16px 18px;border-radius:14px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);background:var(--dsw-alias-bg-layer-2,#232529)}
.dsm-doubaowork-hero .dsm-doubaowork-head-copy{flex:1 1 220px}
.dsm-doubaowork-hero-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:42px;height:42px;border-radius:11px}
.dsm-doubaowork-hero .dsm-doubaowork-title{font-size:19px}
.dsm-doubaowork-page .dsm-doubaowork-card{padding:0 0 8px}

/* ---- 一眼就能看懂的状态摘要 ---- */
.dsm-doubaowork-summary{display:flex;align-items:flex-start;gap:10px;margin:0;padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);background:var(--dsw-alias-bg-layer-2,#232529)}
.dsm-doubaowork-summary-mark{flex:none;width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;line-height:1;color:#fff;background:var(--dsw-alias-label-dimmed,#777)}
.dsm-doubaowork-summary-ok{border-color:rgba(34,160,107,.4);background:rgba(34,160,107,.08)}
.dsm-doubaowork-summary-ok .dsm-doubaowork-summary-mark{background:var(--dsw-alias-state-success-primary,#22a06b)}
.dsm-doubaowork-summary-warn{border-color:rgba(245,158,11,.4);background:rgba(245,158,11,.07)}
.dsm-doubaowork-summary-warn .dsm-doubaowork-summary-mark{background:var(--dsw-alias-state-warn-primary,#f59e0b)}
.dsm-doubaowork-summary-copy{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.dsm-doubaowork-summary-title{font-size:14px;line-height:1.4;font-weight:600}
.dsm-doubaowork-summary-text{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#c6c9d0)}

/* ---- 签到状态看板 ---- */
.dsm-doubaowork-board{display:flex;flex-direction:column;gap:10px;margin:0}
.dsm-doubaowork-board-card{margin:0;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);background:var(--dsw-alias-bg-layer-2,#232529);display:flex;flex-direction:column;gap:6px}
.dsm-doubaowork-board-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsm-doubaowork-board-name{font-size:13px;line-height:18px}
.dsm-doubaowork-board-meta{margin-left:auto;font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary,#999)}
.dsm-doubaowork-board-detail{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary,#c6c9d0);word-break:break-word}
.dsm-doubaowork-board-sub{font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary,#999);margin:0}
.dsm-doubaowork-badge-bad{border-color:rgba(239,68,68,.4);background:rgba(239,68,68,.1);color:var(--dsw-alias-state-error-primary,#ef4444)}
.dsm-doubaowork-log{list-style:none;margin:0;padding:6px 0 0;max-height:190px;overflow:auto;display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:17px;border-top:1px dashed var(--dsw-alias-border-l2,#3a3d45)}
.dsm-doubaowork-log-row{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;margin:0}
.dsm-doubaowork-log-time{color:var(--dsw-alias-label-tertiary,#999);flex:none}
.dsm-doubaowork-log-text{flex:1 1 220px;min-width:0;word-break:break-word}
`

    const CARD_CSS_ID = 'dsh-connect-doubaomax/client.css'
    if (typeof document !== 'undefined') {
      const existing = document.querySelector(`style[data-plugin-css="${CARD_CSS_ID}"]`)
      if (existing !== null) {
        existing.textContent = CARD_CSS
      } else {
        const styleTag = document.createElement('style')
        styleTag.dataset.plugin = 'dsh-connect-doubaomax'
        styleTag.dataset.pluginCss = CARD_CSS_ID
        styleTag.textContent = CARD_CSS
        document.head.appendChild(styleTag)
      }
    }

    const COPY = {
      zh: {
        'nav.panel': 'DoubaoWork',
        'card.title': 'DoubaoWork',
        'card.desc': '把豆包里的模型接到 DSH，日常对话照常用。这里可以一眼看到连接状态，也能管理账号和每日签到。',
        'tab.overview': '开始使用',
        'tab.gateway': '高级选项',
        'tab.models': '模型与后端',
        'tab.accounts': '账号与签到',
        'tab.diagnostics': '诊断',
        'hint.workMode': '首轮把 agent_mode 打开，豆包会按工作模式（自带工具、可跑多步）应答。',
        'hint.flattenHistory': '把多轮历史压成一段文本一次发出；关掉则只发最后一条用户消息。',
        'hint.poolEnabled': '请求失败时自动换下一个账号重试（仅在上游返回错误、尚未开始流式输出时生效）。',
        'hint.keepaliveEnabled': '每天定时用登录态只读探测一次，确认 cookie 没失效；不产生任何豆包会话。',
        'hint.backend': 'auto 会在豆包 CLI 已安装且已登录时优先走 CLI，否则复用桌面端 cookie 走 HTTP。切到 cli 后模型清单会改成豆包 CLI 自己上报的那一套。',
        'group.gateway': '网关选项',
        'field.conversationMode': '豆包侧会话归属',
        'field.conversationMode.single': 'single：全部共用一条豆包会话（推荐）',
        'field.conversationMode.per-chat': 'per-chat：每个 DSH 会话一条豆包记录',
        'field.workMode': '启用工作模式（agent_mode=1）',
        'field.flattenHistory': '首轮压平历史消息',
        'field.reasoningEffort': '思考强度（0-4）',
        'field.timeoutSeconds': '上游超时（秒）',
        'field.poolEnabled': '账号池故障转移（失败自动换号重试）',
        'field.keepaliveEnabled': '每日保活巡检（定时检查账号 cookie，默认关）',
        'action.save': '保存设置',
        'action.saved': '已保存',
        'action.checkNow': '立即巡检',
        'action.checking': '巡检中…',
        'group.accounts': '账号池',
        'accounts.empty': '未配置账号。请在 ~/.dsh-doubao/credentials.json 放置 cookie（或在配置文件 account 字段填写），多账号支持 accounts 数组。',
        'accounts.health.ok': '正常',
        'accounts.health.bad': '异常',
        'accounts.health.unknown': '未巡检',
        'accounts.lastRun': '上次巡检',
        'accounts.never': '从未巡检',
        'accounts.readonly': '（健康状态为只读测量值，由巡检写入 ~/.dsh-doubao/pool-state.json）',
        'group.backend': '上游后端',
        'group.effective': '当前生效（只读测量值）',
        'effective.backend': '实际使用的后端',
        'effective.backend.cli': 'CLI（豆包 CLI 自己的登录态）',
        'effective.backend.http': 'HTTP（复用桌面端 cookie）',
        'effective.models': '当前可路由模型',
        'effective.default': '默认模型',
        'effective.noModels': '（暂无；CLI 需先登录才会拉取清单）',
        'group.checkin': '每日自动签到',
        'checkin.enabled': '每日签到',
        'checkin.enabled.on': '已开启',
        'checkin.enabled.off': '已关闭',
        'checkin.time': '签到时刻',
        'checkin.next': '下一次',
        'checkin.next.none': '未启用',
        'checkin.last': '最近一次',
        'checkin.last.none': '还没跑过',
        'checkin.result': '今日结果',
        'checkin.result.value': '成功 %s 个账号',
        'checkin.result.skipped': '已跳过 %s 个（今日已签）',
        'checkin.account.ok': '签到成功',
        'checkin.account.already': '今日已签',
        'checkin.account.fail': '未签到',
        'checkin.account.pending': '未检查',
        'checkin.account.reward': '额度 +%s',
        'checkin.account.days': '连续 %s 天',
        'checkin.account.total': '累计 %s',
        'action.checkin': '立即签到',
        'action.checkingIn': '签到中…',
        'checkin.hint': '调用豆包「天天领额度」的真实签到接口：每天定时先查任务状态，未签就领取；已签过不会重复领。只支持个人豆包账号——工作版 / 飞书企业账号没有「每日签到」任务。',
        // ---- 0.9.4 签到状态看板 ----
        'group.checkin.board': '签到状态看板',
        'checkin.board.auto': '每 5 分钟自动刷新签到状态（只读，不会触发领取）',
        'checkin.board.refreshedAt': '最近刷新：%s',
        'checkin.board.neverRefreshed': '尚未刷新签到状态',
        'checkin.board.empty': '没有账号，先配置豆包账号。',
        'action.refreshStatus': '刷新状态',
        'action.refreshingStatus': '刷新中…',
        'checkin.state.signed': '签到成功',
        'checkin.state.already': '今日已签',
        'checkin.state.not_signed': '今日还没签到',
        'checkin.state.blocked': '今日受限，已暂停重试',
        'checkin.state.unavailable': '没有签到活动',
        'checkin.state.logged_out': '登录已过期',
        'checkin.state.failed': '检查失败',
        'checkin.state.no_browser': '未找到 Edge / Chrome',
        'checkin.state.client_only': '仅支持豆包电脑版',
        'checkin.state.not_ready': '签到按钮未就绪',
        'checkin.state.unverified': '结果待确认',
        'checkin.state.pending': '未检查',
        'checkin.board.logs': '签到日志（%s 条）',
        'checkin.board.logsEmpty': '暂无签到日志',
        'checkin.board.updated': '更新于 %s',
        'checkin.reason.manual': '手动',
        'checkin.reason.scheduled': '定时',
        'checkin.reason.catchup': '启动补签',
        'checkin.via.browser': '官方页面',
        'checkin.via.http': '接口直签',
        'checkin.log.code': '（业务码 %s）',
        'checkin.board.logLine': '%s · %s · %s',
        'checkin.board.readonlyHint': '状态来自豆包「天天领额度」的任务详情（只读）。签到按钮才会真正领取；签到失败后会保留业务码，方便排查。',
        'checkin.board.updatedAt': '状态刷新：%s',
        'group.trace': '豆包侧的留痕',
        'trace.mode': '会话复用模式',
        'trace.mode.single': '固定复用同一条豆包会话（推荐，留痕最少）',
        'trace.mode.perChat': '每个对话各一条豆包会话（留痕随对话数增长）',
        'trace.bound': '已记住的会话绑定',
        'trace.bound.value': '%s 条（进程重启后仍复用，不会新开）',
        'trace.persisted': '绑定落盘',
        'trace.persisted.yes': '已落盘：%s',
        'trace.persisted.no': '仅内存（重载插件会丢，豆包侧会新开一条）',
        'trace.hint': '豆包 CLI 没有删除会话的命令，历史属于豆包服务端；插件能做的只有反复复用同一条会话，把新增条数压到最少。旧记录请在豆包客户端手动删除。',
        'field.backend': '后端选择',
        'field.backend.auto': 'auto：装好 CLI 且已登录就优先 CLI，否则用 HTTP',
        'field.backend.cli': 'cli：只用豆包 CLI（需先执行 doubao login）',
        'field.backend.http': 'http：只用 HTTP 抓包（复用桌面端 cookie）',
        'field.cliPath': 'doubao 路径（留空自动探测）',
        'field.cliWorkspace': 'CLI 工作目录（留空用主目录）',
        'field.cliPermissionMode': 'CLI 权限模式',
        'field.cliPermissionMode.ask_risky': 'ask_risky（风险操作时确认，推荐）',
        'field.cliPermissionMode.ask_always': 'ask_always（始终确认）',
        'field.cliPermissionMode.always_allow': 'always_allow（全部允许）',
        'field.cliEffort': 'CLI 推理强度（留空用模型默认）',
        'field.cliEffort.default': '模型默认',
        'group.cli': '豆包 CLI',
        'cli.installed': '已安装',
        'cli.notInstalled': '未检测到',
        'cli.loggedIn': '已登录',
        'cli.notLoggedIn': '未登录（请执行 doubao login 扫码）',
        'cli.models': 'CLI 模型清单',
        'cli.noModels': '未拉取（登录后自动拉取）',
        'cli.unknown': '尚未探测',
        'action.refreshCli': '重新探测 CLI',
        'action.refreshing': '探测中…',
        'group.setup': '首次使用引导',
        'action.refreshSetup': '重新检查接入方式',
        'action.checking': '检查中…',
        'setup.ready': '接入可用',
        'setup.notReady': '尚未配置完成，模型调用会失败',
        'setup.pending': '尚未检查',
        'setup.fix': '修复步骤：',
        'setup.warn': '注意：',
        'group.login': '扫码登录豆包 CLI',
        'login.desc': '用豆包手机 App 扫码登录。登录态由豆包 CLI 自己保存，插件不读取、不存储任何凭据。',
        'action.login': '扫码登录',
        'action.loginAgain': '重新扫码登录',
        'login.starting': '正在获取二维码…',
        'login.waiting': '请用豆包 App 扫码（%ss）',
        'login.success': '登录成功，CLI 后端可用',
        'login.expired': '二维码已过期，请重新获取',
        'login.cancel': '取消',
        'login.close': '关闭',
        'login.failed': '获取二维码失败',
        'login.loggedIn': '已登录',
        'login.notLoggedIn': '未登录',
        'login.active': '扫码登录进行中',
        'hint.cli': 'CLI 后端走豆包官方 CLI 的登录态（doubao login 扫码一次），不依赖桌面端 cookie；它还自带工具执行与本地文件能力。HTTP 后端复用桌面端 cookie，约 30 天过期。',
        'group.hint': '说明',
        'hint.keepalive': '每日定时只读检查一次账号是否仍然有效（cookie 有没有过期），不产生会话。它和「每日自动签到」是两回事：签到是去领额度，巡检只是确认账号还能用。',
        'hint.saveUnsaved': '有未保存的修改',
        'error.fetch': '状态读取失败（主进程路由不可用）',

        // ---- 0.9.2：面向普通用户的摘要 / 侧边栏入口 ----
        'summary.ready.title': '已经可以用了',
        'summary.ready.desc': '模型调用已经接通，回到对话里选择豆包模型就能用。',
        'summary.notReady.title': '还差几步就能用',
        'summary.notReady.desc': '照下面的「首次使用引导」补齐就能开始对话。',
        'summary.pending.title': '正在检查能不能用…',
        'summary.pending.desc': '稍等一下；也可以点「重新检查接入方式」。',
        'summary.unknown.title': '暂时读不到状态',
        'summary.unknown.desc': '主进程路由暂时不可用，稍后再试一次。',
        'action.retryStatus': '重新读取状态',
        'summary.checkin.on': '每日签到已开启（%s）',
        'summary.checkin.off': '每日签到还没开启',
        'summary.checkin.last': '最近一次签到：%s',
        'summary.checkin.none': '还没有签到记录',
        'summary.checkin.go': '去「账号与签到」',
        'quick.accounts': '账号与签到',
        'quick.models': '模型与后端',
        'quick.gateway': '高级选项',
        'quick.tip': '常用入口：',
        'group.sidebar': '界面',
        'field.sidebarPanel': '在左侧边栏显示「豆包」入口',
        'hint.sidebarPanel': '开启后，左侧边栏（插件市场下面）会出现一个豆包图标，点一下就能打开这个页面；关掉后仍可从「设置 → 插件」进入。修改后记得点底部「保存设置」。',
        'action.openSettings': '打开插件设置',
        'action.back': '返回对话',
        'page.title': 'DoubaoWork',
        'page.hint': '这是豆包插件的完整页面；左上角可以返回对话。',
      },
      en: {
        'nav.panel': 'DoubaoWork',
        'card.title': 'DoubaoWork',
        'card.desc': 'Connects Doubao\'s models to DSH so you can keep chatting as usual. Check the connection at a glance, and manage accounts and daily check-in here.',
        'tab.overview': 'Start here',
        'tab.gateway': 'Advanced',
        'tab.models': 'Models & backend',
        'tab.accounts': 'Accounts & check-in',
        'tab.diagnostics': 'Diagnostics',
        'hint.workMode': 'Turns agent_mode on for the first turn, so Doubao answers in work mode (with its own tools and multi-step runs).',
        'hint.flattenHistory': 'Sends the whole history flattened as one text block; turn it off to send only the last user message.',
        'hint.poolEnabled': 'Retries with the next account when a request fails — only before any stream output has been written.',
        'hint.keepaliveEnabled': 'Probes each account cookie once a day with a read-only request; creates no Doubao conversations.',
        'hint.backend': 'auto prefers the CLI once it is installed and signed in, otherwise reuses the desktop cookie over HTTP. Switching to cli swaps the model list for the one the CLI reports.',
        'group.gateway': 'Gateway options',
        'field.conversationMode': 'Doubao-side conversation',
        'field.conversationMode.single': 'single: share one Doubao conversation (recommended)',
        'field.conversationMode.per-chat': 'per-chat: one Doubao conversation per DSH session',
        'field.workMode': 'Enable work mode (agent_mode=1)',
        'field.flattenHistory': 'Flatten history on first turn',
        'field.reasoningEffort': 'Thinking effort (0-4)',
        'field.timeoutSeconds': 'Upstream timeout (s)',
        'field.poolEnabled': 'Pool failover (retry on next account)',
        'field.keepaliveEnabled': 'Daily keepalive probe (off by default)',
        'action.save': 'Save settings',
        'action.saved': 'Saved',
        'action.checkNow': 'Probe now',
        'action.checking': 'Probing…',
        'group.accounts': 'Account pool',
        'accounts.empty': 'No account configured. Put a cookie into ~/.dsh-doubao/credentials.json (or the account config field); multiple accounts use an accounts array.',
        'accounts.health.ok': 'healthy',
        'accounts.health.bad': 'failing',
        'accounts.health.unknown': 'not probed',
        'accounts.lastRun': 'Last probe',
        'accounts.never': 'never',
        'accounts.readonly': ' (health is a read-only measurement written to ~/.dsh-doubao/pool-state.json)',
        'group.backend': 'Upstream backend',
        'group.effective': 'In effect now (read-only)',
        'effective.backend': 'Backend in use',
        'effective.backend.cli': 'CLI (the Doubao CLI keeps its own sign-in)',
        'effective.backend.http': 'HTTP (reuses the desktop cookie)',
        'effective.models': 'Routable models',
        'effective.default': 'Default model',
        'effective.noModels': '(none yet; the CLI list appears after sign-in)',
        'group.checkin': 'Daily auto check-in',
        'checkin.enabled': 'Daily check-in',
        'checkin.enabled.on': 'On',
        'checkin.enabled.off': 'Off',
        'checkin.time': 'Check-in time',
        'checkin.next': 'Next run',
        'checkin.next.none': 'Not scheduled',
        'checkin.last': 'Last run',
        'checkin.last.none': 'Never',
        'checkin.result': "Today's result",
        'checkin.result.value': '%s account(s) signed',
        'checkin.result.skipped': '%s skipped (already today)',
        'checkin.account.ok': 'Checked in',
        'checkin.account.already': 'Already checked in',
        'checkin.account.fail': 'Not checked in',
        'checkin.account.pending': 'Not checked',
        'checkin.account.reward': '+%s credits',
        'checkin.account.days': '%s-day streak',
        'checkin.account.total': '%s total',
        'action.checkin': 'Check in now',
        'action.checkingIn': 'Checking in…',
        'checkin.hint': 'Calls Doubao\'s real "daily credits" check-in API: once a day it reads the task state and claims the reward if it has not been claimed yet. Personal Doubao accounts only — Work / Feishu enterprise accounts have no daily check-in task.',
        // ---- 0.9.4 check-in status board ----
        'group.checkin.board': 'Check-in status board',
        'checkin.board.auto': 'Check-in status refreshes automatically every 5 minutes (read-only; never claims)',
        'checkin.board.refreshedAt': 'Last refreshed: %s',
        'checkin.board.neverRefreshed': 'Not refreshed yet',
        'checkin.board.empty': 'No accounts yet. Configure a Doubao account first.',
        'action.refreshStatus': 'Refresh status',
        'action.refreshingStatus': 'Refreshing…',
        'checkin.state.signed': 'Checked in',
        'checkin.state.already': 'Already checked in',
        'checkin.state.not_signed': 'Not checked in yet today',
        'checkin.state.blocked': 'Blocked today — retries paused',
        'checkin.state.unavailable': 'No check-in activity',
        'checkin.state.logged_out': 'Sign-in expired',
        'checkin.state.failed': 'Check failed',
        'checkin.state.no_browser': 'Edge / Chrome not found',
        'checkin.state.client_only': 'Doubao desktop app only',
        'checkin.state.not_ready': 'Check-in button not ready',
        'checkin.state.unverified': 'Result not confirmed',
        'checkin.state.pending': 'Not checked',
        'checkin.board.logs': 'Check-in log (%s entries)',
        'checkin.board.logsEmpty': 'No check-in log yet',
        'checkin.board.updated': 'Updated %s',
        'checkin.reason.manual': 'manual',
        'checkin.reason.scheduled': 'scheduled',
        'checkin.reason.catchup': 'startup catch-up',
        'checkin.via.browser': 'official page',
        'checkin.via.http': 'direct API',
        'checkin.log.code': ' (code %s)',
        'checkin.board.logLine': '%s · %s · %s',
        'checkin.board.readonlyHint': 'Status comes from the read-only task detail of Doubao’s daily credits activity. Only the check-in button claims; failed claims keep their business code for troubleshooting.',
        'checkin.board.updatedAt': 'Status refreshed: %s',
        'group.trace': 'Traces on the Doubao side',
        'trace.mode': 'Conversation reuse',
        'trace.mode.single': 'Reuse one Doubao conversation (recommended, fewest traces)',
        'trace.mode.perChat': 'One Doubao conversation per chat (traces grow with chats)',
        'trace.bound': 'Bound conversations',
        'trace.bound.value': '%s kept (survives restarts, so no new ones)',
        'trace.persisted': 'Binding storage',
        'trace.persisted.yes': 'Saved to %s',
        'trace.persisted.no': 'Memory only (reloading the plugin starts a new Doubao conversation)',
        'trace.hint': 'The Doubao CLI has no command to delete conversations; the history lives on the Doubao server. The plugin can only reuse one conversation to keep new entries to a minimum. Delete old records in the Doubao client.',
        'field.backend': 'Backend',
        'field.backend.auto': 'auto: prefer CLI when installed and signed in, else HTTP',
        'field.backend.cli': 'cli: Doubao CLI only (run doubao login first)',
        'field.backend.http': 'http: HTTP capture only (desktop cookie)',
        'field.cliPath': 'doubao path (empty = autodetect)',
        'field.cliWorkspace': 'CLI workspace (empty = home)',
        'field.cliPermissionMode': 'CLI permission mode',
        'field.cliPermissionMode.ask_risky': 'ask_risky (confirm risky ops, recommended)',
        'field.cliPermissionMode.ask_always': 'ask_always (always confirm)',
        'field.cliPermissionMode.always_allow': 'always_allow (allow everything)',
        'field.cliEffort': 'CLI reasoning effort (empty = model default)',
        'field.cliEffort.default': 'model default',
        'group.login': 'Scan to sign in',
        'login.desc': 'Scan a QR code with the Doubao mobile app to sign in. The session is kept by the Doubao CLI itself — this plugin never reads or stores any credential.',
        'action.login': 'Scan to sign in',
        'action.loginAgain': 'Scan again',
        'login.starting': 'Requesting a QR code…',
        'login.waiting': 'Scan with the Doubao app and confirm on your phone (%s s left)',
        'login.success': 'Signed in',
        'login.expired': 'The QR code expired or the sign-in was rejected',
        'login.cancel': 'Cancel',
        'login.close': 'Close',
        'login.failed': 'Sign-in failed',
        'login.loggedIn': 'signed in',
        'login.notLoggedIn': 'not signed in',
        'login.active': 'sign-in in progress',
        'group.cli': 'Doubao CLI',
        'cli.installed': 'installed',
        'cli.notInstalled': 'not found',
        'cli.loggedIn': 'signed in',
        'cli.notLoggedIn': 'not signed in (run doubao login)',
        'cli.models': 'CLI model list',
        'cli.noModels': 'not fetched (fetched automatically after sign-in)',
        'cli.unknown': 'not probed yet',
        'action.refreshCli': 'Probe CLI again',
        'action.refreshing': 'Probing…',
        'group.setup': 'Getting started',
        'action.refreshSetup': 'Check again',
        'action.checking': 'Checking…',
        'setup.ready': 'Ready to use',
        'setup.notReady': 'Not configured yet — model calls will fail',
        'setup.pending': 'Not checked yet',
        'setup.fix': 'How to fix:',
        'setup.warn': 'Note:',
        'hint.cli': 'The CLI backend uses the official Doubao CLI login (scan a QR code once with doubao login) and does not depend on the desktop cookie; it also brings tool execution and local file access. The HTTP backend reuses the desktop cookie, which expires in about 30 days.',
        'group.hint': 'Notes',
        'hint.keepalive': 'A daily read-only check that each account is still valid (the cookie has not expired). It creates no conversations. This is different from the daily check-in, which claims credits.',
        'hint.saveUnsaved': 'Unsaved changes',
        'error.fetch': 'Status unavailable (plugin route unreachable)',

        'summary.ready.title': 'Ready to use',
        'summary.ready.desc': 'Model calls are connected — pick a Doubao model in the chat and go.',
        'summary.notReady.title': 'A few steps left',
        'summary.notReady.desc': 'Follow the "Getting started" guide below to finish setup.',
        'summary.pending.title': 'Checking whether it is ready…',
        'summary.pending.desc': 'One moment — or press "Check again".',
        'summary.unknown.title': 'Status unavailable right now',
        'summary.unknown.desc': 'The plugin route did not answer; try again in a moment.',
        'action.retryStatus': 'Reload status',
        'summary.checkin.on': 'Daily check-in is on (%s)',
        'summary.checkin.off': 'Daily check-in is off',
        'summary.checkin.last': 'Last check-in: %s',
        'summary.checkin.none': 'No check-in yet',
        'summary.checkin.go': 'Go to Accounts & check-in',
        'quick.accounts': 'Accounts & check-in',
        'quick.models': 'Models & backend',
        'quick.gateway': 'Advanced',
        'quick.tip': 'Shortcuts:',
        'group.sidebar': 'Interface',
        'field.sidebarPanel': 'Show a Doubao entry in the left sidebar',
        'hint.sidebarPanel': 'When on, a Doubao icon appears in the left sidebar (below Plugin Market) and opens this page. When off, the page is still reachable from Settings → Plugins. Remember to press "Save settings".',
        'action.openSettings': 'Open plugin settings',
        'action.back': 'Back to chat',
        'page.title': 'DoubaoWork',
        'page.hint': 'This is the full Doubao plugin page; use the top-left button to go back to the chat.',
      },
    }

    /** Card body: tabbed panels over the same read-only measurements as before. */
    function Doubaocard(props) {
      const { t, settingsScope, surface, backToConversation, onOpenSettings } = props
      const isPage = surface === 'page'
      const snapshot = typeof settingsScope?.getSnapshot === 'function' ? settingsScope.getSnapshot() : undefined
      const config = snapshot?.value ?? {}
      const [draft, setDraft] = react.useState(null)
      const [savedAt, setSavedAt] = react.useState(0)
      const [status, setStatus] = react.useState(null)
      const [statusError, setStatusError] = react.useState(false)
      const [probing, setProbing] = react.useState(false)
      const [checkingIn, setCheckingIn] = react.useState(false)
      const [statusRefreshing, setStatusRefreshing] = react.useState(false)
      const [refreshing, setRefreshing] = react.useState(false)
      const [checking, setChecking] = react.useState(false)
      // 当前面板：与 workbuddy 一致用「一个文档的多个面板」而不是二选一开关格。
      // 面板全部保持挂载（hidden 只隐藏不卸载），所以切回来不会重拉数据、
      // 半填的草稿也不会丢。
      const [tab, setTab] = react.useState('overview')
      // 扫码登录本地状态机：idle → starting → waiting → success | error
      // 只放浏览器侧的展示状态，二维码字节与 loginId 都来自 Host 的 start 响应
      const [login, setLogin] = react.useState({ phase: 'idle' })

      const value = draft ?? config
      const dirty = draft !== null

      // 请求序号：越晚发出的请求序号越大。早发的 GET 晚到时不能覆盖新快照。
      const statusSeq = react.useRef(0)

      /**
       * 重新拉取整份 status（唯一允许写 status 的入口之一）。
       * 返回 true 表示已用完整快照更新；失败只置 statusError，绝不伪造部分对象。
       */
      const reloadStatus = async () => {
        const seq = statusSeq.current + 1
        statusSeq.current = seq
        try {
          const response = await fetch(STATUS_PATH, { headers: { accept: 'application/json' } })
          if (!response.ok) throw new Error(String(response.status))
          const data = await response.json()
          if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid status')
          if (seq !== statusSeq.current) return true // 已有更新的请求，丢弃过期响应
          setStatus(data)
          setStatusError(false)
          // Host 的 status 是侧边栏开关的权威来源：拿到后同步模块级 store，
          // 让 sidebar.panellist 行按开关注册/卸载。
          if (typeof data.sidebarPanelEnabled === 'boolean') setSidebarPanelWanted(data.sidebarPanelEnabled)
          return true
        } catch {
          if (seq === statusSeq.current) setStatusError(true)
          return false
        }
      }

      react.useEffect(() => {
        let alive = true
        const seq = statusSeq.current + 1
        statusSeq.current = seq
        fetch(STATUS_PATH, { headers: { accept: 'application/json' } })
          .then(response => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
          .then(data => {
            if (!alive || seq !== statusSeq.current) return
            if (data === null || typeof data !== 'object' || Array.isArray(data)) { setStatusError(true); return }
            setStatus(data)
            setStatusError(false)
            // Host 的 status 是侧边栏开关的权威来源：首次拿到后同步模块级 store，
            // 让 sidebar.panellist 行按开关注册/卸载。
            if (typeof data.sidebarPanelEnabled === 'boolean') setSidebarPanelWanted(data.sidebarPanelEnabled)
          })
          .catch(() => { if (alive && seq === statusSeq.current) setStatusError(true) })
        return () => { alive = false }
      }, [savedAt])

      const setField = (key, next) => setDraft(current => ({ ...(current ?? config), [key]: next }))

      const save = () => {
        if (draft === null || typeof settingsScope?.set !== 'function') return
        for (const key of [
          'backend', 'conversationMode', 'workMode', 'flattenHistory', 'reasoningEffort', 'timeoutSeconds',
          'poolEnabled', 'keepaliveEnabled', 'cliPath', 'cliWorkspace', 'cliPermissionMode', 'cliEffort',
          'checkinEnabled', 'checkinHour', 'checkinMinute', 'sidebarPanel',
        ]) {
          if (draft[key] !== undefined && draft[key] !== config[key]) {
            try {
              settingsScope.set(key, draft[key])
            } catch (error) {
              console.error('[dsh-connect-doubaomax] failed to save', key, error)
            }
          }
        }
        // 侧边栏入口开关：保存后立刻让侧边栏行出现/消失，不用重载。
        if (draft.sidebarPanel !== undefined) setSidebarPanelWanted(draft.sidebarPanel !== false)
        setDraft(null)
        setSavedAt(Date.now())
      }

      const probeNow = async () => {
        setProbing(true)
        try {
          const response = await fetch(KEEPALIVE_RUN_PATH, { method: 'POST', headers: { accept: 'application/json' } })
          // 这个 POST 只回巡检结果（lastRun/results），不是完整 status；
          // 不能直接 setStatus(await response.json())，否则页面会被局部对象覆盖。
          if (response.ok) await reloadStatus()
        } catch {} finally {
          setProbing(false)
        }
      }

      const refreshCli = async () => {
        setRefreshing(true)
        try {
          const response = await fetch(CLI_REFRESH_PATH, { method: 'POST', headers: { accept: 'application/json' } })
          // CLI 探测结果会改变「当前生效」的后端与模型清单（auto 下登录后切到 cli）。
          // POST 的返回值只是 cli 状态片段：不再把它拼进 status（status 还是 null 时
          // 会得到 {cli} 这种缺 models/defaultModel/setup 的部分对象，页面一直显示
          // 「正在检查能不能用…」）。统一改由 reloadStatus 取回完整快照。
          if (response.ok) await reloadStatus()
        } catch {} finally {
          setRefreshing(false)
        }
      }

      /**
       * 立即签到：POST /checkin/run。Host 侧是 force 模式（忽略「今日已签」去重），
       * 所以按钮点一次就真的访问一次豆包——这也是用户手动验证登录态的手段。
       * 返回的是新的 pending state，随后整份 status 重拉以刷新「今日结果」。
       */
      const checkinNow = async () => {
        setCheckingIn(true)
        try {
          const response = await fetch(CHECKIN_RUN_PATH, { method: 'POST', headers: { accept: 'application/json' } })
          if (response.ok) await reloadStatus()
        } catch {} finally {
          setCheckingIn(false)
        }
      }

      /** 手动刷新签到状态：调用只读的 detail 体检路由，再重拉整份 status。 */
      const refreshCheckinStatus = async () => {
        setStatusRefreshing(true)
        try {
          const response = await fetch(CHECKIN_REFRESH_PATH, { method: 'POST', headers: { accept: 'application/json' } })
          if (response.ok) await reloadStatus()
        } catch {} finally {
          setStatusRefreshing(false)
        }
      }

      const refreshSetup = async () => {
        setChecking(true)
        try {
          const response = await fetch(SETUP_PATH, { method: 'POST', headers: { accept: 'application/json' } })
          // POST /setup 只回引导快照。旧代码在这里 setStatus(current => ({ ...(current ?? {}), setup: data }))：
          // 首帧 status 还是 null 时，整份 status 被替换成 {setup} 部分对象，
          // 摘要显示「已经可以用了」但模型清单/默认模型/签到信息全部消失。
          // 所以无论 POST 结果如何，都重拉完整 status（POST 失败也要刷新一次，
          // 让用户看到最新状态而不是一直停在 pending）。
          await reloadStatus()
        } catch {} finally {
          setChecking(false)
        }
      }

      /**
       * 开始一次扫码登录：Host 拉起 `doubao login --qr=png` 并回 data URL。
       * 失败（未装 CLI / 已有登录在进行 / 输出不支持）都在这里落地成可读文案。
       */
      const startLogin = async () => {
        setLogin({ phase: 'starting' })
        try {
          const response = await fetch(LOGIN_START_PATH, { method: 'POST', headers: { accept: 'application/json' } })
          const data = await response.json()
          if (data?.ok === true && typeof data.imageDataUrl === 'string' && data.imageDataUrl !== '') {
            setLogin({
              phase: 'waiting',
              loginId: data.loginId,
              imageDataUrl: data.imageDataUrl,
              expiresAt: Date.now() + Math.max(1, Number(data.expiresInSeconds ?? 300)) * 1000,
            })
            return
          }
          setLogin({ phase: 'error', error: String(data?.error ?? t('login.failed')) })
        } catch (error) {
          setLogin({ phase: 'error', error: String(error?.message ?? error) })
        }
      }

      /** 取消进行中的登录（同时杀掉 Host 侧子进程）。 */
      const cancelLogin = async () => {
        const active = login.loginId
        setLogin({ phase: 'idle' })
        if (typeof active !== 'string') return
        try {
          await fetch(LOGIN_CANCEL_PATH, {
            method: 'POST',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify({ loginId: active }),
          })
        } catch {}
      }

      /**
       * 轮询登录结果。
       *
       * 用 effect + 定时器而不是自己写循环：卸载时 clearInterval 就能停，
       * 不会留下悬空请求。成功后补一次 status 刷新，把 CLI 区块切成已登录。
       */
      react.useEffect(() => {
        if (login.phase !== 'waiting' || typeof login.loginId !== 'string') return undefined
        let alive = true
        let timer = undefined
        const tick = async () => {
          try {
            const response = await fetch(LOGIN_POLL_PATH, {
              method: 'POST',
              headers: { accept: 'application/json', 'content-type': 'application/json' },
              body: JSON.stringify({ loginId: login.loginId }),
            })
            if (!response.ok) return
            const data = await response.json()
            if (!alive) return
            if (data?.done === true) {
              if (data.loggedIn === true) {
                setLogin({ phase: 'success' })
                // 登录态变了：把 CLI 状态与引导一并刷新，卡片即时变成「已登录」
                void refreshCli()
                void refreshSetup()
                return
              }
              setLogin({ phase: 'error', error: String(data?.error ?? t('login.expired')) })
              return
            }
          } catch {
            // 网络抖动不算失败：下一轮继续问
          }
        }
        timer = setInterval(() => { void tick() }, LOGIN_POLL_INTERVAL_MS)
        void tick()
        return () => {
          alive = false
          if (timer !== undefined) clearInterval(timer)
        }
      }, [login.phase, login.loginId])

      /** 签到状态看板定期自动刷新：15 秒重拉本地 status，每 5 分钟做一次只读 detail 体检。 */
      react.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.setInterval !== 'function') return undefined
        const localTimer = window.setInterval(() => { void reloadStatus() }, CHECKIN_LOCAL_POLL_MS)
        const remoteTimer = window.setInterval(() => { void refreshCheckinStatus() }, CHECKIN_REMOTE_REFRESH_MS)
        return () => {
          try { window.clearInterval(localTimer) } catch {}
          try { window.clearInterval(remoteTimer) } catch {}
        }
      }, [])

      /* ------------------------------------------------------------------
       * 渲染原语。
       *
       * 全部走 className（样式在模块顶层注入 <style>），不再用内联 style：
       * 内联样式既没法表达 :hover / :focus-visible，也没法跟随宿主样式变量，
       * 这就是旧卡片「一片灰字」的根源。
       * ---------------------------------------------------------------- */

      /** 分组：标题 + 可选描述 + 子元素。 */
      const group = (key, title, children, description) => h('section', { key, className: 'dsm-doubaowork-section' },
        h('div', { className: 'dsm-doubaowork-section-head' }, h('h4', { className: 'dsm-doubaowork-group-title' }, title)),
        description === undefined || description === '' ? null : h('p', { className: 'dsm-doubaowork-group-desc' }, description),
        ...(Array.isArray(children) ? children : [children]).filter(child => child !== null && child !== undefined && child !== false))

      /** 只读键值行（label 左侧、值右侧，过长省略）。 */
      const kv = (key, label, text, wrap = false) => h('div', { key, className: 'dsm-doubaowork-kv' },
        h('span', { className: 'dsm-doubaowork-kv-label' }, label),
        h('span', { className: `dsm-doubaowork-kv-value${wrap ? ' dsm-doubaowork-kv-value-wrap' : ''}` }, text))

      /** 可编辑字段行：label + 控件。 */
      const field = (key, label, control) => h('div', { key, className: 'dsm-doubaowork-field' },
        h('label', { className: 'dsm-doubaowork-field-label' }, label),
        h('div', { className: 'dsm-doubaowork-field-control' }, control))

      /** 开关行：整行说明 + 平台原生 checkbox（只给 accent-color，不自己画）。 */
      const switchRow = (key, label, description, checked, onChange, disabled = false) => h('div', { key, className: 'dsm-doubaowork-switchrow' },
        h('div', { className: 'dsm-doubaowork-switchrow-copy' },
          h('span', { className: 'dsm-doubaowork-switchrow-label' }, label),
          description === undefined || description === '' ? null : h('span', { className: 'dsm-doubaowork-switchrow-desc' }, description)),
        h('label', { className: 'dsm-doubaowork-switch' },
          h('input', { type: 'checkbox', checked: checked === true, disabled, onChange: event => onChange(event.target.checked) })))

      /** 按钮。variant: primary | outline | ghost。 */
      const button = (key, label, onClick, variant = 'outline', disabled = false) => h('button', {
        key,
        type: 'button',
        className: `dsm-doubaowork-btn dsm-doubaowork-btn-${variant}`,
        disabled,
        onClick,
      }, label)

      /** 下拉框（给 out-of-range 值一个稳定的空值 key）。 */
      const select = (options, current, onChange) => h('select', {
        className: 'dsm-doubaowork-select',
        value: current,
        onChange: event => onChange(event.target.value),
      }, options.map(([optionValue, optionLabel]) => h('option', { key: `o-${optionValue === '' ? 'default' : optionValue}`, value: optionValue }, optionLabel)))

      const input = (type, current, onChange, placeholder) => h('input', {
        className: 'dsm-doubaowork-input',
        type,
        placeholder,
        value: type === 'number' ? current : String(current ?? ''),
        onChange: event => onChange(type === 'number' ? Number(event.target.value) : event.target.value),
      })

      const note = (key, text) => h('p', { key, className: 'dsm-doubaowork-note' }, text)
      const hint = (key, text) => h('p', { key, className: 'dsm-doubaowork-hint' }, text)

      /** 面板容器：不活跃的面板保持挂载，只加 hidden。 */
      const panel = (id, children) => h('div', {
        key: `panel-${id}`,
        className: 'dsm-doubaowork-panel',
        hidden: tab !== id,
      }, ...children.filter(child => child !== null && child !== undefined && child !== false))

      /* ------------------------------------------------------------------
       * 页头：标题 + 描述 + 右侧状态徽章。
       *
       * 徽章只表达「当前实测状态」，不承担操作：后端徽章来自 status，
       * CLI 徽章来自 status.cli，两者都由 Host 侧探测产生。
       * ---------------------------------------------------------------- */
      const effectiveBackend = status?.effectiveBackend === 'cli' ? 'cli' : 'http'
      const cliInfo = status?.cli
      const badges = []
      if (status !== null && status !== undefined) {
        badges.push(h('span', {
          key: 'badge-backend',
          className: `dsm-doubaowork-badge${effectiveBackend === 'cli' ? ' dsm-doubaowork-badge-ok' : ''}`,
        }, t(`effective.backend.${effectiveBackend}`)))
        if (cliInfo !== null && cliInfo !== undefined) {
          badges.push(h('span', {
            key: 'badge-cli',
            className: `dsm-doubaowork-badge${cliInfo.loggedIn === true ? ' dsm-doubaowork-badge-ok' : ' dsm-doubaowork-badge-mute'}`,
          }, cliInfo.loggedIn === true
            ? `CLI v${cliInfo.version === '' || cliInfo.version === undefined ? '' : cliInfo.version}`
            : t('cli.notLoggedIn')))
        }
      } else {
        badges.push(h('span', { key: 'badge-unknown', className: 'dsm-doubaowork-badge dsm-doubaowork-badge-mute' },
          statusError ? t('error.fetch') : t('cli.unknown')))
      }

      const header = h('header', { key: 'head', className: `dsm-doubaowork-head${isPage ? ' dsm-doubaowork-hero' : ''}` },
        isPage ? h('span', { key: 'hero-icon', className: 'dsm-doubaowork-hero-icon' }, PluginIcon({ size: 42 })) : null,
        h('div', { className: 'dsm-doubaowork-head-copy' },
          h('h3', { className: 'dsm-doubaowork-title' }, t('card.title')),
          h('p', { className: 'dsm-doubaowork-desc' }, t('card.desc'))),
        h('div', { className: 'dsm-doubaowork-badges' }, ...badges))

      /* ---- 一眼看懂的状态摘要（普通用户第一眼就知道能不能用）---- */
      const summary = (() => {
        const setup = status?.setup
        let tone = 'pending'
        let title = t('summary.pending.title')
        let text = t('summary.pending.desc')
        let mark = '…'
        if (statusError && (status === null || status === undefined)) {
          tone = 'unknown'; title = t('summary.unknown.title'); text = t('summary.unknown.desc'); mark = '?'
        } else if (setup !== undefined && setup !== null && setup.pending !== true) {
          if (setup.ready === true) { tone = 'ok'; title = t('summary.ready.title'); text = t('summary.ready.desc'); mark = '✓' }
          else { tone = 'warn'; title = t('summary.notReady.title'); text = t('summary.notReady.desc'); mark = '!' }
        }
        const checkin = status?.checkin
        const lines = [h('span', { key: 'summary-title', className: 'dsm-doubaowork-summary-title' }, title),
          h('span', { key: 'summary-text', className: 'dsm-doubaowork-summary-text' }, text)]
        if (checkin !== undefined && checkin !== null) {
          const hour = Number(checkin.hour ?? 8)
          const minute = Number(checkin.minute ?? 10)
          const at = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
          const state = checkin.enabled === true ? t('summary.checkin.on').replace('%s', at) : t('summary.checkin.off')
          const last = typeof checkin.lastRun === 'string' && checkin.lastRun !== ''
            ? t('summary.checkin.last').replace('%s', new Date(checkin.lastRun).toLocaleString())
            : t('summary.checkin.none')
          lines.push(h('span', { key: 'summary-checkin', className: 'dsm-doubaowork-summary-text' }, `${state} · ${last}`))
        }
        const quick = []
        if ((status === null || status === undefined) && statusError) {
          quick.push(h('button', {
            key: 'quick-retry-status', type: 'button', className: 'dsm-doubaowork-btn dsm-doubaowork-btn-outline',
            onClick: () => reloadStatus(),
          }, t('action.retryStatus')))
        }
        quick.push(h('button', {
          key: 'quick-accounts', type: 'button', className: 'dsm-doubaowork-btn dsm-doubaowork-btn-ghost',
          onClick: () => setTab('accounts'),
        }, t('summary.checkin.go')))
        quick.push(h('button', {
          key: 'quick-models', type: 'button', className: 'dsm-doubaowork-btn dsm-doubaowork-btn-ghost',
          onClick: () => setTab('models'),
        }, t('quick.models')))
        if (isPage && typeof onOpenSettings === 'function') {
          quick.push(h('button', {
            key: 'quick-settings', type: 'button', className: 'dsm-doubaowork-btn dsm-doubaowork-btn-ghost',
            onClick: () => { try { onOpenSettings() } catch {} },
          }, t('action.openSettings')))
        }
        return h('div', { key: 'summary', className: `dsm-doubaowork-summary dsm-doubaowork-summary-${tone}` },
          h('span', { className: 'dsm-doubaowork-summary-mark', 'aria-hidden': true }, mark),
          h('div', { className: 'dsm-doubaowork-summary-copy' }, ...lines),
          h('div', { className: 'dsm-doubaowork-bar-actions' }, ...quick))
      })()

      /* ---- 面板一：概览（一眼摘要 + 引导 + 当前生效）---- */
      const overview = []
      overview.push(summary)
      overview.push(group('g-setup', t('group.setup'), (() => {
        const setup = status?.setup
        if (setup === undefined || setup === null || setup.pending === true) {
          return [h('p', { key: 'setup-pending', className: 'dsm-doubaowork-hint' }, t('setup.pending')),
            h('div', { key: 'setup-bar', className: 'dsm-doubaowork-bar' },
              button('setup-refresh', checking ? t('action.checking') : t('action.refreshSetup'), refreshSetup, 'outline', checking))]
        }
        const items = []
        items.push(h('div', { key: 'setup-head', className: 'dsm-doubaowork-bar' },
          h('span', {
            className: `dsm-doubaowork-badge${setup.ready === true ? ' dsm-doubaowork-badge-ok' : ' dsm-doubaowork-badge-warn'}`,
          }, setup.ready === true ? t('setup.ready') : t('setup.notReady')),
          h('div', { className: 'dsm-doubaowork-bar-actions' },
            button('setup-refresh', checking ? t('action.checking') : t('action.refreshSetup'), refreshSetup, 'outline', checking))))

        const steps = Array.isArray(setup.steps) ? setup.steps : []
        if (steps.length > 0) {
          const stepNodes = []
          for (const step of steps) {
            const mark = step.status === 'done' ? '✓' : step.status === 'warn' ? '!' : step.status === 'blocked' ? '✗' : '○'
            const markClass = step.status === 'done' ? 'done' : step.status === 'warn' ? 'warn' : step.status === 'blocked' ? 'blocked' : 'todo'
            const copy = [h('span', { key: 'd', className: 'dsm-doubaowork-step-detail' }, `${step.title}：${step.detail}`)]
            if (step.warn) copy.push(h('span', { key: 'w', className: 'dsm-doubaowork-warn' }, `${t('setup.warn')}${step.warn}`))
            if (Array.isArray(step.fix) && step.fix.length > 0) {
              copy.push(h('div', { key: 'f', className: 'dsm-doubaowork-step-copy' },
                h('span', { className: 'dsm-doubaowork-hint' }, t('setup.fix')),
                h('pre', { className: 'dsm-doubaowork-code' }, step.fix.join('\n'))))
            }
            stepNodes.push(h('li', { key: `step-${step.id}`, className: 'dsm-doubaowork-step' },
              h('span', { className: `dsm-doubaowork-step-mark dsm-doubaowork-step-mark-${markClass}` }, mark),
              h('div', { className: 'dsm-doubaowork-step-copy' }, ...copy)))
          }
          items.push(h('ul', { key: 'steps', className: 'dsm-doubaowork-steps' }, ...stepNodes))
        }
        return items
      })()))

      const effectiveNodes = []
      if (status === null || status === undefined) {
        effectiveNodes.push(h('p', { key: 'eff-unknown', className: 'dsm-doubaowork-hint' }, statusError ? t('error.fetch') : t('cli.unknown')))
      } else {
        const liveModels = Array.isArray(status.models) ? status.models : []
        effectiveNodes.push(kv('eff-1', t('effective.backend'), t(`effective.backend.${effectiveBackend}`)))
        effectiveNodes.push(kv('eff-2', t('effective.models'),
          liveModels.length === 0 ? t('effective.noModels') : `${liveModels.length}：${liveModels.join(', ')}`, true))
        effectiveNodes.push(kv('eff-3', t('effective.default'), String(status.defaultModel ?? '')))
      }
      overview.push(group('g-effective', t('group.effective'), effectiveNodes))

      /* ---- 面板二：网关（可编辑配置 + 保存）---- */
      const gateway = []
      if (settingsScope !== undefined) {
        const rows = []
        rows.push(field('f1', t('field.conversationMode'), select([
          ['single', t('field.conversationMode.single')],
          ['per-chat', t('field.conversationMode.per-chat')],
        ], value.conversationMode ?? 'single', next => setField('conversationMode', next))))
        rows.push(field('f2', t('field.reasoningEffort'), select(
          ['0', '1', '2', '3', '4'].map(level => [level, level]),
          String(value.reasoningEffort ?? '4'), next => setField('reasoningEffort', next))))
        rows.push(field('f3', t('field.timeoutSeconds'), input('number', value.timeoutSeconds ?? 300, next => setField('timeoutSeconds', next))))
        gateway.push(h('div', { key: 'gw-fields', className: 'dsm-doubaowork-fields' }, ...rows))

        const switches = []
        switches.push(switchRow('s1', t('field.workMode'), t('hint.workMode'),
          value.workMode !== false, next => setField('workMode', next)))
        switches.push(switchRow('s2', t('field.flattenHistory'), t('hint.flattenHistory'),
          value.flattenHistory !== false, next => setField('flattenHistory', next)))
        switches.push(switchRow('s3', t('field.poolEnabled'), t('hint.poolEnabled'),
          value.poolEnabled === true, next => setField('poolEnabled', next)))
        switches.push(switchRow('s4', t('field.keepaliveEnabled'), t('hint.keepaliveEnabled'),
          value.keepaliveEnabled === true, next => setField('keepaliveEnabled', next)))
        gateway.push(h('div', { key: 'gw-switches', className: 'dsm-doubaowork-switchlist' }, ...switches))
        gateway.push(group('g-sidebar', t('group.sidebar'), [
          h('div', { key: 'sidebar-switches', className: 'dsm-doubaowork-switchlist' },
            switchRow('s5', t('field.sidebarPanel'), t('hint.sidebarPanel'),
              value.sidebarPanel !== false, next => setField('sidebarPanel', next))),
        ]))
      } else {
        gateway.push(note('gw-ro', t('accounts.readonly')))
      }

      /* ---- 面板三：模型（后端选择 + CLI 探测）---- */
      const modelsPanel = []
      if (settingsScope !== undefined) {
        const rows = []
        rows.push(field('b1', t('field.backend'), select([
          ['auto', t('field.backend.auto')],
          ['cli', t('field.backend.cli')],
          ['http', t('field.backend.http')],
        ], value.backend ?? 'auto', next => setField('backend', next))))
        rows.push(field('b2', t('field.cliPath'), input('text', value.cliPath ?? '', next => setField('cliPath', next), 'doubao')))
        rows.push(field('b3', t('field.cliWorkspace'), input('text', value.cliWorkspace ?? '', next => setField('cliWorkspace', next), '~')))
        rows.push(field('b4', t('field.cliPermissionMode'), select([
          ['ask_risky', t('field.cliPermissionMode.ask_risky')],
          ['ask_always', t('field.cliPermissionMode.ask_always')],
          ['always_allow', t('field.cliPermissionMode.always_allow')],
        ], value.cliPermissionMode ?? 'ask_risky', next => setField('cliPermissionMode', next))))
        rows.push(field('b5', t('field.cliEffort'), select(
          [['', t('field.cliEffort.default')], ['none', 'none'], ['minimal', 'minimal'], ['low', 'low'],
            ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']],
          value.cliEffort ?? '', next => setField('cliEffort', next))))
        // 「上游后端」是一组互相影响的字段（选 cli 才用得到 cliPath/cliPermissionMode），
        // 所以整组包在同一个分组标题下，而不是散落在面板里。
        modelsPanel.push(group('md-backend', t('group.backend'), [
          h('div', { key: 'md-fields', className: 'dsm-doubaowork-fields' }, ...rows),
          hint('md-hint', t('hint.backend')),
        ]))
      } else {
        modelsPanel.push(note('md-ro', t('accounts.readonly')))
      }

      const cliNodes = []
      if (cliInfo === null || cliInfo === undefined) {
        cliNodes.push(h('p', { key: 'cli-unknown', className: 'dsm-doubaowork-hint' }, statusError ? t('error.fetch') : t('cli.unknown')))
      } else {
        cliNodes.push(kv('cli-1', t('cli.installed'),
          cliInfo.installed === true ? `✓ ${cliInfo.version === '' || cliInfo.version === undefined ? '' : `v${cliInfo.version}`}`.trim() : t('cli.notInstalled')))
        cliNodes.push(kv('cli-2', t('cli.loggedIn'),
          cliInfo.loggedIn === true ? `✓ ${t('cli.loggedIn')}` : t('cli.notLoggedIn')))
        const cliModels = Array.isArray(cliInfo.models) ? cliInfo.models : []
        cliNodes.push(kv('cli-3', t('cli.models'),
          cliModels.length === 0 ? t('cli.noModels') : `${cliModels.length}：${cliModels.join(', ')}`, true))
      }
      cliNodes.push(h('div', { key: 'cli-bar', className: 'dsm-doubaowork-bar' },
        h('div', { className: 'dsm-doubaowork-bar-actions' },
          button('cli-refresh', refreshing ? t('action.refreshing') : t('action.refreshCli'), refreshCli, 'outline', refreshing))))
      modelsPanel.push(group('md-cli', t('group.cli'), cliNodes))

      /* ---- 面板四：账号（池 + 扫码登录 + 签到）---- */
      const accountsPanel = []

      // 扫码登录：只在 Host 提供了 login 能力时渲染（缺席给会失败的按钮更糟）
      const loginState = status?.login
      if (loginState !== null && loginState !== undefined) {
        const loggedIn = cliInfo?.loggedIn === true
        const loginNodes = [h('p', { key: 'login-desc', className: 'dsm-doubaowork-group-desc' }, t('login.desc'))]
        if (login.phase === 'waiting') {
          const left = Math.max(0, Math.ceil(((login.expiresAt ?? 0) - Date.now()) / 1000))
          loginNodes.push(h('div', { key: 'qr', className: 'dsm-doubaowork-qr' },
            h('img', {
              className: 'dsm-doubaowork-qr-img',
              src: login.imageDataUrl,
              alt: t('login.waiting').replace('%s', ''),
              width: 220,
              height: 220,
            }),
            h('p', { className: 'dsm-doubaowork-qr-wait' }, t('login.waiting').replace('%s', String(left)))))
          loginNodes.push(h('div', { key: 'qr-bar', className: 'dsm-doubaowork-bar' },
            h('div', { className: 'dsm-doubaowork-bar-actions' },
              button('qr-cancel', t('login.cancel'), () => { void cancelLogin() }, 'outline'))))
        } else if (login.phase === 'starting') {
          loginNodes.push(h('p', { key: 'qr-starting', className: 'dsm-doubaowork-hint' }, t('login.starting')))
        } else if (login.phase === 'success') {
          loginNodes.push(h('div', { key: 'qr-ok', className: 'dsm-doubaowork-bar' },
            h('span', { className: 'dsm-doubaowork-badge dsm-doubaowork-badge-ok' }, `✓ ${t('login.success')}`),
            h('div', { className: 'dsm-doubaowork-bar-actions' },
              button('qr-again', t('action.loginAgain'), () => { void startLogin() }, 'outline'))))
        } else {
          if (login.phase === 'error') {
            loginNodes.push(h('p', { key: 'qr-err', className: 'dsm-doubaowork-error' }, `${t('login.failed')}：${login.error}`))
          }
          loginNodes.push(h('div', { key: 'qr-bar', className: 'dsm-doubaowork-bar' },
            h('span', { className: 'dsm-doubaowork-bar-status' },
              loggedIn ? `${t('login.loggedIn')}（${t('action.loginAgain')}）` : t('login.notLoggedIn')),
            h('div', { className: 'dsm-doubaowork-bar-actions' },
              button('qr-start', loggedIn ? t('action.loginAgain') : t('action.login'), () => { void startLogin() }, 'primary'))))
        }
        accountsPanel.push(group('g-login', t('group.login'), loginNodes))
      }

      // 账号池健康
      const poolNodes = []
      const list = Array.isArray(status?.accounts) ? status.accounts : []
      if (list.length === 0) {
        poolNodes.push(h('p', { key: 'pool-empty', className: 'dsm-doubaowork-hint' }, statusError ? t('error.fetch') : t('accounts.empty')))
      } else {
        const rows = []
        for (const account of list) {
          const health = account.health === null || account.health === undefined
            ? t('accounts.health.unknown')
            : account.health.ok === true ? t('accounts.health.ok') : `${t('accounts.health.bad')} (HTTP ${account.health.status})`
          const dotClass = account.health === null || account.health === undefined
            ? '' : account.health.ok === true ? ' dsm-doubaowork-dot-ok' : ' dsm-doubaowork-dot-bad'
          rows.push(h('li', { key: `acct-${account.id}`, className: 'dsm-doubaowork-table-row' },
            h('span', { className: `dsm-doubaowork-dot${dotClass}` }),
            h('span', { className: 'dsm-doubaowork-table-name' }, `${account.label} (${account.id})`),
            h('span', { className: 'dsm-doubaowork-table-meta' }, `${account.enabled ? '' : '· '}${health}`)))
        }
        poolNodes.push(h('ul', { key: 'pool-table', className: 'dsm-doubaowork-table' }, ...rows))
        const lastRun = status?.lastRun ? new Date(status.lastRun).toLocaleString() : t('accounts.never')
        poolNodes.push(kv('pool-last', t('accounts.lastRun'), lastRun))
      }
      poolNodes.push(h('div', { key: 'pool-bar', className: 'dsm-doubaowork-bar' },
        h('div', { className: 'dsm-doubaowork-bar-actions' },
          button('pool-probe', probing ? t('action.checking') : t('action.checkNow'), probeNow, 'outline', probing))))
      accountsPanel.push(group('g-accounts', t('group.accounts'), poolNodes))

      const checkin = status?.checkin
      const accountNameById = new Map((Array.isArray(status?.accounts) ? status.accounts : []).map(account => [account.id, account.label]))
      const checkinStateKey = entry => {
        const raw = entry?.state
        if (typeof raw === 'string' && raw !== '') {
          if (raw === 'error') return 'failed'
          if (raw === 'risk_blocked') return 'blocked'
          return raw
        }
        if (entry?.ok === true) return entry.alreadySigned === true ? 'already' : 'signed'
        if (entry?.ok === false) return 'failed'
        return 'pending'
      }
      const checkinStateText = entry => {
        const state = checkinStateKey(entry)
        if (state === 'signed') return t('checkin.state.signed')
        if (state === 'already') return t('checkin.state.already')
        if (state === 'not_signed') return t('checkin.state.not_signed')
        if (state === 'blocked') return t('checkin.state.blocked')
        if (state === 'unavailable') return t('checkin.state.unavailable')
        if (state === 'logged_out') return t('checkin.state.logged_out')
        if (state === 'no_browser') return t('checkin.state.no_browser')
        if (state === 'client_only') return t('checkin.state.client_only')
        if (state === 'not_ready') return t('checkin.state.not_ready')
        if (state === 'unverified') return t('checkin.state.unverified')
        if (state === 'pending') return t('checkin.state.pending')
        return t('checkin.state.failed')
      }
      const checkinStateTone = entry => {
        const state = checkinStateKey(entry)
        if (state === 'signed' || state === 'already') return 'ok'
        if (state === 'not_signed' || state === 'not_ready' || state === 'client_only' || state === 'unverified') return 'warn'
        if (state === 'pending') return 'mute'
        return 'bad'
      }
      const formatCheckinTime = value => {
        if (typeof value !== 'string' || value === '') return ''
        const date = new Date(value)
        return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
      }

      // 签到状态看板：每个账号一张卡，最新只读体检状态 + 最近签到日志。
      const boardNodes = []
      if (status === null || status === undefined) {
        boardNodes.push(h('p', { key: 'board-unknown', className: 'dsm-doubaowork-hint' }, statusError ? t('error.fetch') : t('cli.unknown')))
      } else if (checkin === undefined || checkin === null) {
        boardNodes.push(h('p', { key: 'board-unknown', className: 'dsm-doubaowork-hint' }, t('cli.unknown')))
      } else {
        const perAccount = Array.isArray(checkin.accounts) ? checkin.accounts : []
        const lastStatusAt = typeof checkin.lastStatusAt === 'string' ? formatCheckinTime(checkin.lastStatusAt) : ''
        boardNodes.push(h('div', { key: 'board-bar', className: 'dsm-doubaowork-bar' },
          h('span', { key: 'board-auto', className: 'dsm-doubaowork-bar-status' },
            t('checkin.board.auto') + ' · ' + (lastStatusAt ? t('checkin.board.refreshedAt').replace('%s', lastStatusAt) : t('checkin.board.neverRefreshed'))),
          h('div', { key: 'board-actions', className: 'dsm-doubaowork-bar-actions' },
            button('ck-refresh', statusRefreshing ? t('action.refreshingStatus') : t('action.refreshStatus'), refreshCheckinStatus, 'outline', statusRefreshing))))
        if (perAccount.length === 0) boardNodes.push(h('p', { key: 'board-empty', className: 'dsm-doubaowork-hint' }, t('checkin.board.empty')))
        const cards = []
        for (const entry of perAccount) {
          const tone = checkinStateTone(entry)
          const label = accountNameById.get(entry.id) || String(entry.id)
          const displayName = String(label) === String(entry.id) ? String(entry.id) : label + ' (' + entry.id + ')'
          const metaParts = []
          if (entry.rewardAmount !== null && entry.rewardAmount !== undefined) metaParts.push(t('checkin.account.reward').replace('%s', String(entry.rewardAmount)))
          if (entry.continuousDays !== null && entry.continuousDays !== undefined) metaParts.push(t('checkin.account.days').replace('%s', String(entry.continuousDays)))
          if (entry.totalAmount !== null && entry.totalAmount !== undefined) metaParts.push(t('checkin.account.total').replace('%s', String(entry.totalAmount)))
          const updated = formatCheckinTime(entry.refreshedAt || entry.checkedAt)
          const dotClass = 'dsm-doubaowork-dot' + (tone === 'mute' ? '' : ' dsm-doubaowork-dot-' + tone)
          const children = [
            h('div', { key: 'board-' + entry.id + '-head', className: 'dsm-doubaowork-board-head' },
              h('span', { className: dotClass }),
              h('strong', { className: 'dsm-doubaowork-board-name' }, displayName),
              h('span', { className: 'dsm-doubaowork-badge dsm-doubaowork-badge-' + tone }, checkinStateText(entry)),
              metaParts.length > 0 ? h('span', { className: 'dsm-doubaowork-board-meta' }, metaParts.join(' · ')) : null),
          ]
          if (typeof entry.detail === 'string' && entry.detail !== '') {
            children.push(h('p', { key: 'board-' + entry.id + '-detail', className: 'dsm-doubaowork-board-detail' }, entry.detail))
          }
          const subParts = []
          if (entry.day) subParts.push(String(entry.day))
          if (updated) subParts.push(t('checkin.board.updated').replace('%s', updated))
          if (subParts.length > 0) children.push(h('p', { key: 'board-' + entry.id + '-sub', className: 'dsm-doubaowork-board-sub' }, subParts.join(' · ')))
          const logs = Array.isArray(entry.logs) ? entry.logs : []
          children.push(h('p', { key: 'board-' + entry.id + '-logs-title', className: 'dsm-doubaowork-board-sub' },
            logs.length === 0 ? t('checkin.board.logsEmpty') : t('checkin.board.logs').replace('%s', String(logs.length))))
          if (logs.length > 0) {
            const logRows = []
            const recent = logs.slice(-20).slice().reverse()
            for (let index = 0; index < recent.length; index += 1) {
              const log = recent[index]
              const logTone = checkinStateTone(log)
              const logText = checkinStateText(log)
              const when = formatCheckinTime(log.at) || String(log.day ?? '')
              const reason = t('checkin.reason.' + String(log.reason ?? 'manual'))
              const parts = [t('checkin.board.logLine').replace('%s', when).replace('%s', reason).replace('%s', logText)]
              if (log.ok === true) {
                if (log.rewardAmount !== null && log.rewardAmount !== undefined) parts.push(t('checkin.account.reward').replace('%s', String(log.rewardAmount)))
                if (log.continuousDays !== null && log.continuousDays !== undefined) parts.push(t('checkin.account.days').replace('%s', String(log.continuousDays)))
              }
              if (log.ok !== true && log.code !== null && log.code !== undefined && log.code !== 0) parts.push(t('checkin.log.code').replace('%s', String(log.code)))
              if (log.via === 'browser') parts.push(t('checkin.via.browser'))
              else if (log.via === 'http') parts.push(t('checkin.via.http'))
              let line = parts.join(' · ')
              if (log.ok !== true && typeof log.detail === 'string' && log.detail !== '') line += '：' + log.detail
              logRows.push(h('li', { key: 'log-' + entry.id + '-' + String(index), className: 'dsm-doubaowork-log-row' },
                h('span', { className: 'dsm-doubaowork-dot' + (logTone === 'mute' ? '' : ' dsm-doubaowork-dot-' + logTone) }),
                h('span', { className: 'dsm-doubaowork-log-text' }, line)))
            }
            children.push(h('ul', { key: 'board-' + entry.id + '-logs', className: 'dsm-doubaowork-log' }, ...logRows))
          }
          cards.push(h('div', { key: 'board-card-' + entry.id, className: 'dsm-doubaowork-board-card' }, ...children))
        }
        if (cards.length > 0) boardNodes.push(h('div', { key: 'board-cards', className: 'dsm-doubaowork-board' }, ...cards))
        boardNodes.push(h('p', { key: 'board-hint', className: 'dsm-doubaowork-hint' }, t('checkin.board.readonlyHint')))
      }
      accountsPanel.push(group('g-board', t('group.checkin.board'), boardNodes))

      // 每日自动签到
      const checkinNodes = []
      if (settingsScope !== undefined) {
        checkinNodes.push(h('div', { key: 'ck-fields', className: 'dsm-doubaowork-fields' },
          field('ck1', t('checkin.enabled'), select([
            ['off', t('checkin.enabled.off')],
            ['on', t('checkin.enabled.on')],
          ], value.checkinEnabled === true ? 'on' : 'off', next => setField('checkinEnabled', next === 'on'))),
          field('ck2', t('checkin.time'), h('input', {
            className: 'dsm-doubaowork-input',
            type: 'time',
            value: `${String(value.checkinHour ?? 8).padStart(2, '0')}:${String(value.checkinMinute ?? 10).padStart(2, '0')}`,
            onChange: event => {
              const [hour, minute] = String(event.target.value ?? '').split(':')
              const h2 = Number(hour)
              const m2 = Number(minute)
              if (Number.isInteger(h2) && h2 >= 0 && h2 <= 23) setField('checkinHour', h2)
              if (Number.isInteger(m2) && m2 >= 0 && m2 <= 59) setField('checkinMinute', m2)
            },
          }))))
      }

      if (status === null || status === undefined) {
        checkinNodes.push(h('p', { key: 'ck-unknown', className: 'dsm-doubaowork-hint' }, statusError ? t('error.fetch') : t('cli.unknown')))
      } else if (checkin === undefined || checkin === null) {
        checkinNodes.push(h('p', { key: 'ck-unknown', className: 'dsm-doubaowork-hint' }, t('cli.unknown')))
      } else {
        checkinNodes.push(kv('ck3', t('checkin.next'),
          typeof checkin.nextRunAt === 'string' && checkin.nextRunAt !== ''
            ? new Date(checkin.nextRunAt).toLocaleString()
            : t('checkin.next.none')))
        checkinNodes.push(kv('ck4', t('checkin.last'),
          typeof checkin.lastRun === 'string' && checkin.lastRun !== ''
            ? `${new Date(checkin.lastRun).toLocaleString()}${checkin.lastDay ? `（${checkin.lastDay}）` : ''}`
            : t('checkin.last.none')))
        checkinNodes.push(kv('ck5', t('checkin.result'),
          `${t('checkin.result.value').replace('%s', String(checkin.signedCount ?? 0))}${Number(checkin.skipped ?? 0) > 0 ? `，${t('checkin.result.skipped').replace('%s', String(checkin.skipped))}` : ''}`))
        const perAccount = Array.isArray(checkin.accounts) ? checkin.accounts : []
        if (perAccount.length > 0) {
          const rows = []
          for (const entry of perAccount) {
            const stateKey = checkinStateKey(entry)
            let state
            if (stateKey === 'signed') state = t('checkin.account.ok')
            else if (stateKey === 'already') state = t('checkin.account.already')
            else if (stateKey === 'not_signed') state = t('checkin.state.not_signed')
            else if (stateKey === 'blocked') state = t('checkin.state.blocked')
            else if (stateKey === 'unavailable') state = t('checkin.state.unavailable')
            else if (stateKey === 'logged_out') state = t('checkin.state.logged_out')
            else if (stateKey === 'no_browser') state = t('checkin.state.no_browser')
            else if (stateKey === 'client_only') state = t('checkin.state.client_only')
            else if (stateKey === 'not_ready') state = t('checkin.state.not_ready')
            else if (stateKey === 'unverified') state = t('checkin.state.unverified')
            else if (stateKey === 'pending') state = t('checkin.account.pending')
            else state = `${t('checkin.account.fail')}${entry.code !== null && entry.code !== undefined && entry.code !== 0 ? `（业务码 ${entry.code}）` : ''}${entry.detail ? `：${entry.detail}` : ''}`
            const tone = checkinStateTone(entry)
            const dotClass = tone === 'mute' ? '' : ' dsm-doubaowork-dot-' + tone
            const meta = []
            if (entry.ok === true) {
              if (entry.rewardAmount !== null && entry.rewardAmount !== undefined) meta.push(t('checkin.account.reward').replace('%s', String(entry.rewardAmount)))
              if (entry.continuousDays !== null && entry.continuousDays !== undefined) meta.push(t('checkin.account.days').replace('%s', String(entry.continuousDays)))
            }
            if (entry.day) meta.push(String(entry.day))
            rows.push(h('li', { key: `ck-${entry.id}`, className: 'dsm-doubaowork-table-row' },
              h('span', { className: `dsm-doubaowork-dot${dotClass}` }),
              h('span', { className: 'dsm-doubaowork-table-name' }, `${entry.id}：${state}`),
              h('span', { className: 'dsm-doubaowork-table-meta' }, meta.join(' · '))))
          }
          checkinNodes.push(h('ul', { key: 'ck-table', className: 'dsm-doubaowork-table' }, ...rows))
        }
        checkinNodes.push(h('div', { key: 'ck-bar', className: 'dsm-doubaowork-bar' },
          h('div', { className: 'dsm-doubaowork-bar-actions' },
            button('ck-run', checkingIn ? t('action.checkingIn') : t('action.checkin'), checkinNow, 'outline', checkingIn))))
        checkinNodes.push(h('p', { key: 'ck-hint', className: 'dsm-doubaowork-hint' }, t('checkin.hint')))
      }
      accountsPanel.push(group('g-checkin', t('group.checkin'), checkinNodes))

      /* ---- 面板五：诊断（留痕 + 说明）---- */
      const diagnostics = []
      const traceNodes = []
      if (status === null || status === undefined) {
        traceNodes.push(h('p', { key: 'trace-unknown', className: 'dsm-doubaowork-hint' }, statusError ? t('error.fetch') : t('cli.unknown')))
      } else {
        const mode = String(status.conversationMode ?? 'single') === 'per-chat' ? 'perChat' : 'single'
        const bound = Number(status.conversations?.count ?? 0)
        const persisted = status.conversations?.persisted === true
        traceNodes.push(kv('trace-1', t('trace.mode'), t(`trace.mode.${mode}`), true))
        traceNodes.push(kv('trace-2', t('trace.bound'), t('trace.bound.value').replace('%s', String(bound))))
        traceNodes.push(kv('trace-3', t('trace.persisted'),
          persisted ? t('trace.persisted.yes').replace('%s', String(status.conversations?.file ?? '')) : t('trace.persisted.no'), true))
        traceNodes.push(h('p', { key: 'trace-hint', className: 'dsm-doubaowork-hint' }, t('trace.hint')))
      }
      diagnostics.push(group('g-trace', t('group.trace'), traceNodes))

      diagnostics.push(group('g-hints', t('group.hint'), [
        h('p', { key: 'hint-cli', className: 'dsm-doubaowork-hint' }, t('hint.cli')),
        h('p', { key: 'hint-keepalive', className: 'dsm-doubaowork-hint' }, t('hint.keepalive')),
      ]))

      /* ---- tab 栏 + 面板 + 底部保存条 ---- */
      const tabs = [
        ['overview', t('tab.overview')],
        ['gateway', t('tab.gateway')],
        ['models', t('tab.models')],
        ['accounts', t('tab.accounts')],
        ['diagnostics', t('tab.diagnostics')],
      ]
      const tabBar = h('div', { key: 'tabs', className: 'dsm-doubaowork-panels', role: 'tablist' },
        ...tabs.map(([id, label]) => h('button', {
          key: `tab-${id}`,
          type: 'button',
          role: 'tab',
          'aria-selected': tab === id,
          className: `dsm-doubaowork-panel-tab${tab === id ? ' dsm-doubaowork-panel-tab-active' : ''}`,
          onClick: () => setTab(id),
        }, label)))

      const saveBar = settingsScope === undefined ? null : h('div', { key: 'savebar', className: 'dsm-doubaowork-bar' },
        h('span', { className: 'dsm-doubaowork-bar-status' }, dirty ? t('hint.saveUnsaved') : ''),
        h('div', { className: 'dsm-doubaowork-bar-actions' },
          button('save', savedAt > 0 && !dirty ? t('action.saved') : t('action.save'), save, 'primary', !dirty)))

      const card = h('div', { className: 'dsm-doubaowork-card' },
        header,
        tabBar,
        panel('overview', overview),
        panel('gateway', gateway),
        panel('models', modelsPanel),
        panel('accounts', accountsPanel),
        panel('diagnostics', diagnostics),
        saveBar)

      if (!isPage) return card

      // 全页形态（左侧边栏入口点进来）：顶栏给一个「返回对话」按钮 + 打开插件设置。
      const pageBar = h('div', { key: 'pagebar', className: 'dsm-doubaowork-pagebar' },
        typeof backToConversation === 'function'
          ? button('page-back', `← ${t('action.back')}`, () => { try { backToConversation() } catch {} }, 'outline')
          : null,
        h('span', { className: 'dsm-doubaowork-hint' }, t('page.hint')),
        h('span', { className: 'dsm-doubaowork-pagebar-spacer' }),
        typeof onOpenSettings === 'function'
          ? button('page-settings', t('action.openSettings'), () => { try { onOpenSettings() } catch {} }, 'ghost')
          : null)

      return h('div', { key: 'page', className: 'dsm-doubaowork-page' }, pageBar, card)
    }

    /** 设置页导航图标 / 侧边栏图标 / 全页 hero 共用：蓝底圆角方块 + 白色豆包脸图案。 */
    function PluginIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        role: 'img', 'aria-label': 'DoubaoWork 白色豆包图标',
        style: { borderRadius: '22.7%', display: 'block', opacity: props?.active === false ? 0.75 : 1 },
      },
      h('rect', { x: 0, y: 0, width: 24, height: 24, rx: 6.5, fill: '#5686FE' }),
      h('path', {
        d: 'M12 5.2c-1.3 0-2.4.7-3.2 1.7-.5-.1-.9-.2-1.4-.2-2.8 0-4.9 2.2-4.9 5.1 0 3.9 3.3 6.4 9.5 6.4s9.5-2.5 9.5-6.4c0-2.9-2.1-5.1-4.9-5.1-.5 0-.9.1-1.4.2-.8-1-1.9-1.7-3.2-1.7z',
        fill: '#FFFFFF',
      }),
      h('path', { d: 'M12 5.2c-.6 1.4-.5 2.7 0 3.8M9.2 6.8c-.6 1.1-.6 2.2-.3 3.1M14.8 6.8c.6 1.1.6 2.2.3 3.1',
        stroke: '#5686FE', strokeWidth: 1.15, strokeLinecap: 'round', fill: 'none' }),
      h('circle', { cx: 9.1, cy: 13.3, r: 1.05, fill: '#5686FE' }),
      h('circle', { cx: 14.9, cy: 13.3, r: 1.05, fill: '#5686FE' }),
      h('path', { d: 'M10.2 15.4c1.1 1.1 2.5 1.1 3.6 0', stroke: '#5686FE', strokeWidth: 1.25, strokeLinecap: 'round', fill: 'none' }))
    }

    /* ------------------------------------------------------------------------
     * 打开插件设置页（从侧边栏全页点「打开插件设置」时用）。
     * 宿主没有公开的 openSettings 服务；设置壳的 sidebar.settings 槽带一个 store
     * 座位，store.create() 得到的实例上有 actions.openSection(id)。拿不到时退回
     * DOM：点开设置触发按钮，再按 label 找到我们这一行点进去。
     * 全部 try/catch：从点击事件里抛错不能连累整个页面。
     * ---------------------------------------------------------------------- */
    function openPluginSettings(get, sectionId, label, doc) {
      try {
        const slots = typeof get === 'function' ? get('slots') : undefined
        if (slots !== undefined && typeof slots.entries === 'function') {
          let seat
          try { seat = slots.entries('sidebar.settings')[0]?.store } catch {}
          if (seat !== null && typeof seat === 'object' && typeof seat.create === 'function') {
            try {
              const instance = seat.create()
              if (typeof instance?.actions?.openSection === 'function') {
                instance.actions.openSection(sectionId)
                return true
              }
              if (typeof instance?.actions?.open === 'function') instance.actions.open()
            } catch {}
          }
        }
      } catch {}
      try {
        if (doc === undefined || doc === null) return false
        if (doc.querySelector('[data-shortcut-modal="settings"]') === null) {
          const trigger = Array.from(doc.querySelectorAll('button[aria-haspopup="dialog"][aria-expanded]'))
            .find(button => button.getAttribute('aria-expanded') !== 'true')
          if (trigger === undefined) return false
          trigger.click()
        }
        const want = String(label ?? '').trim()
        if (want === '') return false
        let clicked = false
        const tryClick = () => {
          if (clicked) return
          try {
            const scope = doc.querySelector('[data-shortcut-modal="settings"]') ?? doc
            const row = Array.from(scope.querySelectorAll('button')).find(button => (button.textContent ?? '').trim() === want)
            if (row !== undefined) { clicked = true; row.click() }
          } catch {}
        }
        for (const delay of [0, 60, 70, 80, 90]) {
          try { window.setTimeout(tryClick, delay) } catch { tryClick() }
        }
        return true
      } catch { return false }
    }

    function apply(ctx) {
      try {
        ctx.effect(() => ctx.locale.register(LOCALE_NAMESPACE, COPY), 'dsh-connect-doubaomax: settings copy')
        const t = ctx.locale.bind(LOCALE_NAMESPACE)
        const softGet = name => { try { return ctx.get?.(name) } catch { return undefined } }
        const backToConversation = () => {
          const layout = softGet('layout')
          if (layout !== undefined && typeof layout.selectPanel === 'function') layout.selectPanel(null)
        }
        const openSettingsSection = () => openPluginSettings(softGet, SECTION_ID, t('nav.panel'), typeof document === 'undefined' ? undefined : document)
        let settingsScope
        let liveDisposers = []
        let panelDisposers = []

        const registerSlots = () => {
          const disposers = []
          disposers.push(ctx.slots.inject('settings.section', () => {
            const inner = []
            inner.push(ctx.slots.register({
              name: 'settings.section',
              id: SECTION_ID,
              order: 36,
              label: () => t('nav.panel'),
              locale: LOCALE_NAMESPACE,
              inject: () => ({ t, settingsScope, surface: 'settings' }),
            }, Doubaocard))
            try {
              const iconInject = ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
                name: 'settings.section.icon',
                id: SECTION_ID,
                locale: LOCALE_NAMESPACE,
              }, iconProps => PluginIcon(iconProps)))
              if (typeof iconInject === 'function') inner.push(iconInject)
            } catch (error) {
              console.error('[dsh-connect-doubaomax] settings nav icon failed (page unaffected):', error)
            }
            return () => {
              for (const dispose of inner) try { dispose() } catch {}
            }
          }))
          return disposers
        }

        // 全页（main 槽，key=SECTION_ID）：始终注册，与侧边栏行开关无关。
        // 侧边栏入口点进来看到的就是它；页面内再给「返回对话」「打开插件设置」。
        const registerMainPage = () => {
          try {
            return ctx.slots.inject('main', () => ctx.slots.register({
              name: 'main',
              key: SECTION_ID,
              locale: LOCALE_NAMESPACE,
              inject: () => ({
                t,
                ...(settingsScope === undefined ? {} : { settingsScope }),
                surface: 'page',
                backToConversation,
                onOpenSettings: openSettingsSection,
              }),
            }, Doubaocard))
          } catch (error) {
            console.error('[dsh-connect-doubaomax] full page failed to register (host provider unaffected):', error)
            return undefined
          }
        }

        // 左侧边栏快捷入口（sidebar.panellist 行）：只按开关注册/卸载。
        // 行由注册元数据（options.label）生成，图标由同 id 的组件渲染 {size,active}。
        const registerPanelRow = () => {
          const disposers = []
          try {
            disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
              name: 'sidebar.panellist',
              id: SECTION_ID,
              order: 2,
              label: () => t('nav.panel'),
              locale: LOCALE_NAMESPACE,
            }, PluginIcon)))
          } catch (error) {
            console.error('[dsh-connect-doubaomax] sidebar panel row failed to register (host provider unaffected):', error)
          }
          return disposers
        }

        // 侧边栏开关的订阅：先 dispose 旧的，再按 wanted 重新注册（key/id 不可重复注册）。
        const syncPanelRegistration = () => {
          for (const dispose of panelDisposers) try { dispose() } catch {}
          panelDisposers = []
          if (!sidebarPanelWanted) return
          panelDisposers = registerPanelRow()
        }

        const rebind = () => {
          for (const dispose of liveDisposers) try { dispose() } catch {}
          liveDisposers = []
          liveDisposers = registerSlots()
        }

        /**
         * 绑定 Host 的配置表单服务。
         *
         * 两个坑都在这里踩过：
         *  1. 只 `ctx.get('configForms')` 探一次。Host 的 configForms 是客户端
         *     插件注册的服务，卡片 apply 时它未必已就绪——拿到 undefined 就再也
         *     不重试，于是「网关选项」「上游后端」两块只剩标题、没有任何输入框
         *     （settingsScope 恒为 undefined，走的是只读降级分支）。
         *  2. 即便拿到服务，命名空间也要等 Host 真正开始 serve 才可读；渲染器按
         *     entry 对象身份缓存 inject 结果，所以晚绑定时必须**先卸载旧注册再
         *     重新注册**，否则页面停在首帧的只读形态。
         *
         * 因此：先用 `ctx.inject(['configForms'], …)` 等这个服务本身出现，再用
         * `whileServed` 跟随命名空间的 served 边沿；两者都就绪前保持只读降级，
         * 让卡片至少能显示状态与按钮。
         */
        const bindForms = (forms) => {
          if (forms === undefined || typeof forms.whileServed !== 'function') {
            // 老宿主（0.1.5 线）只有 settingsScope，没有 configForms
            const legacy = forms?.get?.(NS_CANDIDATES[0]) ?? ctx.get?.('settingsScope')
            if (legacy !== undefined) settingsScope = legacy
            rebind()
            return
          }
          ctx.effect(() => forms.whileServed(NS_CANDIDATES, served => {
            const ns = NS_CANDIDATES.find(candidate => served.has(candidate)) ?? [...served].find(entry => /doubaowork/i.test(entry))
            settingsScope = ns === undefined ? undefined : forms.get(ns)
            rebind()
            return () => {
              for (const dispose of liveDisposers) try { dispose() } catch {}
              liveDisposers = []
            }
          }), 'dsh-connect-doubaomax: settings namespace binding')
          rebind()
        }

        // 页面与侧边栏入口：先订阅开关（从 Host status 播种），再注册页面。
        ctx.effect(() => subscribeSidebarPanelWanted(syncPanelRegistration), 'dsh-connect-doubaomax: sidebar panel switch')
        registerMainPage()
        syncPanelRegistration()
        ;(async () => {
          try {
            const response = await fetch(STATUS_PATH, { headers: { accept: 'application/json' } })
            if (!response.ok) return
            const data = await response.json()
            if (data !== null && data !== undefined && typeof data.sidebarPanelEnabled === 'boolean') {
              setSidebarPanelWanted(data.sidebarPanelEnabled === true)
            }
          } catch {}
        })()

        const inlineForms = ctx.get?.('configForms')
        if (inlineForms !== undefined) {
          bindForms(inlineForms)
        } else {
          // 服务尚未出现：先按只读形态渲染（卡片至少可用），等它就绪后重建插槽
          rebind()
          if (typeof ctx.inject === 'function') {
            ctx.inject(['configForms'], formsCtx => {
              bindForms(formsCtx?.configForms ?? formsCtx?.get?.('configForms'))
            })
          }
        }
      } catch (error) {
        console.error('[dsh-connect-doubaomax] client card failed to load (host provider unaffected):', error)
      }
    }

    const exports = { name: 'dsh-connect-doubaomax-client', inject: ['slots', 'locale'], apply }
    return exports
  },
})
