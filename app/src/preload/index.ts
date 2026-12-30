import { contextBridge, ipcRenderer } from 'electron'
import type { NvFrame, ResenhaApi, ShortcutAction, ShortcutId, UpdateState } from './api'

/** O que cada aviso do sistema faz ao ser clicado, pela etiqueta (sem etiqueta, uma só dele). */
const noticeClicks = new Map<string, () => void>()
let noticeSeq = 0
ipcRenderer.on('notify:click', (_event, tag: string) => {
  const click = noticeClicks.get(tag)
  noticeClicks.delete(tag)
  click?.()
})

const api: ResenhaApi = {
  onWindowVisible: (callback) => {
    ipcRenderer.on('window:visible', (_event, visible) => callback(visible))
  },
  nvenc: {
    open: (options) => ipcRenderer.invoke('nvenc:open', options),
    control: (id, msg) => ipcRenderer.send('nvenc:control', id, msg),
    stop: (id) => ipcRenderer.send('nvenc:stop', id),
    subscribe: (id, callback) => {
      const receive = (_: Electron.IpcRendererEvent, source: number, data: NvFrame | null) => {
        if (id !== source) return
        try {
          callback(data)
        } finally {
          if (data) ipcRenderer.send('nvenc:control', id, 'ack')
        }
      }
      ipcRenderer.on('nvenc:frame', receive)
      return () => { ipcRenderer.removeListener('nvenc:frame', receive) }
    },
  },
  platform: () => ipcRenderer.invoke('platform:info'),
  session: {
    get: () => ipcRenderer.invoke('session:get'),
    set: (session) => ipcRenderer.invoke('session:set', session),
  },
  share: {
    sources: () => ipcRenderer.invoke('share:sources'),
    select: (choice) => ipcRenderer.invoke('share:select', choice),
  },
  ink: {
    monitors: () => ipcRenderer.invoke('ink:monitors'),
    start: (connector) => ipcRenderer.invoke('ink:start', connector),
    event: (event) => ipcRenderer.send('ink:event', event),
    stop: () => ipcRenderer.send('ink:stop'),
    onClosed: (callback) => {
      ipcRenderer.on('ink:closed', () => callback())
    },
  },
  screenAudio: {
    apps: () => ipcRenderer.invoke('screen-audio:apps'),
    start: (options) => ipcRenderer.invoke('screen-audio:start', options),
    unmute: () => ipcRenderer.invoke('screen-audio:unmute'),
    stop: () => ipcRenderer.invoke('screen-audio:stop'),
    onUnavailable: (callback) => {
      ipcRenderer.on('screen-audio:unavailable', () => callback())
    },
  },
  licenses: () => ipcRenderer.invoke('licenses:get'),
  spotify: {
    status: () => ipcRenderer.invoke('spotify:status'),
    connect: (clientId) => ipcRenderer.invoke('spotify:connect', clientId),
    disconnect: () => ipcRenderer.invoke('spotify:disconnect'),
    install: () => ipcRenderer.invoke('spotify:install'),
    start: () => ipcRenderer.invoke('spotify:start'),
    stop: () => ipcRenderer.invoke('spotify:stop'),
    request: (op) => ipcRenderer.invoke('spotify:request', op),
    want: (bytes) => ipcRenderer.send('spotify:want', bytes),
    flush: () => ipcRenderer.send('spotify:flush'),
    onPcm: (callback) => {
      ipcRenderer.on('spotify:pcm', (_event, chunk: Uint8Array) => callback(chunk))
    },
    onStopped: (callback) => {
      ipcRenderer.on('spotify:stopped', (_event, error) => callback(error))
    },
    onBrowser: (callback) => {
      ipcRenderer.on('spotify:browser', (_event, url: string | null) => callback(typeof url === 'string' ? url : null))
    },
  },
  attention: () => ipcRenderer.send('attention'),
  showWindow: () => ipcRenderer.send('show-window'),
  notify: (title, options, onclick) => {
    const tag = options.tag ?? `aviso-${++noticeSeq}`
    if (onclick) noticeClicks.set(tag, onclick)
    else noticeClicks.delete(tag)
    ipcRenderer.send('notify', tag, title, options.body)
  },
  dismissNotification: (tag) => {
    noticeClicks.delete(tag)
    ipcRenderer.send('notify:close', tag)
  },
  pendingInvite: () => ipcRenderer.invoke('invite:pending'),
  onInvite: (callback) => {
    ipcRenderer.on('invite', (_event, code: string) => callback(code))
  },
  turnstile: (server) => ipcRenderer.invoke('turnstile:verify', server),
  download: (url) => ipcRenderer.send('download', url),
  setLocale: (locale) => ipcRenderer.send('locale', locale),
  desktop: {
    get: () => ipcRenderer.invoke('desktop:get'),
    set: (patch) => ipcRenderer.invoke('desktop:set', patch),
    failed: () => ipcRenderer.invoke('desktop:failed'),
    onFailed: (callback) => {
      ipcRenderer.on('shortcuts:failed', (_event, failed: unknown) => callback(Array.isArray(failed) ? (failed as ShortcutId[]) : []))
    },
  },
  callState: (state) => ipcRenderer.send('call-state', state),
  unread: (count) => ipcRenderer.send('unread', count),
  onAction: (callback) => {
    ipcRenderer.on('action', (_event, action: ShortcutAction) => callback(action))
  },
  onPushToTalk: (callback) => {
    ipcRenderer.on('ptt', (_event, down: unknown) => callback(down === true))
  },
  systemIdle: () => ipcRenderer.invoke('idle:seconds'),
  onResume: (callback) => {
    ipcRenderer.on('resume', () => callback())
  },
  update: {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: (rejoin) => ipcRenderer.invoke('update:install', rejoin),
    takeRejoin: () => ipcRenderer.invoke('update:take-rejoin'),
    onState: (callback) => {
      ipcRenderer.on('update:state', (_event, state: UpdateState) => callback(state))
    },
  },
}

contextBridge.exposeInMainWorld('resenha', api)
