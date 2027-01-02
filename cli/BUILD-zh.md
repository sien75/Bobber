# Bobber 构建与升级

## 从源码安装

从源码构建需要 [Zig](https://ziglang.org/) 0.17.0、Python 3 和 `brotli` 命令。首次构建会下载并校验指定版本的 SQLite 源码。

```sh
cd cli
zig build
mkdir -p "$HOME/.local/bin"
install -m 755 zig-out/bin/bobber "$HOME/.local/bin/bobber"
export PATH="$HOME/.local/bin:$PATH"
cd ..
```

## SQLite 下载失败时的备用步骤

如果 Zig 下载 SQLite 时连接中断，在 `cli` 目录执行以下命令。用 curl 下载同一份源码，解压后用 `build.zig.zon` 中的哈希值校验，再构建。

```sh
(set -e
tmp=$(mktemp -d)
curl -fLSs --retry 3 https://www.sqlite.org/2025/sqlite-amalgamation-3510100.zip -o "$tmp/sqlite.zip"
unzip -q "$tmp/sqlite.zip" -d "$tmp/src"
hash=$(zig fetch "$tmp/src")
grep -F "\"${hash}\"" build.zig.zon
mkdir -p zig-pkg
if [ ! -d "zig-pkg/$hash" ]; then mv "$tmp/src" "zig-pkg/$hash"; fi
zig build)
```

## 测试与打包

在 `cli/` 目录执行以下命令。

- `zig build test` 使用临时项目和本机回环端口运行测试。
- `zig build` 默认保留运行时安全检查。`zig build -Doptimize=small --prefix zig-out/small` 生成体积优先版，默认关闭这些检查。
- 只需打包可执行文件。Apple Silicon Mac 示例为 `tar -czf zig-out/bobber-macos-arm64.tar.gz -C zig-out/bin bobber`。

## 升级到 0.3

- 升级前先执行 `bobber down`，检查 `AGENTS.md` 中的旧命令。
- 0.3 移除了实例、网关、分组、会话和触发器命令。旧插件和分组蓝图仍依赖旧版 API。
- 旧目录和文件原样保留。注册新蓝图后，按需手动导入业务数据。外部监听器独立运行。
