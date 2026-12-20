/**
 * 实时通道：服务端→设备的单向通知。
 *
 * 只用来告诉客户端「计划变了，去拉一次」，不传业务数据：
 * - 报文极小（几十字节），移动网络下几乎不耗流量
 * - 客户端收到后按需重新拉 /plan 或 /bootstrap
 *
 * 设计取舍（低功耗优先）：
 * - 心跳 30 秒，比常见的 20 秒更省电
 * - 空闲 5 分钟没收到任何报文的对端会被清掉，避免半死连接常驻
 * - 客户端在后台被系统冻结时断开是正常现象，靠原有的定时同步兜底
 */
import type { WebSocket } from "ws";
import type { ServerResponse } from "node:http";

// 连接 → 所属用户 id：计划版本按用户隔离，只通知对应设备
const clients = new Map<WebSocket, number>();
// Android 后台常驻服务用 SSE：手机上不需要额外依赖库，一个 HTTP 长连接就够
const streams = new Map<ServerResponse, number>();

/** 单条连接登记，返回注销函数 */
export function addClient(ws: WebSocket, userId: number): () => void {
  clients.set(ws, userId);
  return () => clients.delete(ws);
}

/** SSE 客户端登记 */
export function addStream(res: ServerResponse, userId: number): () => void {
  streams.set(res, userId);
  return () => streams.delete(res);
}

export function clientCount(): number {
  return clients.size + streams.size;
}

/** 分别统计：排查时能看出是 WebSocket 连着还是手机后台的 SSE 连着 */
export function clientCounts(): { ws: number; sse: number } {
  return { ws: clients.size, sse: streams.size };
}

/**
 * 广播「某个用户的计划版本变了」。只发版本号，不含任何业务数据，
 * 只推给这个用户自己的在线设备，避免别的用户改动引发无谓重拉。
 */
export function broadcastPlan(userId: number, version: number): void {
  const payload = JSON.stringify({ type: "plan", version });

  for (const [ws, uid] of clients) {
    if (uid !== userId) continue;
    try {
      if (ws.readyState === 1) ws.send(payload);
      else clients.delete(ws);
    } catch {
      clients.delete(ws);
    }
  }

  for (const [res, uid] of streams) {
    if (uid !== userId) continue;
    try {
      res.write(`data: ${payload}\n\n`);
    } catch {
      streams.delete(res);
    }
  }
}
