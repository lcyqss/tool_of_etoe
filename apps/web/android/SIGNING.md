# Android 签名说明

正式包用**自签名密钥**，不走调试签名。密钥材料**不入库**。

## 文件在哪

| 文件 | 本地路径 | 说明 |
|---|---|---|
| 密钥库 | `C:\Users\<你>\.etoe\etoe-release.jks` | RSA 2048，有效期 30 年 |
| 口令 | `apps/web/android/keystore.properties` | 已加进 `.gitignore` |

`keystore.properties` 长这样（`storeFile` 是绝对路径）：

```properties
storeFile=/root/.etoe/etoe-release.jks   # 本地构建时写成 Windows 路径
storePassword=...
keyAlias=etoe
keyPassword=...
```

## ⚠️ 备份这两样东西

**丢了就永远无法更新这个 App**——Android 不允许签名不同的包覆盖安装，用户只能卸载重装，而你的更新渠道也就断了。

建议：把 `.jks` 和 `keystore.properties` 一起复制到密码管理器或离线备份里。

## 构建

```bash
cd apps/web/android
./gradlew assembleRelease
# → app/build/outputs/apk/release/app-release.apk
```

`keystore.properties` 不存在时，release 构建会产出**未签名**的包（不会报错），debug 不受影响。

## 签名切换的后果

从调试签名换到正式签名，**同一台设备上必须卸载旧包再装新包**：

```bash
adb uninstall eu.pidexe.etoe   # 或者长按图标卸载
```

数据都在服务端，卸载不丢；但小部件和本地设置需要重新添加。

## 验证签名

```bash
apksigner verify --print-certs app-release.apk
```

当前证书指纹（SHA-256）：

```
f98ed182f95332b4d9c910f50d27968ea8d1748e2d4b0fa31eae56e0033bdc8b
```
