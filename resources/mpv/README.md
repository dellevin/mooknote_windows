# mpv 运行时目录

播放器的原生内核（mpv）二进制需要放在这个目录。

## Windows

1. 从官方下载页面获取 Windows 构建：https://mpv.io/installation/
   （推荐 sourceforge 的 mpv-x86_64 压缩包，或第三方构建 shinchiro builds）
2. 解压后取出 `mpv.exe`
3. 放到本目录，最终路径为 `resources/mpv/mpv.exe`

## 说明

- 本目录通过 electron-builder 的 extraResources 打包，安装后位于应用 resources/mpv/
- 若未放置 mpv.exe，应用会回退到内置 web 内核（Chromium）播放，并在调用 mpv 能力时给出提示
- 也可以在系统 PATH 安装 mpv，应用会自动探测
- 不要把本说明文件以外的大体积文件提交到版本库（mpv.exe 约 40-50MB）
