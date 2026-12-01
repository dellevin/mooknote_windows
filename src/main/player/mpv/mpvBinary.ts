import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

// mpv 运行时定位：不随 npm 分发（无可靠二进制包），按优先级查找。
// 1) 打包后 resources/mpv/mpv.exe（extraResources）
// 2) 开发态项目根 resources/mpv/mpv.exe
// 3) 系统 PATH 中的 mpv（用户自行安装）
const EXE = process.platform === 'win32' ? 'mpv.exe' : 'mpv'

function candidatePaths(): string[] {
  const candidates: string[] = []
  // process.resourcesPath：打包后指向 app 同级 resources；开发态 Electron 也给值
  try {
    candidates.push(path.join(process.resourcesPath ?? '', 'mpv', EXE))
  } catch {
    /* noop */
  }
  try {
    candidates.push(path.join(app.getAppPath(), 'resources', 'mpv', EXE))
  } catch {
    /* app 未就绪时忽略 */
  }
  candidates.push(path.resolve(process.cwd(), 'resources', 'mpv', EXE))
  return candidates
}

let cachedPath: string | null | undefined

export function resolveMpvPath(): string | null {
  if (cachedPath !== undefined) return cachedPath
  for (const candidate of candidatePaths()) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        cachedPath = candidate
        return candidate
      }
    } catch {
      /* 继续尝试下一个候选 */
    }
  }
  // 兜底：PATH 查找（where/which）
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which'
    const found = execFileSync(cmd, [EXE], { encoding: 'utf8' })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean)
    if (found && fs.existsSync(found)) {
      cachedPath = found
      return found
    }
  } catch {
    /* PATH 中不存在 */
  }
  cachedPath = null
  return null
}

export function isMpvAvailable(): boolean {
  return resolveMpvPath() !== null
}

// 让测试/手动放置运行时后能强制重新解析
export function resetMpvPathCache(): void {
  cachedPath = undefined
}

// mpv Windows portable 配置目录：exe 同级的 mpv/ 文件夹（含 mpv.conf/fonts.conf）
export function mpvConfigDir(): string | null {
  const exe = resolveMpvPath()
  if (!exe) return null
  return path.join(path.dirname(exe), 'mpv')
}

export function mpvConfigFile(): string | null {
  const dir = mpvConfigDir()
  return dir ? path.join(dir, 'mpv.conf') : null
}

// 给渲染层的缺失指引
export function mpvDownloadHint(): string {
  return process.platform === 'win32'
    ? '请将 mpv.exe 放入 resources/mpv/ 目录，或从 https://mpv.io/installation/ 下载 Windows 构建'
    : '请安装 mpv（https://mpv.io/installation/）或将其放入 resources/mpv/'
}
