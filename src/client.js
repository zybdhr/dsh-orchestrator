window.__ModuleLoader__.load({id: 'dsh-local-orchestrator', factory: require => {
  const React = require('react');
  const h = React.createElement;
  const {useState, useEffect} = React;
  const labels = {draft: '待执行', pending: '等待依赖', running: '执行中', reviewing: '独立审核中', completed: '已通过', failed: '失败', interrupted: '已中断', paused: '已暂停', blocked: '需要处理', cancelled: '已取消'};
  const css = `
    .dsho{max-width:1100px;width:100%;flex:1;min-height:0;overflow-y:auto;box-sizing:border-box;margin:0 auto;padding:24px;color:var(--dsw-alias-label-primary,inherit);font:inherit}
    .dsho-shell{display:flex;flex-direction:column;flex:1;min-height:0;height:100%;width:100%;overflow:hidden}
    .dsho-tabs{display:flex;flex:none;gap:8px;padding:12px 24px;border-bottom:1px solid #8883}
    .dsho-tabs button{font:inherit;color:inherit;border:1px solid #8885;border-radius:8px;background:transparent;padding:7px 12px;cursor:pointer}
    .dsho-tabs button[aria-selected=true]{background:#657de018;border-color:#657de0}
    .dsho-content{display:flex;flex:1;min-height:0;overflow:hidden}
    .dsho h2{font-size:22px;margin:0 0 12px}
    .dsho p{line-height:1.7;opacity:.8}
    .dsho button,.dsho select,.dsho input,.dsho textarea{font:inherit;color:inherit;background:var(--dsw-alias-bg-module-platform,transparent);border:1px solid #8886;border-radius:8px;padding:7px 10px}
    .dsho button{cursor:pointer}
    .dsho button:disabled{cursor:default;opacity:.4}
    .dsho .dsho-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:12px 0}
    .dsho .dsho-card{border:1px solid #8885;border-radius:12px;margin:14px 0;padding:16px}
    .dsho summary{cursor:pointer;line-height:1.8}
    .dsho .dsho-title{font-weight:600}
    .dsho .dsho-muted{opacity:.65;font-size:12px;overflow-wrap:anywhere}
    .dsho table{border-collapse:collapse;width:100%;font-size:13px}
    .dsho th,.dsho td{text-align:left;padding:9px 6px;border-bottom:1px solid #8883;vertical-align:top}
    .dsho .dsho-table{overflow:auto}
    .dsho pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:360px;overflow:auto;font:inherit;font-size:12px;line-height:1.6}
    .dsho .dsho-error{color:#df6549}
    .dsho .dsho-completed{color:#26916b}
    .dsho .dsho-running,.dsho .dsho-reviewing{color:#657de0}
    .dsho .dsho-settings{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px}
    .dsho label{display:grid;gap:6px;font-size:13px}
    .dsho textarea{min-height:90px;width:100%;box-sizing:border-box}
    .dsho .dsho-chip{display:inline-block;border:1px solid #8884;border-radius:6px;padding:2px 6px;font-size:12px}
    .dsho .dsho-notice{border-left:3px solid #657de0;padding-left:12px}
    .dsho .dsho-model-row{border:1px solid #8883;border-radius:10px;padding:12px;margin:10px 0}
    .dsho .dsho-model-row-head{display:flex;align-items:center;gap:8px;min-width:0;margin-bottom:8px}
    .dsho .dsho-model-alias{font-weight:600;font-size:13px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dsho .dsho-model-fields{display:grid;grid-template-columns:minmax(170px,1.2fr) minmax(170px,1fr) minmax(130px,.7fr);gap:10px;align-items:end}
    .dsho .dsho-model-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}
    .dsho .dsho-model-actions button{font-size:12px;padding:4px 8px}
    @media(max-width:720px){
    .dsho .dsho-model-fields{grid-template-columns:1fr}
    }
  `;
  // macOS 视觉层：系统字体栈、系统强调色、便笺式控件与轻描边；
  // 追加在既有样式之后，只覆盖视觉属性，不改动布局结构与抽屉宽度计算。
  const macosCss = `
    .dsho-shell,.dsho-v2,.dsho-records{
      --mac-accent:#0a84ff;--mac-accent-soft:color-mix(in srgb,var(--mac-accent) 10%,transparent);
      --mac-line:color-mix(in srgb,currentColor 11%,transparent);--mac-line-strong:color-mix(in srgb,currentColor 18%,transparent);
      --mac-field:color-mix(in srgb,currentColor 3%,transparent);--mac-field-strong:color-mix(in srgb,currentColor 5.5%,transparent);
      --mac-danger:#ff453a;--mac-green:#30d158;--mac-orange:#ff9f0a;--mac-purple:#bf5af2;
      --mac-radius:8px;--mac-shadow:0 10px 30px rgba(0,0,0,.12),0 1px 3px rgba(0,0,0,.08);
      font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display","Segoe UI Variable Text","Segoe UI",
        "PingFang SC","Hiragino Sans GB","Microsoft YaHei UI","Noto Sans CJK SC",system-ui,sans-serif;
      font-feature-settings:"kern","liga","ss01";-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
    }
    .dsho-v2,.dsho-records{--dsho-accent:var(--mac-accent);--dsho-line:var(--mac-line);--dsho-soft:var(--mac-field)}
    /* 文字必须继承宿主主题；旧样式里写死的深色值在深色模式下会与背景同色。 */
    .dsho-v2,.dsho-v2 *,.dsho-records,.dsho-records *,.dsho,.dsho *{color:inherit}
    .dsho-v2:not([data-theme]){color:var(--dsw-alias-label-primary,inherit)!important}
    @media(prefers-color-scheme:dark){
      .dsho-v2,.dsho-records{--dsho-surface:var(--dsw-alias-bg-layer-1,#1c1c1e)!important;--mac-accent:#0a84ff;
        --mac-field:rgba(255,255,255,.055);--mac-field-strong:rgba(255,255,255,.09);--mac-line:rgba(255,255,255,.11);--mac-line-strong:rgba(255,255,255,.18)}
      .dsho-v2 button,.dsho-records button,.dsho button{background:linear-gradient(180deg,#ffffff0a,#ffffff02),var(--dsho-surface)!important}
      .dsho-v2 button:hover:not(:disabled),.dsho-records button:hover:not(:disabled),.dsho button:hover:not(:disabled){background:#ffffff12!important}
      .dsho-segmented button[aria-pressed=true]{background:#ffffff1f!important;color:#fff!important}
      .dsho-flow-svg .dsho-node-card{stroke:rgba(255,255,255,.16)!important}
      .dsho-canvas{background-image:radial-gradient(circle,rgba(255,255,255,.09) .7px,transparent .7px)!important}
      .dsho-confirmation-backdrop{background:rgba(0,0,0,.5)!important}
      .dsho-workspace-top{background:rgba(255,255,255,.025)!important}
      .dsho-monitor-stages{background:rgba(255,255,255,.03)!important}
    }
    .dsho h2,.dsho-v2 h2,.dsho-records h2{font-weight:650;letter-spacing:-.024em}
    .dsho-v2 h3,.dsho-records h3,.dsho-settings-heading h2{font-weight:620;letter-spacing:-.014em}
    .dsho-settings-heading{padding:6px 22px 12px}
    .dsho-settings-heading h2{font-size:20px;margin:0 0 4px}
    .dsho-settings-heading p{font-size:12px;opacity:.58;margin:0}
    .dsho-v2tabs{gap:26px;padding:0 22px;min-height:40px;border-bottom:1px solid var(--mac-line)}
    .dsho-v2tabs button{border:0!important;border-bottom:2px solid transparent!important;border-radius:0!important;background:none!important;
      padding:11px 1px!important;font-size:13px!important;font-weight:510;color:inherit!important;opacity:.55}
    .dsho-v2tabs button:hover{opacity:.85}
    .dsho-v2tabs button[aria-selected=true]{opacity:1!important;color:var(--mac-accent)!important;border-bottom-color:var(--mac-accent)!important;font-weight:600!important}
    .dsho-modebar{padding:12px 22px!important;border-bottom:1px solid var(--mac-line)}
    .dsho-segmented{display:flex;gap:2px;padding:2px;background:var(--mac-field-strong);border:0;border-radius:7px}
    .dsho-segmented button{border:0!important;background:none!important;border-radius:5px!important;padding:4px 14px!important;font-size:12px!important;
      font-weight:500;color:inherit;opacity:.7;box-shadow:none!important}
    .dsho-segmented button[aria-pressed=true],.dsho-segmented button[aria-selected=true]{background:var(--dsho-surface)!important;opacity:1;
      box-shadow:0 1px 2px rgba(0,0,0,.14),0 0 0 .5px rgba(0,0,0,.06)!important;color:inherit!important}
    .dsho-v2body{padding:16px 22px 24px!important}
    .dsho-v2card{border:1px solid var(--mac-line)!important;border-radius:10px!important;box-shadow:0 1px 1.5px rgba(0,0,0,.03);margin-bottom:14px!important}
    .dsho-v2 h3{font-size:14px!important;margin:0 0 10px!important}
    .dsho-v2bar,.dsho-v2 .dsho-v2bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .dsho-v2 button,.dsho-records button,.dsho button,.dsho select,.dsho input,.dsho textarea,
    .dsho-v2 select,.dsho-v2 input,.dsho-v2 textarea,.dsho-records select{
      font-family:inherit;border:1px solid var(--mac-line-strong)!important;border-radius:6px!important;
      background:var(--dsho-surface)!important;color:inherit!important;box-shadow:0 1px 1px rgba(0,0,0,.03)}
    .dsho-v2 button,.dsho-records button,.dsho button{padding:5px 12px!important;font-size:12px!important;font-weight:500;line-height:1.45;
      background:linear-gradient(180deg,#ffffff14,#00000005),var(--dsho-surface)!important;transition:background .12s,border-color .12s,opacity .12s}
    .dsho-v2 button:hover:not(:disabled),.dsho-records button:hover:not(:disabled),.dsho button:hover:not(:disabled){background:var(--mac-field)!important}
    .dsho-v2 button:active:not(:disabled),.dsho-records button:active:not(:disabled),.dsho button:active:not(:disabled){background:var(--mac-field-strong)!important}
    .dsho-v2 input,.dsho-v2 select,.dsho-v2 textarea,.dsho-records select,.dsho select{
      padding:5px 9px!important;font-size:12px!important;min-height:28px;background:var(--dsho-surface)!important;
      border-color:var(--mac-line-strong)!important;border-radius:6px!important;box-shadow:inset 0 1px 1px rgba(0,0,0,.03)}
    .dsho-v2 textarea,.dsho textarea{line-height:1.6;padding:7px 9px!important}
    .dsho-v2 select,.dsho-records select,.dsho select{appearance:none;-webkit-appearance:none;padding-right:26px!important;cursor:pointer;
      background-image:url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' fill='none' stroke='%238e8e93' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M1 1l4 4 4-4'/%3E%3C/svg%3E")!important;
      background-position:right 10px center!important;background-size:10px 6px!important;background-repeat:no-repeat!important}
    .dsho-v2 label>select,.dsho label>select,.dsho-v2grid select{width:100%}
    .dsho-v2 .dsho-workspace-top select,.dsho-workspace-top select{width:auto!important}
    .dsho-v2 input:focus,.dsho-v2 select:focus,.dsho-v2 textarea:focus,.dsho-records select:focus,.dsho select:focus{
      outline:none!important;border-color:var(--mac-accent)!important;box-shadow:0 0 0 3px color-mix(in srgb,var(--mac-accent) 22%,transparent)!important}
    .dsho-v2 button:focus-visible,.dsho-records button:focus-visible{outline:none!important;box-shadow:0 0 0 3px color-mix(in srgb,var(--mac-accent) 30%,transparent)!important}
    .dsho-v2 input[type=checkbox],.dsho-v2check input,.dsho-v2tool input[type=checkbox],.dsho input[type=checkbox]{
      appearance:none;-webkit-appearance:none;width:15px!important;height:15px!important;min-height:0;padding:0!important;margin:0;flex:none;
      border-radius:4px!important;border:1px solid var(--mac-line-strong)!important;background:var(--dsho-surface)!important;
      display:inline-grid;place-content:center;cursor:pointer;box-shadow:0 1px 1px rgba(0,0,0,.04)!important}
    .dsho-v2 input[type=checkbox]::after,.dsho input[type=checkbox]::after{content:"";width:8px;height:4.5px;transform:rotate(-45deg) translate(.5px,-1px);
      border-left:1.8px solid #fff;border-bottom:1.8px solid #fff;opacity:0}
    .dsho-v2 input[type=checkbox]:checked,.dsho input[type=checkbox]:checked{background:var(--mac-accent)!important;border-color:var(--mac-accent)!important}
    .dsho-v2 input[type=checkbox]:checked::after,.dsho input[type=checkbox]:checked::after{opacity:1}
    .dsho-v2 button.primary,.dsho button.primary,.dsho-v2 .dsho-save,.dsho .dsho-save{
      background:var(--mac-accent)!important;border-color:var(--mac-accent)!important;color:#fff!important;font-weight:560;
      box-shadow:0 1px 2px rgba(0,0,0,.16),inset 0 1px 0 #ffffff2e!important}
    .dsho-v2 button.primary:hover:not(:disabled),.dsho button.primary:hover:not(:disabled){filter:brightness(1.06)}
    .dsho-v2 button.danger,.dsho button.danger{color:var(--mac-danger)!important}
    .dsho-v2 button.danger:hover:not(:disabled),.dsho button.danger:hover:not(:disabled){background:color-mix(in srgb,var(--mac-danger) 10%,var(--dsho-surface))!important;border-color:color-mix(in srgb,var(--mac-danger) 50%,transparent)!important}
    .dsho-v2 button:disabled,.dsho button:disabled{opacity:.42!important;box-shadow:none!important}
    .dsho-v2grid label{font-size:12px!important;font-weight:500;opacity:.92;gap:6px!important}
    .dsho-v2 .dsho-muted,.dsho .dsho-muted,.dsho-records .dsho-muted{font-size:11.5px!important;line-height:1.7!important;opacity:.58!important}
    .dsho-v2notice,.dsho .dsho-notice{border:0!important;border-left:0!important;border-radius:7px!important;background:var(--mac-accent-soft)!important;
      padding:9px 12px!important;font-size:12px!important;line-height:1.65}
    .dsho-v2state{border:0!important;border-radius:20px!important;padding:1px 9px!important;font-size:10.5px!important;font-weight:560;background:var(--mac-field-strong)!important}
    .dsho-v2state.is-running,.dsho-v2state.is-ready{color:var(--mac-accent)!important;background:var(--mac-accent-soft)!important}
    .dsho-v2state.is-completed{color:var(--mac-green)!important;background:color-mix(in srgb,var(--mac-green) 12%,transparent)!important}
    .dsho-v2state.is-blocked,.dsho-v2state.is-failed,.dsho-v2state.is-interrupted{color:var(--mac-danger)!important;background:color-mix(in srgb,var(--mac-danger) 11%,transparent)!important}
    .dsho-v2error,.dsho-error{color:var(--mac-danger)!important;font-size:12px}
    .dsho-v2runs button{background:var(--dsho-surface)!important;border-color:var(--mac-line)!important}
    .dsho-v2runs button.is-selected{border-color:color-mix(in srgb,var(--mac-accent) 55%,transparent)!important;background:var(--mac-accent-soft)!important}
    .dsho-workspace{border-color:var(--mac-line)!important;border-radius:10px!important;background:var(--dsho-surface);box-shadow:0 1px 2px rgba(0,0,0,.04)}
    .dsho-workspace-top{padding:9px 12px!important;gap:6px;background:color-mix(in srgb,currentColor 1.6%,var(--dsho-surface))!important}
    .dsho-workspace-top select{border-color:transparent!important;background:transparent!important;box-shadow:none!important;font-weight:600!important;font-size:13px!important}
    .dsho-workspace-top select:hover{background:var(--mac-field)!important}
    .dsho-workspace-top button{font-size:11.5px!important}
    .dsho-canvas{background-size:22px 22px!important;background-image:radial-gradient(circle,color-mix(in srgb,currentColor 13%,transparent) .7px,transparent .7px)!important}
    .dsho-flow-svg .dsho-node-card{fill:var(--dsho-surface)!important;stroke:var(--mac-line-strong)!important;stroke-width:1!important;
      filter:drop-shadow(0 1px 2px rgba(0,0,0,.07)) drop-shadow(0 6px 14px rgba(0,0,0,.05))}
    .dsho-flow-svg .is-selected .dsho-node-card{stroke:var(--mac-accent)!important;stroke-width:1.8!important}
    .dsho-flow-svg .dsho-svg-identity{fill:var(--mac-accent)!important;opacity:.9!important}
    .dsho-canvas-controls{border-color:var(--mac-line)!important;border-radius:8px!important;box-shadow:var(--mac-shadow)!important;padding:3px!important}
    .dsho-canvas-controls button{border:0!important;background:none!important;box-shadow:none!important;padding:4px 8px!important}
    .dsho-canvas-controls button:hover{background:var(--mac-field)!important}
    .dsho-inspector{border-left-color:var(--mac-line)!important;background:var(--dsho-surface)!important}
    .dsho-inspector-head{padding-bottom:10px!important;margin-bottom:12px!important}
    .dsho-identity-heading{padding-bottom:14px!important;border-bottom:1px solid var(--mac-line)}
    .dsho-identity-heading h3{font-size:16px!important;margin:0 0 3px!important}
    .dsho-identity-content{gap:26px!important;padding:18px 2px!important}
    .dsho-identity-content h4{font-size:12px!important;text-transform:none;letter-spacing:.01em;opacity:.55;font-weight:600!important;margin-bottom:12px!important}
    .dsho-identity-runtime{border-left-color:var(--mac-line)!important;padding-left:26px!important}
    .dsho-identity-actions{border-top-color:var(--mac-line)!important;padding-top:14px!important}
    .dsho-identity-card{box-shadow:0 1px 2px rgba(0,0,0,.04)!important;transition:box-shadow .15s,transform .15s}
    .dsho-identity-card:hover{box-shadow:0 8px 24px rgba(0,0,0,.08)!important}
    .dsho-identity-card h4{font-size:15px!important}
    .dsho-identity-card .dsho-environment-icon{color:var(--mac-accent)!important;background:var(--mac-accent-soft)!important;border:0!important;border-radius:8px!important}
    .dsho-environment{padding:16px 18px!important;border-radius:10px!important;box-shadow:0 1px 2px rgba(0,0,0,.03)}
    .dsho-environment-icon{border:0!important;background:var(--mac-field-strong)!important;border-radius:7px!important;width:32px!important;height:32px!important;font-size:14px}
    .dsho-environment-name h4{font-size:14px!important;margin-bottom:2px!important}
    .dsho-environment-checks{border-top-color:var(--mac-line)!important;font-size:11px!important;gap:16px!important}
    .dsho-cli-chip{border-radius:20px!important;border:0!important;background:var(--mac-field-strong)!important;font-size:10px!important;font-weight:560;padding:1px 8px!important}
    .dsho-cli-chip.claude-code{background:color-mix(in srgb,var(--mac-green) 14%,transparent)!important;color:color-mix(in srgb,var(--mac-green) 70%,currentColor)!important}
    .dsho-chip{border:0!important;border-radius:20px!important;background:var(--mac-field-strong)!important;font-size:10px!important;padding:1px 8px!important}
    .dsho-model-row{border-color:var(--mac-line)!important;border-radius:9px!important;background:color-mix(in srgb,currentColor 1.2%,var(--dsho-surface))!important}
    .dsho-model-picker{border-radius:11px!important;box-shadow:0 18px 48px rgba(0,0,0,.18),0 0 0 .5px rgba(0,0,0,.08)!important}
    .dsho-picker-search input{border-radius:7px!important;background:var(--mac-field)!important}
    .dsho-picker-options button{border-radius:6px!important;background:none!important;box-shadow:none!important;border:0!important}
    .dsho-picker-options button:hover,.dsho-picker-options button[aria-selected=true]{background:var(--mac-accent-soft)!important}
    .dsho-template-menu>summary{border-radius:6px!important;border-color:var(--mac-line-strong)!important}
    .dsho-template-menu-items{border-radius:9px!important;box-shadow:var(--mac-shadow)!important;padding:4px!important}
    .dsho-template-menu-items button{border-radius:5px!important;background:none!important;border:0!important;box-shadow:none!important;padding:6px 9px!important}
    .dsho-template-menu-items button:hover{background:var(--mac-accent)!important;color:#fff!important}
    .dsho-run-monitor{border-color:var(--mac-line)!important;border-radius:10px!important;box-shadow:0 1px 2px rgba(0,0,0,.03)}
    .dsho-monitor-head{padding:15px 18px!important;border-bottom-color:var(--mac-line)!important}
    .dsho-monitor-stages{background:color-mix(in srgb,currentColor 1.8%,var(--dsho-surface))!important;border-right-color:var(--mac-line)!important;padding:10px 8px!important}
    .dsho-monitor-stages button{border-radius:6px!important;padding:8px 9px!important;margin:1px 0!important;box-shadow:none!important;background:none!important;border:0!important}
    .dsho-monitor-stages button[aria-pressed=true]{background:var(--mac-accent-soft)!important;color:var(--mac-accent)!important}
    .dsho-monitor-table th{font-size:10px!important;font-weight:560;letter-spacing:.03em;text-transform:uppercase;opacity:.48!important}
    .dsho-monitor-table th,.dsho-monitor-table td{border-bottom-color:var(--mac-line)!important}
    .dsho-monitor-table tr[aria-selected=true],.dsho-monitor-table tr[role=button]:hover{background:var(--mac-accent-soft)!important}
    .dsho-result-summary,.dsho-v2notice,.dsho-md pre,.dsho-monitor-detail pre{background:var(--mac-field)!important;border-radius:7px!important}
    .dsho-collaboration-message{border-left:0!important;border-radius:7px!important;background:var(--mac-field)!important}
    .dsho-collaboration-message.is-user{background:var(--mac-accent-soft)!important}
    .dsho-collaboration-message.is-agent{background:color-mix(in srgb,var(--mac-green) 9%,transparent)!important}
    .dsho-confirmation-dialog{border:0!important;border-radius:12px!important;box-shadow:0 24px 80px rgba(0,0,0,.32),0 0 0 .5px rgba(0,0,0,.12)!important}
    .dsho-confirmation-dialog header,.dsho-confirmation-dialog footer{border-color:var(--mac-line)!important;padding:14px 18px!important}
    .dsho-confirmation-backdrop{background:rgba(0,0,0,.28)!important;backdrop-filter:saturate(140%) blur(8px)}
    .dsho-records button,.dsho-records select{border-radius:6px!important}
    .dsho-terminal-dialog{border-radius:12px!important;box-shadow:0 24px 80px rgba(0,0,0,.3)!important}
    .dsho-workflow-entry select{border-radius:6px!important;border-color:var(--mac-line-strong)!important}
    .dsho-v2toollist{border-color:var(--mac-line)!important;border-radius:8px!important}
    .dsho-v2tool,.dsho-v2check{border-radius:6px!important}
    .dsho-v2tool:hover,.dsho-v2check:hover{background:var(--mac-field)!important}
    .dsho-md code{border:0!important;border-radius:4px!important;background:var(--mac-field-strong)!important}
    .dsho table th{font-weight:560!important;opacity:.6}
    .dsho th,.dsho td{border-bottom-color:var(--mac-line)!important}
    .dsho-v2page>div{min-width:0}
    /* 旧版 CLI 模型编辑器（.dsho 容器）沿用同一套 macOS 视觉，避免出现两套控件。 */
    .dsho:not(.dsho-shell){--dsho-accent:var(--mac-accent);--dsho-surface:var(--dsw-alias-bg-layer-1,#fff)}
    .dsho:not(.dsho-shell) input,.dsho:not(.dsho-shell) select,.dsho:not(.dsho-shell) textarea{height:auto!important;min-height:28px!important;
      border:1px solid var(--mac-line-strong)!important;border-radius:6px!important;background:var(--dsho-surface)!important;padding:5px 9px!important;font-size:12px!important}
    .dsho:not(.dsho-shell) .dsho-model-input button{border-radius:6px!important}
    .dsho .dsho-provider-card,.dsho .dsho-unified-models,.dsho .dsho-model-row{border-color:var(--mac-line)!important;border-radius:10px!important;
      background:color-mix(in srgb,currentColor 1.4%,var(--dsho-surface))!important}
    .dsho .dsho-provider-head h4,.dsho .dsho-model-alias{letter-spacing:-.01em}
    .dsho .dsho-chip,.dsho .dsho-cli-chip{border:0!important;border-radius:20px!important;background:var(--mac-field-strong)!important}
    .dsho .dsho-add-model{border-radius:6px!important;border-color:var(--mac-line-strong)!important;background:var(--dsho-surface)!important;color:inherit!important}
    .dsho .dsho-add-model:hover{background:var(--mac-field)!important}
    .dsho .dsho-notice{border-radius:7px!important;background:var(--mac-accent-soft)!important}
    .dsho .dsho-model-picker{border:0!important;box-shadow:0 18px 48px rgba(0,0,0,.18),0 0 0 .5px rgba(0,0,0,.1)!important;border-radius:11px!important}
    .dsho .dsho-picker-search button{border:0!important;background:none!important;box-shadow:none!important}
    .dsho .dsho-picker-options button{border-radius:6px!important}
    .dsho .dsho-picker-options button:hover,.dsho .dsho-picker-options button[aria-selected=true]{background:var(--mac-accent-soft)!important}
    @media(prefers-reduced-motion:reduce){.dsho *{transition:none!important}}
  `;
  // 选项卡图标（线性 SF Symbols 风格），只做视觉装饰，不参与可访问名称。
  const TAB_GLYPHS = {
    canvas: [['rect', {x: 3, y: 3, width: 7, height: 7, rx: 1.6}], ['rect', {x: 14, y: 3, width: 7, height: 7, rx: 1.6}],
      ['rect', {x: 3, y: 14, width: 7, height: 7, rx: 1.6}], ['rect', {x: 14, y: 14, width: 7, height: 7, rx: 1.6}]],
    identities: [['circle', {cx: 9, cy: 8, r: 3.4}], ['path', {d: 'M2.8 20c.6-3.4 3.1-5.4 6.2-5.4s5.6 2 6.2 5.4'}],
      ['path', {d: 'M16.2 4.9a3.2 3.2 0 0 1 0 6.2M17.6 14.8c2.1.5 3.4 2.2 3.8 4.6'}]],
    models: [['rect', {x: 3, y: 4, width: 18, height: 13, rx: 2.2}], ['path', {d: 'M8 21h8'}], ['path', {d: 'M12 17v4'}]],
  };
  const tabIcon = id => h('svg', {width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
    style: {marginRight: 6, verticalAlign: '-2px'}},
    ...(TAB_GLYPHS[id] ?? []).map(([tag, attrs], index) => h(tag, {key: index, ...attrs})));
  const orchestrationSettingsCss = `
    .dsho-settings-host,.dsho-settings-host .dsho-v2{font-family:var(--dsw-font-family,system-ui,sans-serif)}
    .dsho-settings-host .dsho-v2{
      --mac-accent:var(--dsw-alias-brand-primary,#d97757);
      --mac-accent-soft:color-mix(in srgb,var(--mac-accent) 12%,transparent);
      --mac-line:var(--dsh-claude-divider,var(--dsw-alias-border-l2,#8884));
      --mac-line-strong:var(--dsw-alias-border-l2,#8886);
    }
    .dsho-settings-host .dsho-settings-heading{padding:16px 20px 12px}
    .dsho-settings-host .dsho-settings-heading h2{margin:0;font-size:calc(15px * var(--dsh-claude-interface-font-scale,1));font-weight:600;letter-spacing:normal}
    .dsho-settings-host .dsho-v2tabs{gap:4px;min-height:0;padding:3px;margin:0 20px;align-self:flex-start;border:0;border-radius:8px;background:var(--dsho-soft)}
    .dsho-settings-host .dsho-v2tabs button{padding:6px 10px!important;border:0!important;border-radius:6px!important;font-size:13px;opacity:1;color:var(--dsw-alias-label-secondary,currentColor)!important}
    .dsho-settings-host .dsho-v2tabs button[aria-selected=true]{background:var(--dsho-surface)!important;color:var(--dsw-alias-label-primary,currentColor)!important;box-shadow:0 1px 3px #0001!important}
    .dsho-settings-host .dsho-v2body{background:transparent;padding-top:12px}
    .dsho-settings-host .dsho-workspace-top{background:var(--dsho-surface)!important;gap:8px}
    .dsho-settings-host .dsho-workspace-top select{appearance:auto;width:min(260px,100%)!important;min-width:0;flex:0 1 auto;border-color:var(--mac-line-strong)!important;background:var(--dsho-surface)!important}
    .dsho-settings-host .dsho-template-menu:not([open])>.dsho-template-menu-items{display:none}
    .dsho-settings-host .dsho-template-menu-items{min-width:0;width:max-content;max-width:min(260px,75vw)}
  `;
  const settingsLayoutCss = `
    [role="dialog"]:has(.dsho-shell){width:min(1280px,calc(100vw - 48px));height:min(900px,calc(100dvh - 64px))}
    .dsho-shell{--dsho-surface:var(--dsw-alias-bg-layer-1,#fff);font:14px/1.6 system-ui,sans-serif;color:var(--dsw-alias-label-primary,#293244)}
    .dsho,.dsho *{box-sizing:border-box}
    .dsho{padding:28px 28px 48px;max-width:1040px;container-type:inline-size;container-name:dsho-panel}
    .dsho input,.dsho select,.dsho textarea,.dsho button{background:var(--dsho-surface)}
    .dsho button{font-size:12px}
    .dsho h2{font-size:20px;margin-bottom:20px}
    .dsho h3{font-size:16px;margin:0 0 12px}
    .dsho .dsho-config{min-width:0}
    .dsho .dsho-notice{margin:12px 0 22px;padding:10px 13px;border-radius:0 7px 7px 0;background:#657de009;font-size:12px}
    .dsho .dsho-provider-card{padding:18px 20px;margin:18px 0;border-color:#8993a333;background:var(--dsho-surface)}
    .dsho .dsho-provider-head{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:15px}
    .dsho .dsho-provider-head h4{font-size:14px;line-height:1.5;margin:0 0 3px}
    .dsho .dsho-provider-head .dsho-muted{font-size:11px}
    .dsho .dsho-add-model{flex:none;border-color:#657de055;color:var(--dsw-alias-label-primary,inherit);font-size:12px;padding:6px 11px;background:#657de008}
    .dsho .dsho-model-row{margin:12px 0;padding:15px;border-color:#8993a32b;background:#8993a305}
    .dsho .dsho-model-row-head{flex-wrap:wrap;gap:7px;margin-bottom:13px}
    .dsho .dsho-model-alias{max-width:100%;overflow-wrap:anywhere;white-space:normal}
    .dsho .dsho-chip{font-size:10px;line-height:17px;padding:0 6px;border-color:#657de033;color:#657de0;background:#657de008;white-space:nowrap}
    .dsho .dsho-model-fields{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(130px,.7fr);gap:14px}
    .dsho label{min-width:0;font-size:12px;gap:7px}
    .dsho input,.dsho select{min-width:0;width:100%;height:36px;font-size:12px;border-color:#8993a347;padding:7px 9px}
    .dsho button:focus-visible,.dsho input:focus-visible,.dsho select:focus-visible{outline:2px solid #657de0;outline-offset:2px}
    .dsho .dsho-model-actions{margin-top:13px;justify-content:flex-end}
    .dsho .dsho-model-actions button{font-size:11px;padding:3px 8px;border-color:#8993a333}
    .dsho .dsho-provider-card>.dsho-muted{font-size:11px;margin-bottom:0;line-height:1.7}
    .dsho .dsho-save-bar{border-top:1px solid #8993a333;padding-top:18px;margin-top:24px}
    .dsho .dsho-save-bar button{font-size:12px;border-color:#657de066;background:#657de00d}
    .dsho .dsho-unified-models{position:relative;padding:18px 20px;margin:18px 0;border-color:#8993a333;background:var(--dsho-surface)}
    .dsho .dsho-model-input{display:flex;gap:6px;min-width:0}
    .dsho .dsho-model-input input{flex:1;min-width:0}
    .dsho .dsho-model-input button{flex:none;padding:4px 7px;font-size:11px;border-color:#8993a333}
    .dsho .dsho-cli-chip{font-size:10px;padding:1px 6px;border-radius:4px;white-space:nowrap;background:#657de010;color:#586fc4}
    .dsho .dsho-cli-chip.claude-code{background:#26916b10;color:#28896a}
    .dsho .dsho-model-picker{position:absolute;z-index:20;top:68px;left:16px;right:16px;max-width:820px;background:var(--dsho-surface);border:1px solid #8993a347;border-radius:10px;box-shadow:0 10px 36px #12213b1c;overflow:hidden}
    .dsho .dsho-picker-search{display:flex;gap:8px;align-items:center;padding:12px;border-bottom:1px solid #8993a32b}
    .dsho .dsho-picker-search input{flex:1}
    .dsho .dsho-picker-search button{border:0;padding:2px 6px;font-size:21px;line-height:26px;background:transparent}
    .dsho .dsho-picker-columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
    .dsho .dsho-picker-column{min-width:0;padding:12px}
    .dsho .dsho-picker-column+.dsho-picker-column{border-left:1px solid #8993a32b}
    .dsho .dsho-picker-heading{display:flex;justify-content:space-between;align-items:center;gap:6px;padding:0 4px 10px;font-size:12px}
    .dsho .dsho-picker-heading span{opacity:.5;font-size:10px}
    .dsho .dsho-picker-options{max-height:290px;overflow:auto;scrollbar-width:thin}
    .dsho .dsho-picker-options button{display:grid;gap:3px;border:0;border-radius:5px;background:transparent;width:100%;text-align:left;padding:8px;font-size:12px;overflow-wrap:anywhere}
    .dsho .dsho-picker-options button:hover,.dsho .dsho-picker-options button[aria-selected=true]{background:#657de010}
    .dsho .dsho-picker-options small{font-size:10px;opacity:.5;line-height:1.5}
    .dsho .dsho-picker-manual{margin:8px 0 0;font-size:11px;padding:5px 7px;border-color:#8993a333;width:100%;white-space:normal}
    .dsho .dsho-picker-foot{padding:9px 12px;border-top:1px solid #8993a32b;font-size:10px;opacity:.6}
    .dsho .dsho-catalog-warning{font-size:11px;line-height:1.6;color:#a57835;overflow-wrap:anywhere}
    @container dsho-panel (max-width:480px){
    .dsho .dsho-unified-models{padding:14px 12px}
    .dsho .dsho-model-picker{left:4px;right:4px}
    .dsho .dsho-picker-column{padding:8px}
    .dsho .dsho-picker-heading{align-items:flex-start;flex-direction:column}
    .dsho .dsho-picker-options button{font-size:11px;padding:7px 4px}
    }
    @media(max-width:900px){
    .dsho .dsho-model-fields{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
    .dsho .dsho-model-fields>label:last-child{grid-column:1/-1}
    }
    @media(max-width:600px){
    .dsho{padding:20px 16px 40px}
    .dsho .dsho-provider-card{padding:14px}
    .dsho .dsho-model-row{padding:12px}
    .dsho .dsho-model-fields{grid-template-columns:minmax(0,1fr)}
    .dsho .dsho-model-fields>label:last-child{grid-column:auto}
    .dsho .dsho-model-actions{justify-content:flex-start}
    }
    @container dsho-panel (max-width:700px){
    .dsho .dsho-model-fields{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
    .dsho .dsho-model-fields>label:last-child{grid-column:1/-1}
    }
    @container dsho-panel (max-width:480px){
    .dsho .dsho-model-fields{grid-template-columns:minmax(0,1fr)}
    .dsho .dsho-model-fields>label:last-child{grid-column:auto}
    .dsho .dsho-model-actions{justify-content:flex-start}
    }
    @media(prefers-color-scheme:dark){
    .dsho-shell{--dsho-surface:var(--dsw-alias-bg-layer-1,#222630)}
    }
  `;
  async function api(path, body, signal) {
    const res = await fetch(`/dsh-orchestrator/api/${path}`, {credentials: 'same-origin', cache: 'no-store', signal,
      ...(body ? {method: 'POST', headers: {'content-type': 'application/json', 'x-dsh-orchestrator': '1'}, body: JSON.stringify(body)} : {})});
    const data = await res.json(); if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`); return data;
  }
  const aliasPrefix = provider => provider === 'claude-code' ? 'claude' : 'codex';
  const modelAliasBase = (provider, model) => {
    const part = String(model || 'native').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-._]+|[-._]+$/g, '') || 'native';
    const prefix = aliasPrefix(provider);
    return (part.startsWith(`${prefix}-`) ? part : `${prefix}-${part}`).slice(0, 200).replace(/[-._]+$/g, '');
  };
  function uniqueAlias(base, used) {
    const taken = new Set(used); let alias = base, suffix = 2;
    while (taken.has(alias)) alias = `${base.slice(0, 196)}-${suffix++}`;
    return alias;
  }
  function normalizeClientModels(models) {
    if (Array.isArray(models)) return models.map(entry => ({provider: entry.provider, model: entry.model ?? '', reasoningEffort: entry.reasoningEffort ?? '', alias: entry.alias || '', default: Boolean(entry.default)}));
    if (!models || typeof models !== 'object') return [];
    const entries = [], used = [];
    for (const [provider, value] of Object.entries(models)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const alias = uniqueAlias(modelAliasBase(provider, value.model ?? ''), used);
      used.push(alias);
      entries.push({provider, model: value.model ?? '', reasoningEffort: value.reasoningEffort ?? '', alias, default: true});
    }
    return entries;
  }
  function CliModelSettings({data, onSaved, onError}) {
    const [config, setConfig] = useState({...data.config, models: normalizeClientModels(data.config.models)}), [busy, setBusy] = useState(false), [saved, setSaved] = useState('');
    const [catalogs, setCatalogs] = useState(data.modelCatalog ?? {}), [reading, setReading] = useState(false);
    const [picker, setPicker] = useState(false), [modelSearch, setModelSearch] = useState(''), [showExtraModels, setShowExtraModels] = useState(false);
    const pickerElement = React.useRef(null);
    useEffect(() => {if (data.modelCatalog) setCatalogs(data.modelCatalog);}, [data.modelCatalog]);
    useEffect(() => {
      if (!picker) return;
      pickerElement.current?.scrollIntoView({block: 'nearest'});
      const outside = event => {if (pickerElement.current && !pickerElement.current.contains(event.target)) setPicker(false);};
      document.addEventListener('mousedown', outside);
      return () => document.removeEventListener('mousedown', outside);
    }, [picker]);
    async function refreshModels() {
      setReading(true);
      try { setCatalogs(await api('models/refresh', {})); }
      catch (e) { onError(e.message); } finally { setReading(false); }
    }
    const routeModel = value => config.models.find(entry => entry.alias === value) ?? config.models.find(entry => entry.provider === value && entry.default) ?? config.models.find(entry => entry.provider === value);
    async function save() {
      setBusy(true); setSaved('');
      try {
        const routes = Object.fromEntries(Object.entries(config.routes).map(([role, value]) => [role, routeModel(value)?.alias || value]));
        await api('config', {executionMode: config.executionMode || 'terminal', maxConcurrency: config.maxConcurrency, maxExecutions: config.maxExecutions, taskTimeoutMs: config.taskTimeoutMs, routes, models: config.models}); setSaved('已保存，下次后端调用生效。'); onSaved(); }
      catch (e) { onError(e.message); } finally { setBusy(false); }
    }
    const updateEntry = (index, patch) => setConfig({...config, models: config.models.map((entry, i) => i === index ? {...entry, ...patch} : entry)});
    const updateModel = (index, model) => {
      const entry = config.models[index], automatic = modelAliasBase(entry.provider, entry.model);
      const used = config.models.filter((_, i) => i !== index).map(item => item.alias);
      updateEntry(index, {model, ...(!entry.alias || entry.alias === automatic ? {alias: uniqueAlias(modelAliasBase(entry.provider, model), used)} : {})});
    };
    const makeDefault = index => {
      const provider = config.models[index]?.provider;
      setConfig({...config, models: config.models.map((entry, i) => entry.provider === provider ? {...entry, default: i === index} : entry)});
    };
    const removeModel = index => {
      const removed = config.models[index], next = config.models.filter((_, i) => i !== index);
      if (removed?.default) {
        const replacement = next.findIndex(entry => entry.provider === removed.provider);
        if (replacement >= 0) next[replacement] = {...next[replacement], default: true};
      }
      setConfig({...config, models: next});
    };
    const chooseModel = (provider, model) => {
      const index = picker?.index ?? -1, previous = config.models[index];
      const alias = uniqueAlias(modelAliasBase(provider, model), config.models.filter((_, i) => i !== index).map(entry => entry.alias));
      if (index < 0) {
        setConfig({...config, models: [...config.models, {provider, model, alias, reasoningEffort: '', default: !config.models.some(entry => entry.provider === provider)}]});
      } else {
        const automatic = modelAliasBase(previous.provider, previous.model);
        const changedProvider = previous.provider !== provider;
        let models = config.models.map((entry, i) => i === index ? {...entry, provider, model,
          alias: !previous.alias || previous.alias === automatic ? alias : previous.alias,
          reasoningEffort: '', default: changedProvider ? !config.models.some(item => item.provider === provider) : entry.default} : entry);
        if (changedProvider && previous.default) {
          const first = models.findIndex(entry => entry.provider === previous.provider);
          if (first >= 0) models = models.map((entry, i) => i === first ? {...entry, default: true} : entry);
        }
        setConfig({...config, models});
      }
      setPicker(false); setModelSearch('');
    };
    const openPicker = index => {setModelSearch(''); setShowExtraModels(false); setPicker({index});};
    function modelPicker() {
      if (!picker) return null;
      return h('div', {ref: pickerElement, className: 'dsho-model-picker', role: 'dialog', 'aria-label': '选择模型', onKeyDown: event => {if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); setPicker(false);}}},
        h('div', {className: 'dsho-picker-search'}, h('input', {'aria-label': '搜索模型', autoFocus: true, placeholder: '搜索模型 ID 或名称…', value: modelSearch, onChange: event => setModelSearch(event.target.value)}),
          h('button', {type: 'button', 'aria-label': '关闭模型选择', onClick: () => setPicker(false)}, '×')),
        h('div', {className: 'dsho-picker-columns'}, ...[['codex', 'Codex'], ['claude-code', 'Claude Code']].map(([provider, label]) => {
          const catalog = catalogs[provider] ?? {models: []};
          const byId = new Map(catalog.models.map(model => [model.id, model]));
          for (const entry of config.models.filter(model => !catalog.authoritative && model.provider === provider && model.model)) if (!byId.has(entry.model)) byId.set(entry.model, {id: entry.model, label: entry.model, sources: ['已配置']});
          const allModels = catalog.authoritative ? cliOptions(catalog) : [...byId.values()], hasPreferred = provider === 'claude-code' && allModels.some(model => model.preferred);
          const extraCount = hasPreferred ? allModels.filter(model => !model.preferred).length : 0;
          const models = allModels.filter(model => (!hasPreferred || showExtraModels || modelSearch.trim() || model.preferred)
            && `${model.id} ${model.label}`.toLowerCase().includes(modelSearch.toLowerCase().trim()));
          return h('div', {className: 'dsho-picker-column', key: provider},
            h('div', {className: 'dsho-picker-heading'}, h('strong', null, label), h('span', null, `${models.length} 个候选`)),
            extraCount > 0 && h('button', {type: 'button', className: 'dsho-picker-manual', 'aria-expanded': showExtraModels,
              onClick: () => setShowExtraModels(!showExtraModels)}, showExtraModels ? '收起其他候选' : `显示其他候选（${extraCount}）`),
            h('div', {className: 'dsho-picker-options', role: 'listbox', 'aria-label': `${label} 模型候选`},
              ...models.map(model => h('button', {type: 'button', key: model.id, role: 'option',
                'aria-selected': config.models[picker.index]?.provider === provider && config.models[picker.index]?.model === model.id,
                onClick: () => chooseModel(provider, model.id)},
                h('span', null, model.label || model.id), h('small', null, [model.preferred ? '已配置入口' : '', model.label !== model.id ? model.id : '', model.hidden ? 'CLI 隐藏候选' : '', ...(model.sources ?? [])].filter(Boolean).join(' · ') || '本地配置 / 缓存'))),
              !models.length && h('p', {className: 'dsho-muted'}, '暂无匹配候选，可刷新目录或手动填写。')),
            catalog.warning && h('p', {className: 'dsho-catalog-warning', role: 'status'}, catalog.warning),
            h('button', {className: 'dsho-picker-manual', type: 'button', onClick: () => chooseModel(provider, '')}, `手动添加 ${label} 模型`));
        })),
        h('div', {className: 'dsho-picker-foot'}, '候选来自本地配置、已配置模型及原生目录；实际可用性以对应后端为准。'));
    }
    function modelList() {
      return h('div', {className: 'dsho-card dsho-unified-models'},
        h('div', {className: 'dsho-provider-head'}, h('div', null, h('h4', null, '统一模型列表'), h('span', {className: 'dsho-muted'}, `${config.models.length} 个模型 · Codex / Claude Code`)),
          h('button', {type: 'button', className: 'dsho-add-model', 'aria-expanded': Boolean(picker), onClick: () => picker ? setPicker(false) : openPicker(-1)}, '+ 添加模型')),
        modelPicker(),
        ...Object.entries(catalogs).filter(([, catalog]) => catalog.warning).map(([provider, catalog]) => h('p', {className: 'dsho-catalog-warning', role: 'status', key: provider}, `${providerLabel(provider)}：${catalog.warning}`)),
        !config.models.length && h('p', {className: 'dsho-muted'}, '尚未添加模型，当前沿用后端原生默认配置。'),
        ...config.models.map((entry, index) => {
          const label = providerLabel(entry.provider), catalog = catalogs[entry.provider] ?? {models: [], efforts: []};
          const known = entry.model ? catalogModel(catalog, entry.model) : catalog.defaultModel;
          const efforts = known?.effortSupported === false ? [] : known?.efforts ?? [];
          const invalidEffort = entry.reasoningEffort && !efforts.includes(entry.reasoningEffort);
          return h('div', {className: 'dsho-model-row', key: index},
            h('div', {className: 'dsho-model-row-head'}, h('span', {className: `dsho-cli-chip ${entry.provider}`}, label),
              h('span', {className: 'dsho-model-alias'}, entry.model || '沿用原生默认'), entry.default && h('span', {className: 'dsho-chip'}, '默认')),
            !data.providers.includes(entry.provider) && h('p', {className: 'dsho-error'}, `${label} 后端尚未启用。`),
            h('div', {className: 'dsho-model-fields'},
              h('label', null, '模型 ID', h('div', {className: 'dsho-model-input'},
                h('input', {'aria-label': `${label} 模型 ID：${index + 1}`, value: entry.model, placeholder: '沿用原生配置或填写模型 ID', onChange: event => updateModel(index, event.target.value)}),
                h('button', {type: 'button', 'aria-label': `为 ${label} 选择模型`, onClick: () => openPicker(index)}, '选择 ▾'))),
              h('label', null, '推理强度', h('select', {value: entry.reasoningEffort, onChange: event => updateEntry(index, {reasoningEffort: event.target.value})}, h('option', {value: ''}, '沿用原生默认'), invalidEffort && h('option', {value: entry.reasoningEffort}, `${entry.reasoningEffort}（当前模型未报告支持）`), ...efforts.map(value => h('option', {key: value, value}, value))))),
            h('div', {className: 'dsho-model-actions'},
              h('button', {type: 'button', disabled: entry.default, onClick: () => makeDefault(index), title: `${label} 的默认模型`}, entry.default ? '默认' : '设为默认'),
              h('button', {type: 'button', 'aria-label': `移除 ${entry.model || label + ' 模型'}`, onClick: () => {setPicker(false); removeModel(index);}}, '移除')),
            invalidEffort && h('p', {className: 'dsho-error'}, '所选模型未声明支持当前推理强度，请重新选择。'));
        }),
        h('p', {className: 'dsho-muted'}, '每个模型绑定对应 CLI；默认模型按后端分别设置。可从双栏选择器添加，也可手动填写模型 ID。'));
    }
    return h('section', {className: 'dsho-config'}, h('h3', null, '模型与推理强度'),
      h('div', {className: 'dsho-bar'}, h('button', {disabled: reading, onClick: refreshModels}, reading ? '查询原生目录中…' : '刷新模型列表')),
      h('p', {className: 'dsho-notice'}, '主协调 Agent 的模型和推理强度在 DSH 自带的会话模型选择器中设置；下面统一配置被调度的 Codex 和 Claude Code 模型；打开选择器后左侧是 Codex，右侧是 Claude Code。'),
      modelList(),
      h('div', {className: 'dsho-bar dsho-save-bar'}, h('button', {disabled: busy || data.runs.some(r => r.status === 'running'), onClick: save}, busy ? '保存中…' : '保存模型配置'), saved && h('span', {role: 'status'}, saved)));
  }
  function useOrchestratorData(interval = 2500) {
    const [data, setData] = useState(null), [error, setError] = useState('');
    const [nonce, setNonce] = useState(0);
    const refresh = () => setNonce(n => n + 1);
    useEffect(() => {
      let stopped = false, timer; const controller = new AbortController();
      async function tick() {
        try { const next = await api('state', undefined, controller.signal); if (!stopped) {setData(next); setError('');} }
        catch (e) { if (!stopped) setError(e.message); }
        if (!stopped) timer = setTimeout(tick, document.hidden ? 5000 : interval);
      }
      tick(); return () => {stopped = true; clearTimeout(timer); controller.abort();};
    }, [nonce, interval]);
    return {data, error, setError, refresh};
  }
  const providerLabel = value => value === 'dsh' ? 'DSH 原生' : value === 'codex' ? 'Codex' : value === 'claude-code' ? 'Claude Code' : value || '未知后端';
  const targetLabel = value => value === 'codex' || value === 'claude-code' ? providerLabel(value) : (value || '未知目标');
  const traceTime = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(); };
  const laneColors = ['#657de0', '#26916b', '#c7527a', '#b27b21', '#8a63c7', '#2889a6', '#c45c3d', '#6c7a3a'];
  const returnLabels = {completed: '返回', failed: '失败', interrupted: '中断', cancelled: '取消', timed_out: '超时'};
  const dispositionLabels = {pass: '审核通过', defect: '缺陷返工', blocked: '等待补验'};
  function callerMeta(call) {
    const target = call.modelAlias ? `${providerLabel(call.provider)} · ${call.modelAlias}` : providerLabel(call.provider);
    return [target, call.phase, call.attempt ? `第 ${call.attempt} 次` : '',
      call.model ? `${call.model}${call.reasoningEffort ? ` / ${call.reasoningEffort}` : ''}` : '原生默认模型'].filter(Boolean).join(' · ');
  }
  function sessionHints(call) {
    const hints = [];
    if (call.nativeSessionId) hints.push(`原生会话：${call.nativeSessionId} · ${call.sessionResumed ? '恢复' : '新建'}${call.contextEvents?.some(event => event.type === 'compacted') ? ' · 已压缩' : ''}`);
    if (call.sessionChangedReason) hints.push(`会话切换：${call.sessionChangedReason}`);
    hints.push(`调用 ID：${call.childId || call.id}`);
    return hints;
  }
  function sendNode(call) {
    return {key: `${call.id}-send`, at: call.startedAt, kind: '发出', call,
      cls: ['starting', 'running'].includes(call.status) ? 'is-active' : '',
      preview: ['starting', 'running'].includes(call.status) ? '等待返回…' : `发出 ${call.phase} 调用${call.title ? ` · ${call.title}` : ''}`,
      body: call.input || `任务：${call.title || call.taskId}\n旧记录未保存发送正文。`,
      meta: callerMeta(call), hints: [...(call.inputTruncated ? ['正文超出记录上限，已截断。'] : []), ...sessionHints(call)]};
  }
  function returnNode(call) {
    const kind = returnLabels[call.status] || '返回', abnormal = ['failed', 'interrupted', 'cancelled', 'timed_out'].includes(call.status);
    const disposition = call.reviewDisposition ? dispositionLabels[call.reviewDisposition] : '';
    const reviewAttention = ['defect', 'blocked'].includes(call.reviewDisposition);
    return {key: `${call.id}-return`, at: call.endedAt || call.startedAt, kind, call,
      cls: ['failed', 'timed_out'].includes(call.status) || call.reviewDisposition === 'blocked' ? 'is-failed' : abnormal || reviewAttention ? 'is-abnormal' : 'is-returned',
      badgeClass: ['failed', 'timed_out', 'interrupted', 'cancelled'].includes(call.status) || call.reviewDisposition === 'blocked' ? 'failed' : reviewAttention ? 'attention' : 'returned',
      preview: [disposition, call.error || call.output || (['starting', 'running'].includes(call.status) ? '等待返回…' : '未保存返回正文')].filter(Boolean).join(' · '),
      body: call.error || call.output || '未保存返回正文', meta: callerMeta(call),
      hints: [...(call.outputTruncated ? ['正文超出记录上限，已截断。'] : []), ...(disposition ? [`审核结论：${disposition}`] : []), ...sessionHints(call)]};
  }
  function buildLanes(run) {
    const tasks = Array.isArray(run.tasks) ? run.tasks : [];
    const calls = [...(run.calls ?? [])].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    const byTask = new Map();
    for (const call of calls) {
      if (!byTask.has(call.taskId)) byTask.set(call.taskId, []);
      byTask.get(call.taskId).push(call);
    }
    const taskIds = new Set(tasks.map(task => task.id));
    const titleById = new Map(tasks.map(task => [task.id, task.title]));
    const children = new Map();
    for (const task of tasks) for (const dependency of task.dependsOn ?? []) {
      if (!children.has(dependency)) children.set(dependency, []);
      children.get(dependency).push(task.id);
    }
    const lanes = tasks.map((task, index) => {
      const taskCalls = byTask.get(task.id) ?? [], nodes = [];
      if (!taskCalls.length) {
        const state = labels[task.state] || task.state || '待执行';
        const waiting = task.dependsOn?.length ? `等待 ${task.dependsOn.join('、')}` : '';
        nodes.push({key: `${task.id}-state`, at: run.updatedAt || run.createdAt, kind: '状态',
          cls: task.state === 'failed' ? 'is-failed' : task.state === 'completed' ? 'is-returned' : 'is-waiting',
          badgeClass: task.state === 'failed' ? 'failed' : task.state === 'completed' ? 'returned' : '',
          preview: [state, waiting].filter(Boolean).join(' · '), meta: task.access === 'read' ? '只读' : '可写',
          body: task.error || task.review?.evidence || (task.dependsOn?.length ? `前置任务：${task.dependsOn.join('、')}` : '当前任务尚无调用记录。'), hints: []});
      } else {
        for (const call of taskCalls) {
          nodes.push(sendNode(call));
          if (!['starting', 'running'].includes(call.status)) nodes.push(returnNode(call));
        }
      }
      return {task, calls: taskCalls, nodes, index, color: laneColors[index % laneColors.length],
        deps: (task.dependsOn ?? []).map(id => titleById.get(id) || id), downstream: (children.get(task.id) ?? []).map(id => titleById.get(id) || id)};
    });
    for (const [taskId, taskCalls] of byTask) {
      if (taskIds.has(taskId)) continue;
      const nodes = [];
      for (const call of taskCalls) { nodes.push(sendNode(call)); if (!['starting', 'running'].includes(call.status)) nodes.push(returnNode(call)); }
      const title = taskCalls[0]?.title || taskId;
      lanes.push({task: {id: taskId, title, state: '', attempts: 0, maxAttempts: 0, dependsOn: []}, calls: taskCalls, nodes,
        index: lanes.length, color: laneColors[lanes.length % laneColors.length], deps: [], downstream: []});
    }
    return lanes;
  }
  function laneProviders(lane) {
    const executions = lane.calls.filter(call => call.phase === '执行');
    const reviews = lane.calls.filter(call => call.phase === '审核');
    const execute = lane.task.executionSelection?.alias || lane.task.executedAlias || executions.findLast(call => call.modelAlias)?.modelAlias || lane.task.executedProvider || executions.at(-1)?.provider || lane.task.provider;
    const review = lane.task.reviewSelection?.alias || lane.task.reviewAlias || reviews.findLast(call => call.modelAlias)?.modelAlias || lane.task.reviewProvider || reviews.at(-1)?.provider || lane.task.reviewer;
    const values = [];
    if (execute) values.push(targetLabel(execute));
    if (review && review !== execute) values.push(targetLabel(review));
    return values.join(' → ');
  }
  function handoffGraph(run, lanes) {
    if (!lanes.length) return null;
    const mainX = 30, rowHeight = 44, events = [], entries = [], edges = [], active = new Map();
    const laneByTask = new Map(lanes.map(lane => [lane.task.id, lane]));
    const coordinator = run.coordinator;
    const mainLabel = coordinator?.model ? `${coordinator.provider ? providerLabel(coordinator.provider) + ' · ' : ''}${coordinator.model}` : '协调主线';
    const mainColor = '#a34fd3';
    const numericTime = (value, fallback) => Number.isFinite(Date.parse(value)) ? Date.parse(value) : fallback;
    for (const [index, call] of (run.calls ?? []).entries()) {
      const start = numericTime(call.startedAt, index * 2);
      events.push({call, kind: 'work', time: start, order: index * 2});
      if (!['starting', 'running'].includes(call.status)) events.push({call, kind: 'return',
        time: Math.max(start, numericTime(call.endedAt, start)), order: index * 2 + 1});
    }
    events.sort((a, b) => a.time - b.time || a.order - b.order);
    let maxSlot = 0;
    const add = entry => {entry.y = 48 + entries.length * rowHeight; entries.push(entry); return entry;};
    add({id: 'run-start', x: mainX, color: mainColor, title: '编排主线', meta: mainLabel, kind: 'root'});
    for (const event of events) {
      const {call, kind} = event, lane = laneByTask.get(call.taskId);
      if (!lane) continue;
      const worker = [providerLabel(call.provider), call.modelAlias].filter(Boolean).join(' · ');
      const color = call.provider === 'claude-code' ? '#23a478' : call.provider === 'codex' ? '#587de0' : lane.color;
      if (kind === 'work') {
        const occupied = new Set([...active.values()].map(branch => branch.slot));
        let slot = 1; while (occupied.has(slot)) slot++;
        maxSlot = Math.max(maxSlot, slot);
        const x = mainX + slot * 30;
        const entry = add({id: `${call.id}-work`, x, color, lane, call, kind, actor: worker,
          title: call.title || lane.task.title, meta: `${call.phase} · 第 ${call.attempt ?? '?'} 次`,
          status: ['starting', 'running'].includes(call.status) ? '等待返回' : '发出'});
        const sourceY = entry.y - rowHeight / 2;
        edges.push({id: `${call.id}-fork`, callId: call.id, taskId: call.taskId, kind: 'fork', color,
          d: `M ${mainX} ${sourceY} C ${mainX} ${sourceY + 12}, ${x} ${entry.y - 12}, ${x} ${entry.y}`});
        active.set(call.id, {slot, x, entry, color});
      } else {
        const branch = active.get(call.id);
        if (!branch) continue;
        const entry = add({id: `${call.id}-return`, x: mainX, color: branch.color, lane, call, kind, actor: worker,
          title: call.title || lane.task.title, meta: `${call.phase} · 第 ${call.attempt ?? '?'} 次`,
          status: dispositionLabels[call.reviewDisposition] || returnLabels[call.status] || '返回'});
        const bendY = entry.y - rowHeight / 2;
        edges.push({id: `${call.id}-merge`, callId: call.id, taskId: call.taskId, kind: 'merge', color: branch.color,
          d: `M ${branch.x} ${branch.entry.y} L ${branch.x} ${bendY} C ${branch.x} ${bendY + 12}, ${mainX} ${entry.y - 12}, ${mainX} ${entry.y}`});
        active.delete(call.id);
      }
    }
    const tail = add({id: 'run-state', x: mainX, color: mainColor, title: labels[run.status] || run.status || '待执行',
      meta: active.size ? `${active.size} 个调用等待返回` : '编排运行状态', kind: 'state'});
    for (const [callId, branch] of active) edges.push({id: `${callId}-open`, callId, taskId: branch.entry.call.taskId, kind: 'open', color: branch.color,
      d: `M ${branch.x} ${branch.entry.y} L ${branch.x} ${tail.y + 12}`});
    // 尚未发出的任务单独列出，不能画成已经发生的调用和回接。
    for (const lane of lanes.filter(item => !item.calls.length)) add({id: `${lane.task.id}-pending`, x: mainX, lane,
      color: '#8e98a8', kind: 'pending', title: lane.task.title, meta: laneProviders(lane) || '尚未分配后端', status: '尚未调用'});
    const labelX = mainX + Math.max(1, maxSlot) * 30 + 30;
    return {entries, edges, mainX, mainColor, mainLabel, mainEnd: tail.y, labelX, width: labelX + 560, height: entries.at(-1).y + 36};
  }
  function TraceNode({node}) {
    return h('div', {className: `dsho-node ${node.cls || ''}`},
      h('span', {className: 'dsho-node-dot', 'aria-hidden': 'true'}),
      h('details', null,
        h('summary', null,
          h('span', {className: 'dsho-node-head'},
            h('span', {className: `badge ${node.badgeClass || ''}`}, node.kind),
            h('span', {className: 'dsho-node-meta', title: node.meta}, [traceTime(node.at), node.meta].filter(Boolean).join(' · '))),
          h('span', {className: 'dsho-node-preview'}, node.preview || '')),
        h('pre', null, node.body || '无正文'),
        ...(node.hints ?? []).map((hint, index) => h('div', {className: 'hint', key: index}, hint))));
  }
  function BranchRun({run, lanes}) {
    const graph = handoffGraph(run, lanes);
    const [selectedId, setSelectedId] = useState('');
    const [scale, setScale] = useState(1), [autoFit, setAutoFit] = useState(true);
    const viewport = React.useRef(null);
    const selectedEntry = graph?.entries.find(entry => entry.id === selectedId);
    const selected = selectedEntry?.lane;
    const selectedCall = selectedEntry?.call;
    const enterTerminal = call => window.dispatchEvent(new CustomEvent('dsho-open-terminal', {detail: {owner: run.owner, id: call.terminalId}}));
    const selectedNodes = selectedCall ? selected?.nodes.filter(node => node.call?.id === selectedCall.id) : selected?.nodes;
    useEffect(() => {
      const element = viewport.current;
      if (!autoFit || !element || !graph) return;
      const fit = () => setScale(Math.max(.7, Math.min(1, (element.clientWidth - 24) / graph.width)));
      fit(); const observer = new ResizeObserver(fit); observer.observe(element);
      return () => observer.disconnect();
    }, [autoFit, graph?.width, Boolean(selected)]);
    if (!graph) return null;
    return h('div', {className: `dsho-branch-workspace${selected ? ' has-selection' : ''}`},
      h('div', {className: 'dsho-branch-main'},
        h('div', {className: 'dsho-branch-controls', 'aria-label': '分支图缩放'},
          h('span', null, '分支与回接 · 从上向下'),
          h('button', {type: 'button', 'aria-label': '缩小分支图', onClick: () => {setAutoFit(false); setScale(Math.max(.25, scale - .15));}}, '−'),
          h('span', {className: 'dsho-branch-zoom'}, `${Math.round(scale * 100)}%`),
          h('button', {type: 'button', 'aria-label': '放大分支图', onClick: () => {setAutoFit(false); setScale(Math.min(1.5, scale + .15));}}, '+'),
          h('button', {type: 'button', onClick: () => setAutoFit(true), 'aria-pressed': autoFit}, '适应画布')),
      h('div', {className: 'dsho-branch-viewport', ref: viewport, tabIndex: 0, role: 'group', 'aria-label': '任务分支图'},
        h('div', {style: {width: graph.width * scale, height: graph.height * scale, margin: 0}},
        h('div', {className: 'dsho-branch-canvas', style: {width: graph.width, height: graph.height, transform: `scale(${scale})`, transformOrigin: 'top left'}},
          h('svg', {className: 'dsho-branch-lines', width: graph.width, height: graph.height, 'aria-hidden': 'true'},
            h('path', {className: 'dsho-git-mainline', d: `M ${graph.mainX} 48 L ${graph.mainX} ${graph.mainEnd}`, stroke: graph.mainColor}),
            ...graph.edges.map(edge => h('path', {key: edge.id, d: edge.d,
              className: `dsho-branch-edge${edge.kind === 'open' ? ' is-open' : ''}${edge.callId === selectedCall?.id ? ' is-connected' : ''}`,
              'data-call-id': edge.callId, 'data-edge-kind': edge.kind, stroke: edge.color})),
            ...graph.entries.map(entry => h('circle', {key: entry.id, cx: entry.x, cy: entry.y, r: entry.id === selectedId ? 5.5 : 3.5,
              fill: entry.kind === 'pending' || entry.status === '等待返回' ? 'var(--branch-surface)' : entry.color,
              stroke: entry.color, strokeWidth: 2, 'data-event-id': entry.id}))),
          ...graph.entries.map(entry => {
            const abnormal = entry.call && (['failed', 'interrupted', 'cancelled', 'timed_out'].includes(entry.call.status) || ['defect', 'blocked'].includes(entry.call.reviewDisposition));
            return h(React.Fragment, {key: entry.id}, h(entry.lane ? 'button' : 'div', {key: entry.id, ...(entry.lane ? {type: 'button', onClick: () => setSelectedId(entry.id), 'aria-pressed': entry.id === selectedId,
              'aria-label': `${entry.kind === 'return' ? '回接' : entry.kind === 'work' ? '分派' : '等待'}：${entry.title}，${entry.status}`} : {}),
              className: `dsho-git-row${entry.id === selectedId ? ' is-selected' : ''}${abnormal && entry.kind === 'return' ? ' is-error' : ''}`,
              'data-task-id': entry.lane?.task.id, 'data-call-id': entry.call?.id, 'data-event-kind': entry.kind,
              style: {left: 0, paddingLeft: graph.labelX + 8, paddingRight: entry.id === selectedId && entry.call ? 132 : 8, top: entry.y - 19, width: graph.width - 20, height: 38, '--branch-color': entry.color}},
              h('span', {className: 'dsho-git-row-title'},
                h('span', {className: `dsho-git-tag ${entry.kind}`}, entry.kind === 'work' ? '分出' : entry.kind === 'return' ? '回接' : entry.kind === 'pending' ? '等待' : entry.kind === 'root' ? '主干' : '当前'),
                h('span', {className: 'dsho-git-title'}, entry.title),
                entry.status && h('span', {className: 'dsho-git-status'}, entry.status)),
              h('span', {className: 'dsho-git-row-meta'}, [entry.actor, entry.meta, entry.call && traceTime(entry.kind === 'return' ? entry.call.endedAt : entry.call.startedAt)].filter(Boolean).join(' · '))),
              entry.id === selectedId && entry.call && h('button', {type: 'button', className: 'dsho-git-terminal',
                style: {top: entry.y - 14, right: 28}, disabled: !entry.call.terminalId,
                title: entry.call.terminalId ? '打开本次调用对应的子代理终端' : '此调用未关联终端，旧记录或原生协议调用没有可进入的终端',
                'aria-label': `进入终端：${entry.title}，${entry.call.phase}，第 ${entry.call.attempt ?? '?'} 次`,
                onClick: () => enterTerminal(entry.call)}, entry.call.terminalId ? '进入终端 ↗' : '未关联终端'));
          }))))),
      selected && h('aside', {className: 'dsho-branch-inspector', 'aria-label': `节点详情：${selected.task.title}`, style: {'--dsho-lane': selected.color}},
        h('div', {className: 'dsho-branch-inspector-head'}, h('div', null, h('span', {className: 'hint'}, selectedCall ? '调用分支' : '待执行任务'), h('h3', null, selected.task.title)),
          h('button', {type: 'button', 'aria-label': '收起节点详情', onClick: () => setSelectedId('')}, '×')),
        h('div', {className: 'dsho-branch-facts'},
          h('span', null, `任务状态：${labels[selected.task.state] || '历史调用'}${selected.task.attempts ? ` · 第 ${selected.task.attempts}/${selected.task.maxAttempts ?? '?'} 次` : ''}`),
          selectedCall && h('span', null, `本次调用：${['starting', 'running'].includes(selectedCall.status) ? '等待返回' : returnLabels[selectedCall.status] || selectedCall.status} · 第 ${selectedCall.attempt ?? '?'} 次${selectedCall.reviewDisposition ? ' · ' + dispositionLabels[selectedCall.reviewDisposition] : ''}`),
          h('span', null, laneProviders(selected) || '尚未路由'),
          selectedCall && h('button', {type: 'button', className: 'dsho-branch-enter-terminal', disabled: !selectedCall.terminalId, onClick: () => enterTerminal(selectedCall), title: selectedCall.terminalId ? '打开本次调用对应的终端' : '旧记录或原生协议调用没有关联终端'}, selectedCall.terminalId ? '进入终端' : '未关联终端'),
          selected.deps.length > 0 && h('span', null, `依赖：${selected.deps.join('、')}`),
          selected.downstream.length > 0 && h('span', null, `下游：${selected.downstream.join('、')}`)),
        h('div', {className: 'dsho-branch-evidence'}, h('div', {className: 'dsho-branch-section-title'}, selectedCall ? `${providerLabel(selectedCall.provider)} · ${selectedCall.phase} · 第 ${selectedCall.attempt ?? '?'} 次` : '任务状态'),
          h('div', {className: 'dsho-lane-timeline'}, ...(selectedNodes ?? []).map(node => h(TraceNode, {key: node.key, node}))))));
  }
  const terminalCss = `
    .dsho-terminal-dialog{position:fixed;inset:0;margin:auto;width:min(1120px,94vw);max-height:88dvh;padding:0;border:1px solid var(--dsho-line,#8885);border-radius:14px;background:var(--dsho-surface,#fff);color:inherit;box-shadow:0 24px 80px #0005;overflow:hidden}
    .dsho-terminal-dialog[open]{display:flex;flex-direction:column}
    .dsho-terminal-dialog::backdrop{background:#10182880}
    .dsho-terminal-dialog-head{display:flex;align-items:center;gap:14px;flex:none;padding:14px 20px;border-bottom:1px solid var(--dsho-line,#8885)}
    .dsho-terminal-dialog-head strong{font-size:14px}
    .dsho-terminal-dialog-head .hint{flex:1;font-size:12px;opacity:.6}
    .dsho-terminal-dialog-head button{margin-left:auto;border:0;background:transparent;color:inherit;font-size:22px;line-height:1;cursor:pointer;padding:2px 8px;border-radius:6px}
    .dsho-terminal-dialog-head button:hover{background:var(--dsho-soft,#f2f4f8)}
    .dsho-terminal-panel{padding:16px 20px;overflow:auto;overscroll-behavior:contain;min-height:0;display:flex;flex-direction:column;gap:12px}
    .dsho-terminal-panel .hint{font-size:12px;opacity:.65}
    .dsho-terminal-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
    .dsho-terminal-toolbar select{min-width:0;flex:1;padding:8px 10px;border:1px solid var(--dsho-line,#8885);border-radius:8px;background:var(--dsho-surface,#fff);color:inherit;font:inherit;font-size:12px}
    .dsho-terminal-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .dsho-terminal-actions button{font:inherit;font-size:12px;border:1px solid var(--dsho-line,#8885);border-radius:7px;background:var(--dsho-surface,#fff);color:inherit;padding:6px 12px;cursor:pointer}
    .dsho-terminal-actions button:hover:not(:disabled){border-color:var(--dsho-accent,#52699d)}
    .dsho-terminal-actions button:disabled{opacity:.45;cursor:default}
    .dsho-terminal-actions button.primary{background:var(--dsho-accent,#52699d);border-color:var(--dsho-accent,#52699d);color:#fff}
    .dsho-terminal-actions button.primary:hover:not(:disabled){filter:brightness(1.08)}
    pre.dsho-terminal-screen{background:#161b22;color:#d6dee8;font:12px/1.5 ui-monospace,monospace;white-space:pre;overflow:auto;padding:14px;border-radius:8px;min-height:220px;max-height:52dvh;outline-offset:2px;margin:0;border:1px solid #0006}
    .dsho-terminal-input{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start}
    .dsho-terminal-input textarea{box-sizing:border-box;flex:1 1 100%;min-height:68px;resize:vertical;border:1px solid var(--dsho-line,#8885);border-radius:8px;background:var(--dsho-surface,#fff);color:inherit;font:inherit;padding:8px 10px}
    .dsho-terminal-input button{font:inherit;font-size:12px;border:1px solid var(--dsho-accent,#52699d);border-radius:7px;background:var(--dsho-accent,#52699d);color:#fff;padding:7px 14px;cursor:pointer}
    .dsho-terminal-input button:disabled{opacity:.45;cursor:default}
    .dsho-terminal-input p{flex:1 1 220px;margin:4px 0 0;font-size:11px;opacity:.6;line-height:1.7}
    .dsho-terminal-error{color:#bf4f38;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
    @media(max-width:600px){.dsho-terminal-dialog-head{padding:12px}.dsho-terminal-dialog-head .hint{display:none}.dsho-terminal-panel{padding:12px}}
  `;
  function AgentTerminals({owner, runs}) {
    const [open, setOpen] = useState(false), [selectedId, setSelectedId] = useState('');
    const [items, setItems] = useState([]), [error, setError] = useState(''), [busy, setBusy] = useState(false), [input, setInput] = useState('');
    const dialogRef = React.useRef(null), screenRef = React.useRef(null), inputQueue = React.useRef(Promise.resolve()), controlRef = React.useRef({}), queuedInput = React.useRef(0);
    const [control, setControl] = useState({id: '', lease: ''}); controlRef.current = control;
    const selected = items.find(item => item.id === selectedId);
    const terminalStatus = status => ({starting: '启动中', idle: '空闲', running: '执行中', waiting: '等待处理', closed: '已关闭', exited: '已退出', failed: '异常'}[status] ?? status);
    const terminalClosed = ['closed', 'exited', 'failed'].includes(selected?.status);
    const terminalCanReopen = terminalClosed && selected?.canReopen === true;
    const runFinished = ['completed', 'cancelled'].includes(selected?.runStatus || runs?.find(run => run.id === selected?.runId)?.status);
    useEffect(() => {
      const show = event => {if (event.detail?.owner === owner && !event.detail.claimed && !dialogRef.current?.closest('[aria-hidden="true"]')) {
        event.detail.claimed = true;
        setSelectedId(event.detail.id); setOpen(true);
        if (dialogRef.current?.open) screenRef.current?.focus({preventScroll: true});
      }};
      window.addEventListener('dsho-open-terminal', show); return () => window.removeEventListener('dsho-open-terminal', show);
    }, [owner]);
    useEffect(() => {
      const dialog = dialogRef.current;
      if (open && dialog && !dialog.open) dialog.showModal();
      if (!open && dialog?.open) dialog.close();
      return () => {if (dialog?.open) dialog.close();};
    }, [open]);
    useEffect(() => {
      if (!open || !owner) return;
      let stopped = false, timer; const controller = new AbortController();
      const tick = async () => {
        try {
          const data = await api(`terminals?owner=${encodeURIComponent(owner)}&id=${encodeURIComponent(selectedId)}`, undefined, controller.signal);
          if (!stopped) {setItems(data.terminals); setError(''); if (!selectedId && data.terminals.length) setSelectedId(data.terminals.at(-1).id);}
        } catch (error) {if (!stopped) setError(error.message);}
        if (!stopped) timer = setTimeout(tick, 800);
      };
      tick(); return () => {stopped = true; clearTimeout(timer); controller.abort();};
    }, [open, owner, selectedId]);
    useEffect(() => {if (screenRef.current) screenRef.current.scrollTop = screenRef.current.scrollHeight;}, [selected?.screen]);
    useEffect(() => {
      if (open && selectedId && selected?.screen !== undefined) screenRef.current?.focus({preventScroll: true});
    }, [open, selectedId, selected?.screen !== undefined]);
    const write = data => {
      const held = controlRef.current;
      if (!selected || held.id !== selected.id || !held.lease) return Promise.reject(new Error('请先接管输入控制权'));
      if (queuedInput.current >= 256) return Promise.reject(new Error('输入排队已达上限，请等待终端响应'));
      queuedInput.current++;
      const next = inputQueue.current.then(() => {
        if (controlRef.current !== held) throw new Error('输入控制权已改变，未重放排队输入');
        return api('terminal/control', {id: held.id, owner, action: 'input', data, lease: held.lease});
      });
      inputQueue.current = next;
      return next.finally(() => {queuedInput.current--;});
    };
    const act = async (action, extra = {}) => {
      if (!selected) return;
      setBusy(true); setError('');
      try {
        const result = action === 'input' ? await write(extra.data) : await api('terminal/control', {id: selected.id, owner, action, lease: control.lease, ...extra});
        if (['takeover', 'reopen'].includes(action)) {const held = {id: result.id, lease: result.lease}; controlRef.current = held; setControl(held); inputQueue.current = Promise.resolve();}
        if (action === 'release') {const held = {id: '', lease: ''}; controlRef.current = held; setControl(held);}
        if (result.id) setItems(items.map(item => item.id === result.id ? result : item));
      } catch (error) {setError(error.message);} finally {setBusy(false);}
    };
    const sendText = async () => {
      if (!input || selected?.control !== 'human') return;
      setBusy(true); setError('');
      try {
        const data = input.replaceAll('\x1b', '').replaceAll('\0', '');
        await write(`\x1b[200~${data}\x1b[201~`); await new Promise(resolve => setTimeout(resolve, 400)); await write('\r'); setInput('');
      } catch (error) {setError(error.message);} finally {setBusy(false);}
    };
    const key = event => {
      if (selected?.control !== 'human' || busy) return;
      const keys = {Enter: '\r', Escape: '\x1b', ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D', Backspace: '\x7f', Tab: '\t'};
      let data = keys[event.key];
      if (event.ctrlKey && event.key.length === 1) data = String.fromCharCode(event.key.toUpperCase().charCodeAt(0) & 31);
      else if (!event.ctrlKey && !event.metaKey && event.key.length === 1) data = event.key;
      if (data) {event.preventDefault(); write(data).catch(error => setError(error.message));}
    };
    return h(React.Fragment, null, h('style', null, terminalCss + macosCss),
      h('dialog', {ref: dialogRef, className: 'dsho-terminal-dialog', 'aria-label': '子代理终端',
        onCancel: event => {event.preventDefault(); setOpen(false);}, onClose: () => setOpen(false)},
      h('div', {className: 'dsho-terminal-dialog-head'}, h('strong', null, '子代理终端'),
        h('span', {className: 'hint'}, '关闭窗口不会停止 CLI 或交还控制权'),
        h('button', {type: 'button', 'aria-label': '关闭终端弹窗', onClick: () => setOpen(false)}, '×')),
      open && h('div', {className: 'dsho-terminal-panel'},
        error && h('p', {className: 'dsho-terminal-error', role: 'alert'}, error),
        !items.length ? h('p', {className: 'hint'}, '尚无子代理终端。使用可见 CLI 终端方式运行任务后，会在这里显示。') : h('div', null,
          h('div', {className: 'dsho-terminal-toolbar'},
            h('select', {'aria-label': '选择子代理终端', value: selectedId, onChange: event => setSelectedId(event.target.value)},
              ...items.map(item => h('option', {key: item.id, value: item.id}, `${providerLabel(item.provider)} · ${item.phase} · ${item.title} · ${terminalStatus(item.status)}`))),
            selected && h('span', {className: 'hint'}, terminalClosed ? '终端已结束' : selected.control === 'human' ? '人工控制中' : '编排控制中')),
          selected && h('div', null,
            selected.error && h('p', {className: 'dsho-terminal-error'}, selected.error),
            terminalClosed && h('p', {className: terminalCanReopen ? 'hint' : 'dsho-terminal-error'}, terminalCanReopen
              ? '原终端已结束，但原生会话仍可恢复；重新打开后可手动处理授权。'
              : '终端已结束，当前没有可恢复的原生会话，不能继续输入或恢复。'),
            h('div', {className: 'dsho-terminal-actions'},
              selected.control !== 'human' || control.id !== selected.id ? h('button', {type: 'button', className: 'primary', disabled: busy || terminalClosed && !terminalCanReopen, onClick: () => act(terminalCanReopen ? 'reopen' : 'takeover')}, terminalCanReopen ? '重新打开并接管' : selected.control === 'human' ? '重新接管输入' : '接管并暂停编排') :
              h(React.Fragment, null,
                h('button', {type: 'button', disabled: busy, onClick: () => act('release')}, '交还，保持暂停'),
                h('button', {type: 'button', disabled: busy || runFinished, onClick: () => act('release', {resume: true})}, '交还并继续编排')),
              h('button', {type: 'button', disabled: busy || selected.control !== 'human' || control.id !== selected.id, onClick: () => act('input', {data: '\x03'})}, 'Ctrl+C'),
              h('button', {type: 'button', disabled: busy || selected.control !== 'human' || control.id !== selected.id, onClick: () => act('input', {data: '\r'})}, 'Enter'),
              h('button', {type: 'button', disabled: busy || terminalClosed || selected.status === 'running', onClick: () => act('close')}, '关闭空闲终端')),
            h('pre', {ref: screenRef, className: 'dsho-terminal-screen', tabIndex: 0, role: 'log', 'aria-label': '子代理终端屏幕', onKeyDown: key}, selected.screen || '正在读取终端屏幕…'),
            selected.control === 'human' && control.id === selected.id && h('div', {className: 'dsho-terminal-input'},
              h('textarea', {'aria-label': '发送到子代理 CLI', value: input, placeholder: '输入 CLI 消息；也可点击屏幕直接输入按键', onChange: event => setInput(event.target.value)}),
              h('button', {type: 'button', disabled: busy || !input, onClick: sendText}, '发送并回车'),
              h('p', {className: 'hint'}, '交还会停止当前 CLI 操作并保留原生历史；继续编排后恢复中断阶段。')))))));
  }
  const v2NodeLabels = {start: '开始', stage: '工作环节', condition: '条件判断', join: '并行汇合', loop: '返工循环', end: '结束'};
  const v2RunLabels = {pending: '待执行', running: '运行中', paused: '已暂停', completed: '已完成', blocked: '阻塞', failed: '失败', cancelled: '已取消'};
  const v2NodeStates = {pending: '等待', ready: '就绪', running: '执行中', waiting: '等待确认', waiting_input: '等待答复', completed: '完成', blocked: '阻塞', failed: '失败', skipped: '跳过', interrupted: '中断', cancelled: '已取消'};
  const v2Ops = ['eq', 'ne', 'includes', 'not_includes', 'gt', 'gte', 'lt', 'lte', 'truthy', 'falsy', 'exists'];
  const v2OpLabels = {eq: '等于', ne: '不等于', includes: '包含', not_includes: '不包含', gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于', truthy: '为真', falsy: '为假', exists: '已提供'};
  const v2Css = `
    .dsho-v2{display:flex;flex-direction:column;height:100%;min-height:0;font:inherit;color:inherit;font-size:13px}
    .dsho-v2 *{box-sizing:border-box}
    .dsho-v2tabs{display:flex;gap:6px;flex:none;flex-wrap:wrap;align-items:center;padding:10px 12px;border-bottom:1px solid #8883}
    .dsho-v2tabs button{font:inherit;font-size:12px;color:inherit;border:1px solid #8885;border-radius:7px;background:transparent;padding:5px 9px;cursor:pointer}
    .dsho-v2tabs button[aria-selected=true]{border-color:#657de0;background:#657de018}
    .dsho-v2body{flex:1;min-height:0;overflow:auto;padding:12px}
    .dsho-v2page{min-width:0}
    .dsho-v2error{color:#d75b41}
    .dsho-v2notice{border-left:3px solid #657de0;background:#657de009;padding:8px 10px;margin:8px 0;font-size:12px;line-height:1.6}
    .dsho-muted{opacity:.65;font-size:12px;overflow-wrap:anywhere}
    .dsho-v2 h3{font-size:14px;margin:0}
    .dsho-v2 h4{font-size:13px;margin:14px 0 8px}
    .dsho-v2 p{line-height:1.6;margin:8px 0}
    .dsho-v2 button,.dsho-v2 select,.dsho-v2 input,.dsho-v2 textarea{font:inherit;font-size:12px;color:inherit;background:var(--dsw-alias-bg-module-platform,transparent);border:1px solid #8886;border-radius:7px;padding:6px 8px;min-width:0}
    .dsho-v2 button{cursor:pointer;white-space:nowrap}
    .dsho-v2 button:disabled{cursor:default;opacity:.4}
    .dsho-v2 button.danger{color:#c4543d;border-color:#c4543d66}
    .dsho-v2 textarea{min-height:80px;width:100%;resize:vertical}
    .dsho-v2 input[type=checkbox]{width:auto;min-width:auto}
    .dsho-v2 pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:280px;overflow:auto;font-size:11px;line-height:1.5;background:#8881;padding:8px;border-radius:6px}
    .dsho-v2card{border:1px solid #8885;border-radius:10px;padding:12px;margin:10px 0;min-width:0}
    .dsho-v2grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:10px 0}
    .dsho-v2grid label{display:grid;gap:5px;font-size:12px;min-width:0}
    .dsho-v2grid .wide{grid-column:1/-1;min-width:0}
    .dsho-v2bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}
    .dsho-v2runs{display:grid;gap:6px;min-width:0}
    .dsho-v2runs button{display:flex;justify-content:space-between;gap:8px;text-align:left;width:100%;overflow:hidden}
    .dsho-v2runs button.is-selected{border-color:#657de0;background:#657de014}
    .dsho-v2runs button{align-items:center;flex-wrap:wrap}
    .dsho-v2run-goal{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dsho-v2state{flex:none;font-size:11px;border:1px solid #8885;border-radius:5px;padding:1px 5px;white-space:nowrap}
    .dsho-v2state.is-running,.dsho-v2state.is-ready{color:#657de0;border-color:#657de066}
    .dsho-v2state.is-completed{color:#28896a;border-color:#28896a66}
    .dsho-v2state.is-blocked,.dsho-v2state.is-failed,.dsho-v2state.is-interrupted{color:#c4543d;border-color:#c4543d66}
    .dsho-v2state.is-skipped,.dsho-v2state.is-paused{opacity:.6}
    .dsho-v2events{margin:6px 0;padding-left:16px}
    .dsho-v2events li{font-size:11px;line-height:1.7;overflow-wrap:anywhere}
    .dsho-v2toollist{display:grid;gap:4px;max-height:240px;overflow:auto;border:1px solid #8883;border-radius:8px;padding:8px;margin:8px 0}
    .dsho-v2tool{display:flex!important;gap:8px;align-items:flex-start;font-size:12px}
    .dsho-v2tool span{display:grid;gap:2px;min-width:0}
    .dsho-v2tool strong{font-weight:600}
    .dsho-v2check{display:flex!important;gap:8px;align-items:center;font-size:12px;margin:8px 0}
    .dsho-v2binding{display:grid;gap:6px;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);align-items:start;border:1px solid #8883;border-radius:8px;padding:8px;margin:8px 0}
    .dsho-collaboration-messages{display:grid;gap:8px;max-height:260px;overflow:auto;margin:10px 0;padding:0;list-style:none}
    .dsho-collaboration-message{border-left:3px solid #8886;background:#88810;padding:8px 10px;line-height:1.6;overflow-wrap:anywhere}
    .dsho-collaboration-message.is-user{border-left-color:#657de0}
    .dsho-collaboration-message.is-agent{border-left-color:#28896a}
    @media(max-width:520px){
    .dsho-v2grid{grid-template-columns:1fr}
    .dsho-v2binding{grid-template-columns:1fr}
    }
  `;

  const workspaceCss = `
    .dsho-canvas{position:relative;overflow:hidden;height:360px;min-height:240px;border:1px solid #8885;border-radius:10px;background:#8881;touch-action:none;cursor:grab;margin:10px 0}
    .dsho-settings-host{display:flex;flex-direction:column;min-width:0;height:min(820px,calc(100dvh - 130px));min-height:480px;color:var(--dsw-alias-label-primary,inherit)}
    [role=dialog]:has(.dsho-settings-host){width:min(1440px,calc(100vw - 48px));max-width:calc(100vw - 48px)}
    .dsho-settings-heading{padding:8px 20px 16px;flex:none}
    .dsho-settings-heading h2{font-size:21px;letter-spacing:-.5px;margin:0 0 6px}
    .dsho-settings-heading p{font-size:12px;opacity:.6;margin:0}
    .dsho-v2{--dsho-accent:#5874d9;--dsho-line:color-mix(in srgb,currentColor 13%,transparent);--dsho-surface:var(--dsw-alias-bg-module-platform,#fff);flex:1;min-width:0;container-type:inline-size;container-name:orchestrator}
    .dsho-v2tabs{gap:20px;padding:0 20px;flex-wrap:nowrap;min-height:46px;border-color:var(--dsho-line);overflow-x:auto}
    .dsho-v2tabs button{border:0;border-bottom:2px solid transparent;border-radius:0;padding:13px 2px;background:none;flex:none;color:inherit;opacity:.6}
    .dsho-v2tabs button[aria-selected=true]{background:none;border-color:var(--dsho-accent);color:var(--dsho-accent);opacity:1;font-weight:600}
    .dsho-v2body{padding:18px 20px;background:color-mix(in srgb,currentColor 2%,var(--dsho-surface))}
    .dsho-v2page{flex-direction:column;gap:12px}
    .dsho-v2page>div{min-width:0}
    .dsho-v2card{margin:0 0 14px;padding:18px;border-color:var(--dsho-line);background:var(--dsho-surface);border-radius:12px}
    .dsho-v2 h3{font-size:14px;font-weight:600}
    .dsho-v2grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin:16px 0}
    .dsho-v2grid label{gap:7px;line-height:1.5}
    .dsho-v2 input,.dsho-v2 select,.dsho-v2 textarea{width:100%;border-color:var(--dsho-line);background:var(--dsho-surface);padding:8px 10px;outline:none}
    .dsho-v2 input:focus,.dsho-v2 select:focus,.dsho-v2 textarea:focus{border-color:var(--dsho-accent);box-shadow:0 0 0 3px #5874d914}
    .dsho-v2 input[type=checkbox]{width:15px;height:15px;flex:none;accent-color:var(--dsho-accent)}
    .dsho-v2 button{border-color:var(--dsho-line);padding:7px 11px;background:var(--dsho-surface);transition:background .12s,border-color .12s}
    .dsho-v2 button:hover:not(:disabled){border-color:#5874d966;background:color-mix(in srgb,var(--dsho-accent) 6%,var(--dsho-surface))}
    .dsho-v2 button.primary{background:var(--dsho-accent);border-color:var(--dsho-accent);color:#fff}
    .dsho-v2 button.primary:hover:not(:disabled){background:#4963c4}
    .dsho-v2binding{grid-template-columns:1fr;border-color:var(--dsho-line);padding:12px}
    .dsho-v2toollist{border-color:var(--dsho-line);padding:10px;gap:12px}
    .dsho-v2.is-canvas-page .dsho-v2body{padding:0;overflow:hidden;display:flex;flex-direction:column}
    .is-canvas-page .dsho-v2pages,.is-canvas-page .dsho-v2page-canvas{flex:1;min-height:0;display:flex;flex-direction:column}
    .dsho-workspace{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden}
    .dsho-workspace-top{display:flex;gap:10px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--dsho-line);background:var(--dsho-surface);flex-wrap:wrap}
    .dsho-workspace-top select{width:auto;max-width:240px;flex:1;min-width:140px;font-weight:600}
    .dsho-workspace-top .dsho-save{margin-left:auto}
    .dsho-workspace-main{display:flex;flex:1;min-height:0;position:relative;overflow:hidden}
    .dsho-canvas-area{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;position:relative}
    .dsho-canvas{height:auto;min-height:0;flex:1;margin:0;border:0;border-radius:0;background-color:color-mix(in srgb,currentColor 2%,var(--dsho-surface));background-image:radial-gradient(circle,#8993a338 1px,transparent 1px);background-size:20px 20px}
    .dsho-connection{display:flex;gap:8px;align-items:center;padding:9px 0;border-bottom:1px solid var(--dsho-line);font-size:12px}
    .dsho-connection span{flex:1;min-width:0;overflow-wrap:anywhere}
    .dsho-connection button{flex:none}
    .dsho-stage-section{padding:12px 0;border-bottom:1px solid var(--dsho-line)}
    .dsho-stage-section h4{margin:0 0 8px}
    .dsho-connection-heading{display:flex;align-items:center;gap:8px}
    .dsho-connection-heading span{font-size:10px;color:var(--dsho-accent)}
    .dsho-flow-svg{position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none}
    .dsho-flow-svg .dsho-canvas-node{display:inline;position:static;pointer-events:all;cursor:pointer;box-shadow:none;background:none;border:0;padding:0}
    .dsho-flow-svg .dsho-node-card.dsho-join-card{fill:color-mix(in srgb,var(--dsho-accent) 7%,var(--dsho-surface));stroke:var(--dsho-accent);stroke-width:1.4}
    .dsho-flow-svg .dsho-join-inner{fill:none;stroke:color-mix(in srgb,var(--dsho-accent) 45%,transparent);stroke-width:1;pointer-events:none}
    .dsho-flow-svg .dsho-node-card{fill:var(--dsho-surface);stroke:var(--dsho-line);stroke-width:1.2}
    .dsho-flow-svg .is-selected .dsho-node-card{stroke:var(--dsho-accent);stroke-width:2}
    .dsho-flow-svg text{font-family:inherit;fill:currentColor;pointer-events:none}
    .dsho-flow-svg .dsho-svg-muted{fill:currentColor;opacity:.65}
    .dsho-flow-svg .dsho-svg-identity{fill:var(--dsho-accent)}
    .dsho-v2 .dsho-flow-svg [data-port]{position:static;transform:none;cursor:crosshair;pointer-events:all;box-shadow:none}
    .dsho-canvas-controls{position:absolute;bottom:16px;left:16px;display:flex;align-items:center;gap:4px;padding:5px;border:1px solid var(--dsho-line);border-radius:9px;background:var(--dsho-surface);box-shadow:0 3px 12px #12213b09;z-index:2}
    .dsho-canvas-controls button{border:0;padding:5px 8px}
    .dsho-canvas-controls span{font-size:11px;min-width:38px;text-align:center;font-variant-numeric:tabular-nums}
    .dsho-canvas-status{position:absolute;right:16px;bottom:21px;font-size:10px;opacity:.55;pointer-events:none}
    .dsho-inspector{width:300px;flex:none;overflow:auto;border-left:1px solid var(--dsho-line);background:var(--dsho-surface);padding:16px}
    .dsho-inspector-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:12px;border-bottom:1px solid var(--dsho-line);margin-bottom:12px}
    .dsho-workflow-preview{box-sizing:border-box;gap:12px;padding:16px;overflow:hidden;user-select:none}
    .dsho-workflow-preview h3{margin:0;text-align:center;font-size:14px;font-weight:650;overflow-wrap:anywhere}
    .dsho-preview-logic,.dsho-preview-details{min-width:0;border:1px solid var(--dsw-alias-border-l2,var(--dsho-line));border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-layer-1,var(--dsho-surface))}
    .dsho-preview-logic{flex:none;background:color-mix(in srgb,var(--dsw-alias-label-primary,currentColor) 6%,var(--dsho-surface));overflow:hidden}
    .dsho-preview-logic summary{padding:10px 12px;cursor:pointer;font-weight:600}
    .dsho-preview-logic p{max-height:22vh;overflow:auto;margin:0;padding:0 12px 12px;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55}
    .dsho-preview-details{display:flex;flex-direction:column;min-height:0;padding:10px 12px 12px}
    .dsho-preview-details h4,.dsho-preview-details [aria-label="环节详情"]{user-select:text}
    .dsho-preview-details .dsho-inspector-head{flex:none;align-items:center;justify-content:space-between}
    .dsho-preview-details h4{margin:0;overflow-wrap:anywhere}
    .dsho-v2 .dsho-preview-details .dsho-preview-close{flex:none;display:grid;place-items:center;box-sizing:border-box;width:26px;height:26px;padding:0!important;line-height:1;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,inherit);font-family:inherit;font-size:16px!important;cursor:pointer}
    .dsho-preview-close:hover{background:var(--dsw-alias-bg-layer-2,var(--dsho-soft));color:inherit}
    .dsho-preview-canvas{display:flex;flex-direction:column;min-width:0;min-height:0}
    .dsho-preview-zoom{display:flex;align-items:center;justify-content:center;gap:6px;padding:6px;flex:none}
    .dsho-preview-zoom input{width:min(90px,26%);min-width:0;accent-color:var(--dsho-accent)}
    .dsho-preview-zoom button{margin:0;white-space:nowrap}
    .dsho-inspector .dsho-v2grid{grid-template-columns:1fr;gap:10px}
    .dsho-inspector textarea{min-height:72px}
    .dsho-canvas-empty{padding:36px 24px;max-width:680px;margin:auto}
    .dsho-canvas-empty h3{font-size:20px;margin-bottom:12px}
    @container orchestrator (max-width:760px){
    .dsho-inspector{position:absolute;right:0;top:0;bottom:0;width:min(300px,85%);z-index:4;box-shadow:-12px 0 30px #12213b12}
    }
    @container orchestrator (max-width:480px){
    .dsho-v2tabs{gap:16px;padding:0 12px}
    .dsho-v2body{padding:12px}
    .dsho-v2grid{grid-template-columns:1fr}
    .dsho-workspace-top{padding:10px}
    .dsho-workspace-top button{padding:6px 8px}
    .dsho-canvas-status{display:none}
    }
  `;
  const experienceCss = `
    .dsho-access-badge[data-access=read]{--dsho-access-tint:#6294ef}
    .dsho-access-badge[data-access=write]{--dsho-access-tint:#df963d}
    .dsho-access-badge[data-access=mixed]{--dsho-access-tint:#a47ce0}
    .dsho-access-badge[data-access=dynamic]{--dsho-access-tint:#47a895}
    .dsho-access-badge{--dsho-access-bg:color-mix(in srgb,var(--dsho-access-tint) 20%,var(--dsho-surface))}
    .dsho-access-badge rect{fill:var(--dsho-access-bg)}
    span.dsho-access-badge{display:inline-block;margin-inline-start:6px;padding:2px 6px;border-radius:6px;background:var(--dsho-access-bg);font-size:11px}
    .dsho-v2,.dsho-records{--dsho-surface:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-module-platform,#fff));--dsho-line:color-mix(in srgb,currentColor 13%,transparent);--dsho-soft:color-mix(in srgb,currentColor 3%,var(--dsho-surface));--dsho-accent:#52699d;color:var(--dsw-alias-label-primary,#293244)}
    .dsho-settings-heading{padding-bottom:12px}
    .dsho-settings-heading p{font-size:12px;opacity:.6}
    .dsho-v2tabs{gap:28px;padding:0 24px}
    .dsho-v2tabs button{padding:12px 0;border:0;border-radius:0;background:none}
    .dsho-v2tabs button[aria-selected=true]{border:0;border-bottom:2px solid var(--dsho-accent);background:none;color:var(--dsho-accent)}
    .dsho-modebar{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 24px;flex:none}
    .dsho-segmented{display:flex;gap:3px;padding:3px;background:var(--dsho-soft);border:1px solid var(--dsho-line);border-radius:7px}
    .dsho-segmented button{background:none;border:0;padding:5px 17px;color:inherit;border-radius:4px;font:inherit;font-size:12px;cursor:pointer}
    .dsho-segmented button[aria-pressed=true]{background:var(--dsho-surface);box-shadow:0 1px 4px #17203912;color:var(--dsho-accent)}
    .dsho-v2card{border-color:var(--dsho-line);padding:20px;border-radius:9px;margin:0 0 16px}
    .dsho-v2body{padding:8px 24px 24px}
    .dsho-v2 h3{font-size:16px;font-weight:600}
    .dsho-v2 h4{font-weight:550}
    .dsho-v2 button,.dsho-v2 input,.dsho-v2 select,.dsho-v2 textarea{border-color:var(--dsho-line);border-radius:6px}
    .dsho-v2 button{padding:7px 11px}
    .dsho-v2 button.primary{background:#354568;border-color:#354568}
    .dsho-v2 .dsho-muted{font-size:12px;line-height:1.8;opacity:.66}
    .dsho-v2.is-canvas-page .dsho-v2body{padding:0 24px 24px}
    .dsho-workspace{border:1px solid var(--dsho-line);border-radius:10px}
    .dsho-workspace-top{padding:14px 16px;gap:7px}
    .dsho-workspace-top select{font-size:14px;border-color:transparent;background:transparent}
    .dsho-canvas{background-size:20px 20px;background-image:radial-gradient(circle,#8993a32b .65px,transparent .65px)}
    .dsho-inspector{width:300px;padding:20px}
    .dsho-node-card{filter:drop-shadow(0px 2px 3px #24385706)}
    .dsho-flow-svg .dsho-svg-identity{fill:currentColor;opacity:.72}
    .dsho-edge-label{font-size:11px;opacity:.7}
    .dsho-canvas-note{font-size:11px;color:var(--dsho-accent)}
    .dsho-run-monitor{border:1px solid var(--dsho-line);border-radius:9px;overflow:hidden;margin:16px 0;background:var(--dsho-surface)}
    .dsho-monitor-head{padding:19px 22px;border-bottom:1px solid var(--dsho-line);display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}
    .dsho-monitor-head h3{margin:0;font-size:16px}
    .dsho-monitor-head>div:first-child{flex:1;min-width:0}
    .dsho-monitor-goal{font-size:12px;margin-top:8px}
    .dsho-monitor-goal summary{cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
    .dsho-monitor-main{display:flex;min-height:380px;max-height:650px}
    .dsho-monitor-stages{width:var(--dsho-stages-w,210px);flex:none;padding:14px 10px;border-right:1px solid var(--dsho-line);overflow:auto;background:var(--dsho-soft)}
    .dsho-monitor-stages button{display:flex;align-items:center;gap:8px;padding:12px 10px;width:100%;text-align:left;white-space:normal;border:0;background:none;margin:3px 0}
    .dsho-monitor-stages button[aria-pressed=true]{background:color-mix(in srgb,var(--dsho-accent) 10%,var(--dsho-surface));color:var(--dsho-accent)}
    .dsho-monitor-stages .stage-title{flex:1;font-size:12px}
    .dsho-monitor-stages small{font-size:10px;opacity:.6}
    .dsho-monitor-table{width:100%;border-collapse:collapse;margin-top:20px;font-size:12px}
    .dsho-monitor-table th,.dsho-monitor-table td{text-align:left;padding:13px 8px;border-bottom:1px solid var(--dsho-line);font-weight:400;overflow-wrap:anywhere}
    .dsho-monitor-table th{font-size:10px;opacity:.6}
    .dsho-monitor-table tr[role=button]{cursor:pointer}
    .dsho-monitor-table tr[role=button]:hover,.dsho-monitor-table tr[aria-selected=true]{background:var(--dsho-soft)}
    .dsho-monitor-detail{min-width:0;overflow:auto}
    .dsho-monitor-main:not(.is-resizing) .dsho-monitor-stages{transition:width .18s ease}
    .dsho-col-resizer{flex:none;width:11px;margin:0 -6px;position:relative;z-index:5;cursor:col-resize;touch-action:none;outline:none;background:none;border:0;padding:0}
    .dsho-col-resizer::before{content:'';position:absolute;left:50%;top:14px;bottom:14px;width:2px;margin-left:-1px;border-radius:2px;background:var(--dsho-accent);opacity:0;transition:opacity .16s ease,top .18s ease,bottom .18s ease}
    .dsho-col-resizer::after{content:'';position:absolute;left:50%;top:50%;width:4px;height:0;transform:translate(-50%,-50%);border-radius:4px;background:var(--dsho-accent);opacity:0;transition:opacity .16s ease,height .2s ease}
    .dsho-col-resizer:hover::before,.dsho-col-resizer:focus-visible::before{opacity:.5;top:0;bottom:0}
    .dsho-col-resizer:hover::after,.dsho-col-resizer:focus-visible::after{opacity:.95;height:40px}
    .dsho-col-resizer:focus-visible::before{opacity:.7}
    .dsho-monitor-main.is-resizing{cursor:col-resize;user-select:none}
    .dsho-monitor-main.is-resizing .dsho-col-resizer::before{opacity:.75;top:0;bottom:0}
    .dsho-monitor-main.is-resizing .dsho-col-resizer::after{opacity:1;height:60px}
    .dsho-monitor-detail h4{font-size:14px;margin:0 0 12px}
    .dsho-monitor-detail details{margin:14px 0}
    .dsho-monitor-detail summary{font-size:12px;cursor:pointer}
    .dsho-monitor-detail pre{font:12px/1.8 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto;background:var(--dsho-soft);padding:12px;border-radius:6px}
    .dsho-live-summary{display:grid;gap:3px;min-width:0;margin-top:4px;font-size:11px;line-height:1.5}
    .dsho-live-summary .dsho-live-phase{color:var(--dsho-accent);overflow-wrap:anywhere}
    .dsho-live-summary time{font-size:10px;opacity:.6}
    .dsho-live-panel{margin:16px 0;padding:12px;border:1px solid var(--dsho-line);border-radius:8px;background:var(--dsho-soft)}
    .dsho-live-panel h4{font-size:12px;margin:0 0 8px}
    .dsho-live-panel .dsho-live-summary{margin:0}
    .dsho-process-output{min-width:0;margin-top:10px;font-size:12px;line-height:1.7}
    .dsho-process-reader{min-width:0;overflow-wrap:anywhere}
    .dsho-process-section+.dsho-process-section{margin-top:14px;padding-top:12px;border-top:1px solid var(--dsho-line)}
    .dsho-process-section h5{font-size:11px;font-weight:600;margin:0 0 6px;color:inherit;opacity:.65}
    .dsho-process-fields{margin:0;display:grid;gap:10px;min-width:0}
    .dsho-process-fields>div{min-width:0}
    .dsho-process-fields dt{font-size:11px;font-weight:550;opacity:.65;margin-bottom:2px}
    .dsho-process-fields dd{margin:0;min-width:0}
    .dsho-process-list{margin:4px 0;padding-left:20px;display:grid;gap:12px}
    .dsho-process-list>li{min-width:0;padding-left:2px}
    .dsho-process-item-title{display:block;font-size:12px;margin-bottom:3px;line-height:1.6}
    .dsho-process-item-meta{font-size:10px;opacity:.6;margin:0 0 7px}
    .dsho-process-notice{font-size:11px;opacity:.65;margin:10px 0 0;line-height:1.6}
    .dsho-monitor-detail .dsho-process-raw{border-top:1px solid var(--dsho-line);padding-top:8px;margin:12px 0 0}
    .dsho-process-raw>summary{font-size:10px;opacity:.65}
    .dsho-monitor-detail .dsho-process-raw pre{max-height:240px;font:11px/1.6 ui-monospace,monospace;padding:10px;margin:8px 0 0}
    .dsho-monitor-detail .dsho-process-output .dsho-md pre{padding:10px;margin:8px 0;font:11px/1.6 ui-monospace,monospace}
    @media(max-width:480px){
      .dsho-monitor-main .dsho-monitor-stages{width:100%;max-height:140px;border-right:0;border-bottom:1px solid var(--dsho-line)}
      .dsho-monitor-table{table-layout:fixed}
      .dsho-monitor-table th,.dsho-monitor-table td{padding:10px 5px}
      .dsho-monitor-detail{padding:16px}
    }
    .dsho-result-summary{font-size:12px;line-height:1.9;white-space:pre-wrap;overflow-wrap:anywhere;padding:13px;border-radius:7px;background:var(--dsho-soft)}
    .dsho-status-completed{color:#648671}
    .dsho-status-running{color:#627eb3}
    .dsho-status-blocked,.dsho-status-failed,.dsho-status-interrupted{color:#b47758}
    .dsho-tool-log{padding-left:13px;border-left:1px solid var(--dsho-line);font-size:11px;line-height:1.8;margin:12px 0;overflow-wrap:anywhere}
    .dsho-tool-log strong{display:block;font-weight:500}
    .dsho-monitor-empty{padding:25px 0;font-size:12px;line-height:1.9;opacity:.65}
    .dsho-records{box-sizing:border-box;display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;width:100%;height:100%;padding:12px;overflow:auto;overflow-x:hidden;font:13px/1.6 system-ui,sans-serif;container-type:inline-size;container-name:dsho-records}
    .dsho-records *{box-sizing:border-box}
    .dsho-records p{margin:6px 0}
    .dsho-records .dsho-muted{font-size:12px;opacity:.63;overflow-wrap:anywhere}
    .dsho-records button,.dsho-records select{font:inherit;color:inherit;border:1px solid var(--dsho-line);border-radius:6px;padding:7px 10px;background:var(--dsho-surface);cursor:pointer}
    .dsho-records .dsho-segmented button{border:0}
    .dsho-records-empty{padding:45px 28px;border:1px dashed var(--dsho-line);border-radius:9px;margin:18px auto 0;width:100%;max-width:760px;text-align:center}
    .dsho-records-empty h3{font-size:16px;font-weight:550}
    .dsho-records-content{width:min(100%,1480px);margin-inline:auto}
    .dsho-record-toolbar{display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;min-width:0}
    .dsho-record-picker{position:relative;z-index:5;min-width:148px}
    .dsho-records .dsho-record-picker>summary{padding:7px 11px;border:1px solid var(--dsho-line);border-radius:8px;background:var(--dsho-surface)}
    .dsho-record-picker-options{position:absolute;inset:calc(100% + 5px) 0 auto;display:grid;gap:2px;max-height:220px;overflow:auto;padding:4px;border:1px solid var(--dsho-line);border-radius:8px;background:var(--dsho-surface);box-shadow:var(--mac-shadow)}
    .dsho-record-picker:not([open])>.dsho-record-picker-options{display:none}
    .dsho-records .dsho-record-picker-options button{text-align:start;border:0!important;box-shadow:none!important;background:transparent!important}
    .dsho-records .dsho-record-picker-options button:is(:hover,[aria-current=true]){background:var(--mac-accent-soft,var(--dsho-soft))!important}
    .dsho-record-toolbar>.dsho-monitor-goal{box-sizing:border-box;flex:1 0 100%;min-width:0;margin:0;padding:8px 12px;border:1px solid var(--dsw-alias-border-l2,var(--dsho-line));border-radius:var(--dsw-radius-md,10px);background:var(--dsho-surface)}
    .dsho-record-toolbar>.dsho-monitor-goal summary span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dsho-records .dsho-run-monitor{display:grid;gap:8px;margin:10px 0 0;padding:0;border:0;box-shadow:none;background:transparent}
    .dsho-records .dsho-monitor-head,.dsho-records .dsho-monitor-main,.dsho-records .dsho-collaboration-panel,.dsho-records .dsho-delivery-result{border:1px solid var(--dsw-alias-border-l2,var(--dsho-line));border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-layer-1,var(--dsho-surface));min-width:0}
    .dsho-records .dsho-monitor-main{overflow:hidden}
    .dsho-records .dsho-collaboration-panel,.dsho-records .dsho-delivery-result{margin:0;padding:0}
    .dsho-records summary{list-style:none;cursor:pointer}
    .dsho-records summary::-webkit-details-marker{display:none}
    .dsho-records summary::before{content:'';width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);opacity:.65}
    .dsho-records details[open]>summary::before{transform:rotate(45deg)}
    .dsho-records summary{display:grid;grid-template-columns:8px minmax(0,1fr);align-items:center;column-gap:8px;overflow-wrap:anywhere}
    .dsho-records summary:focus-visible{outline:2px solid var(--dsho-accent);outline-offset:-2px;border-radius:6px}
    .dsho-records .dsho-record-disclosure{grid-template-columns:8px minmax(0,1fr) auto;padding:8px 12px;min-height:38px;font-weight:600}
    .dsho-records .dsho-collaboration-body{padding:8px 10px 10px;border-top:1px solid var(--dsho-line)}
    .dsho-records .dsho-collaboration-messages{max-height:min(380px,50vh);margin:0;overflow-x:hidden}
    .dsho-records .dsho-collaboration-message{min-width:0;padding:0;background:var(--dsho-soft)!important}
    .dsho-records .dsho-collaboration-message.is-agent{margin-inline-end:12%}
    .dsho-records .dsho-collaboration-message.is-user{margin-inline-start:12%;background:color-mix(in srgb,var(--dsho-accent) 7%,var(--dsho-surface))!important}
    .dsho-records .dsho-collaboration-message summary{padding:7px 10px}
    .dsho-collaboration-author{grid-column:2;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;font-weight:600;margin-bottom:2px}
    .dsho-collaboration-preview{grid-column:2;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dsho-collaboration-message details[open] .dsho-collaboration-preview{display:none}
    .dsho-records .dsho-collaboration-text{padding:0 12px 8px;min-width:0}
    .dsho-records :is(.dsho-monitor-reader,.dsho-collaboration-text,.dsho-monitor-goal,.dsho-delivery-result){min-width:0;overflow-wrap:anywhere}
    .dsho-records :is(pre,code){max-width:100%;white-space:pre-wrap!important;overflow-wrap:anywhere;word-break:break-word}
    .dsho-records table{table-layout:fixed;width:100%;max-width:100%;overflow-wrap:anywhere}
    .dsho-records .dsho-monitor-main .dsho-monitor-reader{padding:12px;overflow-x:hidden}
    .dsho-records .dsho-monitor-head{gap:8px;padding:10px 12px!important}
    .dsho-records .dsho-monitor-head h3{font-size:14px;overflow-wrap:anywhere}
    .dsho-records .dsho-delivery-result>ul,.dsho-records .dsho-delivery-result>table{width:calc(100% - 28px);margin:0 14px 12px}
    .dsho-records .dsho-trace{padding-top:14px}
    .dsho-records .dsho-v2error{padding:12px;border:1px solid #c4543d33;border-radius:6px}
    .dsho-records .dsho-trace .viewbar{padding:10px 0}
    .dsho-records .dsho-v2bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .dsho-records .dsho-v2state{font-size:11px;border:1px solid var(--dsho-line);border-radius:5px;padding:2px 6px}
    .dsho-records .dsho-v2notice{padding:12px;background:var(--dsho-soft);border-left:2px solid var(--dsho-accent);font-size:12px;overflow-wrap:anywhere}
    .dsho-environments{display:grid;gap:14px;margin-bottom:24px}
    .dsho-environment{padding:20px 22px;border:1px solid var(--dsho-line);border-radius:9px}
    .dsho-environment-head{display:flex;gap:12px;align-items:center}
    .dsho-environment-icon{width:36px;height:36px;border-radius:8px;border:1px solid var(--dsho-line);display:grid;place-items:center;font-weight:600;background:var(--dsho-soft)}
    .dsho-environment-name{flex:1}
    .dsho-environment-name h4{margin:0 0 4px;font-size:15px}
    .dsho-environment-checks{display:flex;gap:20px;flex-wrap:wrap;border-top:1px solid var(--dsho-line);padding-top:15px;margin-top:18px;font-size:11px}
    .dsho-environment-checks b{font-weight:500;margin-right:6px}
    .dsho-environment details{margin-top:16px;font-size:12px}
    .dsho-identity-heading{display:flex;justify-content:space-between;align-items:center;margin:0 0 18px}
    .dsho-identity-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:16px}
    .dsho-identity-card{display:flex;flex-direction:column;align-items:flex-start;margin:0}
    .dsho-identity-card h4{font-size:16px;margin:15px 0 8px}
    .dsho-identity-card p{flex:1}
    .dsho-identity-card button{width:100%;margin-top:13px}
    .dsho-v2page>div{width:100%}
    .dsho-template-menu{position:relative;font-size:12px;flex:none}
    .dsho-template-menu>summary{list-style:none;cursor:pointer;padding:7px 10px;border:1px solid var(--dsho-line);border-radius:6px}
    .dsho-template-menu-items{position:absolute;top:100%;left:0;z-index:10;min-width:180px;padding:6px;background:var(--dsho-surface);border:1px solid var(--dsho-line);border-radius:8px;box-shadow:0 8px 28px #1520331a;display:grid;gap:4px}
    .dsho-template-menu-items button{text-align:left;justify-content:flex-start;border:0}
    .dsho-v2 .dsho-workspace-top .dsho-save{margin-left:auto}
    .dsho-records .dsho-monitor-stages button{border:0;background:none;padding:12px 10px}
    .dsho-records .dsho-monitor-stages button[aria-pressed=true]{background:color-mix(in srgb,var(--dsho-accent) 10%,var(--dsho-surface))}
    .dsho-records .dsho-detail-close{border:0;background:none;padding:0 5px}
    .dsho-trace .viewbar{flex-wrap:wrap}
    .dsho-trace .viewbar select{margin-left:auto;max-width:min(480px,100%);min-width:0}
    .dsho-trace .viewbar:has(select) .hint{display:none}
    @media(max-width:640px){
    .dsho-records{padding:20px 14px}
    .dsho-monitor-stages{width:135px}
    .dsho-modebar{padding:10px 14px}
    .dsho-modebar>.dsho-muted{display:none}
    .dsho-v2.is-canvas-page .dsho-v2body{padding:0 12px 14px}
    .dsho-workspace-top{gap:6px}
    .dsho-workspace-top select{min-width:140px;max-width:100%}
    }
    .dsho-settings-host .dsho-v2{font-size:14px}
    .dsho-settings-host .dsho-v2body{background:var(--dsho-surface);padding-top:20px}
    .dsho-settings-host .dsho-v2 button,.dsho-settings-host .dsho-v2 input,.dsho-settings-host .dsho-v2 select,.dsho-settings-host .dsho-v2 textarea{font-size:13px;line-height:1.5}
    .dsho-settings-host .dsho-v2tabs button{font-size:14px;padding:14px 0}
    .dsho-settings-host .dsho-v2grid label{font-size:13px}
    .dsho-settings-host .dsho-modebar{padding-top:12px;padding-bottom:12px}
    .dsho-settings-host .dsho-workspace-top{padding:10px 14px}
    .dsho-v2pages:has(>.dsho-v2page-identities[aria-hidden=false] .dsho-identity-editor),.dsho-v2page-identities:has(.dsho-identity-editor){height:100%;min-height:0}
    .dsho-identity-editor{display:flex;flex-direction:column;height:100%;min-height:0}
    .dsho-identity-body{display:grid;grid-template-columns:minmax(180px,232px) minmax(0,1fr);gap:22px;flex:1;min-height:0;overflow:hidden}
    .dsho-identity-rail{display:flex;flex-direction:column;min-width:0;min-height:0;gap:10px}
    .dsho-identity-rail-head{display:flex;gap:8px;align-items:center;flex:none}
    .dsho-identity-rail-head input{flex:1;min-width:0}
    .dsho-identity-rail-head button{flex:none}
    .dsho-identity-rail-list{display:flex;flex-direction:column;gap:4px;overflow:auto;min-height:0;flex:1;padding-right:2px}
    .dsho-identity-rail-empty{margin:8px 2px}
    /* 矮长条：单行高度，纵向堆叠；名称与模型并排在一条窄线里。 */
    .dsho-identity-chip{display:flex;align-items:center;gap:8px;width:100%;min-width:0;flex:none;
      padding:7px 9px!important;text-align:left;border-radius:7px!important;border:1px solid transparent!important;
      background:transparent!important;box-shadow:none!important;line-height:1.35}
    .dsho-identity-chip.is-active{background:var(--mac-accent-soft)!important;border-color:color-mix(in srgb,var(--mac-accent) 45%,transparent)!important}
    .dsho-identity-chip-mark{flex:none;display:grid;place-items:center;width:22px;height:22px;border-radius:6px;
      background:var(--mac-field-strong);color:var(--mac-accent);font-size:11px;font-weight:600}
    .dsho-identity-chip-body{display:grid;gap:1px;min-width:0;flex:1}
    .dsho-identity-chip-body strong{font-size:12.5px;font-weight:560;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dsho-identity-chip-meta{display:flex;align-items:center;gap:6px;min-width:0;font-size:10.5px;opacity:.6}
    .dsho-identity-chip-meta>span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dsho-identity-chip-meta .dsho-cli-chip{flex:none;font-size:9px!important;padding:0 5px!important;opacity:1}
    .dsho-identity-detail{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden}
    .dsho-identity-overview{display:flex;flex-direction:column;gap:14px;min-height:0;overflow:auto;padding:2px 2px 8px}
    .dsho-identity-overview-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
    .dsho-identity-overview-head h4{margin:0;font-size:17px;font-weight:620;letter-spacing:-.01em}
    .dsho-identity-overview-head p{margin:4px 0 0}
    .dsho-identity-facts{display:grid;grid-template-columns:76px minmax(0,1fr);gap:8px 14px;margin:0;font-size:12px;
      border:1px solid var(--mac-line);border-radius:9px;padding:12px 14px;background:color-mix(in srgb,currentColor 1.6%,var(--dsho-surface))}
    .dsho-identity-facts dt{opacity:.55;font-size:11px}
    .dsho-identity-facts dd{margin:0;min-width:0;overflow-wrap:anywhere}
    .dsho-identity-overview h5{margin:0;font-size:12px;font-weight:600;opacity:.6}
    .dsho-identity-prompt-view{margin:0;padding:12px 14px;border-radius:9px;border:1px solid var(--mac-line);
      background:var(--mac-field);font:inherit;font-size:12px;line-height:1.75;white-space:pre-wrap;overflow-wrap:anywhere;max-height:none}
    .dsho-identity-editor .dsho-identity-heading{flex:none;gap:20px;padding:0 0 18px;margin:0;border-bottom:1px solid var(--dsho-line)}
    .dsho-identity-heading h3{margin:0}
    .dsho-identity-heading p{margin:5px 0 0}
    .dsho-identity-navigation{display:flex;align-items:center;gap:8px}
    .dsho-identity-navigation select{width:170px}
    .dsho-identity-content{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:32px;overflow:auto;min-height:0;flex:1;padding:22px 2px}
    .dsho-identity-content section{min-width:0}
    .dsho-identity-content h4{font-size:14px;margin:0 0 18px}
    .dsho-identity-content .dsho-v2grid{margin:0 0 24px;gap:16px}
    .dsho-identity-basics .dsho-v2grid{grid-template-columns:1fr}
    .dsho-identity-basics textarea{min-height:72px}
    .dsho-identity-prompt textarea{min-height:220px;line-height:1.8!important}
    .dsho-identity-runtime{border-left:1px solid var(--dsho-line);padding-left:28px}
    .dsho-identity-runtime .dsho-v2grid{grid-template-columns:repeat(2,minmax(0,1fr))}
    .dsho-identity-runtime .dsho-v2toollist{max-height:220px}
    .dsho-identity-actions{display:flex;gap:8px;align-items:center;flex:none;padding:16px 0 0;border-top:1px solid var(--dsho-line);background:var(--dsho-surface)}
    .dsho-identity-actions .danger{margin-left:auto}
    .dsho-identity-actions .primary{min-width:112px}
    .dsho-identity-card{padding:20px}
    .dsho-identity-card .dsho-environment-icon{color:var(--dsho-accent);background:color-mix(in srgb,var(--dsho-accent) 7%,var(--dsho-surface));border:0}
    @container orchestrator (max-width:700px){
    .dsho-identity-body{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr);gap:14px;overflow:auto}
    .dsho-identity-rail-list{flex-direction:row;overflow-x:auto;overflow-y:hidden;padding-bottom:4px}
    .dsho-identity-chip{width:auto;max-width:220px}
    .dsho-identity-content{grid-template-columns:1fr;gap:20px}
    .dsho-identity-runtime{border-left:0;border-top:1px solid var(--dsho-line);padding:20px 0 0}
    .dsho-identity-heading{flex-wrap:wrap}
    .dsho-identity-navigation{width:100%}
    .dsho-identity-runtime .dsho-v2grid{grid-template-columns:1fr}
    .dsho-identity-navigation select{flex:1}
    .dsho-identity-prompt textarea{min-height:160px}
    }
    .dsho-confirmation-notice{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 22px;background:var(--dsho-soft);border-bottom:1px solid var(--dsho-line)}
    .dsho-confirmation-notice p{margin:5px 0 0}
    .dsho-confirmation-notice button{flex:none}
    .dsho-confirmation-backdrop{position:fixed;inset:0;background:#10182866;display:grid;place-items:center;padding:24px;z-index:1000}
    .dsho-confirmation-dialog{width:min(760px,100%);min-width:0;max-height:85dvh;background:var(--dsho-surface);color:inherit;border:1px solid var(--dsho-line);border-radius:12px;box-shadow:0 20px 70px #0003;display:flex;flex-direction:column}
    .dsho-confirmation-dialog header,.dsho-confirmation-dialog footer{padding:18px 22px;display:flex;gap:10px;align-items:center;justify-content:space-between;flex:none}
    .dsho-confirmation-dialog header{border-bottom:1px solid var(--dsho-line)}
    .dsho-confirmation-dialog footer{border-top:1px solid var(--dsho-line);justify-content:flex-end}
    .dsho-confirmation-scroll pre{max-height:none;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere}
    .dsho-confirmation-scroll{overflow:auto;overflow-x:hidden;padding:0 22px 20px}
    .dsho-confirmation-scroll label{display:grid;gap:8px;font-size:13px}
    .dsho-status-waiting{color:#a36c16}
    .dsho-confirmation-result dt{font-weight:600;margin-top:14px}
    .dsho-confirmation-result dd{margin:6px 0 14px;padding-left:12px;border-left:2px solid var(--dsho-line)}
    .dsho-confirmation-result p{overflow-wrap:anywhere;line-height:1.8}
    .dsho-confirmation-result ol{padding-left:20px}
    .dsho-md{min-width:0}
    .dsho-md p{margin:6px 0;line-height:1.8;overflow-wrap:anywhere}
    .dsho-md ul,.dsho-md ol{margin:6px 0;padding-left:22px;line-height:1.8}
    .dsho-md li{margin:3px 0;overflow-wrap:anywhere}
    .dsho-md code{background:var(--dsho-soft);border:1px solid var(--dsho-line);padding:1px 5px;border-radius:4px;font-family:ui-monospace,monospace;font-size:12px;overflow-wrap:anywhere}
    .dsho-md blockquote{margin:8px 0;padding:4px 12px;border-left:2px solid var(--dsho-line);opacity:.85}
    .dsho-md pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--dsho-soft);border:1px solid var(--dsho-line);border-radius:6px;padding:10px 12px;font-family:ui-monospace,monospace;font-size:12px;line-height:1.6;max-height:320px;overflow:auto;margin:8px 0}
    .dsho-md h4,.dsho-md h5,.dsho-md h6{margin:14px 0 6px;font-size:14px}
    .dsho-confirmation-result details{margin:18px 0;opacity:.7}
    .dsho-monitor-main{flex-wrap:nowrap;min-height:500px;height:min(78dvh,900px);max-height:none}
    .dsho-monitor-main .dsho-stage-tree{position:relative;width:var(--dsho-stages-w,280px);min-width:0;max-height:none;padding:0!important;overflow:auto;flex:none}
    .dsho-stage-tree-heading{position:sticky;top:0;z-index:4;display:flex;justify-content:space-between;gap:10px;padding:16px 14px 12px;background:var(--dsho-surface);font-size:12px;font-weight:600;border-bottom:1px solid var(--dsho-line)}
    .dsho-stage-tree-heading span{font-size:10px;font-weight:400;opacity:.6}
    .dsho-records .dsho-monitor-main .dsho-stage-tree{background-image:radial-gradient(circle,var(--dsho-line) .75px,transparent .75px)!important;background-size:18px 18px!important}
    .dsho-stage-tree-graph{position:relative;width:calc(100% - 12px);min-width:0;margin:8px auto}
    .dsho-stage-tree-lines{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
    .dsho-stage-tree-edge{fill:none;stroke:color-mix(in srgb,currentColor 38%,transparent);stroke-width:3}
    .dsho-stage-tree-edge.is-return{stroke:var(--dsho-accent);stroke-dasharray:9 6}
    .dsho-stage-tree-edge.is-skipped{opacity:.4}
    .dsho-stage-tree-lines .dsho-node-card{fill:var(--dsho-surface);stroke:var(--mac-line-strong,var(--dsho-line));stroke-width:1;vector-effect:non-scaling-stroke}
    .dsho-stage-tree-lines .dsho-join-inner{fill:none;stroke:var(--dsho-line);vector-effect:non-scaling-stroke}
    .dsho-stage-tree-lines [data-state=completed] .dsho-node-card{stroke:color-mix(in srgb,var(--mac-green,#648671) 55%,var(--dsho-line))}
    .dsho-stage-tree-lines [data-state=running] .dsho-node-card,.dsho-stage-tree-lines [data-state=waiting] .dsho-node-card{fill:var(--mac-accent-soft);stroke:var(--dsho-accent)}
    .dsho-stage-tree-lines [data-state=blocked] .dsho-node-card,.dsho-stage-tree-lines [data-state=failed] .dsho-node-card{fill:color-mix(in srgb,var(--mac-danger,#b47758) 10%,var(--dsho-surface));stroke:var(--mac-danger,#b47758)}
    .dsho-stage-tree-lines .is-selected .dsho-node-card{stroke:var(--dsho-accent);stroke-width:2}
    .dsho-records .dsho-monitor-main .dsho-stage-tree .dsho-stage-tree-graph>button{box-sizing:border-box;position:absolute;display:block;margin:0!important;padding:0 3px!important;min-width:0;min-height:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center;font-size:clamp(9px,1.6cqw,12px)!important;background:transparent!important;border:0!important;box-shadow:none!important;color:inherit!important}
    .dsho-stage-tree-graph>button:focus-visible{outline:2px solid var(--dsho-accent);outline-offset:2px}
    .dsho-monitor-workspace{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;background:var(--dsho-surface)}
    .dsho-stage-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:20px 26px 16px;flex:none}
    .dsho-stage-heading h4{font-size:17px;font-weight:600;margin:0 0 5px}
    .dsho-stage-state{font-size:11px;border:1px solid var(--dsho-line);border-radius:5px;padding:3px 8px;white-space:nowrap}
    .dsho-stage-summary{padding:10px 12px;overflow-wrap:anywhere}.dsho-stage-summary h4{font-size:13px;margin:0 0 4px}.dsho-stage-summary>span{font-size:11px}
    .dsho-agent-toolbar{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:flex-start;padding:9px 12px;border-block:1px solid var(--dsho-line);background:var(--dsho-soft);flex:none;min-width:0}
    .dsho-agent-field{display:grid;gap:5px;min-width:0}
    .dsho-agent-access .dsho-access-badge{justify-self:start;margin-inline-start:0}
    .dsho-agent-field>span:first-child{font-size:10px;opacity:.6}
    .dsho-agent-field strong{font-size:12px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dsho-agent-picker{flex:1 1 150px;max-width:260px}
    .dsho-agent-picker select,.dsho-agent-history select{width:100%;min-width:0;max-width:100%;padding:5px 8px!important;font-size:12px!important;text-overflow:ellipsis}
    .dsho-agent-status{flex:0 1 155px;min-width:100px}
    .dsho-agent-status .dsho-live-summary{margin-top:0;font-size:10px}
    .dsho-agent-environment{flex:2 1 180px}
    .dsho-agent-history{flex:0 1 150px;min-width:120px}
    .dsho-monitor-main .dsho-monitor-reader{width:auto;min-width:0;min-height:0;max-height:none;flex:1;overflow:auto;border:0;padding:24px clamp(20px,4%,56px);transition:none}
    .dsho-monitor-reader>*{max-width:960px;margin-left:auto;margin-right:auto}
    .dsho-monitor-reader .dsho-live-panel{margin-block:0 10px;padding:10px 12px}
    .dsho-monitor-reader>:is(.dsho-stage-result,.dsho-tool-disclosure,.dsho-stage-checks){margin-block:0 10px;padding:0;border:1px solid var(--dsho-line);border-radius:8px;overflow:hidden}
    .dsho-monitor-reader>:is(.dsho-stage-result,.dsho-tool-disclosure,.dsho-stage-checks)>summary{padding:10px 12px;font-size:12px;font-weight:600}
    .dsho-monitor-reader>:is(.dsho-stage-result,.dsho-tool-disclosure,.dsho-stage-checks)[open]>summary{border-bottom:1px solid var(--dsho-line)}
    .dsho-stage-result>.dsho-process-output,.dsho-stage-checks>:is(ul,pre){margin:0;padding:10px 12px}
    .dsho-stage-checks>ul{padding-inline-start:28px}
    .dsho-stage-checks>pre{white-space:pre-wrap;overflow-wrap:anywhere}
    .dsho-stage-result-preview{grid-column:2;min-width:0;display:block;margin:6px 0 0;font-size:13px;font-weight:400;overflow-wrap:anywhere;white-space:pre-wrap}
    .dsho-stage-result[open] .dsho-stage-result-preview{display:none}
    .dsho-monitor-main .dsho-status-completed{color:color-mix(in srgb,var(--mac-green,#648671) 50%,currentColor)}
    .dsho-monitor-main .dsho-status-running{color:color-mix(in srgb,var(--mac-accent,#627eb3) 65%,currentColor)}
    .dsho-monitor-main .dsho-status-failed,.dsho-monitor-main .dsho-status-interrupted,.dsho-monitor-main .dsho-status-blocked{color:color-mix(in srgb,var(--mac-danger,#b47758) 65%,currentColor)}
    .dsho-agent-process{min-width:0;display:flex;flex-direction:column;border-right:1px solid var(--dsho-line);background:var(--dsho-soft);overflow:hidden}
    .dsho-tool-disclosure .dsho-agent-process{border:0}
    .dsho-tool-disclosure .dsho-process-scroll{max-height:230px}
    .dsho-stage-summary select{margin-top:6px;max-width:100%}
    .dsho-process-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:16px;border-bottom:1px solid var(--dsho-line);flex:none}
    .dsho-process-heading strong{font-size:13px}.dsho-process-heading>span{font-size:10px;opacity:.6;white-space:nowrap}
    .dsho-process-scroll{position:relative;min-height:0;overflow:auto;flex:1;padding:8px}
    .dsho-process-chain{list-style:none;margin:0!important;padding:0!important;display:flex;flex-direction:column;gap:3px}
    .dsho-process-chain>li{position:relative;padding:0;margin:0;min-width:0}
    .dsho-records .dsho-monitor-main .dsho-process-chain .dsho-process-node{display:flex;align-items:center;gap:8px;width:100%;text-align:left;min-width:0;min-height:34px;padding:4px 8px!important;border:1px solid transparent!important;border-radius:6px!important;background:transparent!important;margin:0!important}
    .dsho-records .dsho-monitor-main .dsho-process-chain .dsho-process-node[aria-expanded=true]{background:var(--mac-accent-soft,var(--dsho-soft))!important;box-shadow:none!important}
    .dsho-tool-detail{min-width:0;padding:2px 8px 8px;margin:4px 0 6px 13px;border-inline-start:1px solid var(--dsho-line)}
    .dsho-process-node:focus-visible{outline:2px solid var(--dsho-accent);outline-offset:2px}
    .dsho-process-node>.dsho-process-symbol{flex:none;width:12px;text-align:center;font-size:12px;line-height:1}
    .dsho-process-node>.dsho-process-tool-copy{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;flex:1}
    .dsho-process-tool-copy strong{font-size:12px;font-weight:550;white-space:normal;overflow-wrap:anywhere}
    .dsho-process-node small{font-size:10px;opacity:.72;flex:none}
    .dsho-process-empty{padding:18px 4px;font-size:12px;line-height:1.7}
    .dsho-tool-timing{display:grid;grid-template-columns:auto 1fr;gap:8px 16px;font-size:11px;margin:6px 0}.dsho-tool-timing dt{opacity:.6}.dsho-tool-timing dd{margin:0}
    .dsho-tool-detail-card{border:1px solid var(--dsho-line);border-radius:8px;padding:10px;margin:10px 0;overflow-wrap:anywhere}.dsho-tool-detail-card h4{margin:0 0 12px;font-size:13px}
    .dsho-records :is(.dsho-stage-tree-heading,.dsho-process-heading,.dsho-stage-heading){
      box-sizing:border-box;height:42px;flex:none;display:flex;align-items:center;justify-content:space-between;
      gap:8px;padding:0 10px;border-bottom:1px solid var(--dsho-line);background:var(--dsho-surface);
      font-size:13px;font-weight:600;line-height:1.3
    }
    .dsho-records .dsho-stage-heading>div{display:flex;align-items:baseline;gap:8px;min-width:0}
    .dsho-records .dsho-stage-heading h4{min-width:0;margin:0;font:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dsho-records .dsho-stage-heading .dsho-muted{flex:none;font-size:10px;font-weight:400}
    .dsho-records .dsho-stage-heading .dsho-stage-state{flex:none;font-weight:400}
    .dsho-records .dsho-stage-heading+.dsho-agent-toolbar{border-top:0}
    @container dsho-records (max-width:740px){.dsho-records .dsho-stage-heading .dsho-muted{display:none}}
    .dsho-record-panel-switch{display:none}
    @container dsho-records (min-width:561px) and (max-width:950px){
      .dsho-records .dsho-monitor-main .dsho-stage-tree{width:clamp(220px,34cqw,310px)}
      .dsho-records .dsho-col-resizer{display:none}
    }
    @container dsho-records (max-width:560px){
      .dsho-records .dsho-col-resizer{display:none}
      .dsho-records .dsho-record-panel-switch{display:flex;gap:4px;padding:4px;border-radius:8px;background:var(--dsho-soft)}
      .dsho-record-panel-switch button{flex:1;min-width:0;border:0;background:transparent;padding:6px 4px}
      .dsho-record-panel-switch button[aria-pressed=true]{background:var(--dsho-surface);box-shadow:0 1px 3px #0002}
      .dsho-records .dsho-monitor-main{display:block;height:auto;min-height:0}
      .dsho-records .dsho-monitor-main> :is(.dsho-stage-tree,.dsho-monitor-workspace){display:none}
      .dsho-records .dsho-monitor-main[data-panel=stages]>.dsho-stage-tree,
      .dsho-records .dsho-monitor-main[data-panel=detail]>.dsho-monitor-workspace{display:flex;flex-direction:column;width:100%;max-height:none;min-height:0;border:0}
      .dsho-records .dsho-monitor-main :is(.dsho-process-scroll,.dsho-monitor-reader){max-height:65dvh}
    }
  `;
  function useV2Panel(owner, interval = 2500) {
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [pollError, setPollError] = useState('');
    const [nonce, setNonce] = useState(0);
    const refresh = () => setNonce(n => n + 1);
    useEffect(() => {
      let alive = true, timer;
      async function tick() {
        try {
          const value = await api(`v2/panel?owner=${encodeURIComponent(owner || '')}`);
          if (alive) {setData(value); setPollError('');}
        } catch (e) {if (alive) setPollError(e.message);}
        if (alive) timer = setTimeout(tick, interval);
      }
      tick();
      return () => {alive = false; clearTimeout(timer);};
    }, [owner, nonce, interval]);
    return {data, error: error || pollError, setError, refresh};
  }
  function V2Pane() {
    // 运行由会话输入区启动（选择流程后发送第一条消息），设置页只负责配置。
    const [active, setActive] = useState('canvas');
    // 设置页只读取工作流、身份与模型目录，不绑定具体会话。
    const {data, error, setError, refresh} = useV2Panel('');
    const pageNode = (id, node) => h('div', {className: `dsho-v2page dsho-v2page-${id}`, style: {display: active === id ? 'flex' : 'none'},
      'aria-hidden': active !== id}, node);
    return h('div', {className: `dsho-v2${active === 'canvas' ? ' is-canvas-page' : ''}`}, h('style', null, v2Css + workspaceCss),
      h('style', null, experienceCss), h('style', null, macosCss + orchestrationSettingsCss),
      h('div', {className: 'dsho-v2tabs', role: 'tablist', 'aria-label': '编排设置'},
        [['canvas', '工作流'], ['identities', '身份库'], ['models', '执行环境']].map(([id, label]) => h('button', {key: id, type: 'button', role: 'tab',
          'aria-selected': id === 'models' ? ['models', 'config'].includes(active) : active === id,
          onClick: () => setActive(id)}, tabIcon(id), label))),
      ['models', 'config'].includes(active) && h('div', {className: 'dsho-modebar'},
        h('div', {className: 'dsho-segmented'}, [['models', '连接与模型'], ['config', '运行策略']].map(([id, label]) =>
          h('button', {key: id, type: 'button', 'aria-pressed': active === id, onClick: () => setActive(id)}, label)))),
      h('div', {className: 'dsho-v2body'},
        error && h('div', {role: 'alert', className: 'dsho-v2error'}, error),
        !data ? h('p', {className: 'dsho-muted'}, '正在读取编排数据…') : h('div', {className: 'dsho-v2pages'},
          pageNode('canvas', h(CanvasPage, {data, refresh, setError, active: active === 'canvas'})),
          pageNode('identities', h(IdentitiesPage, {data, refresh, setError})),
          pageNode('models', h(ModelsPage, {data, refresh, setError})),
          pageNode('config', h(ConfigPage, {data, refresh, setError})))));
  }
  function RunDetail({id, owner, goalPanel}) {
    const [run, setRun] = useState(null);
    const [error, setError] = useState('');
    const [resumeNotice, setResumeNotice] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
      let alive = true, timer;
      async function tick() {
        try {const value = await api(`v2/run?id=${encodeURIComponent(id)}&owner=${encodeURIComponent(owner)}`); if (alive) {setRun(value); setError('');}}
        catch (e) {if (alive) setError(e.message);}
        if (alive) timer = setTimeout(tick, document.hidden ? 5000 : 750);
      }
      tick();
      return () => {alive = false; clearTimeout(timer);};
    }, [id, owner]);
    const act = async (action, extra) => {
      setBusy(true); setError(''); setResumeNotice('');
      try {
        const result = await api(`v2/run/${action}`, {id, owner, ...extra});
        if (result?.resumeError) setResumeNotice(`指示已入队，但自动继续失败：${result.resumeError.message}。请检查后恢复，不必重复发送。`);
        // 未送达必须显式告知，不能让用户以为消息已经送到。
        if (result?.notice) setResumeNotice(result.notice);
        if (result?.message?.status === 'undelivered') setError('这条消息未送达，运行记录里已标记为未送达。');
        return true;
      }
      catch (e) {setError(e.message); return false;}
      finally {setBusy(false);}
    };
    const resume = async () => {
      setBusy(true); setError('');
      const recovery = run?.recovery?.authorizationTimeout;
      const recoveredItem = run?.nodes?.[recovery?.nodeId]?.items?.find(item => item.id === recovery.itemId);
      const recoveredCall = run?.calls?.find(call => call.id === recovery?.callId);
      const confirmedRecovery = recoveredItem?.state === 'interrupted' && recoveredCall?.attemptId && recoveredItem.activeAttemptId === recoveredCall.attemptId;
      try {await api('v2/run/resume', {id, owner, ...(confirmedRecovery ? {confirmInterrupted: true} : {})});}
      catch (e) {if (/确认/.test(e.message) && window.confirm(`${e.message}\n\n继续将从检查点重试中断的写入工作项。`)) await act('resume', {confirmInterrupted: true}); else setError(e.message);}
      finally {setBusy(false);}
    };
    if (!run) return h(React.Fragment, null, goalPanel, h('div', {className: 'dsho-v2card'}, error && h('p', {className: 'dsho-v2error'}, error), h('p', {className: 'dsho-muted'}, '正在读取运行…')));
    return h(WorkflowRunView, {key: run.id, run, error, resumeNotice, busy, act, resume, goalPanel});
  }
  // 轻量 markdown 子集：换行分段、- 与 1. 列表、**加粗**、`行内代码`、> 引用、# 小标题。
  // 文本全部经 React 转义输出，不注入 HTML；Agent 输出是不可信数据。
  const mdInline = text => {
    const out = []; let last = 0, m;
    const re = /\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(text.slice(last, m.index));
      out.push(m[1] !== undefined ? h('strong', {key: out.length}, m[1]) : h('code', {key: out.length}, m[2]));
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out.length ? out : [text];
  };
  const renderMarkdown = text => {
    const blocks = []; let list = null, para = [], fence = null;
    const flushPara = () => {
      if (!para.length) return;
      const children = [];
      para.forEach((line, idx) => {if (idx) children.push(h('br', {key: `br${idx}`})); children.push(...mdInline(line));});
      blocks.push(h('p', {key: blocks.length}, children));
      para = [];
    };
    const flushList = () => {if (list) {blocks.push(h(list.tag, {key: blocks.length}, list.items)); list = null;}};
    const flush = () => {flushPara(); flushList();};
    for (const raw of String(text).split('\n')) {
      const fenceMark = raw.trim().match(/^```[a-zA-Z0-9_-]*$/);
      if (fenceMark) {
        if (!fence) {flush(); fence = [];}
        else {blocks.push(h('pre', {key: blocks.length}, fence.join('\n'))); fence = null;}
        continue;
      }
      if (fence) {fence.push(raw.replace(/^ {0,3}/, '')); continue;}
      const line = raw.trim();
      if (!line) {flush(); continue;}
      const bullet = line.match(/^[-*]\s+(.*)$/), ordered = line.match(/^\d+[.)]\s+(.*)$/),
        quote = line.match(/^>\s*(.*)$/), heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (bullet) {flushPara(); if (!list || list.tag !== 'ul') {flushList(); list = {tag: 'ul', items: []};} list.items.push(h('li', {key: list.items.length}, mdInline(bullet[1]))); continue;}
      if (ordered) {flushPara(); if (!list || list.tag !== 'ol') {flushList(); list = {tag: 'ol', items: []};} list.items.push(h('li', {key: list.items.length}, mdInline(ordered[1]))); continue;}
      flush();
      if (quote) {blocks.push(h('blockquote', {key: blocks.length}, mdInline(quote[1]))); continue;}
      if (heading) {blocks.push(h(`h${Math.min(6, heading[1].length + 3)}`, {key: blocks.length}, mdInline(heading[2]))); continue;}
      para.push(line);
    }
    if (fence) blocks.push(h('pre', {key: blocks.length}, fence.join('\n'))); // 未闭合围栏按代码块兜底，不丢内容
    flush();
    return blocks;
  };
  // Read only received JSON values; unfinished strings remain visibly provisional.
  function readProcessJson(source) {
    let cursor = 0, nodes = 0, invalid = false;
    const space = () => {while (/\s/.test(source[cursor] || '') && cursor < source.length) cursor++;};
    const string = () => {
      cursor++; let value = '';
      while (cursor < source.length) {
        const char = source[cursor++];
        if (char === '"') return {value, present: true, complete: true};
        if (char === '\\') {
          if (cursor === source.length) break;
          const escape = source[cursor++];
          const escapes = {'"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t'};
          if (escape === 'u') {
            const hex = source.slice(cursor, cursor + 4);
            if (hex.length < 4 && /^[\da-f]*$/i.test(hex)) {cursor = source.length; break;}
            if (!/^[\da-f]{4}$/i.test(hex)) {invalid = true; break;}
            value += String.fromCharCode(parseInt(hex, 16)); cursor += 4;
          } else if (Object.hasOwn(escapes, escape)) value += escapes[escape];
          else {invalid = true; break;}
        } else if (char.charCodeAt(0) < 32) {invalid = true; break;}
        else value += char;
      }
      return {value, present: true, complete: false};
    };
    const read = depth => {
      space();
      if (++nodes > 500 || depth > 8 || cursor >= source.length) return {present: false, complete: false};
      const char = source[cursor];
      if (char === '"') return string();
      if (char === '{' || char === '[') {
        const array = char === '[', end = array ? ']' : '}', value = array ? [] : Object.create(null);
        cursor++; space();
        if (source[cursor] === end) {cursor++; return {value, present: true, complete: true};}
        while (cursor < source.length && !invalid) {
          let key;
          if (!array) {
            if (source[cursor] !== '"') {invalid = true; break;}
            const part = string();
            if (!part.complete) break;
            key = part.value; space();
            if (cursor === source.length) break;
            if (source[cursor++] !== ':') {invalid = true; break;}
          }
          const part = read(depth + 1);
          if (part.present) {if (array) value.push(part.value); else value[key] = part.value;}
          if (!part.complete) break;
          space();
          if (source[cursor] === end) {cursor++; return {value, present: true, complete: true};}
          if (cursor === source.length) break;
          if (source[cursor++] !== ',') {invalid = true; break;}
          space();
        }
        return {value, present: true, complete: false};
      }
      const rest = source.slice(cursor);
      for (const [word, value] of [['true', true], ['false', false], ['null', null]]) {
        if (rest.startsWith(word)) {cursor += word.length; return {value, present: true, complete: true};}
        if (word.startsWith(rest)) return {present: false, complete: false};
      }
      const number = rest.match(/^[^\s,\]}]+/)?.[0] || '';
      if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(number)) {
        cursor += number.length; return {value: Number(number), present: true, complete: true};
      }
      if (number === rest && (number === '-' || /^-?(?:0|[1-9]\d*)(?:\.\d*)?(?:[eE][+-]?\d*)?$/.test(number))) {
        cursor = source.length; return {present: false, complete: false};
      }
      invalid = true; return {present: false, complete: false};
    };
    const result = read(0);
    return {...result, invalid, end: cursor};
  }
  const processLabels = Object.assign(Object.create(null), {report: '进展报告', findings: '检查结果', tasks: '工作项', goalItems: '目标清单',
    facts: '调查事实', assumptions: '执行假设', deferred: '待处理事项', risks: '风险', requirements: '需求',
    acceptance: '验收要求', files: '相关文件', paths: '文件路径', title: '标题', priority: '优先级',
    severity: '严重程度', problem: '问题', requiredFix: '修复要求', evidence: '证据', summary: '说明',
    requirement: '要求', result: '结果', status: '报告状态', id: '编号', steps: '操作步骤',
    passed: '检查结论（Agent 报告）', approved: '审核意见（Agent 报告）', verified: '验证情况（Agent 报告）',
    commands: '验证命令', tests: '测试记录', deliverables: '交付文件', coverage: '需求覆盖',
    workContracts: '工作要求', inScope: '处理范围', outOfScope: '排除范围', notes: '补充说明'});
  function ProcessValue({value, depth = 0}) {
    if (value === null || value === undefined) return h('span', {className: 'dsho-muted'}, '未提供');
    if (typeof value === 'boolean') return value ? '是' : '否';
    if (typeof value !== 'object') return h('div', {className: 'dsho-md'}, ...renderMarkdown(String(value)));
    if (depth >= 6) return h('span', {className: 'dsho-muted'}, '详细内容见原始记录。');
    if (Array.isArray(value)) {
      const list = entries => h('ol', {className: 'dsho-process-list'}, entries.map((entry, index) => h('li', {key: index},
        h(ProcessValue, {value: entry, depth: depth + 1}))));
      if (!value.length) return h('span', {className: 'dsho-muted'}, '暂无条目');
      return h(React.Fragment, null, list(value.slice(0, 6)), value.length > 6 && h('details', null,
        h('summary', null, `其余 ${value.length - 6} 项`), list(value.slice(6, 60)),
        value.length > 60 && h('p', {className: 'dsho-process-notice'}, '此处展示前 60 项，完整内容见原始记录。')));
    }
    const title = typeof value.title === 'string' ? value.title : '';
    const metadata = title ? ['id', 'priority', 'severity'].filter(key => typeof value[key] === 'string' || typeof value[key] === 'number') : [];
    const entries = Object.entries(value).filter(([key]) => !title || (key !== 'title' && !metadata.includes(key)));
    return h(React.Fragment, null, title && h('strong', {className: 'dsho-process-item-title'}, title),
      metadata.length > 0 && h('div', {className: 'dsho-process-item-meta'}, metadata.map(key => `${processLabels[key]}：${value[key]}`).join(' · ')),
      entries.length > 0 && h('dl', {className: 'dsho-process-fields'}, entries.slice(0, 30).map(([key, entry]) =>
        h('div', {key}, h('dt', null, processLabels[key] || key), h('dd', null, h(ProcessValue, {value: entry, depth: depth + 1}))))),
      entries.length > 30 && h('p', {className: 'dsho-process-notice'}, '其余字段见原始记录。'));
  }
  function ProcessOutput({text = '', previewText, truncated = false, running = false, parsed, label = '过程内容'}) {
    const source = String(previewText || text).trim();
    const unwrapped = source.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/, '').trim();
    const start = unwrapped.search(/\{\s*"(?:status|summary|data|evidence)"\s*:/);
    let structured = /^\{\s*(?:"|}|$)/.test(unwrapped) || /^\[\s*(?:[\[{"\d-]|true|false|null|\]|$)/.test(unwrapped) || start >= 0;
    const fragment = truncated && !previewText && (structured || /["}]\s*[:,}]|\\[nrt"]|"(?:report|acceptance|requirement|title|files)"\s*:/.test(source));
    let json = structured && !fragment ? readProcessJson(start > 0 ? unwrapped.slice(start) : unwrapped) : null;
    if (start < 0 && json?.complete && unwrapped.slice(json.end).trim()) {structured = false; json = null;}
    const value = parsed ?? (json?.present && !json.invalid ? json.value : undefined);
    const envelope = value && !Array.isArray(value) && typeof value === 'object' &&
      ['status', 'summary', 'data', 'evidence'].some(key => Object.hasOwn(value, key));
    const section = (label, content) => content !== undefined && content !== null && content !== '' &&
      h('section', {className: 'dsho-process-section', key: label}, h('h5', null, label), h(ProcessValue, {value: content}));
    let body;
    if (value !== undefined && envelope) {
      const data = value.data, record = data && !Array.isArray(data) && typeof data === 'object'
        ? Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'report')) : data;
      body = h(React.Fragment, null,
        start > 0 && h('div', {className: 'dsho-md'}, ...renderMarkdown(unwrapped.slice(0, start))),
        section('摘要', value.summary), section('进展报告', data?.report),
        record && (typeof record !== 'object' || Object.keys(record).length > 0) && section('工作记录', record),
        value.summary === undefined && data === undefined && value.evidence === undefined && section('工作记录', value),
        section('证据', value.evidence));
    } else if (value !== undefined) body = h(ProcessValue, {value});
    else if (!structured && !fragment) body = h('div', {className: 'dsho-md'}, ...renderMarkdown(previewText || text));
    const pending = !parsed && structured && (!json?.complete || json?.invalid || truncated);
    return h('div', {className: 'dsho-process-output', 'aria-label': label},
      h('div', {className: 'dsho-process-reader'}, body,
        fragment ? h('p', {className: 'dsho-process-notice'}, '过程内容已截断，原始片段可展开查看。') :
          pending && h('p', {className: 'dsho-process-notice', role: 'status'}, running ? '正在接收结构化内容…' : '当前过程记录不完整，完整结果见阶段成果。')),
      h('details', {className: 'dsho-process-raw'}, h('summary', null, '原始内容'), h('pre', null, text)));
  }
  function ConfirmationResult({result}) {
    const parsed = result?.parsed;
    const labels = {scope: '建议范围', requirements: '需求清单', questions: '待确认问题', risks: '风险', assumptions: '待确认假设',
      tasks: '任务拆解', backendTasks: '后端任务', frontendTasks: '前端任务', acceptance: '验收标准', interfaces: '接口约定', prd: 'PRD', summary: '说明'};
    const render = (value, depth = 0) => {
      if (value === null || value === undefined) return '无';
      if (typeof value !== 'object' || depth >= 5) return h('div', {className: 'dsho-md'}, ...renderMarkdown(typeof value === 'object' ? JSON.stringify(value) : String(value)));
      if (Array.isArray(value)) return h('ol', null, value.slice(0, 60).map((item, index) => h('li', {key: index}, render(item, depth + 1))));
      return h('dl', null, Object.entries(value).slice(0, 30).map(([key, item]) => h('div', {key}, h('dt', null, labels[key] || key), h('dd', null, render(item, depth + 1)))));
    };
    return parsed ? h('div', {className: 'dsho-confirmation-result', 'aria-label': '待确认成果'},
      parsed.summary && h('div', {className: 'dsho-md'}, ...renderMarkdown(parsed.summary)), render(parsed.data),
      h('details', null, h('summary', null, '查看原始结果'), h('pre', null, result.output)))
      : h('pre', {'aria-label': '待确认成果'}, result?.output || '暂无成果');
  }
  function ContractRevision({run,node,act,busy}) {
    const [open,setOpen]=useState(false),[reason,setReason]=useState('');
    const current=run.contractOverrides?.[node.id]??run.nodes?.[node.id]?.contract??run.nodes?.[node.contract?.sourceId]?.parsed?.data?.workContracts?.[node.id]??node.contract;
    const [acceptance,setAcceptance]=useState((current.acceptance??[]).join('\n'));
    const [verify,setVerify]=useState((current.verify??[]).join('\n'));
    const [inScope,setInScope]=useState((current.inScope??[]).join('\n'));
    const [deliverables,setDeliverables]=useState((current.deliverables??[]).join('\n'));
    const [browser,setBrowser]=useState(current.browser===true);
    const lines=text=>text.split('\n').map(value=>value.trim()).filter(Boolean);
    return h('details',{open,onToggle:e=>setOpen(e.currentTarget.open)},h('summary',null,'调整本次验收要求'),
      h('p',{className:'dsho-muted'},'仅修改当前未完成环节；原合同和失败记录保留。不会修改流程模板或自动恢复运行。'),
      h('label',null,'调整原因',h('textarea',{value:reason,maxLength:4000,onChange:e=>setReason(e.target.value)})),
      h('label',null,'验收条件（每行一项）',h('textarea',{value:acceptance,onChange:e=>setAcceptance(e.target.value)})),
      h('label',null,'必须通过的验证命令（每行一条）',h('textarea',{value:verify,onChange:e=>setVerify(e.target.value)})),
      h('label',null,'可修改文件范围（仅可缩小，每行一项）',h('textarea',{value:inScope,onChange:e=>setInScope(e.target.value)})),
      h('label',null,'交付文件（每行一项）',h('textarea',{value:deliverables,onChange:e=>setDeliverables(e.target.value)})),
      h('label',null,h('input',{type:'checkbox',checked:browser,onChange:e=>setBrowser(e.target.checked)}),'要求真实浏览器操作证据'),
      h('button',{type:'button',disabled:busy||!reason.trim()||!acceptance.trim(),onClick:()=>{
        if(window.confirm('将按当前填写的验收条件修订本次环节，并保留原合同和调用记录。确认应用？'))act('revise-contract',{nodeId:node.id,revision:run.revision,reason,acceptance:lines(acceptance),verify:lines(verify),browser,inScope:lines(inScope),deliverables:lines(deliverables)});
      }},'确认应用本次调整'));
  }
  const COL_LIMITS = {stages: {min: 220, max: 420, fallback: 280}};
  const COL_STORE_KEY = 'dsho-monitor-cols-v2';
  const clampCol = (value, {min, max}) => Math.round(Math.min(max, Math.max(min, value)));
  const readColWidths = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(COL_STORE_KEY) || 'null');
      if (saved && Number.isFinite(saved.stages)) {
        return {stages: clampCol(saved.stages, COL_LIMITS.stages)};
      }
    } catch { /* 存储不可用时回到默认比例。 */ }
    return {stages: COL_LIMITS.stages.fallback};
  };
  const saveColWidths = widths => {try {localStorage.setItem(COL_STORE_KEY, JSON.stringify(widths));} catch { /* 隐私模式下仅本次会话生效。 */ }};
  const livePhaseLabels = {waiting: '等待模型响应', thinking: '模型推理中', responding: '正在输出', tool: '正在执行工具', completed: '已完成', failed: '调用失败', interrupted: '已中断'};
  const liveToolLabels = {running: '执行中', completed: '已完成', failed: '执行失败', interrupted: '已中断'};
  function LiveSummary({call, showToolNames = true}) {
    if (call?.status !== 'running' || !call.live) return null;
    const running = call.live.tools?.filter(tool => tool.status === 'running') ?? [];
    return h('div', {className: 'dsho-live-summary', role: 'status', 'aria-live': 'polite'},
      h('span', {className: 'dsho-live-phase', title: running.map(tool => tool.name).join('、')},
        running.length ? showToolNames ? `正在执行 ${running.map(tool => tool.name).join('、')}` : '正在执行工具' : livePhaseLabels[call.live.phase] || '执行中'),
      call.live.lastActivityAt && h('time', {dateTime: call.live.lastActivityAt}, `最近活动 ${traceTime(call.live.lastActivityAt)}`));
  }
  function runCallModel(run, call, identity) {
    if (call?.live?.model) return `${providerLabel(call.backend)} / ${call.live.model}`;
    const stage = run.workflow?.nodes?.find(stage => stage.id === call?.nodeId);
    const selected = stage?.modelOverride?.backend ? stage.modelOverride : identity?.model;
    const target = run.targets?.[`${call?.nodeId}:${call?.identityId}`];
    const backend = call?.backend || selected?.backend || identity?.model?.backend || 'dsh';
    if (backend !== 'dsh' && (target?.model || selected?.model)) return `${providerLabel(backend)} / ${target?.model || selected.model}`;
    return call?.model || providerLabel(backend);
  }
  function agentProcessTools(call) {
    const tools = (call?.live?.tools || []).map((tool, index) => ({...tool, key: `live:${tool.id || index}`}));
    const liveCount = tools.length, matched = new Set();
    for (const [index, evidence] of (call?.toolCalls || []).entries()) {
      const name = evidence.name || evidence.tool || evidence.type || '工具调用';
      const match = tools.findIndex((tool, i) => i < liveCount && !matched.has(i) && (evidence.id ? tool.id === evidence.id : tool.name === name && tool.status === 'completed'));
      if (match >= 0) {tools[match] = {...evidence, ...tools[match]}; matched.add(match);}
      else tools.push({...evidence, name, key: `record:${evidence.id || index}`, status: evidence.status || 'recorded'});
    }
    const time = tool => Number.isFinite(Date.parse(tool.startedAt)) ? Date.parse(tool.startedAt) : Infinity;
    return tools.sort((left, right) => time(left) === time(right) ? 0 : time(left) - time(right));
  }
  function AgentProcessFlow({call, tools, selectedKey, onSelect}) {
    const listRef = React.useRef(null);
    useEffect(() => {
      const list = listRef.current;
      const active = list?.querySelector('button[data-tool-key][aria-expanded="true"]');
      if (!list || !active || !list.clientHeight) return;
      const viewport = list.getBoundingClientRect(), target = active.getBoundingClientRect();
      if (target.top < viewport.top) list.scrollTop -= viewport.top - target.top;
      else if (target.bottom > viewport.bottom) list.scrollTop += target.bottom - viewport.bottom;
    }, [call?.id, selectedKey]);
    const keyboard = (event, index) => {
      const buttons = [...(listRef.current?.querySelectorAll('.dsho-process-chain > li > button') || [])];
      const next = event.key === 'ArrowDown' ? Math.min(buttons.length - 1, index + 1) : event.key === 'ArrowUp' ? Math.max(0, index - 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
      if (next < 0) return;
      event.preventDefault(); buttons[next]?.focus(); buttons[next]?.click();
    };
    return h('section', {className: 'dsho-agent-process', 'aria-label': 'Agent 执行流程'},
      h('header', {className: 'dsho-process-heading'}, h('strong', null, 'Agent 执行流程'), h('span', null, `${tools.length} 次工具调用`)),
      h('div', {className: 'dsho-process-scroll', ref: listRef},
        h('ol', {className: 'dsho-process-chain'},
          h('li', null, h('button', {type: 'button', onClick: () => onSelect(''), onKeyDown: event => keyboard(event, 0), className: 'dsho-process-node'},
            h('span', {className: 'dsho-process-symbol', 'aria-hidden': 'true'}, '◎'), h('span', {className: 'dsho-process-name'}, '任务与成果'),
            h('small', null, call ? v2NodeStates[call.status] || call.status : '阶段记录'))),
          tools.map((tool, index) => h('li', {key: tool.key},
            h('button', {type: 'button', className: `dsho-process-node dsho-process-${tool.status}`, 'data-tool-key': tool.key,
              'aria-label': `查看工具调用 ${index + 1} ${tool.name}`, 'aria-expanded': selectedKey === tool.key,
              onClick: () => onSelect(tool.key), onKeyDown: event => keyboard(event, index + 1), title: tool.name},
              h('span', {className: `dsho-process-symbol dsho-status-${tool.status}`, 'aria-hidden': 'true'}, tool.status === 'completed' ? '✓' : tool.status === 'failed' ? '!' : '○'),
              h('span', {className: 'dsho-process-tool-copy'}, h('strong', null, tool.name), h('small', {className: `dsho-status-${tool.status}`}, liveToolLabels[tool.status] || '已记录'))),
            selectedKey === tool.key && h(ToolCallDetail, {tool})))),
        !tools.length && h('p', {className: 'dsho-process-empty dsho-muted'}, !call ? '本阶段暂无 Agent 工具调用记录。' : call.status === 'running' ? '等待 Agent 调用工具，执行记录将在这里实时显示。' : '本次调用未保存工具执行记录。')));
  }
  function ToolCallDetail({tool}) {
    const evidenceInput = tool.confirmed === true && tool.input && typeof tool.input === 'object' && Object.keys(tool.input).every(key => key === 'category');
    const input = evidenceInput ? tool.arguments : tool.input ?? tool.arguments;
    const output = tool.output ?? tool.result;
    return h('section', {className: 'dsho-tool-detail', 'aria-label': '工具调用详情'},
      h('dl', {className: 'dsho-tool-timing'}, tool.startedAt && h(React.Fragment, null, h('dt', null, '开始时间'), h('dd', null, traceTime(tool.startedAt))),
        tool.endedAt && h(React.Fragment, null, h('dt', null, '结束时间'), h('dd', null, traceTime(tool.endedAt)))),
      h('section', {className: 'dsho-tool-detail-card'}, h('h4', null, '调用参数'),
        input !== undefined && (typeof input !== 'object' || input === null || Object.keys(input).length > 0)
          ? h(ProcessValue, {value: input}) : h('p', {className: 'dsho-muted'}, '此记录未保存调用参数。')),
      h('section', {className: 'dsho-tool-detail-card'}, h('h4', null, '执行结果'),
        output !== undefined ? h(ProcessValue, {value: output}) : h('p', {className: 'dsho-muted'}, tool.status === 'running' ? '工具正在执行。' : '此记录未保存结果正文。')),
      tool.error && h('p', {className: 'dsho-v2error'}, String(tool.error)));
  }
  const compactNodeLabels = {'需求澄清 · 用户确认': '需求澄清', 'PRD 与任务拆解 · 用户确认': '方案设计',
    '实现与验收 · 最多三轮': '实现与验收', '分配前后端任务': '分配任务',
    '汇合前后端成果': '成果汇合', '真实浏览器验收': '浏览器验收', '验收通过 · 交付': '验收'};
  function compactStageTitle(node) {
    const title = node.title.trim();
    const short = node.shortTitle?.trim() || (node.type === 'start' ? '开始' : Object.hasOwn(compactNodeLabels, title)
      ? compactNodeLabels[title] : title.split(/\s+·\s+/u)[0]);
    const characters = Array.from(short);
    return characters.length > 10 ? characters.slice(0, 9).join('') + '…' : short;
  }
  function StageTree({run, selectedId, onSelect}) {
    const navRef = React.useRef(null);
    const edges = run.workflow?.edges ?? [];
    const originals = run.workflow?.nodes ?? [];
    const nodeWidth = 280, nodeHeight = 110;
    const workflow = layoutWorkflow({nodes: originals.map(node => ({...node})), edges});
    const rows = workflow.nodes.sort((a, b) => a.y - b.y || a.x - b.x);
    const nodes = new Map(rows.map(node => [node.id, node]));
    const {edgePath, edgeLabel} = workflowEdgeRouting(workflow, nodeWidth, nodeHeight, id => nodes.get(id));
    const routes = edges.map(edge => ({edge, path: edgePath(edge)})).filter(route => route.path);
    const xs = rows.flatMap(node => [node.x, node.x + nodeWidth]);
    const ys = rows.flatMap(node => [node.y, node.y + nodeHeight]);
    for (const {path} of routes) {
      const coordinates = path.match(/-?\d+(?:\.\d+)?/g) ?? [];
      coordinates.forEach((value, index) => (index % 2 ? ys : xs).push(Number(value)));
    }
    const left = Math.min(380, ...xs) - 24, top = Math.min(0, ...ys) - 24;
    const width = Math.max(380 + nodeWidth, ...xs) + 24 - left;
    const height = Math.max(nodeHeight, ...ys) + 24 - top;
    useEffect(() => {
      const nav = navRef.current;
      const button = nav?.querySelector('button[aria-pressed="true"]');
      if (!button || !nav.clientHeight) return;
      const top = button.parentElement.offsetTop + button.offsetTop;
      const heading = nav.querySelector('.dsho-stage-tree-heading')?.offsetHeight ?? 0;
      if (top < nav.scrollTop + heading) nav.scrollTop = Math.max(0, top - heading);
      else if (top + button.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = top + button.offsetHeight - nav.clientHeight;
    }, [run.id, selectedId]);
    const keyboard = (event, index) => {
      const offsets = {ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1};
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
        : Object.hasOwn(offsets, event.key) ? Math.max(0, Math.min(rows.length - 1, index + offsets[event.key])) : -1;
      if (next < 0) return;
      event.preventDefault();
      onSelect(rows[next].id, false);
      event.currentTarget?.parentElement?.querySelectorAll('button[data-stage-id]')?.[next]?.focus();
    };
    return h('nav', {ref: navRef, className: 'dsho-monitor-stages dsho-stage-tree', 'aria-label': '运行阶段'},
      h('div', {className: 'dsho-stage-tree-heading'}, '运行流程', h('span', null, originals.length + ' 个环节')),
      h('div', {className: 'dsho-stage-tree-graph', style: {aspectRatio: width + ' / ' + height, maxWidth: width * .34}},
        h('svg', {className: 'dsho-stage-tree-lines', viewBox: [left, top, width, height].join(' '), 'aria-hidden': 'true'},
          routes.map(({edge, path}) => {
            const from = nodes.get(edge.from), to = nodes.get(edge.to);
            const returns = to.y <= from.y;
            const loopExit = from.type === 'loop' && edge.to !== from.bodyEntryId;
            const x = to.x + nodeWidth / 2;
            return h('g', {key: edge.id, 'data-edge-id': edge.id, 'data-direction': returns ? 'return' : 'forward',
              'data-route': loopExit ? 'exit' : returns ? 'return' : 'branch',
              className: 'dsho-stage-tree-edge' + (returns ? ' is-return' : '') + (run.edges?.[edge.id]?.status === 'skipped' ? ' is-skipped' : '')},
              h('title', null, [from.title + ' → ' + to.title, edgeLabel(edge)].filter(Boolean).join(' · ')),
              h('path', {d: path}), h('path', {d: 'M' + (x - 7) + ' ' + (to.y - 10) + ' L' + x + ' ' + to.y + ' L' + (x + 7) + ' ' + (to.y - 10), strokeDasharray: 'none'}));
          }),
          rows.map(stage => h('g', {key: stage.id, transform: 'translate(' + stage.x + ' ' + stage.y + ')',
            'data-state': run.nodes?.[stage.id]?.state ?? 'pending', className: selectedId === stage.id ? 'is-selected' : undefined},
            flowNodeShape(stage.type, nodeWidth, nodeHeight, {compact: true})))),
        rows.map((stage, index) => {
          const state = run.nodes?.[stage.id]?.state ?? 'pending';
          const status = v2NodeStates[state] || state;
          return h('button', {key: stage.id, type: 'button', 'data-stage-id': stage.id, 'data-state': state,
            'aria-label': '查看阶段 ' + stage.title, 'aria-description': status, 'aria-pressed': selectedId === stage.id,
            title: stage.title + ' · ' + status,
            style: {left: (stage.x - left) / width * 100 + '%', top: (stage.y - top) / height * 100 + '%',
              width: nodeWidth / width * 100 + '%', height: nodeHeight / height * 100 + '%'},
            onClick: () => onSelect(stage.id), onKeyDown: event => keyboard(event, index)}, compactStageTitle(stage));
        })));
  }
  function WorkflowRunView({run, error, resumeNotice, busy, act, resume, goalPanel}) {
    const [nodeId, setNodeId] = useState('');
    const [instanceId, setInstanceId] = useState('');
    const [callId, setCallId] = useState('');
    const [toolSelection, setToolSelection] = useState({callId: '', key: ''});
    const [colWidths, setColWidths] = useState(readColWidths);
    const [dragging, setDragging] = useState('');
    // 拖拽只改本地列宽；松手或键盘调整后写入 localStorage，刷新后保持。
    const applyCol = (side, value) => setColWidths(prev => {const next = {...prev, [side]: value}; saveColWidths(next); return next;});
    const startResize = (side, event) => {
      if (event.button) return;
      const handle = event.currentTarget, limits = COL_LIMITS[side];
      const startX = event.clientX, startW = colWidths[side];
      const mainW = handle.closest('.dsho-monitor-main')?.getBoundingClientRect().width ?? 1200;
      const max = Math.max(limits.min, Math.min(limits.max, mainW - 660));
      let latest = startW;
      try {handle.setPointerCapture(event.pointerId);} catch { /* 捕获失败时仍按事件冒泡拖拽。 */ }
      setDragging(side);
      const move = e => {
        const raw = side === 'stages' ? startW + (e.clientX - startX) : startW - (e.clientX - startX);
        latest = clampCol(raw, {min: limits.min, max});
        setColWidths(prev => ({...prev, [side]: latest}));
      };
      const stop = () => {
        setDragging('');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', stop);
        handle.removeEventListener('pointercancel', stop);
        try {handle.releasePointerCapture(event.pointerId);} catch { /* 已随 pointerup 释放。 */ }
        applyCol(side, latest);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', stop);
      handle.addEventListener('pointercancel', stop);
    };
    const nudgeCol = (side, event) => {
      const step = event.key === 'ArrowLeft' ? -12 : event.key === 'ArrowRight' ? 12 : 0;
      if (!step || event.shiftKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      applyCol(side, clampCol(colWidths[side] + step * (side === 'stages' ? 1 : -1), COL_LIMITS[side]));
    };
    const colHandle = side => h('div', {key: `resizer-${side}`,
      className: `dsho-col-resizer${dragging === side ? ' is-active' : ''}`,
      role: 'separator', 'aria-orientation': 'vertical', tabIndex: 0,
      'aria-label': '拖拽调整节点树宽度',
      'aria-valuenow': colWidths[side], title: '拖动或用左右键调整 · 双击恢复默认',
      onPointerDown: e => startResize(side, e), onDoubleClick: () => applyCol(side, COL_LIMITS[side].fallback),
      onKeyDown: e => nudgeCol(side, e)});
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [feedback, setFeedback] = useState('');
    const [recordPanel, setRecordPanel] = useState('stages');
    const [roundChoice, setRoundChoice] = useState('');
    const pendingConfirmation = (run.workflow?.nodes ?? []).find(stage =>
      stage.id === run.revisionNode || (stage.requireConfirmation && run.nodes?.[stage.id]?.state === 'waiting' && run.nodes?.[stage.id]?.confirmation?.status === 'pending'));
    const failedConfirmation = pendingConfirmation?.id === run.revisionNode;
    const pendingResult = run.nodes?.[pendingConfirmation?.id];
    useEffect(() => {setConfirmOpen(Boolean(pendingConfirmation)); setFeedback('');}, [pendingConfirmation?.id, pendingResult?.confirmation?.requestedAt]);
    const nodes = run.workflow?.nodes ?? [];
    const node = nodes.find(item => item.id === nodeId) ?? nodes.find(item => ['waiting', 'running', 'blocked', 'failed', 'interrupted'].includes(run.nodes?.[item.id]?.state))
      ?? [...nodes].reverse().find(item => item.type === 'stage' && run.nodes?.[item.id]?.state === 'completed') ?? nodes[0];
    const currentStage = run.nodes?.[node?.id] ?? {state: 'pending', items: []};
    const rounds = (currentStage.rounds ?? []).filter(round => Number.isInteger(round.iteration));
    const historicalRound = rounds.find(round => String(round.iteration) === roundChoice);
    const nr = historicalRound && node?.type !== 'loop' ? historicalRound : currentStage;
    const identities = new Map((run.identities ?? []).map(item => [item.id, item]));
    const roundItems = historicalRound?.items ?? [];
    const nodeCalls = (run.calls ?? []).filter(call => call.nodeId === node?.id &&
      (!historicalRound || roundItems.some(item => item.callIds?.length ? item.callIds.includes(call.id) : item.id === call.itemId)));
    const items = [...(nr.items ?? [])];
    for (const call of nodeCalls) if (!items.some(item => item.id === call.itemId)) items.push({id: call.itemId || call.id,
      identityId: call.identityId, role: call.role, state: call.status});
    const item = items.find(item => item.id === instanceId) ?? items.find(item => ['running', 'waiting_input', 'blocked', 'failed'].includes(item.state)) ?? items[0];
    const calls = item ? nodeCalls.filter(call => call.itemId === item.id || call.id === item.id) : [];
    const call = calls.find(call => call.id === callId) ?? calls.at(-1);
    const processTools = agentProcessTools(call);
    const selectedTool = toolSelection.callId === call?.id ? processTools.find(tool => tool.key === toolSelection.key) : undefined;
    const selectTool = key => {setNodeId(node?.id || ''); setInstanceId(item?.id || ''); setToolSelection({callId: call?.id || '', key: key === selectedTool?.key ? '' : key}); setRecordPanel('detail');};
    const instanceState = call && call !== calls.at(-1) ? call.status : item?.state || call?.status || 'pending';
    const identity = identities.get(item?.identityId);
    const bindings = node?.identities?.filter(binding => binding.identityId === item?.identityId) ?? [];
    const recordedAccess = call?.access ?? item?.access;
    const fallbackAccess = ['coordinator', 'summary'].includes(item?.role) ? 'read'
      : bindings.length && bindings.every(binding => binding.access === bindings[0].access) ? bindings[0].access : undefined;
    const access = recordedAccess ?? fallbackAccess;
    const chooseStage = (id, showDetail = true) => {
      setNodeId(id); setInstanceId(''); setCallId(''); setRoundChoice('');
      if (showDetail) setRecordPanel('detail');
    };
    const chooseItem = id => {setNodeId(node?.id || ''); setInstanceId(id); setCallId('');};
    const messages = [...(run.messages ?? [])]
      .sort((left, right) => String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? '')))
      .slice(-30);
    const waitingReplies = messages.filter(message => message.status === 'waiting_for_user').length;
    const running = call ? call.status === 'running' : nr.state === 'running';
    const output = call?.output || item?.output || nr.output;
    const parsedResult = item ? call?.id === calls.at(-1)?.id ? item.parsed : undefined : nr.parsed;
    const resultText = output?.trim() ?? '';
    const resultJson = resultText.replace(/^```(?:json)?\s*|\s*```$/gi, '');
    const jsonStart = resultJson.search(/\{\s*"(?:status|summary|data|evidence)"\s*:/);
    const recordedSummary = parsedResult?.summary ??
      (jsonStart >= 0 ? readProcessJson(resultJson.slice(jsonStart)).value?.summary : undefined);
    const summaryText = typeof recordedSummary === 'string' && recordedSummary.trim()
      ? recordedSummary.trim() : jsonStart < 0 ? resultText : resultJson.slice(0, jsonStart).trim();
    const summaryPreview = summaryText.length > 180 ? summaryText.slice(0, 180).trimEnd() + '…' : summaryText;
    const stageResult = output
      ? h('details', {key: 'result:' + (call?.id || item?.id || node?.id), className: 'dsho-stage-result', 'aria-label': '环节成果'},
        h('summary', null, h('span', null, '阶段成果'), h('span', {className: 'dsho-stage-result-preview'}, summaryPreview || '暂无摘要')),
        h(ProcessOutput, {text: output, label: '成果内容', parsed: parsedResult}))
      : null;
    const live = call?.live;
    const callRunning = call?.status === 'running';
    let processText = live?.text ?? '';
    const finalText = output?.trim();
    const repeatsResult = !callRunning && finalText && processText.trim() && finalText.includes(processText.trim()) &&
      (!live?.previewText || finalText.includes(live.previewText.trim()));
    const removeResult = !callRunning && finalText && !live?.truncated && processText.includes(finalText);
    if (removeResult) processText = processText.split(finalText).join('\n\n').trim();
    const processOutput = (callRunning || (!repeatsResult && processText.trim())) &&
      h('section', {key: 'process:' + call.id, className: 'dsho-live-panel', 'aria-label': 'Agent 实时活动'},
        h('h4', null, callRunning ? '实时输出' : '执行过程'),
        processText ? callRunning
          ? h(ProcessOutput, {text: processText, previewText: live?.previewText, truncated: live?.truncated, running: true})
          : h('details', null, h('summary', null, '过程输出'),
            h(ProcessOutput, {text: processText, previewText: removeResult ? undefined : live?.previewText, truncated: live?.truncated}))
          : h('p', {className: 'dsho-muted', role: 'status'}, '等待 Agent 输出…'));
    const toolList = h('details', {className: 'dsho-tool-disclosure', key: 'tools:' + (call?.id || node?.id || '')},
              h('summary', null, `工具调用（${processTools.length}）`),
              h(AgentProcessFlow, {call, tools: processTools, selectedKey: selectedTool?.key || '', onSelect: selectTool}));
    return h('section', {className: 'dsho-run-monitor', 'aria-label': '工作流阶段运行记录'},
      h('div', {className: 'dsho-monitor-head'}, h('div', null,
        h('h3', null, run.workflowName || '工作流运行')),
      h('div', {className: 'dsho-v2bar'},
        h('span', {className: `dsho-v2state dsho-status-${run.status}`}, v2RunLabels[run.status] ?? run.status),
        run.status === 'running' && h('button', {type: 'button', disabled: busy, onClick: () => act('control', {action: 'pause'})}, '暂停'),
        ['running', 'paused', 'blocked', 'failed'].includes(run.status) && h('button', {type: 'button', disabled: busy, onClick: () => act('control', {action: 'cancel'})}, '取消'),
        run.canRetryBootstrap && h('button', {type:'button',disabled:busy,onClick:()=>{
          if(window.confirm('上一轮在终端启动前失败，尚未执行 Agent。现在按原流程和任务目标重新尝试启动？原失败记录会保留。')) act('retry-bootstrap');
        }},'重试启动'),
        run.requirementsRecheckNode && h('button',{type:'button',disabled:busy,onClick:()=>act('recheck-requirements',{nodeId:run.requirementsRecheckNode})},'重新检查分析报告'),
        run.status === 'paused' && !pendingConfirmation && h('button', {type: 'button', disabled: busy, onClick: resume}, '恢复'))),
      goalPanel,
      h(AgentTerminals, {owner: run.owner, runs: [run]}),
      error && h('p', {role: 'alert', className: 'dsho-v2error'}, error),
      resumeNotice && h('p', {role: 'alert', className: 'dsho-v2error'}, resumeNotice),
      run.blockedReason && h('p', {className: 'dsho-v2notice'}, run.blockedReason),
      // 部分失败：明确告知已完成的部分仍然有效，不必从头再跑。
      run.partial && h('p', {className: 'dsho-v2notice'},
        `已完成 ${run.partial.completed}/${run.partial.total} 个环节，这些成果已保存；只需处理失败的环节或调整流程后重跑。`),
      h('details', {className: 'dsho-collaboration-panel', 'aria-label': 'Agent 协作消息', open: waitingReplies > 0},
        h('summary', {className: 'dsho-record-disclosure'}, h('span', null, '交流记录')),
        h('div', {className: 'dsho-collaboration-body'}, messages.length ? h('ol', {className: 'dsho-collaboration-messages'}, messages.map((message, index) => {
          const direction = message.author === 'user' || message.kind === 'instruction' ? '我' : 'Agent';
          const messageStage = run.nodes?.[message.nodeId];
          const messageItem = message.itemId && (messageStage?.items?.find(item => item.id === message.itemId)
            ?? messageStage?.rounds?.flatMap(round => round.items ?? []).find(item => item.id === message.itemId));
          const messageCall = message.itemId && run.calls?.find(call => call.nodeId === message.nodeId && call.itemId === message.itemId);
          const identityId = messageItem?.identityId ?? messageCall?.identityId;
          const author = direction === '我' ? '我' : identities.get(identityId)?.name
            ?? (identityId || nodes.find(stage => stage.id === message.nodeId)?.title || 'Agent');
          const content = message.text ?? message.message ?? message.content ?? '（空消息）';
          const plainText = typeof content === 'string' ? content : '';
          const source = plainText.trim().replace(/^```json\s*([\s\S]*?)\s*```$/i, '$1');
          const json = (source.startsWith('{') || source.startsWith('[')) ? readProcessJson(source) : null;
          const value = json?.complete && !json.invalid && !source.slice(json.end).trim() ? json.value : content;
          const preview = typeof value === 'object' && value !== null
            ? [value.summary, value.title, value.data?.report].find(part => typeof part === 'string' && part.trim()) || '查看结构化消息'
            : String(value ?? '（空消息）');
          const excerpt = preview.replace(/\s+/g, ' ').slice(0, 100);
          return h('li', {key: message.id || index, className: `dsho-collaboration-message is-${direction === '我' ? 'user' : 'agent'}`, 'aria-label': author},
            h('details', {open: message.status === 'waiting_for_user'},
              h('summary', null,
                h('span', {className: 'dsho-collaboration-author', title: author}, author),
                h('span', {className: 'dsho-collaboration-preview'}, excerpt, preview.length > 100 ? '…' : '')),
              h('div', {className: 'dsho-collaboration-text'}, message.status === 'waiting_for_user' && h('strong', null, '待我回复'), h(ProcessValue, {value}))));
        })) : h('p', {className: 'dsho-muted'}, '暂无上报或指示。'))),
      run.delivery && h('details', {className:'dsho-delivery-result',open:!run.delivery.ok},
        h('summary', {className: 'dsho-record-disclosure'}, h('span', null, run.delivery.ok ? '交付检查通过' : '交付检查未通过')),
        !run.delivery.ok && h('ul', null, run.delivery.blockers.map((message,i)=>h('li',{key:i},message))),
        run.delivery.coverage?.length > 0 && h('table', {className:'dsho-monitor-table'},
          h('thead', null, h('tr', null, h('th',null,'需求条目'),h('th',null,'覆盖情况'))),
          h('tbody', null, run.delivery.coverage.map(row=>h('tr',{key:row.goal_item},h('td',null,row.goal_item),h('td',null,({passed:'已覆盖',missing:'未覆盖',blocked:'阻塞',in_progress:'执行中'})[row.status] || row.status)))))),
      pendingConfirmation && h('div', {className: 'dsho-confirmation-notice'},
        h('div', null, h('strong', null, `${failedConfirmation?'成果校验未通过':'等待你确认'}：${pendingConfirmation.title}`),
          h('p', {className: 'dsho-muted'}, failedConfirmation?'查看失败原因并补充意见，让当前环节重新产出。原调用记录会保留。':'后续环节尚未执行。查看成果后，可以确认继续或补充意见退回修改。')),
        h('button', {type: 'button', className: 'primary', disabled: (!failedConfirmation && run.status !== 'paused') || busy,
          onClick: () => {setConfirmOpen(true); setFeedback('');}}, failedConfirmation?'查看并退回修订':'查看成果并确认')),
      confirmOpen && pendingConfirmation && h('div', {className: 'dsho-confirmation-backdrop'},
        h('section', {role: 'dialog', 'aria-modal': true, 'aria-label': '确认环节成果', className: 'dsho-confirmation-dialog'},
          h('header', null, h('h3', null, pendingConfirmation.title), h('button', {type: 'button', 'aria-label': '关闭确认窗口', onClick: () => setConfirmOpen(false)}, '关闭')),
          h('div', {className: 'dsho-confirmation-scroll'},
            h('p', {className: 'dsho-muted'}, '请核对下面的 Agent 成果。确认意见会传递给后续环节；退回意见交由当前 Agent 修订。'),
            pendingResult?.error && h('p',{className:'dsho-v2error'},pendingResult.error),
            h(ConfirmationResult, {result: pendingResult?.parsed ? pendingResult : pendingResult?.items?.[0] ?? pendingResult}),
            h('label', null, '补充或修改意见', h('textarea', {value: feedback, maxLength: 8000, placeholder: '确认时可补充约束；退回时请说明需要修改的内容', onChange: e => setFeedback(e.target.value)}))),
          h('footer', null,
            h('button', {type: 'button', disabled: busy, onClick: () => setConfirmOpen(false)}, '稍后处理'),
            h('button', {type: 'button', disabled: busy || !feedback.trim(), onClick: () => act('confirm', {nodeId: pendingConfirmation.id, decision: 'revise', feedback})}, '退回补充'),
            !failedConfirmation && h('button', {type: 'button', className: 'primary', disabled: busy, onClick: () => act('confirm', {nodeId: pendingConfirmation.id, decision: 'approve', feedback})}, '确认并继续')))),
      h('div', {className: 'dsho-record-panel-switch', role: 'group', 'aria-label': '运行记录分栏'},
        [['stages', '运行流程'], ['detail', '详情']].map(([key, label]) =>
          h('button', {key, type: 'button', 'aria-pressed': recordPanel === key, onClick: () => setRecordPanel(key)}, label))),
      h('div', {className: `dsho-monitor-main${dragging ? ' is-resizing' : ''}`, 'data-panel': recordPanel,
        style: {'--dsho-stages-w': `${colWidths.stages}px`}},
        h(StageTree, {run, selectedId: node?.id, onSelect: chooseStage}),
        colHandle('stages'),
        h('section', {className: 'dsho-monitor-workspace', 'aria-label': '阶段记录详情'},
          h('header', {className: 'dsho-stage-heading'},
            h('strong', null, '阶段记录详情'),
            h('span', {className: `dsho-stage-state dsho-status-${nr.state}`}, (nr.items || []).some(entry => entry.state === 'waiting_input') ? '等待答复' : v2NodeStates[nr.state] || nr.state)),
          h('div', {className: 'dsho-stage-summary'}, h('h4', null, node?.title ?? '等待阶段记录'),
            h('span', {className: 'dsho-muted'}, node?.autoSplit ? `${items.length} 个 Agent 实例 · 最多 ${node.maxConcurrency} 个并发` : v2NodeLabels[node?.type] || '工作环节'),
            rounds.length > 0 && h('div', null, h('select', {'aria-label': '选择执行轮次', value: historicalRound ? roundChoice : '',
              onChange: event => {setRoundChoice(event.target.value); setInstanceId(''); setCallId(''); setToolSelection({callId: '', key: ''});}},
              h('option', {value: ''}, '最新记录'),
              rounds.map(round => h('option', {key: round.iteration, value: String(round.iteration)}, `第 ${round.iteration + 1} 轮`))))),
          item && h('div', {className: 'dsho-agent-toolbar', 'aria-label': 'Agent 执行信息'},
            h('label', {className: 'dsho-agent-field dsho-agent-picker'}, h('span', null, 'Agent'),
              h('select', {'aria-label': '选择 Agent 实例', value: item.id, disabled: items.length < 2, onChange: event => chooseItem(event.target.value)},
                items.map((entry, index) => {
                  const who = identities.get(entry.identityId);
                  const role = entry.role === 'summary' ? ' · 汇总' : entry.role === 'coordinator' ? ' · 拆分' : '';
                  return h('option', {key: entry.id, value: entry.id}, `${who?.name || entry.identityId || 'Agent'}${items.length > 1 ? ` #${index + 1}` : ''}${role}`);
                }))),
            h('div', {className: 'dsho-agent-field dsho-agent-status'}, h('span', null, '状态'),
              h('strong', {className: `dsho-status-${instanceState}`}, v2NodeStates[instanceState] || instanceState),
              h(LiveSummary, {call, showToolNames: false})),
            h('div', {className: 'dsho-agent-field dsho-agent-environment'}, h('span', null, '执行环境'),
              h('strong', {title: runCallModel(run, call, identity)}, runCallModel(run, call, identity)),
              call?.preset && h('span', {className: 'dsho-muted'}, `预设 ${call.preset}`),
              call && call.backend === 'dsh' && !call.preset && h('span', {className: 'dsho-muted'}, '预设继承会话')),
            h('div', {className: 'dsho-agent-field dsho-agent-access'}, h('span', null, 'Agent 权限'),
              access === 'read' || access === 'write'
                ? h('span', {className: 'dsho-access-badge', 'data-access': access}, stageAccessLabels[access])
                : h('strong', null, '未记录')),
            calls.length > 1 && h('label', {className: 'dsho-agent-field dsho-agent-history'}, h('span', null, '调用记录'),
              h('select', {'aria-label': '选择实例调用', value: call?.id || '', onChange: event => {setNodeId(node?.id || ''); setCallId(event.target.value);}},
                calls.map((entry, index) => h('option', {key: entry.id, value: entry.id}, `第 ${index + 1} 次 · ${v2NodeStates[entry.status] || entry.status}`))))),
          h('div', {className: 'dsho-monitor-reader dsho-monitor-detail', 'aria-label': 'Agent 实例详情'},
            !historicalRound?.outputs && !running && stageResult,
            !historicalRound?.outputs && processOutput,
            toolList,
            historicalRound?.outputs
              ? h('section', {'aria-label': '本轮成果'}, Object.entries(historicalRound.outputs).map(([id, output]) =>
                h('section', {key: id}, h('h4', null, nodes.find(stage => stage.id === id)?.title || id),
                  h(ProcessValue, {value: output.summary || output.data}))))
              : h(React.Fragment, null,
            running && output && stageResult,
            (item?.error || call?.error || nr.error) && h('p', {className: 'dsho-v2error'}, item?.error || call?.error || nr.error),
            !historicalRound && ['paused', 'blocked'].includes(run.status) && node?.type === 'stage' && node.contract && !['completed', 'waiting', 'running'].includes(nr.state) &&
              h(ContractRevision, {key: `${node.id}:${run.contractRevisions?.length || 0}`, run, node, act, busy}),
            nr.quality && h('details', {className: 'dsho-stage-checks'}, h('summary', null, `阶段检查：${nr.quality.verdict === 'pass' ? '通过' : '需要修改'}`),
              h('ul', null, (nr.quality.findings || []).map(finding => h('li', {key: finding.id}, `${finding.id} · ${finding.severity} · ${finding.problem}；修复要求：${finding.requiredFix}`)))),
            nr.quality?.warnings?.length > 0 && h('details', {className: 'dsho-stage-checks'}, h('summary', null, `待验证事项（${nr.quality.warnings.length}）`),
              h('ul', null, nr.quality.warnings.map((warning, index) => h('li', {key: index}, warning)))),
            call?.terminalId && h('button', {type: 'button', onClick: () => window.dispatchEvent(new CustomEvent('dsho-open-terminal', {detail: {owner: run.owner, id: call.terminalId}}))}, '进入终端'),
            h('details', {className: 'dsho-stage-checks'}, h('summary', null, '本阶段事件'),
              h('ul', {className: 'dsho-v2events'}, (run.events || []).filter(event => event.nodeId === node?.id).slice(-20).map((event, index) =>
                h('li', {key: index}, `${traceTime(event.at)} ${event.message}`)))),
            call?.sessionId && h('details', {className: 'dsho-stage-checks'}, h('summary', null, '原生会话'), h('pre', null, call.sessionId)))))));
  }
  // 相同显示名归在一起，入口 ID 仍独立；绝不按显示名或 wire model 去重。
  function cliOptions(catalog) {
    const groups = new Map();
    for (const row of catalog?.models ?? []) {
      const label = row.label || row.name || row.id;
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(row);
    }
    return [...groups.values()].flat();
  }
  function catalogModel(catalog, id) {
    const rows = catalog?.models ?? [];
    const exact = rows.find(row => row.id === id);
    if (exact) return exact;
    const resolved = rows.filter(row => row.resolvedModel === id);
    return resolved.length === 1 ? resolved[0] : undefined;
  }
  function CliModelSelect({catalog, value = '', onChange}) {
    const rows = cliOptions(catalog);
    const known = catalogModel(catalog, value);
    // 已保存的显式 ID 只改变展示，不重写存储或请求参数。
    return h('select', {value, onChange: e => onChange(e.target.value)},
      h('option', {value: ''}, '沿用默认模型'),
      value && !rows.some(row => row.id === value) && h('option', {value}, known ? `${known.label}（已保存的模型 ID）` : `${value}（已保存，非原生入口）`),
      rows.map(row => h('option', {key: row.id, value: row.id, title: `${row.id}${row.resolvedModel ? ` → ${row.resolvedModel}` : ''}`}, row.label || row.name || row.id)));
  }
  function modelEfforts(models, selection) {
    if (!selection) return [];
    if (selection.backend === 'dsh') {
      const defaults = models?.dsh?.default;
      const provider = selection.provider || defaults?.provider;
      const group = models?.dsh?.groups?.find(item => item.id === provider);
      const row = group?.models?.find(item => item.id === (selection.model || defaults?.model));
      return (row?.efforts ?? []).map(value => typeof value === 'string' ? value : value.id);
    }
    const catalog = models?.cli?.catalog?.[selection.backend];
    const aliases = (models?.cli?.aliases ?? []).filter(item => item.provider === selection.backend);
    const alias = selection.alias ? aliases.find(item => item.alias === selection.alias) : aliases.find(item => item.default);
    const id = selection.model || alias?.model;
    const row = id ? catalogModel(catalog, id) : catalog?.defaultModel;
    return row?.effortSupported === false ? [] : row?.efforts ?? [];
  }
  function EffortSelect({models, selection, onChange}) {
    const levels = modelEfforts(models, selection), value = selection?.reasoningEffort || '';
    return h('select', {value, onChange: e => onChange(e.target.value)},
      h('option', {value: ''}, levels.length ? '跟随原生默认' : '跟随默认（未报告可选强度）'),
      value && !levels.includes(value) && h('option', {value}, `${value}（已保存，当前模型未报告支持）`),
      levels.map(level => h('option', {key: level, value: level}, level)));
  }
  function IdentitiesPage({data, refresh, setError}) {
    const [selected, setSelected] = useState('');
    const [form, setForm] = useState(null);
    const [query, setQuery] = useState('');
    const [refs, setRefs] = useState(null);
    const [replaceWith, setReplaceWith] = useState('');
    const [toolScope, setToolScope] = useState(null);
    const identities = data?.identities ?? [];
    const blank = () => ({name: '', responsibility: '', prompt: '', preset: '', model: {backend: 'dsh', provider: '', model: '', alias: '', reasoningEffort: ''},
      tools: {dsh: [], claude: {access: 'read', verification: []}, codex: {}}});
    // 预设决定身份能看到哪些工具；切换预设时重新取候选，避免展示上一个预设的工具。
    const activePreset = form?.model?.backend === 'dsh' ? (form?.preset ?? '') : '';
    useEffect(() => {
      if (form?.model?.backend !== 'dsh') {setToolScope(null); return;}
      let stopped = false;
      api(`v2/tools?preset=${encodeURIComponent(activePreset)}`)
        .then(value => {if (!stopped) setToolScope({preset: activePreset, items: value.items ?? []});})
        .catch(() => {if (!stopped) setToolScope(null);});
      return () => {stopped = true;};
    }, [activePreset, form?.model?.backend]);
    const load = item => {setSelected(item?.id ?? ''); setForm(item ? JSON.parse(JSON.stringify(item)) : blank()); setRefs(null);};
    const save = async () => {
      setError(''); setRefs(null);
      try {const value = await api('v2/identity/save', form); setSelected(value.identity.id); setForm(JSON.parse(JSON.stringify(value.identity))); refresh();}
      catch (e) {setError(e.message);}
    };
    const copy = async () => {
      if (!selected) return; setError('');
      try {const value = await api('v2/identity/copy', {id: selected}); setSelected(value.identity.id); setForm(JSON.parse(JSON.stringify(value.identity))); refresh();}
      catch (e) {setError(e.message);}
    };
    const remove = async (replace) => {
      if (!selected) return; setError('');
      try {await api('v2/identity/delete', {id: selected, replaceWith: replace || ''}); setSelected(''); setForm(blank()); setRefs(null); refresh();}
      catch (e) {setRefs(e.message); setError(e.message);}
    };
    if (!form) return h(IdentitiesLibrary, {identities, load});
    const models = data?.models;
    const dshModels = models?.dsh?.available ? models.dsh.groups : [];
    const model = form.model ?? {};
    const providerModels = model.provider
      ? dshModels.find(group => group.id === model.provider)?.models ?? []
      : dshModels.flatMap(group => group.models);
    const modelOptions = providerModels.map(item => ({id: item.id, name: item.name}));
    const setModel = patch => setForm({...form, model: {...model,
      ...(['backend', 'provider', 'model', 'alias'].some(key => key in patch) ? {reasoningEffort: ''} : {}),
      ...('model' in patch ? {alias: ''} : {}), ...patch}});
    const tools = (toolScope && toolScope.preset === activePreset ? toolScope.items : data?.tools?.items ?? [])
      .filter(item => !query || item.name.toLowerCase().includes(query.toLowerCase()) || item.description.toLowerCase().includes(query.toLowerCase()));
    const presets = data?.presets ?? [];
    const setClaude = patch => setForm({...form, tools: {...form.tools, claude: {...form.tools.claude, ...patch}}});
    return h('div', {className: 'dsho-identity-editor'},
      h('div', {className: 'dsho-identity-body'},
        h(IdentitiesRail, {identities, selected, onOpen: item => load(item), onNew: () => load(null)}),
        h('div', {className: 'dsho-identity-detail'},
      h('div', {className: 'dsho-identity-heading'},
        h('div', null, h('h3', null, form.name || '新建身份'), h('p', {className: 'dsho-muted'}, '设定职责与能力，供工作流中的环节复用。')),
        h('div', {className: 'dsho-identity-navigation'},
          h('button', {type: 'button', onClick: () => setForm(null)}, '返回身份库'))),
      refs && h('div', {className: 'dsho-v2notice'},
        h('p', null, '身份被流程引用，不能直接删除。可替换引用后删除：'),
        h('select', {value: replaceWith, onChange: e => setReplaceWith(e.target.value)},
          h('option', {value: ''}, '不替换，取消删除'), identities.filter(item => item.id !== selected).map(item => h('option', {key: item.id, value: item.id}, item.name))),
        h('button', {type: 'button', disabled: !replaceWith, onClick: () => remove(replaceWith)}, '替换引用并删除')),
      h('div', {className: 'dsho-identity-content'},
        h('section', {className: 'dsho-identity-basics', 'aria-label': '身份职责与提示词'},
          h('h4', null, '身份与提示词'),
          h('div', {className: 'dsho-v2grid'},
            h('label', null, '名称', h('input', {value: form.name, onChange: e => setForm({...form, name: e.target.value})})),
            h('label', {className: 'wide'}, '职责', h('textarea', {value: form.responsibility, onChange: e => setForm({...form, responsibility: e.target.value})})),
            h('label', {className: 'wide dsho-identity-prompt'}, '预设提示词', h('textarea', {value: form.prompt, placeholder: '身份职责会与环节要求、本次目标、分配工作、上游结果一起组织', onChange: e => setForm({...form, prompt: e.target.value})})))),
        h('section', {className: 'dsho-identity-runtime', 'aria-label': '身份模型与工具'},
          h('h4', null, '默认模型'),
          h('div', {className: 'dsho-v2grid'},
            h('label', null, '后端',
              h('select', {value: model.backend,
                onChange: e => setModel({backend: e.target.value, alias: '', provider: '', model: ''})},
                ['dsh', 'codex', 'claude-code'].map(id => h('option', {key: id, value: id}, id)))),
            h('label', null, '推理强度',
              h(EffortSelect, {models, selection: model, onChange: value => setModel({reasoningEffort: value})})),
            model.backend === 'dsh'
              ? h('label', null, 'DSH 提供方',
                  h('select', {value: model.provider ?? '', onChange: e => setModel({provider: e.target.value, model: ''})},
                    h('option', {value: ''}, '使用模型服务默认'),
                    dshModels.map(group => h('option', {key: group.id, value: group.id}, group.name))))
              : null,
            model.backend === 'dsh'
              ? h('label', null, '模型',
                  h('select', {value: model.model ?? '', onChange: e => setModel({model: e.target.value})},
                    h('option', {value: ''}, '默认模型'),
                    modelOptions.map(item => h('option', {key: item.id, value: item.id}, item.name))))
              : h('label', null, '模型',
                  h(CliModelSelect, {catalog: models?.cli?.catalog?.[model.backend], value: model.model,
                    onChange: value => setModel({model: value})}))),
          model.backend === 'dsh' && h('label', null, 'Agent 预设',
            h('select', {'aria-label': '身份 DSH Agent 预设', value: form.preset ?? '', onChange: e => setForm({...form, preset: e.target.value})},
              h('option', {value: ''}, '继承当前会话（不可用时用宿主默认）'),
              presets.map(item => h('option', {key: item.id, value: item.id},
                `${item.name || item.id}${item.isDefault ? ' · 宿主默认' : ''}${item.broken ? ' · 无法挂载' : ''}`))),
            h('span', {className: 'dsho-muted'}, '预设决定 Agent 作用域内的工具与提示词段落，身份的工具只能在其中收窄。编排会话本身是只读监控预设，需要写文件时请显式选择 standard。')),
          h('h4', null, '工具'),
          model.backend === 'dsh' && h('p', {className: 'dsho-muted'},
            `候选工具来自${activePreset ? `预设 ${activePreset}` : '宿主默认预设（继承会话时以会话实际预设为准）'}；未勾选等于不授权任何工具。`),
          model.backend === 'dsh' && h('input', {value: query, placeholder: '按名称或说明搜索 DSH 工具', onChange: e => setQuery(e.target.value)}),
          model.backend === 'dsh' && h('div', {className: 'dsho-v2toollist'}, tools.map(item => h('label', {key: item.name, className: 'dsho-v2tool'},
            h('input', {type: 'checkbox', checked: (form.tools?.dsh ?? []).includes(item.name),
              onChange: e => setForm({...form, tools: {...form.tools, dsh: e.target.checked
                ? [...(form.tools?.dsh ?? []), item.name] : (form.tools?.dsh ?? []).filter(name => name !== item.name)}})}),
            h('span', null, h('strong', null, item.name), h('span', {className: 'dsho-muted'}, item.description.slice(0, 90)))))),
          model.backend === 'claude-code' && h('div', {className: 'dsho-v2grid'},
            h('label', null, 'Claude 访问', h('select', {value: form.tools?.claude?.access ?? 'read', onChange: e => setClaude({access: e.target.value})},
              h('option', {value: 'read'}, '只读'), h('option', {value: 'write'}, '读写'))),
            h('label', null, 'Claude 验证授权', h('select', {value: (form.tools?.claude?.verification ?? [])[0] ?? '',
              onChange: e => setClaude({verification: e.target.value ? [e.target.value] : []})},
              h('option', {value: ''}, '无'), h('option', {value: 'pytest'}, 'pytest'), h('option', {value: 'typescript'}, 'typescript')))),
          model.backend === 'codex' && h('p', {className: 'dsho-muted'}, 'Codex 使用本机 CLI 的原生工具、MCP 与沙箱配置。'))),
      h('footer', {className: 'dsho-identity-actions'}, h('button', {type: 'button', className: 'primary', onClick: save}, '保存身份'), selected && h('button', {type: 'button', onClick: copy}, '复制'),
            selected && h('button', {type: 'button', className: 'danger', onClick: () => remove('')}, '删除')))));
  }
  /** 身份库左栏：矮长条纵向堆叠，占用固定窄列，详情在右侧。 */
  function IdentitiesRail({identities, selected, onOpen, onNew}) {
    const [query, setQuery] = useState('');
    const needle = query.trim().toLowerCase();
    const visible = needle
      ? identities.filter(item => `${item.name} ${item.responsibility} ${item.prompt}`.toLowerCase().includes(needle))
      : identities;
    return h('aside', {className: 'dsho-identity-rail', 'aria-label': '身份列表'},
      h('div', {className: 'dsho-identity-rail-head'},
        h('input', {'aria-label': '搜索身份', placeholder: '搜索身份…', value: query, onChange: event => setQuery(event.target.value)}),
        h('button', {type: 'button', className: 'primary', onClick: onNew}, '新建')),
      h('div', {className: 'dsho-identity-rail-list'},
        !visible.length && h('p', {className: 'dsho-muted dsho-identity-rail-empty'}, identities.length ? '没有匹配的身份。' : '还没有身份，点「新建」创建第一个。'),
        visible.map(item => {
          const id = item.id, active = id === selected, backend = item.model?.backend;
          const detail = item.model?.alias || item.model?.model || '默认模型';
          return h('button', {key: id, type: 'button', 'data-identity-id': id,
            className: `dsho-identity-chip${active ? ' is-active' : ''}`, 'aria-current': active ? 'true' : undefined,
            title: `${item.name}\n${item.responsibility || ''}`, onClick: () => onOpen(item)},
            h('span', {className: 'dsho-identity-chip-mark', 'aria-hidden': 'true'}, item.name.slice(0, 1)),
            h('span', {className: 'dsho-identity-chip-body'},
              h('strong', null, item.name),
              h('span', {className: 'dsho-identity-chip-meta'},
                h('span', {className: `dsho-cli-chip ${backend}`}, providerLabel(backend)),
                h('span', null, detail))));
        })));
  }
  /** 左右两栏的常驻外框：列表与详情并排，不再整页跳转。 */
  function IdentitiesLibrary({identities, load}) {
    const [selected, setSelected] = useState(identities[0]?.id ?? '');
    const current = identities.find(item => item.id === selected) ?? identities[0];
    return h('div', {className: 'dsho-identity-editor'},
      h('div', {className: 'dsho-identity-body'},
        h(IdentitiesRail, {identities, selected: current?.id, onOpen: item => setSelected(item.id), onNew: () => load(null)}),
        h('div', {className: 'dsho-identity-detail'},
          h('div', {className: 'dsho-identity-heading'},
            h('div', null, h('h3', null, '身份库'), h('p', {className: 'dsho-muted'}, '定义职责、提示词与默认能力，在多个工作环节中复用。'))),
          current ? h(IdentityOverview, {key: current.id, item: current, onEdit: () => load(current)}) :
            h('p', {className: 'dsho-muted'}, '还没有身份，点左侧「新建」创建第一个。'))));
  }
  /** 右栏详情：只读展示，编辑仍走完整表单。 */
  function IdentityOverview({item, onEdit}) {
    const backend = item.model?.backend;
    const rows = [
      ['职责', item.responsibility || '未填写'],
      ['后端', providerLabel(backend)],
      ['模型', item.model?.alias || item.model?.model || '默认模型'],
      ['推理强度', item.model?.reasoningEffort || '默认'],
      ['预设', backend === 'dsh' ? (item.preset || '继承当前会话') : '—'],
      ['工具', backend === 'dsh' ? ((item.tools?.dsh ?? []).join('、') || '未授权任何工具')
        : backend === 'claude-code' ? `访问权限：${item.tools?.claude?.access === 'write' ? '读写' : '只读'}`
          : '使用 Codex CLI 原生配置'],
    ];
    return h('div', {className: 'dsho-identity-overview'},
      h('div', {className: 'dsho-identity-overview-head'},
        h('div', null, h('h4', null, item.name), h('p', {className: 'dsho-muted'}, item.responsibility || '未填写职责')),
        h('button', {type: 'button', className: 'primary', onClick: onEdit}, '编辑')),
      h('dl', {className: 'dsho-identity-facts'}, rows.map(([label, value]) =>
        h(React.Fragment, {key: label}, h('dt', null, label), h('dd', null, value)))),
      h('h5', null, '预设提示词'),
      h('pre', {className: 'dsho-identity-prompt-view'}, item.prompt || '（未填写，仅使用职责与环节要求）'));
  }
  function CliModelsEditor({refresh, setError}) {
    const {data, error} = useOrchestratorData();
    if (!data) return h('p', {className: 'dsho-muted'}, error || '正在读取 CLI 模型配置…');
    return h('div', {className: 'dsho dsho-shell', style: {padding: 0, overflow: 'visible'}},
      h('style', null, css + settingsLayoutCss + macosCss),
      h(CliModelSettings, {data, onSaved: refresh, onError: setError}));
  }
  function ModelsPage({data, refresh, setError}) {
    const [busy, setBusy] = useState(false);
    const models = data?.models;
    const [refreshed, setRefreshed] = useState(null);
    const refreshModels = async () => {setBusy(true); setError(''); try {
      const value = await api('v2/models?refresh=1'); setRefreshed(value); refresh();
    } catch (error) {setError(error.message);} finally {setBusy(false);}};
    const current = refreshed || models;
    const catalog = current?.cli?.catalog ?? {};
    return h('div', null,
      h('div', {className: 'dsho-identity-heading'}, h('div', null, h('h3', null, '执行环境'),
        h('p', {className: 'dsho-muted'}, '连接状态与模型候选来自 DSH 运行主机。')),
        h('button', {type: 'button', disabled: busy, onClick: refreshModels}, busy ? '读取中…' : '刷新模型与能力')),
      h('div', {className: 'dsho-environments'}, ['dsh', 'claude-code', 'codex'].map(backend => {
        const caps = (data?.capabilities ?? []).find(item => item.backend === backend) ?? {};
        const native = backend === 'dsh', entries = native ? current?.dsh?.groups?.flatMap(group => group.models) ?? [] : catalog[backend]?.models ?? [];
        return h('article', {key: backend, className: 'dsho-environment'},
          h('div', {className: 'dsho-environment-head'}, h('span', {className: 'dsho-environment-icon'}, native ? 'd' : backend === 'codex' ? '>_' : '✳'),
            h('div', {className: 'dsho-environment-name'}, h('h4', null, native ? 'DSH 原生' : providerLabel(backend)),
              h('span', {className: 'dsho-muted'}, native ? '宿主 Agent 服务' : 'DSH 子 Agent 接口')),
            h('span', {className: 'dsho-muted'}, caps.available ? native ? '宿主已装配' : '接口已注册' : '接口未就绪')),
          h('div', {className: 'dsho-environment-checks'},
            h('span', null, h('b', null, native ? '服务' : '安装 / 版本'), native ? caps.available ? '已装配' : '不可用' : '未独立检查'),
            h('span', null, h('b', null, '协议'), native ? '宿主接口' : '未独立核验'),
            h('span', null, h('b', null, '认证'), native ? '由宿主管理' : '未检查'),
            h('span', null, h('b', null, '模型候选'), `${entries.length} 个`)),
          !native && catalog[backend]?.warning && h('p', {className: 'dsho-muted'}, catalog[backend].warning),
          h('details', null, h('summary', null, '工具与接口能力'),
            h('p', {className: 'dsho-muted'}, caps.toolsLabel || '暂无能力说明'),
            h('p', {className: 'dsho-muted'}, `会话恢复：${caps.resume ? '支持' : '不支持'} · MCP：${caps.mcp ? '支持' : '不支持'} · 终端：${caps.terminal ? '支持' : '不支持'}`),
            !native && h('p', {className: 'dsho-muted'}, '接口注册、模型候选与实际登录状态分别记录；候选目录不代表每个模型均可调用。')));
      })),
      h('div', {className: 'dsho-v2card'}, h('h3', null, 'DSH 模型服务'),
        !models ? h('p', {className: 'dsho-muted'}, '无模型数据') : models.dsh.available
          ? h('div', null, models.dsh.groups.map(group => h('div', {key: group.id}, h('h4', null, group.name),
            h('p', {className: 'dsho-muted'}, group.models.map(model => `${model.name}${model.efforts.length ? `（${model.efforts.map(e => e.id).join('/')}）` : ''}`).join(' · ')))))
          : h('p', {className: 'dsho-v2error'}, models.dsh.message || 'DSH 模型服务不可用')),
      h('div', {className: 'dsho-v2card'}, h('h3', null, 'CLI 模型'),
        h(CliModelsEditor, {refresh, setError}),
        ['codex', 'claude-code'].map(provider => h('div', {key: provider},
          h('h4', null, provider),
          h('p', {className: 'dsho-muted'}, catalog[provider]?.warning || (catalog[provider]?.models?.length ? catalog[provider].models.map(m => m.id).join(' · ') : '未发现模型'))))));
  }
  function ConfigPage({data, refresh, setError}) {
    const [form, setForm] = useState(null);
    const [probe, setProbe] = useState(null);
    useEffect(() => {if (!form && data?.config) setForm(JSON.parse(JSON.stringify(data.config)));}, [data, form]);
    if (!form) return h('div', {className: 'dsho-v2card'}, h('p', {className: 'dsho-muted'}, '正在读取配置…'));
    const save = async () => {
      setError('');
      try {const config = Object.fromEntries(['maxConcurrency', 'identityConcurrency', 'maxExecutions', 'taskTimeoutMs', 'stallTimeoutMs', 'executionMode', 'sessionTools'].map(key => [key, form[key]]));
        const value = await api('v2/config', config); setForm({...form, ...value.config}); refresh();} catch (e) {setError(e.message);}
    };
    const runProbe = async () => {
      setError('');
      try {setProbe(await api('v2/probe', {cwd: form.probeCwd, provider: form.probeProvider ?? '', model: form.probeModel ?? ''}));}
      catch (e) {setError(e.message);}
    };
    return h('div', null,
      h('div', {className: 'dsho-v2card'}, h('h3', null, '运行限制'),
        h('div', {className: 'dsho-v2grid'},
          h('label', null, '全局并发', h('input', {type: 'number', min: 1, max: 8, value: form.maxConcurrency, onChange: e => setForm({...form, maxConcurrency: Number(e.target.value)})})),
          h('label', null, '身份并发', h('input', {type: 'number', min: 1, max: 4, value: form.identityConcurrency, onChange: e => setForm({...form, identityConcurrency: Number(e.target.value)})})),
          h('label', null, '调用上限', h('input', {type: 'number', min: 1, value: form.maxExecutions, onChange: e => setForm({...form, maxExecutions: Number(e.target.value)})})),
          h('label', null, '单次超时(ms)', h('input', {type: 'number', min: 1000, value: form.taskTimeoutMs, onChange: e => setForm({...form, taskTimeoutMs: Number(e.target.value)})})),          h('label', null, '单次超时(ms)', h('input', {type: 'number', min: 1000, value: form.taskTimeoutMs, onChange: e => setForm({...form, taskTimeoutMs: Number(e.target.value)})})),
          h('label', null, '卡死判定(ms)', h('input', {type: 'number', min: 0, value: form.stallTimeoutMs ?? 300000, onChange: e => setForm({...form, stallTimeoutMs: Number(e.target.value)})})),
          h('label', null, 'CLI 执行方式', h('select', {value: form.executionMode ?? '', onChange: e => setForm({...form, executionMode: e.target.value})},
            h('option', {value: ''}, '自动（默认原生协议）'), h('option', {value: 'protocol'}, '协议模式'), h('option', {value: 'terminal'}, '可见终端'))),
          h('label', null, '编排会话工具',
            h('select', {'aria-label': '编排会话工具', value: form.sessionTools ?? 'monitor', onChange: e => setForm({...form, sessionTools: e.target.value})},
              h('option', {value: 'monitor'}, '只读监控（推荐）'), h('option', {value: 'write'}, '可写文件'), h('option', {value: 'full'}, '可写并可执行命令'))),
        h('p', {className: 'dsho-muted'}, '协议模式通过原生 activation/SDK 调用并保留结构化结果与工具证据；可见终端依赖 PTY 与 CLI 回调，需要工具证据的验收会拒绝启动。留空按后端选择原生调用方式，DSH 原生 Agent 始终走原生协议。卡死判定：调用持续该时长没有任何进展就中断并自动重试一次，0 表示关闭')),
        h('p', {className: 'dsho-muted'}, '编排会话工具决定会话里那个中转 Agent 自己能调用什么：只读监控沿用 read/read_image/glob/grep/web 与协调工具；可写档放行 write/edit；命令档再放行 bash。守卫、提示词与工具清单按同一档位同步，保存后新建会话生效（已在跑或已存在的会话沿用创建时的档位）。网页业务交互与正式验收始终要求委派。'),
        h('div', {className: 'dsho-v2bar'}, h('button', {type: 'button', onClick: save}, '保存配置'))),
      h('div', {className: 'dsho-v2card'}, h('h3', null, 'DSH 原生执行核验'),
        h('p', {className: 'dsho-muted'}, '仅在真实 DSH 中运行通过的能力才视为已验收；核验结果会创建、发送一轮并释放临时 Agent。'),
        h('div', {className: 'dsho-v2grid'},
          h('label', null, '项目位置', h('input', {value: form.probeCwd ?? '', placeholder: '/path/to/project', onChange: e => setForm({...form, probeCwd: e.target.value})})),
          h('label', null, '提供方（可选）', h('input', {value: form.probeProvider ?? '', onChange: e => setForm({...form, probeProvider: e.target.value})})),
          h('label', null, '模型（可选）', h('input', {value: form.probeModel ?? '', onChange: e => setForm({...form, probeModel: e.target.value})}))),
        h('div', {className: 'dsho-v2bar'}, h('button', {type: 'button', disabled: !form.probeCwd, onClick: runProbe}, '运行核验')),
        probe && h('pre', null, JSON.stringify(probe, null, 2))));
  }
  function layoutWorkflow(w) {
        const feedback = new Set();
        for (const loop of w.nodes.filter(node => node.type === 'loop')) {
          const body = new Set(), pending = [loop.bodyEntryId];
          while (pending.length) {
            const id = pending.pop();
            if (!id || id === loop.id || body.has(id)) continue;
            body.add(id);
            for (const edge of w.edges.filter(edge => edge.from === id)) {
              if (edge.to === loop.id) feedback.add(edge.id);
              else pending.push(edge.to);
            }
          }
        }
        const layoutEdges = w.edges.filter(edge => !feedback.has(edge.id));
        const incoming = new Map(w.nodes.map(node => [node.id, 0]));
        for (const edge of layoutEdges) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
        const layers = new Map(), queue = w.nodes.filter(node => (incoming.get(node.id) ?? 0) === 0).map(node => node.id);
        for (const id of queue) layers.set(id, 0);
        for (let i = 0; i < queue.length; i++) {
          const id = queue[i];
          for (const edge of layoutEdges.filter(item => item.from === id)) {
            const next = (layers.get(id) ?? 0) + 1;
            layers.set(edge.to, Math.max(layers.get(edge.to) ?? 0, next));
            incoming.set(edge.to, incoming.get(edge.to) - 1);
            if (incoming.get(edge.to) === 0) queue.push(edge.to);
          }
        }
        for (const node of w.nodes) if (!layers.has(node.id)) layers.set(node.id, Math.max(0, ...layers.values()) + 1);
        const count = {};
        for (const node of w.nodes) {
          const layer = layers.get(node.id) ?? 0; count[layer] = count[layer] ?? 0;
          const peers = w.nodes.filter(item => layers.get(item.id) === layer).length;
          node.x = 380 + (count[layer] - (peers - 1) / 2) * 320; node.y = 36 + layer * 190; count[layer] += 1;
        }
    return w;
  }
  function workflowEdgeRouting(workflow, nodeWidth, nodeHeight, nodeById) {
    const nodeBox = node => node.type === 'condition' || node.type === 'loop'
        ? {left: node.x + nodeWidth * 0.18, right: node.x + nodeWidth * 0.82, top: node.y + nodeHeight * 0.18, bottom: node.y + nodeHeight * 0.82}
        : {left: node.x, right: node.x + nodeWidth, top: node.y, bottom: node.y + nodeHeight};
    const edgePath = edge => {
      const from = nodeById(edge.from), to = nodeById(edge.to);
      if (!from || !to) return '';
      const x1 = from.x + nodeWidth / 2, y1 = from.y + nodeHeight, x2 = to.x + nodeWidth / 2, y2 = to.y;
      // 竖直线段必须避开的节点；留出安全边距，避免贴边。
      const laneBlocked = (x, top, bottom, exclude, pad = 22) => workflow.nodes
        .filter(node => !exclude.has(node.id))
        .map(node => nodeBox(node))
        .some(box => box.bottom > top - pad && box.top < bottom + pad && x > box.left - pad && x < box.right + pad);
      /** 从首选 x 出发，向外推直到该竖直区间不再压到任何节点。 */
      const clearLane = (preferred, top, bottom, exclude, rightward) => {
        let lane = preferred;
        for (let step = 0; step < 30 && laneBlocked(lane, top, bottom, exclude); step += 1) lane += rightward ? 42 : -42;
        return lane;
      };
      const exclude = new Set([from.id, to.id]);
      if (y2 <= y1) {
        // 回流线：从底部绕到目标顶部。车道必须在整段纵向区间内都不压节点，
        // 否则会像以前那样从别的环节中间穿过去。
        const top = y2 - 52, bottom = y1 + 32;
        const baseRight = Math.max(from.x, to.x) + nodeWidth + 44;
        const baseLeft = Math.min(from.x, to.x) - 44;
        const right = clearLane(baseRight, top, bottom, exclude, true);
        const left = clearLane(baseLeft, top, bottom, exclude, false);
        // 取位移更小的一侧，避免为了绕一个节点把线甩到画布很远处。
        const lane = right - baseRight <= baseLeft - left ? right : left;
        return `M${x1} ${y1} C${x1} ${y1 + 32} ${lane} ${y1 + 32} ${lane} ${y1} L${lane} ${y2 - 32} Q${lane} ${y2 - 52} ${lane - 20} ${y2 - 52} L${x2 + 20} ${y2 - 52} Q${x2} ${y2 - 52} ${x2} ${y2 - 32} L${x2} ${y2}`;
      }
      // 只检查路径真正经过的节点：水平错位很大时直线几乎沿着 x1 出发、x2 到达，
      // 中间大片区域并不经过，不能按两端 x 的包络判定。
      const blocked = workflow.nodes
        .filter(node => node.id !== from.id && node.id !== to.id)
        .map(node => ({node, box: nodeBox(node)}))
        .filter(({box}) => {
          if (box.bottom <= y1 + 4 || box.top >= y2 - 4) return false;
          // 曲线在该节点所在高度区间内的 x 大致范围（用端点插值近似）。
          const span = y2 - y1;
          const at = y => x1 + (x2 - x1) * ((y - y1) / span);
          const lo = Math.min(at(Math.max(box.top, y1)), at(Math.min(box.bottom, y2))) - 10;
          const hi = Math.max(at(Math.max(box.top, y1)), at(Math.min(box.bottom, y2))) + 10;
          return hi > box.left && lo < box.right;
        });
      if (!blocked.length) {
        const bend = Math.max(30, (y2 - y1) / 2);
        return `M${x1} ${y1} C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`;
      }
      // 有遮挡：走直角折线从障碍物外侧绕行。
      // 遮挡很多（跨越多层）时贴着障碍物绕仍会压到相邻连线，改走画布侧边车道。
      const leftMost = Math.min(...blocked.map(item => item.box.left));
      const rightMost = Math.max(...blocked.map(item => item.box.right));
      const clearance = 26;
      const mid = (x1 + x2) / 2;
      const longHaul = blocked.length >= 3;
      const aroundLeft = longHaul ? leftMost - clearance - 46 : leftMost - clearance;
      const aroundRight = longHaul ? rightMost + clearance + 46 : rightMost + clearance;
      const top = y1 + 24, bottom = y2 - 24;
      // 车道还要避开这段纵向区间里的其它节点（不只被插值穿过的那些）。
      const preferRight = Math.abs(mid - aroundRight) <= Math.abs(mid - aroundLeft);
      const lane = clearLane(preferRight ? aroundRight : aroundLeft, top, bottom, exclude, preferRight);
      // 出门 → 横向到侧边车道 → 竖直越过全部障碍 → 横向回来 → 进入目标
      return `M${x1} ${y1} L${x1} ${top} L${lane} ${top} L${lane} ${bottom} L${x2} ${bottom} L${x2} ${y2}`;
    };
    const edgeMidpoint = edge => {
      const from = nodeById(edge.from), to = nodeById(edge.to);
      return from && to && to.y > from.y + nodeHeight ? {x: (from.x + to.x + nodeWidth) / 2, y: (from.y + nodeHeight + to.y) / 2} : null;
    };
    const edgeLabel = edge => {
      const from = nodeById(edge.from);
      if (from?.type === 'condition') return from.branches.find(branch => branch.id === edge.branchId)?.label || '';
      if (from?.type === 'loop') return edge.to === from.bodyEntryId ? '进入返工' : '验收后继续';
      return workflow.edges.filter(item => item.from === edge.from).length > 1 ? '并行' : '';
    };
    return {edgePath, edgeMidpoint, edgeLabel};
  }
  function FlowEdge({edge, path, midpoint, label, from, to, markerId, changed}) {
    return h('g', {'data-edge-id': edge.id},
      h('path', {d: path, fill: 'none', stroke: changed ? 'var(--dsho-accent)' : '#8993a3',
        strokeWidth: changed ? 3 : 1.5, markerEnd: `url(#${markerId})`,
        strokeDasharray: from?.type === 'loop' || to?.type === 'loop' ? '5 4' : undefined, pointerEvents: 'none'}),
      midpoint && label && h('text', {className: 'dsho-edge-label', x: midpoint.x + 17, y: midpoint.y + 4}, label),
      h('title', null, `${from?.title} → ${to?.title}`));
  }
  function CanvasPage({data, refresh, setError, active}) {
    const workflows = data?.workflows ?? [];
    const identities = data?.identities ?? [];
    const [workflowId, setWorkflowId] = useState('');
    const [draft, setDraft] = useState(null);
    const [dirty, setDirty] = useState(false);
    const [sel, setSel] = useState(null);
    const [view, setView] = useState({x: 0, y: 0, scale: 1});
    const [busy, setBusy] = useState(false);
    const drag = React.useRef(null);
    const canvasRef = React.useRef(null);
    const [validation, setValidation] = useState('');
    const fitPending = React.useRef(true);
    const autoCenter = React.useRef(true);
    const currentDraft = React.useRef(draft); currentDraft.current = draft;
    // 节点尺寸与连线锚点共用同一套几何，避免样式改变后错位。
    const nodeWidth = 280, nodeHeight = 110;
    const fitView = (nodes = draft?.nodes ?? []) => {
      autoCenter.current = false;
      const canvas = canvasRef.current;
      if (!canvas || !nodes.length || !canvas.clientWidth || !canvas.clientHeight) return;
      const left = Math.min(...nodes.map(n => n.x)), top = Math.min(...nodes.map(n => n.y));
      const width = Math.max(...nodes.map(n => n.x + nodeWidth)) - left;
      const height = Math.max(...nodes.map(n => n.y + nodeHeight)) - top;
      const scale = Math.min(1.15, Math.max(.05, Math.min((canvas.clientWidth - 80) / width, (canvas.clientHeight - 80) / height)));
      setView({scale, x: (canvas.clientWidth - width * scale) / 2 - left * scale,
        y: (canvas.clientHeight - height * scale) / 2 - top * scale});
    };
    useEffect(() => {
      if (active && draft && fitPending.current && canvasRef.current?.clientWidth) {
        fitPending.current = false;
        const first = draft.nodes.find(node => !draft.edges.some(edge => edge.to === node.id)) ?? draft.nodes[0];
        if (first) setView({scale: 1, x: canvasRef.current.clientWidth / 2 - first.x - nodeWidth / 2, y: 36 - first.y});
      }
    }, [active, draft]);
    useEffect(() => {
      if (!active || !canvasRef.current || typeof ResizeObserver !== 'function') return;
      const observer = new ResizeObserver(() => {
        if (!autoCenter.current) return;
        const flow = currentDraft.current, canvas = canvasRef.current;
        const first = flow?.nodes.find(node => !flow.edges.some(edge => edge.to === node.id)) ?? flow?.nodes[0];
        if (first && canvas?.clientWidth) setView({scale: 1, x: canvas.clientWidth / 2 - first.x - nodeWidth / 2, y: 36 - first.y});
      });
      observer.observe(canvasRef.current); return () => observer.disconnect();
    }, [active, Boolean(draft)]);
    useEffect(() => {
      if (!workflowId && !draft && workflows[0]) setWorkflowId(workflows[0].id);
    }, [workflows, workflowId, draft]);
    useEffect(() => {
      const found = workflows.find(item => item.id === workflowId);
      if (!found || (draft && draft.id === found.id)) return;
      setDraft(layoutWorkflow(JSON.parse(JSON.stringify(found))));
      fitPending.current = true;
      autoCenter.current = true;
      setView(found.viewport ?? {x: 0, y: 0, scale: 1});
      setDirty(false); setSel(null);
      setValidation('');

    }, [workflowId, workflows, draft, dirty]);
    useEffect(() => {
      if (!dirty) return;
      const warn = event => {event.preventDefault(); event.returnValue = '';};
      window.addEventListener('beforeunload', warn);
      return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);
    const save = async () => {
      if (!draft) return;
      setBusy(true); setError('');
      try {
        const value = await api('v2/workflow/save', {workflow: {...draft, viewport: view}, draft: true});
        setDraft(JSON.parse(JSON.stringify(value.workflow)));
        setWorkflowId(value.workflow.id); setDirty(false); setValidation(value.workflow.validationErrors?.[0] || '草稿已保存，基本流程校验通过'); refresh();
      } catch (e) {setError(e.message);} finally {setBusy(false);}
    };
    const validate = async () => {
      setError(''); setBusy(true);
      try {await api('v2/workflow/validate', {workflow: draft}); setValidation('流程校验通过，可在会话中选择此流程后发送第一条消息启动');}
      catch (error) {
        autoCenter.current = false;
        setValidation(error.message);
        const node = draft.nodes.find(node => error.message.includes(node.title) || error.message.includes(node.id));
        if (node) {setSel({type: 'node', id: node.id}); setView({scale: 1, x: 60 - node.x, y: 40 - node.y});}
      } finally {setBusy(false);}
    };
    const newBlank = () => {
      if (dirty && draft && !window.confirm('当前流程有未保存修改，新建将丢失。继续？')) return;
      setWorkflowId('');
      setValidation('');
      fitPending.current = true;
      autoCenter.current = true;
      setDraft({version: 2, id: undefined, name: '新流程', description: '', nodes: [],
        edges: [], viewport: {x: 0, y: 0, scale: 1}});
      setDirty(true); setSel(null); setView({x: 0, y: 0, scale: 1});
    };
    const deleteWorkflow = async () => {
      if (busy || !workflowId) return;
      const saved = workflows.find(item => item.id === workflowId);
      if (!saved || !window.confirm(`确定删除流程“${saved.name}”？${dirty ? '\n当前未保存的修改也将丢弃。' : ''}\n历史运行记录会保留。`)) return;
      setBusy(true); setError('');
      try {
        await api('v2/workflow/delete', {id: workflowId});
        const next = workflows.find(item => item.id !== workflowId);
        setWorkflowId(next?.id || '');
        setDraft(next ? layoutWorkflow(JSON.parse(JSON.stringify(next))) : {version: 2, name: '新流程', description: '', nodes: [], edges: []});
        setDirty(false); setSel(null);
        drag.current = null;
        setView(next?.viewport ?? {x: 0, y: 0, scale: 1});
        fitPending.current = true; autoCenter.current = true;
        setValidation(`已删除流程“${saved.name}”，历史运行记录已保留`); refresh();
      } catch (error) {setError(error.message);} finally {setBusy(false);}
    };
    const loadTemplate = async (kind = 'default') => {
      if (dirty && !window.confirm('当前流程有未保存修改，载入模板将丢失。继续？')) return;
      setBusy(true); setError('');
      try {
        const value = kind === 'fullstack' ? await api('v2/workflow/template', {kind}) : await api(`v2/workflow/default?kind=${encodeURIComponent(kind)}`);
        if (kind === 'fullstack') refresh();
        setValidation('');
        fitPending.current = true;
        autoCenter.current = true;
        setWorkflowId('');
        setDraft(layoutWorkflow({...JSON.parse(JSON.stringify(value.workflow)), id: undefined}));
        setDirty(true); setView(value.workflow.viewport ?? {x: 0, y: 0, scale: 1}); setSel(null);
      } catch (e) {setError(e.message);} finally {setBusy(false);}
    };
    const onCanvasDown = event => {
      if (event.button !== 0 && event.button !== 1 || event.target.closest?.('[data-node-id]')) return;
      autoCenter.current = false;
      setSel(null);
      drag.current = {sx: event.clientX, sy: event.clientY, start: view};
      event.currentTarget.setPointerCapture?.(event.pointerId);
    };
    const onCanvasMove = event => {
      const value = drag.current;
      if (value) setView({...value.start, x: value.start.x + event.clientX - value.sx, y: value.start.y + event.clientY - value.sy});
    };
    const onCanvasUp = () => {drag.current = null;};
    const onWheel = event => {
      autoCenter.current = false;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      const next = Math.min(2.5, Math.max(0.05, view.scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1)));
      const mx = event.clientX - rect.left, my = event.clientY - rect.top;
      setView({scale: next, x: mx - (mx - view.x) * (next / view.scale), y: my - (my - view.y) * (next / view.scale)});
    };
    const zoomTo = scale => {
      autoCenter.current = false;
      const canvas = canvasRef.current;
      if (!canvas) {setView({...view, scale}); return;}
      const cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2;
      setView({scale, x: cx - (cx - view.x) * scale / view.scale, y: cy - (cy - view.y) * scale / view.scale});
    };
    if (!draft || !Array.isArray(draft.nodes)) return h('div', {className: 'dsho-canvas-empty'}, h('div', {className: 'dsho-v2bar'}, h('h3', null, '构建你的开发流程'),
      h('button', {type: 'button', onClick: newBlank}, '新建空白流程'), h('button', {type: 'button', disabled: busy, onClick: loadTemplate}, '载入默认模板')),
      h('p', {className: 'dsho-muted'}, '在普通会话中使用 /workflow-design 创建工作流。'));
    const selectedNode = sel?.type === 'node' ? draft.nodes.find(node => node.id === sel.id) : null;
    const nodeById = id => draft.nodes.find(node => node.id === id);
    const logicCaption = node => {
      const incoming = draft.edges.filter(edge => edge.to === node.id);
      const outgoing = draft.edges.filter(edge => edge.from === node.id);
      if (node.type === 'join') return `等待 ${incoming.length} 路完成${outgoing.length > 1 ? `，同时启动 ${outgoing.length} 路` : '，再继续'}`;
      if (node.type === 'condition') return `${node.branches.length} 个结果去向`;
      if (node.type === 'loop') return `按验收结果继续或返工 · 最多 ${node.maxIterations} 轮`;
      if (node.type === 'end') return '流程在此结束';
      if (outgoing.length > 1) return `完成后同时启动 ${outgoing.length} 路`;
      if (incoming.length > 1) return `等待 ${incoming.length} 个上游，再执行`;
      if (node.autoSplit) return `自动分工 · 最多 ${node.maxConcurrency} 个 Agent 并发`;
      return outgoing.length ? `完成后 → ${nodeById(outgoing[0].to)?.title ?? '下一环节'}` : '连接下一环节';
    };
    const {edgePath, edgeMidpoint, edgeLabel} = workflowEdgeRouting(draft, nodeWidth, nodeHeight, nodeById);
    return h('div', {className: 'dsho-workspace'},
        h('div', {className: 'dsho-workspace-top'},
          h('select', {'aria-label': '选择工作流', value: workflowId, onChange: e => {
            if (!e.target.value) {newBlank(); return;}
            if (dirty && !window.confirm('当前流程有未保存修改，切换将丢失。继续？')) return;
            setDirty(false); setWorkflowId(e.target.value);
          }},
            h('option', {value: ''}, '新流程（未保存）'), workflows.map(item => h('option', {key: item.id, value: item.id}, item.name))),
          h('details', {className: 'dsho-template-menu'}, h('summary', null, '模板与更多'),
            h('div', {className: 'dsho-template-menu-items', onClick: event => {const menu = event.currentTarget.closest('details'); if (menu) menu.open = false;}}, h('button', {type: 'button', onClick: newBlank}, '新建空白流程'),
              h('button', {type: 'button', disabled: busy, onClick: () => loadTemplate('fullstack')}, '全栈开发 · 含用户确认'),
              h('button', {type: 'button', disabled: busy, onClick: () => loadTemplate('dynamic')}, '按清单动态展开'),
              h('button', {type: 'button', disabled: busy, onClick: () => loadTemplate('collaboration')}, '固定职责并行'),
              h('button', {type: 'button', disabled: busy, onClick: () => loadTemplate()}, '审核返工模板'),
              h('button', {type: 'button', className: 'danger', disabled: busy || !workflowId, onClick: deleteWorkflow}, '删除当前流程'))),
          h('button', {type: 'button', disabled: busy, onClick: validate}, '校验流程'),
          h('button', {type: 'button', className: 'dsho-save primary', disabled: busy || !dirty, onClick: save}, busy ? '处理中…' : dirty ? '保存草稿' : '已保存')),
      validation && h('div', {className: 'dsho-v2notice', role: 'status'}, validation),
      h('div', {className: 'dsho-workspace-main'},
      h('div', {className: 'dsho-canvas-area'},
        h('div', {className: 'dsho-canvas', ref: canvasRef, role: 'region', 'aria-label': '只读流程图',
          onPointerDownCapture: () => {autoCenter.current = false;}, onPointerDown: onCanvasDown, onPointerMove: onCanvasMove, onPointerUp: onCanvasUp,
          onPointerCancel: onCanvasUp, onWheel},
          h('svg', {className: 'dsho-flow-svg', width: '100%', height: '100%', 'aria-label': 'SVG 工作流程'},
            h('g', {'data-flow-viewport': true, transform: `translate(${view.x} ${view.y}) scale(${view.scale})`},
              h('defs', null, h('marker', {id: 'dsho-flow-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5,
                markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse'}, h('path', {d: 'M 0 0 L 10 5 L 0 10 z', fill: '#8993a3'}))),
              draft.edges.map(edge => h(FlowEdge, {key: edge.id, edge, path: edgePath(edge),
                midpoint: edgeMidpoint(edge), label: edgeLabel(edge), from: nodeById(edge.from), to: nodeById(edge.to), markerId: 'dsho-flow-arrow'})),
              draft.nodes.map(node => h(FlowSvgNode, {key: node.id, node, identities, width: nodeWidth, height: nodeHeight,
                selected: sel?.id === node.id, caption: logicCaption(node),
                onSelect: event => {event.stopPropagation(); setSel({type: 'node', id: node.id});}}))))),
        h('div', {className: 'dsho-canvas-controls'},
          h('button', {type: 'button', onClick: () => fitView()}, '适应画布'),
          h('button', {type: 'button', 'aria-label': '缩小画布', onClick: () => zoomTo(Math.max(.05, view.scale / 1.2))}, '−'),
          h('button', {type: 'button', 'aria-label': '原始大小（100%）', title: '恢复原始大小（100%）', onClick: () => zoomTo(1)}, `${Math.round(view.scale * 100)}%`),
          h('button', {type: 'button', 'aria-label': '放大画布', onClick: () => zoomTo(Math.min(2.5, view.scale * 1.2))}, '+')),
        h('div', {className: 'dsho-canvas-status'}, `${draft.nodes.length} 个环节 · ${draft.edges.length} 条连线`)),
      selectedNode && h('aside', {className: 'dsho-inspector', 'aria-label': '环节信息（只读）'},
        h('div', {className: 'dsho-inspector-head'}, h('h3', null, selectedNode.title),
          h('button', {type: 'button', 'aria-label': '关闭环节信息', onClick: () => setSel(null)}, '×')),
        h('p', null, v2NodeLabels[selectedNode.type]), h('p', {className: 'dsho-muted'}, logicCaption(selectedNode)),
        selectedNode.requireConfirmation && h('p', null, '完成后等待用户确认'),
        h('dl', null, (selectedNode.identities ?? []).map(binding => h(React.Fragment, {key: binding.identityId},
          h('dt', null, identities.find(identity => identity.id === binding.identityId)?.name || binding.identityId), h('dd', null, binding.duties)))),
        ['input', 'output', 'completion'].map((key, index) => selectedNode.requirements?.[key] && h('section', {key},
          h('h4', null, ['输入要求', '输出要求', '完成条件'][index]), h('p', null, selectedNode.requirements[key]))),
        selectedNode.contract?.acceptance?.length > 0 && h('section', null, h('h4', null, '验收要求'),
          h('ul', null, selectedNode.contract.acceptance.map(item => h('li', {key: item}, item)))),
        h('p', {className: 'dsho-muted'}, '修改此环节请在“编写流程逻辑”中描述，再重新生成流程图。'))));
  }
  const stageAccessLabels = {read: '只读', write: '读写', mixed: '混合权限', dynamic: '按工作项分配'};
  function stageAccess(node) {
    if (node.autoSplit) return 'dynamic';
    const bindings = node.identities ?? [];
    if (!bindings.length) return '';
    const writable = bindings.filter(binding => binding.access === 'write').length;
    if (!writable) return 'read';
    return writable === bindings.length ? 'write' : 'mixed';
  }
  function flowNodeShape(type, width, height, {compact = false} = {}) {
    if (compact && (type === 'condition' || type === 'loop')) {
      return h('rect', {className: 'dsho-node-card', 'data-shape': 'decision', width, height, rx: 16});
    }
    return type === 'condition' || type === 'loop'
        ? h('polygon', {className: 'dsho-node-card', 'data-shape': 'decision', points: `${width / 2},0 ${width},${height / 2} ${width / 2},${height} 0,${height / 2}`})
        : type === 'join'
          ? h(React.Fragment, null,
              h('rect', {className: 'dsho-node-card dsho-join-card', 'data-shape': 'join', width, height, rx: 8}),
              // 内缩一行细边，用 UML 汇合条的双线语义区分于普通环节。
              h('rect', {className: 'dsho-join-inner', 'aria-hidden': 'true', x: 6, y: 6, width: width - 12, height: height - 12, rx: 5}))
          : h('rect', {className: 'dsho-node-card', 'data-shape': ['start', 'end'].includes(type) ? 'terminator' : 'process', width, height, rx: ['start', 'end'].includes(type) ? height / 2 : 8});
  }
  function FlowSvgNode({node, identities, width, height, selected, caption, onSelect}) {
    const detail = node.type === 'stage'
      ? node.autoSplit ? `分工 Agent · ${identities.find(item => item.id === node.coordinatorIdentityId)?.name ?? '请选择身份'}`
        : `负责 Agent · ${(node.identities ?? []).map(item => identities.find(identity => identity.id === item.identityId)?.name ?? '未知身份').join('、') || '请选择身份'}`
      : node.type === 'condition' ? node.branches.map(branch => branch.label).join(' / ')
        : node.type === 'loop' ? '满足验收条件后退出' : '';
    const access = node.type === 'stage' ? stageAccess(node) : '';
    const accessLabel = stageAccessLabels[access];
    const accessWidth = accessLabel ? accessLabel.length * 10 + 12 : 0;
    const keyActivate = handler => event => {
      if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); handler(event);}
    };
    return h('g', {'data-kind': node.type, 'data-node-id': node.id, transform: `translate(${node.x} ${node.y})`,
      role: 'button', tabIndex: 0, 'aria-label': `查看环节 ${node.title}`, onKeyDown: keyActivate(onSelect),
      className: `dsho-canvas-node${selected ? ' is-selected' : ''}`,
      onPointerDown: event => event.stopPropagation(), onClick: onSelect},
      h('title', null, [node.title, detail, accessLabel, caption].filter(Boolean).join('\n')),
      flowNodeShape(node.type, width, height),
      h('defs', null, h('clipPath', {id: `dsho-node-text-${node.id}`}, h('rect', {x: 12, y: 6, width: width - 24, height: height - 12}))),
      node.type === 'condition' || node.type === 'loop' ? h('g', {clipPath: `url(#dsho-node-text-${node.id})`, textAnchor: 'middle'},
        h('text', {x: width / 2, y: 29, fontSize: 10, className: 'dsho-svg-muted'}, node.type === 'loop' ? '循环判断' : '条件判断'),
        h('text', {x: width / 2, y: 57, fontSize: 14, fontWeight: 600}, [...node.title].slice(0, 16).join('')),
        h('text', {x: width / 2, y: 82, fontSize: 11, className: 'dsho-svg-muted'}, node.type === 'loop' ? `最多 ${node.maxIterations} 轮` : `${node.branches.length} 个分支`))
      : node.type === 'join' ? h('g', {clipPath: `url(#dsho-node-text-${node.id})`, textAnchor: 'middle'},
        // 卡片化后与普通环节一致：小标签、标题、说明三段纵向居中。
        h('text', {x: width / 2, y: 26, fontSize: 10, className: 'dsho-svg-muted'}, '并行汇合'),
        h('text', {x: width / 2, y: 55, fontSize: 15, fontWeight: 600}, node.title),
        h('text', {x: width / 2, y: 82, fontSize: 11, className: 'dsho-svg-muted'}, caption))
      : ['start', 'end'].includes(node.type) ? h('g', {clipPath: `url(#dsho-node-text-${node.id})`, textAnchor: 'middle'},
        h('text', {x: width / 2, y: 54, fontSize: 15, fontWeight: 600}, node.title),
        h('text', {x: width / 2, y: 77, fontSize: 11, className: 'dsho-svg-muted'}, node.type === 'start' ? '接收本次目标' : '流程在此结束'))
      : h('g', {clipPath: `url(#dsho-node-text-${node.id})`, textAnchor: 'middle'},
        h('text', {x: 18, y: 24, textAnchor: 'start', fontSize: 10, className: 'dsho-svg-muted'},
          node.requireConfirmation ? '工作环节 · 需用户确认' : node.autoSplit ? '按清单展开' : '工作环节'),
        accessLabel && h('g', {className: 'dsho-access-badge', 'data-access': access},
          h('rect', {x: width - 18 - accessWidth, y: 12, width: accessWidth, height: 18, rx: 5}),
          h('text', {x: width - 18 - accessWidth / 2, y: 24, fontSize: 10}, accessLabel)),
        h('text', {x: width / 2, y: 52, fontSize: 15, fontWeight: 600}, node.title),
        detail && h('text', {x: width / 2, y: caption ? 74 : 81, fontSize: 12, className: 'dsho-svg-identity'}, detail),
        caption && h('text', {x: width / 2, y: 94, fontSize: 11, className: 'dsho-svg-muted'}, caption)));
  }
  /** 会话记录只读运行与调用，不在会话视图重复挂载配置编辑器。 */
  function AdvancedRecords({owner}) {
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [runId, setRunId] = useState('');
    useEffect(() => {
      let alive = true, timer, controller;
      const tick = async () => {
        controller = new AbortController();
        try {const value = await api(`v2/runs?owner=${encodeURIComponent(owner)}`, undefined, controller.signal);
          if (alive) {setData(value); setError('');}}
        catch (e) {if (alive) setError(e.message);}
        if (alive) timer = setTimeout(tick, 2500);
      };
      tick(); return () => {alive = false; clearTimeout(timer); controller?.abort();};
    }, [owner]);
    const runs = (data?.runs ?? []).filter(run => run.owner === owner && (run.workflowId || run.workflowName));
    const selected = runs.find(run => run.id === runId) ?? runs[0];
    const goalPanel = selected?.goal && h('div', {className: 'dsho-record-toolbar'},
      h('details', {className: 'dsho-monitor-goal'},
        h('summary', null, h('span', null, '任务目标：' + String(selected.goal).replace(/\s+/g, ' ').trim())),
        h(ProcessValue, {value: selected.goal})));
    return h('div', {className: 'dsho-records'}, h('style', null, v2Css + experienceCss + macosCss),
      h('div', {className: 'dsho-records-content'},
      selected && h('div', {className: 'dsho-record-toolbar'},
        h('details', {className: 'dsho-record-picker',
          onKeyDown: event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }},
          h('summary', {'aria-label': '选择工作流运行记录', onClick: event => {
            event.preventDefault();
            const picker = event.currentTarget.parentElement;
            picker.open = !picker.open;
          }}, `第 ${runs.length - runs.indexOf(selected)} 次工作流`),
          h('div', {className: 'dsho-record-picker-options', role: 'group', 'aria-label': '工作流运行记录'},
            runs.map((run, index) => h('button', {key: run.id, type: 'button',
              'aria-current': run.id === selected.id ? 'true' : undefined,
              onClick: event => {
                const picker = event.currentTarget.closest('details');
                picker.open = false;
                picker.querySelector('summary')?.focus();
                setRunId(run.id);
              }}, `第 ${runs.length - index} 次工作流`))))),
      error && h('p', {className: 'dsho-v2error', role: 'alert'}, error),
      selected ? h(RunDetail, {key: `${owner}:${selected.id}`, id: selected.id, owner, goalPanel}) :
        h('div', {className: 'dsho-records-empty'}, h('h3', null, '当前会话还没有工作流运行'),
          h('p', {className: 'dsho-muted'}, '在新会话中选择「多 Agent 编排」模式，选定工作流后发送第一条消息即可启动；阶段与成果会记录在这里。'))));
  }
  function WorkflowEntry({sessionId, useSessions, openRecords, wakeRecords}) {
    const preset = useSessions(state => state.byId[sessionId]?.projectionValues?.agentPreset);
    const enabled = typeof preset === 'string' && preset.startsWith('orchestrator');
    const [entry, setEntry] = useState(null), [error, setError] = useState('');
    const [pollError,setPollError] = useState('');
    const [busy, setBusy] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const trigger = React.useRef(null);
    const menu = React.useRef(null);
    useEffect(() => {
      if (expanded) (menu.current?.querySelector('[aria-current="true"]:enabled') ?? menu.current?.querySelector('button:enabled'))?.focus();
    }, [expanded]);
    useEffect(() => {
      if (entry?.runId && ['running', 'paused', 'blocked'].includes(entry.status)) wakeRecords?.(entry.runId);
    }, [entry?.runId, entry?.status, wakeRecords]);
    useEffect(() => {
      if (!enabled) return;
      let alive = true, timer, controller;
      const tick = async () => {
        controller = new AbortController();
        try {
          const next = await api(`v2/session-entry?owner=${encodeURIComponent(sessionId)}`, undefined, controller.signal);
          if (alive) {setEntry(next);setPollError('');}
        } catch (e) {if (alive) setPollError(e.message);}
        if (alive) timer = setTimeout(tick, 2000);
      };
      tick(); return () => {alive = false; clearTimeout(timer); controller?.abort();};
    }, [enabled, sessionId]);
    const closeMenu = () => {setExpanded(false); trigger.current?.focus();};
    const select = async workflowId => {
      closeMenu();
      if (workflowId === entry?.workflowId) return;
      setBusy(true); setError('');
      try {setEntry(await api('v2/session-entry/select', {owner: sessionId, workflowId}));}
      catch (e) {setError(e.message);} finally {setBusy(false);}
    };
    if (!enabled) return null;
    const workflows = entry?.workflows ?? [], current = workflows.find(item => item.id === entry?.workflowId);
    const canSelect = Boolean(entry && !busy && !entry.locked && workflows.some(item => item.status !== 'draft'));
    const handleMenuKey = event => {
      if (event.key === 'Escape') {event.preventDefault(); closeMenu(); return;}
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const options = [...(menu.current?.querySelectorAll('button:enabled') ?? [])];
      if (!options.length) return;
      event.preventDefault();
      const active = options.indexOf(event.target);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
        : (active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options[next].focus();
    };
    return h('div', {className: 'dsho-workflow-entry'},
      h('style', null, `
        .dsho-workflow-entry{width:100%;min-width:0;padding:4px 0;font-size:12px}
        .dsho-workflow-picker{position:relative;width:min(240px,100%);margin-inline:auto}
        .dsho-workflow-trigger,.dsho-workflow-menu{box-sizing:border-box;width:100%;color:var(--dsw-alias-label-primary,inherit);background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,#8885);border-radius:var(--dsw-radius-md,10px)}
        .dsho-workflow-trigger{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:42px;padding:8px 12px;font:inherit;font-size:14px;text-align:start;cursor:pointer}
        .dsho-workflow-trigger span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .dsho-workflow-trigger svg{flex:none}
        .dsho-workflow-trigger[aria-expanded=true] svg{transform:rotate(180deg)}
        .dsho-workflow-trigger:disabled,.dsho-workflow-menu button:disabled{opacity:.55;cursor:default}
        .dsho-workflow-menu{position:absolute;inset-block-start:calc(100% + 6px);inset-inline:0;z-index:10;max-height:min(240px,32vh);overflow:auto;padding:4px;box-shadow:0 8px 20px #0002}
        .dsho-workflow-menu button{display:block;width:100%;padding:8px;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:inherit;font:inherit;font-size:13px;text-align:start;overflow-wrap:anywhere;cursor:pointer}
        .dsho-workflow-menu button:enabled:hover,.dsho-workflow-menu button[aria-current=true]{background:color-mix(in srgb,currentColor 8%,transparent)}
        .dsho-workflow-trigger:focus-visible,.dsho-workflow-menu button:focus-visible{outline:2px solid var(--dsw-alias-label-primary,currentColor);outline-offset:-2px}
        .dsho-workflow-entry-error{text-align:center;color:var(--dsw-alias-label-danger,#c4543d)}
        body[data-dsh-claude-style][data-dsh-claude-home-layout=studio] [data-dsh-claude-part~=composer-hero]:has(.dsho-workflow-entry) .dsh-claude-home-panel{display:none}
        body[data-dsh-claude-style][data-dsh-claude-home-layout=studio] [data-dsh-claude-part~=composer-hero]:has(.dsho-workflow-entry)>[data-dsh-claude-part~=hero-workspace-row]{margin-top:0}
        body[data-dsh-claude-style][data-dsh-claude-home-layout=studio] [data-dsh-claude-part~=composer-hero]>[data-slot="conversation.input.dock"]>.dsho-workflow-entry{width:100%;margin:auto}
        @media (min-height: 480px){
          body[data-dsh-claude-style][data-dsh-claude-home-layout=studio] [data-dsh-claude-part~=composer-hero]:has(.dsho-workflow-entry){position:relative}
          body[data-dsh-claude-style][data-dsh-claude-home-layout=studio] [data-dsh-claude-part~=composer-hero]:has(.dsho-workflow-entry)>[data-dsh-claude-part~=hero-workspace-row]{margin-top:auto}
          body[data-dsh-claude-style][data-dsh-claude-home-layout=studio] [data-dsh-claude-part~=composer-hero]>[data-slot="conversation.input.dock"]>.dsho-workflow-entry{position:absolute;inset-block-start:50%;inset-inline:0;transform:translateY(-50%)}
        }
      `),
      entry?.runId && openRecords
        ? h('button', {type: 'button', style: previewButtonStyle, onClick: () => openRecords(entry.runId)}, '打开高级 AI 记录')
        : h('div', {className: 'dsho-workflow-picker', onKeyDown: handleMenuKey,
        onBlur: event => {if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);}},
        h('button', {ref: trigger, type: 'button', className: 'dsho-workflow-trigger', 'aria-label': '本会话工作流',
          'aria-expanded': expanded && canSelect, disabled: !canSelect,
          onClick: () => setExpanded(value => !value)},
          h('span', null, current?.name ?? (entry?.workflowId ? '已删除的流程' : !entry ? '正在读取工作流…' : workflows.length ? '选择已有工作流' : '暂无可用工作流')),
          h('svg', {viewBox: '0 0 1024 1024', width: 12, height: 12, fill: 'currentColor', 'aria-hidden': true},
            h('path', {d: 'M558.3051283 756.48113778c-13.66789689 13.66789689-32.21579852 26.36003555-49.78915555 22.45457541-17.57214341 2.9284883-34.16852859-10.73940859-47.83521186-22.45457541L37.96870637 331.81635319c-21.47760355-21.47638992-21.47760355-56.62189037 0-78.09949393s56.62189037-21.47638992 78.0982803 0l393.42595793 404.16415289 394.40171615-404.16293926c21.47638992-21.47760355 56.62189037-21.47760355 78.09828028 0s21.47760355 56.62189037 0 78.0982803L558.3051283 756.48113778z'}))),
        expanded && canSelect && h('div', {ref: menu, className: 'dsho-workflow-menu', role: 'group', 'aria-label': '可选工作流'},
          workflows.map(item => h('button', {key: item.id, type: 'button', disabled: item.status === 'draft',
            'aria-current': item.id === entry.workflowId ? 'true' : undefined, onClick: () => select(item.id)},
          `${item.name}${item.status === 'draft' ? '（待完善）' : ''}`)))),
      (error || entry?.error || pollError) && h('p', {role: 'alert', className: 'dsho-workflow-entry-error'}, error || entry?.error || pollError));
  }
  function SettingsPanel() {
    return h('div', {className: 'dsho-settings-host'},
      h('header', {className: 'dsho-settings-heading'}, h('h2', null, '多 Agent 编排')),
      h(V2Pane));
  }
  const designResultStyle = {
    font: 'inherit', color: 'var(--dsw-alias-label-secondary, inherit)',
    margin: '2px 6px', padding: '4px 8px',
  };
  const previewButtonStyle = {
    ...designResultStyle, cursor: 'pointer',
    display: 'block', marginInline: 'auto',
    border: '1px solid var(--dsw-alias-border-l2, #8885)',
    borderRadius: 'var(--dsw-radius-sm, 6px)',
    background: 'var(--dsw-alias-bg-layer-1, transparent)',
  };
  function PreviewNodeDetails({sessionId, node, revision}) {
    const [identities, setIdentities] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => {
      const controller = new AbortController();
      const query = new URLSearchParams({owner: sessionId, node: node.id});
      api(`v2/conversation-design?${query}`, undefined, controller.signal).then(value => {
        if (!controller.signal.aborted) setIdentities(value.identities);
      }).catch(e => {if (!controller.signal.aborted) setError(e.message);});
      return () => controller.abort();
    }, [sessionId, node.id, revision]);
    const roles = (node.identities ?? []).map(binding => ({
      id: binding.identityId, role: '负责身份', duties: binding.duties, access: binding.access,
    }));
    if (node.coordinatorIdentityId) roles.push({id: node.coordinatorIdentityId, role: '分工身份', access: 'read'});
    if (node.summaryIdentityId) roles.push({id: node.summaryIdentityId, role: '汇总身份', access: 'read'});
    const textStyle = {whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'};
    return h('section', {'aria-label': '环节详情'},
      node.type === 'stage' && h('section', null,
        h('h5', null, '环节提示词'),
        [['输入要求', node.requirements?.input], ['输出要求', node.requirements?.output], ['完成条件', node.requirements?.completion]]
          .map(([label, value]) => h('p', {key: label, style: textStyle}, h('strong', null, label), '　', value || '无额外要求')),
        node.contract?.acceptance?.length > 0 && h('section', null, h('h5', null, '验收要求'),
          h('ul', null, node.contract.acceptance.map(item => h('li', {key: item}, item))))),
      roles.length > 0 && h('section', null,
        h('h5', null, '身份提示词'),
        !identities && h('p', {role: 'status'}, error || '正在读取身份提示词…'),
        roles.map(({id, role, duties, access}) => {
          const identity = identities?.find(item => item.id === id);
          return h('div', {key: `${role}:${id}`},
            h('strong', null, `${role} · ${identity?.name || id}`),
            h('span', {className: 'dsho-access-badge', 'data-access': access === 'write' ? 'write' : 'read'},
              stageAccessLabels[access === 'write' ? 'write' : 'read']),
            duties && h('p', {style: textStyle}, duties),
            identity?.responsibility && h('p', {style: textStyle}, identity.responsibility),
            identities && h('p', {style: textStyle}, identity ? identity.prompt || '未配置身份提示词' : '身份不存在'));
        })));
  }
  function ConversationDesign({sessionId, widenPreview}) {
    const [draft, setDraft] = useState(null), [error, setError] = useState('');
    const [identities, setIdentities] = useState([]);
    const [selected, select] = useState('');
    const previewRef = React.useRef(null);
    const canvasViewport = React.useRef(null);
    const [viewport, setViewport] = useState(null);
    const [manualZoom, setManualZoom] = useState(null);
    const hasDraft = Boolean(draft);
    useEffect(() => {
      const element = canvasViewport.current;
      if (!element) return;
      const measure = () => setViewport(current => {
        const width = element.clientWidth, height = element.clientHeight;
        return current?.width === width && current.height === height ? current : {width, height};
      });
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }, [hasDraft]);
    useEffect(() => {
      const controller = new AbortController();
      let timer;
      let revision = '';
      let identityKey = '';
      const poll = async () => {
        try {
          if (!document.hidden) {
            const query = new URLSearchParams({owner: sessionId, revision});
            const value = await api(`v2/conversation-design?${query}`, undefined, controller.signal);
            if (controller.signal.aborted) return;
            if ('draft' in value) {
              revision = value.draft?.revision ?? '';
              setDraft(value.draft);
            }
            const nextIdentityKey = JSON.stringify(value.identities);
            if (nextIdentityKey !== identityKey) {
              identityKey = nextIdentityKey;
              setIdentities(value.identities);
            }
            setError('');
          }
        } catch (e) {if (!controller.signal.aborted) setError(e.message);}
        if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
      };
      poll();
      return () => {controller.abort(); clearTimeout(timer);};
    }, [sessionId]);
    if (!draft) return h('p', {role: 'status'}, error || '正在读取工作流预览…');
    const nodeWidth = 280, nodeHeight = 110;
    const workflow = layoutWorkflow(structuredClone(draft.workflow));
    const nodes = new Map(workflow.nodes.map(node => [node.id, node]));
    const {edgePath, edgeMidpoint, edgeLabel} = workflowEdgeRouting(workflow, nodeWidth, nodeHeight, id => nodes.get(id));
    const paths = workflow.edges.map(edgePath);
    // 路由输出绝对坐标，控制点也纳入画布边界，给回环和绕行留出空间。
    const routeX = [], routeY = [];
    for (const path of paths) {
      const coordinates = path.match(/-?\d+(?:\.\d+)?/g) ?? [];
      for (let index = 0; index < coordinates.length; index += 2) {
        routeX.push(Number(coordinates[index]));
        routeY.push(Number(coordinates[index + 1]));
      }
    }
    const left = workflow.nodes.length ? Math.min(...routeX, ...workflow.nodes.map(node => node.x)) - 24 : 0;
    const right = workflow.nodes.length ? Math.max(...routeX, ...workflow.nodes.map(node => node.x + nodeWidth)) + 24 : nodeWidth + 48;
    const top = Math.min(0, ...routeY.map(y => y - 24));
    const width = right - left;
    const height = Math.max(140, ...routeY.map(y => y + 24), ...workflow.nodes.map(node => node.y + nodeHeight + 24)) - top;
    const fitZoom = viewport?.width && viewport.height ? Math.min(1, viewport.width / width, viewport.height / height) : 1;
    const zoom = manualZoom ?? fitZoom;
    const minZoom = Math.min(.05, fitZoom);
    const changeZoom = value => setManualZoom(Math.max(minZoom, Math.min(2.5, value)));
    const detail = nodes.get(selected);
    const previous = new Map(draft.previous?.nodes.map(node => [node.id, JSON.stringify(node)]));
    const changed = node => draft.previous && previous.get(node.id) !== JSON.stringify(draft.workflow.nodes.find(item => item.id === node.id));
    const previousEdges = new Map(draft.previous?.edges.map(edge => [edge.id, JSON.stringify(edge)]));
    return h('section', {ref: previewRef, className: 'dsho-v2 dsho-workflow-preview'},
      h('style', null, v2Css + workspaceCss + experienceCss + macosCss),
      h('h3', null, workflow.name, draft.published ? ' · 已发布' : ' · 工作流草稿'),
      workflow.logic && h('details', {className: 'dsho-preview-logic'}, h('summary', null, '流程逻辑'),
        h('p', null, workflow.logic)),
      h('div', {style: {display: 'grid', flex: 1, minHeight: 0, gap: detail ? 12 : 0,
        gridTemplateColumns: detail ? 'minmax(0, 1fr) min(46%, 320px)' : 'minmax(0, 1fr)'}},
      h('div', {className: 'dsho-preview-canvas'},
      h('div', {ref: canvasViewport, style: {overflow: 'auto', flex: 1, minHeight: 0}},
        h('svg', {className: 'dsho-flow-svg', width: width * zoom, height: height * zoom,
          style: {position: 'static', display: 'block', width: width * zoom, height: height * zoom, marginInline: 'auto'},
          viewBox: `${left} ${top} ${width} ${height}`, 'aria-label': '工作流画布'},
          h('defs', null, h('marker', {id: 'dsho-design-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5,
            markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse'}, h('path', {d: 'M 0 0 L 10 5 L 0 10 z', fill: '#8993a3'}))),
          workflow.edges.map((edge, index) => h(FlowEdge, {key: edge.id, edge, path: paths[index],
            midpoint: edgeMidpoint(edge), label: edgeLabel(edge), from: nodes.get(edge.from), to: nodes.get(edge.to),
            markerId: 'dsho-design-arrow', changed: draft.previous && previousEdges.get(edge.id) !== JSON.stringify(edge)})),
          workflow.nodes.map(node => h(FlowSvgNode, {key: node.id, node, identities, width: nodeWidth, height: nodeHeight,
            selected: node.id === selected || changed(node), caption: node.type === 'join' ? '等待上游环节完成' : '', onSelect: () => {
              if (!detail) {
                widenPreview?.(previewRef.current);
                setManualZoom(null);
              }
              select(node.id);
            }})))),
      h('div', {className: 'dsho-preview-zoom', role: 'group', 'aria-label': '工作流画布缩放'},
        h('button', {type: 'button', style: previewButtonStyle, onClick: () => setManualZoom(null)}, '适应画布'),
        h('button', {type: 'button', style: previewButtonStyle, 'aria-label': '缩小预览', onClick: () => changeZoom(zoom / 1.2)}, '−'),
        h('input', {type: 'range', 'aria-label': '预览缩放比例', min: minZoom, max: 2.5, step: 'any', value: zoom,
          onChange: event => changeZoom(Number(event.target.value))}),
        h('button', {type: 'button', style: previewButtonStyle, 'aria-label': '放大预览', onClick: () => changeZoom(zoom * 1.2)}, '+'),
        h('output', null, `${Math.round(zoom * 100)}%`))),
      detail && h('aside', {'aria-label': '环节详情', className: 'dsho-preview-details'},
        h('header', {className: 'dsho-inspector-head'},
          h('h4', null, detail.title),
          h('button', {type: 'button', className: 'dsho-preview-close', 'aria-label': '关闭环节详情', title: '关闭环节详情',
            onClick: () => {select(''); setManualZoom(null);}},
            h('svg', {viewBox: '0 0 1024 1024', width: 14, height: 14, fill: 'currentColor', 'aria-hidden': true},
              h('path', {d: 'M812.49 862.49c-12.8 0-25.59-4.88-35.36-14.64l-604-604c-19.53-19.53-19.53-51.18 0-70.71 19.53-19.53 51.18-19.53 70.71 0l604 604c19.53 19.53 19.53 51.18 0 70.71-9.76 9.76-22.56 14.64-35.35 14.64z'}),
              h('path', {d: 'M208.49 862.49c-12.8 0-25.59-4.88-35.36-14.64-19.53-19.53-19.53-51.18 0-70.71l604-604c19.53-19.53 51.18-19.53 70.71 0 19.53 19.53 19.53 51.18 0 70.71l-604 604c-9.76 9.76-22.56 14.64-35.35 14.64z'})))),
        h('div', {style: {overflow: 'auto', minHeight: 0}},
          h(PreviewNodeDetails, {key: `${draft.revision}:${detail.id}`, sessionId, node: detail, revision: draft.revision})))),
      (error || (!draft.published && draft.validationError)) && h('p', {role: 'status'}, error || draft.validationError));
  }
  function apply(ctx) {
    const recordsKind = 'dsho-run-records';
    const canOpenRecords = Boolean(ctx.sidebarRightTabs && ctx.sidebarRight);
    const openedRuns = new Map();
    const openRecords = (sessionId, runId) => {
      if (runId) openedRuns.set(sessionId, runId);
      ctx.sidebarRight.openTabIn(sessionId, recordsKind);
    };
    ctx.slots.inject('settings.section', () => ctx.slots.register({name: 'settings.section', id: 'dsh-orchestrator', order: 45, label: () => '多 Agent 编排'}, () => h(SettingsPanel)));
    const previewKind = 'dsho-workflow-preview';
    if (ctx.sidebarRightTabs && ctx.sidebarRight) {
      const openedCalls = new Set();
      ctx.effect(() => ctx.sidebarRightTabs.register({id: previewKind, kind: previewKind, title: () => '工作流预览'}));
      ctx.effect(() => ctx.sidebarRightTabs.register({id: recordsKind, kind: recordsKind, title: () => '高级 AI 记录'}));
      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: recordsKind,
        inject: sessionId => ({recordsOwner: String(sessionId)}),
      }, props => h(AdvancedRecords, {key: props.recordsOwner, owner: props.recordsOwner})));
      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: previewKind,
        inject: sessionId => ({previewSession: String(sessionId), widenPreview: element => {
          const column = element?.closest('[data-rightbar-col]');
          const width = column?.getBoundingClientRect().width;
          // 复用宿主拖动分隔线的尺寸操作，并由宿主限制会话区域的宽度。
          if (width > 0 && width < 720) ctx.get?.('layout')?.panels?.setRightbar?.(Math.min(width + 120, 720));
        }}),
      }, props => h(ConversationDesign, {key: props.previewSession, sessionId: props.previewSession, widenPreview: props.widenPreview})));
      ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
        name: 'tool.call.toolview', key: 'orchestrator_workflow_design',
        inject: sessionId => ({openPreview: () => ctx.sidebarRight.openTabIn(sessionId, previewKind)}),
      }, function WorkflowDesignResult({phase, block, callId, openPreview}) {
        const result = phase === 'result' ? block.content?.find(part => part.type === 'text')?.text : '';
        const preview = phase === 'result' && !block.isError && result === '{"openWorkflowPreview":true}';
        useEffect(() => {
          if (!preview || openedCalls.has(callId) || Date.now() - block.time > 60000) return;
          openedCalls.add(callId);
          openPreview();
        }, [preview, callId, block.time, openPreview]);
        if (phase !== 'result') return h('span', {style: designResultStyle}, '正在处理工作流');
        if (preview) return h('button', {type: 'button', style: previewButtonStyle, onClick: openPreview}, '预览工作流');
        return h('details', {style: designResultStyle},
          h('summary', {style: {cursor: 'pointer'}}, block.isError ? '工作流操作失败' : '工作流操作结果'),
          h('pre', {style: {maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}, result || block.error?.reason));
      }));
    }
    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
      name: 'conversation.input.dock', id: 'workflow-session-entry', order: 20,
      inject: sessionId => canOpenRecords ? {
        openRecords: runId => openRecords(sessionId, runId),
        wakeRecords: runId => {if (openedRuns.get(sessionId) !== runId) openRecords(sessionId, runId);},
      } : {},
    }, props => h(WorkflowEntry, {key: props.sessionId, ...props})));
  }
  return {name: 'local-orchestrator-client', inject: ['slots', 'sidebarRightTabs', 'sidebarRight'], apply};
}});
