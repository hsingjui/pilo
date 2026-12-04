# 应用外壳

## 入口与边界

`desktop/App.tsx` 注册字体、初始化 i18n 并把 `Pilo` 实例交给 `launch`。`desktop/app/launch.tsx` 创建客户端和状态 store，接上桌面生命周期、通知和打开会话的订阅，再挂载启动加载画面。预读 Host 主题不阻塞语言偏好初始化或 `store.start()`；有主题后才挂载 `AppShell`，首次布局前同步应用主题。预读失败时仍由正常启动流程读取主题或显示可重试的错误。正常同步不能复用预读值：仍需在 bootstrap 事件截点之后读取主题，以覆盖截点前的变更。

| 路径                               | 职责                                                   |
| ---------------------------------- | ------------------------------------------------------ |
| `desktop/app/AppShell.tsx`         | 窗口布局、启动/失败/运行时已停止/无项目画面、工作区    |
| `desktop/app/Sidebar.tsx`          | 侧栏：项目视图、最近视图、视图菜单                     |
| `desktop/app/sidebar-projects.ts`  | 侧栏分组与排序的纯函数                                 |
| `desktop/app/sidebar-settings.ts`  | 侧栏设置，存 nsh Storage，键与 WebView 相同            |
| `desktop/app/appearance.ts`        | 已保存的语言、主题、字体                               |
| `desktop/app/open-chat.ts`         | 打开会话对应的 transcript、reducer context             |
| `desktop/app/read-open-session.ts` | 应用处于 active 时把打开会话的完成轮次标为已读         |

业务接线只放 `desktop/app`。`desktop/chat`（消息列表）、`desktop/ui`（基础组件）、`desktop/state`、`desktop/client` 由各自的任务维护；外壳缺少能力时向对应任务提出，不在外壳里复制或改写。

## 主窗口

- nsh 0.7 在 `mount` 时才创建隐式主窗口，挂载前的 `Window.get("main")` 返回 `null`。`app/shell/launch.tsx` 在根组件中通过 `currentWindow()` 接上桌面设置、关闭处理和通知；窗口尺寸调整另等 `WindowRef.state()` 首次可用，不阻塞生命周期接线。
- 根 `nsh.json` 的 `window` 是默认尺寸（内容区 `1200 × 800` 点）和居中位置的唯一来源；有保存状态时由 nsh 的 `restoreBounds` 优先恢复位置、大小与模式。不要另存首次启动标记或在挂载后按屏幕比例重设默认尺寸。窗口状态不进 Host SQLite，也不读取旧 Tauri 的窗口状态。
- `launch.tsx` 启动时仅对未最小化的普通窗口做一次边界校正：优先使用窗口所在屏幕的 `visibleBounds`，没有该屏幕信息时回退到主屏幕。已在可用区域内的窗口不动，小屏上过大的窗口缩至可用区域；不改最大化或全屏状态。
- `AppShell` 保留系统窗口框架和按钮，只绘制内容顶栏和拖动区。用 `WindowRef.titleBar()` 的 `left` / `right` 避开系统按钮，不按平台写死按钮宽度。
- 侧栏标题行对齐按平台分开：macOS 浮动卡片要为交通灯把行收进卡片上沿（`sidebarTitleBarHeight` 减去上下 frame、`sidebarTitleBarMarginTop` 只抵消 padding）；Windows/Linux 没有交通灯，始终用完整窗口标题栏高度并抵消 `card.top`，让侧栏动作、主标题栏动作和系统窗口按钮共享同一中心线。不要把 macOS 的卡片内缩逻辑套到 Windows/Linux。
- `singleInstance: true` 由 nsh 宿主处理。再次启动、托盘显示、已注册的全局快捷键和通知点击复用主窗口的 `focus()`，由 nsh 显示窗口并恢复最小化。
- `desktop-shell.ts` 接管主窗口 `closePress`。`exitOnClose` 为 `false` 时，普通关闭保留 Host：已注册唤出快捷键或已收到托盘操作则隐藏，否则最小化，保留系统窗口入口。nsh 的 `Tray.set()` 不返回安装结果，不能把调用过它视为托盘可用。开关开启、设置未加载或系统关闭时走退出。托盘的「隐藏」是显式操作，不受 `exitOnClose` 影响。
- 托盘退出、`quitRequest` 和需要退出的关闭请求共用幂等流程：停止监听运行时事件，等 `client.shutdown()`，再 `Application.quit()`。监听 `quitRequest` 后调用 `Application.setQuitRequestOptions({ system: true })`，把 macOS 注销、重启和关机也接入该流程。不要把等待放进最终的 `quit` 事件：nsh 只为该事件提供 200 ms。
- 登录启动只读写 nsh 原生系统开关；当前 API 不提供登录启动标记，不能实现只在登录启动时后台隐藏。开发宿主和安装包的系统能力不同，不以 headless 结果代替原生验收。

