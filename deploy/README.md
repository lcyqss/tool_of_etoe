# 部署到 VPS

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

数据库结构是 `CREATE TABLE IF NOT EXISTS`，加表安全；改字段需要写迁移（还没做）。

## 7. 排障

| 症状 | 排查 |
|---|---|
| 打不开 / 证书没签下来 | 域名没解析到这台机器，或 80 端口被占（`ss -lntp \| grep :80`） |
| 502 | `docker compose logs api`；多半是数据目录权限或端口没起来 |
| 登录后立刻跳回登录页 | 反向代理没转发 Cookie；确认访问的是 https 且走 Caddy |
| 磁盘写满 | `docker system prune -af`，并检查 `data/backup` 保留份数 |
| 时区不对 | compose 里已设 `TZ=Asia/Shanghai`，数据库里存的是 UTC，展示按用户时区 |

## 安全底线

- [ ] 只有 80/443 暴露，3000 不对公网（compose 里 api 没有 ports）
- [ ] SSH 改密钥登录、关密码登录
- [ ] 装 `fail2ban`
- [ ] `data/` 目录不要放进 git（`.gitignore` 已排除）
- [ ] 域名 + HTTPS 生效后再输密码
