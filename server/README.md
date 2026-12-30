# Bomb Defuse 联机对战

## 本机启动

使用 Node.js 和 npm（开发时为 Node.js 26）。在仓库根目录执行

```sh
npm --prefix server ci --omit=dev
node server/index.js
```

HTTP 和 WebSocket 共用 TCP 端口，默认 `HOST=0.0.0.0`、`PORT=8080`。
只在本机测试可用 `HOST=127.0.0.1 PORT=8080 node server/index.js`（Linux）。
运行只依赖 `ws`，需保留同一版本的 `prototype/` 和 `server/`，无需构建前端。
更新前端或配置后重启进程，浏览器重新加载页面。

1. 两人各自访问 `http://服务器IP:8080/`。也可打开本地 `prototype/index.html`、运行 `python main.py`
   或启动新版 `BombDefuse-Setup.exe`，选择「联机对战」。桌面版仅含客户端。
2. 核对地址。从服务器页面打开默认同源 `ws://当前主机:端口`（HTTPS 页面为 `wss://`），
   本机 HTTP 页面默认本机同源地址；本地文件或桌面版默认公网服务器 `ws://47.100.30.243:8080`，
   测试本机服务器时手动改为 `ws://127.0.0.1:8080`。连接其他机器或非默认端口时手动改成对应地址；
   成功连接后地址会记住并自动填入，手动输入优先。
   HTTPS 页面需配有支持 WebSocket 升级的 TLS 反向代理，使用 `wss://`。
3. 玩家 A 建房并分享 4 位数字，玩家 B 在同一服务器输入房间码加入。
   A 固定进攻、B 固定防守。无 AI，F/G 选边与难度仅限单机。
4. 每回合固定准备 7 秒。按 B 开关商店，可购买、换枪或不操作。服务器计时结束后自动开战。
   顶部显示生命、护甲、比分和阶段倒计时。角色内环表示血量，底部白条表示弹匣余量。
   战斗 90 秒，安放后切换为 C4 倒计时 40 秒。点击画面锁定鼠标，打开商店或菜单会释放鼠标。
   WASD 移动，按住 E 安放或拆除，其他键位同单机。准星旁的换弹圆环按服务器快照计时。
5. 先到 5 分获胜，4–4 进入加时。双方点击「再来一局」在同一房间重新开始。
   对局中按 Esc 可调音量、继续游戏或退出，菜单只暂停本地操作，服务器继续计时。
   退出对局、关闭窗口或断线会关闭房间，另一方收到提示后可重新建房或返回主菜单。首版不保留断线前对局。

## 运行方式与资源

- `prototype/core.js` 和 `prototype/config.js` 由单机页面和服务器直接加载。
  服务器按连接分配阵营，校验输入、装备、资金、时序和射击命中，固定 30 Hz 模拟。
  每位玩家收到自己的状态和对手绘制信息。无变化时每秒同步一次，事件随快照发送。
  客户端不预测移动或判定命中，公网延迟会影响操控。快照包含对手位置，未做视野裁剪。
- 所有房间在单个 Node 进程内，重启会结束比赛。上限 16 个房间和 64 个 TCP 连接，
  等待加入超过约 10 分钟自动关闭。禁用消息压缩，限制消息为 1 KiB，发送积压超 64 KiB 断开。
  房间码只用于约战，公开端口无账号认证，HTTP/WS 明文传输。建议限制安全组来源或通过 TLS 反向代理接入。
- 0.5 GB 机器先运行单进程、少量房间，观察 `systemctl status bomb-defuse` 与
  `ps -C node -o pid,rss,%cpu,cmd` 的常驻内存和 CPU，同时关注出网带宽。房间上限未经生产压测。
  浏览器测试放在开发机运行。下方示例的 96 MiB 仅限制 V8 老生代，进程总内存还包括其他堆区和网络缓冲。

## Linux 后台运行

示例假设代码在 `/opt/bomb-defuse`，已按上文安装依赖，已有只需读取项目的普通用户
`bombdefuse`。用 `command -v node` 确认实际路径。在主机防火墙和云安全组按需允许 TCP 8080。
将下列内容保存为 `/etc/systemd/system/bomb-defuse.service`。

```ini
[Unit]
Description=Bomb Defuse 1v1
After=network.target

[Service]
Type=simple
User=bombdefuse
WorkingDirectory=/opt/bomb-defuse
Environment=HOST=0.0.0.0
Environment=PORT=8080
ExecStart=/usr/bin/node --max-old-space-size=96 server/index.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now bomb-defuse
sudo systemctl status bomb-defuse
sudo journalctl -u bomb-defuse -f
```

## 本地验证

```sh
npm --prefix server test
# 另一个终端先启动本机服务器，占用 127.0.0.1:8080。以下测试另需已安装的 Chrome。
npm --prefix server install --no-save --package-lock=false playwright-core
node server/test/browser.js
```

规则测试使用 Node 内置测试器。浏览器测试从本地文件和 HTTP 页面各开一个独立上下文，
只用键鼠控制，通过快照与页面断言验证首回合购买、安放、击杀、拆除，随后全歼至 0–5、重赛、
房满和断线。另开单机页面验证选边、难度、购买或不购买时自动开战、手枪换弹与次回合散弹枪逐发装填。
测试也覆盖鼠标锁定与降级、Esc 菜单、音量、单机暂停、联机输入停止和弹匣条读数。
