import { NextRequest, NextResponse } from 'next/server';
import { diagnosticLogger, type DiagnosticBusMessage } from '@/lib/diagnostic-logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const mode = sp.get('mode') || 'sse';

  if (mode === 'poll') {
    const sinceSeq = Math.max(0, Number(sp.get('sinceSeq') || '0') || 0);
    return NextResponse.json(
      {
        ...diagnosticLogger.getEventsSince(sinceSeq),
        liveness: diagnosticLogger.getLivenessSnapshot(),
      },
      {
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
          cleanup();
        }
      };

      const snapshot = diagnosticLogger.getSnapshot(250);
      safeEnqueue(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);

      const unsubscribe = diagnosticLogger.subscribe((msg: DiagnosticBusMessage) => {
        if (msg.type === 'log') {
          safeEnqueue(`event: log\ndata: ${JSON.stringify(msg)}\n\n`);
        } else {
          safeEnqueue(`event: state\ndata: ${JSON.stringify(msg)}\n\n`);
        }
      });

      const heartbeat = setInterval(() => {
        const snap = diagnosticLogger.getSnapshot(1);
        const liveness = diagnosticLogger.getLivenessSnapshot();
        safeEnqueue(
          `event: heartbeat\ndata: ${JSON.stringify({
            ts: new Date().toISOString(),
            epochMs: Date.now(),
            latestSeq: snap.latestSeq,
            ...liveness,
          })}\n\n`
        );
      }, 3000);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      };

      request.signal.addEventListener('abort', cleanup, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
