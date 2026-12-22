# 部署到 VPS

> 这是**首次部署**的通用说明（拓扑、DNS、Docker 安装）。
> 当前线上实例的实际路径、发布命令、Android/Windows 发版流程与排障，以根目录 **[接手.md](../接手.md)** 和 **[docs/运维.md](../docs/运维.md)** 为准（备份周期、迁移方式、客户端签名等已更新）。

目标：一个域名、一条 `docker compose up -d`，数据在你的机器上，证书自动续。

```
浏览器 ──HTTPS──▶ Caddy :443 ──┬── /api/*  ──▶ api:3000（Fastify + SQLite）
                                └── 其余     ──▶ /srv（React 静态文件）
```

## 0. 准备

| 项 | 要求 |
|---|---|
| VPS | Ubuntu 22.04+，1 核 1G 够用，香港/海外免备案 |
| 域名 | 一条 A 记录指向 VPS 的 IPv4，例如 `todo.example.com` |
| 端口 | 80、443 对公网开放（云厂商安全组也要放行） |
| Docker | 需要先装 Docker Engine + compose 插件 |

域名解析先验证一下，再往下走：

```bash
dig +short todo.example.com        # 应该返回你的 VPS IP
```

## 1. 装 Docker（Ubuntu）

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker
docker compose version
```

## 2. 放代码

```bash
# 方式 A：从你本地推过去
git clone <你的仓库地址> etoe && cd etoe
# 方式 B：直接把整个目录 rsync 上去（不要带 node_modules / data）
```

## 3. 配置

```bash
cp deploy/.env.example .env
nano .env          # 把 ETOE_DOMAIN 改成你的域名
```

## 4. 起服务

```bash
docker compose up -d --build
docker compose logs -f web    # 看证书申请，出现 "certificate obtained successfully" 即可
```

打开 `https://你的域名`：
- 第一次会进「先建个账号」页，建完直接登录
- 数据落在 `./data/app.db`

想先灌一批演示数据（可选）：

```bash
docker compose exec api node --disable-warning=ExperimentalWarning src/seed.ts
```

## 5. 备份（一定要做）

```bash
# 先手动跑一次，确认能出文件
docker compose exec -T api node --disable-warning=ExperimentalWarning src/backup.ts
ls -lh data/backup/
```

加进 crontab（每天 03:10）：

```bash
crontab -e
```

```cron
10 3 * * * cd /home/你的用户/etoe && docker compose exec -T api node --disable-warning=ExperimentalWarning src/backup.ts >> data/backup/backup.log 2>&1
30 3 * * 0 rsync -a /home/你的用户/etoe/data/backup/ /你的异地目录/
```

恢复：停掉 api → 用备份文件覆盖 `data/app.db`（同时删掉 `-wal`、`-shm`）→ 起回来。

## 6. 更新

```bash
git pull
docker compose up -d --build
```

数据库结构是 `CREATE TABLE IF NOT EXISTS`，加表安全；加字段用 `apps/api/src/db.ts` 里的 `migrate()`（`PRAGMA table_info` 检查后 `ALTER TABLE ADD COLUMN`，见「接手.md」第 2.3 节）。

## 7. 排障

| 症状 | 排查 |
|---|---|
| 打不开 / 证书没签下来 | 域名没解析到这台机器，或 80 端口被占（`ss -lntp \| grep :80`） |
| 502 | `docker compose logs api`；多半是数据目录权限或端口没起来 |
| 登录后立刻跳回登录页 | 反向代理没转发 Cookie；确认访问的是 https 且走 Caddy |
| 磁盘写满 | `docker system prune -af`，并检查 `data/backup` 保留份数 |
| 时区不对 | compose 里已设 `TZ=Asia/Shanghai`，数据库里存的是 UTC，展示按用户时区 |

## 已经有 Caddy 的机器（当前这台就是这样）

这台 VPS 上原本就有一个宿主 Caddy 在管 `debug.pidexe.eu.org`（→ `127.0.0.1:8080`），80/443 被它占着。所以 eToe 不能用 `docker-compose.yml`，改用 `docker-compose.hostproxy.yml`：

