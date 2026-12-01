import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'

// mpv JSON IPC 客户端（Windows named pipe / Unix socket）。
// 协议：每条消息为一行 JSON；命令带 request_id，响应回带同 id；
// 事件与属性变化通过 event 字段推送。文档：
// https://mpv.io/manual/master/#json-ipc
interface PendingRequest {
  resolve: (data: unknown) => void
  reject: (err: Error) => void
}

export class MpvIpcClient extends EventEmitter {
  private socket: net.Socket | null = null
  private buffer = ''
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private pipePath: string

  constructor(pipePath: string) {
    super()
    this.pipePath = pipePath
  }

  connect(timeoutMs = 8000): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(this.pipePath)
      this.socket = socket
      const timer = setTimeout(() => {
        socket.destroy(new Error('mpv IPC 连接超时'))
      }, timeoutMs)

      socket.once('connect', () => {
        clearTimeout(timer)
        resolve()
      })
      socket.on('data', (chunk) => this.onData(chunk.toString('utf8')))
      socket.on('error', (err) => {
        clearTimeout(timer)
        this.failAll(err)
        this.emit('socket-error', err)
        if (!socket.readable) reject(err)
      })
      socket.on('close', () => {
        clearTimeout(timer)
        this.failAll(new Error('mpv IPC 连接已关闭'))
        this.emit('close')
      })
    })
  }

  private onData(text: string): void {
    this.buffer += text
    let nl: number
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim()
      this.buffer = this.buffer.slice(nl + 1)
      if (!line) continue
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      this.dispatch(msg)
    }
  }

  private dispatch(msg: Record<string, unknown>): void {
    // 命令响应
    if (typeof msg['request_id'] === 'number') {
      const id = msg['request_id'] as number
      const req = this.pending.get(id)
      if (!req) return
      this.pending.delete(id)
      if (msg['error'] === 'success') req.resolve(msg['data'])
      else req.reject(new Error(String(msg['error'] ?? 'mpv 命令失败')))
      return
    }
    // 事件 / 属性变化
    if (typeof msg['event'] === 'string') {
      this.emit('event', msg)
      this.emit(String(msg['event']), msg)
    }
  }

  // 发送命令并等待响应
  command(args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) {
        reject(new Error('mpv IPC 未连接'))
        return
      }
      const requestId = this.nextId++
      this.pending.set(requestId, { resolve, reject })
      const payload = JSON.stringify({ command: args, request_id: requestId }) + '\n'
      this.socket.write(payload, (err) => {
        if (err) {
          this.pending.delete(requestId)
          reject(err)
        }
      })
    })
  }

  // 常用封装
  setProperty(name: string, value: unknown): Promise<unknown> {
    return this.command(['set_property', name, value])
  }

  getProperty(name: string): Promise<unknown> {
    return this.command(['get_property', name])
  }

  observeProperty(id: number, name: string): Promise<unknown> {
    return this.command(['observe_property', id, name])
  }

  loadFile(file: string, mode: 'replace' | 'append' = 'replace'): Promise<unknown> {
    return this.command(['loadfile', file, mode])
  }

  disconnect(): void {
    this.failAll(new Error('客户端主动断开'))
    try {
      this.socket?.end()
      this.socket?.destroy()
    } catch {
      /* noop */
    }
    this.socket = null
  }

  private failAll(err: Error): void {
    for (const [, req] of this.pending) req.reject(err)
    this.pending.clear()
  }

  // 生成平台对应的 ipc-server 路径
  static makePipePath(): string {
    const id = randomUUID()
    return process.platform === 'win32'
      ? `\\\\.\\pipe\\mpv-${id}`
      : path.join(os.tmpdir(), `mpv-${id}.sock`)
  }
}
