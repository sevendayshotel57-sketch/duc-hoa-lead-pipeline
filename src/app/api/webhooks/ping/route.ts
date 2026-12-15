import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function POST() {
  const baseUrl = (process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return NextResponse.json({
      ok: false,
      isHttps: false,
      callbackUrlMasked: '',
      latencyMs: 0,
      message: 'APP_BASE_URL chưa được cấu hình trong .env.',
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return NextResponse.json({
      ok: false,
      isHttps: false,
      callbackUrlMasked: baseUrl,
      latencyMs: 0,
      message: `APP_BASE_URL không hợp lệ: ${baseUrl}`,
    });
  }

  const isLocal =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '0.0.0.0';
  const isHttps = parsed.protocol === 'https:' && !isLocal;
  const targetUrl = `${baseUrl}/api/webhooks/signalhire`;

  if (!isHttps) {
    return NextResponse.json({
      ok: false,
      isHttps: false,
      callbackUrlMasked: targetUrl,
      latencyMs: 0,
      message:
        'APP_BASE_URL phải là tên miền HTTPS công khai (như Cloudflare Tunnel) để SignalHire gọi Webhook.',
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const start = Date.now();

  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return NextResponse.json({
        ok: false,
        isHttps: true,
        callbackUrlMasked: targetUrl,
        latencyMs,
        message: `Tunnel HTTPS trả HTTP ${res.status}. Kiểm tra lại máy chủ local và cloudflared.`,
      });
    }

    return NextResponse.json({
      ok: true,
      isHttps: true,
      callbackUrlMasked: targetUrl,
      latencyMs,
      message: `Kết nối HTTPS Webhook thông suốt (${latencyMs}ms). An toàn để gửi lô SignalHire.`,
    });
  } catch (err) {
    const latencyMs = Date.now() - start;
    return NextResponse.json({
      ok: false,
      isHttps: true,
      callbackUrlMasked: targetUrl,
      latencyMs,
      message: `Không gọi được HTTPS Tunnel (${err instanceof Error ? err.message : 'Timeout'}).`,
    });
  } finally {
    clearTimeout(timer);
  }
}