## 编辑器快速打开

- `DesktopEditorLinks.open(url)` 只接受 `zed://`、`vscode://`、`cursor://`，继续检查 nsh 的 URL 格式和 `openUrl` capability。原有 Local / WSL / SSH URL 不变，启动失败仍由快速打开菜单提示。
- nsh 0.7.0 的 Windows `openUrl` 在持有 mounter 借用时同步执行 `ShellExecuteW`，Windows 消息重入会导致 `RefCell already borrowed`。快速打开必须在独立线程调用系统处理程序；延后 JS 回调仍会进入同一个挂载批次，不能替代线程隔离。其他平台继续走 nsh。原生验收：从菜单和快捷按钮打开已安装编辑器，确认目标正确且 Pilo 保持运行；编辑器未安装时应提示失败而不退出。

## 桌面设置与会话通知

- **范围**：仅 nsh 主窗口。桌面设置不上 WebUI API，不改变 Host 事件或会话读写协议。
- **签名**：`Pilo.loadDesktopSettings() → { showShortcut, exitOnClose }`、`saveExitOnClose(enabled) → void`、`saveShowShortcut(shortcut) → void`。三者复用 `desktop_settings`，各写入只改变自己的列。`showShortcut` 缺省 `mod+alt+p`，`exitOnClose` 缺省 `false`。
- **快捷键检查**：注册前与 `desktop/shortcuts.ts` 的实际绑定比较平台键位，包括尚未启用的 `mod+enter` 发送键。拒绝冲突时不更改旧绑定或数据库；启动时发现已保存的冲突键则显示为未生效，保留原值供用户修改。
- **快捷键写入**：先注册新的键，后持久化，再释放旧键；写入使用立即事务检查已持久化的应用内快捷键冲突。系统拒绝注册不写库，数据库拒绝保存只释放新键，保留旧键和原设置。相同的物理键不重复注册。
- **完成/失败通知**：消费新于 bootstrap 序列的 `assistant_message_end` 会话事件，跳过主动取消和没有已保存路径的会话。尊重 `desktopNotifications`，不在事件处理时申请权限。通知 ID 形如 `pilo-session:` 加 JSON `[projectId, sessionPath]`，同一会话的新通知替换旧通知；点击通知（包括冷启动）等待项目加载及会话索引确认路径后再导航。无效通知 ID、已删除会话或未确认路径不会改变导航。通知查标题和点击定位时，都用 `runtimeSessionPathKey` 比较 Pi 路径和索引路径（归一 Windows 分隔符、盘符大小写与 `\\?\` 前缀）；导航传索引原始路径，不传通知里的路径。通知标题按 `titleOverride → name → firstUserMessagePreview → pendingDraft` 回退，内存索引缺失或无标题时依次补查 `listCachedSessions` 与 `listSessions`。Windows 下桌面端启动时同步补写当前 AUMID 对应 COM 激活器的 `HKCU\Software\Classes\CLSID\{clsid}\LocalServer32`（补足 nsh 0.7.0 dev 宿主漏写及正式版首次启动延迟写入的问题），开始菜单快捷方式 `Pilo.lnk` 必须带与 nsh 注册表 `CustomActivator` 一致的 `ToastActivatorCLSID`（安装包 `.iss` 与桌面端启动时均保证写入并通知 Shell 刷新），否则系统不调用 `INotificationActivationCallback` 导致点击不触发 `onPress`。
- **提问通知**：复用 `desktopNotifications`。只通知新于 bootstrap 截点、且 `ChatExtensionUi` 已接收并仍待回答的 `extension_ui_request`；正在前台查看目标聊天时由卡片提示，不再发系统通知。通知不展示问题内容。`pilo-prompt:` 加 JSON `[hostId, projectId, sessionKey]` 定位会话；点击优先打开已索引的会话，未保存的会话只在仍有待回答请求时打开草稿。不要等待会话写入文件才通知，否则会漏掉启动阶段的提问。
- **验收**：原生窗口拖动、调整大小、最小化/最大化；普通和最大化状态分别退出重开，再拔副屏重开；从托盘、快捷键和二次启动恢复窗口；占用新快捷键时旧键仍生效；「设置 → 通用 → 启动退出」能切换「关闭主窗口时退出程序」，开启时关闭窗口会退出，关闭开关时，确认有恢复途径则隐藏，否则（例如快捷键被占用且未操作过托盘）最小化，两种情况下 Pi 都继续工作；显式退出时 Host 清理；有目标的通知在窗口隐藏和冷启动时打开正确会话，关闭通知开关、主动取消或目标已删除时不产生错误跳转。
- **错误示例**：先释放旧快捷键再尝试注册新键会在注册冲突时丢失恢复入口。正确做法是 `register(next) → saveShowShortcut(next) → unregister(previous)`；保存失败则仅 `unregister(next)`。

## 应用内快捷键

- 桌面跟随 Host 的 `keyboardShortcuts`；空字符串不绑定。`AppShell` 绑定导航与模型动作，`ChatComposer` 绑定输入框聚焦和排队。应用内绑定使用 `when: "always"`，允许在普通文本框聚焦时触发；设置、添加项目和 Remote 弹窗打开时暂停这些绑定，避免在录制时触发动作。
- nsh 0.7 的应用内绑定仅在可编辑的聊天 `RichEditor` 聚焦时用 `overFocused` 提高优先级；不要给全窗口无条件启用，以免抢走终端或文件编辑器的键。输入法组合期间暂停聊天输入框内的应用绑定；保留固定发送组合键和普通输入、导航键的原有优先级。发送、补全、历史和输入建议仍由 `ComposerRichInput` 的各自插件处理，不再转发应用快捷键。验收同时覆盖输入框聚焦、组合输入和弹窗打开的场景。
- 输入建议的 `Tab` 采纳在焦点不在输入框时也生效：`ChatComposer` 用 `when: "always"` 绑定一个 `tab`，仅在提示存在、补全菜单关闭、快捷键未被弹窗暂停且输入框未聚焦时注册，采纳后焦点回到输入框末尾；输入框聚焦时走 ghost 插件的同一采纳动作，避免两个绑定互相转发。没有提示时不注册该绑定，`Tab` 保持原生焦点切换。
- 模型切换只作用于当前已就绪的空闲会话。切换全部模型使用项目目录；切换常用模型只在项目的有效 Scope 内循环，并沿用该模型的推理级别，不回退到全部模型。排队键仅在输入框聚焦且正在生成时发送 `follow_up`，不改变常驻发送模式。
- WebUI 读取同一份 Host 键位；只处理浏览器实际发给页面的按键。浏览器保留 `Cmd/Ctrl+L` 等组合时，可在桌面设置里改用不冲突的键位。

## 打开会话的 transcript

`followOpenSession` 按下面的顺序决定 `ChatTranscriptStore.open({ sessionKey, projectId, sessionPath }, connected)` 的目标，这是与聊天部分的契约，发起聊天时必须使用同一个 key：

1. 应用状态 `chatSessions` 中有同一项目、同一会话路径的聊天：用它自己的 `sessionKey`。
2. 否则用会话索引条目的 `chatSessionKey(projectId, piSessionId)`（`shared/api/chat-session-key.ts`）。
3. 没有选中会话，或索引里没有该会话：`close()`。

草稿转为已保存会话，以及按文件查找已有运行时，都用 `runtimeSessionPathKey` 比较 Pi 路径和索引路径（Windows 上 `/` 与 `\` 可能混用）。只有索引确认文件存在后才转正，导航保留索引原始路径，聊天保留草稿的 `sessionKey`，不重新打开或回放未写完的历史。

目标不变时不重新打开。导航里已打开但还没有目标的会话（索引未读到或已不在索引）显示空工作区。测试见 `desktop/tests/open-chat.test.ts`。

桌面和 WebUI 共用 `endLeftTemporaryChats`。离开有内容的临时会话后，从离开时开始计时；即使 Toast 模块未加载，宽限期结束也要停止会话。提前关闭提示会立即清理，返回会话会取消清理。

## 工作区

- 没有打开会话：项目页。
- 打开会话：`ChatMessageList`，`transcript`、`messages` 来自 transcript store，`onRetry={() => chat.refresh()}`，`empty` 槽由外壳提供。
- `onVisibleRangeChange={(start, end) => chat.loadRange(start, end)}`：列表上报可见范围，transcript store 按范围加载更早历史。
- 列表尚未提供的其他能力不在外壳里预先接线。

测试见 `desktop/tests/workspace-chat.test.ts`：已保存历史、空会话、读取失败后重试。

## 已读标记

`AppStore.viewedSessionKey()` 只在应用处于 active 且当前会话的聊天视图可见时返回会话键。桌面切到终端、Git 或文件预览时，即使会话仍被选中，也不算正在查看；完成的轮次保留未读，回到聊天时再确认。确认跟踪会话键与完成版本，不能只比较版本号。

桌面和 WebUI 的侧栏用 `AppStore.isViewingSession()` 直接隐藏当前可见会话的未读圆点，不等待确认往返。已读版本仍以运行时的 read-state 事件为准，不在客户端提前修改。

```ts
// 错误：selectSession 还会写导航
store.selectSession(open.projectId, open.sessionPath);

