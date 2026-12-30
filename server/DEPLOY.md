# 公网部署记录（阿里云 ECS）

## 服务地址

- 页面：<http://47.100.30.243:8080/>
- WebSocket：`ws://47.100.30.243:8080`
- 实例：`i-uf6bagb4431hk6b8fsy3`（cn-shanghai，ecs.t6-c4m1.large，2 vCPU / 0.5 GB 内存）
- 系统：Alpine Linux 3.24.3（x86_64，1 GB 系统盘），OpenRC 0.63.2
- 运行时：Node.js v24.24.0、npm 11.12.1，依赖为 lock 文件锁定的 `ws`
- 目录：`/opt/bomb-defuse`（`server/` 与 `prototype/` 保持仓库结构，root 所有、普通用户只读）

## 登录方式

- 使用密钥对 `bd-deploy` 以 `alpine` 用户登录（root 不允许直接密钥登录）：

  ```sh
  ssh -i bd-deploy.pem alpine@47.100.30.243
  ```

- `alpine` 用户可通过 `doas -n sh` 免密提权到 root。
- 该实例使用自导入的 Alpine cloudinit 镜像；更换系统盘接口返回余额不足后，改用 ECS `ReInitDisk` 重新初始化系统盘，由 cloud-init 注入 `bd-deploy` 公钥并创建 `alpine` 用户。此后 `root` 直接 SSH 仍为 Permission denied。

## 运行与自启

- 进程：`bombdefuse` 用户运行 `node --max-old-space-size=96 server/index.js`（`HOST=0.0.0.0`、`PORT=8080`）。
- 启动包装脚本：`/usr/local/sbin/bomb-defuse-run`
- OpenRC 服务脚本：`/etc/init.d/bomb-defuse`，已加入 `default` 运行级别，由 `supervise-daemon` 看护并在异常退出后 3 秒重启。
- 常用命令：

  ```sh
  doas rc-service bomb-defuse status
  doas rc-service bomb-defuse restart
  doas rc-service bomb-defuse stop
  doas rc-service bomb-defuse start
  doas tail -f /var/log/bomb-defuse.log
  ```

- 日志：`/var/log/bomb-defuse.log`（stdout/stderr）；OpenRC/系统日志在 `/var/log/messages`。
- 进程与内存：`ps | grep node`，`doas grep -E 'VmRSS|VmHWM' /proc/$(pidof node)/status`。
- 交换空间：`/swapfile` 256 MiB，已写入 `/etc/fstab`，开机由 `swap` 服务启用。
- 实例重启后服务会自动启动（已实测）。

## 更新代码

把需要更新的文件传到 `/opt/bomb-defuse` 对应路径，然后重启服务。例如更新服务端入口：

```sh
scp -i bd-deploy.pem server/index.js alpine@47.100.30.243:/tmp/
ssh -i bd-deploy.pem alpine@47.100.30.243 \
  'doas -n install -o root -g root -m 644 /tmp/index.js /opt/bomb-defuse/server/index.js && doas -n rc-service bomb-defuse restart'
```

依赖有变化时在 `/opt/bomb-defuse/server` 执行 `doas -n npm ci --omit=dev`。

## 已验证

- 公网 HTTP：`/`、`/index.html`、`/audio.js`、`/config.js`、`/core.js`、`/game.js`、`/online.js` 均返回 200，未知路径 404。
- 公网 WebSocket：两个客户端连接 `ws://47.100.30.243:8080`，A 发送 `{"type":"create"}` 获得 4 位房间码，B 用该房间码发送 `join`，双方均收到 `joined` 与 `state` 快照（首回合 `phase=buy`）。
- 实例重启后服务自动恢复、swap 生效，公网复测通过。

## 备注

- 仅部署运行所需文件：`server/`（`index.js`、`package.json`、`package-lock.json`、`README.md`、`node_modules/`）与 `prototype/` 的 6 个前端文件（`index.html`、`audio.js`、`config.js`、`core.js`、`game.js`、`online.js`）。
- 1 GB 磁盘较紧，Alpine 软件源已改为 `https://mirrors.ustc.edu.cn/alpine/v3.24/{main,community}`（原配置在 `/etc/apk/repositories.orig`），apk 缓存已清理。
- OpenRC 依赖缓存 `/var/cache/rc/deptree` 曾带有未来时间戳，导致 `rc-update add` 后的新服务不被 `openrc default` 识别；删除缓存并用 `/usr/libexec/rc/bin/rc-depend --update` 重建后恢复正常。
- 服务为明文 HTTP/WS，无账号认证，房间码仅用于约战；建议按需限制安全组来源或前置支持 WebSocket 升级的 TLS 反向代理。
- EIP 为按流量计费（峰值 100 Mbps），实例为预付费；不再使用时注意释放 EIP/实例以免产生费用。
