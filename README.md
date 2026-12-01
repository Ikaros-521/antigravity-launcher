# Antigravity Launcher · 反重力代理启动器

给 Google Antigravity 桌面客户端用的**进程级代理启动器**。它不接管整机网络，只在启动 Antigravity 的那一刻把代理信息塞进它的进程树。

A process-local proxy launcher for the Google Antigravity desktop client. It gives Antigravity and its child processes their own proxy environment instead of putting the whole machine behind TUN.

支持 Windows / macOS / Linux。不开 TUN，不改系统代理，不需要管理员权限。

## 下载 / Download

**安装包请到 [Releases](https://github.com/Ikaros-521/antigravity-launcher/releases) 页面下载**，每次打 tag 由 GitHub Actions 自动构建并上传三平台产物。以 v1.0.0 为例（文件名里的空格会被转成 `.`）：

| 平台 | 文件 | 说明 |
|---|---|---|
| Windows | `Antigravity.Launcher-Setup-1.0.0-win-x64.exe` | NSIS 安装器，可选安装目录 |
| Windows | `Antigravity.Launcher-1.0.0-win-x64.exe` | 免安装 portable 单文件 |
| macOS | `Antigravity.Launcher-1.0.0-mac-arm64.dmg` | Apple Silicon；另有同名 `.zip` |
| macOS | `Antigravity.Launcher-1.0.0-mac-x64.dmg` | Intel；另有同名 `.zip` |
| Linux | `Antigravity.Launcher-1.0.0-linux-x86_64.AppImage` | x86_64 AppImage |
| Linux | `Antigravity.Launcher-1.0.0-linux-arm64.AppImage` | arm64 AppImage |
| Linux | `Antigravity.Launcher-1.0.0-linux-amd64.deb` / `linux-arm64.deb` | deb 包 |

Release 里那几个 `latest*.yml` 是 electron-builder 的自动更新元数据，不是给手动下载的，忽略即可。

Please download installers from the Releases page. macOS builds are **not signed or notarised** — see [macOS 放行](#macos-放行--gatekeeper).

## 为什么需要它

Antigravity 不是一整个进程。真正发请求的是 `resources/bin/language_server`（Go 写的），OAuth、`loadCodeAssist`、`fetchAvailableModels`、模型流式输出全部走它。

问题在于这三套网络栈找代理的方式互不相通：

| 层 | 怎么找代理 |
|---|---|
| Electron / Chromium | 读操作系统的"系统代理"设置 |
| Go `net/http` | **只读环境变量**，读不到注册表 |
| Node 核心 `https` | 两者都不读 |

所以"我系统代理明明开了，反重力还是连不上"是必然结果：Go 那一层压根不看注册表，于是直连，于是 DNS 污染和 TLS 重置。典型日志是 `getaddrinfo ENOTFOUND daily-cloudcode-pa.googleapis.com` 和 `Client network socket disconnected before secure TLS connection was established`。

环境变量只能在**创建进程时**继承，无法事后注入正在运行的进程。这就是为什么必须由本工具来启动 Antigravity，也为什么必须先退干净旧实例。

## 它做什么

1. **定位客户端** — 扫描各平台常见安装目录，并用同目录下的 `resources/bin/language_server` 二次确认，避免认错同名程序。macOS 会读 `Info.plist` 的 `CFBundleExecutable` 拿到真实内层二进制。找不到就手动指定，结果会记住。
2. **验证代理** — 先读系统代理（Windows 注册表 / macOS `scutil --proxy` / Linux `gsettings` + 环境变量），再扫常见本地端口。每个候选都要通过**真实握手**：同时尝试 HTTP CONNECT 和 SOCKS5，对 `accounts.google.com` 和 `daily-cloudcode-pa.googleapis.com` 两个目标分别验证，据此判定 `http` / `socks5` / `mixed` / `dead`。端口能连上不等于它是可用代理，这里不靠猜。域名交给代理解析，因为本机 DNS 正是被污染的一环。
3. **检查残留实例 / 显示启动状态** — CH03 实时反映目标是否在运行。经本工具启动的桌面端显示「已启动」，关掉启动器再打开也认得（记下 PID，并核对进程的真实启动时间，因为 Windows 会复用 PID）；不是经本工具启动的实例亮红并给出终止按钮，不会假装启动成功。实例退出后自动回到「未启动」。CLI tab 只把运行中的 agy 进程数当作信息显示，不阻塞启动。
4. **前置校验（默认开启，可关闭）** — 启动前在同一代理上真实请求一次 `https://www.google.com/generate_204`（TLS 证书校验原样保留）。握手成功只证明本地代理"接受了请求"，不保证它真的能通到 Google——节点失效、订阅过期时照样能骗过握手探测。校验失败自动重试一次，仍不通就取消启动并说明原因；用启动条右侧的「校验」开关关闭。
5. **启动** — 注入 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 及小写变体，附带 `--proxy-server` 把 Chromium 层也钉在同一端点，然后拉起进程。界面下方会预览将要写入的完整变量表。
6. **自定义启动参数（仅桌面端）** — 「INJECTION MAP」区下半段的「LAUNCH ARGS」里可以直接追加任意 Chromium/Electron 开关（支持引号包裹含空格的值），写入后即记住，并与代理参数一起在只读预览里展示最终生效的完整命令行；重复的开关以后写的为准，想覆盖内置代理参数也可以。
7. **CDP 调试开关** — 勾选后启动时会追加 `--remote-debugging-port=0 --remote-debugging-address=127.0.0.1`：端口 0 让 Chromium 自选空闲端口，并把结果写到 `%APPDATA%\Antigravity\DevToolsActivePort`（其余平台在各自用户数据目录），[agy-capsule](https://github.com/lingmoe404/agy-capsule) 这类靠 CDP 往界面里注入 UI 的插件读到该文件即可连上。默认关闭。
8. **工作目录（CH04）** — CLI 终端与快捷终端默认在用户目录（如 `C:\Users\<你>`）打开；在 CH04 点「选择目录」可指定并记住一个默认目录，「恢复默认」回到用户目录。开启「启动时选择」后，每次点启动 CLI 都会先弹出目录选择框（取消即不启动），选定的目录同时成为新的默认。

以上对**终端 CLI（`agy`）**同样适用：通道区上方的「桌面版 / CLI」切换会加载各自独立的通道状态与启动状态，点启动时会在注入了同一组代理环境变量的终端里直接运行 `agy`（扫描 `%LOCALAPPDATA%\agy\bin` 等常见位置，找不到可手动指定）。两边可以各自启动、同时运行、互不干扰。CLI 是你终端里的交互会话，本工具不托管它的生命周期，也不会把它误判为残留实例。

`NO_PROXY` 固定包含 loopback。这不是可选项：Antigravity 的 UI 由本地 Go 服务在 `127.0.0.1` 提供，OAuth 回调也监听 localhost，代理接管回环地址会直接白屏。

## 使用

到 [Releases](https://github.com/Ikaros-521/antigravity-launcher/releases) 下载对应平台的安装包，装好直接运行即可，不需要装 Node。

打开后自动完成探测，三条通道全绿即可点底部启动条。代理端口非典型时用「手动指定」填 `http://127.0.0.1:12345` 或 `socks5://127.0.0.1:12345`。启动条右侧的「校验」开关控制启动前的 Google 可达性检查（默认开启，选择会记住）。通道区上方的「桌面版 / CLI」切换决定启动目标，每次打开都停在桌面版，两边通道状态与启动状态相互独立。

需要给 Antigravity 传额外启动参数（比如让 agy-capsule 之类的 CDP 插件连上），打开「LAUNCH ARGS」区：勾选「CDP 调试」一键追加 `--remote-debugging-port=0`，或在输入框里写任意参数后点「写入」，下方会实时预览最终生效的完整命令行。这些设置只影响桌面端，改动立即保存。

CLI 终端默认在用户目录打开；在 CH04「工作目录」卡里点「选择目录」可改成一个固定目录（结果会记住），或开启「启动时选择」改为每次启动前弹框选目录。这个目录同时也是「INJECTION MAP」上方快捷终端按钮的打开位置。

macOS 首次打开需要手动放行一次，见 [Gatekeeper](#macos-放行--gatekeeper)。

想跑源码：

```bash
npm install
npm start
```

## 界面

- **主题** — 自动（跟随系统）/ 浅色 / 深色三态，右上角切换，默认自动。
- **语言** — 中 / EN 切换，默认中文。日志按 key 存储，切换语言时历史日志会一并重译，不会留下中英混杂。
- **窗口** — 无边框自绘标题栏。顶部可拖拽移动，四边与四角可拉伸，右上角提供最小化 / 最大化还原 / 全屏 / 关闭；`F11` 切全屏，双击标题栏最大化。macOS 保留系统红绿灯按钮。
- **开销** — 窗口最小化或隐藏时暂停全部动画（环境光斑、隧道脉冲、扫光、状态灯呼吸）并停止聚光灯跟踪；恢复可见即继续。

两项偏好都存在本地，不影响 Antigravity 本身。

## 打包

日常使用不需要本地打包，直接去 [Releases](https://github.com/Ikaros-521/antigravity-launcher/releases) 拿安装包。推 `v*` 标签会触发 `.github/workflows/release.yml`，在三个 runner 上分别构建并汇总成一个 Release。

自己构建：

```bash
npm run dist:win      # NSIS + portable
npm run dist:linux    # AppImage + deb
npm run dist:mac      # dmg + zip
```

**mac 包必须在 macOS 上打。** Electron 不支持跨平台产出 mac 产物，所以由 CI 的 macos runner 负责。

图标：`build/icon.ico`（16–256 多尺寸，未压缩 32bpp DIB 条目——`makensis` 不接受 PNG 压缩条目）、`build/icon.png`（1024，圆角外透明）、`build/icon_<size>.png` 各尺寸，源图在 `build/source/icon-source.png`。改动源图后重新生成：

```bash
npm run icons
```

### macOS 放行 · Gatekeeper

本项目未做代码签名与公证，接收方首次打开会被 Gatekeeper 拦住。三种处理方式：

1. 右键 App 图标 → **打开** → 再点一次「打开」；
2. 终端执行 `xattr -d com.apple.quarantine /Applications/Antigravity\ Launcher.app`；
3. 系统设置 → 隐私与安全性 → 点「仍要打开」。

应用内界面在 macOS 上也会直接显示这段提示。要彻底消除，需要 Apple Developer 账号做签名 + notarization。

## 安全边界

- 只影响被启动的那一棵进程树，退出即消失；
- 不写注册表、不改系统代理、不装虚拟网卡；
- 不关闭任何 TLS 校验或系统安全机制；
- 渲染进程启用 contextIsolation 与 sandbox，主进程与页面之间只暴露固定的 IPC 接口；
- 代理凭证不会出现在界面和日志里（显示为 `***`）。注意带凭证的代理只有环境变量路径有效，`--proxy-server` 无法携带认证信息。

## 说明

进程级注入这个思路来自 [peroperoyui-lab/antigravity-proxy-launcher](https://github.com/peroperoyui-lab/antigravity-proxy-launcher)（MIT）。本仓库是独立的 Electron 图形界面实现，不含该项目的脚本代码，并在探测上做了扩展：真实握手校验取代端口连通性探测、双目标分别验证、macOS/Linux 支持。

## 相关项目推荐 / Related Projects

以下项目同样用于帮助用户顺利登录并使用 Google Antigravity（反重力）：

- **[havenicec/google-qr-sms-helper](https://github.com/havenicec/google-qr-sms-helper)** — Chrome 浏览器扩展（Manifest V3），用于将 Google 账号登录/授权时强制弹出的手机扫码验证一键降级为传统短信验证码，解决登录与使用反重力过程中的验证卡点，建议与本代理启动器搭配使用。

## License

MIT
