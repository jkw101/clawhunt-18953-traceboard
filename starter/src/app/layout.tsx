import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'TraceBoard 接口追踪与告警分析看板',
  description: 'Next.js 15 + SQLite 全栈接口追踪、索引优化、载荷裁剪与缓存失效分析工作台',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