- 容器只监听 `127.0.0.1:8088`（web，纯 HTTP），API 只在容器网络里
- 证书和 TLS 全部交给宿主机 Caddy

```bash
docker compose -f docker-compose.hostproxy.yml up -d --build

cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak
cat deploy/host-caddy-site.caddy >> /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl reload caddy
```

> 踩过的坑：给站点加 `log { output file ... }` 会因为没有 `/var/log/caddy/` 写权限导致 reload 失败（旧的 Caddy 还活着，但新配置没生效）。要么别加文件日志，要么先 `chown caddy:caddy /var/log/caddy`。

### 当前实例

| 项 | 值 |
|---|---|
| 地址 | `https://etoe.pidexe.eu.org` |
| 代码 | `/opt/etoe`（部署方式：本地打包 tar 上传，不是 git clone） |
| 数据 | `/opt/etoe/data/app.db`；备份在 `data/backup`，每 6 小时一次，保留 28 份（见 docs/运维.md） |
| 拓扑 | 宿主机 Caddy:80/443 → `127.0.0.1:8088` → web 容器 → api:3000 |
| 自启 | docker 开机自启 + 容器 `restart: unless-stopped` |

更新代码：

```bash
scp etoe.tar.gz root@<你的 VPS IP>:/opt/etoe/
ssh root@<你的 VPS IP> 'cd /opt/etoe && tar -xzf etoe.tar.gz && docker compose -f docker-compose.hostproxy.yml up -d --build'
```

## 构建 Android APK

> ⚠️ 本节描述的是早期 **debug 包**流程。当前线上发布的是 **release 签名包**（密钥在 `/root/.etoe/etoe-release.jks`，脚本在 `接手.md` 第 3.4 节），签名说明见 `apps/web/android/SIGNING.md`。

需要 **JDK 21**（Android 工程 `compileOptions` 使用 Java 21，JDK 17 会报 `languageVersion=21` 找不到）和 **Android SDK**（当前 `compileSdk/targetSdk 36`、`minSdk 24`，见 `apps/web/android/variables.gradle`）。Android 已移除 Capacitor / WebView，无需 node_modules 或 web 构建。

```bash
# 一次性装环境（Linux）
bash deploy/vps-setup-android.sh

# 构建
REPO=/opt/etoe-build bash deploy/build-android.sh
# → apps/web/android/app/build/outputs/apk/debug/app-debug.apk
```

**坑 1：老 CPU 上 vite 会崩。** 这台构建机是 Xeon E5-2697 v2（无 AVX2），`vite build` 直接 `Illegal instruction (core dumped)`，但 `tsc` 和 `gradle` 都正常。绕法：

```powershell
# Android 已是纯原生工程（无 Capacitor / WebView / web 资源），只需上传 android 目录在服务器上跑 gradle
tar -czf and.tgz --exclude=build --exclude=.gradle --exclude=app/build apps/web/android
```

注意现在不再需要 `pnpm --filter web build` 或 `npx cap sync android`；发布后同步更新 `/opt/etoe/apk/android-update.json` 供 App 内检查更新。

**坑 2：内存。** 2G 内存的机器建议先加 2G swap，否则 Gradle 容易 OOM。

**坑 3：debug 签名。** `app-debug.apk` 用的是构建机 `~/.android/debug.keystore`，**换机器重新构建会签名不一致，覆盖安装会失败**（必须先卸载）。正式发版要生成自己的 release keystore 并备份。

APK 放在 `/opt/etoe/apk/`，通过 `https://你的域名/download/etoe-debug.apk` 下载（Caddy 的 `handle_path /download/*`）。

## 安全底线

- [ ] 只有 80/443 暴露，3000 不对公网（compose 里 api 没有 ports）
- [ ] SSH 改密钥登录、关密码登录
- [ ] 装 `fail2ban`
- [ ] `data/` 目录不要放进 git（`.gitignore` 已排除）
- [ ] 域名 + HTTPS 生效后再输密码
