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
  marketBoot: () => ipcRenderer.invoke('market-boot'),
  marketInstall: id => ipcRenderer.invoke('market-install', id),
  marketUpdate: id => ipcRenderer.invoke('market-update', id),
  marketUninstall: id => ipcRenderer.invoke('market-uninstall', id),
  marketCancel: id => ipcRenderer.invoke('market-cancel', id),
  marketSetSettings: patch => ipcRenderer.invoke('market-set-settings', patch),
  marketTestMirror: url => ipcRenderer.invoke('market-test-mirror', url),
  marketChooseRoot: () => ipcRenderer.invoke('market-choose-plugins-root'),
  marketRefreshCatalog: () => ipcRenderer.invoke('market-refresh-catalog'),
  marketOpenLogs: () => ipcRenderer.invoke('market-open-logs'),
  checkUpdate: opts => ipcRenderer.invoke('update-check', opts),
  downloadUpdate: payload => ipcRenderer.invoke('update-download', payload),
  cancelUpdate: () => ipcRenderer.invoke('update-cancel'),
  installUpdate: filePath => ipcRenderer.invoke('update-install', filePath),
  openReleases: () => ipcRenderer.invoke('update-open-releases'),
  win: action => ipcRenderer.send('win', action),
  onLog: fn => on('log', fn),
  onCandidate: fn => on('probe:candidate', fn),
  onLaunchStage: fn => on('launch:stage', fn),
  onVisibility: fn => on('visibility', fn),
  onWinState: fn => on('win-state', fn),
  onMarketEvent: fn => on('market:event', fn),
  onUpdateProgress: fn => on('update:progress', fn),
  onUpdateFound: fn => on('update:found', fn),
  onCompanionStatus: fn => on('companion:status', fn),
  onCompanionSound: fn => on('companion:sound', fn),
});
