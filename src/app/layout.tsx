import type { Metadata, Viewport } from 'next';
import './globals.css';
import { UI_CONFIG } from '@/config/ui-config';

export const metadata: Metadata = {
  title: UI_CONFIG.app.metaTitle,
  description: UI_CONFIG.app.metaDescription,
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi">
      <body className="bg-[#F8FAFC] font-sans text-[#0F172A] antialiased">
        {children}
      </body>
    </html>
  );
}