// 正确：只确认打开会话已完成的轮次
store.acknowledgeOpenSession();
```

`AppStore.selectSession` 自身也调用 `acknowledgeOpenSession()`。测试见 `desktop/tests/app-store.test.ts`、`desktop/tests/read-open-session.test.ts`。

## 外观

- 语言、主题从应用状态读取并应用；字体见 `desktop/README.md` 的 Saved fonts：页面字体写入 `font-sans`，代码字体写入 `font-mono`，代码字号写入 `pilo-code-font-size`。
- 颜色用 token。只在暗色生效的变体用 `dark:` class；颜色是值而不是 class 时用 `colorScheme()`。例：暗色下未选中的侧栏行为前景色的 75%，与 Tauri 相同。
- 不在单个组件里模拟界面字号缩放，见下方差距。聊天区和侧栏按 Tauri 默认界面字号 15（根字号 16×15/14）换算：聊天用 `desktop/chat/layout.ts` 的 `chatPx`，侧栏文字和行高用 `desktop/app/sidebar-parts.tsx` 的 `sidebarText`、`sidebarRowHeight`，不随用户设置变化。

## 侧栏

`Sidebar.tsx` 切换连接分组、最近会话和单项目列表。项目行、项目菜单及展开后的会话列表在 `sidebar-project-section.tsx`；三种列表复用 `sidebar-session-row.tsx` 的会话行。

- 设置键与默认值沿用 WebView（`pilo.collapsedSections` 等；`env:` 分组默认展开，`ws:` 默认折叠），清单见[功能对齐清单](../../tasks/11-19-nsh-desktop-migration/feature-parity.md#webview-localstorage-清单)。
- `AppShell` 使用 `ResizablePanelGroup` 原生拖动侧栏，默认 292pt，范围 240–480pt。拖动结束由 `SidebarSettingsStore` 将宽度存入 nsh Storage 的 `pilo.sidebarWidth`；折叠按钮只隐藏侧栏，不改保存的宽度。
- 项目视图：按连接分组，本地在前；展开项目时读取会话，运行中的在前，再取最近五条，其余由「查看全部」原地展开。排序复用 `shared/sidebar/session-list.ts` 的 `summarizeProjectSessions`。
- 桌面项目视图中，本机、SSH/WSL 和已配对的 Pilo 主机平铺显示。远程 Pilo 只显示一个主机标题，它配置的 SSH/WSL 显示为「主机名 / 连接名」，本机配置的连接不加前缀。每组从所属 Host 读取名称、项目和可见性，不使用当前工作区推断归属。每组独立折叠；点击标题不切换工作区或断开连接。前台和后台项目行均可用文件夹图标展开或收起，展开状态和会话读取归所属 Host，不切换工作区。点击项目名或会话才打开所属 Host 的工作区。
- 已手动断开的远程 Pilo 提供独立连接按钮，只恢复连接，不切换工作区。后台分组只有隐藏的默认工作区时，展开后可选择「显示默认工作区」，只更新所属 Host 上该连接的可见性；再点击项目才切换工作区。
- 最近视图：所有项目的会话合并，运行中的在前，再取最近 50 条，复用 `sortSidebarSessionsActiveFirst`。
- 最近会话、项目内展开的会话和「查看全部」共用 `sidebar-session-glide.tsx`：首次悬停在目标行原地淡入，同一列表内换行才启动位移动画；离开时停在当前位置淡出。点选会话时立即隐藏悬停背景，选中背景由会话行直接更新。虚拟化列表的行布局坐标相对于复用单元格，悬停层用鼠标事件换算成视口坐标；列表滚动时清除旧高亮，下次鼠标移动再定位。
- `AppStore` 静默刷新侧栏。`SessionsIndexed` 仅读索引，其他会话事件只在项目没有活动监听时扫描。两种后台读取都可能读到索引缓存，必须等同项目在途扫描完成后再分配读取序号，否则迟到的手动刷新结果会被丢弃。
- 侧栏通过 `isDefaultWorkspace` 识别内置工作区，按当前界面语言显示 `sidebar.defaultWorkspace`；普通项目沿用已存名称，不写回运行时。
- 底栏与 Tauri `sidebar-footer.tsx` 一致：左侧设置，右侧依次是 Remote 手机按钮和主题切换。Remote 不在设置弹窗里；按钮由 `desktop/settings/remote-dialog.tsx` 的 `createRemoteStatus` 每 3 秒轮询 Host，运行时高亮；弹窗打开时暂停轮询，关闭后立即刷新。弹窗内容是 `RemotePane`，反馈走 `AppToaster` toast。

## 测试约定

- 外壳 fixture 使用 `desktop/tests/scripted-app-client.ts`，不启动运行时；真实运行时只用于启动测试和一次性证据。
- 按下之后先等待它引起的结果，再断言；不 sleep，不重复按。
- `nsh test --target macos` 的应用在后台运行，不会成为 active 应用：`lifecycle()` 为 `inactive`，`app.setLifecycle` 只有 headless 支持（`ERR_NSH_TEST_UNSUPPORTED`）。需要 active 时加 `--foreground`，应用从第一次按下起为 active：

  ```bash
  cd desktop
  nsh test --target macos --foreground tests/read-open-session.test.ts
  ```

- 单个测试不能超过 30 秒。
- `app.viewStyle` 不返回文字颜色；文字颜色的改动用原生窗口截图证明。
- 测试参数经 `open(..., { host: { params } })` 传入，fixture 读 `host.params`。
- macOS 下应用内的 `console.log` 不会转到测试输出；需要时写入 Storage，再用 `app.storage()` 读取。

## 尚未对齐

nsh 侧的两项已登记在[功能对齐清单](../../tasks/11-19-nsh-desktop-migration/feature-parity.md#nsh-侧差距切换前复核)。外壳自身的差距：

- 没有 composer 和会话头。
- 阅读字体、终端字体由聊天和终端部分读取，外壳不应用。
- 侧栏：分组来自项目的连接，没有项目的连接不显示；连接菜单只有视图项；没有悬停箭头、tooltip 和行菜单；「查看全部」原地展开，Tauri 打开单独的列表；会话读取失败的项目不出现在最近视图，也不提示错误；运行时停止时侧栏为空。
