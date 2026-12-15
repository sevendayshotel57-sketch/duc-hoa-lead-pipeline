import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['exceljs', 'puppeteer-core'],
  outputFileTracingRoot: path.join(__dirname),
};

export default nextConfig;
