const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, fn) => {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('launcher', {
  boot: () => ipcRenderer.invoke('boot'),
  probe: () => ipcRenderer.invoke('probe'),
  diagnoseNetwork: () => ipcRenderer.invoke('diagnose-network'),
  launch: payload => ipcRenderer.invoke('launch', payload),
  quitInstances: pids => ipcRenderer.invoke('quit-instances', pids),
  chooseTarget: () => ipcRenderer.invoke('choose-target'),
  chooseCli: () => ipcRenderer.invoke('choose-cli'),
  status: () => ipcRenderer.invoke('status'),
  chooseWorkDir: () => ipcRenderer.invoke('choose-work-dir'),
  clearWorkDir: () => ipcRenderer.invoke('clear-work-dir'),
  setAskWorkDir: on => ipcRenderer.invoke('set-ask-work-dir', on),
  openTerminal: type => ipcRenderer.invoke('open-terminal', { type }),
  getProxyCommands: () => ipcRenderer.invoke('get-proxy-commands'),
  setProxy: url => ipcRenderer.invoke('set-proxy', url),
  setPreflight: on => ipcRenderer.invoke('set-preflight', on),
  setLaunchArgs: patch => ipcRenderer.invoke('set-launch-args', patch),
  setCompanionConfig: patch => ipcRenderer.invoke('set-companion-config', patch),
  openExternal: url => ipcRenderer.invoke('open-external', url),
  win: action => ipcRenderer.send('win', action),
  onLog: fn => on('log', fn),
  onCandidate: fn => on('probe:candidate', fn),
  onLaunchStage: fn => on('launch:stage', fn),
  onVisibility: fn => on('visibility', fn),
  onWinState: fn => on('win-state', fn),
  onCompanionStatus: fn => on('companion:status', fn),
  onCompanionSound: fn => on('companion:sound', fn),
});
