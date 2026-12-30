# Antigravity Launcher · 反重力代理启动器

给 Google Antigravity 桌面客户端、**Gemini 桌面应用**与 `agy` CLI 用的**进程级代理启动器**。它不接管整机网络，只在启动目标程序的那一刻把代理信息塞进它的进程树。

A process-local proxy launcher for the Google Antigravity desktop client, the **Gemini desktop app** and the `agy` CLI. It gives the target and its child processes their own proxy environment instead of putting the whole machine behind TUN.

支持 Windows / macOS / Linux。不开 TUN，不改系统代理，不需要管理员权限。唯一的例外是 macOS 上的 Gemini 桌面应用：它每次启动时和约每 50 分钟一次的 token 刷新（登录同理）由内嵌 curl 直连发出，任何进程级代理都够不着，这几步需要 TUN——用 Clash Verge Rev 的话可以让启动器的「守护」开关代劳，见 [Gemini 桌面应用有什么不同](#gemini-桌面应用有什么不同)。

> **升级推荐 / Recommended Upgrade**：想要「代理启动器 + 更多日常开发工具」一体化体验？欢迎使用作者后续推出的 **[Orbit Toolbox (`Ikaros-521/orbit-tools`)](https://github.com/Ikaros-521/orbit-tools)**——已完整内置本启动器全部功能（`Ctrl+Shift+G` 一键呼出），并额外提供 AI 对话、截图悬浮 / OCR、剪贴板历史、JSON 编辑器、编码转换、色彩工坊、备忘录、端口进程管理等十余款可插拔便捷工具。

![Antigravity Launcher 主界面](docs/screenshot.png)

## 下载 / Download

**安装包请到 [Releases](https://github.com/Ikaros-521/antigravity-launcher/releases) 页面下载**，每次打 tag 由 GitHub Actions 自动构建并上传三平台产物。以 v1.5.0 为例（文件名里的空格会被转成 `.`）：

| 平台 | 文件 | 说明 |
|---|---|---|
| Windows | `Antigravity.Launcher-Setup-1.5.0-win-x64.exe` | NSIS 安装器，可选安装目录 |
| Windows | `Antigravity.Launcher-1.5.0-win-x64.exe` | 免安装 portable 单文件 |
| macOS | `Antigravity.Launcher-1.5.0-mac-arm64.dmg` | Apple Silicon（M1/M2/M3/M4 等）；另有同名 `.zip` |
| macOS | `Antigravity.Launcher-1.5.0-mac-x64.dmg` | Intel 芯片；另有同名 `.zip` |
| Linux | `Antigravity.Launcher-1.5.0-linux-x86_64.AppImage` | x86_64 AppImage |
| Linux | `Antigravity.Launcher-1.5.0-linux-arm64.AppImage` | arm64 AppImage |
| Linux | `Antigravity.Launcher-1.5.0-linux-amd64.deb` / `linux-arm64.deb` | deb 包 |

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

### Gemini 桌面应用有什么不同

Gemini 桌面应用不是 Electron 程序：macOS 上是原生 Swift 应用（内嵌 WKWebView），Windows 上是原生外壳套 WebView2，它还自带一份 `agy`。它内部同时有多套网络栈，对代理的态度各不相同。下表是 macOS v1.159.4 上对照进程连接、系统日志和应用自己的诊断日志（`~/Library/Caches/com.google.GeminiMacOS/Logs/diagnostic-*.log`）得出的结果：

| 层 | 怎么找代理 | 本工具能否注入 |
|---|---|---|
| 内嵌 gRPC（登录后的主要通道） | 读 `grpc_proxy` / `https_proxy` / `http_proxy` | ✅ 环境变量 |
| 自带的 `agy`（Go） | 只读环境变量 | ✅ 环境变量 |
| NSURLSession / WKWebView 网页内容 | 只读系统代理 | —（跟随系统代理） |
| Windows 上的 WebView2 界面 | 系统代理，或 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` | ✅ 本工具会写入该变量（`--proxy-server`），**尚未实测** |
| **ArgoLib 内嵌 curl：OAuth 换取 token、token 刷新** | **不读环境变量，也不读系统代理，一律直连** | ❌ |

最后一行是关键。macOS 上 Gemini 的登录流程是：应用起一个本地回环服务接收授权码 → 浏览器完成 Google 登录并回传 → 应用用内嵌 curl 把授权码换成 token。前两步都没问题，第三步直连 `*.googleapis.com:443`，在只开系统代理或只用本工具注入环境变量的机器上会超时（应用日志：`Exchanging authorization code → Remapped curl code 28 → Failed to exchange auth code`），界面退回欢迎页。二进制里有一个由服务端 feature flag（`LaunchBehavior__enable_proxy_resolver`）控制的代理解析器，能读系统代理，但目前并未默认开启，本地也无法覆盖。

更要紧的是 token 刷新走的是同一条路。Gemini **每次启动都会强制刷新一次 access token**（应用日志：`Requesting credential refresh ... refresh_mode=kForce ... reason=init`），所以"登录"并不只是第一次：每一次打开 Gemini 都要重新走一遍这条直连 curl。2026-12-30 在 macOS 上实测：开着 TUN 直接启动 → 刷新成功（`Request ...: 200`，并预约 50 分钟后续期）→ 关闭 TUN 后聊天正常；TUN 关闭状态下启动 → `Refreshing access token → Remapped curl code 28 → Failed to obtain access token`，随后用户状态、配额、工具列表全部超时，聊天窗口只报「出了点问题」——直接启动和从本工具的「Gemini」标签启动结果相同，与注入的环境变量无关。

续期同样如此（已实测）：token 约每 50 分钟续期一次（`Scheduling access token refresh in 49m57s`），走的是同一个直连 curl。2026-12-30 的一次实测：开着 TUN 启动、随后关闭 TUN，50 分钟后续期准时触发（`reason=credential_refresh_timer`），立刻 `Remapped curl code 28 → Failed to refresh access token`，之后每隔约 55 秒重试一次、全部失败。也就是说关闭 TUN 后大约能连续用到当前 token 过期（启动后约 1 小时）：同一次实测里，启动 60 分钟后日志转为 `Failed to obtain access token`、`Punctual OAuth token missing or expired`，需要 token 的请求全部超时，聊天会再次报「出了点问题」。届时开一下 TUN 等它的下一次重试（与启动时那次刷新是同一个请求），或重新走一遍上面的步骤。

结论：**每次启动 Gemini 和之后约每 50 分钟一次的 token 续期都需要 TUN**，本工具注入的环境变量替代不了这两步；其余时间的流量走系统代理。登录后起作用的是系统代理：Gemini 的主要流量（Chromium net、NSURLSession、WKWebView）只跟随 macOS 系统代理，本工具注入的环境变量额外覆盖其中的 gRPC 与内置 `agy`。如果代理客户端没开系统代理、只有本地端口，这些流量会直连，启动器会在探测和启动时给出提示。

**让启动器替你开关 TUN：「守护」。** 用 Clash Verge Rev 的话，不必每小时手动切一次 TUN：「Gemini」标签的启动条上有一个「守护」开关（默认关闭），打开后启动器会盯着 Gemini 的诊断日志，在登录、每次启动的 token 刷新和每 50 分钟的续期开始的瞬间，通过 Clash Verge 的本地控制接口（mihomo external controller）把 TUN 打开，拿到 token 的那一刻再关掉，通常只开几秒。它不修改 Clash Verge 的任何设置——Clash Verge 界面里的 TUN 开关保持关闭，你自己开着的 TUN 也不会被动；退出启动器前若 TUN 正开着，会先关掉再退出。找不到可控制的代理客户端时会在日志里说明；连续 3 次没拿到 token 就停止自动开关，等 Gemini 下次启动再试。其他代理客户端目前不做自动识别。推荐步骤：

1. 用 Clash Verge Rev：在「Gemini」标签的启动条打开「守护」，TUN 由启动器代劳，下面两步可以省略；
2. 否则：代理客户端开启 TUN / 增强模式；
3. 启动 Gemini（本工具的「Gemini」标签或任意方式），等它进入主界面，再关闭 TUN，**保持系统代理开启**，可以连续使用约 1 小时；续期时再开一下 TUN，下次重新打开 Gemini 时重复这一步。

「Gemini」标签在 macOS 上能做的是：定位并以注入代理环境变量的方式拉起 Gemini（让 gRPC 与内置 `agy` 走代理），用「守护」替它开关 TUN，以及识别 `Gemini.app` 自带的 `agy` 供 CLI 标签使用。Windows 版由 WebView2 承载网页登录，理论上环境变量加浏览器参数可以覆盖，等有 Windows 实测结果再更新这一节。Gemini 没有 CDP，所以「CDP 调试」开关、自定义启动参数和 CH05 会话增强对它不生效，只对 Antigravity 桌面端有效。

## 它做什么

1. **定位客户端** — 扫描各平台常见安装目录，并用同目录下的 `resources/bin/language_server` 二次确认，避免认错同名程序。macOS 会读 `Info.plist` 的 `CFBundleExecutable` 拿到真实内层二进制。找不到就手动指定，结果会记住。Gemini 桌面应用单独定位（macOS 校验 bundle id `com.google.GeminiMacOS`，排除各种第三方同名壳；Windows 查 `%LOCALAPPDATA%\Google\Gemini\Gemini.exe`），同样可以手动指定并记住。
2. **验证代理** — 先读系统代理（Windows 注册表 / macOS `scutil --proxy` / Linux `gsettings` + 环境变量），再扫常见本地端口。每个候选都要通过**真实握手**：同时尝试 HTTP CONNECT 和 SOCKS5，对 `accounts.google.com` 和 `daily-cloudcode-pa.googleapis.com` 两个目标分别验证，据此判定 `http` / `socks5` / `mixed` / `dead`。端口能连上不等于它是可用代理，这里不靠猜。域名交给代理解析，因为本机 DNS 正是被污染的一环。
3. **检查残留实例 / 显示启动状态** — CH03 实时反映目标是否在运行。经本工具启动的桌面端显示「已启动」，关掉启动器再打开也认得（记下 PID，并核对进程的真实启动时间，因为 Windows 会复用 PID）；不是经本工具启动的实例亮红并给出终止按钮，不会假装启动成功。实例退出后自动回到「未启动」。CLI tab 只把运行中的 agy 进程数当作信息显示，不阻塞启动。
4. **前置校验（默认开启，可关闭）** — 启动前在同一代理上真实请求一次 `https://www.google.com/generate_204`（TLS 证书校验原样保留）。握手成功只证明本地代理"接受了请求"，不保证它真的能通到 Google——节点失效、订阅过期时照样能骗过握手探测。校验失败自动重试一次，仍不通就取消启动并说明原因；用启动条右侧的「校验」开关关闭。
5. **启动** — 注入 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 及小写变体，附带 `--proxy-server` 把 Chromium 层也钉在同一端点，然后拉起进程。界面下方会预览将要写入的完整变量表。
6. **自定义启动参数（仅 Antigravity 桌面端）** — 「INJECTION MAP」区下半段的「LAUNCH ARGS」里可以直接追加任意 Chromium/Electron 开关（支持引号包裹含空格的值），写入后即记住，并与代理参数一起在只读预览里展示最终生效的完整命令行；重复的开关以后写的为准，想覆盖内置代理参数也可以。Gemini 是原生程序、CLI 在终端里运行，两者都不读 Chromium 开关，只走环境变量注入。
7. **CDP 调试开关（仅 Antigravity 桌面端）** — 勾选后启动时会追加 `--remote-debugging-port=0 --remote-debugging-address=127.0.0.1`：端口 0 让 Chromium 自选空闲端口，并把结果写到 `%APPDATA%\Antigravity\DevToolsActivePort`（其余平台在各自用户数据目录），[agy-capsule](https://github.com/Lumidarin/agy-capsule)、[obsidian-prism](https://github.com/RMvdesi/obsidian-prism) 这类靠 CDP 往界面里注入 UI 的插件读到该文件即可连上。默认关闭。Gemini 桌面应用没有 CDP，这个开关对它不生效。
8. **工作目录（CH04）** — CLI 终端与快捷终端默认在用户目录（如 `C:\Users\<你>`）打开；在 CH04 点「选择目录」可指定并记住一个默认目录，「恢复默认」回到用户目录。开启「启动时选择」后，每次点启动 CLI 都会先弹出目录选择框（取消即不启动），选定的目录同时成为新的默认。
9. **插件市场（可选，不装不影响启动）** — 内置收录 GitHub / B 站社区主流的 Antigravity 插件（加速、界面增强、用量监控、技能包、汉化等），一键安装 / 更新 / 卸载到官方插件目录 `~/.gemini/config/plugins`。下载默认走国内镜像（gh-proxy.com），可切换其它镜像或自定义前缀，单镜像失败自动顺延下一个；安装、异常、卸载全程写入日志文件可回溯。详见[插件市场](#插件市场--plugin-market)。
10. **应用自更新** — 「关于」弹窗内「检查更新」：从 GitHub Releases 拉取最新版本与更新说明，按平台自动挑选安装包（Windows 选 Setup、macOS 选对应架构 dmg、Linux 选 AppImage），下载走当前市场镜像加速（失败自动顺延），并用 electron-builder 的 `latest*.yml` 里的 sha512 校验完整性后才允许安装；点「安装更新」运行安装包，本应用自动退出交接。启动后也会静默检查一次，发现新版仅在顶栏亮「有新版 v*」徽标、不打扰使用；portable 版不支持原地更新，请到 Releases 手动下载。

以上对**终端 CLI（`agy`）**同样适用：通道区上方的「桌面版 / Gemini / CLI」切换会加载各自独立的通道状态与启动状态，点启动时会在注入了同一组代理环境变量的终端里直接运行 `agy`（扫描 `%LOCALAPPDATA%\agy\bin` 等常见位置，macOS 还会认 `Gemini.app/Contents/Helpers/agy` 这份自带副本，找不到可手动指定）。三个目标可以各自启动、同时运行、互不干扰。CLI 是你终端里的交互会话，本工具不托管它的生命周期，也不会把它误判为残留实例。

`NO_PROXY` 固定包含 loopback。这不是可选项：Antigravity 的 UI 由本地 Go 服务在 `127.0.0.1` 提供，OAuth 回调也监听 localhost，代理接管回环地址会直接白屏。

## 使用

到 [Releases](https://github.com/Ikaros-521/antigravity-launcher/releases) 下载对应平台的安装包，装好直接运行即可，不需要装 Node。

打开后自动完成探测，三条通道全绿即可点底部启动条。代理端口非典型时用「手动指定」填 `http://127.0.0.1:12345` 或 `socks5://127.0.0.1:12345`。启动条右侧的「校验」开关控制启动前的 Google 可达性检查（默认开启，选择会记住）。通道区上方的「桌面版 / Gemini / CLI」切换决定启动目标，每次打开都停在桌面版，三者的通道状态与启动状态相互独立。

需要给 Antigravity 传额外启动参数（比如让 agy-capsule 之类的 CDP 插件连上），打开「LAUNCH ARGS」区：勾选「CDP 调试」一键追加 `--remote-debugging-port=0`，或在输入框里写任意参数后点「写入」，下方会实时预览最终生效的完整命令行。这些设置只影响桌面端，改动立即保存。

CLI 终端默认在用户目录打开；在 CH04「工作目录」卡里点「选择目录」可改成一个固定目录（结果会记住），或开启「启动时选择」改为每次启动前弹框选目录。这个目录同时也是「INJECTION MAP」上方快捷终端按钮的打开位置。

要装 agy-fast、obsidian-prism 这类社区插件，点窗口右上角的「插件市场」按钮：选好镜像源（顶栏可「测试」延迟、可自定义前缀、可改插件目录），在插件卡片上点「安装」即可，装完重启 Antigravity 生效。已有装好的插件会显示版本徽标，可一键「更新」或「卸载」（卸载移入回收站，可恢复）。

macOS 首次打开需要手动放行一次，见 [macOS 放行 · Gatekeeper](#macos-放行--gatekeeper)。

想跑源码：

```bash
npm install
npm start
```

## macOS 放行 · Gatekeeper

本项目开源构建未做代码签名与 Apple 公证（CI 中显式配置了 `CSC_IDENTITY_AUTO_DISCOVERY: false`、`identity: null`），从浏览器下载的 `.dmg` / `.zip` 会被 macOS 自动打上隔离属性（`com.apple.quarantine`），因此首次打开会被 Gatekeeper 拦住。应用内界面在 macOS 上也会直接显示简短放行提示。

### 1. 下载选包与安装

1. **确认芯片架构**：点击屏幕左上角  菜单 → **关于本机**：
   - **Apple Silicon**（M1 / M2 / M3 / M4 等芯片）：下载 `*-mac-arm64.dmg`（或 `.zip`）；
   - **Intel 处理器**：下载 `*-mac-x64.dmg`（或 `.zip`）。
2. **标准安装位置**：
   - 下载 `.dmg`：双击挂载镜像后，将 **Antigravity Launcher** 拖入右侧 **Applications（应用程序）** 文件夹；
   - 下载 `.zip`：双击解压后，将 `Antigravity Launcher.app` 手动移入 `/Applications`（应用程序）再运行，避免留在「下载」目录导致路径或权限问题。

### 2. 放行 Gatekeeper（三种方式）

#### 方式一：终端清除隔离属性（推荐，最稳定）

打开系统「终端（Terminal）」，执行以下命令清除隔离属性（需已将应用拖入 `/Applications`）：

```bash
xattr -cr /Applications/Antigravity\ Launcher.app
```

> 也可以只移除隔离属性：`xattr -d com.apple.quarantine /Applications/Antigravity\ Launcher.app`。使用 `-cr` 会递归清理 `.app` 包内部嵌套组件的扩展属性，更不易遗漏。

- **如果 App 不在 `/Applications`**：先在终端输入 `xattr -cr `（注意末尾保留一个空格），再从 Finder 把 `Antigravity Launcher.app` 图标直接拖入终端窗口自动填入路径，最后按回车执行。
- **常见输出说明**：
  - 无任何输出：清除成功，现在可直接双击打开；
  - `No such xattr: com.apple.quarantine`：表示当前没有隔离属性，可直接打开；
  - `Operation not permitted`：通常是因为 App 仍在「下载 / 桌面」等受保护目录，或终端未获得对应权限——请先将 App 移入 `/Applications`，或前往「系统设置 → 隐私与安全性 → App 管理 / 完全磁盘访问权限」为终端授权后再试。

#### 方式二：系统设置 → 隐私与安全性 → 「仍要打开」（macOS 15+ 必看）

> **macOS 15 Sequoia 及以上版本提示**：苹果已收紧政策，取消了旧版「右键 → 打开」直接绕过未公证应用的能力，请使用本方式或方式一。

1. 双击打开 `Antigravity Launcher.app`，弹出拦截提示（如“无法打开，因为 Apple 无法验证其是否包含恶意软件”）时，点击 **「完成」**（切勿点击「移到废纸篓」）；
2. 打开 **系统设置（System Settings）→ 隐私与安全性（Privacy & Security）**，向下滚动到 **「安全性」** 区域；
3. 找到「已阻止使用“Antigravity Launcher”，因为来自身份不明的开发者」提示，点击右侧 **「仍要打开（Open Anyway）」**；
4. 在二次确认弹窗中再次点击 **「仍要打开」**，按提示输入开机密码或验证 Touch ID 即可完成永久放行。

> macOS 12 Monterey / 13 Ventura 之前的旧系统，路径为：**系统偏好设置 → 安全性与隐私 → 通用 → 仍要打开**。

#### 方式三：右键 App 图标 → 打开（适用于 macOS 14 Sonoma 及更早版本）

1. 在 Finder 的「应用程序（`/Applications`）」中找到 `Antigravity Launcher.app`；
2. 按住 `Control` 键点击图标（或触控板双指右键）→ 在菜单中选择 **「打开」**；
3. 在弹出的提示框中再次点击 **「打开」**。

> 若你使用的是 macOS 15+，此菜单中不再提供绕过按钮，请改用**方式一**或**方式二**。

### 3. 常见拦截：“已损坏，无法打开，你应该将它移到废纸篓”

在 Apple Silicon（M 系列芯片）macOS 上，未签名 / 未公证的应用有时不会提示“身份不明的开发者”，而是直接弹出 **「“Antigravity Launcher.app”已损坏，无法打开。你应该将它移到废纸篓」**。

这几乎都是 Gatekeeper 拦截导致的误报，而非压缩包下载损坏：

1. 点击「取消」或「好」（不要移到废纸篓）；
2. 执行**方式一**清理隔离属性：`xattr -cr /Applications/Antigravity\ Launcher.app`；
3. 若极少数情况下清理后仍提示签名异常（前提已安装 Xcode Command Line Tools），可再执行一次本地临时（ad-hoc）签名后打开：
   ```bash
   codesign --force --deep --sign - /Applications/Antigravity\ Launcher.app
   ```

### 4. macOS 使用与权限小贴士

- **客户端自动定位与手动选择**：本工具会扫描 `/Applications`、`~/Applications` 并通过 `mdfind` 查找 `Antigravity.app`（读取 `Info.plist` 的 `CFBundleExecutable` 并验证 `Contents/Resources/bin/language_server`）。若你把客户端装在非常规路径需要点击「手动指定」，macOS 文件选择框默认需要选到 `.app` 内部的可执行文件（通常为 `/Applications/Antigravity.app/Contents/MacOS/Antigravity`），可在选择窗口按下 `Cmd + Shift + G` 粘贴路径直达。Gemini 桌面应用同理，定位依据是 bundle id `com.google.GeminiMacOS`，手动指定时选到 `/Applications/Gemini.app/Contents/MacOS/Gemini`。Google 没有发布 Linux 版 Gemini 桌面应用，Linux 上只能手动指定。
- **系统代理与自动化授权**：代理探测通过 `scutil --proxy` 读取 macOS 系统代理（HTTP / HTTPS / SOCKS）。首次启动 CLI（`agy`）、点击快捷终端（调用原生 **Terminal.app**）或自动唤起 Antigravity / Gemini 窗口时，系统可能会弹出「“Antigravity Launcher”想要控制“Terminal” / “Antigravity”」这样的自动化授权提示，点击 **「允许 / 好」** 即可。
- **窗口与 Dock 行为**：标题栏保留 macOS 原生红绿灯按钮；关闭窗口后应用默认驻留在 Dock，点击 Dock 图标可重新打开窗口，完全退出请使用 `Cmd + Q` 或右键 Dock 图标选择退出。

### 5. 如何彻底消除弹窗（开发者说明）

要彻底消除 Gatekeeper 提示，需要使用付费 Apple Developer 账号配置 `Developer ID Application` 证书，在构建阶段开启代码签名与 Hardened Runtime，并提交 Apple 公证（notarization）。

## 界面

- **主题** — 自动（跟随系统）/ 浅色 / 深色三态，右上角切换，默认自动。
- **语言** — 中 / EN 切换，默认中文。日志按 key 存储，切换语言时历史日志会一并重译，不会留下中英混杂。
- **窗口** — 无边框自绘标题栏。顶部可拖拽移动，四边与四角可拉伸，右上角提供最小化 / 最大化还原 / 全屏 / 关闭；`F11` 切全屏，双击标题栏最大化。macOS 保留系统红绿灯按钮。
- **开销** — 窗口最小化或隐藏时暂停全部动画（环境光斑、隧道脉冲、扫光、状态灯呼吸）并停止聚光灯跟踪；恢复可见即继续。

两项偏好都存在本地，不影响 Antigravity 本身。

## 插件市场 · Plugin Market

窗口右上角「插件市场」按钮打开市场。它是可选功能，不装任何插件也完全不影响代理启动；收录的主流插件分四类安装方式：

| 方式 | 说明 | 代表插件 |
|---|---|---|
| **archive** | 经镜像下载仓库 zip → 解压 → 落位到插件目录（Antigravity 官方支持的手动安装路线，零依赖） | agy-fast、agy-fast-io、usage-monitor、superpowers、ponytail、conductor |
| **script** | 下载解压后运行插件**自带的安装器**（需要本机 Node ≥ 22，未满足时按钮置灰提示） | obsidian-prism、agy-powertools |
| **link** | 只提供镜像加速下载链接 + 仓库教程，不代为安装 | agy-capsule、chrome-devtools-mcp |
| **link（补丁警告）** | 修改 Antigravity 客户端本体的汉化补丁，明确风险提示后仅链接收录 | Antigravity-Chinese-Localization、Antigravity-Hans |

要点：

- **插件目录**：默认 `~/.gemini/config/plugins`（Windows 即 `C:\Users\<你>\.gemini\config\plugins`），Antigravity 官方的插件发现路径；顶栏可「更改」为其它目录（便于测试或多套环境）。
- **镜像源**：默认 `gh-proxy.com`（按实测延迟选定），预设 ghproxy.net / ghfast.top / GitHub 直连可切换，支持自定义 `https://…/` 前缀；「测试」按钮实测延迟。单个镜像失败（含 30 秒无数据的停滞看门狗）自动顺延下一个，直连永远排在最后。
- **安装后启用**：检测到 `agy` CLI 时自动执行 `agy plugin enable <name>`；没有 CLI 则提示重启 Antigravity 后在 Customizations → Installed 里启用。本工具绝不主动杀正在运行的 Antigravity 实例。
- **卸载**：目录移入系统回收站（可恢复），不做永久删除。
- **全量日志**：每次安装/更新/卸载的每个步骤（镜像尝试、URL、HTTP 状态、字节数、解压条目、落位路径、安装器输出、错误堆栈）都写入应用数据目录 `logs/market-YYYY-MM-DD.log`，按天轮转保留 14 天，市场内「日志」按钮直达。安装出问题先看这里。
- **目录收录**：内置目录随版本发布（`src/data/plugins.json`），「刷新目录」会经镜像拉取仓库根 [`plugins.json`](plugins.json) 增量合并——新插件无需发版即可出现。欢迎 PR 补充插件；出于安全考虑，远程目录里的 `script` 型条目会被自动降级为仅链接，只有随应用发布的内置目录才允许执行安装脚本。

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

## 安全边界

- 只影响被启动的那一棵进程树，退出即消失；
- 不写注册表、不改系统代理、不装虚拟网卡；
- 不关闭任何 TLS 校验或系统安全机制；
- 渲染进程启用 contextIsolation 与 sandbox，主进程与页面之间只暴露固定的 IPC 接口；
- 插件市场仅从收录目录声明的 GitHub 仓库经 HTTPS 下载，解压做防路径穿越校验；`script` 型条目的安装器只在用户明确点击「安装」时运行，且远程目录里的条目一律降级为仅链接；补丁型汉化包不代为安装；
- 代理凭证不会出现在界面和日志里（显示为 `***`）。注意带凭证的代理只有环境变量路径有效，`--proxy-server` 无法携带认证信息。

## 说明

进程级注入这个思路来自 [peroperoyui-lab/antigravity-proxy-launcher](https://github.com/peroperoyui-lab/antigravity-proxy-launcher)（MIT）。本仓库是独立的 Electron 图形界面实现，不含该项目的脚本代码，并在探测上做了扩展：真实握手校验取代端口连通性探测、双目标分别验证、macOS/Linux 支持。

## 相关项目推荐 / Related Projects

以下项目分别作为本启动器的**全能升级版**与**配套工具**推荐：

- **[Ikaros-521/orbit-tools](https://github.com/Ikaros-521/orbit-tools)**（**升级推荐**）— 开源 uTools 风格的插件化开发者工具箱（Electron 跨平台，基于本项目架构经验重写）。完整内置本启动器的全部功能（`Ctrl+Shift+G` 一键呼出，支持握手探测、网络诊断、终端代理与一键拉起），同时还提供 AI Agent 对话、截图悬浮与 OCR、屏幕画板、录屏聚焦、剪贴板历史、JSON 编辑器、编码转换、色彩工坊、备忘录、端口与进程管理、镜像源切换、科学计算器等常用便捷工具，支持全局热键（`Alt+Shift+Space`）一键呼出与插件热插拔。

- **[RMvdesi/obsidian-prism](https://github.com/RMvdesi/obsidian-prism)** — 为 Google Antigravity 打造的原生光学界面与工作流增强插件（支持 Windows / macOS / Linux，GPL-3.0）：提供四套深浅光学主题、512K 上下文用量试管与 5 小时 + 周度双窗口配额监控、2D 扁平周期表模型选择器（可选 3D 键盘模式）、推理等级滑块、思考过程实时转译、行内 Diff 与流式检视台等功能；在本启动器「LAUNCH ARGS」中勾选「CDP 调试」即可配合使用。

- **[havenicec/google-qr-sms-helper](https://github.com/havenicec/google-qr-sms-helper)** — Chrome 浏览器扩展（Manifest V3），用于将 Google 账号登录/授权时强制弹出的手机扫码验证一键降级为传统短信验证码，解决登录与使用反重力过程中的验证卡点，建议与本代理启动器搭配使用。

## License

MIT
