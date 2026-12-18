import { NextRequest, NextResponse } from 'next/server';
import {
  captureCookiesFromTempChromeAndClose,
  openUrlInTempChrome,
} from '@/lib/chrome-temp-9222';
import {
  CDDN_ORIGIN,
  clearCddnSession,
  getCddnAuthStatus,
  loginCddnWithCredentials,
  saveCddnCookieSession,
  verifyCddnSessionUnlock,
} from '@/services/congdongdoanhnghiep.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const verify = request.nextUrl.searchParams.get('verify') === '1';
    const status = await getCddnAuthStatus(verify);
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?:
        | 'OPEN_CHROME_LOGIN'
        | 'CAPTURE_CHROME_COOKIES'
        | 'DIRECT_CREDENTIALS_LOGIN'
        | 'SAVE_RAW_COOKIE'
        | 'VERIFY_UNLOCK'
        | 'CLEAR_SESSION';
      email?: string;
      password?: string;
      cookieHeader?: string;
      userLabel?: string;
    };

    if (body.action === 'OPEN_CHROME_LOGIN') {
      const chrome = await openUrlInTempChrome(
        `${CDDN_ORIGIN}/dang-nhap`,
        'Mở trang đăng nhập congdongdoanhnghiep.vn trên Chrome 9222'
      );
      return NextResponse.json({
        ok: true,
        chrome,
        message:
          'Đã mở Chrome 9222 tại trang đăng nhập Cộng Đồng Doanh Nghiệp (VBC). Hãy đăng nhập bằng Google hoặc Email/Mật khẩu rồi bấm "Thu Hoạch Phiên & Đóng Chrome".',
      });
    }

    if (body.action === 'CAPTURE_CHROME_COOKIES') {
      const captured = await captureCookiesFromTempChromeAndClose(
        CDDN_ORIGIN,
        'congdongdoanhnghiep.vn'
      );
      if (!captured.cookieHeader || captured.cookieCount === 0) {
        return NextResponse.json(
          {
            error:
              'Không đọc được cookie phiên từ Chrome 9222. Hãy chắc chắn bạn đã hoàn tất đăng nhập trên congdongdoanhnghiep.vn trước khi thu hoạch.',
          },
          { status: 400 }
        );
      }
      const status = await saveCddnCookieSession({
        cookieHeader: captured.cookieHeader,
        userAgent: captured.userAgent,
        userLabel: `Chrome 9222 (${captured.cookieCount} cookies)`,
      });
      return NextResponse.json(status);
    }

    if (body.action === 'DIRECT_CREDENTIALS_LOGIN') {
      const status = await loginCddnWithCredentials(body.email || '', body.password || '');
      return NextResponse.json(status);
    }

    if (body.action === 'SAVE_RAW_COOKIE') {
      const status = await saveCddnCookieSession({
        cookieHeader: body.cookieHeader || '',
        userLabel: body.userLabel?.trim() || 'Cookie thủ công',
      });
      return NextResponse.json(status);
    }

    if (body.action === 'VERIFY_UNLOCK') {
      const status = await verifyCddnSessionUnlock();
      return NextResponse.json(status);
    }

    if (body.action === 'CLEAR_SESSION') {
      const status = await clearCddnSession();
      return NextResponse.json(status);
    }

    return NextResponse.json({ error: 'Thiếu action quản lý phiên VBC.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
